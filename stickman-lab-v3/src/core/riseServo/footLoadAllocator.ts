import type { World } from '../world';
import type { Stage0FootState, Stage0State, SupportTarget } from './pipelineTypes';

export interface FootLoadState {
  side: 'l' | 'r';
  fz: number;
  copX: number;
  copZ: number;
  rightingError: number;
  archLoadFrac: number;
  archDeficit: number;
  authority: number;
  loadBias: number;
  copBiasZ: number;
  reason: string;
}

export interface FootLoadPlan {
  active: boolean;
  target: SupportTarget;
  feet: [FootLoadState, FootLoadState];
}

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function footLoad(f: Stage0FootState, side: 'l' | 'r'): FootLoadState {
  const fz = Math.max(1, f.fz);
  const archLoadFrac = Math.max(0, Math.min(1, f.sensor.parts.arch / fz));
  const archTarget = Math.abs(num('SQC_ARCH_LOAD_MIN_FRAC', 0.05));
  const archDeficit = archTarget > 1e-9 ? clamp((archTarget - archLoadFrac) / archTarget, 0, 1) : 0;
  const rightingError = Math.max(Math.abs(f.footRollTargetError), Math.abs(f.footPitchTargetError));
  const copGate = Math.max(1e-3, Math.abs(num('SQC_FOOT_RIGHTING_COP', 0.05)));
  const reserveGate = Math.max(1e-3, Math.abs(num('SQC_FOOT_RIGHTING_RESERVE', 0.10)));
  const authority = f.contact
    ? clamp(Math.min(f.copMarginNorm / copGate, f.ankleReserve / reserveGate, f.gripPose.weight), 0, 1)
    : 0;
  return {
    side,
    fz,
    copX: f.copX,
    copZ: f.copZ,
    rightingError,
    archLoadFrac,
    archDeficit,
    authority,
    loadBias: 0,
    copBiasZ: 0,
    reason: !f.contact ? 'no-contact' : authority <= 0 ? 'no-authority' : 'ok',
  };
}

/**
 * Stage1 load allocation.
 *
 * Stage0 only supplies a grip pose. This layer decides how much vertical
 * load each foot gets and nudges CoP toward a foot that must right itself.
 * It deliberately does not write joint targets.
 */
export function allocateFootLoads(w: World, st: Stage0State, base: SupportTarget, mass: number): FootLoadPlan {
  const l = st.feet[0];
  const r = st.feet[1];
  const fl = footLoad(l, 'l');
  const fr = footLoad(r, 'r');
  const total = base.fzL + base.fzR;
  const riseSymFz = num('SQC_STAGE1_RISE_SYM_FZ', 1) !== 0;
  const on = !riseSymFz && Math.abs(num('SQC_FOOT_ARCH', 1)) > 0 && l.contact && r.contact && base.feasible && total > 1e-6;
  if (!on) {
    return {
      active: false,
      target: base,
      feet: [fl, fr],
    };
  }

  const kRight = Math.abs(num('SQC_FOOT_LOAD_K_RIGHT', 0));
  const kArch = Math.abs(num('SQC_FOOT_LOAD_K_ARCH', 10));
  const biasMax = Math.abs(num('SQC_FOOT_LOAD_BIAS_MAX_FRAC', 0.18)) * total;
  const needL = fl.authority * (fl.rightingError * kRight + fl.archDeficit * kArch);
  const needR = fr.authority * (fr.rightingError * kRight + fr.archDeficit * kArch);
  const bias = clamp(needL - needR, -biasMax, biasMax);
  const minFz = Math.min(0.45 * total, Math.abs(num('SQC_FOOT_LOAD_MIN_FRAC', 0.10)) * total);
  let fzL = clamp(base.fzL + bias, minFz, total - minFz);
  let fzR = total - fzL;
  fl.loadBias = fzL - base.fzL;
  fr.loadBias = fzR - base.fzR;
  fl.fz = fzL;
  fr.fz = fzR;

  const kCop = Math.abs(num('SQC_FOOT_LOAD_K_COP', 0));
  const medialSign = (side: 'l' | 'r'): number => side === 'l' ? -1 : 1;
  fl.copBiasZ = fl.archDeficit * fl.authority * kCop * medialSign('l');
  fr.copBiasZ = fr.archDeficit * fr.authority * kCop * medialSign('r');

  const copClamp = (f: Stage0FootState, z: number): number => {
    const lo = f.supportMinZ + 0.002;
    const hi = f.supportMaxZ - 0.002;
    return lo < hi ? clamp(z, lo, hi) : z;
  };
  const copL = copClamp(l, base.copZL + fl.copBiasZ);
  const copR = copClamp(r, base.copZR + fr.copBiasZ);
  const contactCenterOn = num('SQC_CONTACT_CENTER', 0) !== 0;
  const cxL = contactCenterOn ? l.supportCenterX : l.footX;
  const cxR = contactCenterOn ? r.supportCenterX : r.footX;
  const target: SupportTarget = {
    ...base,
    fzL,
    fzR,
    copZL: copL,
    copZR: copR,
    wrenches: [
      [base.wrenches[0]?.[0] ?? 0, fzL, 0, 0, 0, (base.copL - cxL) * fzL],
      [base.wrenches[1]?.[0] ?? 0, fzR, 0, 0, 0, (base.copR - cxR) * fzR],
    ],
  };
  const plan: FootLoadPlan = { active: true, target, feet: [fl, fr] };
  const g = globalThis as { __SQC_FOOT_LOAD_PLAN?: unknown };
  g.__SQC_FOOT_LOAD_PLAN = {
    active: 1,
    total,
    bias: +bias.toFixed(2),
    base: { fzL: +base.fzL.toFixed(1), fzR: +base.fzR.toFixed(1) },
    target: { fzL: +fzL.toFixed(1), fzR: +fzR.toFixed(1), copZL: +copL.toFixed(4), copZR: +copR.toFixed(4) },
    l: { ...fl, fz: +fl.fz.toFixed(1) },
    r: { ...fr, fz: +fr.fz.toFixed(1) },
    mass: +mass.toFixed(2),
    clock: +w.clock.toFixed(3),
  };
  return plan;
}
