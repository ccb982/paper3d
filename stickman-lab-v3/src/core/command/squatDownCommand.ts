import type { LowerBodyCommand, LowerBodyContext, LowerBodyOutput } from './lowerBody';
// pose helper is used by the command layer; support remains separate.
import { samplePPath, axialBaselines, foot1AxialTarget, footMidX, footMidZ } from './squatCommon';
import { computeSquatSupport } from './squatSupport';
import { ankleLocalTarget } from '../servo/ankleLocal';
import { captureSquatStanceIntent, getSquatStanceIntent, readSquatStanceFrame } from '../squatStance';
import { applyStage0FootPosture } from '../servo/stage0FootPosture';
import type { Stage0State } from '../servo/pipelineTypes';


const smooth = (u: number): number => u * u * (3 - 2 * u);
const env = (): Record<string, string | undefined> =>
  ((globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {});
const num = (key: string, def: number): number => {
  const v = Number(env()[key]);
  return Number.isFinite(v) ? v : def;
};

export class SquatDownCommand implements LowerBodyCommand {
  readonly id = 'squatDown' as const;
  private readonly qRef: Float64Array;
  private readonly tauGravity: Float64Array;
  private readonly ff: Float64Array;
  private readonly kp: Float64Array;
  private readonly kd: Float64Array;
  private t = 0;
  private output: LowerBodyOutput | null = null;
  private gBuf: Float64Array | null = null;
  private sBuf: Float64Array | null = null;
  private fzLp = 350;
  private fzRp = 350;
  private footMidZ = 0;
  private latLocked = false;
  private readonly q0: Float64Array;
  private q0Valid = false;
  private latRef: { kneeL: number; kneeR: number } | null = null;
  private hipInRandom: number | null = null;

  constructor(n: number, private readonly opts: { descentEnv?: string; entryEnv?: string } = {}) {
    this.qRef = new Float64Array(n);
    this.tauGravity = new Float64Array(n);
    this.ff = new Float64Array(n);
    this.kp = new Float64Array(n);
    this.kd = new Float64Array(n);
    this.q0 = new Float64Array(n);
  }

  reset(): void {
    this.t = 0;
    this.qRef.fill(0);
    this.tauGravity.fill(0);
    this.ff.fill(0);
    this.kp.fill(0);
    this.kd.fill(0);
    this.fzLp = 350;
    this.fzRp = 350;
    this.footMidZ = 0;
    this.latLocked = false;
    this.latRef = null;
    this.hipInRandom = null;
    this.q0.fill(0);
    this.q0Valid = false;
    this.output = null;
  }

  step(ctx: LowerBodyContext): LowerBodyOutput {
    const body = ctx.world.body;
    const st0f = ctx.stage0!;
    const fzL = st0f.feet[0]!.sensor.fz;
    const fzR = st0f.feet[1]!.sensor.fz;
    const both = fzL > 5 && fzR > 5;
    if (both) this.t += ctx.dt;
    const descentT = Math.max(0.1, num(this.opts.descentEnv ?? 'SQD_T', 5.0));
    {
      const hpRaw = env().SQC_SQD_HOLD_P;
      const hp = hpRaw !== undefined && hpRaw !== '' ? Number(hpRaw) : Number.NaN;
      if (Number.isFinite(hp) && hp >= 0 && hp < 0.999) {
        let lo = 0, hi = 1;
        for (let k = 0; k < 24; k++) { const mid = 0.5 * (lo + hi); if (smooth(mid) < hp) lo = mid; else hi = mid; }
        const tCap = hi * descentT;
        if (this.t > tCap) this.t = tCap;
      }
    }
    const p = smooth(Math.min(1, this.t / descentT));
    const k = samplePPath(p);
    const n = body.dofs.length;
    if (!this.q0Valid) {
      for (let i = 0; i < n; i++) this.q0[i] = body.dofs[i]!.angle;
      captureSquatStanceIntent(ctx.world, this.q0);
      this.q0Valid = true;
    }
    const stanceIntent = getSquatStanceIntent(ctx.world);
    const adaptive = !!stanceIntent?.asymmetric;
    const stance = adaptive ? readSquatStanceFrame(ctx.world) : null;

    for (let i = 0; i < n; i++) {
      const d = body.dofs[i]!;
      const lim = Math.max(Math.abs(d.min), Math.abs(d.max), 0.3);
      this.qRef[i] = d.angle;
      this.tauGravity[i] = 0;
      this.ff[i] = 0;
      this.kp[i] = (0.5 * d.tauMax) / lim;
      this.kd[i] = 0.02 * Math.max(10, d.tauMax);
    }

    const setAng = (name: string, axis: number, v: number, kp: number, kd: number): void => {
      const i = body.dofByName(name, axis);
      if (i < 0) return;
      this.qRef[i] = v;
      this.kp[i] = kp;
      this.kd[i] = kd;
    };
    const setTorque = (name: string, axis: number, v: number): void => {
      const i = body.dofByName(name, axis);
      if (i >= 0) this.ff[i] = this.ff[i]! + v;
    };

    // 路径 comX 是相对当前双足中线的偏移，不能当作世界 x=0。
    let targetX: number;
    let targetZ: number;
    let comErr: number;
    let ankleTgt: number;
    if (stance) {
      const mid = { x: 0.5 * (stance.footL.x + stance.footR.x), z: 0.5 * (stance.footL.z + stance.footR.z) };
      targetX = mid.x + stance.fwdX * k.comX;
      targetZ = mid.z + stance.fwdZ * k.comX;
      const dx = ctx.sensors.com[0]! - mid.x, dz = ctx.sensors.com[2]! - mid.z;
      const comFwd = dx * stance.fwdX + dz * stance.fwdZ;
      const velFwd = ctx.sensors.comVel[0]! * stance.fwdX + ctx.sensors.comVel[2]! * stance.fwdZ;
      comErr = k.comX - comFwd;
      ankleTgt = ankleLocalTarget({ p, comX: comFwd, comVX: velFwd, comY: ctx.sensors.com[1]!, targetX: k.comX });
    } else {
      // 跳跃蹲下：COM 对准双脚中点正上方，左右腿同路径对称屈伸，不带入口姿态/不对称修正。
      targetX = footMidX(body) + k.comX;
      targetZ = footMidZ(body);
      comErr = targetX - ctx.sensors.com[0]!;
      ankleTgt = ankleLocalTarget({ p, comX: ctx.sensors.com[0]!, comVX: ctx.sensors.comVel[0]!, comY: ctx.sensors.com[1]!, targetX });
    }
    const hipCorr = Math.max(-num('HIP_COM_MAX', 0.15), Math.min(num('HIP_COM_MAX', 0.15), -num('HIP_COM_K', 0) * comErr));
    const kneeCorr = Math.max(-num('KNEE_COM_MAX', 0.15), Math.min(num('KNEE_COM_MAX', 0.15), -num('KNEE_COM_K', 0) * comErr));

    // 命令层主动上身内收：以当前双脚中线为站姿坐标，按 CoM/XCoM 误差向支撑中心
    // 折叠脊柱（前后+侧向）；不再依赖反射 lean 层写脊柱。
    const fwdX = stance ? stance.fwdX : 1, fwdZ = stance ? stance.fwdZ : 0;
    const latX = -fwdZ, latZ = fwdX;
    const fmx = footMidX(body), fmz = footMidZ(body);
    const cdx = ctx.sensors.com[0]! - fmx, cdz = ctx.sensors.com[2]! - fmz;
    const comFwdUse = cdx * fwdX + cdz * fwdZ;
    const comLatUse = cdx * latX + cdz * latZ;
    const velFwdUse = ctx.sensors.comVel[0]! * fwdX + ctx.sensors.comVel[2]! * fwdZ;
    const velLatUse = ctx.sensors.comVel[0]! * latX + ctx.sensors.comVel[2]! * latZ;
    const omegaC = Math.sqrt(9.81 / Math.max(0.3, ctx.sensors.com[1] ?? 0.8));
    const sagErrUse = k.comX - (comFwdUse + velFwdUse / omegaC);
    const latErrUse = -(comLatUse + velLatUse / omegaC);
    const sagLean = Math.max(-0.25, Math.min(0.25, -sagErrUse / 0.55));
    const latLean = Math.max(-0.25, Math.min(0.25, latErrUse / 0.50));
    const spW = [0.45, 0.25, 0.30] as const;
    // 下降段骨盆侧向回中：按真实髋外展轴几何把 XCoM 侧偏换成双髋 0 轴目标修正。
    const latShiftGoal = Math.max(-0.10, Math.min(0.10, -(comLatUse + velLatUse / omegaC)));
    const hipLatDelta: Record<'l' | 'r', number> = { l: 0, r: 0 };
    for (const sd of ['l', 'r'] as const) {
      const i0 = body.dofByName(`hip_${sd}`, 0);
      const fb = body.indexByKey.get(`foot_${sd}`);
      if (i0 < 0 || fb === undefined) continue;
      const hd = body.dofs[i0]!;
      const fp = body.bodies[fb]!.translation();
      const rx = fp.x - hd.anchorWorld[0]!, ry = fp.y - hd.anchorWorld[1]!, rz = fp.z - hd.anchorWorld[2]!;
      const ax = hd.axisWorld[0]!, ay = hd.axisWorld[1]!, az = hd.axisWorld[2]!;
      const cx = ay * rz - az * ry, cz = ax * ry - ay * rx;
      const shiftPerQ = -(cx * latX + cz * latZ);
      if (Math.abs(shiftPerQ) > 0.05) hipLatDelta[sd] = Math.max(-0.20, Math.min(0.20, latShiftGoal / shiftPerQ));
    }
    const jIdx = (nm: string): number => body.dofByName(nm, 2);
    const meanPair = (a: string, b: string): number => {
      const ia = jIdx(a), ib = jIdx(b);
      return ia >= 0 && ib >= 0 ? 0.5 * (this.q0[ia]! + this.q0[ib]!) : 0;
    };
    const meanHip0 = meanPair('hip_l', 'hip_r');
    const meanKnee0 = meanPair('knee_l', 'knee_r');
    const meanFoot0 = meanPair('foot_l', 'foot_r');
    for (const sd of ['l', 'r'] as const) {
      const hi = jIdx(`hip_${sd}`);
      const ki = jIdx(`knee_${sd}`);
      const fi = jIdx(`foot_${sd}`);
      // 不对成站姿：保留左右入口角的**相对差**，绕开绝对路径平均值。
      // 不能用 q0 + path（把入口平均屈曲叠进蹲深，目标会过深/不合法）；也不能用同一绝对角（拖脚）。
      const clampD = (v: number, lim: number): number => Math.max(-lim, Math.min(lim, v));
      const dHip = stance && hi >= 0 ? clampD(this.q0[hi]! - meanHip0, 0.12) : 0;
      const dKnee = stance && ki >= 0 ? clampD(this.q0[ki]! - meanKnee0, 0.12) : 0;
      const dFoot = stance && fi >= 0 ? clampD(this.q0[fi]! - meanFoot0, 0.08) : 0;
      setAng(`hip_${sd}`, 2, k.hip + hipCorr + dHip, 300, 0.02 * Math.max(10, hi >= 0 ? body.dofs[hi]!.tauMax : 220));
      const hi0 = body.dofByName(`hip_${sd}`, 0);
      if (hi0 >= 0) setAng(`hip_${sd}`, 0, this.q0[hi0]! + hipLatDelta[sd], 150, 0.05 * Math.max(10, body.dofs[hi0]!.tauMax));
      setAng(`knee_${sd}`, 2, k.knee + kneeCorr + dKnee, 550, 0.02 * Math.max(10, ki >= 0 ? body.dofs[ki]!.tauMax : 220));
      setAng(`shoulder_${sd}`, 2, k.shoulder, 80, 10);
      setAng(`foot_${sd}`, 2, ankleTgt + dFoot, 300, 0.02 * Math.max(10, fi >= 0 ? body.dofs[fi]!.tauMax : 220));
    }
    // 与 Stand Stage2 同一稳定 PD 增益域：脊柱为低惯量球铰，显式力矩下 kd=40 会自激振荡，
    // 命令层统一用 140/10（不是调参，是复用已有稳定 PD 执行器的增益界）。
    const spNames = ['spine1', 'spine2', 'spine3'] as const;
    const spSagBase = [k.sp1, k.sp2, k.sp3] as const;
    for (let j = 0; j < 3; j++) {
      const nm = spNames[j]!;
      setAng(nm, 2, spSagBase[j]! + sagLean * spW[j]!, 140, 10);
      const i0 = body.dofByName(nm, 0);
      if (i0 >= 0) setAng(nm, 0, this.q0[i0]! + latLean * spW[j]!, 140, 10);
      const i1 = body.dofByName(nm, 1);
      if (i1 >= 0) setAng(nm, 1, this.q0[i1]!, 140, 10);
    }
    setAng('neck', 2, k.neck, 60, 8);

    if (!this.gBuf || this.gBuf.length !== n) { this.gBuf = new Float64Array(n); this.sBuf = new Float64Array(n); }
    computeSquatSupport(body, this.gBuf, this.sBuf!, this.tauGravity);

    const a = 1 - Math.exp(-ctx.dt / 0.05);
    this.fzLp += (fzL - this.fzLp) * a;
    this.fzRp += (fzR - this.fzRp) * a;
    this.footMidZ = targetZ;
    this.latLocked = p > 0.55;

    if (this.latLocked) {
      // 深蹲段膝侧向保持入口基线，不能锁定在已经发生侧漂后的姿态上；
      // 侧向纠偏始终由 hip0 目标承担（见下），否则行走后非对称落脚会把偏移锁死。
      const k0l = body.dofByName('knee_l', 0), k0r = body.dofByName('knee_r', 0);
      if (k0l >= 0) setAng('knee_l', 0, this.q0[k0l]!, 200, 0.02 * Math.max(10, body.dofs[k0l]!.tauMax));
      if (k0r >= 0) setAng('knee_r', 0, this.q0[k0r]!, 200, 0.02 * Math.max(10, body.dofs[k0r]!.tauMax));
    } else {
      const e = (this.fzLp - this.fzRp) / Math.max(1, this.fzLp + this.fzRp);
      const hipExcess = Math.abs(e) - num('HIP_TH', 0.10);
      let m = 0;
      if (hipExcess > num('LAT_DEAD', 0.02)) m = Math.max(-num('LAT_MAX', 35), Math.min(num('LAT_MAX', 35), num('LAT_K', 80) * hipExcess * Math.sign(e)));
      m *= num('LAT_SIGN', -1);
      setTorque('hip_l', 0, m);
      setTorque('hip_r', 0, -m);
      const k0l = body.dofByName('knee_l', 0), k0r = body.dofByName('knee_r', 0);
      if (k0l >= 0) setAng('knee_l', 0, this.q0[k0l]!, 200, 0.02 * Math.max(10, body.dofs[k0l]!.tauMax));
      if (k0r >= 0) setAng('knee_r', 0, this.q0[k0r]!, 200, 0.02 * Math.max(10, body.dofs[k0r]!.tauMax));
    }

    const supScale = num('V3_SQ_SUPPORT_SCALE', 1);
    if (supScale !== 1) for (let i = 0; i < n; i++) if (/^(hip|knee|foot|ankle)_/.test(body.dofs[i]!.name)) this.tauGravity[i] = this.tauGravity[i]! * supScale;
    if (num('SQC_SQD_NO_SUPPORT', 0) !== 0) this.tauGravity.fill(0);
    const entryT = Math.max(0.01, num(this.opts.entryEnv ?? 'SQD_ENTRY', 0.35));
    const blend = smooth(Math.min(1, this.t / entryT));
    for (let i = 0; i < n; i++) {
      const d = body.dofs[i]!;
      if (!/^(hip|knee|foot|ankle|shoulder)_|^spine[123]$/.test(d.name)) continue;
      this.qRef[i] = this.q0[i]! + (this.qRef[i]! - this.q0[i]!) * blend;
      this.kp[i] = this.kp[i]! * blend;
      this.kd[i] = this.kd[i]! * blend;
      this.tauGravity[i] = this.tauGravity[i]! * blend;
      this.ff[i] = this.ff[i]! * blend;
      if (d.axis === 0 && /^(hip|knee|foot)_/.test(d.name)) {
        const hip0Axis = d.name.startsWith('hip');
        this.kp[i] = hip0Axis ? 150 : d.name.startsWith('knee') ? 800 : 300;
        this.kd[i] = (hip0Axis ? 0.05 : 0.02) * Math.max(10, d.tauMax);
        if (d.name.startsWith('hip')) this.ff[i] = 0;
      }
    }
    // 被动刚度并入同一个 PD：foot2/knee2 加 KpPas/Bpas，不新增写手。
    const footPasK = Math.abs(num('SQC_SQD_FOOT_PAS_K', 80));
    const footPasB = Math.abs(num('SQC_SQD_FOOT_PAS_B', 2));
    const kneePasK = Math.abs(num('SQC_SQD_KNEE_PAS_K', 80));
    const kneePasB = Math.abs(num('SQC_SQD_KNEE_PAS_B', 2));
    for (const sd of ['l', 'r'] as const) {
      const fi = body.dofByName(`foot_${sd}`, 2);
      if (fi >= 0) { this.kp[fi] = this.kp[fi]! + footPasK; this.kd[fi] = this.kd[fi]! + footPasB; }
      const ki = body.dofByName(`knee_${sd}`, 2);
      if (ki >= 0) { this.kp[ki] = this.kp[ki]! + kneePasK; this.kd[ki] = this.kd[ki]! + kneePasB; }
    }
    // 大腿根侧向虚拟锁：高刚度目标，不做物理硬约束。
    // 膝内收作为随机变量：每次蹲下抽一次 hip0 偏置（0..amp），保持旧交接目标结构。
    const hipLockKp = stance ? Math.abs(num('SQC_HIP0_LOCK_KP_STANCE', 900)) : Math.abs(num('SQC_HIP0_LOCK_KP', 300));
    const hipLockKd = Math.abs(num('SQC_HIP0_LOCK_KD', 20));
    if (this.hipInRandom === null) {
      const fixed = num('SQC_HIP_IN_TARGET', 0);
      if (num('SQC_HIP_IN_RANDOM', 1) === 0) {
        this.hipInRandom = fixed;
      } else {
        const amp = Math.abs(fixed);
        // 默认只随机 0..amp（不内收 → 大内收），避免随机外展把交接姿态推到另一侧。
        const lo = Number(num('SQC_HIP_IN_MIN', 0));
        const hi = Number(num('SQC_HIP_IN_MAX', amp));
        const a = Math.min(lo, hi);
        const b = Math.max(lo, hi);
        this.hipInRandom = a + Math.random() * Math.max(0, b - a);
      }
    }
    const hipIn = this.hipInRandom * smooth(Math.max(0, Math.min(1, (p - 0.25) / 0.45)));
    for (const side of ['l', 'r'] as const) {
      const i = body.dofByName(`hip_${side}`, 0);
      if (i < 0) continue;
      const sign = side === 'l' ? 1 : -1;
      // 交接前保持与旧基线相同的 hip0 目标结构，避免锁定后目标突变。
      // 不对称站姿（行走后）保持该腿实际髋外展角，不再强加对称内收偏置。
      // 叠加基于 XCoM-脚中线侧偏的 hip0 几何纠偏（之前算出的 hipLatDelta 被此处覆盖，导致行走后蹲下侧漂）。
      // 骨盆/COM 侧移需要双髋在镜像坐标里取相反号（同号只会把两脚向内夹/外展、改变站宽不挪 COM）。
      // 按脚位移雅可比算出的 delta 含镜像轴符号，这里显式转为左右相反。
      this.qRef[i] = (stance ? this.q0[i]! : this.q0[i]! + sign * hipIn) - hipLatDelta[side];
      this.kp[i] = hipLockKp;
      this.kd[i] = hipLockKd;
      this.ff[i] = 0;
    }
    {
      const iL = body.dofByName('hip_l', 0), iR = body.dofByName('hip_r', 0);
      (globalThis as { __SQC_SQD_LAT?: unknown }).__SQC_SQD_LAT = {
        t: +ctx.world.clock.toFixed(3), p: +p.toFixed(3), stance: stance ? 1 : 0,
        comLat: +comLatUse.toFixed(4), velLat: +velLatUse.toFixed(3), goal: +latShiftGoal.toFixed(4),
        dL: +hipLatDelta.l.toFixed(3), dR: +hipLatDelta.r.toFixed(3), latLocked: this.latLocked ? 1 : 0,
        q0L: iL >= 0 ? +this.q0[iL]!.toFixed(3) : null, q0R: iR >= 0 ? +this.q0[iR]!.toFixed(3) : null,
        qRefL: iL >= 0 ? +this.qRef[iL]!.toFixed(3) : null, qRefR: iR >= 0 ? +this.qRef[iR]!.toFixed(3) : null,
        qL: iL >= 0 ? +body.dofs[iL]!.angle.toFixed(3) : null, qR: iR >= 0 ? +body.dofs[iR]!.angle.toFixed(3) : null,
        fzL: +fzL.toFixed(0), fzR: +fzR.toFixed(0),
      };
    }

    if (stance) {
      // 不对称站姿：每腿保持自己的髋/膝/足轴向（yaw/twist），不强行共线化。
      for (const side of ['l', 'r'] as const) {
        for (const [jn, kpV, kdV] of [
          ['hip', 300, 10],
          ['knee', 300, 10],
          ['foot', 300, 20],
        ] as const) {
          const i = body.dofByName(`${jn}_${side}`, 1);
          if (i < 0) continue;
          this.qRef[i] = this.q0[i]!;
          this.kp[i] = Math.abs(num(`SQC_${jn.toUpperCase()}1_LOCK_KP`, kpV));
          this.kd[i] = Math.abs(num(`SQC_${jn.toUpperCase()}1_LOCK_KD`, kdV));
          this.ff[i] = 0;
        }
      }
    } else {
      // 轴向基线取左右 q0 的公共值：保留支撑，不再把左右各自的 q0 差异带进去。
      const axial = axialBaselines(this.q0, body);
      const commonHip1 = axial.hip1;
      const commonKnee1 = axial.knee1;
      const commonFoot1 = axial.foot1;
      for (const side of ['l', 'r'] as const) {
        for (const [jn, kpV, kdV, capV] of [
          ['hip', 300, 10, 120],
          ['knee', 300, 10, 90],
          ['foot', 300, 10, 50],
        ] as const) {
          const i = body.dofByName(`${jn}_${side}`, 1);
          if (i < 0) continue;
          const axialEnv = 0.35 + 0.65 * smooth(Math.max(0, Math.min(1, p / 0.25)));
          const active = jn === 'hip' ? Math.abs(num('SQC_HIP1_ACTIVE_ROT', 0)) * axialEnv * (side === 'l' ? 1 : -1) : 0;
          const base = jn === 'hip' ? commonHip1 : jn === 'knee' ? commonKnee1 : commonFoot1;
          this.qRef[i] = base + active;
          this.kp[i] = Math.abs(num(`SQC_${jn.toUpperCase()}1_LOCK_KP`, kpV));
          this.kd[i] = Math.abs(num(`SQC_${jn.toUpperCase()}1_LOCK_KD`, kdV));
          this.ff[i] = 0;
          void capV;
        }
      }

      // 轴向配平：用命令目标相对公共基线，并 clamp。
      for (const side of ['l', 'r'] as const) {
        const h1 = body.dofByName(`hip_${side}`,1);
        const k1 = body.dofByName(`knee_${side}`,1);
        const f1 = body.dofByName(`foot_${side}`,1);
        if (h1 < 0 || f1 < 0) continue;
        const hRel = this.qRef[h1]! - commonHip1;
        const kRel = k1 >= 0 ? this.qRef[k1]! - commonKnee1 : 0;
        this.qRef[f1] = foot1AxialTarget(commonFoot1, hRel, kRel);
        this.kp[f1] = Math.abs(num('SQC_FOOT1_LOCK_KP', 300));
        this.kd[f1] = Math.abs(num('SQC_FOOT1_LOCK_KD', 20));
      }
    }

    ctx.setComTarget?.(targetX, this.footMidZ);
    const noPd = new Set<number>();
    for (const sd of ['l', 'r'] as const) {
      const i = body.dofByName(`foot_${sd}`, 0);
      if (i >= 0) noPd.add(i);
    }
    const jumpFp = env().SQC_JUMP_MODE === '1' ? Math.max(0, num('SQC_JUMP_FOOT_POSTURE', 1)) : 1;
    applyStage0FootPosture(ctx.world, this.qRef, 0.5 * jumpFp, ctx.stage0 ?? (globalThis as { __SQC_STAGE0?: Stage0State }).__SQC_STAGE0);
    (globalThis as { __SQC_SQUAT_DOWN_LAST?: unknown }).__SQC_SQUAT_DOWN_LAST = {
      t: +ctx.world.clock.toFixed(4),
      qRef: new Float64Array(this.qRef), kp: new Float64Array(this.kp), kd: new Float64Array(this.kd),
      tauGravity: new Float64Array(this.tauGravity), ff: new Float64Array(this.ff),
    };
    this.output = {
      qRef: this.qRef,
      noPd,
      tauGravity: this.tauGravity,
      ff: this.ff,
      support: ctx.world.perception.support,
      mode: this.id,
      kp: this.kp,
      kd: this.kd,
      latLocked: this.latLocked,
    };
    return this.output;
  }
}
