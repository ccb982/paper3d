import type { WalkCycleRow } from './arcSegmentTable';
import type { Stage0MomentumSnapshot } from '../servo/momentumSnapshot';
import type { SupportCapabilitySnapshot } from '../servo/supportCapability';
import type { SingleLegSide } from '../singleLegServo/singleLegPosture';

/**
 * 行走命令层 · 全身动量控制（纯目标生成 + 内部低通）
 *
 * - 线性 CoM 目标由行走层的 LIPM 跟踪负责；这里把质心角动量 L 的目标误差转成
 *   质心角动量变化率 Ldot_des，并用 CMP/CoP 关系交给支撑分配。
 * - 绕 CoM 角动量关系（x 前 / y 上 / z 左）：
 *     p_x = c_x - (h/g)·a_x + Ldot_z / F_y
 *     p_z = c_z - (h/g)·a_z - Ldot_x / F_y
 *   因此本模块只输出角动量项 copAngularX/Z，线性项仍由调用方计算。
 * - 上身动量预算：摆臂（对侧摆）与躯干扭转/前倾参考随步态给出，用来抵消
 *   摆腿角动量；yaw 角动量通过接触摩擦矩 groundYawMoment 直接管理。
 */

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export type MomentumLevel = 'normal' | 'strong' | 'hold';

export interface WalkMomentumInput {
  dt: number;
  mode: 'prep' | 'swing' | 'transfer' | 'double' | 'hold';
  stance: SingleLegSide;
  swing: SingleLegSide;
  swingU: number;
  /** 查表行走的空手摆臂，换重时保留对侧相位。 */
  cycleArms?: WalkCycleRow['arms'];
  vRef: number;
  aRef: number;
  comZ: number;
  comVZ: number;
  latZ: number;
  latVz: number;
  latAz: number;
  momentum?: Stage0MomentumSnapshot;
  capability?: SupportCapabilitySnapshot;
  weight: number;
  armFree?: { l: boolean; r: boolean };
  yawInertia?: number;
  stopRequested: boolean;
  pelvisYaw: number;
  pelvisYawRef: number;
  pelvisOmegaY: number;
  /** 转向模式：计划 yaw 速度/角加速度参考（世界 yaw，CCW 为负）。 */
  pelvisOmegaRef?: number;
  pelvisAlphaRef?: number;
  turnYaw?: boolean;
  yawGains?: Readonly<{ kp: number; kd: number }>;
  /** 转向地面 yaw 摩擦矩上限（N·m，由接触脚能力预算给出）。 */
  yawMomentCap?: number;
  /** 单一强度档位（由命令层按阶段决定）：normal=巡航；strong=启动/第一步/停止双支撑；hold=静止保持。 */
  level?: MomentumLevel;
}

export interface WalkMomentumOutput {
  angularError: { x: number; y: number; z: number };
  ldotDes: { x: number; y: number; z: number };
  ldotUsed: { x: number; y: number; z: number };
  copAngularX: number;
  copAngularZ: number;
  groundYawMoment: number;
  trunkPitch: number;
  trunkYaw: number;
  trunkRoll: number;
  armPitchL: number;
  armPitchR: number;
  armPhase: number;
  capabilityGate: number;
  angularNorm: number;
}

/** 确认触地后引擎交换左右角色，故接重的负相位延续刚才摆动末端的正相位。
 * 中段前置发力，肩关节靠惯性摆到端点。迟触地时不开始下一次摆动。
 */
export function cycleArmPhase(mode: WalkMomentumInput['mode'], u: number, stopping: boolean, arms: WalkCycleRow['arms']) {
  const phase = Math.PI * clamp(u, 0, 1);
  const carry = stopping ? 0 : arms.carry;
  if (mode === 'double') return -carry;
  if (mode !== 'swing') return 0;
  return (1 - arms.carry) * Math.sin(phase) ** 2 - carry * Math.cos(phase);
}

const ZERO = (): { x: number; y: number; z: number } => ({ x: 0, y: 0, z: 0 });

export class WalkMomentumController {
  private ldot = ZERO();
  /** 控制误差的一阶低通（吸收周期分量后的角动量误差）。 */
  private errFilt = ZERO();
  /** 角动量慢基线（normal 档高通的参考）。 */
  private lBase = ZERO();
  private armL = 0;
  private armR = 0;
  private yawF = 0;
  private pitchF = 0;

  reset(): void {
    this.ldot = ZERO();
    this.errFilt = ZERO();
    this.lBase = ZERO();
    this.armL = 0;
    this.armR = 0;
    this.yawF = 0;
    this.pitchF = 0;
  }

