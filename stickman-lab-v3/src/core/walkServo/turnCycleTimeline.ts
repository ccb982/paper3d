/**
 * 行走命令层 · 原地转向周期时间线（纯规划）
 *
 * 一个周期不是“等门控稳定”，而是一条可执行的时间线：
 *   transfer（双支撑把 XCoM 移到支撑脚）→ swing（XCoM 保持在支撑脚，摆动脚落到新周期落点）
 *   → load（新脚承重并把 XCoM 交给新支撑脚）。
 *
 * 落点由实测支撑/摆动脚几何 + 预测落地 XCoM 共同决定：新支撑脚 CWC 必须包含落地时 XCoM，
 * 否则先把落点朝 capture point 平移（不是落地后再靠门控补救）。左右转仅 direction 符号不同。
 */
import type { Stage0FootState } from '../servo/pipelineTypes';
import type { SingleLegSide } from '../singleLegServo/singleLegPosture';
import { lipmOmega, predictCom, xcomPoint, type PlanarState } from './predictCom';
import { planTurnCycle } from './turnCyclePlanner';

export interface Bounds2D { minX: number; maxX: number; minZ: number; maxZ: number }

export interface TurnCycleTimelineInput {
  direction: 1 | -1;
  bodyYaw: number;
  stepYaw: number;
  stance: SingleLegSide;
  swing: SingleLegSide;
  feet: readonly [Stage0FootState, Stage0FootState];
  com: PlanarState;
  comY: number;
  /** 周期各段计划时长（s），由命令层步态时钟给出，不在规划器里读 env。 */
  transferTime: number;
  swingTime: number;
  loadTime: number;
  /** 交接/捕获安全内缩（m）。 */
  captureMargin?: number;
}

export interface TimelinePhase {
  phase: 'transfer' | 'swing' | 'load';
  t0: number;
  t1: number;
  supportSide: SingleLegSide;
  /** 该相位 XCoM 参考的目标点（transfer: 支撑脚；swing: 支撑脚；load: 新支撑脚）。 */
  xcomGoal: { x: number; z: number };
}

