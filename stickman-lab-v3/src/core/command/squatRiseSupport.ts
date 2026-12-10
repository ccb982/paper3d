import type { World } from '../world';
import { sampleFootContact } from '../servo/footContact';
import { solveStaticLegTorques } from '../servo/legInverseDynamics';

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

export interface RiseSupportOut {
  supportOk: boolean;
  both: boolean;
  contactL: boolean;
  contactR: boolean;
  minMargin: number;
  fzL: number; fzR: number;
  copL: number; copR: number;
  hipL: number; hipR: number;
  kneeL: number; kneeR: number;
  ankleL: number; ankleR: number;
}

/** 起立专属支撑：只读接触/CoP，输出本帧 fz/CoP 与髋膝踝支撑前馈。 */
export function solveRiseSupport(w: World, comX: number, mass: number): RiseSupportOut {
  const l = sampleFootContact(w, 'l');
  const r = sampleFootContact(w, 'r');
  const mg = Math.max(1, mass * 9.81);
  const margin = Math.abs(num('SQR_SUPPORT_MARGIN', 0.02));
  const both = l.contact && r.contact;
  const span = Math.max(0.05, Math.abs(r.footX - l.footX));
  const fracL = both ? clamp((r.footX - comX) / span, 0.15, 0.85) : l.contact ? 1 : 0;
  const fzL = mg * fracL;
  const fzR = mg * (1 - fracL);
  const copX = (f: typeof l, fz: number): number => {
    if (!f.contact) return f.footX;
    return clamp(f.footX + (comX - f.footX) * 0.5, f.supportMinX + margin, f.supportMaxX - margin);
  };
  // 论文：STS 起身 CoP 向前掌移动，但必须留在支撑面内并留 margin。
  const fwd = clamp(Math.abs(num('SQR_COP_FWD_FRAC', 0.30)), 0, 1);
  const copZ = (f: typeof l): number => f.contact
    ? clamp(f.supportMinZ + (f.supportMaxZ - f.supportMinZ) * fwd, f.supportMinZ + margin, f.supportMaxZ - margin)
    : f.footZ;
  const cL = copX(l, fzL), cR = copX(r, fzR);
  const zL = copZ(l), zR = copZ(r);
  const idL = solveStaticLegTorques(w, 'l', { ...l, copX: cL, copZ: zL }, Math.max(0, fzL), {}, {}, [], 0);
  const idR = solveStaticLegTorques(w, 'r', { ...r, copX: cR, copZ: zR }, Math.max(0, fzR), {}, {}, [], 0);
  const minMargin = Math.min(l.copMarginNorm, r.copMarginNorm);
  const supportOk = both && minMargin >= Math.abs(num('SQR_SUPPORT_COP_MIN', 0.01));
  const out: RiseSupportOut = {
    supportOk, both, contactL: l.contact, contactR: r.contact, minMargin, fzL, fzR, copL: cL, copR: cR,
    hipL: idL.hip, hipR: idR.hip, kneeL: idL.knee, kneeR: idR.knee,
    ankleL: idL.ankle, ankleR: idR.ankle,
  };
  const dbg = {
    ...out,
    marginL: +l.copMarginNorm.toFixed(3), marginR: +r.copMarginNorm.toFixed(3),
    contactL: l.contact ? 1 : 0, contactR: r.contact ? 1 : 0, t: +w.clock.toFixed(3),
  };
  (globalThis as { __SQC_RISE_SUPPORT?: unknown }).__SQC_RISE_SUPPORT = dbg;
  const g = globalThis as unknown as { __SQC_RISE_SUPPORT_TRAIL?: Array<Record<string, number | boolean>> };
  const st = g.__SQC_RISE_SUPPORT_TRAIL ?? (g.__SQC_RISE_SUPPORT_TRAIL = []);
  st.push({ t: dbg.t, ok: dbg.supportOk ? 1 : 0, cL: dbg.contactL, cR: dbg.contactR, fzL: +dbg.fzL.toFixed(0), fzR: +dbg.fzR.toFixed(0), mL: dbg.marginL, mR: dbg.marginR });
  if (st.length > 60000) st.shift();
  return out;
}
