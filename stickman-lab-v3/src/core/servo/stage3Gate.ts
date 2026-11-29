import type { World } from '../world';
import type { Stage2State } from './stage2Detect';

export interface Stage3Gate {
  stable: boolean;
  reason: 'ok' | 'pose' | 'disturbance' | 'ankle' | 'contact';
  poseErr: number;
  disturbance: number;
  ankleSat: number;
  since: number;
}

const _gate = new WeakMap<World, Stage3Gate>();
const _candidate = new WeakMap<World, number>();
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export function updateStage3Gate(w: World, st: Stage2State): Stage3Gate {
  const poseTh = Math.abs(num('SQC_STAGE3_POSE_ERR', 0.10));
  const distTh = Math.abs(num('SQC_STAGE3_DIST', 0.08));
  const satTh = Math.abs(num('SQC_STAGE3_ANKLE_SAT', 0.75));
  const need = Math.abs(num('SQC_STAGE3_STABLE_TIME', 0.20));
  const reason: Stage3Gate['reason'] =
    st.poseErrMax > poseTh ? 'pose' :
    st.disturbanceNorm > distTh ? 'disturbance' :
    st.ankleSat > satTh ? 'ankle' :
    (!st.l.ankle.q || !st.r.ankle.q) ? 'contact' : 'ok';
  const prev = _gate.get(w);
  let stable = prev?.stable ?? false;
  let since = prev?.since ?? w.clock;
  if (reason !== 'ok') {
    stable = false;
    since = w.clock;
    _candidate.delete(w);
  } else {
    const c = _candidate.get(w) ?? w.clock;
    _candidate.set(w, c);
    if (w.clock - c >= need) stable = true;
    since = stable ? c : w.clock;
  }
  const g = { stable, reason, poseErr: st.poseErrMax, disturbance: st.disturbanceNorm, ankleSat: st.ankleSat, since };
  _gate.set(w, g);
  (globalThis as { __SQC_STAGE3_GATE?: unknown }).__SQC_STAGE3_GATE = g;
  return g;
}
