/**
 * 行走命令层 · 原地转向周期时间线（纯规划）
 *
 * 一个周期不是“等门控稳定”，而是一条可执行的时间线：
 *   transfer（双支撑把 XCoM 移到支撑脚）→ swing（XCoM 保持在支撑脚，摆动脚落到新周期落点）
 *   → load（新脚承重并把 XCoM 交给新支撑脚）。
 *
 * 物理约束：
 * - 摆动脚落点由实测双脚几何旋转给出（绕支撑脚，步宽不变、周期闭合）；
 * - swing 期支撑只有当前 stance 脚，XCoM 参考固定在支撑脚脚心，CoP 限制在该脚 CWC；
 * - load 期双脚着地，XCoM 从旧支撑脚脚心按 smoothstep 移到新支撑脚脚心，反推 CoP
 *   `cop = xcom - xcomVel/ω` 必须落在双脚公共 AZR 内 → 给出可行最短 load 时长；
 *   不能只把 CoP 限制在“新脚 CWC”（load 前半段 CoP 还在旧脚上）。
 *
 * 左右转只由 direction 符号决定；镜像输入/输出由 turnCycleMirror 负责。
 */
import type { Stage0FootState } from '../servo/pipelineTypes';
import type { SingleLegSide } from '../singleLegServo/singleLegPosture';
import { lipmOmega, predictCom, xcomPoint, type PlanarState } from './predictCom';
import { planTurnCycle } from './turnCyclePlanner';
import { azrMargin, convexHullXZ, projectToPolygonXZ } from './supportCommand';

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
  /** 摆动脚落地目标 yaw（世界系）；缺省 bodyYaw + direction*stepYaw。 */
  swingTargetYaw?: number;
  /** load 目标/支撑范围取实测摆动脚（落地后从实测边界重规划 load 相位）。 */
  loadToMeasuredSwing?: boolean;
}

