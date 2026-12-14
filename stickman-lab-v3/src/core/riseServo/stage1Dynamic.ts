import type { World } from '../world';
import type { Stage0State } from './pipelineTypes';
import { captureShankLeg } from './shankIK';

export type Stage1DynamicPhase = 'load' | 'push' | 'rise' | 'stabilize';

export interface Stage1DynamicOutput {
  active: boolean;
  phase: Stage1DynamicPhase;
  p: number;
  fzTotal: number;
  aY: number;
  copX: number;
  copZ: number;
  dcmX: number;
  gate: number;
  loadRatio: number;
  copMargin: number;
  supportMargin: number;
  fzFb: number;
  loadBias: number;
  hipYTarget: number;
  fzBoost: number;
  hipY: number;
}

interface DynamicState {
  t: number;
  fz: number;
  gate: number;
  phase: Stage1DynamicPhase;
  hipY0: number;
  hipYStand: number;
  hipYPrev: number;
}

const _state = new WeakMap<World, DynamicState>();
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const smooth = (u: number): number => {
  const x = clamp(u, 0, 1);
  return x * x * (3 - 2 * x);
};

function phaseOf(p: number): Stage1DynamicPhase {
  if (p > 0.90) return 'load';
  if (p > 0.60) return 'push';
  if (p > 0.25) return 'rise';
  return 'stabilize';
}

/**
 * Stage1 动态支撑目标：把起立 phase/p 变成连续的 contact force profile。
 * 只产出目标，不写执行器；力由 squat 支撑链/PD 执行。
 */
