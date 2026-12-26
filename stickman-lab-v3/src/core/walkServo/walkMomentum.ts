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
  private armL = 0;
  private armR = 0;
  private yawF = 0;
  private pitchF = 0;

  reset(): void {
    this.ldot = ZERO();
    this.armL = 0;
    this.armR = 0;
    this.yawF = 0;
    this.pitchF = 0;
  }

  step(inp: WalkMomentumInput): WalkMomentumOutput {
    const dt = Math.max(1e-4, inp.dt);
    const active = inp.mode === 'swing' || inp.mode === 'transfer' || inp.mode === 'double';
    let gate = 1;
    if (inp.capability) {
      const contacting = inp.capability.feet.filter((f) => f.contact);
      const feet = contacting.length > 0 ? contacting : inp.capability.feet;
      const copEdge = Math.min(...feet.map((f) => f.copEdge / 0.02));
      const friction = Math.min(...feet.map((f) => f.frictionHeadroom));
      const torque = Math.min(...feet.map((f) => f.torqueHeadroom));
      gate = clamp(0.25 + 0.75 * Math.min(copEdge, friction, torque), 0.25, 1);
    }
    const alpha = 1 - Math.exp(-dt / 0.10);

    // 摆臂：摆动腿向前时对侧手臂前摆（肩轴 2 正=前屈）。
    const u = clamp(inp.swingU, 0, 1);
    const armPhase = inp.mode === 'swing' ? -Math.cos(Math.PI * u) : 0;
    const amp = clamp(0.08 + 0.45 * Math.max(0, inp.vRef), 0.08, 0.26) * (inp.stopRequested ? 0.6 : 1);
    const opposite = amp * armPhase;
    const targetL = inp.swing === 'r' ? opposite : -opposite;
    const targetR = inp.swing === 'l' ? opposite : -opposite;
    this.armL += (targetL - this.armL) * alpha;
    this.armR += (targetR - this.armR) * alpha;

    // 躯干扭转：骨盆 yaw 相对初始朝向偏离时，用胸段反向扭转提供内部反作用。
    const yawErr = inp.pelvisYaw - inp.pelvisYawRef;
    const yawTarget = clamp(-0.8 * yawErr - 0.06 * inp.pelvisOmegaY, -0.10, 0.10);
    this.yawF += (yawTarget - this.yawF) * alpha;

    // 躯干前倾预算：随所需前进速度/加速度小幅前倾（轴 2 负=前倾）。
    const pitchTarget = active
      ? clamp(-(0.02 * Math.max(0, inp.vRef) + 0.06 * inp.aRef), -0.05, 0.012)
      : 0;
    this.pitchF += (pitchTarget - this.pitchF) * alpha;

    const L = inp.momentum?.angular ?? ZERO();
    const lRef = ZERO();
    const angularError = { x: lRef.x - L.x, y: lRef.y - L.y, z: lRef.z - L.z };
    const tau = 0.22;
    const cap = 8 * gate;
    const req = {
      x: clamp(angularError.x / tau, -cap, cap),
      y: clamp(angularError.y / tau, -cap * 0.5, cap * 0.5),
      z: clamp(angularError.z / tau, -cap, cap),
    };
    if (!active || inp.stopRequested) {
      req.x = 0;
      req.z = 0;
    }
    const alphaL = 1 - Math.exp(-dt / 0.06);
    this.ldot.x += (req.x - this.ldot.x) * alphaL;
    this.ldot.y += (req.y - this.ldot.y) * alphaL;
    this.ldot.z += (req.z - this.ldot.z) * alphaL;

    const fy = Math.max(1, inp.weight);
    const copAngularX = clamp(this.ldot.z / fy, -0.025, 0.025);
    const copAngularZ = clamp(-this.ldot.x / fy, -0.025, 0.025);
    const groundYawMoment = clamp(this.ldot.y, -12 * gate, 12 * gate);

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
