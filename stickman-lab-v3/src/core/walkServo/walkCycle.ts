import type { SingleLegSide } from '../singleLegServo/singleLegPosture';
import type { Stage0FootState } from '../servo/pipelineTypes';
import { lookupWalkCycle, type WalkCycleInput, type WalkCycleRow } from './arcSegmentTable';
import { azrMargin, buildAllowableZmpRegion, convexHullXZ } from './supportCommand';
import { evaluateTurnCycleHandoff } from './turnCycleHandoff';
import { evaluateTouchdownGate } from './stepGate';
import type { TurnCycleBoundary } from './turnCycleBoundary';
import { loadReference } from './turnCycleTimeline';
import { supportProgress } from './walkProfile';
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
  /** 从抬脚到交接，实测重心位移在交接时身体前向上的投影（m）。 */
  forwardTravel: number;
  stopped: boolean;
}

/** 连续采样的时长。重复读数忽略，缺帧中断连续性，浮点舍入内按整拍计时。 */
function observe(window: { observedAt: number; stableTime: number }, time: number, dt: number) {
  const elapsed = time - window.observedAt;
  if (!(dt > 0 && Number.isFinite(dt) && elapsed > 0 && Number.isFinite(elapsed))) return null;
  window.observedAt = time;
  const gap = elapsed > dt + 1e-8;
  if (gap) window.stableTime = 0;
  return elapsed + 1e-8 < dt ? elapsed : dt;
}

/** 单次落脚的表项与测量值。只有真实触地且接重完成，才能读取新的输入。 */
export class WalkCycle {
  private current: {
    index: number;
    row: WalkCycleRow;
    restart: boolean;
    startYaw: number;
    endYaw: number;
    swingAt: number;
    startX: number;
    startZ: number;
    target: Readonly<{ x: number; z: number; yaw: number }> | null;
    observedAt: number;
    stableTime: number;
    contact: { time: number; error: number; observedAt: number; stableTime: number } | null;
  } | null = null;
  private unavailable = false;
  private lastStartStop?: WalkCycleRow['startStop'];
  private result: Readonly<WalkCycleResult> | null = null;

  constructor(private readonly input: WalkCycleInput, private readonly speed: number, private readonly radius: number) {}

  get row() { return this.current?.row; }
  /** 本步闭合后仍按本行的参数完成双脚回中，无需先打开下一步。 */
  get startStop() { return this.row?.startStop ?? this.lastStartStop; }
  get last() { return this.result; }
  get index() { return this.current?.index; }
  get closedCount() { return (this.last?.index ?? -1) + 1; }

