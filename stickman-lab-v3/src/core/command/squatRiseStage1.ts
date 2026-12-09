import type { World } from '../world';
import { solveStaticLegTorques } from '../servo/legInverseDynamics';
import type { RiseStage0Out } from './squatRiseStage0';

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

/** 起立专属 Stage1：按 stage0 的实际接触/CoP 做支撑面内配载与支撑力矩。 */
export interface RiseStage1Out {
  feasible: boolean;
  supportScale: number;
  minMargin: number;
  contactL: boolean;
  contactR: boolean;
  fzL: number;
  fzR: number;
  copL: number;
  copR: number;
  copZL: number;
  copZR: number;
  hipL: number; hipR: number;
  kneeL: number; kneeR: number;
  ankleL: number; ankleR: number;
}

export function riseStage1(w: World, st0: RiseStage0Out): RiseStage1Out {
  const l = st0.l, r = st0.r;
  const mg = Math.max(1, st0.mass * 9.81);
  const margin = Math.max(0.005, Math.abs(num('SQR_STAGE1_MARGIN', 0.02)));
  const copMin = Math.max(0.002, Math.abs(num('SQR_STAGE1_COP_MIN', 0.01)));
  const fwd = clamp(num('SQR_COP_FWD_FRAC', 0.30), 0, 1);
  const span = Math.max(0.05, Math.abs(r.footX - l.footX));

  const actualFz = Math.max(1e-6, l.fzFiltered + r.fzFiltered);
  const actualCopX = (l.copXFiltered * l.fzFiltered + r.copXFiltered * r.fzFiltered) / actualFz;
  // 只把实测 CoP 偏差作为小修正；主目标是 CoM 在支撑面内的投影。
  const targetCenter = st0.comX + (st0.comX - actualCopX) * Math.abs(num('SQR_STAGE1_COP_KP', 0.20));
  const fracL = st0.both ? clamp((r.footX - st0.comX) / span, 0.15, 0.85) : l.contact ? 1 : 0;
  const fzL = st0.any ? mg * fracL : 0;
  const fzR = st0.any ? mg * (1 - fracL) : 0;

  const tx = (f: typeof l): number => clamp(targetCenter, f.supportMinX + margin, f.supportMaxX - margin);
  const tz = (f: typeof l): number => clamp(f.supportMinZ + (f.supportMaxZ - f.supportMinZ) * fwd, f.supportMinZ + margin, f.supportMaxZ - margin);
  const txL = l.contact ? tx(l) : l.copX;
  const txR = r.contact ? tx(r) : r.copX;
  const tzL = l.contact ? tz(l) : l.copZ;
  const tzR = r.contact ? tz(r) : r.copZ;

  const idL = solveStaticLegTorques(w, 'l', { ...l, copX: txL, copZ: tzL }, fzL, {}, {}, [], 0);
  const idR = solveStaticLegTorques(w, 'r', { ...r, copX: txR, copZ: tzR }, fzR, {}, {}, [], 0);
  const minMargin = Math.min(l.contact ? l.copMarginNorm : 1, r.contact ? r.copMarginNorm : 1);
  const feasible = st0.any && minMargin >= copMin;
  const out: RiseStage1Out = {
    feasible,
    supportScale: feasible ? 1 : st0.any ? 0.5 : 0,
    minMargin,
    contactL: st0.contactL, contactR: st0.contactR,
    fzL, fzR, copL: txL, copR: txR, copZL: tzL, copZR: tzR,
    hipL: idL.hip, hipR: idR.hip, kneeL: idL.knee, kneeR: idR.knee,
    ankleL: idL.ankle, ankleR: idR.ankle,
  };
  (globalThis as { __SQC_RISE_SUPPORT?: unknown }).__SQC_RISE_SUPPORT = {
    supportOk: feasible ? 1 : 0, minMargin: +minMargin.toFixed(3),
    fzL: +fzL.toFixed(0), fzR: +fzR.toFixed(0),
    copL: +txL.toFixed(3), copR: +txR.toFixed(3),
    hipL: +out.hipL.toFixed(2), hipR: +out.hipR.toFixed(2),
    kneeL: +out.kneeL.toFixed(2), kneeR: +out.kneeR.toFixed(2),
    ankleL: +out.ankleL.toFixed(2), ankleR: +out.ankleR.toFixed(2),
    contactL: out.contactL ? 1 : 0, contactR: out.contactR ? 1 : 0,
    supportScale: out.supportScale, t: +w.clock.toFixed(3),
  };
  (globalThis as { __SQC_RISE_STAGE1?: unknown }).__SQC_RISE_STAGE1 = out;
  return out;
}
