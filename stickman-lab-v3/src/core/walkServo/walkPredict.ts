import type { WalkObservation } from './walkDecision';
import { planReachPhaseLanding, planSwingPhaseLanding, type LandingPlanConfig, type LandingPhaseInput, type LandingPrediction } from './walkPlan';
export interface SupportRect { minX: number; maxX: number; minZ: number; maxZ: number; }
export interface TrajectorySample {
  t: number; comX: number; comZ: number; comVX: number; comVZ: number; dcmX: number; dcmZ: number;
  upperX: number; upperZ: number; leanX?: number; leanZ?: number;
  swingX?: number; swingY?: number; swingZ?: number; copX?: number; copZ?: number;
  fzL?: number; fzR?: number; loadShareSwing?: number;
}
export interface PhaseEvent { t: number; type: 'touchdown'|'flat'|'liftoff'|'load-ok'|'dcm-ok'|'slip'|'settle'; expected: boolean; }
export interface CommittedPlan {
  landingRange?: SupportRect; upperWindow?: SupportRect; postSupport?: SupportRect;
  landingTarget?: { x: number; z: number };
  endState?: { comX: number; comZ: number; comVX: number; comVZ: number; dcmX: number; dcmZ: number };
}
export interface PhaseTrajectory {
  phase: WalkObservation['phase']; t0: number; tEnd: number;
  /** Phase clock at creation. Sample times and tEnd are relative to this instant. */
  stampedAt?: number;
  samples: TrajectorySample[]; events: PhaseEvent[];
  endSupport: SupportRect; landingTarget?: { x: number; z: number }; landingRange?: SupportRect;
  landingPrediction?: LandingPrediction; upperWindow: SupportRect;
  committed: CommittedPlan; feasible: boolean; reason: string;
}
export interface PredictionResidual {
  comX: number; comZ: number; dcmX: number; dcmZ: number;
  landingX?: number; landingZ?: number; loadShare?: number; valid: boolean;
}
export interface StageHandoff {
  fromPhase: WalkObservation['phase']; toPhase: WalkObservation['phase'] | 'stand';
  event: string; tActual: number;
  actualEnd: {
    comX: number; comZ: number; comVX: number; comVZ: number; dcmX: number; dcmZ: number;
    support: SupportRect; loadShareSwing: number; trunkRoll: number; trunkPitch: number;
    trunkLateral?: number; trunkSagittal?: number; trunkAngVel?: [number, number, number]; supportLateral?: number; supportSagittal?: number;
    relativeLateral?: number; relativeSagittal?: number; slipStance?: boolean; slipSwing?: boolean;
    lastStage1?: { activeL: boolean; activeR: boolean; contactOkL: boolean; contactOkR: boolean; loadFeasible: boolean; copResidual: number; copResidualX: number; copResidualZ: number } | null;
  };
  committed: CommittedPlan; predictionError?: PredictionResidual;
}
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const rect = (minX: number, maxX: number, minZ: number, maxZ: number): SupportRect => ({ minX, maxX, minZ, maxZ });
export function computeResidual(
  obs: Pick<WalkObservation, 'comX'|'comZ'|'dcmX'|'dcmZ'|'loadShareSwing'>,
  pred: { comX: number; comZ: number; dcmX: number; dcmZ: number; loadShareSwing?: number },
  landing?: { obsX?: number; obsZ?: number; predX?: number; predZ?: number },
): PredictionResidual {
  return {
    comX: +(obs.comX - pred.comX).toFixed(4), comZ: +(obs.comZ - pred.comZ).toFixed(4),
    dcmX: +(obs.dcmX - pred.dcmX).toFixed(4), dcmZ: +(obs.dcmZ - pred.dcmZ).toFixed(4),
    landingX: landing?.obsX !== undefined && landing?.predX !== undefined ? +(landing.obsX - landing.predX).toFixed(4) : undefined,
    landingZ: landing?.obsZ !== undefined && landing?.predZ !== undefined ? +(landing.obsZ - landing.predZ).toFixed(4) : undefined,
    loadShare: pred.loadShareSwing !== undefined ? +(obs.loadShareSwing - pred.loadShareSwing).toFixed(4) : undefined,
    valid: true,
  };
}
export function supportRectFromBounds(minX: number, maxX: number, minZ: number, maxZ: number): SupportRect { return { minX, maxX, minZ, maxZ }; }
const sampleFields = [
  'comX', 'comZ', 'comVX', 'comVZ', 'dcmX', 'dcmZ', 'upperX', 'upperZ', 'leanX', 'leanZ',
  'swingX', 'swingY', 'swingZ', 'copX', 'copZ', 'fzL', 'fzR', 'loadShareSwing',
] as const;

