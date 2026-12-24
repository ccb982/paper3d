import type { World } from './world';
import type { Stage0State } from './servo/pipelineTypes';

export interface P2 { x: number; z: number; }

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

const cross2 = (o: P2, a: P2, b: P2): number => (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x);

const hullXZ = (raw: readonly P2[]): P2[] => {
  const pts = raw.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.z)).sort((a, b) => a.x - b.x || a.z - b.z);
  const uniq: P2[] = [];
  for (const p of pts) {
    const q = uniq[uniq.length - 1];
    if (!q || Math.hypot(p.x - q.x, p.z - q.z) > 1e-7) uniq.push(p);
  }
  if (uniq.length <= 2) return uniq;
  const lo: P2[] = [], hi: P2[] = [];
  for (const p of uniq) { while (lo.length >= 2 && cross2(lo[lo.length - 2]!, lo[lo.length - 1]!, p) <= 1e-12) lo.pop(); lo.push(p); }
  for (let i = uniq.length - 1; i >= 0; i--) { const p = uniq[i]!; while (hi.length >= 2 && cross2(hi[hi.length - 2]!, hi[hi.length - 1]!, p) <= 1e-12) hi.pop(); hi.push(p); }
  hi.pop(); lo.pop();
  return lo.concat(hi);
};

const footRange = (f: Stage0State['feet'][number]): { minX: number; maxX: number; minZ: number; maxZ: number } => {
  let minX = Number(f.supportMinX), maxX = Number(f.supportMaxX);
  let minZ = Number(f.supportMinZ), maxZ = Number(f.supportMaxZ);
  if (!Number.isFinite(minX) || !Number.isFinite(maxX) || maxX - minX < 0.02) {
    const hx = Math.max(0.02, Math.abs(Number(f.halfX) || 0.08));
    minX = f.footX - hx; maxX = f.footX + hx;
  }
  if (!Number.isFinite(minZ) || !Number.isFinite(maxZ) || maxZ - minZ < 0.02) {
    const hz = Math.max(0.02, Math.abs(Number(f.halfZ) || 0.04));
    minZ = f.footZ - hz; maxZ = f.footZ + hz;
  }
  return { minX, maxX, minZ, maxZ };
};

const rectPoly = (r: { minX: number; maxX: number; minZ: number; maxZ: number }): P2[] => [
  { x: r.minX, z: r.minZ }, { x: r.maxX, z: r.minZ }, { x: r.maxX, z: r.maxZ }, { x: r.minX, z: r.maxZ },
];

const rawPoly = (f: Stage0State['feet'][number] | undefined, r: { minX: number; maxX: number; minZ: number; maxZ: number }): P2[] => {
  if (!f) return rectPoly(r);
  const p = (f.supportPolygon ?? []).filter((q) => Number.isFinite(q.x) && Number.isFinite(q.z)).map((q) => ({ x: q.x, z: q.z }));
  const h = hullXZ(p);
  return h.length >= 3 ? h : rectPoly(r);
};

export const pointPolyMargin = (p: P2, poly: readonly P2[]): number => {
  if (poly.length < 2) return 0;
  if (poly.length === 2) {
    const a = poly[0]!, b = poly[1]!;
    const vx = b.x - a.x, vz = b.z - a.z, vv = vx * vx + vz * vz;
    const t = vv > 1e-18 ? clamp(((p.x - a.x) * vx + (p.z - a.z) * vz) / vv, 0, 1) : 0;
    return Math.hypot(p.x - (a.x + vx * t), p.z - (a.z + vz * t));
  }
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    area += a.x * b.z - b.x * a.z;
  }
  const ccw = area >= 0;
  let minD = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    const vx = b.x - a.x, vz = b.z - a.z;
    const len = Math.hypot(vx, vz) || 1e-9;
    const cross = (vx * (p.z - a.z) - vz * (p.x - a.x)) / len;
    const d = ccw ? cross : -cross;
    if (d < minD) minD = d;
  }
  return minD;
};

