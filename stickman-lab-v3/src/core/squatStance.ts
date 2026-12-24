import type { World } from './world';
import { feetMidXZ } from './feetFrame';

export interface SquatStanceFrame {
  midX: number;
  midZ: number;
  fwdX: number;
  fwdZ: number;
  yaw: number;
  footFwdX: number;
  footFwdZ: number;
  lineX: number;
  lineZ: number;
  walkAlong: number;
  footL: { x: number; z: number };
  footR: { x: number; z: number };
  leftLocal: { x: number; z: number };
  rightLocal: { x: number; z: number };
}

export interface SquatStanceIntent {
  qStand: Float64Array;
  asymmetric: boolean;
  midX: number;
  midZ: number;
  fwdX: number;
  fwdZ: number;
  yaw: number;
  hipL: { x: number; y: number; z: number };
  hipR: { x: number; y: number; z: number };
}

const byWorld = new WeakMap<World, SquatStanceIntent>();

function footForward(w: World, side: 'l' | 'r'): { x: number; z: number } | null {
  const bi = w.body.indexByKey.get(`foot_${side}`);
  if (bi === undefined) return null;
  const q = w.body.bodies[bi]!.rotation();
  const n = Math.hypot(q.x, q.y, q.z, q.w) || 1;
  const x = q.x / n, y = q.y / n, z = q.z / n, ww = q.w / n;
  return {
    x: 1 - 2 * (y * y + z * z),
    z: 2 * (x * z - y * ww),
  };
}

function footXZ(w: World, side: 'l' | 'r'): { x: number; z: number } {
  const bi = w.body.indexByKey.get(`foot_${side}`);
  if (bi === undefined) return { x: 0, z: 0 };
  const p = w.body.bodies[bi]!.translation();
  return { x: p.x, z: p.z };
}

export function readSquatStanceFrame(w: World): SquatStanceFrame {
  const mid = feetMidXZ(w.body);
  const fl = footForward(w, 'l');
  const fr = footForward(w, 'r');
  let fx = 0, fz = 0;
  if (fl && fr) { fx = fl.x + fr.x; fz = fl.z + fr.z; }
  else if (fl) { fx = fl.x; fz = fl.z; }
  else if (fr) { fx = fr.x; fz = fr.z; }
  const len = Math.hypot(fx, fz);
  if (len < 1e-4) { fx = 1; fz = 0; } else { fx /= len; fz /= len; }
  const footFwdX = fx, footFwdZ = fz;
  const footL = footXZ(w, 'l');
  const footR = footXZ(w, 'r');
  const lineX = footR.x - footL.x, lineZ = footR.z - footL.z;
  const lineLen = Math.hypot(lineX, lineZ);
  // 站姿朝向 = 双脚连线的法方向（取与双脚实际前向同号的一侧）；脚偏/错步不再用脚 quat 平均作蹲姿轴。
  let nx = footFwdX, nz = footFwdZ;
  if (lineLen > 0.03) {
    nx = -lineZ / lineLen; nz = lineX / lineLen;
    if (nx * footFwdX + nz * footFwdZ < 0) { nx = -nx; nz = -nz; }
  }
  const walkAlong = lineX * footFwdX + lineZ * footFwdZ;
  const local = (p: { x: number; z: number }) => {
    const dx = p.x - mid.x, dz = p.z - mid.z;
    return { x: dx * nx + dz * nz, z: -dx * nz + dz * nx };
  };
  return {
    midX: mid.x, midZ: mid.z, fwdX: nx, fwdZ: nz, yaw: Math.atan2(nz, nx),
    footFwdX, footFwdZ, lineX: lineX / (lineLen || 1), lineZ: lineZ / (lineLen || 1), walkAlong,
    footL, footR, leftLocal: local(footL), rightLocal: local(footR),
  };
}

export function stanceLocalToWorldXZ(w: World, x: number, z: number): { x: number; z: number } {
  const f = readSquatStanceFrame(w);
  return {
    x: f.midX + f.fwdX * x - f.fwdZ * z,
    z: f.midZ + f.fwdZ * x + f.fwdX * z,
  };
}

export function worldToStanceLocalXZ(w: World, x: number, z: number): { x: number; z: number } {
  const f = readSquatStanceFrame(w);
  const dx = x - f.midX, dz = z - f.midZ;
  return { x: dx * f.fwdX + dz * f.fwdZ, z: -dx * f.fwdZ + dz * f.fwdX };
}

export function captureSquatStanceIntent(w: World, qStand: Float64Array): SquatStanceIntent {
  const f = readSquatStanceFrame(w);
  const asymmetric = Math.abs(f.walkAlong) > 0.02;
  const hipAt = (side: 'l' | 'r'): { x: number; y: number; z: number } => {
    const i = w.body.dofByName(`hip_${side}`, 2);
    if (i < 0) return { x: 0, y: 0.9, z: 0 };
    const a = w.body.dofs[i]!.anchorWorld;
    const dx = a[0]! - f.midX, dz = a[2]! - f.midZ;
    return { x: dx * f.fwdX + dz * f.fwdZ, y: a[1]!, z: -dx * f.fwdZ + dz * f.fwdX };
  };
  const intent: SquatStanceIntent = {
    qStand: new Float64Array(qStand),
    asymmetric,
    midX: f.midX, midZ: f.midZ, fwdX: f.fwdX, fwdZ: f.fwdZ, yaw: f.yaw,
    hipL: hipAt('l'), hipR: hipAt('r'),
  };
  byWorld.set(w, intent);
  return intent;
}

export function getSquatStanceIntent(w: World): SquatStanceIntent | null {
  return byWorld.get(w) ?? null;
}

export function resetSquatStanceIntent(w: World): void {
  byWorld.delete(w);
}
