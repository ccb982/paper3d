/**
 * 行走命令层 · 步态参考（转向/行走同类）
 *
 * 参考轨迹只由“计划输入”决定：
 *   StepPlan/几何 + 阶段时序 + 当前实测脚/COM/横向参考
 *   → 统一的 GaitReference { psi, psiD, psiDD, pos, vel, acc, qYaw }
 * 引擎不再内嵌 turnRefNow 这类转向专用参考/COM 反馈；直行与转向都消费同一种参考输出。
 */
import type { Stage0FootState } from '../servo/pipelineTypes';
import type { SingleLegSide } from '../singleLegServo/singleLegPosture';
import { resolveTurnDoubleEnd, resolveTurnSingleSupportTarget } from './stepCommand';
import { comCenterTarget } from './supportCommand';
import {
  rotYaw, turnYawAtStep, turnYawDoubleLead, turnYawHold, turnYawSwingRange,
  type TurnGeometry,
} from './turnPlanner';
import { clampTorsoYawTargetToRom, type YawRomBudget } from './turnYaw';

export interface GaitReference2D { x: number; z: number }
export interface GaitReference {
  psi: number;
  psiD: number;
  psiDD: number;
  pos: GaitReference2D;
  vel: GaitReference2D;
  acc: GaitReference2D;
  qYaw: number;
}

export interface ComIntegralState { step: number; x: number; z: number }

export interface TurnGaitReferenceInput {
  mode: 'prep' | 'swing' | 'transfer' | 'double' | 'hold';
  completedSteps: number;
  maxSteps: number;
  modeT: number;
  S: number;
  /** 步周期 T=S+D（弧线连续 yaw/路径参考用；原地可缺省）。 */
  T?: number;
  geom: TurnGeometry;
  frameStance: SingleLegSide;
  stance: SingleLegSide;
  swing: SingleLegSide;
  anchors: Partial<Record<SingleLegSide, { foot: { x: number; z: number; yaw: number } }>>;
  swingTarget: GaitReference2D | null;
  feet?: readonly Stage0FootState[];
  com?: { x: number; z: number; vx?: number; vz?: number; dt?: number };
  latRef: { z: number; vz: number; az: number };
  midZ: number;
  footLocalL: number;
  footLocalW: number;
  turnDoubleStart: GaitReference2D | null;
  comI: ComIntegralState;
  /** 当前髋/踝实测 ROM 余量（可选；仅双支撑 yaw lead 参考按余量收口）。 */
  yawRom?: YawRomBudget;
  currentTorsoYaw?: number;
  romMargin?: number;
}

export interface TurnGaitReferenceOutput {
  ref: GaitReference;
  comI: ComIntegralState;
}

const envNum = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const P2 = (v: GaitReference2D): GaitReference2D => ({ x: v.x, z: v.z });

/** 计划 yaw 轨迹（摆动 quintic；双支撑按 leadFrac 提前；停止/保持步目标）。 */
export function resolveGaitYaw(
  geom: TurnGeometry,
  mode: TurnGaitReferenceInput['mode'],
  completedSteps: number,
  modeT: number,
  S: number,
  T?: number,
): { psi: number; psiD: number; psiDD: number } {
  const opt = geom.opt;
  const leadFrac = opt.mode === 'in-place' ? clamp(geom.authority.doubleLeadFrac, 0, 0.8) : 0;
  const leadDur = Math.max(0.15, envNum('SQC_FAST_TURN_DOUBLE_YAW_T', 0.6));
  // 行走圆弧：yaw/路径按整步 T 连续匀速推进（swing 占 S/T、double 占 D/T），无停-冲-停。
  if (opt.mode === 'arc' && T && T > S + 1e-6) {
    const D = Math.max(0.03, T - S);
    const k = mode === 'swing' ? completedSteps + 1 : completedSteps;
    const psiA = turnYawAtStep(geom, Math.max(0, k - 1));
    const psiB = turnYawAtStep(geom, k);
    const dPsi = psiB - psiA;
    const fS = S / T;
    const rate = dPsi / T;
    if (mode === 'swing') {
      const u = clamp(modeT / Math.max(0.15, S), 0, 1);
      return { psi: psiA + dPsi * fS * u, psiD: rate, psiDD: 0 };
    }
    if (mode === 'double' || mode === 'transfer') {
      const u = clamp(modeT / D, 0, 1);
      return { psi: psiA + dPsi * (fS + (1 - fS) * u), psiD: u < 1 ? rate : 0, psiDD: 0 };
    }
  }
  if (mode === 'swing') {
    const k = completedSteps + 1;
    const psi0 = turnYawAtStep(geom, Math.max(0, k - 1));
    const psi1 = turnYawAtStep(geom, k);
    const psiStart = k > 1 ? psi0 + (psi1 - psi0) * leadFrac : psi0;
    return turnYawSwingRange(psiStart, psi1, modeT / Math.max(0.15, S), Math.max(0.15, S));
  }
  if (mode === 'transfer') return turnYawHold(geom, completedSteps + 1);
  if (mode === 'double') {
    return leadFrac > 0 && completedSteps < geom.stepCount
      ? turnYawDoubleLead(geom, completedSteps, modeT / leadDur, leadDur, leadFrac)
      : turnYawHold(geom, completedSteps);
  }
  if (mode === 'hold') return turnYawHold(geom, completedSteps);
  return { psi: 0, psiD: 0, psiDD: 0 };
}

