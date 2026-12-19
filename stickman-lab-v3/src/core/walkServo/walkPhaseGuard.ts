import type { WalkObservation } from './walkDecision';

export interface Stage1SupportSummary {
  activeL: boolean;
  activeR: boolean;
  contactOkL: boolean;
  contactOkR: boolean;
  loadFeasible: boolean;
  copResidual: number;
  copResidualX: number;
  copResidualZ: number;
}

export interface TrunkSelectionInput {
  phase: WalkObservation['phase'];
  stepKind: WalkObservation['stepKind'];
  settlingPhase: boolean;
  terminalHold: boolean;
  slipStance: boolean;
  slipSwing: boolean;
  balanceLean: { sagittal: number; lateral: number } | null;
  decisionLean: { sagittal: number; lateral: number };
  previousStage1: Stage1SupportSummary | null;
  copLimit: number;
  faultScale: number;
}

export interface TrunkSelection {
  source: 'terminal-handback' | 'slip-guard' | 'transfer-rejected-support' | 'balance-plan' | 'decision';
  plannedSagittal: number;
  plannedLateral: number;
  selectedSagittal: number;
  selectedLateral: number;
  supportFault: boolean;
  supportScale: number;
  supportFaultReason: 'contact' | 'load' | 'cop-residual' | 'none' | null;
  transferRejected: boolean;
  slipGuard: boolean;
  terminalHandback: boolean;
}

export function phaseSettleStatus(obs: WalkObservation, phase: WalkObservation['phase']): { ok: boolean; reason: string } {
  const both = obs.stanceFoot.contact && obs.swingFoot.contact;
  const noSlip = !obs.slipStance && !obs.slipSwing;
  const velOk = Math.abs(obs.comVX) <= 0.28 && Math.abs(obs.comVZ) <= 0.28;
  const marginOk = obs.supportMarginX > -0.03 && obs.supportMarginZ > -0.03;
  if (phase === 'accept') {
    const loadOk = obs.stepKind !== 'steady' || obs.loadShareSwing >= 0.40;
    const ok = both && noSlip && obs.swingFoot.flat && velOk && marginOk && loadOk;
    return { ok, reason: !both ? 'no-both-contact' : !noSlip ? 'slip' : !obs.swingFoot.flat ? 'not-flat' : !velOk ? 'com-vel' : !marginOk ? 'support-margin' : !loadOk ? 'load-share' : 'ok' };
  }
  if (phase === 'heelOff' || phase === 'transfer') {
    const ok = both && noSlip && velOk && marginOk;
    return { ok, reason: !both ? 'no-both-contact' : !noSlip ? 'slip' : !velOk ? 'com-vel' : !marginOk ? 'support-margin' : 'ok' };
  }
  if (phase === 'hold') {
    const ok = both && noSlip;
    return { ok, reason: !both ? 'no-both-contact' : !noSlip ? 'slip' : 'ok' };
  }
  return { ok: true, reason: 'ok' };
}

export function resolveTrunkCommand(input: TrunkSelectionInput): TrunkSelection {
  const terminalHandback = input.terminalHold;
  const slipGuard = input.stepKind === 'steady' && (input.slipStance || input.slipSwing)
    && (input.phase === 'accept' || input.phase === 'heelOff' || input.phase === 'hold' || input.settlingPhase);
  const prev = input.previousStage1;
  const contactFault = !!prev && ((prev.activeL && !prev.contactOkL) || (prev.activeR && !prev.contactOkR));
  const supportFault = !!prev && (contactFault || !prev.loadFeasible || prev.copResidual > input.copLimit);
  const supportScale = supportFault ? input.faultScale : 1;
  const wantsBalance = input.stepKind === 'steady' && !terminalHandback && !!input.balanceLean
    && (input.settlingPhase || input.phase === 'accept' || input.phase === 'heelOff' || input.phase === 'hold' || input.phase === 'transfer');
  const transferRejected = input.phase === 'transfer' && wantsBalance && supportFault;
  const useBalance = wantsBalance && !transferRejected;
  const plannedSagittal = useBalance ? input.balanceLean!.sagittal : input.decisionLean.sagittal;
  const plannedLateral = useBalance ? input.balanceLean!.lateral : input.decisionLean.lateral;
  const source: TrunkSelection['source'] = terminalHandback ? 'terminal-handback'
    : slipGuard ? 'slip-guard'
      : transferRejected ? 'transfer-rejected-support'
        : useBalance ? 'balance-plan' : 'decision';
  const drop = terminalHandback || slipGuard;
  const supportFaultReason: TrunkSelection['supportFaultReason'] = !prev ? null
    : contactFault ? 'contact' : !prev.loadFeasible ? 'load' : prev.copResidual > input.copLimit ? 'cop-residual' : 'none';
  return {
    source, plannedSagittal, plannedLateral,
    selectedSagittal: drop ? 0 : plannedSagittal * supportScale,
    selectedLateral: drop ? 0 : plannedLateral * supportScale,
    supportFault, supportScale, supportFaultReason, transferRejected, slipGuard, terminalHandback,
  };
}

export interface SwingReleaseInput {
  phase: WalkObservation['phase'];
  phaseT: number;
  swingU: number;
  loadShareSwing: number;
  latch: boolean;
  lowLoad: number;
  highLoad: number;
  graceT: number;
}

export interface SwingReleaseResult {
  latch: boolean;
  releaseHold: boolean;
  released: boolean;
}

export function resolveSwingRelease(input: SwingReleaseInput): SwingReleaseResult {
  let latch = input.latch;
  let releaseHold = false;
  if (input.phase === 'swing' || input.phase === 'reach') {
    const graceT = input.phase === 'swing' ? input.graceT : 0;
    if (!latch && input.loadShareSwing <= input.lowLoad) {
      latch = true;
    } else if (latch && input.phaseT > graceT && input.loadShareSwing >= input.highLoad) {
      latch = false;
      releaseHold = true;
    }
  } else {
    latch = false;
  }
  const released = latch && ((input.phase === 'swing' && input.swingU > 0.02) || input.phase === 'reach');
  return { latch, releaseHold, released };
}
