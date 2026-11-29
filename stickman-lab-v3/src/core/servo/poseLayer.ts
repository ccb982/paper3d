import type { World } from '../world';
import { propose, PRI } from '../proposalBus';

export interface PoseRefValue {
  dof: number;
  rad: number;
  kp: number;
  kd: number;
  src: string;
  pri: number;
}

const _refs = new WeakMap<World, Map<number, PoseRefValue>>();

function store(w: World): Map<number, PoseRefValue> {
  let m = _refs.get(w);
  if (!m) { m = new Map(); _refs.set(w, m); }
  return m;
}

export function resetPoseRefs(w: World): void { _refs.delete(w); }

export function setPoseRef(w: World, v: PoseRefValue): void {
  store(w).set(v.dof, v);
}

export function publishPoseRefs(w: World): void {
  const m = _refs.get(w);
  if (!m) return;
  for (const v of m.values()) {
    if (!Number.isFinite(v.rad)) continue;
    propose({ dof: v.dof, kind: 'angle', pri: v.pri ?? PRI.direct, rad: v.rad, kp: v.kp, kd: v.kd, src: v.src });
  }
  resetPoseRefs(w);
}
