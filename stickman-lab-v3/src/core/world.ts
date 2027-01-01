/**
 * world.ts —— 世界：骨架 → Rapier + Body + Drive + Executor 的唯一组装与步进循环
 *
 * 每物理步顺序（有物理含义，不要改）：
 *   1. `body.updateDofState()`   读关节角/角速度 + 有效惯量
 *   2. `executor.beginStep()`    清账本（无跨步状态 ⇒ 不存在积分饱和）
 *   3. `onStep`（可选）          外部通道：直接 addTorque 参与本步
 *   4. `drive.step(dt)`          被动/主动/伺服/前馈 全部写入 Executor
 *   5. `executor.applyAll(dt)`   ★ 每自由度恰好施加一次（饱和 → 力偶冲量）
 *   6. `world.step()`            引擎推进（角度限位由引擎 revolute 承担）
 *
 * 与 v1 的区别：**没有 step 之后的自研限位冲量**。每个自由度都是引擎铰链，
 * 限位由求解器直接管（v1 的自研限位既是能量泵、又和引擎限位打架）。
 */

import RAPIER from '@dimforge/rapier3d';
import { buildSkeleton, DEFAULT_CONFIG, type Skeleton, type SkeletonConfig } from './skeleton';
import { Body, DEFAULT_BODY_OPTIONS, type BodyOptions } from './body';
import { setBaseState, baseJoints, BASE_TABLE } from './servo/baseTable';
import { supportCleanReset } from './servo/supportClean';
import { Drive, DEFAULT_DRIVE_OPTIONS, type DriveOptions } from './drive';
import { applySpineCurve } from './spineCurve';
import type { Executor } from './executor';
import { Perception } from './perception';
import { LateralSense } from './lateralSense';
import { captureStandHome, resetStandRighting } from './standServo/standRighting';
import { LimbEntitySystem } from './combat/limbEntities';

export interface HeldLoad {
  mass: number;
  x: number;
  y: number;
  z: number;
  kind?: 'knife' | 'bomb';
  hand?: 'l' | 'r';
}

export interface WorldOptions {
  /** 正式战斗不需要实验场的观测面板及悬浮期间的落地传感采样。 */
  headless?: boolean;
  physicsHz: number;
  gravityY: number;
  body: BodyOptions;
  drive: DriveOptions;
  /** 骨架覆盖（海猫放大时用于 height/腿长/裁剪等；缺省=标准 1.8m 骨架）。 */
  skeleton?: Partial<SkeletonConfig>;
}

export const DEFAULT_WORLD_OPTIONS: WorldOptions = {
  physicsHz: 480,
  gravityY: -9.81,
  body: { ...DEFAULT_BODY_OPTIONS },
  drive: { ...DEFAULT_DRIVE_OPTIONS },
  skeleton: {},
};

export class World {
  readonly sk: Skeleton;
  readonly opt: WorldOptions;
  readonly world: RAPIER.World;
  readonly body: Body;
  readonly perception: Perception;
  readonly lateral: LateralSense;
  readonly drive: Drive;
  /** 战斗实体：每个海猫肢体/护甲部件一个实体 */
  readonly limbs: LimbEntitySystem;
  readonly dt: number;
  steps = 0;
  clock = 0;
  /** 关掉驱动（T1 静息测试） */
  driveEnabled = true;
  /** 手持物的虚拟负载（重量给站姿伺服做补偿；点在手上/物件处） */
  heldLoad: HeldLoad | null = null;
  /** 上身正在执行锁定的攻击，行走层让出双臂。 */
  combatArmsActive = false;
  /** ★ 各自由度原始限位快照（状态化限位的恢复基准） */
  private readonly dofLimits0 = new Map<number, { min: number; max: number; tauMax: number; velMax: number }>();
  /**
   * 外部控制器（`StabilityWarner` 等）：在 Drive 之前 step。
   * 控制器直接经 Executor 记账写入（重力补偿 / CoM 控制 / 手动通道）。
   */
  controller: { step(dt: number): void; project?(dt: number): void } | null = null;
  /** Test/application external force hook, applied after joint commands and before physics.
   *  It is intentionally outside the controller: controllers only see the physical result. */
  externalStepHook: ((world: World, dt: number) => void) | null = null;
  /** 已由动作层接管的腾空不触发被动跌落反射。 */
  controlledFlight = false;
  /** 悬浮时刚体为运动学，由姿势控制器积分外部动量。落地即注销。 */
  hoverImpulse?: (bone:number, localPoint:import('./quat').Vec3, impulse:import('./quat').Vec3)=>void;