/** Pass seconds since prediction, e.g. phaseT - stampedAt, not total phase time. */
export function sampleTrajectoryAt(traj: PhaseTrajectory, elapsed: number): TrajectorySample | null {
  if (traj.samples.length === 0 || !Number.isFinite(elapsed)) return null;
  if (elapsed <= traj.samples[0]!.t) return traj.samples[0]!;
  for (let i = 1; i < traj.samples.length; i++) {
    const a = traj.samples[i - 1]!, b = traj.samples[i]!;
    if (elapsed === b.t) return b;
    if (elapsed < b.t) {
      const u = (elapsed - a.t) / (b.t - a.t);
      const sample = { ...a, t: elapsed };
      for (const key of sampleFields) {
        const x = a[key], y = b[key];
        if (x !== undefined && y !== undefined) sample[key] = x + (y - x) * u;
      }
      return sample;
    }
  }
  return traj.samples[traj.samples.length - 1]!;
}
function landingLimits() {
  const minStep = Math.max(0.03, Math.abs(num('SQC_WALK_MIN_STEP_GAP', 0.11)));
  const maxStep = Math.max(minStep, Math.abs(num('SQC_WALK_MAX_STEP_GAP', 0.40)));
  const minWidth = Math.abs(num('SQC_WALK_MIN_WIDTH_GAP', 0.22));
  const maxWidth = Math.max(minWidth, Math.abs(num('SQC_WALK_MAX_WIDTH_GAP', 0.50)));
  const from = clamp(Math.abs(num('SQC_WALK_PRED_MIN_STEP', 0.10)), minStep, maxStep);
  return {
    minStep: from,
    maxStep: clamp(Math.abs(num('SQC_WALK_PRED_MAX_STEP', 0.26)), from, maxStep),
    minWidth: clamp(Math.abs(num('SQC_WALK_PRED_MIN_WIDTH', 0.26)), minWidth, maxWidth),
    maxWidth,
  };
}
export function normalizeInitialSpacing(stanceZ: number, swingZ: number, stepLen: number): { widthTarget: number; stepGapTarget: number; measuredWidth: number } {
  const { minWidth: minW, maxWidth: maxW, minStep, maxStep } = landingLimits();
  const measuredWidth = Math.abs(stanceZ - swingZ);
  const widthTarget = clamp(num('SQC_WALK_STANCE_WIDTH', measuredWidth > 1e-4 ? measuredWidth : (minW + maxW) * 0.5), minW, maxW);
  return { widthTarget, stepGapTarget: clamp(stepLen, minStep, maxStep), measuredWidth };
}
function buildLandingCfg(kind: WalkObservation['stepKind']): LandingPlanConfig {
  const suffix = kind === 'warmup' ? '_WARMUP' : '_STEADY';
  return {
    ...landingLimits(),
    swingTime: Math.max(0.1, num('SQC_WALK_SWING_T' + suffix, num('SQC_WALK_SWING_T', 1.0))),
    reachTime: Math.max(0.1, num('SQC_WALK_REACH_T' + suffix, num('SQC_WALK_REACH_T', 0.65))),
    horizon: Math.abs(num('SQC_WALK_PRED_HORIZON', 0.45)), leadZ: Math.abs(num('SQC_WALK_PRED_LEAD_Z', 0.025)),
    stepLength: num('SQC_WALK_STEP_LEN', 0.24), leadMax: Math.max(0.04, num('SQC_WALK_FOOT_LEAD_MAX', 0.12)),
    backMax: Math.max(0, num('SQC_WALK_FOOT_BACK_MAX', 0.04)), laneMin: Math.abs(num('SQC_WALK_LANE_MIN', 0.10)),
    laneMax: Math.max(0.11, Math.abs(num('SQC_WALK_LANE_MAX', 0.20))),
    landGate: Math.abs(num('SQC_WALK_LAND_GATE', 0.55)),
  };
}

