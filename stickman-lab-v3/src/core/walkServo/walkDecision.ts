export type WalkPhaseName =
  | 'prepare' | 'shift' | 'swing' | 'reach' | 'accept' | 'heelOff' | 'hold' | 'transfer';

export interface PhaseGate {
  advance: boolean;
  next?: WalkPhaseName | 'stand';
  failed?: boolean;
  reason: string;
}

export interface TransferSnapshot {
  stage: 'fwd' | 'lat';
  phaseT: number;
  transferElapsed: number;
  comX: number;
  comZ: number;
  comVX: number;
  comVZ: number;
  frontX: number;
  frontZ: number;
  stanceZ0: number;
  transferStartZ: number;
  originX: number;
  originZ: number;
  stepCount: number;
  requireLat: boolean;
  comY: number;
  supportMinX: number;
  supportMaxX: number;
  supportMinZ: number;
  supportMaxZ: number;
}

export interface TransferDecisionConfig {
  fwdRatio: number;
  fwdTol: number;
  fwdT: number;
  fwdMinT: number;
  fwdTimeout: number;
  latTol: number;
  vzTol: number;
  vxTol: number;
  fwdHoldRatio: number;
  latT: number;
  latTimeout: number;
  hardTimeout: number;
  cycleComFrac: number;
  comTargetFrac: number;
  xcomMargin: number;
  supportMarginX: number;
  supportMarginZ: number;
  dcmGainX: number;
  dcmGainZ: number;
  copKX: number;
  copKZ: number;
}

export interface TransferDecision {
  action: 'stay' | 'toLat' | 'toSwing' | 'fallback';
  stage: 'fwd' | 'lat';
  targetX: number;
  targetZ: number;
  copX?: number;
  copZ?: number;
  lateralTargetZ: number;
  reason: string;
  fwdOk?: boolean;
  latOk?: boolean;
  velOk?: boolean;
  xcomOk?: boolean;
}

export interface FootObservation {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  contact: boolean;
  flat: boolean;
  grip: string;
  fz: number;
  slipSpeed: number;
  footTilt: number;
  rotationRate: number;
  contactConfidence: number;
  cwcMargin: number;
  supportMinX: number;
  supportMaxX: number;
  supportMinZ: number;
  supportMaxZ: number;
}

export interface WalkObservation {
  phase: WalkPhaseName;
  stepKind: 'warmup' | 'steady';
  phaseT: number;
  reachU: number;
  stepCount: number;
  maxSteps: number;
  cycleMode: boolean;
  stanceSide: 'l' | 'r';
  swingSide: 'l' | 'r';
  comX: number;
  comZ: number;
  comY: number;
  comVX: number;
  comVZ: number;
  dcmX: number;
  dcmZ: number;
  supportMinX: number;
  supportMaxX: number;
  supportMinZ: number;
  supportMaxZ: number;
  supportMarginX: number;
  supportMarginZ: number;
  xcomInside: boolean;
  frameRollError: number;
  stanceFoot: FootObservation;
  swingFoot: FootObservation;
  stanceZ0: number;
  transferStage: 'fwd' | 'lat';
  transferElapsed: number;
  transferStartZ: number;
  originX: number;
  originZ: number;
  landFound: boolean;
  landingX: number;
  landingZ: number;
  stableTime: number;
  loadShareSwing: number;
  trunkRoll: number;
  trunkPitch: number;
  trunkLateral: number;
  trunkSagittal: number;
  trunkAngVelX: number;
  trunkAngVelY: number;
  trunkAngVelZ: number;
  supportLateral: number;
  supportSagittal: number;
  relativeLateral: number;
  relativeSagittal: number;
  sensorHealth: number;
  slipStance: boolean;
  slipSwing: boolean;
  upperTrackX: number;
  upperTrackZ: number;
  upperLeanPredX: number;
  upperLeanPredZ: number;
}

export interface WalkStepProfile {
  prepareTime: number;
  shiftTime: number;
  shiftTol: number;
  shiftTimeout: number;
  swingTime: number;
  swingTimeout: number;
  reachTime: number;
  landGate: number;
  acceptTime: number;
  acceptLoadFrac: number;
  heelTime: number;
  holdTime: number;
  endHoldTime: number;
  comTargetFrac: number;
  cycleComFrac: number;
  hipFlex: number;
  kneeFlex: number;
  hike: number;
  swingTuck: number;
  hipDelay: number;
  kneeLead: number;
  kneeBoost: number;
  stanceKneeFlex: number;
  stanceKneeExtra: number;
  heelPitch: number;
  heelKp: number;
  heelKd: number;
  leanForward: number;
  leanLateral: number;
  leanFollowK: number;
  leanMax: number;
  hipShareBase: number;
  hipShareRollK: number;
  latKff: number;
  latKp: number;
  latKd: number;
  swingPlaceK: number;
  swingPlaceMax: number;
}

