import type { Body } from './body';

export interface XZ {
  x: number;
  z: number;
}

export function feetMidXZ(body: Body): XZ {
  const li = body.indexByKey.get('foot_l');
  const ri = body.indexByKey.get('foot_r');
  const pl = li !== undefined ? body.bodies[li]!.translation() : null;
  const pr = ri !== undefined ? body.bodies[ri]!.translation() : null;
  if (pl && pr) return { x: 0.5 * (pl.x + pr.x), z: 0.5 * (pl.z + pr.z) };
  if (pl) return { x: pl.x, z: pl.z };
  if (pr) return { x: pr.x, z: pr.z };
  return { x: 0, z: 0 };
}

export function relToWorldXZ(body: Body, rel: XZ): XZ {
  const m = feetMidXZ(body);
  return { x: m.x + rel.x, z: m.z + rel.z };
}

export function worldToRelXZ(body: Body, world: XZ): XZ {
  const m = feetMidXZ(body);
  return { x: world.x - m.x, z: world.z - m.z };
}