export function stage1DynamicTarget(w: World, st: Stage0State, mass: number, p: number): Stage1DynamicOutput {
  const mg = Math.max(1, mass * 9.81);
  const dt = Math.max(1e-4, w.dt);
  const phase = phaseOf(p);
  let s = _state.get(w);
  if (!s) {
    const hipIdx = [w.body.dofByName('hip_l', 0), w.body.dofByName('hip_r', 0)].filter((i) => i >= 0);
    const kneeIdx = [w.body.dofByName('knee_l', 0), w.body.dofByName('knee_r', 0)].filter((i) => i >= 0);
    const hipY0 = hipIdx.length
      ? hipIdx.reduce((a, i) => a + (w.body.dofs[i]!.anchorWorld[1] ?? 0), 0) / hipIdx.length
      : st.comY;
    const kneeY = kneeIdx.length
      ? kneeIdx.reduce((a, i) => a + (w.body.dofs[i]!.anchorWorld[1] ?? 0), 0) / kneeIdx.length
      : st.comY;
    const footBodies = ['foot_l', 'foot_r'].map((k) => w.body.bodies[w.body.indexByKey.get(k) ?? 0]).filter(Boolean);
    const footY = footBodies.length ? footBodies.reduce((a, b) => a + b!.translation().y, 0) / footBodies.length : 0;
    // Use the real segment lengths, not the vertical projections of the bent
    // squat. The old projection gave only hipY0+0.12, so p=0 still left the
    // legs half-bent and the feet eventually unloaded.
    const legL = captureShankLeg(w, 'l');
    const legR = captureShankLeg(w, 'r');
    const l1 = Math.max(0.1, 0.5 * (legL.l1 + legR.l1));
    const l2 = Math.max(0.1, 0.5 * (legL.l2 + legR.l2));
    void kneeY;
    const standRaw = footY + l1 + l2 - 0.01;
    const hipYStand = Math.max(hipY0 + 0.12, Math.min(hipY0 + 0.55, standRaw));
    s = { t: w.clock, fz: mg, gate: 1, phase, hipY0, hipYStand, hipYPrev: hipY0 };
    _state.set(w, s);
  }
  s.t = w.clock;
  if (s.phase !== phase) {
    const g = globalThis as { __SQC_STAGE1_DYNAMIC_PHASE?: unknown };
    g.__SQC_STAGE1_DYNAMIC_PHASE = { from: s.phase, to: phase, t: +w.clock.toFixed(3), p: +p.toFixed(3) };
    s.phase = phase;
  }

  const hipIdxNow = [w.body.dofByName('hip_l', 0), w.body.dofByName('hip_r', 0)].filter((i) => i >= 0);
  const hipYNow = hipIdxNow.length
    ? hipIdxNow.reduce((a, i) => a + (w.body.dofs[i]!.anchorWorld[1] ?? 0), 0) / hipIdxNow.length
    : st.comY;
  const hipVy = (hipYNow - s.hipYPrev) / dt;
  s.hipYPrev = hipYNow;

  // 持续发力：起立段保持正 aY，缓慢衰减；不是短冲量后断力。
  const aPush = Math.abs(num('SQR_DYN_A_PUSH', 0.00));
  const aBrake = Math.abs(num('SQR_DYN_A_BRAKE', 0.00));
  const loadIn = smooth((0.95 - p) / 0.10);
  const riseTaper = 1 - 0.45 * smooth((0.55 - p) / 0.30);
  const stabU = smooth((0.25 - p) / 0.25);
  const entryHold = num('SQR_ENTRY_HOLD', 0) !== 0;
  const aYraw = entryHold ? 0 : (aPush * loadIn * riseTaper - aBrake * stabU);

  const l = st.feet[0];
  const r = st.feet[1];
  const contact = l.contact && r.contact;
  const fzSum = Math.max(0, l.fz + r.fz);
  const loadRatio = fzSum / mg;
  const copMargin = contact
    ? Math.min(
      l.copX - l.supportMinX, l.supportMaxX - l.copX,
      r.copX - r.supportMinX, r.supportMaxX - r.copX,
    )
    : -1;
  // 相位门控只看接触/下落；支撑负载低时不是断力，而是加力回托。
  const falling = st.comVY < -Math.abs(num('SQR_DYN_FALL_VY', 0.25));
  const loadGate = smooth((loadRatio - Math.abs(num('SQR_DYN_GATE_LOAD_MIN', 0.78))) / Math.max(0.01, Math.abs(num('SQR_DYN_GATE_LOAD_SPAN', 0.18))));
  const copGate = contact ? smooth((copMargin - Math.abs(num('SQR_DYN_GATE_COP_MIN', 0.003))) / Math.max(0.001, Math.abs(num('SQR_DYN_GATE_COP_SPAN', 0.012)))) : 0;
  const omega = Math.sqrt(9.81 / Math.max(0.3, st.comY));
  const dcmX = st.comX + st.comVX / omega;
  const xMax = Math.max(l.supportMaxX, r.supportMaxX);
  const xMin = Math.min(l.supportMinX, r.supportMinX);
  const xMargin = Math.min(xMax - dcmX, dcmX - xMin);
  const dcmGate = contact ? smooth((xMargin - Math.abs(num('SQR_DYN_DCM_MARGIN', 0.010))) / Math.max(0.001, Math.abs(num('SQR_DYN_DCM_SPAN', 0.030)))) : 0;
  const gateTarget = !contact ? 0 : falling ? 0 : Math.min(loadGate, copGate, dcmGate);
  const gateRate = Math.abs(num('SQR_DYN_GATE_RATE', 12));
  s.gate += clamp(gateTarget - s.gate, -gateRate * dt, gateRate * dt);
  const aY = aYraw * s.gate;
  const hipYTarget = s.hipY0 + (s.hipYStand - s.hipY0) * smooth(1 - p);
  // 垂直支撑回路：髋高低于计划时直接补支撑力，而不是只让姿态 PD 慢慢追。
  const kHip = Math.abs(num('SQR_DYN_HIP_FZ_K', 2200));
  const dHip = Math.abs(num('SQR_DYN_HIP_FZ_D', 180));
  const fzBoost = clamp(kHip * (hipYTarget - hipYNow) - dHip * hipVy, -0.10 * mg, Math.abs(num('SQR_DYN_HIP_FZ_MAX_FRAC', 0.35)) * mg);
  const fzBase = entryHold ? mg : (mg * (1 + aY / 9.81) + fzBoost);
  // 总力闭环：实际 fz 低于目标时继续加力，不把目标降下去。
  const fzErr = fzBase - fzSum;
  const fzFb = 0;
  void fzErr;
  const fzTarget = entryHold
    ? mg
    : clamp(fzBase + fzFb, mg * Math.abs(num('SQR_DYN_FZ_MIN', 0.80)), mg * Math.abs(num('SQR_DYN_FZ_MAX', 1.25)));
  // 力目标 slew：不在相位边界/目标切换时产生阶跃。
  const fzRate = Math.abs(num('SQR_DYN_FZ_RATE', 900));
  s.fz += clamp(fzTarget - s.fz, -fzRate * dt, fzRate * dt);
  const loadBias = 0;

  // Sagittal CoP must track the DCM (CoM + CoMv/omega), not only CoM position;
  // otherwise forward momentum has no arresting CoP. Keep a small edge margin.
  const dcmXOn = num('SQR_DYN_COP_DCM', 1) !== 0 && !entryHold;
  const xLo = Math.min(l.supportMinX, r.supportMinX) + 0.01;
  const xHi = Math.max(l.supportMaxX, r.supportMaxX) - 0.01;
  const copX = clamp(dcmXOn ? dcmX : st.comX, xLo < xHi ? xLo : Math.min(l.supportMinX, r.supportMinX), xLo < xHi ? xHi : Math.max(l.supportMaxX, r.supportMaxX));
  // Lateral CoP must be the DCM (position + velocity/omega), not just the CoM
  // position; otherwise a lateral velocity keeps drifting with no arresting CoP.
  const dcmZ = st.comZ + Math.abs(num('SQR_DYN_COP_DCM_GAIN_Z', 1.3)) * st.comVZ / omega;
  const copZ = clamp(num('SQR_DYN_COP_DCM_Z', 1) !== 0 ? dcmZ : st.comZ, Math.min(l.supportMinZ, r.supportMinZ), Math.max(l.supportMaxZ, r.supportMaxZ));

  const out: Stage1DynamicOutput = {
    active: true,
    phase,
    p,
    fzTotal: s.fz,
    aY,
    copX,
    copZ,
    dcmX,
    gate: s.gate,
    loadRatio,
    copMargin,
    supportMargin: Math.min(loadGate, copGate, dcmGate),
    fzFb,
    loadBias,
    hipYTarget,
    fzBoost,
    hipY: hipYNow,
  };
  (globalThis as { __SQC_STAGE1_DYNAMIC?: unknown }).__SQC_STAGE1_DYNAMIC = {
    ...out,
    t: w.clock,
    fzTotal: +out.fzTotal.toFixed(1),
    aY: +out.aY.toFixed(3),
    copX: +out.copX.toFixed(4),
    copZ: +out.copZ.toFixed(4),
    dcmX: +out.dcmX.toFixed(4),
    gate: +out.gate.toFixed(3),
    loadRatio: +out.loadRatio.toFixed(3),
    copMargin: +out.copMargin.toFixed(4),
    supportMargin: +out.supportMargin.toFixed(3),
    dcmGate: +dcmGate.toFixed(2), xMargin: +xMargin.toFixed(3),
    fzFb: +out.fzFb.toFixed(1),
    loadBias: +out.loadBias.toFixed(1),
    hipYTarget: +out.hipYTarget.toFixed(4),
    fzBoost: +out.fzBoost.toFixed(1),
    hipY: +out.hipY.toFixed(4),
    hipVy: +hipVy.toFixed(2),
  };
  return out;
}
