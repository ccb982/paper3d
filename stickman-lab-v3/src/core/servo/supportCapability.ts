import type { Stage0FootState, Stage0State } from './pipelineTypes';

export interface FootSupportCapability {
  side: 'l' | 'r';
  contact: boolean;
  copEdge: number;
  copMarginX: number;
  copMarginZ: number;
  frictionRatio: number;
  frictionHeadroom: number;
  torqueUtil: number;
  torqueHeadroom: number;
  gripOk: boolean;
  xcomX: number;
  xcomZ: number;
  xcomMargin: number;
  captureHeadroom: number;
}

export interface SupportCapabilitySnapshot {
  t: number;
  omega: number;
  comX: number;
  comY: number;
  comZ: number;
  comVX: number;
  comVZ: number;
  feet: [FootSupportCapability, FootSupportCapability];
  supportMinX: number;
  supportMaxX: number;
  supportMinZ: number;
  supportMaxZ: number;
  doubleSupport: boolean;
  supportSide: 'l' | 'r' | 'both' | 'none';
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const numEnv = (env: Record<string, string | undefined> | undefined, k: string, d: number): number => {
  const v = Number(env?.[k]);
  return Number.isFinite(v) ? v : d;
};

/** 统一单脚能力快照：只读 Stage0 + 执行器力矩，不写控制目标。 */
export function computeFootSupportCapability(
  foot: Stage0FootState,
  input: {
    comX: number; comY: number; comZ: number; comVX: number; comVZ: number;
    copMargin: number; mu: number; appliedTorque: (name: string, axis: number) => number; tauMax: (name: string, axis: number) => number;
    xcomX: number; xcomZ: number;
  },
): FootSupportCapability {
  const margin = Math.max(0, input.copMargin);
  const copMarginX = Math.min(foot.copX - (foot.supportMinX + margin), (foot.supportMaxX - margin) - foot.copX);
  const copMarginZ = Math.min(foot.copZ - (foot.supportMinZ + margin), (foot.supportMaxZ - margin) - foot.copZ);
  const copEdge = Math.min(copMarginX, copMarginZ);
  const cw = foot.sensor.contactWrench;
  const ft = Math.hypot(cw.fx, cw.fy);
  const fz = Math.max(0, foot.sensor.fz);
  const frictionRatio = foot.contact && fz > 5 ? ft / Math.max(1, input.mu * fz) : 0;
  let torqueUtil = 0;
  for (const sd of ['l', 'r'] as const) {
    for (const [nm, ax] of [['hip', 0], ['hip', 2], ['knee', 2], ['foot', 0], ['foot', 2]] as const) {
      const name = `${nm}_${sd}` as 'hip_l' | 'hip_r' | 'knee_l' | 'knee_r' | 'foot_l' | 'foot_r';
      torqueUtil = Math.max(torqueUtil, Math.abs(input.appliedTorque(name, ax)) / Math.max(1, input.tauMax(name, ax)));
    }
  }
  const xcomMargin = Math.min(input.xcomX - (foot.supportMinX + margin), (foot.supportMaxX - margin) - input.xcomX, input.xcomZ - (foot.supportMinZ + margin), (foot.supportMaxZ - margin) - input.xcomZ);
  return {
    side: foot.side, contact: foot.contact, copEdge, copMarginX, copMarginZ,
    frictionRatio, frictionHeadroom: clamp(1 - frictionRatio, 0, 1),
    torqueUtil, torqueHeadroom: clamp(1 - torqueUtil, 0, 1),
    gripOk: foot.gripOk !== false, xcomX: input.xcomX, xcomZ: input.xcomZ,
    xcomMargin, captureHeadroom: Math.min(copEdge, xcomMargin),
  };
}

export function computeSupportCapabilitySnapshot(
  st: Stage0State,
  input: {
    t: number; appliedTorque: (name: string, axis: number) => number; tauMax: (name: string, axis: number) => number;
    env?: Record<string, string | undefined>;
  },
): SupportCapabilitySnapshot {
  const env = input.env ?? (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  const omega = Math.sqrt(9.81 / Math.max(0.3, st.comY));
  const xcomX = st.comX + st.comVX / omega;
  const xcomZ = st.comZ + st.comVZ / omega;
  const mu = Math.max(0.1, numEnv(env, 'SQC_STAGE0_MU', 0.8));
  const singleMargin = numEnv(env, 'SQC_FAST_SINGLE_COP_MARGIN', 0.025);
  const bothMargin = numEnv(env, 'SQC_FAST_COP_MARGIN', 0.035);
  const activeL = st.feet[0].contact, activeR = st.feet[1].contact;
  const feet = st.feet.map((f) => computeFootSupportCapability(f, {
    comX: st.comX, comY: st.comY, comZ: st.comZ, comVX: st.comVX, comVZ: st.comVZ,
    copMargin: activeL && activeR ? bothMargin : singleMargin, mu,
    appliedTorque: input.appliedTorque, tauMax: input.tauMax, xcomX, xcomZ,
  })) as [FootSupportCapability, FootSupportCapability];
  const feetForHull = st.feet.filter((f) => f.contact);
  const supportMinX = feetForHull.length ? Math.min(...feetForHull.map((f) => f.supportMinX)) : 0;
  const supportMaxX = feetForHull.length ? Math.max(...feetForHull.map((f) => f.supportMaxX)) : 0;
  const supportMinZ = feetForHull.length ? Math.min(...feetForHull.map((f) => f.supportMinZ)) : 0;
  const supportMaxZ = feetForHull.length ? Math.max(...feetForHull.map((f) => f.supportMaxZ)) : 0;
  return {
    t: input.t, omega, comX: st.comX, comY: st.comY, comZ: st.comZ, comVX: st.comVX, comVZ: st.comVZ,
    feet, supportMinX, supportMaxX, supportMinZ, supportMaxZ,
    doubleSupport: activeL && activeR, supportSide: activeL && activeR ? 'both' : activeL ? 'l' : activeR ? 'r' : 'none',
  };
}
