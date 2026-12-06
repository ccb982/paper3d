import type { World } from '../world';
import { propose, PRI } from '../proposalBus';
import { limitPoseGain } from './humanLimits';

export interface PoseRefValue {
  dof: number;
  rad: number;
  kp: number;
  kd: number;
  src: string;
  pri: number;
  ff?: number;
}

const _refs = new WeakMap<World, Map<number, PoseRefValue>>();
const _last = new WeakMap<World, Map<number, PoseRefValue>>();
const _ik = new WeakMap<World, Map<number, number>>();

function store(w: World): Map<number, PoseRefValue> {
  let m = _refs.get(w);
  if (!m) { m = new Map(); _refs.set(w, m); }
  return m;
}

export function resetPoseRefs(w: World): void { _refs.delete(w); _ik.delete(w); }
export function recordIkRef(w: World, dof: number, rad: number): void {
  let m = _ik.get(w);
  if (!m) { m = new Map(); _ik.set(w, m); }
  const prev = m.get(dof);
  const maxStep = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_IK_REF_MAX_STEP ?? 0.03));
  if (prev !== undefined && Math.abs(rad - prev) > maxStep) {
    const g = globalThis as { __SQC_IK_REF_REJECT?: Record<string, number> };
    g.__SQC_IK_REF_REJECT = g.__SQC_IK_REF_REJECT ?? {};
    g.__SQC_IK_REF_REJECT[String(dof)] = rad - prev;
    return;
  }
  m.set(dof, rad);
}
export function getLastIkRefs(w: World): Map<number, number> { return _ik.get(w) ?? new Map(); }

export function setPoseRef(w: World, v: PoseRefValue): void {
  store(w).set(v.dof, v);
  const g = globalThis as {
    __SQC_POSE_DEBUG?: Record<string, unknown>;
    __SQC_CMD_AUDIT?: { t: number; items: Record<string, Array<Record<string, unknown>>> };
  };
  g.__SQC_POSE_DEBUG = g.__SQC_POSE_DEBUG ?? {};
  g.__SQC_POSE_DEBUG[String(v.dof)] = { rad: v.rad, src: v.src, kp: v.kp, kd: v.kd };
  let audit = g.__SQC_CMD_AUDIT;
  if (!audit || audit.t !== w.clock) {
    audit = { t: w.clock, items: {} };
    g.__SQC_CMD_AUDIT = audit;
  }
  const key = String(v.dof);
  (audit.items[key] ??= []).push({
    src: v.src, rad: v.rad, kp: v.kp, kd: v.kd, pri: v.pri, kind: 'pose',
  });
}

export function publishPoseRefs(w: World): void {
  const m = _refs.get(w);
  if (!m) return;
  for (const v of m.values()) {
    if (!Number.isFinite(v.rad)) continue;
    const pd = v.ff !== undefined && Math.abs(v.ff) > 1e-9;
    propose({ dof: v.dof, kind: pd ? 'pd' : 'angle', pri: v.pri ?? PRI.direct, rad: v.rad, kp: v.kp, kd: v.kd, tau: v.ff, src: v.src });
  }
  _last.set(w, new Map(m));
  resetPoseRefs(w);
}

export function getLastPoseRefs(w: World): Map<number, PoseRefValue> {
  return _last.get(w) ?? new Map();
}