export interface TimelinePhase {
  phase: 'transfer' | 'swing' | 'load';
  t0: number;
  t1: number;
  supportSide: SingleLegSide;
  /** 该相位 XCoM 参考的目标点（transfer/swing: 支撑脚脚心；load: 新支撑脚脚心）。 */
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
  /** 落地时预测 XCoM（双支撑前，支撑只有当前 stance 脚）。 */
  touchdownXcom: { x: number; z: number };
  /** 为使落地 XCoM 进入新支撑脚 CWC 的落点平移量（保留诊断；周期落点不再回拉）。 */
  captureShift: { x: number; z: number };
  /** 计划 load 时长下，反推 CoP 是否落在双脚公共 AZR 内。 */
  feasible: boolean;
  /** 按当前几何/AZR 反推的最短可行 load 时长（s）。 */
  minLoadTime: number;
  /** 显式 loadFeasible 字段（等价于 feasible 的 load 部分）。 */
  loadFeasible: boolean;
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
const dsmooth = (u: number): number => { const x = clamp(u, 0, 1); return x <= 0 || x >= 1 ? 0 : 30 * x * x * (1 - x) * (1 - x); };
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
const cornerPts = (b: Bounds2D): Array<{ x: number; z: number }> => [
  { x: b.minX, z: b.minZ }, { x: b.maxX, z: b.minZ }, { x: b.maxX, z: b.maxZ }, { x: b.minX, z: b.maxZ },
];
const insetBounds = (b: Bounds2D, m: number): Bounds2D => {
  const dx = Math.min(m, 0.25 * (b.maxX - b.minX));
  const dz = Math.min(m, 0.25 * (b.maxZ - b.minZ));
  return { minX: b.minX + dx, maxX: b.maxX - dx, minZ: b.minZ + dz, maxZ: b.maxZ - dz };
};
const insideMargin = (p: { x: number; z: number }, b: Bounds2D): number =>
  Math.min(p.x - b.minX, b.maxX - p.x, p.z - b.minZ, b.maxZ - p.z);

/** 规划一个原地转向周期时间线（纯函数，无 env/无状态）。 */
export function planTurnCycleTimeline(inp: TurnCycleTimelineInput): TurnCycleTimeline {
  const [fl, fr] = inp.feet;
  const stanceFoot = inp.stance === 'l' ? fl : fr;
  const swingFoot = inp.swing === 'l' ? fl : fr;
  const stanceBounds = footBounds(stanceFoot);
  const swingBounds = footBounds(swingFoot);
  // XCoM/COM 参考以实测脚心为目标；CWC 只作为 CoP 可行域（AZR）与交接判据。
  const stanceCenter = { x: stanceFoot.footX, z: stanceFoot.footZ };
  const margin = Math.max(0, inp.captureMargin ?? 0.012);
  const tTransfer = Math.max(0, inp.transferTime);
  const tSwing = Math.max(0, inp.swingTime);
  const tLoad = Math.max(0.05, inp.loadTime);
  const total = tTransfer + tSwing + tLoad;
  const dirSign = inp.direction >= 0 ? 1 : -1;
  const swingTargetYaw = inp.swingTargetYaw ?? (inp.bodyYaw + dirSign * Math.abs(inp.stepYaw));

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
    swingTargetYaw,
    width: Math.hypot(stanceFoot.footX - swingFoot.footX, stanceFoot.footZ - swingFoot.footZ),
  });

  // 落地时 XCoM：在 transfer+swing 期间支撑脚 CoP 近似在支撑脚脚心。
  const predictedTD = predictCom({
    com: inp.com,
    comY: inp.comY,
    horizon: tTransfer + tSwing,
    cop: stanceCenter,
    headingYaw: inp.bodyYaw + dirSign * Math.abs(inp.stepYaw) * 0.5,
  });
  const touchdownXcom = predictedTD.xcom;

  // 落点：默认由实测几何旋转给出；落地后重规划 load 时直接用实测摆动脚脚心/CWC。
  const measuredSwing = !!inp.loadToMeasuredSwing;
  const tx = measuredSwing ? swingFoot.footX : base.swingTarget.x;
  const tz = measuredSwing ? swingFoot.footZ : base.swingTarget.z;
  const nextSupportBounds: Bounds2D = measuredSwing ? swingBounds : {
    minX: swingBounds.minX + (tx - swingFoot.footX),
    maxX: swingBounds.maxX + (tx - swingFoot.footX),
    minZ: swingBounds.minZ + (tz - swingFoot.footZ),
    maxZ: swingBounds.maxZ + (tz - swingFoot.footZ),
  };
  const newCenter = { x: tx, z: tz };

  // 双脚公共 AZR（两脚 CWC 的凸包）；load 反推 CoP 必须留在内缩后的 AZR 里。
  const azrPoly = convexHullXZ([...cornerPts(stanceBounds), ...cornerPts(nextSupportBounds)]);
  const halfOf = (b: Bounds2D): number => 0.5 * Math.min(b.maxX - b.minX, b.maxZ - b.minZ);
  const effMargin = Math.min(margin, 0.4 * Math.min(halfOf(stanceBounds), halfOf(nextSupportBounds)));
  const stanceInset = insetBounds(stanceBounds, effMargin);
  const stancePoly = cornerPts(stanceInset);
  const azrInset = convexHullXZ([...cornerPts(insetBounds(stanceBounds, effMargin)), ...cornerPts(insetBounds(nextSupportBounds, effMargin))]);

  const omega = lipmOmega(inp.comY);
  const dVec = { x: newCenter.x - stanceCenter.x, z: newCenter.z - stanceCenter.z };
  const dLen = Math.hypot(dVec.x, dVec.z);
  const loadCopAt = (T: number, u: number): { x: number; z: number } => {
    const s = smooth(u);
    const a = s - dsmooth(u) / (Math.max(0.05, T) * omega);
    return { x: stanceCenter.x + dVec.x * a, z: stanceCenter.z + dVec.z * a };
  };
  const loadFeasibleAt = (T: number): boolean => {
    if (dLen < 1e-4) return true;
    const n = 64;
    for (let i = 0; i <= n; i++) {
      if (azrMargin(loadCopAt(T, i / n), azrInset) < -1e-6) return false;
    }
    return true;
  };
  let minLoadTime = 0.05;
  if (dLen >= 1e-4) {
    minLoadTime = 3.0;
    for (let T = 0.10; T <= 3.0 + 1e-9; T += 0.05) {
      if (loadFeasibleAt(T)) { minLoadTime = T; break; }
    }
  }
  const loadFeasible = dLen < 1e-4 || loadFeasibleAt(tLoad);

  const phases: [TimelinePhase, TimelinePhase, TimelinePhase] = [
    { phase: 'transfer', t0: 0, t1: tTransfer, supportSide: inp.stance, xcomGoal: stanceCenter },
    { phase: 'swing', t0: tTransfer, t1: tTransfer + tSwing, supportSide: inp.stance, xcomGoal: stanceCenter },
    { phase: 'load', t0: tTransfer + tSwing, t1: total, supportSide: inp.swing, xcomGoal: newCenter },
  ];
  const xcom0 = xcomPoint(inp.com, inp.comY);
  const yaw0 = inp.bodyYaw;
  const yaw1 = inp.bodyYaw + dirSign * Math.abs(inp.stepYaw);

  const sample: TurnCycleTimeline['sample'] = (t: number) => {
    const tt = clamp(t, 0, total);
    const ph = tt < tTransfer ? phases[0] : tt < tTransfer + tSwing ? phases[1] : phases[2];
    const dur = Math.max(0, ph.t1 - ph.t0);
    const phaseT = tt - ph.t0;
    const phaseU = dur > 1e-9 ? clamp(phaseT / dur, 0, 1) : 1;
    let xi: { x: number; z: number };
    let dxi: { x: number; z: number } = { x: 0, z: 0 };
    if (ph.phase === 'transfer') {
      const s = smooth(phaseU);
      const ds = dur > 1e-9 ? dsmooth(phaseU) / dur : 0;
      xi = { x: mix(xcom0.x, stanceCenter.x, s), z: mix(xcom0.z, stanceCenter.z, s) };
      dxi = { x: (stanceCenter.x - xcom0.x) * ds, z: (stanceCenter.z - xcom0.z) * ds };
    } else if (ph.phase === 'swing') {
      xi = { x: stanceCenter.x, z: stanceCenter.z };
    } else {
      const s = smooth(phaseU);
      const ds = dur > 1e-9 ? dsmooth(phaseU) / dur : 0;
      xi = { x: mix(stanceCenter.x, newCenter.x, s), z: mix(stanceCenter.z, newCenter.z, s) };
      dxi = { x: dVec.x * ds, z: dVec.z * ds };
    }
    const rawCop = { x: xi.x - dxi.x / omega, z: xi.z - dxi.z / omega };
    const copRef = ph.phase === 'load'
      ? (azrInset.length >= 3 ? projectToPolygonXZ(rawCop, azrInset) : rawCop)
      : projectToPolygonXZ(rawCop, stancePoly);
    const yawU = smooth(tt / Math.max(1e-9, total));
    return {
      phase: ph.phase,
      phaseT,
      phaseU,
      xcomRef: xi,
      // load 反推 CoP 限制在双脚公共 AZR；transfer/swing 限制在支撑脚 CWC。
      copRef,
      xcomVelRef: dxi,
      yawRef: mix(yaw0, yaw1, yawU),
      supportSide: ph.supportSide,
    };
  };

  return {
    totalDuration: total,
    phases,
    width: base.width,
    swingTarget: { x: tx, z: tz, yaw: swingTargetYaw },
    nextSupportBounds,
    touchdownXcom,
    captureShift: { x: 0, z: 0 },
    feasible: loadFeasible && Number.isFinite(tx) && Number.isFinite(tz) && azrPoly.length >= 3,
    minLoadTime,
    loadFeasible,
    sample,
  };
}

/** 供诊断：新支撑脚 CWC 对落地 XCoM 的边距。 */
export function timelineCaptureMargin(tl: TurnCycleTimeline): number {
  return insideMargin(tl.touchdownXcom, tl.nextSupportBounds);
}
