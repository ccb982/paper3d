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
  /** 两脚的实测中心。回中时优先调载荷，避免在两脚内侧边缘互相施压。 */
  centers?: readonly [P2, P2];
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
  const lo = clamp(Math.min(inp.share2Min, inp.share2Max), 0, 1);
  const hi = clamp(Math.max(inp.share2Min, inp.share2Max), 0, 1);
  let target1 = inp.target, target2 = inp.target;
  if (inp.centers) {
    // 沿脚心连线的分量用载荷比例实现，剩下的偏移由两脚共同承担。
    // 投影和下方的交替求解仍服从各脚支撑区与载荷上下限。
    const [a, b] = inp.centers;
    const vx = b.x - a.x, vz = b.z - a.z;
    const dx = inp.target.x - a.x, dz = inp.target.z - a.z;
    const vv = vx * vx + vz * vz;
    const t = clamp(vv > 1e-10 ? (dx * vx + dz * vz) / vv : .5, lo, hi);
    target1 = { x: a.x + dx - vx * t, z: a.z + dz - vz * t };
    target2 = { x: b.x + dx - vx * t, z: b.z + dz - vz * t };
  }
  const a0 = projectToPolygonXZ(target1, inp.poly1);
  const b0 = projectToPolygonXZ(target2, inp.poly2);
  let share2 = 0.5;
  const vx0 = b0.x - a0.x, vz0 = b0.z - a0.z;
  const vv0 = vx0 * vx0 + vz0 * vz0;
  if (vv0 > 1e-10) share2 = clamp(((inp.target.x - a0.x) * vx0 + (inp.target.z - a0.z) * vz0) / vv0, 0, 1);
  share2 = clamp(share2, lo, hi);
  if (!inp.iterate) return { cop1: a0, cop2: b0, share1: 1 - share2, share2 };
  // 可达总 CoP 集合 = 两脚支撑多边形的凸包。期望 CoP 落在凸包外时，上面的
  // “各自投影 + 线段 share” 会停在凸包内部（用不满最远那只脚）⇒ 交替最小化
  // (share, cop1, cop2) 让加权总 CoP 收敛到真正的凸包最近点。
  // 固定 share 时对 c1/c2 的更新是精确投影；固定 c1/c2 时 share 是闭式最小二乘。
  let aP: P2 = a0, bP: P2 = b0;
  for (let it = 0; it < 24; it++) {
    const w1 = 1 - share2, w2 = share2;
    if (w2 > 1e-6) {
      bP = projectToPolygonXZ({
        x: (inp.target.x - w1 * aP.x) / w2, z: (inp.target.z - w1 * aP.z) / w2,
      }, inp.poly2);
    }
    if (w1 > 1e-6) {
      aP = projectToPolygonXZ({
        x: (inp.target.x - w2 * bP.x) / w1, z: (inp.target.z - w2 * bP.z) / w1,
      }, inp.poly1);
    }
    const vx = bP.x - aP.x, vz = bP.z - aP.z;
    const vv = vx * vx + vz * vz;
    let next = share2;
    if (vv > 1e-12) {
      next = clamp(((inp.target.x - aP.x) * vx + (inp.target.z - aP.z) * vz) / vv, lo, hi);
    }
    const ex = inp.target.x - ((1 - next) * aP.x + next * bP.x);
    const ez = inp.target.z - ((1 - next) * aP.z + next * bP.z);
    share2 = next;
    if (ex * ex + ez * ez < 1e-12) break;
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


export interface SupportFootRegionLike {
  contact?: boolean;
  supportPolygon?: Array<{ x: number; z: number }>;
  supportMinX?: number;
  supportMaxX?: number;
  supportMinZ?: number;
  supportMaxZ?: number;
  cwc?: { copMinX?: number; copMaxX?: number; copMinZ?: number; copMaxZ?: number };
}

/** 2D (x,z) 凸包（Andrew monotone chain），逆时针/顺时针无关，供 AZR 与余量计算共用。 */
export function convexHullXZ(points: Array<{ x: number; z: number }>): Array<{ x: number; z: number }> {
  const pts = points
    .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.z))
    .map((p) => ({ x: p.x, z: p.z }))
    .sort((a, b) => (a.x === b.x ? a.z - b.z : a.x - b.x));
  if (pts.length <= 1) return pts;
  const cross = (o: { x: number; z: number }, a: { x: number; z: number }, b: { x: number; z: number }): number =>
    (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x);
  const lower: Array<{ x: number; z: number }> = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 1e-12) lower.pop();
    lower.push(p);
  }
  const upper: Array<{ x: number; z: number }> = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 1e-12) upper.pop();
    upper.push(p);
  }
  lower.pop(); upper.pop();
  return lower.concat(upper);
}

