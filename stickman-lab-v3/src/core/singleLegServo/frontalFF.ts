import type { World } from '../world';
import type { Stage0State } from '../servo/pipelineTypes';
import { sampleFootContact } from '../servo/footContact';
import { detectHipBalance } from '../riseServo/hipBalance';

const num = (k: string, d: number): number => {
  const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env;
  const v = Number(env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export interface FrontalFFInput {
  world: World;
  dt: number;
  stage0: Stage0State;
  stance: 'l' | 'r';
  preload: number;
  live: boolean;
  targetAbd?: number;
  hipShareOverride?: number;
}

export interface FrontalFFOutput {
  hipFF: number;
  spineFF: number;
  mAbdLive: number;
  mAbdTarget: number;
  demand: number;
  hipShare: number;
  trunkShare: number;
  demandVsReserve: number;
  hipSign: number;
  spineSign: number;
}

interface FrontalState {
  hipFF: number;
  spineFF: number;
}

const _state = new WeakMap<World, FrontalState>();

function stateOf(w: World): FrontalState {
  let s = _state.get(w);
  if (!s) { s = { hipFF: 0, spineFF: 0 }; _state.set(w, s); }
  return s;
}

export function resetFrontalFF(w: World): void {
  _state.delete(w);
}

export function computeFrontalFF(inp: FrontalFFInput): FrontalFFOutput {
  const { world: w, dt, stage0: st0, stance } = inp;
  const fl = sampleFootContact(w, 'l');
  const fr = sampleFootContact(w, 'r');
  const fi = stance === 'l' ? 0 : 1;
  const foot = st0.feet[fi]!;
  const hb = detectHipBalance({
    world: w,
    dt,
    st0,
    st1: null,
    fl,
    fr,
    xcomZ: st0.comZ,
    copZ: Number.isFinite(foot.copZ) ? foot.copZ : foot.footZ,
    copMarginZ: Number.isFinite(foot.sensor.copMarginZ) ? foot.sensor.copMarginZ : 0,
    comZ: st0.comZ,
    comVZ: st0.comVZ,
    trunkRoll: st0.pelvisRoll,
    frameRollError: st0.frameRollError,
    singleSupportSide: stance,
  });
  const hipDof = w.body.dofByName(`hip_${stance}`, 0);
  const hipZ = hipDof >= 0 ? (w.body.dofs[hipDof]!.anchorWorld[2] ?? 0) : 0;
  const mg = Math.max(1, w.sk.massTotal * 9.81);
  const mAbdTarget = inp.targetAbd && inp.targetAbd > 0
    ? inp.targetAbd
    : mg * clamp(Math.abs(foot.footZ - hipZ), 0.02, 0.12);
  const mAbdLiveRaw = Math.abs(stance === 'l' ? hb.mAbdL : hb.mAbdR);
  const mAbdLive = Math.min(mAbdLiveRaw, mAbdTarget * 2.0);
  const preload = clamp(inp.preload, 0, 1);
  const preloadDemand = mAbdTarget * preload;
  let demand: number;
  if (!inp.live) demand = Math.max(mAbdLive, preloadDemand * 0.9);
  else demand = mAbdLive > 2 ? Math.max(mAbdLive, mAbdTarget * 0.35 * preload) : mAbdTarget * preload;
  demand *= Math.abs(num('SQC_SLS_DEMAND_SCALE', 0.5));
  const rollErr = Number.isFinite(st0.frameRollError) ? st0.frameRollError : 0;
  const hipShareSharp = Number(inp.hipShareOverride);
  const hipShare = Number.isFinite(hipShareSharp)
    ? clamp(hipShareSharp, 0.55, 1)
    : clamp(num('SQC_SLS_HIP_SHARE', 0.85) - Math.abs(rollErr) * num('SQC_SLS_HIP_ROLL_K', 1.0), 0.55, 1);
  const trunkShare = 1 - hipShare;
  const hipSign = (stance === 'l' ? 1 : -1) * (num('SQC_SLS_HIP_SIGN', 1) >= 0 ? 1 : -1);
  const spineSign = (stance === 'l' ? 1 : -1) * (num('SQC_SLS_SPINE_SIGN', 1) >= 0 ? 1 : -1);
  const hipMax = hipDof >= 0 ? Math.max(20, w.body.dofs[hipDof]!.tauMax) : 120;
  const hipCap = Math.abs(num('SQC_SLS_HIP_FF_CAP_FRAC', 0.7)) * hipMax;
  const rawHip = clamp(hipSign * hipShare * demand, -hipCap, hipCap);
  const spineMax = Math.max(20, w.body.dofs[Math.max(0, w.body.dofByName('spine1', 0))]?.tauMax ?? 120);
  const spineCap = Math.abs(num('SQC_SLS_SPINE_FF_CAP_FRAC', 0.5)) * spineMax;
  const rawSpine = clamp(spineSign * trunkShare * demand, -spineCap, spineCap);
  const s = stateOf(w);
  const tau = Math.max(0.02, Math.abs(num('SQC_SLS_FF_LP', 0.12)));
  const a = 1 - Math.exp(-Math.max(1e-5, dt) / tau);
  if (inp.preload <= 1e-4 && !inp.live) {
    s.hipFF += (0 - s.hipFF) * a;
    s.spineFF += (0 - s.spineFF) * a;
  } else {
    s.hipFF += (rawHip - s.hipFF) * a;
    s.spineFF += (rawSpine - s.spineFF) * a;
  }
  const out: FrontalFFOutput = {
    hipFF: s.hipFF,
    spineFF: s.spineFF,
    mAbdLive,
    mAbdTarget,
    demand,
    hipShare,
    trunkShare,
    demandVsReserve: stance === 'l' ? hb.demandVsReserveL : hb.demandVsReserveR,
    hipSign,
    spineSign,
  };
  (globalThis as { __SQC_SLS_FF?: unknown }).__SQC_SLS_FF = {
    hipFF: +out.hipFF.toFixed(2),
    spineFF: +out.spineFF.toFixed(2),
    mAbdLive: +out.mAbdLive.toFixed(2),
    mAbdTarget: +out.mAbdTarget.toFixed(2),
    demand: +out.demand.toFixed(2),
    hipShare: +out.hipShare.toFixed(2),
    demandVsReserve: +out.demandVsReserve.toFixed(2),
  };
  return out;
}

export function injectHipAbductionFF(w: World, ff: Float64Array, stance: 'l' | 'r', val: number): void {
  const i = w.body.dofByName(`hip_${stance}`, 0);
  if (i >= 0 && Number.isFinite(val)) ff[i] = (ff[i] ?? 0) + val;
}

const SPINE_W: Array<[string, number]> = [['spine1', 0.40], ['spine2', 0.35], ['spine3', 0.25]];

export function injectTrunkLateralFF(w: World, ff: Float64Array, val: number): void {
  for (const [n, wt] of SPINE_W) {
    const i = w.body.dofByName(n, 0);
    if (i >= 0 && Number.isFinite(val)) ff[i] = (ff[i] ?? 0) + val * wt;
  }
}