export const projectPolyMargin = (p: P2, poly: readonly P2[], margin: number): P2 => {
  if (poly.length === 0) return p;
  if (poly.length === 1) return poly[0]!;
  if (poly.length === 2) {
    const a = poly[0]!, b = poly[1]!;
    const vx = b.x - a.x, vz = b.z - a.z, vv = vx * vx + vz * vz;
    const t = vv > 1e-18 ? clamp(((p.x - a.x) * vx + (p.z - a.z) * vz) / vv, 0, 1) : 0;
    return { x: a.x + vx * t, z: a.z + vz * t };
  }
  // project inside first
  let q = { ...p };
  if (pointPolyMargin(p, poly) < 0) {
    let best = poly[0]!, bestD = Infinity;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
      const vx = b.x - a.x, vz = b.z - a.z, vv = vx * vx + vz * vz;
      const t = vv > 1e-18 ? clamp(((p.x - a.x) * vx + (p.z - a.z) * vz) / vv, 0, 1) : 0;
      const c = { x: a.x + vx * t, z: a.z + vz * t };
      const dd = (c.x - p.x) ** 2 + (c.z - p.z) ** 2;
      if (dd < bestD) { bestD = dd; best = c; }
    }
    q = best;
  }
  if (margin <= 0 || pointPolyMargin(q, poly) >= margin) return q;
  let area = 0, cx = 0, cz = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    const cr = a.x * b.z - b.x * a.z;
    area += cr; cx += (a.x + b.x) * cr; cz += (a.z + b.z) * cr;
  }
  const c: P2 = Math.abs(area) > 1e-12
    ? { x: cx / (3 * area), z: cz / (3 * area) }
    : { x: poly.reduce((a, v) => a + v.x, 0) / poly.length, z: poly.reduce((a, v) => a + v.z, 0) / poly.length };
  if (pointPolyMargin(c, poly) < margin) return c;
  let lo = 0, hi = 1;
  for (let i = 0; i < 12; i++) {
    const t = (lo + hi) * 0.5;
    const m = pointPolyMargin({ x: q.x + (c.x - q.x) * t, z: q.z + (c.z - q.z) * t }, poly);
    if (m >= margin) lo = t; else hi = t;
  }
  return { x: q.x + (c.x - q.x) * lo, z: q.z + (c.z - q.z) * lo };
};

export interface StandSupportGeometry {
  hull: P2[];
  polyL: P2[];
  polyR: P2[];
  centroid: P2;
  inradius: number;
  targetMargin: number;
  footMargin: number;
  footInradius: number;
}

/** 读实际满足 Stage0 的支撑几何；不改变支撑求解，只提供统一站姿几何与余量。 */
export function standSupportGeometry(st: Stage0State): StandSupportGeometry {
  const feet = st.feet;
  const activeL = !!feet[0]?.contact && feet[0].state !== 'airborne';
  const activeR = !!feet[1]?.contact && feet[1].state !== 'airborne';
  const rL = footRange(feet[0]);
  const rR = footRange(feet[1]);
  const polyL = rawPoly(feet[0], rL);
  const polyR = rawPoly(feet[1], rR);
  const hull = hullXZ([...(activeL ? polyL : []), ...(activeR ? polyR : [])]);
  let area = 0, cx = 0, cz = 0;
  if (hull.length >= 3) {
    for (let i = 0; i < hull.length; i++) {
      const a = hull[i]!, b = hull[(i + 1) % hull.length]!;
      const cr = a.x * b.z - b.x * a.z;
      area += cr; cx += (a.x + b.x) * cr; cz += (a.z + b.z) * cr;
    }
  }
  const centroid: P2 = Math.abs(area) > 1e-12
    ? { x: cx / (3 * area), z: cz / (3 * area) }
    : { x: hull.reduce((a, v) => a + v.x, 0) / Math.max(1, hull.length), z: hull.reduce((a, v) => a + v.z, 0) / Math.max(1, hull.length) };
  const inradius = Math.max(0, pointPolyMargin(centroid, hull));
  const cL = polyL.reduce((a, v) => a + v.x, 0) / Math.max(1, polyL.length);
  const cZL = polyL.reduce((a, v) => a + v.z, 0) / Math.max(1, polyL.length);
  const cR = polyR.reduce((a, v) => a + v.x, 0) / Math.max(1, polyR.length);
  const cZR = polyR.reduce((a, v) => a + v.z, 0) / Math.max(1, polyR.length);
  const footInradius = Math.max(0, Math.min(pointPolyMargin({ x: cL, z: cZL }, polyL), pointPolyMargin({ x: cR, z: cZR }, polyR)));
  const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
  const marginFrac = Math.max(0, Number(env.SQC_STAND_POLY_MARGIN_FRAC ?? 0.35));
  const marginMax = Math.max(0, Number(env.SQC_STAND_POLY_MARGIN_MAX ?? 0.015));
  const marginMin = Math.max(0, Number(env.SQC_STAND_POLY_MARGIN_MIN ?? 0.004));
  const targetMargin = Math.min(marginMax, Math.max(marginMin, inradius * marginFrac));
  const footFrac = Math.max(0, Number(env.SQC_STAND_FOOT_MARGIN_FRAC ?? 0.25));
  const footMax = Math.max(0, Number(env.SQC_STAND_FOOT_MARGIN_MAX ?? 0.012));
  const footMargin = Math.min(footMax, Math.max(marginMin, footInradius * footFrac));
  return { hull, polyL, polyR, centroid, inradius, targetMargin, footMargin, footInradius };
}