function sampleLIPM(obs: WalkObservation, horizonT: number, coPX: number, coPZ: number): { samples: Array<{ t: number; comX: number; comZ: number; comVX: number; comVZ: number; dcmX: number; dcmZ: number }>; end: { comX:number;comZ:number;comVX:number;comVZ:number;dcmX:number;dcmZ:number } } {
  const omega = Math.sqrt(9.81 / Math.max(0.3, obs.comY));
  const N = 4;
  const samples: Array<{ t:number;comX:number;comZ:number;comVX:number;comVZ:number;dcmX:number;dcmZ:number }> = [];
  for (let i = 0; i <= N; i++) {
    const t = horizonT * i / N;
    const wT = clamp(omega * t, 0, 1.9);
    const ch = Math.cosh(wT), sh = Math.sinh(wT);
    const cx = clamp(coPX + (obs.comX - coPX) * ch + (obs.comVX / omega) * sh, obs.comX - 0.30, obs.comX + 0.30);
    const cz = clamp(coPZ + (obs.comZ - coPZ) * ch + (obs.comVZ / omega) * sh, obs.comZ - 0.30, obs.comZ + 0.30);
    // Differentiate the LIPM solution using the initial displacement.
    const vx = omega * (obs.comX - coPX) * sh + obs.comVX * ch;
    const vz = omega * (obs.comZ - coPZ) * sh + obs.comVZ * ch;
    const dx = clamp(coPX + (obs.dcmX - coPX) * Math.exp(wT), obs.dcmX - 0.4, obs.dcmX + 0.4);
    const dz = clamp(coPZ + (obs.dcmZ - coPZ) * Math.exp(wT), obs.dcmZ - 0.4, obs.dcmZ + 0.4);
    samples.push({ t, comX: cx, comZ: cz, comVX: vx, comVZ: vz, dcmX: dx, dcmZ: dz });
  }
  return { samples, end: samples[samples.length - 1]! };
}
function upperPredFields(s: { comX: number; comZ: number }, targetX: number, targetZ: number): { upperX: number; upperZ: number; leanX: number; leanZ: number } {
  const base = num('SQC_WALK_LEAN', 0.12);
  const kX = num('SQC_WALK_UPPER_TRAJ_K', 2.0);
  const kZ = num('SQC_WALK_UPPER_TRAJ_KZ', 0.8);
  const maxLean = Math.abs(num('SQC_WALK_LEAN_MAX', 0.35));
  const maxLatLean = Math.abs(num('SQC_WALK_LEAN_LAT_MAX', 0.18));
  return {
    upperX: s.comX,
    upperZ: s.comZ,
    leanX: clamp(base + kX * (targetX - s.comX), -maxLean, maxLean),
    leanZ: clamp(kZ * (targetZ - s.comZ), -maxLatLean, maxLatLean),
  };
}
export interface LandingPredictOptions { stanceX: number; stanceZ: number; swingKey: 'l' | 'r'; phaseT: number; reachU: number; nominalX: number; nominalZ: number; committed?: CommittedPlan | null; }
export function predictLandingTrajectory(obs: WalkObservation, phase: 'swing' | 'reach', opt: LandingPredictOptions): PhaseTrajectory {
  const input: LandingPhaseInput = {
    phaseT: opt.phaseT, reachU: opt.reachU,
    comX: obs.comX, comY: obs.comY, comZ: obs.comZ, comVX: obs.comVX, comVZ: obs.comVZ,
    stanceX: opt.stanceX, stanceZ: opt.stanceZ, swingKey: opt.swingKey,
    nominalX: opt.nominalX, nominalZ: opt.nominalZ,
    gainX: num('SQC_WALK_PRED_GAIN_X', 0.35), gainZ: num('SQC_WALK_PRED_GAIN_Z', 0.0), leadX: num('SQC_WALK_PRED_LEAD_X', 0.025),
  };
  const cfg = buildLandingCfg(obs.stepKind);
  const rawPred = phase === 'swing' ? planSwingPhaseLanding(input, cfg) : planReachPhaseLanding(input, cfg);
  const bound = opt.committed?.landingRange;
  const steadyBiasX = obs.stepKind === 'steady' ? num('SQC_WALK_PRED_X_BIAS_STEADY', 0) : 0;
  // A previous phase can narrow the current landing window, never enlarge it.
  // If their intersection is empty, fall back to the current window.
  let [loX, hiX] = rawPred.rangeX;
  let [loZ, hiZ] = rawPred.rangeZ;
  const conflict = rawPred.rangeConflict === true || (!!bound && (
    Math.max(loX, bound.minX) > Math.min(hiX, bound.maxX) ||
    Math.max(loZ, bound.minZ) > Math.min(hiZ, bound.maxZ)
  ));
  if (bound && !conflict) {
    loX = Math.max(loX, bound.minX);
    hiX = Math.min(hiX, bound.maxX);
    loZ = Math.max(loZ, bound.minZ);
    hiZ = Math.min(hiZ, bound.maxZ);
  }
  const rawX = rawPred.rawX + steadyBiasX;
  const x = clamp(rawX, loX, hiX), z = clamp(rawPred.rawZ, loZ, hiZ);
  const clamped = Math.abs(x - rawX) > 1e-9 || Math.abs(z - rawPred.rawZ) > 1e-9;
  const pred: LandingPrediction = {
    ...rawPred, rawX, x, z, clamped, inRange: !conflict && !clamped, rangeConflict: conflict,
    rangeX: [loX, hiX], rangeZ: [loZ, hiZ],
    stepGap: x - opt.stanceX, widthGap: Math.abs(z - opt.stanceZ),
  };
  const remain = phase === 'swing' ? Math.max(0.06, cfg.swingTime - opt.phaseT) + cfg.reachTime * 0.6 : Math.max(0.04, cfg.reachTime * (1 - opt.reachU));
  const horizonT = clamp(remain, 0.04, 0.9);
  const predCopX = obs.stanceFoot.copValid ? obs.stanceFoot.copX : opt.stanceX;
  const predCopZ = obs.stanceFoot.copValid ? obs.stanceFoot.copZ : opt.stanceZ;
  const lipm = sampleLIPM(obs, horizonT, predCopX, predCopZ);
  const end = lipm.end;
  const landMinX = Math.min(obs.stanceFoot.supportMinX, pred.x - 0.06);
  const landMaxX = Math.max(obs.stanceFoot.supportMaxX, pred.x + 0.06);
  const landMinZ = Math.min(obs.stanceFoot.supportMinZ, pred.z - 0.04);
  const landMaxZ = Math.max(obs.stanceFoot.supportMaxZ, pred.z + 0.04);
  const endSupport = rect(landMinX, landMaxX, landMinZ, landMaxZ);
  const upperWindow = rect(landMinX + 0.015, landMaxX - 0.015, landMinZ + 0.012, landMaxZ - 0.012);
  const landingRange = rect(loX, hiX, loZ, hiZ);
  const supportTargetX = 0.5 * (opt.stanceX + pred.x);
  const supportTargetZ = 0.5 * (opt.stanceZ + pred.z);
  const samples: TrajectorySample[] = lipm.samples.map((s, i, arr) => {
    const u = arr.length > 1 ? i / (arr.length - 1) : 1;
    const clearance = Math.max(0.03, Math.abs(num('SQC_WALK_SWING_CLEARANCE', 0.09)));
    const swingArc = phase === 'swing' ? Math.sin(Math.PI * Math.pow(clamp(u, 0, 1), 0.8)) * clearance : 0;
    const up = upperPredFields(s, supportTargetX, supportTargetZ);
    return {
      ...s,
      upperX: clamp(s.comX, upperWindow.minX, upperWindow.maxX),
      upperZ: clamp(s.comZ, upperWindow.minZ, upperWindow.maxZ),
      leanX: up.leanX, leanZ: up.leanZ,
      swingX: obs.swingFoot.x + (pred.x - obs.swingFoot.x) * u,
      swingY: obs.swingFoot.y + (obs.stanceFoot.y - obs.swingFoot.y) * u + swingArc,
      swingZ: obs.swingFoot.z + (pred.z - obs.swingFoot.z) * u,
    };
  });
  const events: PhaseEvent[] = [
    { t: horizonT * 0.85, type: 'touchdown', expected: true },
    { t: horizonT, type: 'flat', expected: true },
  ];
  return {
    phase, t0: 0, tEnd: horizonT, samples, events, endSupport,
    landingTarget: { x: pred.x, z: pred.z }, landingRange, landingPrediction: pred, upperWindow,
    committed: {
      landingRange: rect(loX, hiX, loZ, hiZ),
      upperWindow, postSupport: endSupport, landingTarget: { x: pred.x, z: pred.z }, endState: { ...end },
    },
    feasible: pred.inRange,
    reason: conflict ? 'landing-window-conflict' : pred.inRange ? 'landing-ok' : 'landing-clamped',
  };
}