export interface WalkDecisionConfig {
  requireLat: boolean;
  transfer: TransferDecisionConfig;
  profiles: {
    warmup: WalkStepProfile;
    steady: WalkStepProfile;
  };
}

export interface WalkPhaseDecision extends PhaseGate {
  transfer?: TransferDecision;
  targets: Record<string, number | undefined>;
  constraints: Record<string, boolean | number>;
}

const envNum = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export function decideWalkPhase(obs: WalkObservation, c: WalkDecisionConfig): WalkPhaseDecision {
  const lastStep = obs.stepCount + 1 >= Math.max(1, obs.maxSteps);
  const warmup = obs.stepKind === 'warmup';
  const p = warmup ? c.profiles.warmup : c.profiles.steady;
  const targetZ = obs.originZ + (obs.stanceZ0 - obs.originZ) * (warmup ? p.comTargetFrac : p.cycleComFrac);
  const lateralRefZ = (obs.phase === 'accept' || obs.phase === 'heelOff' || obs.phase === 'hold')
    ? obs.swingFoot.z
    : obs.stanceFoot.z;
  const comLateralErr = obs.comZ - lateralRefZ;
  const lateralDeviation = Math.abs(comLateralErr);
  const lateralPriority = lateralDeviation > 0.10 ? 2 : lateralDeviation > 0.05 ? 1 : 0;
  const latConstraints = {
    comLateralErr: +comLateralErr.toFixed(4),
    lateralDeviation: +lateralDeviation.toFixed(4),
    lateralPriority,
  };
  const latErr = Number.isFinite(obs.relativeLateral)
    ? obs.relativeLateral
    : (Number.isFinite(obs.trunkLateral) ? obs.trunkLateral : 0);
  const hipShare = Math.max(0.55, Math.min(1, p.hipShareBase - Math.abs(latErr) * p.hipShareRollK));
  const landingX = Number.isFinite(obs.landingX) ? obs.landingX : obs.stanceFoot.x;
  const landingZ = Number.isFinite(obs.landingZ) ? obs.landingZ : obs.stanceFoot.z;
  const afterLandingNow = obs.phase === 'accept' || obs.phase === 'heelOff' || obs.phase === 'hold';
  const contactX = afterLandingNow ? obs.swingFoot.x : landingX;
  const contactZ = afterLandingNow ? obs.swingFoot.z : landingZ;
  const coPX = afterLandingNow ? 0.5 * (obs.stanceFoot.x + obs.swingFoot.x) : obs.stanceFoot.x;
  const coPZ = afterLandingNow ? 0.5 * (obs.stanceFoot.z + obs.swingFoot.z) : obs.stanceFoot.z;
  const omegaP = Math.sqrt(9.81 / Math.max(0.3, obs.comY));
  let horizonT = 0.30;
  if (obs.phase === 'swing') horizonT = Math.max(0.06, p.swingTime - obs.phaseT) + p.reachTime * 0.6;
  else if (obs.phase === 'reach') horizonT = Math.max(0.04, p.reachTime * (1 - Math.max(0, Math.min(1, obs.reachU))));
  else if (obs.phase === 'prepare' || obs.phase === 'shift') horizonT = Math.max(0.1, p.prepareTime + p.shiftTime);
  else if (obs.phase === 'transfer') horizonT = Math.max(0.15, 0.35);
  else if (obs.phase === 'accept' || obs.phase === 'heelOff') horizonT = Math.max(0.08, p.acceptTime + p.heelTime * 0.5);
  horizonT = Math.max(0.04, Math.min(0.8, horizonT));
  const comAt = (t: number): [number, number, number, number] => {
    const wT = Math.max(0, Math.min(1.9, omegaP * t));
    const ch = Math.cosh(wT), sh = Math.sinh(wT);
    const cx = coPX + (obs.comX - coPX) * ch + (obs.comVX / omegaP) * sh;
    const cz = coPZ + (obs.comZ - coPZ) * ch + (obs.comVZ / omegaP) * sh;
    const dx = coPX + (obs.dcmX - coPX) * Math.exp(wT);
    const dz = coPZ + (obs.dcmZ - coPZ) * Math.exp(wT);
    return [
      Math.max(obs.comX - 0.30, Math.min(obs.comX + 0.30, cx)),
      Math.max(obs.comZ - 0.30, Math.min(obs.comZ + 0.30, cz)),
      Math.max(obs.dcmX - 0.40, Math.min(obs.dcmX + 0.40, dx)),
      Math.max(obs.dcmZ - 0.40, Math.min(obs.dcmZ + 0.40, dz)),
    ];
  };
  const [predComX, predComZ, predDcmX, predDcmZ] = comAt(horizonT);
  const [midComX, midComZ] = comAt(horizonT * 0.5);
  const predMinX = Math.min(obs.stanceFoot.supportMinX, contactX - 0.06) + 0.015;
  const predMaxX = Math.max(obs.stanceFoot.supportMaxX, contactX + 0.06) - 0.015;
  const predMinZ = Math.min(obs.stanceFoot.supportMinZ, contactZ - 0.04) + 0.012;
  const predMaxZ = Math.max(obs.stanceFoot.supportMaxZ, contactZ + 0.04) - 0.012;
  const comMinX = Math.min(predMinX, predMaxX);
  const comMaxX = Math.max(predMinX, predMaxX);
  const comMinZ = Math.min(predMinZ, predMaxZ);
  const comMaxZ = Math.max(predMinZ, predMaxZ);
  const comTargetX = Math.max(comMinX, Math.min(comMaxX, predComX));
  const comTargetZ = Math.max(comMinZ, Math.min(comMaxZ, predComZ));
  const midComTargetX = Math.max(comMinX, Math.min(comMaxX, midComX));
  const midComTargetZ = Math.max(comMinZ, Math.min(comMaxZ, midComZ));
  const winInsetX = Math.min(0.015, 0.25 * Math.max(0.001, comMaxX - comMinX));
  const winInsetZ = Math.min(0.012, 0.25 * Math.max(0.001, comMaxZ - comMinZ));
  const loWinX = comMinX + winInsetX, hiWinX = comMaxX - winInsetX;
  const loWinZ = comMinZ + winInsetZ, hiWinZ = comMaxZ - winInsetZ;
  const predDcmErrorX = predDcmX - Math.max(loWinX, Math.min(hiWinX, predDcmX));
  const predDcmErrorZ = predDcmZ - Math.max(loWinZ, Math.min(hiWinZ, predDcmZ));
  const predMarginX = Math.min(predDcmX - loWinX, hiWinX - predDcmX);
  const predMarginZ = Math.min(predDcmZ - loWinZ, hiWinZ - predDcmZ);
  const xiDotX = omegaP * (obs.dcmX - coPX);
  const xiDotZ = omegaP * (obs.dcmZ - coPZ);
  const ttbX = Math.max(0, Math.min(3, Math.max(0, predMarginX) / Math.max(0.04, Math.abs(xiDotX))));
  const ttbZ = Math.max(0, Math.min(3, Math.max(0, predMarginZ) / Math.max(0.04, Math.abs(xiDotZ))));
  const predLeanBiasX = Math.max(-0.12, Math.min(0.12, -1.2 * predDcmErrorX));
  const predLeanBiasZ = Math.max(-0.10, Math.min(0.10, -1.0 * predDcmErrorZ));
  const baseTargets: Record<string, number> = {
    predMarginX, predMarginZ, predDcmErrorX, predDcmErrorZ, ttbX, ttbZ,
    predLeanBiasX, predLeanBiasZ,
    comMinX, comMaxX, comMinZ, comMaxZ,
    upperTrackX: obs.upperTrackX, upperTrackZ: obs.upperTrackZ,
    upperLeanPredX: obs.upperLeanPredX, upperLeanPredZ: obs.upperLeanPredZ,
    predComX, predComZ, predDcmX, predDcmZ, comTargetX, comTargetZ,
    midComX: midComTargetX, midComZ: midComTargetZ,
    previewT: horizonT,
    upperMinX: comMinX, upperMaxX: comMaxX, upperMinZ: comMinZ, upperMaxZ: comMaxZ,
    upperTargetX: comTargetX, upperTargetZ: comTargetZ,
    upperMidX: midComTargetX, upperMidZ: midComTargetZ,
    hipShare,
    trunkShare: 1 - hipShare,
    latKff: p.latKff,
    latKp: p.latKp,
    latKd: p.latKd,
    swingPlaceK: p.swingPlaceK,
    swingPlaceMax: p.swingPlaceMax,
    stepKind: warmup ? 0 : 1,
    liftHip: p.hipFlex,
    liftKnee: p.kneeFlex,
    liftHike: Math.abs(p.hike),
    swingTuck: Math.abs(p.swingTuck),
    hipDelay: Math.max(0, Math.min(0.6, p.hipDelay)),
    kneeLead: Math.max(0.2, Math.min(1, p.kneeLead)),
    kneeBoost: Math.max(0, p.kneeBoost),
    stanceKneeFlex: Math.max(0, p.stanceKneeFlex),
    stanceKneeExtra: Math.max(0, p.stanceKneeExtra),
    heelPitch: p.heelPitch,
    heelKp: Math.max(0, p.heelKp),
    heelKd: Math.max(0, p.heelKd),
    leanForward: (() => {
      const afterLanding = obs.phase === 'accept' || obs.phase === 'heelOff' || obs.phase === 'hold';
      const upperPredictive = !warmup && (obs.phase === 'swing' || obs.phase === 'reach');
      const upperRefX = upperPredictive
        ? (Number.isFinite(obs.upperLeanPredX) ? obs.upperLeanPredX : comTargetX)
        : (afterLanding ? obs.swingFoot.x : obs.stanceFoot.x);
      const maxLean = Math.max(0.02, p.leanMax);
      if (upperPredictive && Number.isFinite(obs.upperLeanPredX)) {
        return Math.max(-maxLean, Math.min(maxLean, obs.upperLeanPredX + predLeanBiasX));
      }
      const errX = Math.max(-0.2, Math.min(0.2, upperRefX - obs.comX));
      const predBias = (warmup || obs.phase === 'transfer' || obs.phase === 'prepare' || obs.phase === 'shift') ? 0 : predLeanBiasX;
      return Math.max(-maxLean, Math.min(maxLean, p.leanForward + p.leanFollowK * errX + predBias));
    })(),
    leanLateral: (() => {
      if (warmup || !(obs.phase === 'swing' || obs.phase === 'reach')) return p.leanLateral;
      const maxLatLean = Math.abs(envNum('SQC_WALK_LEAN_LAT_MAX', 0.18));
      const k = envNum('SQC_WALK_LEAN_LAT_FOLLOW_K', 0.8);
      const errZ = Math.max(-0.2, Math.min(0.2, comTargetZ - obs.comZ));
      const predBiasZ = predLeanBiasZ;
      return Math.max(-maxLatLean, Math.min(maxLatLean, p.leanLateral + k * errZ + predBiasZ));
    })(),
  };
  if (obs.phase === 'prepare') {
    const both = obs.stanceFoot.contact && obs.swingFoot.contact;
    const g = both ? decidePrepare(obs.phaseT, p.prepareTime)
      : { advance: false, failed: obs.phaseT > p.prepareTime + 1, reason: 'prepare-contact' };
    return { ...g, targets: { ...baseTargets, targetZ }, constraints: { ...latConstraints, dualSupport: obs.stanceFoot.contact && obs.swingFoot.contact } };
  }
  if (obs.phase === 'shift') {
    const g = decideShift(obs.phaseT, p.shiftTime, obs.comZ, targetZ, p.shiftTol, p.shiftTimeout);
    if (!obs.stanceFoot.contact || obs.loadShareSwing > 0.4 || !obs.xcomInside) {
      return { advance: false, failed: obs.phaseT >= p.shiftTime + p.shiftTimeout, reason: 'stance-load',
        targets: { ...baseTargets, targetZ }, constraints: { ...latConstraints, stanceContact: obs.stanceFoot.contact } };
    }
    return {
      ...g,
      targets: { ...baseTargets, targetZ },
      constraints: { ...latConstraints,
        comZErr: Math.abs(obs.comZ - targetZ),
        stanceContact: obs.stanceFoot.contact,
        swingContact: obs.swingFoot.contact,
      },
    };
  }
  if (obs.phase === 'swing') {
    const g = decideSwing(obs.phaseT, p.swingTime, obs.swingFoot.contact, p.swingTimeout);
    return {
      ...g,
      targets: { ...baseTargets },
      constraints: { ...latConstraints, swingAirborne: !obs.swingFoot.contact, swingFz: obs.swingFoot.fz, stanceContact: obs.stanceFoot.contact },
    };
  }
  if (obs.phase === 'reach') {
    const g = decideReach(obs.phaseT, p.reachTime, obs.reachU, p.landGate, obs.landFound, obs.swingFoot.contact);
    return {
      ...g,
      targets: { ...baseTargets },
      constraints: { ...latConstraints, footFlat: obs.landFound, footholdOk: obs.landFound && obs.reachU > p.landGate },
    };
  }
  if (obs.phase === 'accept') {
    const both = obs.stanceFoot.contact && obs.swingFoot.contact;
    const totalFz = Math.max(1e-3, obs.stanceFoot.fz + obs.swingFoot.fz);
    const loadShare = obs.swingFoot.fz / totalFz;
    const g = decideAccept(obs.phaseT, p.acceptTime, both, lastStep, obs.swingFoot.flat, loadShare >= p.acceptLoadFrac);
    return {
      ...g,
      targets: { ...baseTargets },
      constraints: { ...latConstraints, bothContact: both, newFootFlat: obs.swingFoot.flat, newFootLoaded: obs.swingFoot.fz > 10 },
    };
  }
  if (obs.phase === 'heelOff') {
    const g = decideHeelOff(obs.phaseT, p.heelTime, lastStep);
    return { ...g, targets: { ...baseTargets }, constraints: { ...latConstraints, bothContact: obs.stanceFoot.contact && obs.swingFoot.contact } };
  }
  if (obs.phase === 'hold') {
    const both = obs.stanceFoot.contact && obs.swingFoot.contact;
    const settleOk = both && obs.xcomInside
      && Math.abs(obs.comVX) <= 0.05 && Math.abs(obs.comVZ) <= 0.05
      && Math.abs(obs.trunkAngVelX) <= 0.35 && Math.abs(obs.trunkAngVelZ) <= 0.35
      && obs.supportMarginX > 0.01 && obs.supportMarginZ > 0.01;
    const g = decideHold(obs.phaseT, p.holdTime, lastStep, p.endHoldTime, settleOk, obs.stableTime);
    return {
      ...g,
      targets: { ...baseTargets, targetZ },
      constraints: { ...latConstraints, bothContact: both, lastStep, settleOk, xcomInside: obs.xcomInside },
    };
  }
  const transferCfg = { ...c.transfer, cycleComFrac: p.cycleComFrac, comTargetFrac: p.comTargetFrac };
  const dec = decideTransfer({
    stage: obs.transferStage,
    phaseT: obs.phaseT,
    transferElapsed: obs.transferElapsed,
    comX: obs.comX,
    comZ: obs.comZ,
    comVX: obs.comVX,
    comVZ: obs.comVZ,
    frontX: obs.stanceFoot.x,
    frontZ: obs.stanceFoot.z,
    stanceZ0: obs.stanceZ0,
    originX: obs.originX, originZ: obs.originZ,
    transferStartZ: obs.transferStartZ,
    stepCount: obs.stepCount,
    requireLat: c.requireLat,
    comY: obs.comY,
    supportMinX: obs.supportMinX,
    supportMaxX: obs.supportMaxX,
    supportMinZ: obs.supportMinZ,
    supportMaxZ: obs.supportMaxZ,
  }, transferCfg);
  return {
    advance: dec.action === 'toSwing',
    failed: dec.action === 'fallback',
    next: dec.action === 'toSwing' ? 'swing' : undefined,
    reason: dec.reason,
    transfer: dec,
    targets: { ...baseTargets, targetX: dec.targetX, targetZ: dec.targetZ, copX: dec.copX, copZ: dec.copZ, lateralTargetZ: dec.lateralTargetZ },
    constraints: { ...latConstraints,
      fwdOk: dec.fwdOk ?? false,
      latOk: dec.latOk ?? false,
      velOk: dec.velOk ?? false,
      xcomOk: dec.xcomOk ?? false,
      stanceContact: obs.stanceFoot.contact,
      swingContact: obs.swingFoot.contact,
    },
  };
}

