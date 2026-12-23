import type { Body } from '../body';



/** 蹲下 p 路径（squatCourtSetup 按参数路径的关节角，文献：髋/膝/躯干同步）。
 *  目标：CoM 全程在脚掌内（标定路径实测 ±2cm），踝只做伺服残差。 */
interface PPathPoint {
  p: number; hip: number; knee: number; ankle: number;
  sp1: number; sp2: number; sp3: number; neck: number; shoulder: number;
  comX: number;
}
const PDEG = Math.PI / 180;
const PPATH_RAW: PPathPoint[] = [
  { p: 0.0, hip: 0, knee: 0, ankle: 0, sp1: -4.0, sp2: 5.7, sp3: -4.7, neck: 2.3, shoulder: 0, comX: 0.005 },
  { p: 0.1, hip: 11.5, knee: -11.3, ankle: 0, sp1: -6.4, sp2: 3.3, sp3: -7.1, neck: 2.3, shoulder: 2.9, comX: -0.002 },
  { p: 0.2, hip: 22.9, knee: -22.7, ankle: 0, sp1: -8.8, sp2: 0.9, sp3: -9.5, neck: 2.3, shoulder: 5.7, comX: -0.009 },
  { p: 0.3, hip: 34.4, knee: -34.0, ankle: 0, sp1: -11.2, sp2: -1.5, sp3: -11.9, neck: 2.3, shoulder: 8.6, comX: -0.014 },
  { p: 0.4, hip: 45.8, knee: -45.4, ankle: 0, sp1: -13.6, sp2: -3.9, sp3: -14.3, neck: 2.3, shoulder: 11.5, comX: -0.017 },
  { p: 0.5, hip: 57.3, knee: -56.7, ankle: 0, sp1: -16.0, sp2: -6.3, sp3: -16.7, neck: 2.3, shoulder: 14.3, comX: -0.019 },
  { p: 0.6, hip: 68.8, knee: -68.1, ankle: 0, sp1: -18.5, sp2: -8.7, sp3: -19.1, neck: 2.3, shoulder: 17.2, comX: -0.017 },
  { p: 0.7, hip: 80.2, knee: -79.4, ankle: 0, sp1: -20.9, sp2: -11.1, sp3: -21.5, neck: 2.3, shoulder: 20.1, comX: -0.012 },
  { p: 0.8, hip: 91.7, knee: -90.8, ankle: 0, sp1: -23.3, sp2: -13.5, sp3: -24.0, neck: 2.3, shoulder: 22.9, comX: -0.003 },
  { p: 0.9, hip: 103.1, knee: -102.1, ankle: 0, sp1: -25.7, sp2: -15.9, sp3: -26.4, neck: 2.3, shoulder: 25.8, comX: 0.010 },
  { p: 1.0, hip: 103.1, knee: -102.1, ankle: 0, sp1: -25.7, sp2: -15.9, sp3: -26.4, neck: 2.3, shoulder: 25.8, comX: 0.010 },   // ★ 正常蹲下标准：comY≈55.5cm
];
const PPATH: PPathPoint[] = PPATH_RAW.map((k) => ({
  ...k,
  hip: k.hip * PDEG, knee: k.knee * PDEG, ankle: k.ankle * PDEG,
  sp1: k.sp1 * PDEG, sp2: k.sp2 * PDEG, sp3: k.sp3 * PDEG,
  neck: k.neck * PDEG, shoulder: k.shoulder * PDEG,
}));
export const samplePPath = (p: number): PPathPoint => {
  const u = Math.max(0, Math.min(1, p));
  if (u <= 0) return PPATH[0]!;
  for (let i = 0; i < PPATH.length - 1; i++) {
    const a = PPATH[i]!, b = PPATH[i + 1]!;
    if (u > b.p) continue;
    const s = (u - a.p) / Math.max(1e-9, b.p - a.p);
    const mix = (x: number, y: number): number => x + (y - x) * s;
    return {
      p: u,
      hip: mix(a.hip, b.hip), knee: mix(a.knee, b.knee), ankle: mix(a.ankle, b.ankle),
      sp1: mix(a.sp1, b.sp1), sp2: mix(a.sp2, b.sp2), sp3: mix(a.sp3, b.sp3),
      neck: mix(a.neck, b.neck), shoulder: mix(a.shoulder, b.shoulder),
      comX: mix(a.comX, b.comX),
    };
  }
  return PPATH[PPATH.length - 1]!;
};



/** 左右轴 1 的公共基线（纯函数，蹲下/起立共用，不共享状态）。 */
export function axialBaselines(q0: Float64Array, body: Body): { hip1: number; knee1: number; foot1: number } {
  const idx = (n: string): number => body.dofByName(n, 1);
  const common = (a: number, b: number): number => (a >= 0 && b >= 0 ? 0.5 * (q0[a]! + q0[b]!) : 0);
  return {
    hip1: common(idx('hip_l'), idx('hip_r')),
    knee1: common(idx('knee_l'), idx('knee_r')),
    foot1: common(idx('foot_l'), idx('foot_r')),
  };
}

/** foot1 轴向配平：脚 yaw 抵消髋/膝轴向偏转。 */
export function foot1AxialTarget(commonFoot1: number, hipRel: number, kneeRel: number, cap = 0.09): number {
  return Math.max(-cap, Math.min(cap, commonFoot1 - hipRel - kneeRel));
}

/** 双脚中线 x（纯函数，世界位移后的相对基准）。 */
export function footMidX(body: Body): number {
  const l = body.indexByKey.get('foot_l');
  const r = body.indexByKey.get('foot_r');
  if (l === undefined || r === undefined) return 0;
  return 0.5 * (body.bodies[l]!.translation().x + body.bodies[r]!.translation().x);
}

/** 双脚中线 z（纯函数）。 */
export function footMidZ(body: Body): number {
  const l = body.indexByKey.get('foot_l');
  const r = body.indexByKey.get('foot_r');
  if (l === undefined || r === undefined) return 0;
  return 0.5 * (body.bodies[l]!.translation().z + body.bodies[r]!.translation().z);
}