/** 转向计划 yaw 目标（含双支撑 lead；若提供当前 ROM 余量则把双支撑 lead 收口到可达范围）。 */
export function resolveTurnYawTarget(input: {
  geom: TurnGeometry;
  mode: TurnGaitReferenceInput['mode'];
  completedSteps: number;
  modeT: number;
  S: number;
  T?: number;
  yawRom?: YawRomBudget;
  currentTorsoYaw?: number;
  romMargin?: number;
}): { psi: number; psiD: number; psiDD: number; clamped: boolean } {
  const yaw = resolveGaitYaw(input.geom, input.mode, input.completedSteps, input.modeT, input.S, input.T);
  if (!input.yawRom || input.currentTorsoYaw === undefined || input.mode !== 'double') {
    return { ...yaw, clamped: false };
  }
  const targetAbs = input.geom.pelvisYaw0 + yaw.psi;
  const clamped = clampTorsoYawTargetToRom(input.currentTorsoYaw, targetAbs, input.yawRom, input.romMargin ?? 0.05);
  if (!clamped.clamped) return { ...yaw, clamped: false };
  // 固定脚可用扭转到上限：参考目标停在可达处（导数置零），不再把髋往限位里推。
  return { psi: clamped.target - input.geom.pelvisYaw0, psiD: 0, psiDD: 0, clamped: true };
}