export function decideTransfer(s: TransferSnapshot, c: TransferDecisionConfig): TransferDecision {
  const omega = Math.sqrt(9.81 / Math.max(0.3, s.comY));
  const dcmX = s.comX + s.comVX / omega;
  const dcmZ = s.comZ + s.comVZ / omega;
  const fracZ = s.stepCount > 0 ? c.cycleComFrac : c.comTargetFrac;
  const mx = Math.max(0, c.supportMarginX);
  const mz = Math.max(0, c.supportMarginZ);
  const clampS = (v: number, lo: number, hi: number): number => hi >= lo ? Math.max(lo, Math.min(hi, v)) : 0.5 * (lo + hi);
  const loX = s.supportMinX + mx, hiX = s.supportMaxX - mx;
  const loZ = s.supportMinZ + mz, hiZ = s.supportMaxZ - mz;
  const footZ = s.stanceZ0;
  const baseX = s.originX + (s.frontX - s.originX) * c.fwdRatio;
  const baseZ = s.originZ + (footZ - s.originZ) * fracZ;
  const targetX = clampS(baseX + c.dcmGainX * (dcmX - s.frontX), loX, hiX);
  const targetZ = clampS(baseZ + c.dcmGainZ * (dcmZ - footZ), loZ, hiZ);
  const lateralTargetZ = s.stage === 'fwd' ? clampS(s.transferStartZ, loZ, hiZ) : targetZ;
  const copFor = (dcm: number, target: number, lo: number, hi: number, m: number, k: number): number =>
    clampS(dcm - k * (target - dcm), lo + m, hi - m);
  const copX = copFor(dcmX, targetX, s.supportMinX, s.supportMaxX, mx, c.copKX);
  const copZ = c.copKZ > 0 ? copFor(dcmZ, lateralTargetZ, s.supportMinZ, s.supportMaxZ, mz, c.copKZ) : undefined;
  const baseFwd = { targetX, targetZ, copX, copZ, lateralTargetZ };
  const latFwdErr = targetX - s.comX;
  const latPush = envNum('SQC_WALK_TRANSFER_LAT_PUSH', 1);
  const latCopX = clampS(
    latFwdErr > 0
      ? Math.min(copX, s.comX - latPush * Math.min(0.055, 0.018 + latFwdErr * 1.2))
      : copX,
    s.supportMinX + mx, s.supportMaxX - mx,
  );
  const latK = envNum('SQC_WALK_TRANSFER_LAT_K', 1.0);
  const latCopZ = latK > 0
    ? clampS(dcmZ - latK * (targetZ - dcmZ), s.supportMinZ + mz, s.supportMaxZ - mz)
    : (c.copKZ > 0 ? copZ : undefined);
  const baseLat = { targetX, targetZ, copX: latCopX, copZ: latCopZ, lateralTargetZ };
  if (s.stage === 'fwd') {
    const fwdErr = targetX - s.comX;
    const reached = fwdErr <= c.fwdTol;
    const fwdPush = envNum('SQC_WALK_TRANSFER_FWD_PUSH', 1);
    const fwdCopX = clampS(
      fwdErr > 0
        ? Math.min(copX, s.comX - fwdPush * Math.min(0.055, 0.018 + fwdErr * 0.9))
        : copX,
      s.supportMinX + mx, s.supportMaxX - mx,
    );
    const fwdBase = { ...baseFwd, copX: fwdCopX };
    if (s.phaseT >= Math.min(c.fwdT, c.fwdMinT) && reached) {
      return { action: 'toLat', stage: 'lat', ...baseFwd, reason: 'fwd-done', fwdOk: true };
    }
    if (s.phaseT >= c.fwdT + c.fwdTimeout) {
      return { action: 'fallback', stage: 'fwd', ...fwdBase, reason: 'fwd-timeout', fwdOk: false };
    }
    return { action: 'stay', stage: 'fwd', ...fwdBase, reason: 'fwd-shift', fwdOk: false };
  }
  const latErr = targetZ - s.comZ;
  const fwdOk = s.comX >= s.originX + (s.frontX - s.originX) * c.fwdHoldRatio;
  const latOk = Math.abs(latErr) <= c.latTol;
  const velOk = Math.abs(s.comVZ) <= c.vzTol && Math.abs(s.comVX) <= c.vxTol;
  const margin = Math.max(0, c.xcomMargin);
  const xcomOk = c.xcomMargin < 0 || (
    dcmX >= s.supportMinX + margin && dcmX <= s.supportMaxX - margin
    && dcmZ >= s.supportMinZ + margin && dcmZ <= s.supportMaxZ - margin
  );
  const dwellOk = s.phaseT >= Math.min(c.latT, 0.08);
  const settled = dwellOk && latOk && velOk && fwdOk && xcomOk;
  const hardOut = s.transferElapsed >= c.fwdT + c.fwdTimeout + c.hardTimeout || s.phaseT >= c.hardTimeout;
  const softOut = s.phaseT >= c.latT + c.latTimeout;
  if (settled) return { action: 'toSwing', stage: 'lat', ...baseLat, reason: 'com-ready', fwdOk, latOk, velOk, xcomOk };
  if (s.requireLat ? hardOut : softOut) {
    return { action: 'fallback', stage: 'lat', ...baseLat, reason: 'lat-timeout', fwdOk, latOk, velOk, xcomOk };
  }
  return {
    action: 'stay', stage: 'lat', ...baseLat,
    reason: !latOk ? 'lat-shift' : !velOk ? 'com-vel' : !fwdOk ? 'fwd-hold' : !xcomOk ? 'xcom-out' : 'lat-hold',
    fwdOk, latOk, velOk, xcomOk,
  };
}