  open(index: number, stance: SingleLegSide, staggeredStart = false): boolean {
    if (this.current) return this.current.index === index && this.current.row.stance === stance;
    if (this.unavailable || index !== this.closedCount || this.last?.stopped || stance === this.last?.stance) return false;
    if (this.input.count !== null && index >= this.input.count) return false;
    const row = lookupWalkCycle(stance, this.input.readYaw(index), this.speed, this.radius);
    if (!row) {
      this.unavailable = true;
      return false;
    }
    this.current = {
      index, row, restart: index === 0 && staggeredStart, startYaw: 0, endYaw: 0, swingAt: 0, startX: 0, startZ: 0, target: null,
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
    c.startX = start.com.x;
    c.startZ = start.com.z;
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
      const { position: u, speed } = supportProgress(t, row);
      return {
        xcomRef: { x: x + dx * u, z: z + dz * u },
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
  load(start: TurnCycleBoundary, stopping: boolean, carrying = false) {
    const c = this.current;
    // 起步时向当前支撑脚接重。摆动开始后必须已确认对侧脚落地。
    if (!c || (c.target ? !c.contact || c.row.stance === start.stance : c.row.stance !== start.stance)) return null;
    const { row } = c;
    const preparing = !c.target;
    const foot = start.feet[start.stance === 'l' ? 0 : 1];
    const goal = stopping ? { ...start.center } : { x: foot.footX, z: foot.footZ };
    // 错步重启时前后脚距离较大，首步还没有连续步的侧向动量。准备与第一次接重
    // 都把目标放在承重脚附近。第一步闭合后自动恢复连续步的侧向内收。
    if (c.restart && !stopping) {
      // 错步重启给侧向制动留出余量，避免重心在达到抬脚条件前冲过脚外缘。
      const dx = start.center.x - foot.footX, dz = start.center.z - foot.footZ;
      const { restartMax, carryRestartInset, carryRestartMax } = row.startStop;
      const limit = carrying ? carryRestartMax : restartMax;
      const inset = preparing ? Math.min(carrying ? carryRestartInset : row.restartInset,
        limit / Math.max(1e-6, Math.hypot(dx, dz))) : row.restartInset;
      goal.x += inset * dx;
      goal.z += inset * dz;
    } else if (!preparing && !stopping) {
      // 把接重参考放在新脚内侧，减小每步来回横摆。交接仍检验实测支撑区。
      // 投弹后手中已空，但实际落脚仍可能很宽。首步若持物或实测步宽偏大，
      // 就向新脚多送重，避免参考本身停在脚掌内缘外。后续步保持原有节奏。
      const { forward, wideWidth, wideFirst } = row.loadInset;
      const dx = start.center.x - foot.footX, dz = start.center.z - foot.footZ;
      const fx = Math.cos(start.bodyYaw), fz = -Math.sin(start.bodyYaw);
      const width = 2 * Math.abs(-dx * fz + dz * fx);
      const lateral = c.index === 0 && (carrying || width > wideWidth) ? wideFirst : row.loadInset.lateral;
      const adjust = (dx * fx + dz * fz) * (forward - lateral);
      goal.x += lateral * dx;
      goal.z += lateral * dz;
      goal.x += fx * adjust;
      goal.z += fz * adjust;
    }
    const region = convexHullXZ(start.feet.flatMap(f => f.supportPolygon));
    const ref = loadReference(start.xcom, goal, start.com, lipmOmega(start.comY), region, row.captureMargin);
    // 起步、停步的换重参考独立于连续步，实际交接仍取决于本拍的载荷、抓地与支撑区。
    const tuning = preparing || stopping ? row.startStop : row;
    const minTime = preparing ? row.prepTime : stopping ? row.startStop.minStopTime : row.loadTime;
    const loadTime = clamp(ref.minLoadTime * tuning.loadScale, minTime, tuning.maxLoadTime);
    // 持物时重新起步会同时转腰挥剑。提前跟踪整条换重曲线，未到位就送重，
    // 外推重心跑到参考前面就收力。只用于首步准备，落脚后恢复连续步的响应。
    const trackingGain = preparing && c.restart && carrying && !stopping ? row.startStop.carryRestartGain : undefined;
    return { loadTime, stopping, trackingGain, sample: (t: number) => ref.sample(clamp(t / loadTime, 0, 1), loadTime) };
  }

  /** 用本步锁定的落点和表内容差逐拍验收。首次确认后才允许引擎交换脚的角色。 */
  touchdown(foot: Stage0FootState, actualFootYaw: number, groundY: number, time: number, dt: number): boolean {
    const c = this.current;
    if (!c?.target || c.contact || c.row.stance === foot.side) return false;
    const duration = observe(c, time, dt);
    if (duration === null) return false;
    const gate = evaluateTouchdownGate({
      kind: 'turn', isTurnPlan: true, alignMode: false, alignLandingStep: false,
      swingU: (time - c.swingAt) / c.row.swingTime,
      footX: foot.footX, footZ: foot.footZ, footY: foot.footY, groundY,
      targetX: c.target.x, targetZ: c.target.z, actualFootYaw, targetFootYaw: c.target.yaw,
      footTilt: foot.footTilt, slipSpeed: foot.slipSpeed, contact: foot.contact,
    }, c.row.touch);
    c.stableTime = gate.touchBase ? c.stableTime + duration : 0;
    if (!gate.touchBase || c.stableTime < c.row.touch.hold) return false;
    c.contact = {
      time, observedAt: time, stableTime: 0, error: Math.hypot(gate.xErr, gate.zErr),
    };
    return true;
  }

  /** 每拍只检查本步接重。缺帧、打滑、偏载都会中断连续稳定时间。 */
  handoff(end: TurnCycleBoundary, yaw0: number, time: number, dt: number,
          pose: { roll: number; pitch: number; weight: number }) {
    const c = this.current;
    if (!c?.contact || end.stance === c.row.stance || end.swing !== c.row.stance) return null;
    const { row, contact } = c;
    const duration = observe(contact, time, dt);
    if (duration === null) return null;
    const foot = end.feet[end.stance === 'l' ? 0 : 1];
    const old = end.feet[end.swing === 'l' ? 0 : 1];
    const handoff = evaluateTurnCycleHandoff({
      feet: end.feet, com: end.com, comY: end.comY, stance: end.swing, swing: end.stance,
      margin: row.handoffMargin, loadShareMin: row.handoffShare, dynamic: true,
    });
    const speed = Math.hypot(end.com.vx, end.com.vz);
    const reasons = handoff.reasons;
    if (!(speed <= row.handoffSpeed)) reasons.push('com-speed');
    if (!old.contact && !(foot.contact && foot.fz >= row.handoffShare * pose.weight)) reasons.push('lost-support');
    if (!(Math.max(Math.abs(pose.roll), Math.abs(pose.pitch)) < row.maxBodyTilt)) reasons.push('body-tilt');
    if (!(foot.footTilt < row.maxFootTilt && (!old.contact || old.footTilt < row.maxFootTilt))) reasons.push('feet-tilt');
    const margin = handoff.xcomStanceMargin;
    if (margin === null) reasons.push('no-support-polygon');
    contact.stableTime = reasons.length ? 0 : contact.stableTime + duration;
    if (!reasons.length && (time - contact.time < row.minDoubleTime || contact.stableTime < row.handoffTime)) {
      reasons.push('settling');
    }
    handoff.ready = reasons.length === 0;
    if (handoff.ready && margin !== null) this.finish(end, yaw0, time, false, margin);
    return { handoff, stableTime: contact.stableTime, speed };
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
      forwardTravel: (end.com.x - c.startX) * Math.cos(end.bodyYaw) - (end.com.z - c.startZ) * Math.sin(end.bodyYaw),
    });
    this.lastStartStop = c.row.startStop;
    this.current = null;
    return this.result;
  }
}
