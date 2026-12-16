import type { World } from '../world';
import { captureShankLeg, solveShankIKToFoot, type ShankLegRef } from './shankIK';
import { qInvRotateVec, qRotateVec } from '../quat';

export interface FootAnchor {
  side: 'l' | 'r';
  t: number;
  pos: { x: number; y: number; z: number };
  ref: ShankLegRef;
  foot1: number;
  q: { x: number; y: number; z: number; w: number };
}

export interface FootAnchorQRef {
  hip0: number;
  hip2: number;
  knee0: number;
  knee2: number;
  foot0: number;
  foot1: number;
  foot2: number;
}

const _anchors = new WeakMap<World, Map<'l' | 'r', FootAnchor>>();

function store(w: World): Map<'l' | 'r', FootAnchor> {
  let m = _anchors.get(w);
  if (!m) { m = new Map(); _anchors.set(w, m); }
  return m;
}

function footBody(w: World, side: 'l' | 'r'): { p: { x: number; y: number; z: number }; q: { x: number; y: number; z: number; w: number } } | null {
  const bi = w.body.indexByKey.get(`foot_${side}`);
  if (bi === undefined) return null;
  const b = w.body.bodies[bi]!;
  const p = b.translation();
  const q = b.rotation();
  return { p: { x: p.x, y: p.y, z: p.z }, q: { x: q.x, y: q.y, z: q.z, w: q.w } };
}

export function updateFootAnchor(w: World, side: 'l' | 'r', supportActive: boolean, enabled: boolean, flat = true): FootAnchor | null {
  const m = store(w);
  if (!enabled || !supportActive || (!flat && !m.has(side))) {
    m.delete(side);
    return null;
  }
  let a = m.get(side);
  if (a) return a;
  const fb = footBody(w, side);
  if (!fb) return null;
  const f1 = w.body.dofByName(`foot_${side}`, 1);
  a = {
    side,
    t: w.clock,
    pos: fb.p,
    ref: captureShankLeg(w, side),
    foot1: f1 >= 0 ? w.body.dofs[f1]!.angle : 0,
    q: { ...fb.q },
  };
  m.set(side, a);
  return a;
}

export function anchorQRef(w: World, a: FootAnchor): FootAnchorQRef | null {
  const h2 = w.body.dofByName(`hip_${a.side}`, 2);
  if (h2 < 0) return null;
  const h = w.body.dofs[h2]!.anchorWorld;
  const hip = { x: h[0]!, y: h[1]!, z: h[2]! };
  const sol = solveShankIKToFoot(w, a.ref, hip, a.pos);
  return {
    hip0: a.ref.qHip0,
    hip2: sol.hip2,
    knee0: a.ref.qKnee0,
    knee2: sol.knee2,
    foot0: sol.foot0,
    foot1: a.foot1,
    foot2: sol.foot2,
  };
}

export function getFootAnchor(w: World, side: 'l' | 'r'): FootAnchor | null {
  return _anchors.get(w)?.get(side) ?? null;
}

export function resetFootAnchors(w: World): void {
  _anchors.delete(w);
  delete (globalThis as { __SQC_FOOT_ANCHOR?: unknown }).__SQC_FOOT_ANCHOR;
}

/** anchor.pos 是脚刚体位置；腿 IK 目标是踝点，先转换到 anchor.q 下的脚局部偏移。 */
export function anchorAnklePos(a: FootAnchor): { x: number; y: number; z: number } {
  const dx = a.ref.ankle.x - a.pos.x;
  const dy = a.ref.ankle.y - a.pos.y;
  const dz = a.ref.ankle.z - a.pos.z;
  const local = new Float64Array(3);
  qInvRotateVec(a.q, dx, dy, dz, local);
  const rot = new Float64Array(3);
  qRotateVec(a.q, local[0]!, local[1]!, local[2]!, rot);
  return { x: a.pos.x + rot[0]!, y: a.pos.y + rot[1]!, z: a.pos.z + rot[2]! };
}

export function publishFootAnchors(w: World): void {
  const m = _anchors.get(w);
  const out: Partial<Record<'l' | 'r', FootAnchorQRef & { active: number; t: number; pos: FootAnchor['pos']; err: number }>> = {};
  if (m) {
    for (const side of ['l', 'r'] as const) {
      const a = m.get(side);
      if (!a) continue;
      const q = anchorQRef(w, a);
      const fb = footBody(w, side);
      if (q) out[side] = {
        ...q, active: 1, t: a.t, pos: a.pos,
        err: fb ? Math.hypot(fb.p.x - a.pos.x, fb.p.y - a.pos.y, fb.p.z - a.pos.z) : 0,
      };
    }
  }
  (globalThis as { __SQC_FOOT_ANCHOR?: unknown }).__SQC_FOOT_ANCHOR = out;
}
