import type { Stage0State, SupportTarget } from './pipelineTypes';

export interface SupportBudget {
  fzTotal: number;
  fzMin: number;
  fzMax: number;
  copL: { min: number; max: number };
  copR: { min: number; max: number };
  copZL: { min: number; max: number };
  copZR: { min: number; max: number };
  loadFracL: { min: number; max: number };
  loadFracR: { min: number; max: number };
  ankleReserve: number;
  copReserve: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function buildSupportBudget(st: Stage0State, target: SupportTarget, mass: number): SupportBudget {
  const mg = Math.max(1, mass * 9.81);
  const l = st.feet[0];
  const r = st.feet[1];
  const frac = Math.max(0.1, Math.min(1, Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_COP_SUPPORT_FRAC ?? 0.7)));
  const box = (f: typeof l) => ({
    min: f.footX - Math.abs(f.halfX) * frac,
    max: f.footX + Math.abs(f.halfX) * frac,
  });
  const boxZ = (f: typeof l) => ({
    min: f.footZ - Math.abs(f.halfZ) * frac,
    max: f.footZ + Math.abs(f.halfZ) * frac,
  });
  const margin = Math.max(0, Math.min(
    l.contact ? Math.abs(l.halfX) - Math.abs(l.copX - l.footX) : 0,
    r.contact ? Math.abs(r.halfX) - Math.abs(r.copX - r.footX) : 0,
  ));
  return {
    fzTotal: mg,
    fzMin: 0,
    fzMax: mg * 1.5,
    copL: box(l), copR: box(r),
    copZL: boxZ(l), copZR: boxZ(r),
    loadFracL: { min: 0, max: 1 },
    loadFracR: { min: 0, max: 1 },
    ankleReserve: Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_ANKLE_RESERVE ?? 0.2)),
    copReserve: margin,
  };
}