/** 转向参考求解（从 FastWalkEngine.turnRefNow 迁出的纯命令层实现，行为逐项保持）。 */
export function resolveTurnGaitReference(inp: TurnGaitReferenceInput): TurnGaitReferenceOutput {
  const geom = inp.geom;
  const opt = geom.opt;
  const yaw = resolveTurnYawTarget({
    geom, mode: inp.mode, completedSteps: inp.completedSteps, modeT: inp.modeT, S: inp.S, T: inp.T,
    yawRom: inp.yawRom, currentTorsoYaw: inp.currentTorsoYaw, romMargin: inp.romMargin,
  });
  const { psi, psiD, psiDD } = yaw;
  let comI = inp.comI;

  if (opt.mode === 'in-place') {
    const innerMargin = Math.max(0.005, envNum('SQC_FAST_TURN_INNER_MARGIN', 0.02));
    let P: GaitReference2D = P2(geom.center0);
    let Pp: GaitReference2D = { x: 0, z: 0 };
    const Ppp: GaitReference2D = { x: 0, z: 0 };
    if (inp.mode === 'double') {
      const newF = inp.anchors[inp.stance]?.foot;
      const oldF = inp.anchors[inp.swing]?.foot ?? newF;
      if (newF) {
        const { end } = resolveTurnDoubleEnd({
          newFoot: newF,
          oldFoot: oldF,
          center0: geom.center0,
          psi,
          isLastStep: inp.completedSteps >= inp.maxSteps,
          forceCenter: envNum('SQC_FAST_TURN_DOUBLE_TARGET_CENTER', 0) !== 0,
          centerAfterYaw: Math.max(0, envNum('SQC_FAST_TURN_DOUBLE_CENTER_AFTER_YAW', 1.4)),
          innerMargin,
          localL: inp.footLocalL,
          localW: inp.footLocalW,
        });
        const startF = inp.turnDoubleStart ?? { x: oldF?.x ?? end.x, z: oldF?.z ?? end.z };
        const dur = Math.max(0.25, envNum('SQC_FAST_TURN_SHIFT_T', 0.25));
        const u = clamp(inp.modeT / dur, 0, 1);
        const s = u * u * u * (10 + u * (-15 + 6 * u));
        const frac = clamp(envNum('SQC_FAST_TURN_SHIFT_FRAC', 1), 0.5, 1);
        const dx = (end.x - startF.x) * frac, dz = (end.z - startF.z) * frac;
        P = { x: startF.x + dx * s, z: startF.z + dz * s };
        Pp = { x: 0, z: 0 };
        let kCenter = Math.max(0, envNum('SQC_FAST_TURN_COM_CENTER_K', 0.4));
        const kCenterHi = Math.max(0, envNum('SQC_FAST_TURN_COM_CENTER_K_HI', kCenter));
        if (Math.abs(psi) >= Math.max(0, envNum('SQC_FAST_TURN_COM_CENTER_K_HI_YAW', 1.4))) kCenter = kCenterHi;
        const kTrim = Math.max(0, envNum('SQC_FAST_TURN_COM_CENTER_K_TRIM', 0));
        const trimSpeed = Math.max(0, envNum('SQC_FAST_TURN_COM_CENTER_TRIM_SPEED', 0.15));
        if (kTrim > 0 && inp.com && Math.abs(psi) >= Math.max(0, envNum('SQC_FAST_TURN_COM_CENTER_TRIM_YAW', 1.4))
          && inp.modeT >= Math.max(0, envNum('SQC_FAST_TURN_COM_CENTER_TRIM_T', 0.25))
          && Math.hypot(inp.com.vx ?? 0, inp.com.vz ?? 0) <= trimSpeed) kCenter = kTrim;
        if (kCenter > 0 && inp.com && inp.modeT >= envNum('SQC_FAST_TURN_COM_CENTER_T', 0)) {
          const fm = inp.feet?.[inp.stance === 'l' ? 0 : 1];
          const fx = fm && fm.contact ? fm.footX : newF.x;
          const fz = fm && fm.contact ? fm.footZ : newF.z;
          const kdC = Math.max(0, envNum('SQC_FAST_TURN_COM_CENTER_KD', 0.12));
          const capC = Math.max(0.01, envNum('SQC_FAST_TURN_COM_CENTER_CLAMP', 0.10));
          if (comI.step !== inp.completedSteps) comI = { step: inp.completedSteps, x: 0, z: 0 };
          const kiC = Math.max(0, envNum('SQC_FAST_TURN_COM_CENTER_KI', 0));
          if (kiC > 0 && Math.abs(psi) >= Math.max(0, envNum('SQC_FAST_TURN_COM_CENTER_KI_YAW', 1.4))) {
            const dtI = Math.max(1e-4, inp.com.dt ?? 0.004);
            comI = {
              step: comI.step,
              x: clamp(comI.x + kiC * (fx - inp.com.x) * dtI, -0.08, 0.08),
              z: clamp(comI.z + kiC * (fz - inp.com.z) * dtI, -0.08, 0.08),
            };
          }
          P = comCenterTarget({
            base: P, foot: { x: fx, z: fz }, com: inp.com, kp: kCenter, kd: kdC, clamp: capC,
            integ: { x: comI.x, z: comI.z },
          });
        }
      }
    } else {
      const side = inp.mode === 'hold' ? inp.stance : inp.frameStance;
      const f = inp.anchors[side]?.foot;
      const baseStance: GaitReference2D = f ? { x: f.x, z: f.z } : P2(geom.center0);
      const swingFoot = (inp.swingTarget ?? inp.anchors[inp.swing]?.foot) as GaitReference2D | null | undefined;
      const single = resolveTurnSingleSupportTarget({
        stanceFoot: baseStance,
        swingFoot: swingFoot ?? null,
        swingCompGain: Math.max(0, envNum('SQC_FAST_TURN_SWING_COM_COMP', 0)),
        swingCompClamp: Math.max(0, envNum('SQC_FAST_TURN_SWING_COM_COMP_CLAMP', 0.05)),
        minAbsPsi: Math.max(0, envNum('SQC_FAST_TURN_SWING_COM_COMP_MIN_YAW', 1.4)),
        psi,
        enabled: inp.mode === 'swing',
      });
      P = single.target;
      const kCenterSwing = Math.max(0, envNum('SQC_FAST_TURN_COM_CENTER_SWING_K', 0));
      if (kCenterSwing > 0 && inp.com && inp.mode === 'swing'
        && Math.abs(psi) >= Math.max(0, envNum('SQC_FAST_TURN_COM_CENTER_SWING_MIN_YAW', 0))) {
        const fm = inp.feet?.[side === 'l' ? 0 : 1];
        const fx = fm && fm.contact ? fm.footX : P.x;
        const fz = fm && fm.contact ? fm.footZ : P.z;
        P = {
          x: P.x + clamp(kCenterSwing * (fx - inp.com.x), -0.06, 0.06),
          z: P.z + clamp(kCenterSwing * (fz - inp.com.z), -0.06, 0.06),
        };
      }
    }
    return { ref: { psi, psiD, psiDD, pos: P, vel: Pp, acc: Ppp, qYaw: geom.pelvisYaw0 + psi }, comI };
  }

  const localLat = inp.mode === 'prep' || inp.mode === 'hold' ? 0 : inp.latRef.z - inp.midZ;
  const localLatD = inp.mode === 'prep' || inp.mode === 'hold' ? 0 : inp.latRef.vz;
  const localLatDD = inp.mode === 'prep' || inp.mode === 'hold' ? 0 : inp.latRef.az;
  const rel = { x: geom.center0.x - geom.circle.x, z: geom.center0.z - geom.circle.z };
  const R = (a: number, p: GaitReference2D): GaitReference2D => rotYaw(a, p);
  const Rp = (a: number, p: GaitReference2D): GaitReference2D => {
    const c = Math.cos(a), sn = Math.sin(a);
    return { x: -sn * p.x + c * p.z, z: -c * p.x - sn * p.z };
  };
  const rrel = R(psi, rel);
  const P: GaitReference2D = { x: geom.circle.x + rrel.x, z: geom.circle.z + rrel.z };
  const Ppath: GaitReference2D = Rp(psi, rel);
  const PpathDD: GaitReference2D = { x: -rrel.x, z: -rrel.z };
  const l0: GaitReference2D = { x: 0, z: 1 };
  const l = R(psi, l0);
  const lp = Rp(psi, l0);
  const lpp = { x: -l.x, z: -l.z };
  const pos = { x: P.x + l.x * localLat, z: P.z + l.z * localLat };
  const vel = {
    x: Ppath.x * psiD + l.x * localLatD + lp.x * localLat * psiD,
    z: Ppath.z * psiD + l.z * localLatD + lp.z * localLat * psiD,
  };
  const acc = {
    x: Ppath.x * psiDD + PpathDD.x * psiD * psiD + l.x * localLatDD
      + 2 * lp.x * localLatD * psiD + lpp.x * localLat * psiD * psiD + lp.x * localLat * psiDD,
    z: Ppath.z * psiDD + PpathDD.z * psiD * psiD + l.z * localLatDD
      + 2 * lp.z * localLatD * psiD + lpp.z * localLat * psiD * psiD + lp.z * localLat * psiDD,
  };
  return { ref: { psi, psiD, psiDD, pos, vel, acc, qYaw: geom.pelvisYaw0 + psi }, comI };
}


