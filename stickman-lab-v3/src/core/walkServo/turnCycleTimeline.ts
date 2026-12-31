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
  /** load 起点取实测 XCoM（落地瞬间的 COM+vel/ω），而不是旧支撑脚脚心：
   *  避免 swing 期 COM 已有偏移时，load 参考突然回拉到旧脚心、骨盆 IK 反向拉拽。 */
  loadFromMeasuredXcom?: boolean;
  /** load 起点带实测 XCoM 初速度的权重（0=标准 smoothstep；0.4~0.6 减少起步跟踪误差）。 */
  loadInitialXcomVelGain?: number;
  /** 周期目标步宽（m，缺省用实测脚间距；引擎给固定值避免落地误差导致步宽逐周期塌缩）。 */
  targetWidth?: number;
  /** load 终点覆盖（世界 x,z）；缺省=新支撑脚脚心。末步用它把 load 终点设为双脚中点，直接交 hold。 */
  loadEnd?: { x: number; z: number };
  /** 摆动脚落点覆盖（世界 x,z）；弧线周期从实测支撑脚几何直接给出落点，替代原地槽位。 */
  swingTarget?: { x: number; z: number };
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

// 五次 Hermite：p(0)=0, p'(0)=m0, p''(0)=0, p(1)=dLen, p'(1)=0, p''(1)=0。
// m0=0 退化为标准 smoothstep；非零 m0 让参考以实测初速起步、平滑收敛到新支撑脚脚心。
const hermite = (u: number, d: number, m0: number): { p: number; dp: number } => {
  const c3 = 10 * d - 6 * m0, c4 = 8 * m0 - 15 * d, c5 = 6 * d - 3 * m0;
  const u2 = u * u;
  return {
    p: m0 * u + c3 * u2 * u + c4 * u2 * u2 + c5 * u2 * u2 * u,
    dp: m0 + 3 * c3 * u2 + 4 * c4 * u2 * u + 5 * c5 * u2 * u2,
  };
};

// 在归一化相位上展开两条基函数。实测步距与初速决定权重，承重期间无需重新生成整步。
const loadProfile = Array.from({ length: 73 }, (_, i) => ({
  dist: hermite(i / 72, 1, 0), velocity: hermite(i / 72, 0, 1),
}));
const loadDurations: number[] = [];
for (let t = 0.1; t <= 3.0 + 1e-9; t += 0.05) loadDurations.push(t);

