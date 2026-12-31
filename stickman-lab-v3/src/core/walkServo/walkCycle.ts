import type { SingleLegSide } from '../singleLegServo/singleLegPosture';
import type { Stage0FootState } from '../servo/pipelineTypes';
import { lookupWalkCycle, type WalkCycleInput, type WalkCycleRow } from './arcSegmentTable';
import { azrMargin, buildAllowableZmpRegion, convexHullXZ } from './supportCommand';
import { evaluateTurnCycleHandoff } from './turnCycleHandoff';
import { evaluateTouchdownGate } from './stepGate';
import type { TurnCycleBoundary } from './turnCycleBoundary';
import { loadReference } from './turnCycleTimeline';
import { lipmOmega } from './predictCom';
import type { StepPlan } from './walkStepPlan';

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));

/** 错步站立时后脚先迈。两脚齐平时沿用命令的首支撑侧。 */
export function leadingFoot(feet: TurnCycleBoundary['feet'], yaw: number): SingleLegSide | null {
  const [left, right] = feet;
  const lead = (left.footX - right.footX) * Math.cos(yaw) - (left.footZ - right.footZ) * Math.sin(yaw);
  return Math.abs(lead) <= 0.025 ? null : lead > 0 ? 'l' : 'r';
}

/** 换重的平贴反馈。沿脚底法线 × 竖直方向回正，随实测载荷和倾角渐入。 */
export function soleMoment(foot: Stage0FootState, weight: number, tuning: WalkCycleRow['sole'], scale = 1) {
  const { load, loadRamp, tilt, ramp, kp, kd, limit } = tuning;
  if (!foot.contact || !Number.isFinite(foot.fz) || !(weight > 0 && foot.fz > weight * load && foot.footTilt > tilt)) return null;
  const [nx, , nz] = foot.soleNormalWorld;
  const [wx, , wz] = foot.footAngularVelocity;
  const gain = Math.min(1, (foot.footTilt - tilt) / ramp);
  const k = kp * gain, d = kd * gain;
  const share = Math.min(1, (foot.fz / weight - load) / loadRamp) * scale;
  const x = share * (-k * nz - d * wx), z = share * (k * nx - d * wz);
  if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
  const cap = limit / Math.max(limit, Math.hypot(x, z));
  return { x: x * cap, z: z * cap };
}

export interface WalkCycleResult {
  index: number;
  stance: SingleLegSide;
  stepYaw: number;
  swingTime: number;
  loadTime: number;
  landingError: number;
  yawError: number;
  xcomMargin: number;
  endSpeed: number;
  stopped: boolean;
}

/** 连续采样的时长。重复读数忽略，缺帧中断连续性，浮点舍入内按整拍计时。 */
function observe(window: { observedAt: number; stableTime: number }, time: number, dt: number) {
  const elapsed = time - window.observedAt;
  if (!(dt > 0 && Number.isFinite(dt) && elapsed > 0 && Number.isFinite(elapsed))) return null;
  window.observedAt = time;
  const gap = elapsed > dt + 1e-8;
  if (gap) window.stableTime = 0;
  return { gap, duration: elapsed + 1e-8 < dt ? elapsed : dt };
}

/** 单次落脚的表项与测量值。只有真实触地且接重完成，才能读取新的输入。 */
export class WalkCycle {
  private current: {
    index: number;
    row: WalkCycleRow;
    startYaw: number;
    endYaw: number;
    swingAt: number;
    target: Readonly<{ x: number; z: number; yaw: number }> | null;
    observedAt: number;
    stableTime: number;
    contact: { time: number; error: number; observedAt: number; stableTime: number; slipTime: number } | null;
  } | null = null;
  private unavailable = false;
  private result: Readonly<WalkCycleResult> | null = null;

  constructor(private readonly input: WalkCycleInput, private readonly speed: number, private readonly radius: number) {}

  get row() { return this.current?.row; }
  get last() { return this.result; }
  get index() { return this.current?.index; }
  get closedCount() { return (this.last?.index ?? -1) + 1; }

  open(index: number, stance: SingleLegSide): boolean {
    if (this.current) return this.current.index === index && this.current.row.stance === stance;
    if (this.unavailable || index !== this.closedCount || this.last?.stopped || stance === this.last?.stance) return false;
    if (this.input.count !== null && index >= this.input.count) return false;
    const row = lookupWalkCycle(stance, this.input.readYaw(index), this.speed, this.radius);
    if (!row) {
      this.unavailable = true;
      return false;
    }
    this.current = {
      index, row, startYaw: 0, endYaw: 0, swingAt: 0, target: null,
      observedAt: 0, stableTime: 0, contact: null,
    };
    return true;
  }