/** 直行/对齐/保持的步态参考：与转向参考共用同一 GaitReference 输出契约（psi=0）。 */
export function resolveWalkGaitReference(input: {
  xRef: number;
  vRef: number;
  aRef: number;
  latRef: { z: number; vz: number; az: number };
  pelvisYaw0: number;
}): GaitReference {
  return {
    psi: 0,
    psiD: 0,
    psiDD: 0,
    pos: { x: input.xRef, z: input.latRef.z },
    vel: { x: input.vRef, z: input.latRef.vz },
    acc: { x: input.aRef, z: input.latRef.az },
    qYaw: input.pelvisYaw0,
  };
}

/**
 * 统一 CoP 跟踪律（行走/转向/保持同一公式）：
 *   aCmd = ref.acc + kp·(ref.pos − com) + kv·(ref.vel − com.vel)
 *   cop  = com − clamp(aCmd) / ω²
 * 直行 x 用 kp=0/kv=velGain；直行 z 与转向用 DCM 等价增益 kp=kDcm·ω, kv=ω+kDcm；
 * 保持/对齐只改参考与增益，不再另写一套 CoP 方程。
 */
export interface GaitTrackingGains {
  kpX: number;
  kvX: number;
  kpZ: number;
  kvZ: number;
  accClampX?: number;
  accClampZ?: number;
}

export function copTargetFromGaitReference(
  ref: GaitReference,
  com: { x: number; vx: number; z: number; vz: number },
  wp: number,
  gains: GaitTrackingGains,
): { x: number; z: number } {
  const ax = ref.acc.x + gains.kpX * (ref.pos.x - com.x) + gains.kvX * (ref.vel.x - com.vx);
  const az = ref.acc.z + gains.kpZ * (ref.pos.z - com.z) + gains.kvZ * (ref.vel.z - com.vz);
  const mx = gains.accClampX;
  const mz = gains.accClampZ;
  const axc = mx !== undefined && mx > 0 ? clamp(ax, -mx, mx) : ax;
  const azc = mz !== undefined && mz > 0 ? clamp(az, -mz, mz) : az;
  return { x: com.x - axc / (wp * wp), z: com.z - azc / (wp * wp) };
}
