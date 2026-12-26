/**
 * executor.ts —— 执行器：**唯一的关节力矩写入与施加点**
 *
 * ══════════════════════════════════════════════════════════════════════════
 * 设计目标（v1 的"死通道"教训）
 * ══════════════════════════════════════════════════════════════════════════
 * v1 有至少 4 条写 τ 的路径（位置伺服 / V4 前馈 / 让位通道 / 限位冲量），
 * 且 `torqueCmd` 被后写的通道静默覆盖 ⇒ 探针永远看不到效果而代码看起来正常。
 *
 * v2 结构性根除：
 *   · 所有通道（被动 / 激活 / 命令 / 伺服）只调用 `addTorque()`；
 *   · `applyAll(dt)` 每步**每自由度恰好施加一次**（先求和、再饱和、再成对冲量）；
 *   · 记账可回读：cmd / applied / saturated / writes。
 *
 * ══════════════════════════════════════════════════════════════════════════
 * 物理约定（论文）
 * ══════════════════════════════════════════════════════════════════════════
 * · 关节空间中每个自由度施加**等大反向力偶**（力矩冲量 J = τ·dt 绕关节轴，
 *   子侧 +J、父侧 −J）——这是最大坐标冲量引擎里关节马达的标准等价形式
 *   （Featherstone & Orin 2000, "Robot dynamics: equations and algorithms";
 *    Bender et al. 2014, "Interactive Simulation of Rigid Body Dynamics"）。
 * · 轴方向 = b1 刚体本地轴旋转到世界。正 τ ⇒ 正关节角（两者同一轴、同一手性）。
 */

import type RAPIER from '@dimforge/rapier3d';
import { MusclePairBank, pairTorque } from './servo/musclePair';
import type { MuscleImpedanceCmd } from './servo/muscleImpedance';
import { baseParams, baseState } from './servo/baseTable';
import { qRotateVec, qOf, type Vec3 } from './quat';

/** 一个可驱动自由度（= 一个真实引擎关节 / 一个串联铰链）的描述 */
export interface DofDef {
  /** 所属逻辑关节（骨架 joints 下标） */
  joint: number;
  /** 逻辑关节名（探针用） */
  name: string;
  /** 逻辑轴：0=X 外展 / 1=Y 扭转 / 2=Z 屈伸 */
  axis: number;
  /** 力偶施加的两侧刚体下标：b1 侧 −J、b2 侧 +J */
  b1: number;
  b2: number;
  /**
   * 力偶**实际施加**的刚体对（默认 = b1/b2）。
   *
   * 串联铰链（球窝 → 3×revolute）的 b1/b2 是中间体（轴方向的载体，1e-3 kg），
   * 但力矩不能直接打在中间体上 —— `J/I_mid` 会是几十万 rad/s（实测爆炸）。
   * 关节空间执行器的正解（Featherstone & Orin 2000）：力偶施加在**逻辑父子
   * 真实刚体**上，让 sub-铰链约束把反作用传给中间体 ⇒ 中间体只承担约束，
   * 不承担执行器冲量。
   */
  applyB1: number;
  applyB2: number;
  /** 轴在 b1 本地系里的方向 */
  axisLocal: Vec3;
  /** ★ 多环链 ring0 预环（物理锁死 [rest,rest]，执行器跳过） */
  preRing?: boolean;
  /** 力矩上限（N·m） */
  tauMax: number;
  /** 限位通道的每步冲量上限（N·m·s）—— 限位必须能压过马达，见 Drive 的限位实现 */
  impulseMax: number;
}

/** 逐自由度账本（每步重写，可回读） */
export interface DofLedger {
  /** 本步各通道求和后的**期望**力矩（N·m） */
  cmd: number;
  /** ★ 被动并联通道（韧带/IT band）：不参与肌肉 τmax 饱和，自己的封顶 = τmax。
   *  物理含义：τmax 是**肌肉**上限，被动组织是与之并联的第二条承载路径。 */
  passive: number;
  /** ★ 虚拟外力通道：独立并行，不参与肌肉 τmax 饱和；cap 由外力写手给。 */
  external: number;
  externalCap: number;
  /** 实际下发的力矩（N·m，= clamp(cmd, ±τmax) + 被动并联分量 + 外力） */
  applied: number;
  /** 限位通道本步的冲量（N·m·s，已按 impulseMax 削） */
  limit: number;
  /** ★ 诊断：本步 pairBank 贡献（base + PD；不含 cmd/passive） */
  pair?: number;
  /** 本步写入次数（多通道求和；>1 是正常语义，施加仍只有一次） */
  writes: number;
  /** 是否被 τmax 削 */
  saturated: boolean;
}

