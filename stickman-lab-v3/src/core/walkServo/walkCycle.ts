import type { SingleLegSide } from '../singleLegServo/singleLegPosture';
import type { Stage0FootState } from '../servo/pipelineTypes';
import { lookupWalkCycle, type WalkCycleInput, type WalkCycleRow } from './arcSegmentTable';
import { azrMargin, convexHullXZ } from './supportCommand';
import type { TurnCycleBoundary } from './turnCycleBoundary';
import { loadReference } from './turnCycleTimeline';
import { lipmOmega } from './predictCom';
import type { StepPlan } from './walkStepPlan';

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));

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

/** 单次落脚的表项与测量值。只有真实触地且接重完成，才能读取新的输入。 */
export class WalkCycle {
  private current: {
    index: number;
    row: WalkCycleRow;
    startYaw: number;
    endYaw: number;
    swingAt: number;
    target: { x: number; z: number; yaw: number } | null;
    contact: { time: number; error: number } | null;
  } | null = null;
  private result: Readonly<WalkCycleResult> | null = null;

  constructor(private readonly input: WalkCycleInput, private readonly speed: number, private readonly radius: number) {}

  get row() { return this.current?.row; }
  get last() { return this.result; }
  get index() { return this.current?.index; }
  get closedCount() { return (this.last?.index ?? -1) + 1; }

  open(index: number, stance: SingleLegSide): boolean {
    if (this.current) return this.current.index === index && this.current.row.stance === stance;
    if (index !== this.closedCount || this.last?.stopped || stance === this.last?.stance) return false;
    if (this.input.count !== null && index >= this.input.count) return false;
    const row = lookupWalkCycle(stance, this.input.readYaw(index), this.speed, this.radius);
    if (!row) return false;
    this.current = { index, row, startYaw: 0, endYaw: 0, swingAt: 0, target: null, contact: null };
    return true;
  }

  swing(start: TurnCycleBoundary, yaw0: number, time: number) {
    const c = this.current;
    if (!c || start.stance !== c.row.stance || c.target) return null;
    const { row } = c;
    const support = start.feet[row.stance === 'l' ? 0 : 1];
    // 实测朝向加上一周期未消掉的角差，跨 ±π 保持连续。只保留上一周期的误差。
    const correction = clamp(this.last?.yawError ?? wrap(yaw0 - start.bodyYaw), -row.yawCorrection, row.yawCorrection);
    const heading = start.bodyYaw + correction;
    c.startYaw = heading - yaw0;
    c.endYaw = c.startYaw + row.stepYaw;
    c.swingAt = time;
    const end = heading + row.stepYaw;
    const fx = Math.cos(end), fz = -Math.sin(end);
    const ahead = (start.xcom.x - support.footX) * fx + (start.xcom.z - support.footZ) * fz;
    const lead = clamp(row.foot.forward + row.leadGain * ahead, row.minLead, row.maxLead);
    c.target = {
      x: support.footX + fx * lead - fz * row.foot.left,
      z: support.footZ + fz * lead + fx * row.foot.left,
      yaw: end + row.foot.yaw,
    };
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
    const { row } = c;
    const foot = start.feet[start.stance === 'l' ? 0 : 1];
    const goal = stopping ? start.center : { x: foot.footX, z: foot.footZ };
    const region = convexHullXZ(start.feet.flatMap(f => f.supportPolygon));
    const ref = loadReference(start.xcom, goal, start.com, lipmOmega(start.comY), region, row.captureMargin);
    // 初速朝外时无限延长轨迹会放大反向位移。参考饱和后由实测位置、速度和载荷决定能否交接。
    const loadTime = clamp(ref.minLoadTime * row.loadScale, row.loadTime, row.maxLoadTime);
    return { loadTime, stopping, sample: (t: number) => ref.sample(clamp(t / loadTime, 0, 1), loadTime) };
  }

  touchdown(foot: Stage0FootState, time: number): void {
    const c = this.current;
    if (!c?.target || c.contact || !foot.contact || c.row.stance === foot.side || time < c.swingAt) return;
    c.contact = { time, error: Math.hypot(foot.footX - c.target.x, foot.footZ - c.target.z) };
  }

  close(end: TurnCycleBoundary, yaw0: number, time: number, stopped: boolean): WalkCycleResult | null {
    const c = this.current;
    if (!c?.contact || end.stance === c.row.stance || time < c.contact.time) return null;
    const foot = end.feet[end.stance === 'l' ? 0 : 1];
    this.result = Object.freeze({
      index: c.index, stance: c.row.stance, stepYaw: c.row.stepYaw,
      swingTime: c.contact.time - c.swingAt, loadTime: time - c.contact.time,
      landingError: c.contact.error, yawError: wrap(yaw0 + c.endYaw - end.bodyYaw),
      xcomMargin: azrMargin(end.xcom, stopped
        ? convexHullXZ(end.feet.flatMap(f => f.supportPolygon)) : foot.supportPolygon),
      endSpeed: Math.hypot(end.com.vx, end.com.vz), stopped,
    });
    this.current = null;
    return this.result;
  }
}