function footRegionCorners(f: SupportFootRegionLike, inset: number): Array<{ x: number; z: number }> {
  const m = Math.max(0, inset);
  const c = f.cwc;
  const useCwc = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  if (useCwc(c?.copMinX) && useCwc(c?.copMaxX) && useCwc(c?.copMinZ) && useCwc(c?.copMaxZ)
    && c!.copMaxX! > c!.copMinX! && c!.copMaxZ! > c!.copMinZ!) {
    const x0 = c!.copMinX! + m, x1 = c!.copMaxX! - m, z0 = c!.copMinZ! + m, z1 = c!.copMaxZ! - m;
    const xa = Math.min(x0, x1), xb = Math.max(x0, x1), za = Math.min(z0, z1), zb = Math.max(z0, z1);
    return [{ x: xa, z: za }, { x: xb, z: za }, { x: xb, z: zb }, { x: xa, z: zb }];
  }
  if (Array.isArray(f.supportPolygon) && f.supportPolygon.length >= 3) {
    return f.supportPolygon.map((p) => ({ x: p.x, z: p.z }));
  }
  const x0 = Number(f.supportMinX), x1 = Number(f.supportMaxX), z0 = Number(f.supportMinZ), z1 = Number(f.supportMaxZ);
  if ([x0, x1, z0, z1].every(Number.isFinite) && x1 > x0 && z1 > z0) {
    const xa = x0 + m, xb = x1 - m, za = z0 + m, zb = z1 - m;
    if (xb > xa && zb > za) return [{ x: xa, z: za }, { x: xb, z: za }, { x: xb, z: zb }, { x: xa, z: zb }];
  }
  return [];
}

/**
 * 双/单支撑 Allowable ZMP Region（AZR）：当前接触脚公共支撑可行区（世界 x,z 凸包）。
 * 论文（MDPI 2018 Turning Gait）指出转向双支撑两脚 yaw 不同时，AZR 必须取两脚公共支撑区，
 * 不能只看单一支撑脚 AABB；本函数供命令层/Stage1/诊断共用。
 */
export function buildAllowableZmpRegion(
  feet: readonly SupportFootRegionLike[],
  inset = 0,
): Array<{ x: number; z: number }> {
  const pts: Array<{ x: number; z: number }> = [];
  for (const f of feet) {
    if (f.contact === false) continue;
    pts.push(...footRegionCorners(f, inset));
  }
  return convexHullXZ(pts);
}

/** 点到 AZR 凸包的有符号边距（内正外负），用于统一支撑余量诊断/门控。 */
export function azrMargin(point: { x: number; z: number }, polygon: Array<{ x: number; z: number }>): number {
  if (polygon.length < 3) return -1;
  // 凸包方向：用面积符号决定内侧法线方向。
  let area = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!, b = polygon[(i + 1) % polygon.length]!;
    area += a.x * b.z - b.x * a.z;
  }
  const sign = area >= 0 ? 1 : -1;
  let minD = Infinity;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!, b = polygon[(i + 1) % polygon.length]!;
    const ex = b.x - a.x, ez = b.z - a.z;
    const len = Math.hypot(ex, ez);
    if (len < 1e-9) continue;
    // 2D 有符号距离：左侧为正（面积正时为多边形内部）。
    const d = (sign * (ex * (point.z - a.z) - ez * (point.x - a.x))) / len;
    minD = Math.min(minD, d);
  }
  return Number.isFinite(minD) ? minD : -1; // 内部边距取正（距离边界最小值）
}


/**
 * 由站姿 Stage0 支撑 AABB 半宽（含 toe-out 投影）反解脚掌局部半长/半宽。
 * 行走/转向/站立共用同一几何约定，避免各层重复写投影反解。
 */
export function estimateFootLocalHalfExtents(
  footHalfX: number,
  footHalfZ: number,
  footYawRef: { l: number; r: number },
): { localL: number; localW: number } {
  const th = Math.max(Math.abs(footYawRef.l), Math.abs(footYawRef.r), 0.08);
  const ct = Math.cos(th), st = Math.sin(th), c2 = Math.cos(2 * th) || 1;
  return {
    localL: Math.max(0.08, Math.min(0.25, (ct * footHalfX - st * footHalfZ) / c2)),
    localW: Math.max(0.02, Math.min(0.15, (-st * footHalfX + ct * footHalfZ) / c2)),
  };
}