export function predictTransferTrajectory(obs: WalkObservation, horizonT: number): PhaseTrajectory {
  const totalFz = Math.max(1e-3, obs.stanceFoot.fz + obs.swingFoot.fz);
  const sc = obs.stanceFoot.copValid ? obs.stanceFoot : { ...obs.stanceFoot, copX: obs.stanceFoot.x, copZ: obs.stanceFoot.z };
  const wc = obs.swingFoot.copValid ? obs.swingFoot : { ...obs.swingFoot, copX: obs.swingFoot.x, copZ: obs.swingFoot.z };
  const coPX = (sc.copX * obs.stanceFoot.fz + wc.copX * obs.swingFoot.fz) / totalFz;
  const coPZ = (sc.copZ * obs.stanceFoot.fz + wc.copZ * obs.swingFoot.fz) / totalFz;
  const hT = clamp(horizonT, 0.08, 0.8);
  const lipm = sampleLIPM(obs, hT, coPX, coPZ);
  const end = lipm.end;
  const endSupport = rect(
    Math.min(obs.stanceFoot.supportMinX, obs.swingFoot.supportMinX),
    Math.max(obs.stanceFoot.supportMaxX, obs.swingFoot.supportMaxX),
    Math.min(obs.stanceFoot.supportMinZ, obs.swingFoot.supportMinZ),
    Math.max(obs.stanceFoot.supportMaxZ, obs.swingFoot.supportMaxZ),
  );
  const upperWindow = rect(endSupport.minX + 0.015, endSupport.maxX - 0.015, endSupport.minZ + 0.012, endSupport.maxZ - 0.012);
  const samples: TrajectorySample[] = lipm.samples.map((s) => {
    const up = upperPredFields(s, coPX, coPZ);
    return { ...s, upperX: clamp(s.comX, upperWindow.minX, upperWindow.maxX), upperZ: clamp(s.comZ, upperWindow.minZ, upperWindow.maxZ), leanX: up.leanX, leanZ: up.leanZ, copX: coPX, copZ: coPZ };
  });
  const stepLen = num('SQC_WALK_STEP_LEN', 0.24);
  const { widthTarget, stepGapTarget } = normalizeInitialSpacing(obs.stanceFoot.z, obs.swingFoot.z, stepLen);
  const nextSide = obs.swingSide;
  const signZ = nextSide === 'l' ? 1 : -1;
  const { minStep, maxStep, minWidth: minW, maxWidth: maxW } = landingLimits();
  const landX = obs.stanceFoot.x + stepGapTarget;
  const landZ = obs.stanceFoot.z + signZ * widthTarget;
  const lx0 = obs.stanceFoot.x + minStep, lx1 = obs.stanceFoot.x + maxStep;
  const lzA = signZ > 0 ? obs.stanceFoot.z + minW : obs.stanceFoot.z - maxW;
  const lzB = signZ > 0 ? obs.stanceFoot.z + maxW : obs.stanceFoot.z - minW;
  const landingRange = rect(Math.min(lx0, lx1), Math.max(lx0, lx1), Math.min(lzA, lzB), Math.max(lzA, lzB));
  return {
    phase: 'transfer', t0: 0, tEnd: hT, samples, events: [], endSupport, landingTarget: { x: landX, z: landZ }, landingRange, upperWindow,
    committed: { landingRange, landingTarget: { x: landX, z: landZ }, upperWindow, postSupport: endSupport, endState: { ...end } },
    feasible: obs.xcomInside || (obs.supportMarginX > -0.02 && obs.supportMarginZ > -0.02),
    reason: obs.xcomInside ? 'support-inside' : 'support-margin',
  };
}
export function predictHoldTrajectory(obs: WalkObservation): PhaseTrajectory {
  const coPX = 0.5 * (obs.stanceFoot.x + obs.swingFoot.x);
  const coPZ = 0.5 * (obs.stanceFoot.z + obs.swingFoot.z);
  const horizonT = 0.5;
  const lipm = sampleLIPM(obs, horizonT, coPX, coPZ);
  const end = lipm.end;
  const endSupport = rect(
    Math.min(obs.stanceFoot.supportMinX, obs.swingFoot.supportMinX),
    Math.max(obs.stanceFoot.supportMaxX, obs.swingFoot.supportMaxX),
    Math.min(obs.stanceFoot.supportMinZ, obs.swingFoot.supportMinZ),
    Math.max(obs.stanceFoot.supportMaxZ, obs.swingFoot.supportMaxZ),
  );
  const upperWindow = rect(endSupport.minX + 0.015, endSupport.maxX - 0.015, endSupport.minZ + 0.012, endSupport.maxZ - 0.012);
  const settled = obs.stanceFoot.contact && obs.swingFoot.contact && obs.xcomInside
    && Math.abs(end.comVX) <= 0.08 && Math.abs(end.comVZ) <= 0.08
    && obs.supportMarginX > 0.005 && obs.supportMarginZ > 0.005;
  return {
    phase: 'hold', t0: 0, tEnd: horizonT,
    samples: lipm.samples.map((s) => {
      const up = upperPredFields(s, coPX, coPZ);
      return { ...s, upperX: clamp(s.comX, upperWindow.minX, upperWindow.maxX), upperZ: clamp(s.comZ, upperWindow.minZ, upperWindow.maxZ), leanX: up.leanX, leanZ: up.leanZ, copX: coPX, copZ: coPZ };
    }),
    events: [{ t: horizonT, type: 'settle', expected: settled }],
    endSupport, upperWindow,
    committed: { upperWindow, postSupport: endSupport, endState: { ...end } },
    feasible: settled, reason: settled ? 'settle-ok' : 'settling',
  };
}