export class Executor {
  readonly nDofs: number;
  readonly ledger: DofLedger[];
  /** 上一物理步真正交付的力矩（applyAll 快照；beginStep 不清，供下一拍 Stage0 只读能力快照） */
  readonly lastApplied: Float64Array;
  /** 本步 applyAll 是否已调用过（beginStep 复位；重复调用 = 违例） */
  private appliedThisStep = false;
  /** ★ 肌肉对（唯一主动发力执行器；执行层） */
  readonly pairBank: MusclePairBank;
  /** 累计违例（跨步保留，checkInvariants 返回并清空） */
  private violations: string[] = [];
  /** Rise owner mask（按 dof index）；null = 非起立，沿用原行为。 */
  private ownerMask: Uint8Array | null = null;

  setOwnerMask(mask: Uint8Array | null): void {
    this.ownerMask = mask;
  }

  isOwned(dof: number): boolean {
    return this.ownerMask !== null && this.ownerMask[dof] === 1;
  }
  /** 轴线复算缓冲 */
  private readonly axisW = new Float64Array(3);
  private readonly iv = { x: 0, y: 0, z: 0 };

  constructor(
    private readonly bodies: RAPIER.RigidBody[],
    readonly dofs: DofDef[],
  ) {
    this.nDofs = dofs.length;
    this.pairBank = new MusclePairBank(this.nDofs);
    this.ledger = new Array(this.nDofs);
    this.lastApplied = new Float64Array(this.nDofs);
    for (let i = 0; i < this.nDofs; i++) {
      this.ledger[i] = { cmd: 0, applied: 0, limit: 0, passive: 0, external: 0, externalCap: 0, pair: 0, writes: 0, saturated: false };
    }
  }

  /** 每物理步开始前调用（清记账；不保留任何跨步状态 ⇒ 无积分饱和） */
  beginStep(): void {
    this.appliedThisStep = false;
    for (let i = 0; i < this.nDofs; i++) {
      const l = this.ledger[i]!;
      l.cmd = 0;
      l.applied = 0;
      l.limit = 0;
      l.passive = 0;
      l.external = 0;
      l.externalCap = 0;
      l.pair = 0;
      l.writes = 0;
      l.saturated = false;
    }
  }

  /**
   * ★ 唯一写入入口。允许多个通道贡献（被动/激活/命令…），求和后统一施加。
   * 传 0 也可以 —— 账本会记录"本通道表态为 0"。
   */
  /** ★ 肌肉对命令（执行层；C/ref/base 由控制层给，本层不算控制） */
  commandPair(dofIdx: number, c: number, ref: number, base: number, imp?: MuscleImpedanceCmd): void {
    this.pairBank.command(dofIdx, c, ref, base, imp);
  }

  addTorque(dofIdx: number, tau: number): void {
    const l = this.ledger[dofIdx]!;
    l.cmd += tau;
    l.writes++;
    // ★ §2.431 审计总口（仅 __WRITELOG 开启时）：ALL 通道最终汇口
    const g = globalThis as unknown as { __WRITELOG?: Array<[number, number, string, number, string]> };
    if (g.__WRITELOG) {
      const e = new Error();
      const st = (e.stack ?? '').split(String.fromCharCode(10)).slice(2, 6).join('|');
      g.__WRITELOG.push([l.writes, dofIdx, 'exec', tau, st]);
    }
  }

  /**
   * ★ 被动并联通道（韧带 / IT band；Inman 1947：单腿站立约一半髋外展力矩由被动组织承担）。
   * 与主通道物理并联：**不受肌肉 τmax 饱和**，自封顶 = τmax（总承载上限 ≤ 2·τmax）。
   * 主通道（马达/伺服/主动）仍受 τmax —— 与真实解剖一致：肌肉有上限，韧带另计。
   */
  addPassiveTorque(dofIdx: number, tau: number): void {
    this.ledger[dofIdx]!.passive += tau;
    this.ledger[dofIdx]!.writes++;
  }

  /**
   * ★ 虚拟外力通道：独立并行，不参与肌肉 τmax 饱和。
   * 只允许一个外力写手；cap 由该写手按关节权限传入。
   */
  addExternalTorque(dofIdx: number, tau: number, cap: number): void {
    const l = this.ledger[dofIdx]!;
    const c = Math.abs(cap) > 0 ? Math.abs(cap) : Math.abs(tau);
    l.external += tau;
    if (c > l.externalCap) l.externalCap = c;
    l.writes++;
  }