  step(inp: WalkMomentumInput): WalkMomentumOutput {
    const dt = Math.max(1e-4, inp.dt);
    // 正常行走（swing/transfer/double）、启动（prep/第一步）、停止（含 hold）全程
    // 都必须有角动量控制；停止阶段绝不把角动量需求清零。
    const level: MomentumLevel = inp.level ?? (inp.mode === 'hold' ? 'hold' : 'normal');
    const holdM = level === 'hold';
    const strongM = level === 'strong';
    const boosted = holdM || strongM;
    let gate = 1;
    if (inp.capability) {
      const contacting = inp.capability.feet.filter((f) => f.contact);
      const feet = contacting.length > 0 ? contacting : inp.capability.feet;
      const copEdge = Math.min(...feet.map((f) => f.copEdge / 0.02));
      const friction = Math.min(...feet.map((f) => f.frictionHeadroom));
      const torque = Math.min(...feet.map((f) => f.torqueHeadroom));
      const head = Math.min(copEdge, friction, torque);
      gate = boosted
        ? clamp(0.52 + 0.48 * head, 0.52, 1)
        : clamp(0.35 + 0.65 * head, 0.35, 1);
    }
    const alpha = 1 - Math.exp(-dt / 0.10);

    // 摆臂：摆动腿向前时对侧手臂前摆（肩轴 2 正=前屈）。
    const u = clamp(inp.swingU, 0, 1);
    const armPhase = inp.cycleArms ? cycleArmPhase(inp.mode, u, inp.stopRequested, inp.cycleArms)
      : inp.mode === 'swing' ? -Math.cos(Math.PI * u) : 0;
    const amp = clamp(0.08 + 0.45 * Math.max(0, inp.vRef), 0.08, 0.26) * (inp.stopRequested ? 0.8 : 1);
    const opposite = amp * armPhase * (inp.cycleArms?.gain ?? 1);
    const freeL = inp.armFree?.l !== false;
    const freeR = inp.armFree?.r !== false;
    const targetL = freeL ? (inp.swing === 'r' ? opposite : -opposite) : 0;
    const targetR = freeR ? (inp.swing === 'l' ? opposite : -opposite) : 0;
    const armAlpha = inp.cycleArms ? 1 - Math.exp(-dt / inp.cycleArms.response) : alpha;
    this.armL += (targetL - this.armL) * armAlpha;
    this.armR += (targetR - this.armR) * armAlpha;

    // 躯干扭转：骨盆 yaw 相对目标朝向偏离时，用胸段反向扭转提供内部反作用。
    // 转向时误差相对计划 yaw（实际-计划），阻尼相对计划 yaw 角速度。
    const yawErr = Math.atan2(Math.sin(inp.pelvisYaw - inp.pelvisYawRef), Math.cos(inp.pelvisYaw - inp.pelvisYawRef));
    const omegaErr = inp.pelvisOmegaY - (inp.turnYaw ? (inp.pelvisOmegaRef ?? 0) : 0);
    const yawTarget = clamp(-0.8 * yawErr - 0.06 * omegaErr, -0.10, 0.10);
    this.yawF += (yawTarget - this.yawF) * alpha;

    // 躯干前倾预算：随所需前进速度/加速度小幅前倾（轴 2 负=前倾），强档更强。
    const pitchTarget = clamp(
      -(0.02 * Math.max(0, inp.vRef) + 0.06 * inp.aRef) * (boosted ? 1.5 : 1),
      boosted ? -0.07 : -0.05,
      boosted ? 0.02 : 0.012,
    );
    this.pitchF += (pitchTarget - this.pitchF) * alpha;

    const L = inp.momentum?.angular ?? ZERO();
    const angularError = { x: -L.x, y: -L.y, z: -L.z };
    const fy = Math.max(1, inp.weight);
    // 正常行走的角动量有非零的周期摆动与直流分量；若直接压到 0 会把自然摆腿当成
    // 扰动持续注入反向 CoP（实测会越走越快/末步冲刺）。用慢基线分离：
    // - 起立/双支撑停止/hold（静止或准静止）：直接压 L→0（useAbs）；
    // - 正常行走/摆动/换重：只修正偏离慢基线的高频扰动 L - Lbase。
    const useAbs = holdM || inp.mode === 'prep'
      || (strongM && inp.stopRequested && (inp.mode === 'double' || inp.mode === 'transfer'));
    const slowA = 1 - Math.exp(-dt / 0.45);
    this.lBase.x += (L.x - this.lBase.x) * slowA;
    this.lBase.y += (L.y - this.lBase.y) * slowA;
    this.lBase.z += (L.z - this.lBase.z) * slowA;
    const ctlErr = useAbs
      ? { x: -L.x, y: -L.y, z: -L.z }
      : {
          x: -(L.x - this.lBase.x),
          y: -(L.y - this.lBase.y),
          z: -(L.z - this.lBase.z),
        };
    // 强档/ hold 用更短低通；正常行走用低通吸收剩余周期分量。
    const lfTau = holdM ? 0.05 : strongM ? 0.12 : 0.24;
    const lfAlpha = 1 - Math.exp(-dt / lfTau);
    this.errFilt.x += (ctlErr.x - this.errFilt.x) * lfAlpha;
    this.errFilt.y += (ctlErr.y - this.errFilt.y) * lfAlpha;
    this.errFilt.z += (ctlErr.z - this.errFilt.z) * lfAlpha;
    const errCtl = { x: this.errFilt.x, y: this.errFilt.y, z: this.errFilt.z };
    // 角动量到 CoP 的权限：按 CMP 偏移换算 N·m；正常行走 ±2.2cm、强档 ±3.2cm、hold ±4.5cm。
    const maxCop = holdM ? 0.045 : strongM ? 0.032 : 0.022;
    const tau = holdM ? 0.10 : strongM ? 0.15 : 0.24;
    const capNm = maxCop * fy * gate;
    const req = {
      x: clamp(errCtl.x / tau, -capNm, capNm),
      y: clamp(errCtl.y / tau, -capNm * 0.5, capNm * 0.5),
      z: clamp(errCtl.z / tau, -capNm, capNm),
    };
    const alphaL = 1 - Math.exp(-dt / (boosted ? 0.05 : 0.12));
    this.ldot.x += (req.x - this.ldot.x) * alphaL;
    this.ldot.y += (req.y - this.ldot.y) * alphaL;
    this.ldot.z += (req.z - this.ldot.z) * alphaL;

    const copAngularX = clamp(this.ldot.z / fy, -maxCop, maxCop);
    const copAngularZ = clamp(-this.ldot.x / fy, -maxCop, maxCop);
    // 转向 yaw 控制：接触 yaw 矩正方向使身体世界 yaw 减小（CCW）；因此
    // tau = +kp*(实际-目标) + kd*(omega-omegaRef) - I*alphaRef。
    // 与普通行走共用同一个输出通道 groundYawMoment，上限由接触摩擦预算给出。
    let groundYawMoment: number;
    if (inp.turnYaw) {
      const envYaw = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
      const envNumYaw = (k: string, d: number): number => { const v = Number(envYaw[k]); return Number.isFinite(v) ? v : d; };
      const kpYaw = Math.max(0, envNumYaw('SQC_FAST_TURN_YAW_KP', inp.yawGains?.kp ?? 80));
      const kdYaw = Math.max(0, envNumYaw('SQC_FAST_TURN_YAW_KD', inp.yawGains?.kd ?? 11));
      const inertiaEnv = envNumYaw('SQC_FAST_TURN_YAW_INERTIA', 0.4);
      const yawMomentSign = Number(envYaw.SQC_FAST_TURN_YAW_MOMENT_SIGN ?? 1) < 0 ? -1 : 1;
      let tau: number;
      if (inp.yawInertia === undefined) {
        tau = yawMomentSign * (kpYaw * yawErr + kdYaw * omegaErr) - Math.max(0, inertiaEnv) * (inp.pelvisAlphaRef ?? 0);
      } else {
        const inertiaRef = Math.max(0.05, inertiaEnv);
        const inertiaYaw = Math.max(0, inp.yawInertia);
        tau = yawMomentSign * (inertiaYaw / inertiaRef) * (kpYaw * yawErr + kdYaw * omegaErr)
          - inertiaYaw * (inp.pelvisAlphaRef ?? 0);
      }
      const cap = Math.max(0, inp.yawMomentCap ?? (boosted ? 24 : 20));
      groundYawMoment = clamp(tau * (0.55 + 0.45 * gate), -cap, cap);
      // 仅用于诊断回读：世界 yaw 力矩与接触 yaw 通道反号。
      this.ldot.y += ((-groundYawMoment) - this.ldot.y) * alphaL;
    } else {
      groundYawMoment = clamp(this.ldot.y, -(boosted ? 16 : 10) * gate, (boosted ? 16 : 10) * gate);
    }

    return {
      angularError,
      ldotDes: req,
      ldotUsed: { ...this.ldot },
      copAngularX,
      copAngularZ,
      groundYawMoment,
      trunkPitch: this.pitchF,
      trunkYaw: this.yawF,
      trunkRoll: 0,
      armPitchL: this.armL,
      armPitchR: this.armR,
      armPhase,
      capabilityGate: gate,
      angularNorm: inp.momentum?.angularNorm ?? 0,
    };
  }
}