export interface BalancePlan {
  phase: WalkObservation['phase'];
  targetX: number; targetZ: number;
  desiredDcmX: number; desiredDcmZ: number;
  copX: number; copZ: number;
  fzShareL: number; fzShareR: number;
  hipLatDelta: number;
  trunkLeanX: number; trunkLeanZ: number;
  ttbX: number; ttbZ: number;
  disturbanceX: number; disturbanceZ: number;
  marginX: number; marginZ: number;
  feasible: boolean; reason: string;
}

export function buildBalancePlan(
  obs: WalkObservation,
  targets: Record<string, number | undefined>,
  sample: TrajectorySample | null,
  residual: PredictionResidual | null,
  phase: WalkObservation['phase'],
  settle: boolean,
): BalancePlan {
  const numT = (k: string, d: number): number => { const v = Number(targets[k]); return Number.isFinite(v) ? v : d; };
  const both = obs.stanceFoot.contact && obs.swingFoot.contact;
  const loadW = phase === 'accept' ? clamp(num('SQC_WALK_ACCEPT_COM_WEIGHT', 0.65), 0, 1) : 0.5;
  const midX = obs.stanceFoot.x + loadW * (obs.swingFoot.x - obs.stanceFoot.x);
  const midZ = obs.stanceFoot.z + loadW * (obs.swingFoot.z - obs.stanceFoot.z);
  const fallbackX = settle || phase === 'hold' || phase === 'accept' || phase === 'heelOff' ? midX : (sample?.upperX ?? obs.comX);
  const fallbackZ = settle || phase === 'hold' || phase === 'accept' || phase === 'heelOff' ? midZ : (sample?.upperZ ?? obs.comZ);
  const comMinX = numT('comMinX', obs.supportMinX), comMaxX = numT('comMaxX', obs.supportMaxX);
  const comMinZ = numT('comMinZ', obs.supportMinZ), comMaxZ = numT('comMaxZ', obs.supportMaxZ);
  const singleSupport = phase === 'swing' || phase === 'reach';
  const useMidTarget = settle || phase === 'hold' || phase === 'accept' || phase === 'heelOff';
  const rawTargetX = singleSupport ? obs.stanceFoot.x : (useMidTarget ? midX : numT('targetX', numT('comTargetX', fallbackX)));
  const rawTargetZ = singleSupport ? obs.stanceFoot.z : (useMidTarget ? midZ : numT('targetZ', numT('comTargetZ', fallbackZ)));
  // A future foothold constrains the CoM objective, not the current CoP support.
  const support = singleSupport ? obs.stanceFoot : obs;
  const { supportMinX: supMinX, supportMaxX: supMaxX, supportMinZ: supMinZ, supportMaxZ: supMaxZ } = support;
  const targetX = clamp(singleSupport || useMidTarget ? rawTargetX : clamp(rawTargetX, comMinX, comMaxX), supMinX, supMaxX);
  const targetZ = clamp(singleSupport || useMidTarget ? rawTargetZ : clamp(rawTargetZ, comMinZ, comMaxZ), supMinZ, supMaxZ);
  const omega = Math.sqrt(9.81 / Math.max(0.3, obs.comY));
  const desiredDcmX = targetX;
  const desiredDcmZ = targetZ;
  const kCop = Math.max(0, num('SQC_WALK_BAL_COP_K', 0.7));
  const padX = Math.min(0.012, 0.2 * Math.max(0.001, supMaxX - supMinX));
  const padZ = Math.min(0.010, 0.2 * Math.max(0.001, supMaxZ - supMinZ));
  const clampS = (v: number, lo: number, hi: number): number => hi >= lo ? Math.max(lo, Math.min(hi, v)) : 0.5 * (lo + hi);
  const copX = clampS(obs.dcmX - kCop * (desiredDcmX - obs.dcmX), supMinX + padX, supMaxX - padX);
  const copZ = clampS(obs.dcmZ - kCop * (desiredDcmZ - obs.dcmZ), supMinZ + padZ, supMaxZ - padZ);
  const dz = obs.swingFoot.z - obs.stanceFoot.z;
  const dx = obs.swingFoot.x - obs.stanceFoot.x;
  const den = dx * dx + dz * dz;
  const t = both && den > 1e-6 ? clamp(((copX - obs.stanceFoot.x) * dx + (copZ - obs.stanceFoot.z) * dz) / den, 0, 1) : 0.5;
  const stanceShare = both ? 1 - t : Number(obs.stanceFoot.contact);
  const swingShare = both ? t : Number(obs.swingFoot.contact);
  const fzShareL = obs.stanceSide === 'l' ? stanceShare : swingShare;
  const fzShareR = obs.stanceSide === 'r' ? stanceShare : swingShare;
  const maxLat = Math.abs(num('SQC_WALK_LAT_MAX', 0.30));
  const latTarget = numT('lateralTargetZ', targetZ);
  const kff = numT('latKff', 0.8), kp = numT('latKp', 1.0), kd = numT('latKd', 0.8);
  const latErr = latTarget - obs.comZ;
  const hipLatDelta = clamp((kff + kp) * latErr - kd * obs.comVZ, -maxLat, maxLat);
  const leanBaseX = numT('leanForward', sample?.leanX ?? num('SQC_WALK_LEAN', 0.12));
  const leanBaseZ = numT('leanLateral', sample?.leanZ ?? 0);
  const dcmErrX = desiredDcmX - obs.dcmX;
  const dcmErrZ = desiredDcmZ - obs.dcmZ;
  const trunkLeanX = clamp(leanBaseX + num('SQC_WALK_BAL_LEAN_K', 0.4) * dcmErrX, -Math.abs(num('SQC_WALK_LEAN_MAX', 0.35)), Math.abs(num('SQC_WALK_LEAN_MAX', 0.35)));
  const maxLatLean = Math.abs(num('SQC_WALK_LEAN_LAT_MAX', 0.18));
  const trunkLeanZ = clamp(leanBaseZ + num('SQC_WALK_BAL_LEAN_KZ', 0.4) * dcmErrZ, -maxLatLean, maxLatLean);
  const marginX = Math.min(obs.dcmX - supMinX, supMaxX - obs.dcmX);
  const marginZ = Math.min(obs.dcmZ - supMinZ, supMaxZ - obs.dcmZ);
  const xiDotX = omega * (obs.dcmX - copX);
  const xiDotZ = omega * (obs.dcmZ - copZ);
  const ttbX = Math.max(0, Math.min(3, Math.max(0, marginX) / Math.max(0.04, Math.abs(xiDotX))));
  const ttbZ = Math.max(0, Math.min(3, Math.max(0, marginZ) / Math.max(0.04, Math.abs(xiDotZ))));
  const supported = singleSupport ? obs.stanceFoot.contact : obs.stanceFoot.contact || obs.swingFoot.contact;
  const feasible = supported && marginX > -0.01 && marginZ > -0.01 && ttbX > 0.12 && ttbZ > 0.12;
  return {
    phase, targetX, targetZ, desiredDcmX, desiredDcmZ, copX, copZ, fzShareL, fzShareR,
    hipLatDelta, trunkLeanX, trunkLeanZ, ttbX, ttbZ,
    disturbanceX: residual?.comX ?? 0, disturbanceZ: residual?.comZ ?? 0,
    marginX, marginZ, feasible,
    reason: !supported ? 'no-support' : feasible ? 'ok' : marginX <= -0.01 ? 'margin-x' : marginZ <= -0.01 ? 'margin-z' : 'ttb-low',
  };
}

