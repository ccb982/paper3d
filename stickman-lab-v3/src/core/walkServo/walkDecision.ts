export type WalkPhaseName =
  | 'prepare' | 'shift' | 'swing' | 'reach' | 'accept' | 'heelOff' | 'hold' | 'transfer';

export interface PhaseGate {
  advance: boolean;
  next?: WalkPhaseName;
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
}

export interface TransferDecision {
  action: 'stay' | 'toLat' | 'toSwing' | 'fallback';
  stage: 'fwd' | 'lat';
  targetX: number;
  targetZ: number;
  copX?: number;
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
  contact: boolean;
  flat: boolean;
  grip: string;
  fz: number;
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
  frameRollError: number;
  stanceFoot: FootObservation;
  swingFoot: FootObservation;
  stanceZ0: number;
  transferStage: 'fwd' | 'lat';
  transferElapsed: number;
  transferStartZ: number;
  landFound: boolean;
  landTimeoutLogged: boolean;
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
  hipShareBase: number;
  hipShareRollK: number;
  latKff: number;
  latKp: number;
  latKd: number;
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

export function decideWalkPhase(obs: WalkObservation, c: WalkDecisionConfig): WalkPhaseDecision {
  const lastStep = obs.stepCount + 1 >= Math.max(1, obs.maxSteps);
  const warmup = obs.stepKind === 'warmup';
  const p = warmup ? c.profiles.warmup : c.profiles.steady;
  const targetZ = (obs.stanceZ0 || obs.stanceFoot.z) * (warmup ? p.comTargetFrac : p.cycleComFrac);
  const rollErr = Number.isFinite(obs.frameRollError) ? obs.frameRollError : 0;
  const hipShare = Math.max(0.55, Math.min(1, p.hipShareBase - Math.abs(rollErr) * p.hipShareRollK));
  const baseTargets: Record<string, number> = {
    hipShare,
    trunkShare: 1 - hipShare,
    latKff: p.latKff,
    latKp: p.latKp,
    latKd: p.latKd,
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
    leanForward: p.leanForward,
    leanLateral: p.leanLateral,
  };
  if (obs.phase === 'prepare') {
    const g = decidePrepare(obs.phaseT, p.prepareTime);
    return { ...g, targets: { ...baseTargets, targetZ }, constraints: { dualSupport: obs.stanceFoot.contact && obs.swingFoot.contact } };
  }
  if (obs.phase === 'shift') {
    const g = decideShift(obs.phaseT, p.shiftTime, obs.comZ, targetZ, p.shiftTol, p.shiftTimeout);
    return {
      ...g,
      targets: { ...baseTargets, targetZ },
      constraints: {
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
      constraints: { swingAirborne: !obs.swingFoot.contact, swingFz: obs.swingFoot.fz, stanceContact: obs.stanceFoot.contact },
    };
  }
  if (obs.phase === 'reach') {
    const g = decideReach(obs.phaseT, p.reachTime, obs.reachU, p.landGate, obs.landFound, obs.swingFoot.contact, obs.landTimeoutLogged);
    return {
      ...g,
      targets: { ...baseTargets },
      constraints: { footFlat: obs.landFound, footholdOk: obs.landFound && obs.reachU > p.landGate },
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
      constraints: { bothContact: both, newFootFlat: obs.swingFoot.flat, newFootLoaded: obs.swingFoot.fz > 10 },
    };
  }
  if (obs.phase === 'heelOff') {
    const g = decideHeelOff(obs.phaseT, p.heelTime);
    return { ...g, targets: { ...baseTargets }, constraints: { bothContact: obs.stanceFoot.contact && obs.swingFoot.contact } };
  }
  if (obs.phase === 'hold') {
    const g = decideHold(obs.phaseT, p.holdTime, lastStep, p.endHoldTime);
    return {
      ...g,
      targets: { ...baseTargets, targetZ },
      constraints: { bothContact: obs.stanceFoot.contact && obs.swingFoot.contact, lastStep },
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
    stanceZ0: obs.stanceZ0 || obs.stanceFoot.z,
    transferStartZ: obs.transferStartZ,
    stepCount: obs.stepCount,
    requireLat: c.requireLat,
    comY: obs.comY,
    supportMinX: obs.stanceFoot.supportMinX,
    supportMaxX: obs.stanceFoot.supportMaxX,
    supportMinZ: obs.stanceFoot.supportMinZ,
    supportMaxZ: obs.stanceFoot.supportMaxZ,
  }, transferCfg);
  return {
    advance: dec.action === 'toSwing',
    next: dec.action === 'toSwing' ? 'swing' : undefined,
    reason: dec.reason,
    transfer: dec,
    targets: { ...baseTargets, targetX: dec.targetX, targetZ: dec.targetZ, copX: dec.copX, lateralTargetZ: dec.lateralTargetZ },
    constraints: {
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
  const fracZ = s.stepCount > 0 ? c.cycleComFrac : c.comTargetFrac;
  const targetX = s.frontX * c.fwdRatio;
  const targetZ = (s.stanceZ0 || s.frontZ) * fracZ;
  const lateralTargetZ = s.stage === 'fwd' ? s.transferStartZ : targetZ;
  if (s.stage === 'fwd') {
    const fwdErr = targetX - s.comX;
    const reached = fwdErr <= c.fwdTol;
    const copX = s.comX - Math.max(0.02, Math.min(0.06, c.fwdRatio * 0.06 + fwdErr * 0.2));
    if ((s.phaseT >= Math.min(c.fwdT, c.fwdMinT) && reached) || s.phaseT >= c.fwdT + c.fwdTimeout) {
      return { action: 'toLat', stage: 'lat', targetX, targetZ, copX, lateralTargetZ, reason: 'fwd-done', fwdOk: true };
    }
    return { action: 'stay', stage: 'fwd', targetX, targetZ, copX, lateralTargetZ, reason: 'fwd-shift', fwdOk: false };
  }
  const latErr = targetZ - s.comZ;
  const fwdOk = s.comX >= s.frontX * c.fwdHoldRatio;
  const latOk = Math.abs(latErr) <= c.latTol;
  const velOk = Math.abs(s.comVZ) <= c.vzTol && Math.abs(s.comVX) <= c.vxTol;
  const omega = Math.sqrt(9.81 / Math.max(0.3, s.comY));
  const xcomX = s.comX + s.comVX / omega;
  const xcomZ = s.comZ + s.comVZ / omega;
  const margin = Math.max(0, c.xcomMargin);
  const xcomOk = c.xcomMargin < 0 || (
    xcomX >= s.supportMinX + margin && xcomX <= s.supportMaxX - margin
    && xcomZ >= s.supportMinZ + margin && xcomZ <= s.supportMaxZ - margin
  );
  const dwellOk = s.phaseT >= Math.min(c.latT, 0.08);
  const settled = dwellOk && latOk && velOk && fwdOk && xcomOk;
  const hardOut = s.phaseT >= c.hardTimeout;
  const softOut = s.phaseT >= c.latT + c.latTimeout;
  if (settled) {
    return { action: 'toSwing', stage: 'lat', targetX, targetZ, lateralTargetZ, reason: 'com-ready', fwdOk, latOk, velOk, xcomOk };
  }
  if (s.requireLat ? hardOut : softOut) {
    return {
      action: s.requireLat ? 'fallback' : 'toSwing', stage: 'lat', targetX, targetZ, lateralTargetZ,
      reason: 'lat-timeout', fwdOk, latOk, velOk, xcomOk,
    };
  }
  return {
    action: 'stay', stage: 'lat', targetX, targetZ, lateralTargetZ,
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
  if (phaseT >= shiftTime + timeout) return { advance: true, next: 'swing', reason: 'lat-timeout' };
  return { advance: false, reason: 'lat-shift' };
}

export function decideSwing(phaseT: number, swingTime: number, swingContact: boolean, timeout: number): PhaseGate {
  if ((phaseT >= swingTime && !swingContact) || phaseT >= swingTime + timeout) {
    return { advance: true, next: 'reach', reason: phaseT >= swingTime ? 'swing-done' : 'swing-timeout' };
  }
  return { advance: false, reason: 'swing' };
}

export function decideReach(
  phaseT: number, reachTime: number, reachU: number, gate: number,
  found: boolean, swingContact: boolean, timeoutLog: boolean,
): PhaseGate {
  if (reachU > gate && (found || (swingContact && phaseT > reachTime + 0.4))) {
    return { advance: true, next: 'accept', reason: 'foot-contact' };
  }
  if (phaseT > reachTime + 1.0 && !swingContact && !timeoutLog) {
    return { advance: false, reason: 'foot-no-contact' };
  }
  return { advance: false, reason: 'reach' };
}

export function decideAccept(
  phaseT: number, acceptT: number, bothContact: boolean, lastStep: boolean,
  newFlat: boolean, newLoaded: boolean,
): PhaseGate {
  if (bothContact && newFlat && newLoaded && phaseT >= Math.min(acceptT, 0.04)) {
    return { advance: true, next: lastStep ? 'hold' : 'heelOff', reason: lastStep ? 'settled-end' : 'settled' };
  }
  if (phaseT >= acceptT + 1.0) return { advance: true, next: 'heelOff', reason: 'accept-timeout' };
  return { advance: false, reason: bothContact && newFlat ? 'loading' : 'accept' };
}

export function decideHeelOff(phaseT: number, heelTime: number): PhaseGate {
  return phaseT >= heelTime
    ? { advance: true, next: 'hold', reason: 'heel-done' }
    : { advance: false, reason: 'heel' };
}

export function decideHold(
  phaseT: number, holdT: number, lastStep: boolean, endHoldT: number,
): PhaseGate {
  if (lastStep && phaseT >= endHoldT) return { advance: true, next: 'prepare', reason: 'terminal-stop' };
  if (phaseT >= holdT) {
    return lastStep
      ? { advance: false, reason: 'terminal-hold' }
      : { advance: true, next: 'transfer', reason: 'hold-done' };
  }
  return { advance: false, reason: 'hold' };
}