  /**
   * 限位通道：直接给**角冲量**（N·m·s）。
   *
   * 为什么单独一条通道：限位在数学上必须能**压过**马达（否则角度一越界就
   * 再也回不来 —— v1 实测踝越限到 174°）。所以限位冲量不参与 τmax 饱和，
   * 而是按 `impulseMax` 削（由 Drive 按"限位权限 ≥ k×马达权限"逐轴推导）。
   * 与主通道在**同一次 applyAll** 里合并施加（仍然每自由度每步只写一次物理冲量）。
   */
  addLimitImpulse(dofIdx: number, imp: number): void {
    this.ledger[dofIdx]!.limit += imp;
  }

  /**
   * ★ 每步恰好调用一次：饱和 → 冲量 → 成对施加。
   * 返回实际下发的 τ 合计（校验用）。
   */
  applyAll(dt: number): number {
    if (this.appliedThisStep) this.violations.push('applyAll 一步内被调用多次');
    this.appliedThisStep = true;
    let sum = 0;
    for (let i = 0; i < this.nDofs; i++) {
      const d = this.dofs[i]!;
      const l = this.ledger[i]!;
      // ★ 预环已物理锁死 [rest,rest]：清账并不施加（防任何残余写手脏账/浪费算力）
        if (d.preRing) {
        l.cmd = 0; l.passive = 0; l.limit = 0; l.pair = 0; l.applied = 0; l.saturated = false;
        this.lastApplied[i] = 0;
        continue;
      }
      let t = l.cmd;
      let stage1Own = false;
      // ★ 2026-10-21 用户（'pair放进执行层'）：肌肉对=执行器；每步一次，受 τmax
      {
        const envP = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
        const bpP = baseParams() as unknown as { pairKs?: number; pairBs?: number; pairF0?: number };
        const cNow = this.pairBank.activationOf(i, dt, Number(envP.PAIR_TAU ?? 0.06));
        const ch = this.pairBank.channel(i);
        // 蹲姿基础力只保留矢状面；侧向 hip/0 等由 HipTaskPD 独占，不能再被 pairBank 叠加
        const pairAxis = baseState() !== 'squat' && ((/^(hip_|knee_|foot_|ankle_)/.test(d.name) && (d.axis === 2 || d.axis === 0)) || (/^(spine|neck)/.test(d.name) && (d.axis === 0 || d.axis === 2)));
        // Stage1 接管 rise 的髋/膝/脊柱后，executor 的 pairBank 不能再偷偷加一层基础力矩。
        const envOwn = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
        stage1Own = this.ownerMask !== null
          ? this.isOwned(i)
          : (Number(envOwn.SQC_STAGE1_OWN_PAIR ?? 1) !== 0
            && ((globalThis as { __SQC_USE_STAGE1?: { use?: number } }).__SQC_USE_STAGE1?.use === 1)
            && (/^(hip_|knee_|spine|neck)_/.test(d.name) && d.axis === 2));
        if (pairAxis && !stage1Own && cNow > 1e-3) {
          const accObs = (globalThis as { __ACC_OBS?: Record<string, number> }).__ACC_OBS ?? {};
          const acc = /^hip_/.test(d.name) ? (accObs.qddHip ?? 0) : /^knee_/.test(d.name) ? (accObs.qddKnee ?? 0) : /^(foot_|ankle_)/.test(d.name) ? (accObs.qddAnkle ?? 0) : 0;
          const isAnkle = /^(foot_|ankle_)/.test(d.name);
          const isKnee = /^knee_/.test(d.name);
          const isHip = /^hip_/.test(d.name);
          const isSpine = /^spine/.test(d.name);
          const isNeck = /^neck/.test(d.name);
          const leg = isAnkle || isKnee || isHip;
          const jointKey = isAnkle ? 'ANKLE' : isKnee ? 'KNEE' : isHip ? 'HIP' : isSpine ? 'SPINE' : isNeck ? 'NECK' : 'LIMB';
          const wnDef = isAnkle ? 30 : isKnee ? 25 : isHip ? 20 : isSpine ? 15 : isNeck ? 12 : 15;
          const zetaDef = leg ? 1.0 : 0.9;
          const amaxDef = isAnkle ? 60 : isKnee ? 60 : isHip ? 60 : isSpine ? 30 : isNeck ? 20 : 30;
          const srsDef = leg ? 0.5 : 0.3;
          const pq = pairTorque(
            { angle: (d as unknown as { angle: number }).angle, vel: (d as unknown as { vel: number }).vel, inertia: Math.max(1e-6, (d as unknown as { inertiaLow: number }).inertiaLow), acc, pairAxis: true },
            { c: cNow, ref: ch.ref, base: ch.base },
            {
              dt, f0: Number(envP.PAIR_F0 ?? bpP.pairF0 ?? 600),
              tau: Number(envP.PAIR_TAU ?? 0.06), sgn: isKnee ? -1 : 1,
              wn: Number(envP[`SQ_PAIR_WN_${jointKey}`] ?? wnDef),
              zeta: Number(envP[`SQ_PAIR_ZETA_${jointKey}`] ?? zetaDef),
              amax: Number(envP[`SQ_PAIR_AMAX_${jointKey}`] ?? amaxDef),
              accGain: Number(envP[`SQ_PAIR_ACC_GAIN_${jointKey}`] ?? 0.03),
              srsFrac: Number(envP[`SQ_PAIR_SRS_FRAC_${jointKey}`] ?? srsDef),
              srsYield: Number(envP.SQ_PAIR_SRS_YIELD ?? 0.06),
              eccGain: Number(envP.SQ_PAIR_ECC_GAIN ?? 0.6),
              conGain: Number(envP.SQ_PAIR_CON_GAIN ?? 0.3),
              vRef: Number(envP.SQ_PAIR_V_REF ?? 2),
            },
          );
          const cap = Number(envP.SQC_PAIR_CAP ?? 0);
          const pqc = cap > 0 ? Math.max(-cap, Math.min(cap, pq)) : pq;
          l.pair = pqc;
          t += pqc;
        }
      }
      // Stage1 接管后，这个 dof 只允许 Stage1/其 PD 的最终提案；pair/passive/external 旧通道全部清零。
      // 直接用 __SQC_USE_STAGE1.use，不依赖上面 pair 块的局部布尔；handoff 后这个全局就是 owner。
      const stage1Use = (globalThis as { __SQC_USE_STAGE1?: { use?: number } }).__SQC_USE_STAGE1?.use === 1;
      const riseOwned = !!((globalThis as { __SQC_RISE_HANDOFF?: unknown }).__SQC_RISE_HANDOFF);
      const riseActive = (globalThis as { __SQC_RISE_ACTIVE?: unknown }).__SQC_RISE_ACTIVE === 1
        || !!((globalThis as { __SQC_RISE_CMD?: unknown }).__SQC_RISE_CMD)
        || !!((globalThis as { __SQC_RISE_HANDOFF?: unknown }).__SQC_RISE_HANDOFF)
        || !!((globalThis as { __SQC_AUTO_RISE?: unknown }).__SQC_AUTO_RISE);
      // Rise owns only the explicit session mask. Non-owned lateral/axial axes keep
      // their legitimate passive/pair/external path (do not all-axis cut).
      const stage1OwnedDof = this.ownerMask !== null
        ? this.isOwned(i)
        : (riseActive || stage1Use || riseOwned)
          && /^(hip_|knee_|foot_|ankle_|spine|neck)/.test(d.name)
          && d.axis === 2;
      if (stage1OwnedDof) { l.pair = 0; l.passive = 0; l.external = 0; t = l.cmd; }
      if (t > d.tauMax) { t = d.tauMax; l.saturated = true; }
      else if (t < -d.tauMax) { t = -d.tauMax; l.saturated = true; }
      // ★ 被动并联（不受肌肉 τmax）：自封顶 ±τmax，加在钳位之外
      const tP = l.passive > d.tauMax ? d.tauMax : l.passive < -d.tauMax ? -d.tauMax : l.passive;
      t += tP;
      // ★ 虚拟外力：独立 cap，加在肌肉/被动钳位之外
      const tE = l.external > l.externalCap ? l.externalCap : l.external < -l.externalCap ? -l.externalCap : l.external;
      t += tE;
      l.external = tE;
      l.applied = t;
      if (/^(hip|knee|foot|ankle|spine|neck)_/.test(d.name) && d.axis === 2) {
        const gd = globalThis as { __SQC_EXEC_DETAIL?: Record<string, unknown> };
        gd.__SQC_EXEC_DETAIL = gd.__SQC_EXEC_DETAIL ?? {};
        if (d.name === 'hip_l' && d.axis === 2) {
          const tr = (globalThis as { __SQC_TRACE?: Array<Record<string, unknown>> }).__SQC_TRACE ?? ((globalThis as { __SQC_TRACE?: Array<Record<string, unknown>> }).__SQC_TRACE = []);
          tr.push({ t: -1, stage: 'executor', cmd: +l.cmd.toFixed(1), applied: +l.applied.toFixed(1), stage1Own: stage1OwnedDof ? 1 : 0, pair: +(l.pair ?? 0).toFixed(1) });
          if (tr.length > 300) tr.shift();
          const pd = (globalThis as { __SQC_STAGE1_HIP_PD?: { t?: number } }).__SQC_STAGE1_HIP_PD;
          (globalThis as { __SQC_HIP_EXEC?: unknown }).__SQC_HIP_EXEC = {
            t: pd?.t ?? -1, cmd: +l.cmd.toFixed(1), applied: +l.applied.toFixed(1),
            stage1Own: stage1OwnedDof ? 1 : 0, saturated: l.saturated ? 1 : 0,
            riseActive: riseActive ? 1 : 0, stage1Use: stage1Use ? 1 : 0, riseOwned: riseOwned ? 1 : 0,
            external: +(l.external ?? 0).toFixed(1), passive: +(l.passive ?? 0).toFixed(1), pair: +(l.pair ?? 0).toFixed(1),
            dName: d.name, dAxis: d.axis, ownedExpr: ((riseActive || stage1Use || riseOwned) && /^(hip_|knee_|foot_|ankle_|spine|neck)/.test(d.name) && d.axis === 2) ? 1 : 0,
          };
        }
        gd.__SQC_EXEC_DETAIL[`${d.name}/${d.axis}`] = {
          cmd: +l.cmd.toFixed(2), prePair: +(l.cmd - (l.pair ?? 0)).toFixed(2),
          pair: +(l.pair ?? 0).toFixed(2), passive: +(l.passive ?? 0).toFixed(2),
          external: +(l.external ?? 0).toFixed(2), applied: +l.applied.toFixed(2),
          stage1Own: stage1OwnedDof ? 1 : 0, t,
        };
      }
      sum += Math.abs(t);
      const impMain = t * dt;
      const jl = l.limit > d.impulseMax ? d.impulseMax : l.limit < -d.impulseMax ? -d.impulseMax : l.limit;
      l.limit = jl;
      const imp = impMain + jl;
      this.lastApplied[i] = l.applied;
      if (imp === 0) continue;

      const b1 = this.bodies[d.applyB1]!;
      const b2 = this.bodies[d.applyB2]!;
      const q = qOf(this.bodies[d.b1]!.rotation());
      qRotateVec(q, d.axisLocal.x, d.axisLocal.y, d.axisLocal.z, this.axisW);
      const v = this.iv;
      v.x = this.axisW[0]! * imp;
      v.y = this.axisW[1]! * imp;
      v.z = this.axisW[2]! * imp;
      b2.applyTorqueImpulse(v, true);
      v.x = -v.x; v.y = -v.y; v.z = -v.z;
      b1.applyTorqueImpulse(v, true);
    }
    return sum;
  }