function predictWindowTrajectory(
  obs: WalkObservation,
  phase: WalkObservation['phase'],
  horizonT: number,
  targetX: number,
  targetZ: number,
): PhaseTrajectory {
  const both = obs.stanceFoot.contact && obs.swingFoot.contact;
  const coPX = both ? 0.5 * (obs.stanceFoot.x + obs.swingFoot.x) : obs.stanceFoot.x;
  const coPZ = both ? 0.5 * (obs.stanceFoot.z + obs.swingFoot.z) : obs.stanceFoot.z;
  const hT = clamp(horizonT, 0.06, 0.9);
  const lipm = sampleLIPM(obs, hT, coPX, coPZ);
  const end = lipm.end;
  const minX = both ? Math.min(obs.stanceFoot.supportMinX, obs.swingFoot.supportMinX) : obs.stanceFoot.supportMinX;
  const maxX = both ? Math.max(obs.stanceFoot.supportMaxX, obs.swingFoot.supportMaxX) : obs.stanceFoot.supportMaxX;
  const minZ = both ? Math.min(obs.stanceFoot.supportMinZ, obs.swingFoot.supportMinZ) : obs.stanceFoot.supportMinZ;
  const maxZ = both ? Math.max(obs.stanceFoot.supportMaxZ, obs.swingFoot.supportMaxZ) : obs.stanceFoot.supportMaxZ;
  const endSupport = rect(minX, maxX, minZ, maxZ);
  const upperWindow = rect(minX + 0.015, maxX - 0.015, minZ + 0.012, maxZ - 0.012);
  const tx = clamp(targetX, upperWindow.minX, upperWindow.maxX);
  const tz = clamp(targetZ, upperWindow.minZ, upperWindow.maxZ);
  const samples: TrajectorySample[] = lipm.samples.map((s) => {
    const up = upperPredFields(s, tx, tz);
    return { ...s, upperX: clamp(s.comX, upperWindow.minX, upperWindow.maxX), upperZ: clamp(s.comZ, upperWindow.minZ, upperWindow.maxZ), leanX: up.leanX, leanZ: up.leanZ, copX: coPX, copZ: coPZ };
  });
  return {
    phase, t0: 0, tEnd: hT, samples, events: [],
    endSupport, upperWindow,
    committed: { upperWindow, postSupport: endSupport, endState: { ...end } },
    feasible: obs.xcomInside || (obs.supportMarginX > -0.02 && obs.supportMarginZ > -0.02),
    reason: obs.xcomInside ? 'support-inside' : 'support-margin',
  };
}

