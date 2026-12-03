import type { World } from '../world';

export interface FootPose {
  soleNormal: [number, number, number];
  worldTilt: number;
  worldRoll: number;
  worldPitch: number;
  relTilt: number;
  relRoll: number;
  relPitch: number;
  shankNormal: [number, number, number];
  shankWorldRoll: number;
  shankWorldPitch: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const qInv = (q: { x: number; y: number; z: number; w: number }): { x: number; y: number; z: number; w: number } => ({ x: -q.x, y: -q.y, z: -q.z, w: q.w });
const qMul = (a: { x: number; y: number; z: number; w: number }, b: { x: number; y: number; z: number; w: number }): { x: number; y: number; z: number; w: number } => ({
  x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
  y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
  z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
});
const qRot = (q: { x: number; y: number; z: number; w: number }, v: [number, number, number]): [number, number, number] => {
  const tx = 2 * (q.y * v[2] - q.z * v[1]);
  const ty = 2 * (q.z * v[0] - q.x * v[2]);
  const tz = 2 * (q.x * v[1] - q.y * v[0]);
  return [
    v[0] + q.w * tx + q.y * tz - q.z * ty,
    v[1] + q.w * ty + q.z * tx - q.x * tz,
    v[2] + q.w * tz + q.x * ty - q.y * tx,
  ];
};
const norm = (v: [number, number, number]): [number, number, number] => {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
};

export function estimateFootPose(w: World, side: 'l' | 'r'): FootPose {
  const fi = w.body.indexByKey.get(`foot_${side}`);
  const si = w.body.indexByKey.get(`shin_${side}`);
  const fq = fi === undefined ? { x: 0, y: 0, z: 0, w: 1 } : w.body.bodies[fi]!.rotation();
  const sq = si === undefined ? { x: 0, y: 0, z: 0, w: 1 } : w.body.bodies[si]!.rotation();
  const nRaw = qRot(fq, [0, 1, 0]);
  const soleNormal = nRaw[1] < 0 ? norm([-nRaw[0], -nRaw[1], -nRaw[2]]) : norm(nRaw);
  const worldTilt = Math.acos(clamp(soleNormal[1], -1, 1));
  const worldRoll = Math.atan2(soleNormal[0], soleNormal[1]);
  const worldPitch = Math.atan2(soleNormal[2], soleNormal[1]);
  const shankRaw = qRot(sq, [0, 1, 0]);
  const shankNormal = shankRaw[1] < 0 ? norm([-shankRaw[0], -shankRaw[1], -shankRaw[2]]) : norm(shankRaw);
  const shankWorldRoll = Math.atan2(shankNormal[0], shankNormal[1]);
  const shankWorldPitch = Math.atan2(shankNormal[2], shankNormal[1]);
  const qRel = qMul(qInv(sq), fq);
  const rRaw = qRot(qRel, [0, 1, 0]);
  const relNormal = rRaw[1] < 0 ? norm([-rRaw[0], -rRaw[1], -rRaw[2]]) : norm(rRaw);
  const relTilt = Math.acos(clamp(relNormal[1], -1, 1));
  const relRoll = Math.atan2(relNormal[0], relNormal[1]);
  const relPitch = Math.atan2(relNormal[2], relNormal[1]);
  return { soleNormal, worldTilt, worldRoll, worldPitch, relTilt, relRoll, relPitch, shankNormal, shankWorldRoll, shankWorldPitch };
}