  swing(start: TurnCycleBoundary, yaw0: number, time: number) {
    const c = this.current;
    if (!c || start.stance !== c.row.stance || start.swing === start.stance || c.target || !Number.isFinite(time)) return null;
    const { row } = c;
    const support = start.feet[row.stance === 'l' ? 0 : 1];
    // 实测朝向加上一周期未消掉的角差，跨 ±π 保持连续。只保留上一周期的误差。
    const correction = clamp(this.last?.yawError ?? wrap(yaw0 - start.bodyYaw), -row.yawCorrection, row.yawCorrection);
    const heading = start.bodyYaw + correction;
    c.startYaw = heading - yaw0;
    c.endYaw = c.startYaw + row.stepYaw;
    c.swingAt = c.observedAt = time;
    const end = heading + row.stepYaw;
    const fx = Math.cos(end), fz = -Math.sin(end);
    const ahead = (start.xcom.x - support.footX) * fx + (start.xcom.z - support.footZ) * fz;
    const lead = clamp(row.foot.forward + row.leadGain * ahead, row.minLead, row.maxLead);
    c.target = Object.freeze({
      x: support.footX + fx * lead - fz * row.foot.left,
      z: support.footZ + fz * lead + fx * row.foot.left,
      yaw: end + row.foot.yaw,
    });
    // 仅本步单支撑参考。超过摆动时间仍未接触时，保持末值，绝不提前进入换重。
    const x = support.footX, z = support.footZ;
    const dx = (c.target.x - x) * row.swingShift;
    const dz = (c.target.z - z) * row.swingShift;
    const sample = (t: number) => {
      const u = clamp(t / row.swingTime, 0, 1);
      const speed = t <= row.swingTime ? 2 * u / row.swingTime : 0;
      return {
        xcomRef: { x: x + dx * u * u, z: z + dz * u * u },
        xcomVelRef: { x: dx * speed, z: dz * speed },
      };
    };
    const plan: StepPlan = {
      kind: 'turn', side: start.swing, forward: lead, lateral: row.foot.left, yaw: row.foot.yaw,
      targetX: c.target.x, targetZ: c.target.z, targetYaw: c.target.yaw,
      clearance: row.clearance, duration: row.swingTime,
    };
    return { index: c.index, startYaw: c.startYaw, endYaw: c.endYaw, target: c.target, sample, plan };
  }

  /** 接重从实际落脚重新采样。起步偏载也可用相同参考把重心送到承重脚。 */
  load(start: TurnCycleBoundary, stopping: boolean) {
    const c = this.current;
    // 起步时向当前支撑脚接重。摆动开始后必须已确认对侧脚落地。
    if (!c || (c.target ? !c.contact || c.row.stance === start.stance : c.row.stance !== start.stance)) return null;
    // 错步重启时重心和脚下分力都按准备时长过渡，避免提前卸掉另一只脚。
    return WalkCycle.loadFromRow(c.row, start, stopping, c.target ? c.row.loadTime : c.row.prepTime);
  }

  /** 下一个输入不在表中时，用刚闭合的表项安全回中，不再开步。 */
  static loadFromRow(row: WalkCycleRow, start: TurnCycleBoundary, stopping: boolean, minTime = row.loadTime) {
    const foot = start.feet[start.stance === 'l' ? 0 : 1];
    const goal = stopping ? start.center : { x: foot.footX, z: foot.footZ };
    const region = convexHullXZ(start.feet.flatMap(f => f.supportPolygon));
    const ref = loadReference(start.xcom, goal, start.com, lipmOmega(start.comY), region, row.captureMargin);
    // 初速朝外时无限延长轨迹会放大反向位移。参考饱和后由实测位置、速度和载荷决定能否交接。
    const loadTime = clamp(ref.minLoadTime * row.loadScale, minTime, row.maxLoadTime);
    return { loadTime, stopping, sample: (t: number) => ref.sample(clamp(t / loadTime, 0, 1), loadTime) };
  }

  /** 用本步锁定的落点和表内容差逐拍验收。首次确认后才允许引擎交换脚的角色。 */
  touchdown(foot: Stage0FootState, actualFootYaw: number, groundY: number, time: number, dt: number): boolean {
    const c = this.current;
    if (!c?.target || c.contact || c.row.stance === foot.side) return false;
    const frame = observe(c, time, dt);
    if (!frame) return false;
    const gate = evaluateTouchdownGate({
      kind: 'turn', isTurnPlan: true, alignMode: false, alignLandingStep: false,
      swingU: (time - c.swingAt) / c.row.swingTime,
      footX: foot.footX, footZ: foot.footZ, footY: foot.footY, groundY,
      targetX: c.target.x, targetZ: c.target.z, actualFootYaw, targetFootYaw: c.target.yaw,
      footTilt: foot.footTilt, slipSpeed: foot.slipSpeed, contact: foot.contact,
    }, c.row.touch);
    c.stableTime = gate.touchBase ? c.stableTime + frame.duration : 0;
    if (!gate.touchBase || c.stableTime < c.row.touch.hold) return false;
    c.contact = {
      time, observedAt: time, stableTime: 0, slipTime: 0, error: Math.hypot(gate.xErr, gate.zErr),
    };
    return true;
  }