  /** 记账不变量：applied == clamp(cmd, ±tauMax)、数值有限、apply 每步一次 */
  checkInvariants(): string[] {
    const bad: string[] = this.violations.splice(0);
    for (let i = 0; i < this.nDofs; i++) {
      const d = this.dofs[i]!;
      const l = this.ledger[i]!;
      const want = Math.max(-d.tauMax, Math.min(d.tauMax, l.cmd + (l.pair ?? 0)))
        + Math.max(-d.tauMax, Math.min(d.tauMax, l.passive))
        + Math.max(-l.externalCap, Math.min(l.externalCap, l.external));
      if (!Number.isFinite(l.cmd) || !Number.isFinite(l.applied)) {
        bad.push(`${d.name}/${d.axis}: 非有限值 cmd=${l.cmd} applied=${l.applied}`);
        continue;
      }
      if (Math.abs(l.applied - want) > 1e-9 + 1e-9 * d.tauMax) {
        bad.push(`${d.name}/${d.axis}: applied=${l.applied.toFixed(6)} want=${want.toFixed(6)}`);
      }
    }
    return bad;
  }

  /** 供探针回读：本步某自由度的实际下发力矩 */
  appliedOf(dofIdx: number): number {
    return this.ledger[dofIdx]!.applied;
  }

  /** 上一拍交付给某自由度的实际力矩（命令计算时账本已清，读这个） */
  appliedLast(dofIdx: number): number {
    return this.lastApplied[dofIdx] ?? 0;
  }
}
