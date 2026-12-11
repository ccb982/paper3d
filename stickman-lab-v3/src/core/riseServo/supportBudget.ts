import type { World } from '../world';
import type { Stage0State } from './pipelineTypes';
import { solveStaticLegTorques } from './legInverseDynamics';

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
  ankleTauReserveL: number;
  ankleTauReserveR: number;
  ankleCopReserveL: number;
  ankleCopReserveR: number;
  hipTauReserveL: number;
  hipTauReserveR: number;
  kneeTauReserveL: number;
  kneeTauReserveR: number;
  hipScaleL: number;
  hipScaleR: number;
  kneeScaleL: number;
  kneeScaleR: number;
  footScaleL: number;
  footScaleR: number;
  jointScaleL: number;
  jointScaleR: number;
  supportScaleL: number;
  supportScaleR: number;
  supportScale: number;
  preLossScaleL: number;
  preLossScaleR: number;
  preLossCopL: number;
  preLossCopR: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

interface PreLossState { l: number; r: number; cl: number; cr: number; t: number }
const _preLoss = new WeakMap<World, PreLossState>();

export function buildSupportBudget(w: World, st: Stage0State, mass: number): SupportBudget {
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
  const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
  const reqX = Math.abs(Number(env.SQC_SUPPORT_BUDGET_COP_REQ ?? 0.03));
  const reqZ = Math.abs(Number(env.SQC_SUPPORT_BUDGET_COP_REQ_Z ?? 0.02));
  const legBudget = (side: 'l' | 'r', f: typeof l): {
    tauReserve: number; copReserve: number; scaleX: number; scaleZ: number; scale: number;
    footScale: number; jointScale: number;
    hipTauReserve: number; kneeTauReserve: number; hipScale: number; kneeScale: number;
  } => {
    const i2 = w.body.dofByName(`foot_${side}`, 2);
    const i0 = w.body.dofByName(`foot_${side}`, 0);
    const d2 = i2 >= 0 ? w.body.dofs[i2] : undefined;
    const d0 = i0 >= 0 ? w.body.dofs[i0] : undefined;
    const a2 = i2 >= 0 ? Math.abs(w.executor.ledger[i2]?.applied ?? 0) : 0;
    const a0 = i0 >= 0 ? Math.abs(w.executor.ledger[i0]?.applied ?? 0) : 0;
    const t2 = d2 ? Math.max(0, Math.abs(d2.tauMax) - a2) : 0;
    const t0 = d0 ? Math.max(0, Math.abs(d0.tauMax) - a0) : 0;
    const fz = Math.max(10, f.fz);
    // 用脚掌半宽/半长做几何余量（与 stage2Authority 同口径），
    // 不用 contact patch 的 supportMin/Max（接触点估计会偶发把 CoP 算到框外）。
    const copX = Math.max(0, Math.abs(f.halfX) - Math.abs(f.copX - f.footX));
    const copZ = Math.max(0, Math.abs(f.halfZ) - Math.abs(f.copZ - f.footZ));
    const tauCopX = t2 / fz;
    const tauCopZ = t0 / fz;
    const reserveX = Math.min(copX, tauCopX);
    const reserveZ = Math.min(copZ, tauCopZ);
    const scaleX = reqX > 1e-9 ? Math.max(0, Math.min(1, reserveX / reqX)) : 1;
    const scaleZ = reqZ > 1e-9 ? Math.max(0, Math.min(1, reserveZ / reqZ)) : 1;
    // Stage1 现在同时估算 hip/knee 的支撑力矩预算，不再只看踝/CoP。
    const id = solveStaticLegTorques(w, side, f.sensor, fz, {}, {}, [], 0);
    const hip2 = w.body.dofByName(`hip_${side}`, 2);
    const knee2 = w.body.dofByName(`knee_${side}`, 2);
    const hipD = hip2 >= 0 ? w.body.dofs[hip2] : undefined;
    const kneeD = knee2 >= 0 ? w.body.dofs[knee2] : undefined;
    const hipApplied = hip2 >= 0 ? Math.abs(w.executor.ledger[hip2]?.applied ?? 0) : 0;
    const kneeApplied = knee2 >= 0 ? Math.abs(w.executor.ledger[knee2]?.applied ?? 0) : 0;
    const hipMax = hipD ? Math.max(1, Math.abs(hipD.tauMax)) : 1;
    const kneeMax = kneeD ? Math.max(1, Math.abs(kneeD.tauMax)) : 1;
    const hipUse = Math.max(hipApplied, Math.abs(id.hip));
    const kneeUse = Math.max(kneeApplied, Math.abs(id.knee));
    const hipTauReserve = Math.max(0, hipMax - hipUse);
    const kneeTauReserve = Math.max(0, kneeMax - kneeUse);
    const budgetDead = Math.max(0, Math.min(0.9, Math.abs(Number(env.SQC_JOINT_BUDGET_DEAD ?? 0.2))));
    const jointScale = (reserve: number, max: number): number => {
      const frac = reserve / Math.max(1, max);
      return Math.max(0, Math.min(1, (frac - budgetDead) / Math.max(1e-6, 1 - budgetDead)));
    };
    const hipScale = jointScale(hipTauReserve, hipMax);
    const kneeScale = jointScale(kneeTauReserve, kneeMax);
    return {
      tauReserve: Math.min(t2, t0),
      copReserve: Math.min(reserveX, reserveZ),
      scaleX, scaleZ,
      scale: Math.min(scaleX, scaleZ, hipScale, kneeScale),
      footScale: Math.min(scaleX, scaleZ),
      jointScale: Math.min(hipScale, kneeScale),
      hipTauReserve, kneeTauReserve, hipScale, kneeScale,
    };
  };
  const lb = legBudget('l', l);
  const rb = legBudget('r', r);
  const minScale = Math.max(0, Math.min(1, Math.abs(Number(env.SQC_SUPPORT_BUDGET_MIN ?? 0.2))));
  const contactScales = [
    l.contact ? Math.max(minScale, lb.scale) : Infinity,
    r.contact ? Math.max(minScale, rb.scale) : Infinity,
  ].filter((v) => Number.isFinite(v));
  const supportScale = contactScales.length ? Math.min(...contactScales) : 0;
  const bothContact = !!l.contact && !!r.contact;
  let pre = _preLoss.get(w);
  if (!pre) { pre = { l: 1, r: 1, cl: 1, cr: 1, t: w.clock }; _preLoss.set(w, pre); }
  const preRecover = Math.max(0.1, Math.abs(Number(env.SQC_PRE_LOSS_RECOVER ?? 1.0)));
  const preA = 1 - Math.exp(-Math.max(1e-4, w.dt) / preRecover);
  if (bothContact) {
    // preLoss 只跟 hip/knee 力矩预算走；脚/踝 CoP 预算单独用于 CoP/接触管理。
    pre.l = Math.min(lb.jointScale, pre.l + (1 - pre.l) * preA);
    pre.r = Math.min(rb.jointScale, pre.r + (1 - pre.r) * preA);
    pre.cl = Math.min(lb.copReserve, pre.cl + (1 - pre.cl) * preA);
    pre.cr = Math.min(rb.copReserve, pre.cr + (1 - pre.cr) * preA);
  }
  pre.t = w.clock;
  (globalThis as { __SQC_PRE_LOSS?: unknown }).__SQC_PRE_LOSS = {
    t: w.clock, bothContact, l: pre.l, r: pre.r, cl: pre.cl, cr: pre.cr,
    nowL: lb.scale, nowR: rb.scale,
    footL: lb.footScale, footR: rb.footScale,
    jointL: lb.jointScale, jointR: rb.jointScale,
    hipL: lb.hipScale, hipR: rb.hipScale, kneeL: lb.kneeScale, kneeR: rb.kneeScale,
  };
  return {
    fzTotal: mg,
    fzMin: 0,
    fzMax: mg * 1.5,
    copL: box(l), copR: box(r),
    copZL: boxZ(l), copZR: boxZ(r),
    loadFracL: { min: 0, max: 1 },
    loadFracR: { min: 0, max: 1 },
    ankleReserve: Math.max(0, Math.min(1, Math.min(lb.scale, rb.scale))),
    copReserve: margin,
    ankleTauReserveL: lb.tauReserve,
    ankleTauReserveR: rb.tauReserve,
    ankleCopReserveL: lb.copReserve,
    ankleCopReserveR: rb.copReserve,
    hipTauReserveL: lb.hipTauReserve,
    hipTauReserveR: rb.hipTauReserve,
    kneeTauReserveL: lb.kneeTauReserve,
    kneeTauReserveR: rb.kneeTauReserve,
    hipScaleL: lb.hipScale,
    hipScaleR: rb.hipScale,
    kneeScaleL: lb.kneeScale,
    kneeScaleR: rb.kneeScale,
    footScaleL: lb.footScale,
    footScaleR: rb.footScale,
    jointScaleL: lb.jointScale,
    jointScaleR: rb.jointScale,
    supportScaleL: lb.scale,
    supportScaleR: rb.scale,
    supportScale,
    preLossScaleL: pre.l,
    preLossScaleR: pre.r,
    preLossCopL: pre.cl,
    preLossCopR: pre.cr,
  };
}