  constructor(opt: Partial<WorldOptions> = {}) {
    this.opt = {
      ...DEFAULT_WORLD_OPTIONS,
      ...opt,
      body: { ...DEFAULT_WORLD_OPTIONS.body, ...(opt.body ?? {}) },
      drive: { ...DEFAULT_WORLD_OPTIONS.drive, ...(opt.drive ?? {}) },
      skeleton: { ...(DEFAULT_WORLD_OPTIONS.skeleton ?? {}), ...(opt.skeleton ?? {}) },
    };
    this.dt = 1 / this.opt.physicsHz;
    this.sk = buildSkeleton({ ...DEFAULT_CONFIG, ...(this.opt.skeleton ?? {}) });

    const w = new RAPIER.World({ x: 0, y: this.opt.gravityY, z: 0 });
    w.timestep = this.dt;
    w.numSolverIterations = this.opt.body.solverIterations;
    w.numAdditionalFrictionIterations = this.opt.body.frictionIterations;
    // ★ 2026-10-16 振动专项：接触软度（CNF 越低越软越耗散）
    {
      const e0 = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
      const cnf = Number(e0.CNF ?? 0);
      if (cnf > 0) w.integrationParameters.contact_natural_frequency = cnf;
    }
    // （§2.280 接触柔化试验：真取值后失稳（髋节±21）已撤，保留默认 30/5）
    this.world = w;
    this.body = new Body(w, this.sk, this.opt.body);
    this.drive = new Drive(this.sk, this.body, this.executor, this.opt.drive);
    this.limbs = new LimbEntitySystem(this);
    this.perception = new Perception(this);
    this.lateral = new LateralSense(this);
    this.body.reset();
  }

  get executor(): Executor {
    return this.body.executor;
  }

  // ──────────────── 渲染层兼容面（viewer.ts 只用到这些）
  get bodies(): RAPIER.RigidBody[] {
    return this.body.bodies;
  }
  get jointCount(): number {
    return this.body.jointCount;
  }
  get jointBodies(): Int32Array {
    return this.body.jointBodies;
  }
  get indexByKey(): Map<string, number> {
    return this.body.indexByKey;
  }
  torso(): RAPIER.RigidBody {
    return this.body.torso();
  }

  /** 推进 n 个物理步。onStep 在 Drive 之前调用，可直接 addTorque。 */
  advance(n: number, onStep?: (step: number, dt: number) => void): void {
    for (let i = 0; i < n; i++) {
      // 悬浮技能逐个指定全部刚体的运动学目标。此阶段没有驱动器或接触反馈。
      if (this.opt.headless && this.controlledFlight && !this.controller && !this.driveEnabled && !this.externalStepHook && !onStep) {
        this.world.step();
        this.steps++;
        this.clock += this.dt;
        continue;
      }
      this.body.updateDofState();
      this.body.stepFootMass(this.dt);
      this.executor.beginStep();
      if (onStep) onStep(i, this.dt);
      if (this.opt.headless) this.body.contactFrame(this.dt);
      if (this.controller) this.controller.step(this.dt);
      if (this.opt.headless) this.body.contactFrame(0);
      if (this.driveEnabled) this.drive.step(this.dt);
      this.executor.applyAll(this.dt);
      this.externalStepHook?.(this, this.dt);
      this.world.step();
      if (this.controller) this.controller.project?.(this.dt);
      if (this.opt.headless) this.body.contactFrame(this.dt);
      this.perception.update(this.dt);
      if (this.opt.headless) this.body.contactFrame(0);
      else this.lateral.update(this.dt);
      this.steps++;
      this.clock += this.dt;
    }
  }

  reset(): void {
    this.restoreStandPose();
    this.limbs.reset();
  }

  /** 收脚和重新定向后刷新局部站姿与接触参考。战斗时钟、护甲与外部目标不受影响。 */
  restoreStandPose(): void {
    this.controlledFlight = false;
    this.heldLoad = null;
    this.combatArmsActive = false;
    this.setCarryWristFlex(false);
    resetStandRighting(this);
    this.body.reset();
    this.executor.pairBank.clear();
    this.perception.reset();
    this.lateral.reset();
    applySpineCurve(this.body);   // ★ 脊柱自然 S 形（用户 2026-10-16）
    captureStandHome(this);
    this.drive.captureRest();
  }

  setGravityZero(): void {
    this.world.gravity = { x: 0, y: 0, z: 0 };
  }