export function decidePrepare(phaseT: number, prepareTime: number): PhaseGate {
  return phaseT >= prepareTime
    ? { advance: true, next: 'shift', reason: 'apa-done' }
    : { advance: false, reason: 'apa' };
}

export function decideShift(
  phaseT: number, shiftTime: number, comZ: number, targetZ: number,
  tolZ: number, timeout: number,
): PhaseGate {
  const settled = phaseT >= shiftTime && Math.abs(comZ - targetZ) < tolZ;
  if (settled) return { advance: true, next: 'swing', reason: 'lat-ready' };
  if (phaseT >= shiftTime + timeout) return { advance: false, failed: true, reason: 'lat-timeout' };
  return { advance: false, reason: 'lat-shift' };
}

export function decideSwing(phaseT: number, swingTime: number, swingContact: boolean, timeout: number): PhaseGate {
  if (phaseT >= swingTime && !swingContact) return { advance: true, next: 'reach', reason: 'swing-done' };
  if (phaseT >= swingTime + timeout) return { advance: false, failed: true, reason: 'swing-blocked' };
  return { advance: false, reason: 'swing' };
}

export function decideReach(
  phaseT: number, reachTime: number, reachU: number, gate: number,
  found: boolean, swingContact: boolean,
): PhaseGate {
  if (reachU > gate && (found || (swingContact && phaseT > reachTime + 0.4))) {
    return { advance: true, next: 'accept', reason: 'foot-contact' };
  }
  if (phaseT > reachTime + 1) return { advance: false, failed: true, reason: 'foot-no-contact' };
  return { advance: false, reason: 'reach' };
}

