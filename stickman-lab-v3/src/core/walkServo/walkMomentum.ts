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

export interface WalkMomentumInput {
  dt: number;
  mode: 'prep' | 'swing' | 'transfer' | 'double' | 'hold';
  stance: SingleLegSide;
  swing: SingleLegSide;
  swingU: number;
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
  stopRequested: boolean;
  pelvisYaw: number;
  pelvisYawRef: number;
  pelvisOmegaY: number;
  /** 启动/第一步/停止阶段使用更强的角动量响应与 CoP 权限。 */
  strong?: boolean;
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

const ZERO = (): { x: number; y: number; z: number } => ({ x: 0, y: 0, z: 0 });

export class WalkMomentumController {
  private ldot = ZERO();
  private lFilt = ZERO();
  private lSlow = ZERO();
  private armL = 0;
  private armR = 0;
  private yawF = 0;
  private pitchF = 0;

  reset(): void {
    this.ldot = ZERO();
    this.lFilt = ZERO();
    this.lSlow = ZERO();
    this.armL = 0;
    this.armR = 0;
    this.yawF = 0;
    this.pitchF = 0;
  }

  step(inp: WalkMomentumInput): WalkMomentumOutput {
    const dt = Math.max(1e-4, inp.dt);
    // 正常行走（swing/transfer/double）、启动（prep/第一步）、停止（含 hold）全程
    // 都必须有角动量控制；停止阶段绝不把角动量需求清零。
    const stopMode = inp.stopRequested || inp.mode === 'hold';
    const startMode = inp.mode === 'prep' || inp.strong === true && inp.mode !== 'hold' && !inp.stopRequested;
    // 停止/启动/第一步用更快响应与更大幅度；正常行走使用较慢的低通角动量反馈，
    // 避免把正常摆腿的周期性角动量当成扰动去对抗（那会向步态注入反向 CoP 振荡）。
    const strong = stopMode || startMode || inp.strong === true;
    // 停止末步仍在单腿摆动时支撑区很窄，动量控制保持工作但权限/带宽回到稳健档；
    // 双支撑/换重/启动/静止 hold 才用强档。
    const stopSwing = inp.stopRequested && inp.mode === 'swing';
    const strong2 = strong && !stopSwing;
    let gate = 1;
    if (inp.capability) {
      const contacting = inp.capability.feet.filter((f) => f.contact);
      const feet = contacting.length > 0 ? contacting : inp.capability.feet;
      const copEdge = Math.min(...feet.map((f) => f.copEdge / 0.02));
      const friction = Math.min(...feet.map((f) => f.frictionHeadroom));
      const torque = Math.min(...feet.map((f) => f.torqueHeadroom));
      const head = Math.min(copEdge, friction, torque);
      gate = strong2
        ? clamp(0.52 + 0.48 * head, 0.52, 1)
        : clamp(0.35 + 0.65 * head, 0.35, 1);
    }
    const alpha = 1 - Math.exp(-dt / 0.10);

    // 摆臂：摆动腿向前时对侧手臂前摆（肩轴 2 正=前屈）。
    const u = clamp(inp.swingU, 0, 1);
    const armPhase = inp.mode === 'swing' ? -Math.cos(Math.PI * u) : 0;
    const amp = clamp(0.08 + 0.45 * Math.max(0, inp.vRef), 0.08, 0.26) * (inp.stopRequested ? 0.8 : 1);
    const opposite = amp * armPhase;
    const targetL = inp.swing === 'r' ? opposite : -opposite;
    const targetR = inp.swing === 'l' ? opposite : -opposite;
    this.armL += (targetL - this.armL) * alpha;
    this.armR += (targetR - this.armR) * alpha;

    // 躯干扭转：骨盆 yaw 相对初始朝向偏离时，用胸段反向扭转提供内部反作用。
    const yawErr = inp.pelvisYaw - inp.pelvisYawRef;
    const yawTarget = clamp(-0.8 * yawErr - 0.06 * inp.pelvisOmegaY, -0.10, 0.10);
    this.yawF += (yawTarget - this.yawF) * alpha;

    // 躯干前倾预算：随所需前进速度/加速度小幅前倾（轴 2 负=前倾），停止/启动更强。
    const pitchTarget = clamp(
      -(0.02 * Math.max(0, inp.vRef) + 0.06 * inp.aRef) * (strong ? 1.5 : 1),
      strong ? -0.07 : -0.05,
      strong ? 0.02 : 0.012,
    );
    this.pitchF += (pitchTarget - this.pitchF) * alpha;

    const L = inp.momentum?.angular ?? ZERO();
    const lRef = ZERO();
    const angularError = { x: lRef.x - L.x, y: lRef.y - L.y, z: lRef.z - L.z };
    const fy = Math.max(1, inp.weight);
    // 正常行走的角动量有非零的周期摆动与直流分量；若直接压到 0 会把自然摆腿当成
    // 扰动持续注入反向 CoP（实测会越走越快/末步冲刺）。用慢基线分离：
    // - 起立/双支撑停止/hold（静止或准静止）：直接压 L→0；
    // - 正常行走/摆动/换重：只修正偏离慢基线的高频扰动 L - Lslow。
    const holdM = inp.mode === 'hold';
    const useAbs = holdM || inp.mode === 'prep'
      || (inp.stopRequested && (inp.mode === 'double' || inp.mode === 'transfer'));
    const slowA = 1 - Math.exp(-dt / 0.45);
    this.lSlow.x += (L.x - this.lSlow.x) * slowA;
    this.lSlow.y += (L.y - this.lSlow.y) * slowA;
    this.lSlow.z += (L.z - this.lSlow.z) * slowA;
    const ctlErr = useAbs
      ? { x: -L.x, y: -L.y, z: -L.z }
      : {
          x: -(L.x - this.lSlow.x),
          y: -(L.y - this.lSlow.y),
          z: -(L.z - this.lSlow.z),
        };
    // 停止/启动/第一步用更短低通；正常行走用低通吸收剩余周期分量。
    const lfTau = holdM ? 0.05 : strong2 ? 0.12 : 0.24;
    const lfAlpha = 1 - Math.exp(-dt / lfTau);
    this.lFilt.x += (ctlErr.x - this.lFilt.x) * lfAlpha;
    this.lFilt.y += (ctlErr.y - this.lFilt.y) * lfAlpha;
    this.lFilt.z += (ctlErr.z - this.lFilt.z) * lfAlpha;
    const errCtl = { x: this.lFilt.x, y: this.lFilt.y, z: this.lFilt.z };
    // 角动量到 CoP 的权限：按 CMP 偏移换算 N·m；正常行走 ±2.2cm、启动/停止双支撑 ±3.2cm、hold ±4.5cm。
    const maxCop = holdM ? 0.045 : strong2 ? 0.032 : 0.022;
    const tau = holdM ? 0.10 : strong2 ? 0.15 : 0.24;
    const capNm = maxCop * fy * gate;
    const req = {
      x: clamp(errCtl.x / tau, -capNm, capNm),
      y: clamp(errCtl.y / tau, -capNm * 0.5, capNm * 0.5),
      z: clamp(errCtl.z / tau, -capNm, capNm),
    };
    const alphaL = 1 - Math.exp(-dt / (strong2 ? 0.05 : 0.12));
    this.ldot.x += (req.x - this.ldot.x) * alphaL;
    this.ldot.y += (req.y - this.ldot.y) * alphaL;
    this.ldot.z += (req.z - this.ldot.z) * alphaL;

    const copAngularX = clamp(this.ldot.z / fy, -maxCop, maxCop);
    const copAngularZ = clamp(-this.ldot.x / fy, -maxCop, maxCop);
    const groundYawMoment = clamp(this.ldot.y, -(strong2 ? 16 : 10) * gate, (strong2 ? 16 : 10) * gate);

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