  /**
   * ★★ 2026-10-17 用户（'架构做干净：站着和蹲着所有参数状态都隔离'）：
   *   **原子状态切换**——一次切完全部泄漏点（当前实现；State 对象化=后续重构）：
   *   ① baseTable 状态（基础力表+目标角表）
   *   ② 被动刚度基准重捕（captureRest——姿态须已到位）
   *   ③ 回正力缓存清（supportCleanReset——_ref/_lp/CoP 全清重捕）
   *   ④ 回正力目标缓存同步（syncRefState 由 baseState 变化自动触发）
   *   ⑤ CoM 目标归零
   *   ⚠ 调用前提：身体姿态已是目标状态姿势（先摆姿势→再切换）。
   */
  /** 只应用某个状态的关节限位/τmax/velMax；不改 baseTable 状态。
   *  动作层蹲下时提前放宽膝/髋行程，但不提前切伺服状态。 */
  private carryWristFlex = false;

  /** 持物时临时放宽并加强双腕自由度；空手时恢复骨架快照原值，空手路径不变。 */
  setCarryWristFlex(on: boolean): void {
    if (this.carryWristFlex === on) return;
    this.carryWristFlex = on;
    const DEGR = Math.PI / 180;
    for (const side of ['l', 'r'] as const) {
      const idx = (axis: number): number => this.body.dofByName(`wrist_${side}`, axis);
      for (const [axis, lim] of [[0, 105], [1, 180], [2, 105]] as const) {
        const i = idx(axis);
        if (i < 0) continue;
        const d = this.body.dofs[i]!;
        if (on) {
          d.min = -lim * DEGR;
          d.max = lim * DEGR;
          d.tauMax = 38;
        } else {
          const o = this.dofLimits0.get(d.dofIndex);
          if (o) { d.min = o.min; d.max = o.max; d.tauMax = o.tauMax; }
        }
      }
    }
  }

  applyJointLimits(state: string): void {
    const DEGW = Math.PI / 180;
    if (this.dofLimits0.size === 0) {
      for (const d of this.body.dofs) this.dofLimits0.set(d.dofIndex, { min: d.min, max: d.max, tauMax: d.tauMax, velMax: d.velMax });
    }
    const jcfg = BASE_TABLE[state]?.joints;
    for (const d of this.body.dofs) {
      const o = this.dofLimits0.get(d.dofIndex);
      if (!o) continue;
      d.min = o.min; d.max = o.max; d.tauMax = o.tauMax; d.velMax = o.velMax;
      if (!jcfg) continue;
      for (const [re, v] of jcfg.tauMax ?? []) { if (new RegExp(re).test(d.name)) { d.tauMax = v; break; } }
      for (const [re, ax, mn, mx] of jcfg.limits ?? []) {
        if (d.axis === ax && new RegExp(re).test(d.name)) {
          d.min = mn * DEGW; d.max = mx * DEGW;
          const ej = d.engineJoint as unknown as { setLimits?: (min: number, max: number) => void } | null;
          if (d.engineLimited && ej && typeof ej.setLimits === 'function') ej.setLimits(d.rest + mn * DEGW, d.rest + mx * DEGW);
          break;
        }
      }
      for (const [re, ax, v] of jcfg.velMax ?? []) { if ((ax < 0 || d.axis === ax) && new RegExp(re).test(d.name)) { d.velMax = v; break; } }
    }
  }

  switchPoseState(state: string): void {
    setBaseState(state);
    // ★★★ 2026-10-18 用户（'关节限位放进状态伺服分区/架构干净/为蹲下专门一套关节伺服参数'）：
    //   **数据驱动**——τmax + 屈伸限位全部来自 baseTable 各状态的 joints 配置；
    //   先恢复骨架原始值（快照），再按当前状态覆盖。站立无 joints 配置=原始值。
    this.applyJointLimits(state);
    this.drive.captureRest();          // ② 被动基准=当前姿态
    supportCleanReset();           // ③ 回正力缓存全清
    const mirrorEnv = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
    this.body.mirrorSymmetric = state === 'squat'
      && String(mirrorEnv.SQC_MIRROR ?? '1') !== '0';   // 蹲姿左右镜像
    this.body.groundUp = false;                      // ★ 互补子树在蹲姿乱振（正反馈）——暂关（用户：'基础力怎么可能往下'）
    this.body.flipUpper = state === 'squat' && String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SPINE_FLIP ?? '1') === '1';   // SPINE_FLIP=0 可关

  }

  setGravity(y: number): void {
    this.world.gravity = { x: 0, y, z: 0 };
  }

  /** 全自由度 Σ|ω|（静息/收敛指标） */
  totalRelVel(): number {
    let s = 0;
    for (const d of this.body.dofs) s += Math.abs(d.vel);
    return s;
  }

  /** 全自由度 Σ|Δθ| 相对静姿态（静息指标，单位度） */
  totalAngleDeg(): number {
    let s = 0;
    for (const d of this.body.dofs) s += Math.abs(d.angle) * 180 / Math.PI;
    return s;
  }
}