  /** 每拍只检查本步接重。缺帧、打滑、偏载都会中断连续稳定时间。 */
  handoff(end: TurnCycleBoundary, yaw0: number, time: number, dt: number,
          pose: { roll: number; pitch: number; weight: number }) {
    const c = this.current;
    if (!c?.contact || end.stance === c.row.stance || end.swing !== c.row.stance) return null;
    const { row, contact } = c;
    const frame = observe(contact, time, dt);
    if (!frame) return null;
    const foot = end.feet[end.stance === 'l' ? 0 : 1];
    const old = end.feet[end.swing === 'l' ? 0 : 1];
    const handoff = evaluateTurnCycleHandoff({
      feet: end.feet, com: end.com, comY: end.comY, stance: end.swing, swing: end.stance,
      margin: row.handoffMargin, loadShareMin: row.handoffShare,
    });
    const speed = Math.hypot(end.com.vx, end.com.vz);
    const reasons = handoff.reasons;
    if (!(speed <= row.handoffSpeed)) reasons.push('com-speed');
    if (!old.contact && !(foot.contact && foot.fz >= row.handoffShare * pose.weight)) reasons.push('lost-support');
    if (!(Math.max(Math.abs(pose.roll), Math.abs(pose.pitch)) < row.maxBodyTilt)) reasons.push('body-tilt');
    if (!(foot.footTilt < row.maxFootTilt && (!old.contact || old.footTilt < row.maxFootTilt))) reasons.push('feet-tilt');
    if (handoff.xcomStanceMargin === null) reasons.push('no-support-polygon');
    if (frame.gap) contact.slipTime = 0;
    // 旧脚卸载后，新脚反复打滑且外推重心逼近脚底边缘时，逐渐加强平贴反馈。
    // 余量恢复即回到常规增益。力矩上限和交接门保持不变。
    if (old.contact || !foot.contact || !(foot.fz >= row.handoffShare * pose.weight && speed <= row.handoffSpeed)) {
      contact.slipTime = 0;
    } else if (reasons.includes('grip-lost')) {
      contact.slipTime += frame.duration;
    }
    // 打滑持续时，最多把介入边界向脚心移一个渐变区间，给脚掌留出恢复抓地的时间。
    // 只调整反馈时机，不改变实测支撑余量和允许抬脚的条件。
    const { slipTime, persistentSlip, marginRamp } = row.sole;
    const sustained = clamp((contact.slipTime - persistentSlip) / slipTime, 0, 1);
    const trigger = row.captureMargin + sustained * marginRamp;
    const margin = handoff.xcomStanceMargin;
    const risk = margin !== null && contact.slipTime > slipTime
      ? clamp((trigger - margin) / marginRamp, 0, 1) : 0;
    const soleScale = 1 + (row.sole.maxGain - 1) * risk;
    contact.stableTime = reasons.length ? 0 : contact.stableTime + frame.duration;
    if (!reasons.length && (time - contact.time < row.minDoubleTime || contact.stableTime < row.handoffTime)) {
      reasons.push('settling');
    }
    handoff.ready = reasons.length === 0;
    if (handoff.ready && margin !== null) this.finish(end, yaw0, time, false, margin);
    return { handoff, stableTime: contact.stableTime, speed, soleScale };
  }

  /** 停步不用抬旧脚，只在双脚接住重心后收尾。 */
  stop(end: TurnCycleBoundary, yaw0: number, time: number) {
    const c = this.current;
    if (!c?.contact || end.stance === c.row.stance || end.swing !== c.row.stance
        || !Number.isFinite(time) || time <= c.contact.observedAt) return null;
    c.contact.observedAt = time;
    if (time - c.contact.time < c.row.minDoubleTime
        || !end.feet.every(f => f.contact && Number.isFinite(f.fz) && f.fz > 0 && f.supportPolygon.length >= 3
          && f.gripLevel !== 'lost' && f.gripState !== 'slipping' && f.gripState !== 'lost')) return null;
    // 同时检查可施力范围和实测足底凸包，回读取两个边界中更小的余量。
    const region = buildAllowableZmpRegion(end.feet);
    const hull = convexHullXZ(end.feet.flatMap(f => f.supportPolygon));
    const margin = Math.min(azrMargin(end.xcom, region), azrMargin(end.xcom, hull));
    if (!(Math.hypot(end.com.vx, end.com.vz) <= c.row.stopSpeed) || margin < c.row.stopMargin
        || azrMargin(end.com, region) < 0 || azrMargin(end.com, hull) < 0) return null;
    return this.finish(end, yaw0, time, true, margin);
  }

  private finish(end: TurnCycleBoundary, yaw0: number, time: number, stopped: boolean, xcomMargin: number): WalkCycleResult | null {
    const c = this.current;
    if (!c?.contact || end.stance === c.row.stance || time < c.contact.time) return null;
    this.result = Object.freeze({
      index: c.index, stance: c.row.stance, stepYaw: c.row.stepYaw,
      swingTime: c.contact.time - c.swingAt, loadTime: time - c.contact.time,
      landingError: c.contact.error, yawError: wrap(yaw0 + c.endYaw - end.bodyYaw),
      xcomMargin,
      endSpeed: Math.hypot(end.com.vx, end.com.vz), stopped,
    });
    this.current = null;
    return this.result;
  }
}