/** 只写诊断快照；不参与控制器写手。 */
export function publishStandMargins(w: World, st: Stage0State, geo: StandSupportGeometry, copTarget?: P2 | null): void {
  const com = { x: st.comX, z: st.comZ };
  const comVX = st.comVX, comVZ = st.comVZ;
  const om = Math.sqrt(9.81 / Math.max(0.3, st.comY));
  const xcom = { x: st.comX + comVX / om, z: st.comZ + comVZ / om };
  const feet = st.feet;
  const fz0 = Math.max(0, Number(feet[0]?.fz) || 0), fz1 = Math.max(0, Number(feet[1]?.fz) || 0);
  const copAct = fz0 + fz1 > 1
    ? { x: (fz0 * Number(feet[0]?.copX ?? 0) + fz1 * Number(feet[1]?.copX ?? 0)) / (fz0 + fz1), z: (fz0 * Number(feet[0]?.copZ ?? 0) + fz1 * Number(feet[1]?.copZ ?? 0)) / (fz0 + fz1) }
    : { x: NaN, z: NaN };
  const target = copTarget && Number.isFinite(copTarget.x + copTarget.z) ? copTarget : null;
  (globalThis as { __SQC_STAND_MARGIN?: unknown }).__SQC_STAND_MARGIN = {
    t: +w.clock.toFixed(3),
    supportCenter: [+geo.centroid.x.toFixed(4), +geo.centroid.z.toFixed(4)],
    inradius: +geo.inradius.toFixed(4),
    targetMargin: +geo.targetMargin.toFixed(4),
    footMargin: +geo.footMargin.toFixed(4),
    footInradius: +geo.footInradius.toFixed(4),
    com: [+com.x.toFixed(4), +com.z.toFixed(4)],
    xcom: [+xcom.x.toFixed(4), +xcom.z.toFixed(4)],
    copActual: [Number.isFinite(copAct.x) ? +copAct.x.toFixed(4) : null, Number.isFinite(copAct.z) ? +copAct.z.toFixed(4) : null],
    copTarget: target ? [+target.x.toFixed(4), +target.z.toFixed(4)] : null,
    comMargin: +pointPolyMargin(com, geo.hull).toFixed(4),
    xcomMargin: +pointPolyMargin(xcom, geo.hull).toFixed(4),
    copActualMargin: Number.isFinite(copAct.x) ? +pointPolyMargin(copAct, geo.hull).toFixed(4) : null,
    copTargetMargin: target ? +pointPolyMargin(target, geo.hull).toFixed(4) : null,
    footCopMargin: [
      +pointPolyMargin({ x: Number(feet[0]?.copX ?? 0), z: Number(feet[0]?.copZ ?? 0) }, geo.polyL).toFixed(4),
      +pointPolyMargin({ x: Number(feet[1]?.copX ?? 0), z: Number(feet[1]?.copZ ?? 0) }, geo.polyR).toFixed(4),
    ],
    footFzShare: [+(fz0 / Math.max(1, fz0 + fz1)).toFixed(3), +(fz1 / Math.max(1, fz0 + fz1)).toFixed(3)],
    hull: geo.hull.map((p) => [+p.x.toFixed(3), +p.z.toFixed(3)]),
  };
}