export function predictPrepareTrajectory(obs: WalkObservation, horizonT: number): PhaseTrajectory {
  return predictWindowTrajectory(obs, 'prepare', horizonT, obs.stanceFoot.x, obs.stanceFoot.z);
}
export function predictShiftTrajectory(obs: WalkObservation, horizonT: number): PhaseTrajectory {
  return predictWindowTrajectory(obs, 'shift', horizonT, 0.5 * (obs.stanceFoot.x + obs.swingFoot.x), 0.5 * (obs.stanceFoot.z + obs.swingFoot.z));
}
export function predictAcceptTrajectory(obs: WalkObservation, horizonT: number): PhaseTrajectory {
  const both = obs.stanceFoot.contact && obs.swingFoot.contact;
  const tx = 0.65 * ((both ? obs.swingFoot.x : obs.stanceFoot.x)) + 0.35 * obs.stanceFoot.x;
  const tz = 0.65 * ((both ? obs.swingFoot.z : obs.stanceFoot.z)) + 0.35 * obs.stanceFoot.z;
  return predictWindowTrajectory(obs, 'accept', horizonT, tx, tz);
}
export function predictHeelOffTrajectory(obs: WalkObservation, horizonT: number): PhaseTrajectory {
  return predictWindowTrajectory(obs, 'heelOff', horizonT, obs.stanceFoot.x, obs.stanceFoot.z);
}
