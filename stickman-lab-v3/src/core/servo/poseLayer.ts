import type { World } from '../world';
import { propose, PRI } from '../proposalBus';

export interface PoseRefValue {
  dof: number;
  rad: number;
  kp: number;
  kd: number;
  src: string;
  pri: number;
  qdRef?: number;
  qddPlan?: number;
}

const _refs = new WeakMap<World, Map<number, PoseRefValue>>();
const _last = new WeakMap<World, Map<number, PoseRefValue>>();
const _lastT = new WeakMap<World, number>();

function store(w: World): Map<number, PoseRefValue> {
  let m = _refs.get(w);
  if (!m) { m = new Map(); _refs.set(w, m); }
  return m;
}

export function resetPoseRefs(w: World): void { _refs.delete(w); }

export function setPoseRef(w: World, v: PoseRefValue): void {
  store(w).set(v.dof, v);
  const g = globalThis as { __SQC_POSE_DEBUG?: Record<string, unknown> };
  g.__SQC_POSE_DEBUG = g.__SQC_POSE_DEBUG ?? {};
  g.__SQC_POSE_DEBUG[String(v.dof)] = { rad: v.rad, src: v.src, kp: v.kp, kd: v.kd };
}

export function publishPoseRefs(w: World): void {
  const m = _refs.get(w);
  if (!m) return;
  const last = _last.get(w) ?? new Map<number, PoseRefValue>();
  const t = w.clock;
  const dt = Math.max(1e-4, Math.min(0.05, t - (_lastT.get(w) ?? t) || 1 / 60));
  for (const v of m.values()) {
    if (!Number.isFinite(v.rad)) continue;
    const prev = last.get(v.dof);
    const qd = prev ? (v.rad - prev.rad) / dt : 0;
    const qdd = prev?.qdRef !== undefined ? (qd - prev.qdRef) / dt : 0;
    const out = { ...v, qdRef: qd, qddPlan: qdd };
    propose({ dof: v.dof, kind: 'angle', pri: v.pri ?? PRI.direct, rad: v.rad, kp: v.kp, kd: v.kd, src: v.src });
    last.set(v.dof, out);
  }
  _lastT.set(w, t);
  _last.set(w, last);
  resetPoseRefs(w);
}

export function getLastPoseRefs(w: World): Map<number, PoseRefValue> {
  return _last.get(w) ?? new Map();
}
