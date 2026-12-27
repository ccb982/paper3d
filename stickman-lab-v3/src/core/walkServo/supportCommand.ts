/**
 * 行走/转动命令层 · 支撑与 CoP/COM 目标分配（纯函数，无状态）
 *
 * 这里只产生命令层目标（CoP、share、COM/骨盆参考偏移），执行器仍为 PD。
 * 从 FastWalkEngine 抽出，便于单测与后续统一 StepCommand/SupportCommand 接口。
 */

export interface P2 {
  x: number;
  z: number;
}

export const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** 点到凸多边形（或线段/点）的最近点；与 FastWalkEngine 原实现同口径。 */
export function projectToPolygonXZ(p: P2, poly: readonly P2[]): P2 {
  if (poly.length === 0) return p;
  if (poly.length === 1) return { x: poly[0]!.x, z: poly[0]!.z };
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    area += a.x * b.z - b.x * a.z;
  }
  const ccw = area >= 0;
  if (poly.length >= 3) {
    let inside = true;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
      const cr = (b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x);
      if ((ccw && cr < -1e-9) || (!ccw && cr > 1e-9)) { inside = false; break; }
    }
    if (inside) return p;
  }
  let best = { x: poly[0]!.x, z: poly[0]!.z }, bestD = Infinity;
  const nSeg = poly.length === 2 ? 1 : poly.length;
  for (let i = 0; i < nSeg; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    const vx = b.x - a.x, vz = b.z - a.z;
    const vv = vx * vx + vz * vz;
    const t = vv > 1e-18 ? clamp(((p.x - a.x) * vx + (p.z - a.z) * vz) / vv, 0, 1) : 0;
    const c = { x: a.x + vx * t, z: a.z + vz * t };
    const dd = (c.x - p.x) ** 2 + (c.z - p.z) ** 2;
    if (dd < bestD) { bestD = dd; best = c; }
  }
  return best;
}

export interface TwoFootCopInput {
  /** 期望总 CoP（世界系）。 */
  target: P2;
  /** 两脚支撑多边形（顺序与结果 c1/c2 一致）。 */
  poly1: readonly P2[];
  poly2: readonly P2[];
  /** 第二脚 share 的允许范围（单/双支撑阶段门控后的结果）。 */
  share2Min: number;
  share2Max: number;
  /** 转动双支撑：固定 share 后交替修正两脚 CoP，让加权总 CoP 命中目标。 */
  iterate: boolean;
}

export interface TwoFootCopResult {
  cop1: P2;
  cop2: P2;
  share1: number;
  share2: number;
}

/**
 * 两脚 CoP/share 分配：
 * 先投影目标到两脚多边形、按投影参数求 share，再（可选）在固定 share 下迭代修正两脚 CoP。
 */
export function allocateTwoFootCop(inp: TwoFootCopInput): TwoFootCopResult {
  const a = projectToPolygonXZ(inp.target, inp.poly1);
  const b = projectToPolygonXZ(inp.target, inp.poly2);
  let share2 = 0.5;
  const vx = b.x - a.x, vz = b.z - a.z;
  const vv = vx * vx + vz * vz;
  if (vv > 1e-10) share2 = clamp(((inp.target.x - a.x) * vx + (inp.target.z - a.z) * vz) / vv, 0, 1);
  share2 = clamp(share2, inp.share2Min, inp.share2Max);
  let aP: P2 = a, bP: P2 = b;
  if (inp.iterate && share2 > 1e-4 && share2 < 1 - 1e-4) {
    const w1 = 1 - share2, w2 = share2;
    for (let it = 0; it < 6; it++) {
      const ex = inp.target.x - (w1 * aP.x + w2 * bP.x);
      const ez = inp.target.z - (w1 * aP.z + w2 * bP.z);
      if (ex * ex + ez * ez < 1e-10) break;
      aP = projectToPolygonXZ({ x: aP.x + (ex / w1) * 0.5, z: aP.z + (ez / w1) * 0.5 }, inp.poly1);
      bP = projectToPolygonXZ({ x: bP.x + (ex / w2) * 0.5, z: bP.z + (ez / w2) * 0.5 }, inp.poly2);
    }
  }
  return { cop1: aP, cop2: bP, share1: 1 - share2, share2 };
}

export interface ComCenterInput {
  base: P2;
  foot: P2;
  com: { x: number; z: number; vx?: number; vz?: number };
  kp: number;
  kd: number;
  clamp: number;
  integ?: P2;
}

/** 双支撑 COM 回中：在 base 目标上叠加 COM→脚心误差/速度阻尼（以及可选积分项）。 */
export function comCenterTarget(inp: ComCenterInput): P2 {
  const ix = inp.integ?.x ?? 0, iz = inp.integ?.z ?? 0;
  const dx = inp.kp * (inp.foot.x - inp.com.x) - inp.kd * (inp.com.vx ?? 0) + ix;
  const dz = inp.kp * (inp.foot.z - inp.com.z) - inp.kd * (inp.com.vz ?? 0) + iz;
  return {
    x: inp.base.x + clamp(dx, -inp.clamp, inp.clamp),
    z: inp.base.z + clamp(dz, -inp.clamp, inp.clamp),
  };
}

/**
 * 单支撑摆动腿质量前馈：摆动脚相对支撑脚伸得越远，整机 COM 越偏向摆动侧；
 * 骨盆单支撑目标向反方向预偏置（按支撑→摆动向量），把实测 COM 拉回支撑脚心。
 */
export function swingComCompensation(input: {
  stanceFoot: P2;
  swingFoot: P2;
  gain: number;
  clamp: number;
}): P2 {
  const x = input.gain * (input.stanceFoot.x - input.swingFoot.x);
  const z = input.gain * (input.stanceFoot.z - input.swingFoot.z);
  const c = Math.max(0, input.clamp);
  return { x: clamp(x, -c, c), z: clamp(z, -c, c) };
}

/**
 * 脚掌名义支撑矩形内、朝 center 方向且留 margin 的点（脚局部系精确射线交）。
 * foot.yaw 为脚朝向；localL/localW 为脚掌局部半长/半宽。
 */
export function turnSupportInnerLocal(
  foot: { x: number; z: number; yaw?: number },
  center: P2,
  margin: number,
  localL: number,
  localW: number,
): P2 {
  const yaw = Number.isFinite(foot.yaw) ? foot.yaw! : 0;
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const dx = center.x - foot.x, dz = center.z - foot.z;
  const lu = c * dx - s * dz, lv = s * dx + c * dz;
  const m = Math.max(0.005, margin);
  const hL = Math.max(0.02, localL - m);
  const hW = Math.max(0.008, localW - m);
  const len = Math.hypot(lu, lv);
  if (len < 1e-4) return { x: foot.x, z: foot.z };
  const ux = lu / len, uz = lv / len;
  const tu = Math.abs(ux) > 1e-9 ? hL / Math.abs(ux) : Infinity;
  const tv = Math.abs(uz) > 1e-9 ? hW / Math.abs(uz) : Infinity;
  const t = Math.max(0, Math.min(len, tu, tv));
  const ou = ux * t, ov = uz * t;
  return { x: foot.x + c * ou + s * ov, z: foot.z - s * ou + c * ov };
}
