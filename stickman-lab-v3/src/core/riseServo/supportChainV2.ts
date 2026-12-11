import { solveSupport6d, type Support6dFootOut, type Support6dOutput } from './support6dQp';
import { copControlV2 } from './copControlV2';
import { checkCwcV2, type CwcV2Output } from './cwcV2';

export interface SupportChainV2Foot {
  active: boolean;
  footX: number;
  footZ: number;
  halfX: number;
  halfZ: number;
  copX: number;
  copVelX: number;
  copValid: boolean;
  fzRef: number;
  tauMax: number;
}

export interface SupportChainV2Input {
  mass: number;
  comX: number;
  comVX: number;
  comY: number;
  fzScale: number;
  copBlend: number;
  copKp: number;
  copKd: number;
  copFeedback: boolean;
  mu: number;
  fzMax: number;
  feet: [SupportChainV2Foot, SupportChainV2Foot];
}

export interface SupportChainV2FootOut extends Support6dFootOut {
  auth: number;
  copErr: number;
}

export interface SupportChainV2Output extends Omit<Support6dOutput, 'feet'> {
  feet: [SupportChainV2FootOut, SupportChainV2FootOut];
  fzTotal: number;
  cwc: [CwcV2Output, CwcV2Output];
}

export function solveSupportChainV2(i: SupportChainV2Input): SupportChainV2Output {
  const gravity = 9.81 * Math.max(0.5, Math.min(1.5, i.fzScale));
  const fzTotal = Math.max(1, i.mass * gravity);
  const omega = Math.sqrt(9.81 / Math.max(0.3, i.comY));
  const xcp = i.comX + i.comVX / omega;
  const blend = Math.max(0, Math.min(1, i.copBlend));
  const targetCop = (f: SupportChainV2Foot): number => {
    const want = f.footX + (xcp - f.footX) * blend;
    return Math.max(f.footX - f.halfX, Math.min(f.footX + f.halfX, want));
  };
  const cop = (f: SupportChainV2Foot): { cmd: number; auth: number; err: number } => {
    const out = copControlV2({
      target: targetCop(f),
      actual: f.copValid ? f.copX : targetCop(f),
      actualVel: f.copValid ? f.copVelX : 0,
      footX: f.footX,
      halfX: f.halfX,
      fzEst: 0.5 * fzTotal,
      tauMax: f.tauMax,
      kp: i.copKp,
      kd: i.copKd,
      enabled: i.copFeedback,
    });
    return { cmd: out.command, auth: out.authority, err: out.error };
  };
  const cl = cop(i.feet[0]);
  const cr = cop(i.feet[1]);
  const out = solveSupport6d({
    mass: i.mass,
    gravity,
    aY: 0,
    aZ: 0,
    feet: [
      { active: i.feet[0].active, x: i.feet[0].footX, z: i.feet[0].footZ, halfX: i.feet[0].halfX, halfZ: i.feet[0].halfZ, fyRef: i.feet[0].fzRef, fxRef: 0, copXRef: cl.cmd, copZRef: i.feet[0].footZ, fzMin: 5, fzMax: i.fzMax, mu: i.mu },
      { active: i.feet[1].active, x: i.feet[1].footX, z: i.feet[1].footZ, halfX: i.feet[1].halfX, halfZ: i.feet[1].halfZ, fyRef: i.feet[1].fzRef, fxRef: 0, copXRef: cr.cmd, copZRef: i.feet[1].footZ, fzMin: 5, fzMax: i.fzMax, mu: i.mu },
    ],
  });
  const mk = (f: Support6dFootOut, c: { auth: number; err: number }): SupportChainV2FootOut => ({ ...f, auth: c.auth, copErr: c.err });
  const cwcL = checkCwcV2({ fz: out.feet[0].fy, fx: out.feet[0].fx, copX: out.feet[0].copX, footX: i.feet[0].footX, halfX: i.feet[0].halfX, mu: i.mu, yaw: 0 });
  const cwcR = checkCwcV2({ fz: out.feet[1].fy, fx: out.feet[1].fx, copX: out.feet[1].copX, footX: i.feet[1].footX, halfX: i.feet[1].halfX, mu: i.mu, yaw: 0 });
  return { ...out, feet: [mk(out.feet[0], cl), mk(out.feet[1], cr)], fzTotal, cwc: [cwcL, cwcR] };
}