/** 用本次接触的凸包与实测初速选取换重时长。所有 CoP 样本共线，凸包内只需检验两个极值。 */
export function loadReference(
  loadStart: { x: number; z: number }, loadEnd: { x: number; z: number },
  com: PlanarState, omega: number, azrPoly: Array<{ x: number; z: number }>, margin: number,
  velocityGain = 1,
) {
  const dVec = { x: loadEnd.x - loadStart.x, z: loadEnd.z - loadStart.z };
  const dLen = Math.hypot(dVec.x, dVec.z);
  const ux = dLen > 1e-9 ? dVec.x / dLen : 0;
  const uz = dLen > 1e-9 ? dVec.z / dLen : 0;
  // load 起点 XCoM 速度（用实测 COM 速度近似 xcomDot = v + a/ω ≈ v）。
  // 只沿两端连线保留初速分量。侧向初速仍需由反馈处理，起点 CoP 也要检查可行性。
  const v0g = Math.max(0, velocityGain);
  const v0d = dLen > 1e-9
    ? clamp(((com.vx ?? 0) * ux + (com.vz ?? 0) * uz) * v0g, -0.5, 0.5)
    : 0;
  const feasible = (duration: number): boolean => {
    if (dLen < 1e-4) return true;
    if (azrPoly.length < 3) return false;
    const m0 = v0d * duration;
    let min = Infinity, max = -Infinity;
    for (const { dist, velocity } of loadProfile) {
      const cop = dLen * dist.p + m0 * velocity.p - (dLen * dist.dp + m0 * velocity.dp) / (omega * duration);
      min = Math.min(min, cop);
      max = Math.max(max, cop);
    }
    const inside = (a: number) => azrMargin({ x: loadStart.x + ux * a, z: loadStart.z + uz * a }, azrPoly) >= margin - 1e-6;
    return inside(min) && inside(max);
  };
  return {
    minLoadTime: dLen < 1e-4 ? 0.05 : loadDurations.find(feasible) ?? 3,
    feasible,
    sample(u: number, duration: number) {
      const h = hermite(u, dLen, v0d * duration);
      return {
        xcomRef: { x: loadStart.x + ux * h.p, z: loadStart.z + uz * h.p },
        xcomVelRef: { x: ux * h.dp / duration, z: uz * h.dp / duration },
      };
    },
  };
}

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
    width: inp.targetWidth && inp.targetWidth > 0.05
      ? inp.targetWidth
      : Math.hypot(stanceFoot.footX - swingFoot.footX, stanceFoot.footZ - swingFoot.footZ),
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
  const tx = measuredSwing ? swingFoot.footX : inp.swingTarget ? inp.swingTarget.x : base.swingTarget.x;
  const tz = measuredSwing ? swingFoot.footZ : inp.swingTarget ? inp.swingTarget.z : base.swingTarget.z;
  const nextSupportBounds: Bounds2D = measuredSwing ? swingBounds : {
    minX: swingBounds.minX + (tx - swingFoot.footX),
    maxX: swingBounds.maxX + (tx - swingFoot.footX),
    minZ: swingBounds.minZ + (tz - swingFoot.footZ),
    maxZ: swingBounds.maxZ + (tz - swingFoot.footZ),
  };
  const newCenter = { x: tx, z: tz };
  const loadEnd = inp.loadEnd && Number.isFinite(inp.loadEnd.x) && Number.isFinite(inp.loadEnd.z)
    ? { x: inp.loadEnd.x, z: inp.loadEnd.z }
    : newCenter;

  // 实际接触多边形（优先 Stage0 supportPolygon；缺省退回 CWC 矩形）：
  // 转向时脚是旋转的，只用世界轴 AABB 会把对角虚大/边角高估，load CoP 可行性必须按真实凸包算。
  const polyOfFoot = (f: Stage0FootState): Array<{ x: number; z: number }> => {
    if (Array.isArray(f.supportPolygon) && f.supportPolygon.length >= 3) {
      return f.supportPolygon.map((q) => ({ x: q.x, z: q.z }));
    }
    return cornerPts(footBounds(f));
  };
  const stancePoly = polyOfFoot(stanceFoot);
  const targetPoly = polyOfFoot(swingFoot).map((p) => ({ x: p.x + (tx - swingFoot.footX), z: p.z + (tz - swingFoot.footZ) }));
  // 双脚公共 AZR（两脚实际接触多边形凸包）；load 反推 CoP 必须留在内缩 margin 后的 AZR 里。
  const azrPoly = convexHullXZ([...stancePoly, ...targetPoly]);
  const azrInset = azrPoly;
  const effMargin = margin;

  const omega = lipmOmega(inp.comY);
  const xcom0 = xcomPoint(inp.com, inp.comY);
  const loadStart = inp.loadFromMeasuredXcom ? xcom0 : stanceCenter;
  const load = loadReference(loadStart, loadEnd, inp.com, omega, azrPoly, effMargin,
    inp.loadFromMeasuredXcom ? inp.loadInitialXcomVelGain : 0);
  const minLoadTime = load.minLoadTime;
  const loadFeasible = load.feasible(tLoad);

  const phases: [TimelinePhase, TimelinePhase, TimelinePhase] = [
    { phase: 'transfer', t0: 0, t1: tTransfer, supportSide: inp.stance, xcomGoal: stanceCenter },
    { phase: 'swing', t0: tTransfer, t1: tTransfer + tSwing, supportSide: inp.stance, xcomGoal: stanceCenter },
    { phase: 'load', t0: tTransfer + tSwing, t1: total, supportSide: inp.swing, xcomGoal: loadEnd },
  ];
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
      const durL = Math.max(0.05, dur);
      const ref = load.sample(phaseU, durL);
      xi = ref.xcomRef;
      dxi = ref.xcomVelRef;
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