export interface TurnCycleTimeline {
  totalDuration: number;
  phases: [TimelinePhase, TimelinePhase, TimelinePhase];
  /** 实测脚间距（m），来自当前 Stage0。 */
  width: number;
  /** 摆动脚新落点（已考虑落地 XCoM 捕获）。 */
  swingTarget: { x: number; z: number; yaw: number };
  /** 新支撑脚（当前摆动脚落点）的近似 CWC/支撑范围（按当前脚足底范围平移）。 */
  nextSupportBounds: Bounds2D;
  /** 落地时预测 XCoM。 */
  touchdownXcom: { x: number; z: number };
  /** 为使落地 XCoM 进入新支撑脚 CWC 的落点平移量。 */
  captureShift: { x: number; z: number };
  /** 落地捕获可行性（按新支撑脚 CWC 内缩 captureMargin）。 */
  feasible: boolean;
  /** 时间线采样：任意 t∈[0,totalDuration] 返回相位与参考。 */
  sample(t: number): {
    phase: 'transfer' | 'swing' | 'load';
    phaseT: number;
    phaseU: number;
    xcomRef: { x: number; z: number };
    xcomVelRef: { x: number; z: number };
    copRef: { x: number; z: number };
    yawRef: number;
    supportSide: SingleLegSide;
  };
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const smooth = (u: number): number => { const x = clamp(u, 0, 1); return x * x * x * (10 + x * (-15 + 6 * x)); };
const mix = (a: number, b: number, u: number): number => a + (b - a) * u;
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function footBounds(f: Stage0FootState, fallbackHalfX = 0.08, fallbackHalfZ = 0.05): Bounds2D {
  const c = f.cwc;
  if (c && fin(c.copMinX) && fin(c.copMaxX) && fin(c.copMinZ) && fin(c.copMaxZ) && c.copMaxX! > c.copMinX! && c.copMaxZ! > c.copMinZ!) {
    return { minX: c.copMinX!, maxX: c.copMaxX!, minZ: c.copMinZ!, maxZ: c.copMaxZ! };
  }
  const x0 = Math.min(f.supportMinX ?? f.footX - fallbackHalfX, f.footX);
  const x1 = Math.max(f.supportMaxX ?? f.footX + fallbackHalfX, f.footX);
  const z0 = Math.min(f.supportMinZ ?? f.footZ - fallbackHalfZ, f.footZ);
  const z1 = Math.max(f.supportMaxZ ?? f.footZ + fallbackHalfZ, f.footZ);
  return { minX: x0, maxX: x1, minZ: z0, maxZ: z1 };
}
const centerOf = (b: Bounds2D): { x: number; z: number } => ({ x: 0.5 * (b.minX + b.maxX), z: 0.5 * (b.minZ + b.maxZ) });
const inBounds = (p: { x: number; z: number }, b: Bounds2D, margin: number): boolean =>
  p.x >= b.minX + margin && p.x <= b.maxX - margin && p.z >= b.minZ + margin && p.z <= b.maxZ - margin;
const insideMargin = (p: { x: number; z: number }, b: Bounds2D): number =>
  Math.min(p.x - b.minX, b.maxX - p.x, p.z - b.minZ, b.maxZ - p.z);

/** 规划一个原地转向周期时间线（纯函数，无 env/无状态）。 */
export function planTurnCycleTimeline(inp: TurnCycleTimelineInput): TurnCycleTimeline {
  const [fl, fr] = inp.feet;
  const stanceFoot = inp.stance === 'l' ? fl : fr;
  const swingFoot = inp.swing === 'l' ? fl : fr;
  const stanceBounds = footBounds(stanceFoot);
  const swingBounds = footBounds(swingFoot);
  const stanceCenter = centerOf(stanceBounds);
  const margin = Math.max(0, inp.captureMargin ?? 0.015);
  const tTransfer = Math.max(0.05, inp.transferTime);
  const tSwing = Math.max(0.10, inp.swingTime);
  const tLoad = Math.max(0.05, inp.loadTime);
  const total = tTransfer + tSwing + tLoad;

  const base = planTurnCycle({
    mode: 'in-place',
    direction: inp.direction,
    stepYaw: Math.abs(inp.stepYaw),
    bodyYaw: inp.bodyYaw,
    swingSide: inp.swing,
    stanceFoot: { x: stanceFoot.footX, z: stanceFoot.footZ },
    swingFoot: { x: swingFoot.footX, z: swingFoot.footZ },
    com: inp.com,
    stanceSupport: stanceBounds,
    swingTargetYaw: inp.bodyYaw + inp.direction * Math.abs(inp.stepYaw),
    width: Math.hypot(stanceFoot.footX - swingFoot.footX, stanceFoot.footZ - swingFoot.footZ),
  });

  // 落地时 XCoM：在 transfer+swing 期间支撑脚 CoP 近似在 stanceCenter。
  const predictedTD = predictCom({
    com: inp.com,
    comY: inp.comY,
    horizon: tTransfer + tSwing,
    cop: stanceCenter,
    headingYaw: inp.bodyYaw + inp.direction * Math.abs(inp.stepYaw) * 0.5,
  });
  const touchdownXcom = predictedTD.xcom; // DCM/capture point 在当前计划支撑下的落地预测
  // 脚足底范围（世界 AABB 近似）按当前摆动脚相对其脚心的偏移平移。
  const offX0 = swingBounds.minX - swingFoot.footX, offX1 = swingBounds.maxX - swingFoot.footX;
  const offZ0 = swingBounds.minZ - swingFoot.footZ, offZ1 = swingBounds.maxZ - swingFoot.footZ;
  const targetOf = (x: number, z: number): Bounds2D => ({ minX: x + offX0, maxX: x + offX1, minZ: z + offZ0, maxZ: z + offZ1 });

  // 若落地 XCoM 不在新脚 CWC 内，把落点朝落地 XCoM 平移，使其落入新支撑脚 CWC。
  let tx = base.swingTarget.x, tz = base.swingTarget.z;
  let bounds = targetOf(tx, tz);
  let shiftX = 0, shiftZ = 0;
  if (!inBounds(touchdownXcom, bounds, margin)) {
    const targetCenter = { x: 0.5 * (bounds.minX + bounds.maxX), z: 0.5 * (bounds.minZ + bounds.maxZ) };
    // 需要的平移：让 touchdownXcom 落到新 bounds 中心附近（保留 margin 内的范围）。
    shiftX = clamp(touchdownXcom.x - targetCenter.x, -Math.abs(base.width), Math.abs(base.width));
    shiftZ = clamp(touchdownXcom.z - targetCenter.z, -Math.abs(base.width), Math.abs(base.width));
    tx += shiftX; tz += shiftZ;
    bounds = targetOf(tx, tz);
  }
  const feasible = inBounds(touchdownXcom, bounds, margin);
  const nextSupportBounds = bounds;
  const newCenter = centerOf(bounds);

  const phases: [TimelinePhase, TimelinePhase, TimelinePhase] = [
    { phase: 'transfer', t0: 0, t1: tTransfer, supportSide: inp.stance, xcomGoal: stanceCenter },
    { phase: 'swing', t0: tTransfer, t1: tTransfer + tSwing, supportSide: inp.stance, xcomGoal: stanceCenter },
    { phase: 'load', t0: tTransfer + tSwing, t1: total, supportSide: inp.swing, xcomGoal: newCenter },
  ];
  const xcom0 = xcomPoint(inp.com, inp.comY);
  const yaw0 = inp.bodyYaw;
  const yaw1 = inp.bodyYaw + inp.direction * Math.abs(inp.stepYaw);

  const sample: TurnCycleTimeline['sample'] = (t: number) => {
    const tt = clamp(t, 0, total);
    const ph = tt < tTransfer ? phases[0] : tt < tTransfer + tSwing ? phases[1] : phases[2];
    const phaseT = tt - ph.t0;
    const phaseU = clamp(phaseT / Math.max(1e-6, ph.t1 - ph.t0), 0, 1);
    let xi: { x: number; z: number };
    let dxi: { x: number; z: number } = { x: 0, z: 0 };
    if (ph.phase === 'transfer') {
      const s = smooth(phaseU);
      const ds = phaseU < 1 ? 30 * phaseU * phaseU * (1 - phaseU) * (1 - phaseU) / Math.max(1e-6, tTransfer) : 0;
      xi = { x: mix(xcom0.x, stanceCenter.x, s), z: mix(xcom0.z, stanceCenter.z, s) };
      dxi = { x: (stanceCenter.x - xcom0.x) * ds, z: (stanceCenter.z - xcom0.z) * ds };
    } else if (ph.phase === 'swing') {
      xi = { x: stanceCenter.x, z: stanceCenter.z };
    } else {
      const s = smooth(phaseU);
      const ds = phaseU < 1 ? 30 * phaseU * phaseU * (1 - phaseU) * (1 - phaseU) / Math.max(1e-6, tLoad) : 0;
      xi = { x: mix(stanceCenter.x, newCenter.x, s), z: mix(stanceCenter.z, newCenter.z, s) };
      dxi = { x: (newCenter.x - stanceCenter.x) * ds, z: (newCenter.z - stanceCenter.z) * ds };
    }
    const omega = lipmOmega(inp.comY);
    const yawU = smooth(tt / total);
    return {
      phase: ph.phase,
      phaseT,
      phaseU,
      xcomRef: xi,
      // DCM 关系 ξdot = ω(ξ - p) → p = ξ_ref - ξdot_ref/ω；CoP 必须落后于 XCoM 参考才会把 XCoM 推过去。
      copRef: { x: xi.x - dxi.x / omega, z: xi.z - dxi.z / omega },
      xcomVelRef: dxi,
      yawRef: mix(yaw0, yaw1, yawU),
      supportSide: ph.supportSide,
    };
  };

  return {
    totalDuration: total,
    phases,
    width: base.width,
    swingTarget: { x: tx, z: tz, yaw: base.swingTarget.yaw },
    nextSupportBounds,
    touchdownXcom,
    captureShift: { x: shiftX, z: shiftZ },
    feasible,
    sample,
  };
}

/** 供诊断：新支撑脚 CWC 对落地 XCoM 的边距。 */
export function timelineCaptureMargin(tl: TurnCycleTimeline): number {
  return insideMargin(tl.touchdownXcom, tl.nextSupportBounds);
}
