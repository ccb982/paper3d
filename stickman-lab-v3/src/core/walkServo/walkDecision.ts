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
}

export interface TransferDecision {
  action: 'stay' | 'toLat' | 'toSwing';
  stage: 'fwd' | 'lat';
  targetX: number;
  targetZ: number;
  copX?: number;
  lateralTargetZ: number;
  reason: string;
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
      return { action: 'toLat', stage: 'lat', targetX, targetZ, copX, lateralTargetZ, reason: 'fwd-done' };
    }
    return { action: 'stay', stage: 'fwd', targetX, targetZ, copX, lateralTargetZ, reason: 'fwd-shift' };
  }
  const latErr = targetZ - s.comZ;
  const fwdOk = s.comX >= s.frontX * c.fwdHoldRatio;
  const latOk = Math.abs(latErr) <= c.latTol;
  const velOk = Math.abs(s.comVZ) <= c.vzTol && Math.abs(s.comVX) <= c.vxTol;
  const settled = s.phaseT >= c.latT && latOk && velOk && fwdOk;
  const timedOut = s.requireLat
    ? s.phaseT >= c.hardTimeout
    : s.phaseT >= c.latT + c.latTimeout;
  if (settled || timedOut) {
    return {
      action: 'toSwing', stage: 'lat', targetX, targetZ, lateralTargetZ,
      reason: settled ? 'com-ready' : 'lat-timeout',
    };
  }
  return {
    action: 'stay', stage: 'lat', targetX, targetZ, lateralTargetZ,
    reason: !latOk ? 'lat-shift' : !velOk ? 'com-vel' : !fwdOk ? 'fwd-hold' : 'lat-hold',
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
): PhaseGate {
  if (bothContact && phaseT >= acceptT) {
    return { advance: true, next: lastStep ? 'hold' : 'heelOff', reason: lastStep ? 'settled-end' : 'settled' };
  }
  if (phaseT >= acceptT + 1.0) return { advance: true, next: 'heelOff', reason: 'accept-timeout' };
  return { advance: false, reason: 'accept' };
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
