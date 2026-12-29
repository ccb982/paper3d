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
  footL: { x: number; z: number };
  footR: { x: number; z: number };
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

/** 骨盆水平前向（世界 XZ）。行走/停步后脚可能外撇且左右外撇角不同，用脚平均前向判错步会把已对齐脚误判成 staggered。 */
function pelvisForwardXZ(w: World): { x: number; z: number } | null {
  const bi = w.body.indexByKey.get('torso');
  if (bi === undefined) return null;
  const q = w.body.bodies[bi]!.rotation();
  const n = Math.hypot(q.x, q.y, q.z, q.w) || 1;
  const x = q.x / n, y = q.y / n, z = q.z / n, ww = q.w / n;
  const fx = 1 - 2 * (y * y + z * z);
  const fz = 2 * (x * z - y * ww);
  const len = Math.hypot(fx, fz);
  if (len < 1e-4) return null;
  return { x: fx / len, z: fz / len };
}

export function readSquatStanceFrame(w: World): SquatStanceFrame {
  const mid = feetMidXZ(w.body);
  const fl = footForward(w, 'l');
  const fr = footForward(w, 'r');
  let fx = 0, fz = 0;
  if (fl && fr) { fx = fl.x + fr.x; fz = fl.z + fr.z; }
  else if (fl) { fx = fl.x; fz = fl.z; }
  else if (fr) { fx = fr.x; fz = fr.z; }
  const footLen = Math.hypot(fx, fz);
  if (footLen < 1e-4) { fx = 1; fz = 0; } else { fx /= footLen; fz /= footLen; }
  const footFwdX = fx, footFwdZ = fz;
  const footL = footXZ(w, 'l');
  const footR = footXZ(w, 'r');
  const lineX = footR.x - footL.x, lineZ = footR.z - footL.z;
  const lineLen = Math.hypot(lineX, lineZ);
  // 站姿朝向优先用骨盆水平前向（行走/停步实际朝向）。脚外撇角左右略有差异时，
  // 用脚平均前向算 along 会把“并排对齐但脚外撇不对称”误判为 staggered/错步。
  const pelv = pelvisForwardXZ(w);
  let nx = pelv ? pelv.x : footFwdX;
  let nz = pelv ? pelv.z : footFwdZ;
  if (!pelv && lineLen > 0.03) {
    nx = -lineZ / lineLen; nz = lineX / lineLen;
    if (nx * footFwdX + nz * footFwdZ < 0) { nx = -nx; nz = -nz; }
  }
  const walkAlong = lineX * nx + lineZ * nz;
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
    footL: { x: f.footL.x, z: f.footL.z }, footR: { x: f.footR.x, z: f.footR.z },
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


export interface JumpHome {
  midX: number;
  midZ: number;
  fwdX: number;
  fwdZ: number;
}

const _jumpHome = new WeakMap<World, JumpHome>();

export function ensureJumpHome(w: World): JumpHome {
  let h = _jumpHome.get(w);
  if (!h) {
    const f = readSquatStanceFrame(w);
    h = { midX: f.midX, midZ: f.midZ, fwdX: f.fwdX, fwdZ: f.fwdZ };
    _jumpHome.set(w, h);
  }
  return h;
}

export function getJumpHome(w: World): JumpHome | null {
  return _jumpHome.get(w) ?? null;
}

export function resetJumpHome(w: World): void {
  _jumpHome.delete(w);
}