export function decideAccept(
  phaseT: number, acceptT: number, bothContact: boolean, lastStep: boolean,
  newFlat: boolean, newLoaded: boolean,
): PhaseGate {
  if (bothContact && newFlat && newLoaded && phaseT >= Math.min(acceptT, 0.04)) {
    return { advance: true, next: lastStep ? 'hold' : 'heelOff', reason: lastStep ? 'settled-end' : 'settled' };
  }
  if (phaseT >= acceptT + 1.5) return { advance: false, failed: true, reason: 'accept-timeout' };
  return { advance: false, reason: bothContact && newFlat ? 'loading' : 'accept' };
}

export function decideHeelOff(phaseT: number, heelTime: number, lastStep: boolean): PhaseGate {
  return phaseT >= heelTime
    ? { advance: true, next: lastStep ? 'hold' : 'transfer', reason: 'heel-done' }
    : { advance: false, reason: 'heel' };
}

export function decideHold(
  phaseT: number, holdT: number, lastStep: boolean, endHoldT: number, settleOk: boolean, stableTime: number,
): PhaseGate {
  if (lastStep && phaseT >= endHoldT) {
    return settleOk && stableTime >= endHoldT
      ? { advance: true, next: 'stand', reason: 'terminal-stop' }
      : { advance: false, reason: 'terminal-settle' };
  }
  if (phaseT >= holdT) {
    return lastStep
      ? { advance: false, reason: settleOk ? 'terminal-hold' : 'terminal-settle' }
      : { advance: true, next: 'transfer', reason: 'hold-done' };
  }
  return { advance: false, reason: 'hold' };
}
