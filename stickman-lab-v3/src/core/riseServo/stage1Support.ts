import type { World } from '../world';
import type { Stage0State, SupportTarget } from './pipelineTypes';
import type { SupportBudget } from './supportBudget';
import type { FzBudgetOutput } from './fzBudget';
import { handoffState } from '../squatHandoffContext';
import { allocateDoubleSupportFz } from './supportWrenchAllocator';
import type { Stage1DynamicOutput } from './stage1Dynamic';

interface State {
  t: number;
  hipY: number;
  targetY: number;
  fz: number;
  diff: number;
  lastFzL: number;
  lastFzR: number;
  lastLoadT: number;
  copX: number;
  copZ: number;
}

const _state = new WeakMap<World, State>();
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function buildStage1Target(w: World, st: Stage0State, mass: number, budget?: SupportBudget, fzb?: FzBudgetOutput | null, dyn?: Stage1DynamicOutput | null): SupportTarget {
  const mg = Math.max(1, mass * 9.81);
  const hipYL = w.body.dofs[w.body.dofByName('hip_l', 0)]?.anchorWorld[1] ?? st.comY;
  const hipYR = w.body.dofs[w.body.dofByName('hip_r', 0)]?.anchorWorld[1] ?? st.comY;
  const hipY = 0.5 * (hipYL + hipYR);
  const now = w.clock;
  let s = _state.get(w);
  if (!s) { s = { t: now, hipY, targetY: hipY, fz: mg, diff: 0, lastFzL: st.feet[0].fz, lastFzR: st.feet[1].fz, lastLoadT: now, copX: st.comX, copZ: st.comZ }; _state.set(w, s); }
  const dt = Math.max(1e-4, now - s.t);
  s.t = now;
  const vy = (hipY - s.hipY) / dt;
  s.hipY = hipY;
  if (dyn?.active && Number.isFinite(dyn.hipYTarget)) s.targetY = dyn.hipYTarget;
  const kp = Math.abs(num('SQC_STAGE1_HIP_KP', 120));
  const kd = Math.abs(num('SQC_STAGE1_HIP_KD', 100));
  const a = clamp(kp * (s.targetY - hipY) - kd * vy, -3, 3);
  const fzMinFrac = Math.abs(num('SQC_STAGE1_FZ_TOTAL_MIN_FRAC', 1.0));
  const fzMaxFrac = Math.abs(num('SQR_RISE_FZ_MAX_FRAC', num('SQC_STAGE1_FZ_TOTAL_MAX_FRAC', 1.25)));
  // 人体 STS 支撑 profile：1.0mg 起，峰值 1.22mg，末端回落。
  const riseCmdNow = (globalThis as { __SQC_RISE_CMD?: { p?: number } }).__SQC_RISE_CMD;
  const risePNow = Number.isFinite(Number(riseCmdNow?.p)) ? Number(riseCmdNow?.p) : 1;
  const riseS = Math.max(0, Math.min(1, 1 - risePNow));
  const fzBump = Math.sin(Math.PI * Math.max(0, Math.min(1, riseS / 0.95)));
  const fzProfile = num('SQC_STAGE1_RISE_FZ_PROFILE', 0) !== 0 ? 1 + 0.22 * fzBump : 1;
  let fzDes = clamp(mg * fzProfile * (1 + a / 9.81), mg * fzMinFrac, mg * fzMaxFrac);
  if (dyn?.active) fzDes = clamp(fzDes + mass * dyn.aY + dyn.fzBoost, mg * fzMinFrac, mg * fzMaxFrac);
  const rate = Math.abs(num('SQC_STAGE1_DEMAND_FZ_RATE', 200));
  s.fz += clamp(fzDes - s.fz, -rate * dt, rate * dt);
  const omega = Math.sqrt(9.81 / Math.max(0.3, st.comY));
  // rise 段 CoP 必须跟得上 DCM；静态蹲下的 1cm/s 限速会把 CoP 留在后面，身体前冲。
  const copRate = dyn?.active
    ? Math.abs(num('SQR_DYN_COP_RATE', 1.20))
    : Math.abs(num('SQC_STAGE1_DEMAND_COP_RATE', 0.01));
  const copWantX = dyn?.active ? dyn.copX : st.comX + st.comVX / omega;
  const copWantZ = dyn?.active ? dyn.copZ : st.comZ + st.comVZ / omega;
  const copDead = Math.abs(num('SQC_STAGE1_COP_DEAD', 0));
  const dx = copWantX - s.copX;
  const dz = copWantZ - s.copZ;
  s.copX += Math.abs(dx) < copDead ? 0 : clamp(dx, -copRate * dt, copRate * dt);
  s.copZ += Math.abs(dz) < copDead ? 0 : clamp(dz, -copRate * dt, copRate * dt);

  const l = st.feet[0];
  const r = st.feet[1];
  const loadDt = Math.max(1e-4, now - s.lastLoadT);
  const fzRateL = (l.fz - s.lastFzL) / loadDt;
  const fzRateR = (r.fz - s.lastFzR) / loadDt;
  const loadRate = Math.max(Math.abs(fzRateL), Math.abs(fzRateR), Math.abs((l.fz - r.fz) - (s.lastFzL - s.lastFzR)) / loadDt);
  s.lastFzL = l.fz; s.lastFzR = r.fz; s.lastLoadT = now;
  const loadShockTh = Math.abs(num('SQC_STAGE1_LOAD_SHOCK_TH', 1500));
  (globalThis as { __SQC_STAGE1_LOAD_SHOCK?: unknown }).__SQC_STAGE1_LOAD_SHOCK = {
    t: now, fzL: +l.fz.toFixed(1), fzR: +r.fz.toFixed(1), rateL: +fzRateL.toFixed(1), rateR: +fzRateR.toFixed(1), loadRate: +loadRate.toFixed(1), shock: loadRate > loadShockTh ? 1 : 0,
  };
  const al = l.active && l.contact;
  const ar = r.active && r.contact;
  const h = handoffState(w).handoff;
  const handoffDiff = !!h && h.u < Math.abs(num('SQC_STAGE1_HANDOFF_DIFF_U', 0.4));
  const diffFrac = handoffDiff
    ? Math.abs(num('SQC_STAGE1_HANDOFF_FZ_DIFF_CAP_FRAC', 0.10))
    : Math.abs(num('SQC_STAGE1_FZ_DIFF_CAP_FRAC', 0.35));
  const diffCap = diffFrac * s.fz;
  // riseServo 的 Stage1 只服务起立；默认对称分 fz，横向由 CoP/CoM 闭环修正。
  const riseSymFz = num('SQC_STAGE1_RISE_SYM_FZ', 1) !== 0;
  let fzL = 0;
  let fzR = 0;
  if (al && ar) {
    const fzBudgetOn = num('SQC_STAGE1_FZ_BUDGET', 0) !== 0 && !!fzb?.valid;
    let diffTarget: number;
    if (fzBudgetOn) {
      const scale = Math.abs(num('SQC_STAGE1_FZ_BUDGET_SCALE', 1));
      const supPow = Math.abs(num('SQC_STAGE1_FZ_BUDGET_SUPPORT_SCALE', 1));
      const budgetScale = Math.pow(clamp(budget?.supportScale ?? 1, 0, 1), supPow);
      const deltaRaw = fzb!.delta * scale * budgetScale;
      const deltaUse = clamp(deltaRaw, -diffCap, diffCap);
      diffTarget = -0.5 * deltaUse;
      (globalThis as { __SQC_STAGE1_FZ_BUDGET?: unknown }).__SQC_STAGE1_FZ_BUDGET = {
        t: now, valid: fzb!.valid ? 1 : 0, delta: +fzb!.delta.toFixed(1), deltaUse: +deltaUse.toFixed(1),
        scale, budgetScale: +budgetScale.toFixed(3), supportScale: +(budget?.supportScale ?? 1).toFixed(3),
      };
    } else {
      const kH = Math.abs(num('SQC_STAGE1_FZ_DIFF_K', 4000));
      const anchorK = Math.abs(num('SQC_STAGE1_ANCHOR_K', 2000));
      const anchorBias = clamp(anchorK * (l.anchorError - r.anchorError), -diffCap, diffCap);
      diffTarget = clamp(kH * (hipYL - hipYR) + anchorBias, -diffCap, diffCap);
    }
    // rise 段默认左右对称分 fz；横向只由 CoP/CoM 闭环修正，不让 hip 高度差直接偏载。
    if (riseSymFz) diffTarget = 0;
    const diffRate = Math.abs(num('SQC_STAGE1_FZ_DIFF_RATE', 1200));
    s.diff += clamp(diffTarget - s.diff, -diffRate * dt, diffRate * dt);
    const diff = s.diff;
    fzL = 0.5 * s.fz - diff;
    fzR = 0.5 * s.fz + diff;
    const minFrac = Math.abs(num('SQC_STAGE1_FZ_MIN_FRAC', 0.10));
    const minFz = Math.min(0.45 * s.fz, minFrac * s.fz);
    fzL = clamp(fzL, minFz, s.fz - minFz);
    fzR = s.fz - fzL;
  } else if (al) {
    s.diff += clamp(-s.diff, -Math.abs(num('SQC_STAGE1_FZ_DIFF_RATE', 1200)) * dt, Math.abs(num('SQC_STAGE1_FZ_DIFF_RATE', 1200)) * dt);
    fzL = s.fz * Math.abs(num('SQC_STAGE1_LOST_SUPPORT_FRAC', 0.5));
  } else if (ar) {
    s.diff += clamp(-s.diff, -Math.abs(num('SQC_STAGE1_FZ_DIFF_RATE', 1200)) * dt, Math.abs(num('SQC_STAGE1_FZ_DIFF_RATE', 1200)) * dt);
    fzR = s.fz * Math.abs(num('SQC_STAGE1_LOST_SUPPORT_FRAC', 0.5));
  }

  // 丢接触前决策：用双支撑期间的最小 per-leg 预算，而不是等 fz 已经掉。
  const transferOn = num('SQC_SUPPORT_TRANSFER', 1) !== 0 && !riseSymFz;
  let transfer = 0;
  let copAssist = false;
  (globalThis as { __SQC_STEP_REQUEST?: unknown }).__SQC_STEP_REQUEST = null;
  if (transferOn && budget && al && ar) {
    // 支撑转移看脚/踝 CoP 预算；hip/knee 预算由 preLoss 单独负责。
    const sl = Math.max(0, Math.min(1, budget.footScaleL));
    const sr = Math.max(0, Math.min(1, budget.footScaleR));
    const gap = Math.abs(sl - sr);
    const weakL = sl < sr;
    const weakScale = Math.min(sl, sr);
    const strongScale = Math.max(sl, sr);
    const preTh = Math.abs(num('SQC_SUPPORT_TRANSFER_PRELOSS_TH', 0.60));
    const otherMin = Math.abs(num('SQC_SUPPORT_TRANSFER_OTHER_MIN', 0.60));
    const trigger = weakScale < preTh && strongScale >= otherMin;
    const keepContact = weakScale < preTh && strongScale < otherMin;
    copAssist = trigger || keepContact;
    // 只有“另一脚够强”才卸载弱侧；否则保持双支撑，不做持续加负载。
    if (trigger) {
      const k = Math.abs(num('SQC_SUPPORT_TRANSFER_STEP_K', 0.50));
      const maxFrac = Math.abs(num('SQC_SUPPORT_TRANSFER_STEP_MAX_FRAC', 0.15));
      transfer = Math.min(maxFrac * s.fz, k * gap * s.fz);
      if (sl < sr) { fzL -= transfer; fzR += transfer; }
      else if (sr < sl) { fzR -= transfer; fzL += transfer; }
      else transfer = 0;
      const minFrac = Math.abs(num('SQC_STAGE1_FZ_MIN_FRAC', 0.10));
      const minFz = Math.min(0.45 * s.fz, minFrac * s.fz);
      fzL = clamp(fzL, minFz, s.fz - minFz);
      fzR = s.fz - fzL;
    }
    (globalThis as { __SQC_SUPPORT_TRANSFER?: unknown }).__SQC_SUPPORT_TRANSFER = {
      t: now, on: 1, trigger, keepContact, weakL, scaleL: +sl.toFixed(3), scaleR: +sr.toFixed(3),
      gap: +gap.toFixed(3), transfer: +transfer.toFixed(1), fzL: +fzL.toFixed(1), fzR: +fzR.toFixed(1),
    };
    (globalThis as { __SQC_STEP_REQUEST?: unknown }).__SQC_STEP_REQUEST = trigger
      ? { request: true, side: weakL ? 'l' : 'r', reason: 'pre-loss-budget', t: now }
      : null;
  }

  if (num('SQC_STAGE1_ALLOC', 0) !== 0 && al && ar) {
    const alloc = allocateDoubleSupportFz(s.fz, s.copX, [
      { side: 'l', active: true, x: l.footX, fzMin: 0, fzMax: s.fz, weight: Math.abs(num('SQC_STAGE1_ALLOC_W_L', 1)) },
      { side: 'r', active: true, x: r.footX, fzMin: 0, fzMax: s.fz, weight: Math.abs(num('SQC_STAGE1_ALLOC_W_R', 1)) },
    ], Math.abs(num('SQC_STAGE1_ALLOC_LAMBDA', 1e-6)));
    fzL = alloc.fz[0];
    fzR = alloc.fz[1];
    (globalThis as { __SQC_STAGE1_ALLOC?: unknown }).__SQC_STAGE1_ALLOC = {
      ...alloc, total: s.fz, netCopX: s.copX, fzL, fzR,
    };
  }
  if (riseSymFz && al && ar) {
    fzL = 0.5 * s.fz;
    fzR = s.fz - fzL;
  }
  const keepBoth = num('SQC_STAGE1_KEEP_BOTH_FZ', 0) !== 0;
  const maxY = Math.abs(num('SQC_STAGE1_KEEP_BOTH_MAX_Y', 0.13));
  const nearL = l.active && Math.abs(l.footY) < maxY;
  const nearR = r.active && Math.abs(r.footY) < maxY;
  if (keepBoth && nearL && nearR && !(al && ar)) {
    const minFrac = Math.max(0, Math.min(0.45, Math.abs(num('SQC_STAGE1_FZ_MIN_FRAC', 0.35))));
    const minFz = Math.min(0.45 * s.fz, minFrac * s.fz);
    fzL = clamp(0.5 * s.fz, minFz, s.fz - minFz);
    fzR = s.fz - fzL;
    (globalThis as { __SQC_STAGE1_KEEP_BOTH?: unknown }).__SQC_STAGE1_KEEP_BOTH = {
      t: now, nearL, nearR, al, ar, fzL: +fzL.toFixed(1), fzR: +fzR.toFixed(1),
    };
  }
  const cop = (f: typeof l, want: number, axis: 'x' | 'z'): number => {
    const lo = axis === 'x' ? f.supportMinX : f.supportMinZ;
    const hi = axis === 'x' ? f.supportMaxX : f.supportMaxZ;
    if (!(lo < hi)) {
      const half = axis === 'x' ? f.halfX : f.halfZ;
      const c = axis === 'x' ? f.footX : f.footZ;
      return clamp(want, c - Math.abs(half), c + Math.abs(half));
    }
    const m = Math.max(0, Math.min(0.01, (hi - lo) * 0.1));
    return clamp(want, lo + m, hi - m);
  };
  const recenterOn = Math.abs(num('SQC_GRIP_COP_RECENTER', 0));
  const rockScale = Math.abs(num('SQC_GRIP_RECENTER_ROCK', 1));
  const recenter = (f: typeof l): number => f.gripState === 'rocking' ? recenterOn * rockScale : f.gripState === 'partial' ? 0.5 * recenterOn : 0;
  const budgetCopK = Math.abs(num('SQC_SUPPORT_TRANSFER_COP', 0.5));
  const budgetRecenter = (side: 'l' | 'r'): number => {
    if (!copAssist || !budget) return 0;
    const scale = side === 'l' ? budget.footScaleL : budget.footScaleR;
    return Math.max(0, Math.min(0.8, (1 - scale) * budgetCopK));
  };
  const recL = Math.max(recenter(l), budgetRecenter('l'));
  const recR = Math.max(recenter(r), budgetRecenter('r'));
  const midZ = al && ar ? 0.5 * (l.footZ + r.footZ) : al ? l.footZ : r.footZ;
  const dzCom = clamp(s.copZ - midZ, -0.04, 0.04);
  let wantXL = s.copX + (l.supportCenterX - s.copX) * recL;
  let wantXR = s.copX + (r.supportCenterX - s.copX) * recR;
  let wantZL = l.footZ + dzCom * (1 - recL) + (l.supportCenterZ - l.footZ) * recL;
  let wantZR = r.footZ + dzCom * (1 - recR) + (r.supportCenterZ - r.footZ) * recR;
  if (num('SQC_STAGE1_HUMAN_COP', 0) !== 0) {
    const frac = Math.max(0, Math.min(1, num('SQC_STAGE1_AP_COP', 0.50)));
    const blend = Math.max(0, Math.min(1, num('SQC_STAGE1_COP_BLEND', 1)));
    const ap = (f: typeof l): number => f.supportMinX + frac * (f.supportMaxX - f.supportMinX);
    const ml = (f: typeof l): number => 0.5 * (f.supportMinZ + f.supportMaxZ);
    wantXL += (ap(l) - wantXL) * blend;
    wantXR += (ap(r) - wantXR) * blend;
    wantZL += (ml(l) - wantZL) * blend;
    wantZR += (ml(r) - wantZR) * blend;
    (globalThis as { __SQC_STAGE1_HUMAN_COP?: unknown }).__SQC_STAGE1_HUMAN_COP = {
      frac, blend, apL: +ap(l).toFixed(4), apR: +ap(r).toFixed(4),
      wantL: +wantXL.toFixed(4), wantR: +wantXR.toFixed(4),
    };
  }
  const targetCopL = l.copPermit ? cop(l, wantXL, 'x') : l.copX;
  const targetCopR = r.copPermit ? cop(r, wantXR, 'x') : r.copX;
  const targetCopZL = l.copPermit ? cop(l, wantZL, 'z') : l.copZ;
  const targetCopZR = r.copPermit ? cop(r, wantZR, 'z') : r.copZ;
  const contactCenterOn = num('SQC_CONTACT_CENTER', 0) !== 0;
  const cxL = contactCenterOn ? l.supportCenterX : l.footX;
  const cxR = contactCenterOn ? r.supportCenterX : r.footX;
  const target: SupportTarget = {
    fzL, fzR,
    copL: targetCopL,
    copR: targetCopR,
    copZL: targetCopZL,
    copZR: targetCopZR,
    wrenches: [
      [0, fzL, 0, (targetCopZL - l.footZ) * fzL, 0, (targetCopL - cxL) * fzL],
      [0, fzR, 0, (targetCopZR - r.footZ) * fzR, 0, (targetCopR - cxR) * fzR],
    ],
    feasible: al || ar,
  };
  (globalThis as { __SQC_STAGE1_DEMAND?: unknown }).__SQC_STAGE1_DEMAND = {
    hipY: +hipY.toFixed(4), hipYL: +hipYL.toFixed(4), hipYR: +hipYR.toFixed(4),
    targetY: +s.targetY.toFixed(4), vy: +vy.toFixed(3), fz: +s.fz.toFixed(1), fzDes: +fzDes.toFixed(1),
  };
  (globalThis as { __SQC_STAGE1_MODAL?: unknown }).__SQC_STAGE1_MODAL = {
    common: +((fzL + fzR) * 0.5).toFixed(2), differential: +((fzL - fzR) * 0.5).toFixed(2), diff: +s.diff.toFixed(2), anchorBias: +(clamp(Math.abs(num('SQC_STAGE1_ANCHOR_K', 2000)) * (l.anchorError - r.anchorError), -diffCap, diffCap)).toFixed(2),
    handoffDiff: handoffDiff ? 1 : 0, diffFrac, diffCap: +diffCap.toFixed(2),
    contactL: al ? 1 : 0, contactR: ar ? 1 : 0, stateL: l.state, stateR: r.state,
    copPermitL: l.copPermit ? 1 : 0, copPermitR: r.copPermit ? 1 : 0, copReasonL: l.copPermitReason, copReasonR: r.copPermitReason,
  };
  return target;
}
