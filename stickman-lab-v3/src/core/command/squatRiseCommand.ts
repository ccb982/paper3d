import type { World } from '../world';
import type { CourtState } from '../court';
import { captureShankLeg, type ShankLegRef } from '../servo/shankIK';
import { getFootAnchor, anchorAnklePos } from '../servo/footGrip';

export type SquatPhase = 'hold' | 'upper' | 'hip' | 'leg' | 'stabilize' | 'done';

export interface SquatCommandTarget {
  phase: SquatPhase;
  phaseU: number;
  hipYTarget: number | null;
  trunkLift: number;
  trunkLean: number;
  spineTargets: { spine1: number; spine2: number; spine3: number } | null;
  neckTarget: number | null;
  levelHips: boolean;
  postureScale: number;
  hipFf: number;
  comTarget: { x: number; z: number };
  upperFreeze: boolean;
  riseU: number;
  footGate: boolean;
}

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const smooth = (u: number): number => {
  const x = clamp(u, 0, 1);
  return x * x * (3 - 2 * x);
};

export function buildSquatCommandTarget(
  w: World,
  st: CourtState,
  legRefs?: { l: ShankLegRef; r: ShankLegRef },
): SquatCommandTarget {
  const phase: SquatPhase = st.phase ?? 'hold';
  const phaseU = clamp(st.phaseU ?? 0, 0, 1);
  const footGate = st.footGate ?? true;
  if (phase === 'hold') {
    return {
      phase,
      phaseU,
      hipYTarget: null,
      trunkLift: 0,
      trunkLean: 0,
      spineTargets: null,
      neckTarget: null,
      levelHips: false,
      postureScale: 1,
      hipFf: 0,
      comTarget: { x: st.c0.x, z: st.c0.z },
      upperFreeze: true,
      riseU: 0,
      footGate,
    };
  }

  const refs = legRefs ?? { l: captureShankLeg(w, 'l'), r: captureShankLeg(w, 'r') };
  const us = smooth(phaseU);
  const sp = st.support;
  const centerX = sp ? 0.5 * (sp.minX + sp.maxX) : st.c0.x;
  const centerZ = sp ? 0.5 * (sp.minZ + sp.maxZ) : st.c0.z;
  const toeDir = sp && Math.abs(sp.maxX - sp.minX) > 1e-6 ? Math.sign(sp.maxX - sp.minX) : 1;
  const toeX = centerX + toeDir * 0.25 * Math.abs((sp?.maxX ?? centerX) - (sp?.minX ?? centerX));
  const trunkLift = 0;
  const trunkLean = 0;
  const spineTargets = st.standSpine ?? null;
  const neckTarget = st.standNeck ?? null;

  let comX = centerX;
  let comZ = centerZ;
  if (phase === 'upper') {
    comX = st.c0.x + us * (toeX - st.c0.x);
    comZ = st.c0.z + us * (centerZ - st.c0.z);
  } else if (phase === 'hip') {
    comX = toeX + us * (centerX - toeX);
  }

  const hipY0 = st.hipY0;
  const standY = st.standHipY;
  const midFrac = clamp(num('SQC_RISE_HIP_FRAC', 0.5), 0.1, 0.9);
  let hipYTarget: number | null = null;
  if (Number.isFinite(hipY0) && Number.isFinite(standY)) {
    const midY = hipY0! + midFrac * (standY! - hipY0!);
    if (phase === 'hip') hipYTarget = hipY0! + us * (midY - hipY0!);
    else if (phase === 'leg' || phase === 'stabilize' || phase === 'done') hipYTarget = midY + us * (standY! - midY);
    let limit = Infinity;
    for (const s of ['l', 'r'] as const) {
      const lr = refs[s];
      const fa = getFootAnchor(w, s);
      const tf = fa ? anchorAnklePos(fa) : lr.ankle;
      if (!tf) continue;
      const dx = tf.x - lr.hip.x;
      const dz = tf.z - lr.hip.z;
      const dMax = lr.l1 + lr.l2 - 0.02;
      const maxY = tf.y + Math.sqrt(Math.max(0, dMax * dMax - dx * dx - dz * dz));
      limit = Math.min(limit, maxY);
    }
    if (hipYTarget !== null && Number.isFinite(limit)) hipYTarget = Math.min(hipYTarget, limit);
  }

  const riseU = phase === 'upper' ? 0
    : phase === 'hip' ? 0.5 * phaseU
      : phase === 'leg' ? 0.5 + 0.5 * phaseU
        : 1;
  return {
    phase,
    phaseU,
    hipYTarget,
    trunkLift,
    trunkLean,
    spineTargets,
    neckTarget,
    levelHips: true,
    hipFf: phase === 'upper' || phase === 'hip' || phase === 'leg' ? num('SQC_RISE_HIP_FF', -60) : 0,
    postureScale: phase === 'upper'
      ? Math.abs(num('SQC_RISE_HOLD_POSTURE_SCALE', 10))
      : phase === 'hip' || phase === 'leg' ? Math.abs(num('SQC_RISE_POSTURE_SCALE', 6)) : 1,
    comTarget: { x: comX, z: comZ },
    upperFreeze: false,
    riseU,
    footGate,
  };
}
