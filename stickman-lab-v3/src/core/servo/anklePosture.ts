import type { World } from '../world';
import type { Stage0State } from './pipelineTypes';
import { getFootAnchor } from './footGrip';
import { qConj, qMul, qToRotVec, type Quat } from '../quat';

export interface AnklePosture {
  active: boolean;
  ref0: number;
  ref2: number;
  q0: number;
  q2: number;
  v0: number;
  v2: number;
  posTau0: number;
  posTau2: number;
  pdTau0: number;
  pdTau2: number;
  tauAvail0: number;
  tauAvail2: number;
  kpPd: number;
  kdPd: number;
  kpPos: number;
  kdPos: number;
}

interface Hold {
  ref0: number;
  ref2: number;
  pitch0: number;
  t: number;
}
interface Cache {
  t: number;
  side: 'l' | 'r';
  out: AnklePosture;
}

const _hold = new WeakMap<World, Map<'l' | 'r', Hold>>();
const _cache = new WeakMap<World, Map<'l' | 'r', Cache>>();
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function resetAnklePosture(w: World): void {
  _hold.delete(w);
  _cache.delete(w);
}

export function getAnklePosture(w: World, st: Stage0State, side: 'l' | 'r'): AnklePosture {
  let cm = _cache.get(w);
  if (!cm) { cm = new Map(); _cache.set(w, cm); }
  const hit = cm.get(side);
  if (hit && hit.t === w.clock) return hit.out;

  const f = side === 'l' ? st.feet[0] : st.feet[1];
  const j0 = w.body.dofByName(`foot_${side}`, 0);
  const j2 = w.body.dofByName(`foot_${side}`, 2);
  const q0 = j0 >= 0 ? w.body.dofs[j0]!.angle : 0;
  const q2 = j2 >= 0 ? w.body.dofs[j2]!.angle : 0;
  const v0 = j0 >= 0 ? w.body.dofs[j0]!.vel : 0;
  const v2 = j2 >= 0 ? w.body.dofs[j2]!.vel : 0;
  const hq = w.body.dofByName(`hip_${side}`, 2);
  const hipQ = hq >= 0 ? Math.abs(w.body.dofs[hq]!.angle) : 0;
  const active = !!f.ankleRefReady && !!f.contact;
  const holdOn = num('SQC_ANKLE_HOLD', 1) !== 0;
  const releaseHip = Math.abs(num('SQC_ANKLE_HOLD_RELEASE_HIP', 0));

  let ref0 = f.ankleRef0 + (f.footTarget?.[0] ?? 0);
  let ref2 = f.ankleRef2 + (f.footTarget?.[2] ?? 0);
  const ikOn = num('SQC_ANKLE_IK', 1) !== 0;
  const worldIk = (globalThis as {
    __SQC_WORLD_IK?: Record<string, { qRef?: { foot0?: number; foot2?: number } }>;
  }).__SQC_WORLD_IK?.[side]?.qRef?.foot2;
  const k2Dof = w.body.dofs[w.body.dofByName(`knee_${side}`, 2)];
  const a2Dof = j2 >= 0 ? w.body.dofs[j2] : undefined;
  const kx = k2Dof ? k2Dof.anchorWorld[0]! : 0;
  const ky = k2Dof ? k2Dof.anchorWorld[1]! : 1;
  const ax = a2Dof ? a2Dof.anchorWorld[0]! : 0;
  const ay = a2Dof ? a2Dof.anchorWorld[1]! : 0;
  const nowPitch = Math.atan2(ax - kx, Math.max(1e-4, ky - ay));

  if (holdOn) {
    let hm = _hold.get(w);
    if (!hm) { hm = new Map(); _hold.set(w, hm); }
    let held = hm.get(side);
    const holdMax = Math.abs(num('SQC_ANKLE_HOLD_MAX_T', 0));
    const expired = holdMax > 0 && held !== undefined && w.clock - held.t > holdMax;
    if (!active || hipQ < releaseHip || expired) {
      hm.delete(side);
      held = undefined;
    }
    if (held === undefined) {
      held = { ref0: q0, ref2: q2, pitch0: nowPitch, t: w.clock };
      hm.set(side, held);
    }
    ref0 = held.ref0;
    ref2 = held.ref2;
  }
  if (ikOn && active) {
    if (Number.isFinite(worldIk)) {
      ref2 = worldIk!;
    } else if (holdOn) {
      const held = _hold.get(w)?.get(side);
      if (held) ref2 = held.ref2 + (nowPitch - held.pitch0);
    }
    if (j2 >= 0) {
      const d2 = w.body.dofs[j2]!;
      ref2 = clamp(ref2, d2.min, d2.max);
    }
    const anchor = getFootAnchor(w, side);
    if (anchor && j0 >= 0) {
      const fi = w.body.indexByKey.get(`foot_${side}`);
      if (fi !== undefined) {
        const qFoot = w.body.bodies[fi]!.rotation() as Quat;
        const qErr = qMul(qConj(qFoot), anchor.q as Quat);
        const rv = new Float64Array(3);
        qToRotVec(qErr, rv);
        const gain = Math.abs(num('SQC_ANKLE_ROLL_ERR_GAIN', 0.8));
        const cap = Math.abs(num('SQC_ANKLE_ROLL_ERR_CAP', 0.12));
        const d0 = w.body.dofs[j0]!;
        ref0 = clamp(q0 + clamp(gain * rv[0]!, -cap, cap), d0.min, d0.max);
      }
    }
    (globalThis as { __SQC_ANKLE_IK?: unknown }).__SQC_ANKLE_IK = {
      ...((globalThis as { __SQC_ANKLE_IK?: Record<string, unknown> }).__SQC_ANKLE_IK ?? {}),
      [side]: { ref0: +ref0.toFixed(4), q0: +q0.toFixed(4), ref2: +ref2.toFixed(4), q2: +q2.toFixed(4), src: Number.isFinite(worldIk) ? 'worldIk+roll' : 'pitch+roll' },
    };
  }

  const kpPd = Math.abs(num('SQC_ANKLE_PD_KP', 120));
  const kdPd = Math.abs(num('SQC_ANKLE_PD_KD', 6));
  const kpPos = Math.abs(num('SQC_ANKLE_POS_KP', 1000));
  const kdPos = Math.abs(num('SQC_ANKLE_POS_KD', 2));
  const capPos = Math.max(1, Math.abs(num('SQC_ANKLE_POS_CAP', 400)));
  const posOn = num('SQC_ANKLE_POS_HOLD', 1) !== 0 && active;
  const posTau0 = posOn ? clamp(kpPos * (ref0 - q0) - kdPos * v0, -capPos, capPos) : 0;
  const posTau2 = posOn ? clamp(kpPos * (ref2 - q2) - kdPos * v2, -capPos, capPos) : 0;
  const tauMax0 = j0 >= 0 ? Math.max(1, Math.abs(w.body.dofs[j0]!.tauMax)) : 1;
  const tauMax2 = j2 >= 0 ? Math.max(1, Math.abs(w.body.dofs[j2]!.tauMax)) : 1;
  const pdTau0 = clamp(kpPd * (ref0 - q0) - kdPd * v0, -tauMax0, tauMax0);
  const pdTau2 = clamp(kpPd * (ref2 - q2) - kdPd * v2, -tauMax2, tauMax2);

  const out: AnklePosture = {
    active, ref0, ref2, q0, q2, v0, v2,
    posTau0, posTau2, pdTau0, pdTau2,
    tauAvail0: Math.max(0, tauMax0 - Math.abs(posTau0)),
    tauAvail2: Math.max(0, tauMax2 - Math.abs(posTau2)),
    kpPd, kdPd, kpPos, kdPos,
  };
  cm.set(side, { t: w.clock, side, out });
  (globalThis as { __SQC_ANKLE_POSTURE?: unknown }).__SQC_ANKLE_POSTURE = {
    ...((globalThis as { __SQC_ANKLE_POSTURE?: Record<string, unknown> }).__SQC_ANKLE_POSTURE ?? {}),
    [side]: {
      active: active ? 1 : 0, ref0: +ref0.toFixed(4), ref2: +ref2.toFixed(4),
      q0: +q0.toFixed(4), q2: +q2.toFixed(4), posTau0: +posTau0.toFixed(1), posTau2: +posTau2.toFixed(1),
      tauAvail0: +out.tauAvail0.toFixed(1), tauAvail2: +out.tauAvail2.toFixed(1),
    },
  };
  return out;
}
