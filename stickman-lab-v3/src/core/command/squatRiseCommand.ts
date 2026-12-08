import type { World } from '../world';
import type { CourtState } from '../court';
import { captureShankLeg, type ShankLegRef } from '../servo/shankIK';
import { getFootAnchor, anchorAnklePos } from '../servo/footGrip';

export interface SquatCommandTarget {
  phase: 'hold' | 'rise' | 'done';
  hipYTarget: number | null;
  postureScale: number;
  comTarget: { x: number; z: number };
  upperFreeze: boolean;
  riseU: number;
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
  const phase: 'hold' | 'rise' | 'done' = st.phase ?? 'hold';
  if (phase === 'hold') {
    return {
      phase: 'hold',
      hipYTarget: null,
      postureScale: 1,
      comTarget: { x: st.c0.x, z: st.c0.z },
      upperFreeze: true,
      riseU: 0,
    };
  }

  const refs = legRefs ?? { l: captureShankLeg(w, 'l'), r: captureShankLeg(w, 'r') };
  const riseU = clamp(st.riseU ?? 0, 0, 1);
  const us = smooth(riseU);
  const hipY0 = st.hipY0;
  const standY = st.standHipY;
  let hipYTarget: number | null = null;
  if (Number.isFinite(hipY0) && Number.isFinite(standY)) {
    hipYTarget = hipY0! + us * (standY! - hipY0!);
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
    if (Number.isFinite(limit)) hipYTarget = Math.min(hipYTarget, limit);
  }

  const sp = st.support;
  const centerX = sp ? 0.5 * (sp.minX + sp.maxX) : st.c0.x;
  const centerZ = sp ? 0.5 * (sp.minZ + sp.maxZ) : st.c0.z;
  return {
    phase,
    hipYTarget,
    postureScale: Math.abs(num('SQC_RISE_POSTURE_SCALE', 2)),
    comTarget: {
      x: st.c0.x + us * (centerX - st.c0.x),
      z: st.c0.z + us * (centerZ - st.c0.z),
    },
    upperFreeze: false,
    riseU,
  };
}
