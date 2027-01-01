/**
 * control.ts —— ★ 控制模块（整合器 + 唯一写手）
 *
 * 用户定调：控制模块只做四件事——
 *   ① 接受命令（直控/意图）
 *   ② 整合两提案（摔倒预警伺服提案 + 动作提案）
 *   ③ 反射（按预警提案里的 `reflexDirectives` 运行反射工具箱）
 *   ④ 直接操作关节（唯一写关节命令的地方，经 Executor）
 *
 * 产出方（预警/垫脚/保护程序/动作程序/平衡基建）的输出全部进这里；
 * 控制模块自己不发明动作，只做"收进来 → 逐轴整合 → 发出去"。
 */

import type { World } from './world';
import { Sensors } from './sensors';
import { StabilityWarner, type StabilityProposal } from './stability';
import { FootPad } from './footPad';
import { relToWorldXZ } from './feetFrame';
import { FootAnkleModule } from './servo/footAnkleModule';
import { applyWobblingMass, resetWobblingMass } from './servo/wobblingMass';
import { sampleAccObserver, sampleDriveAcceleration } from './servo/accObserver';
import { sampleJointEkf } from './servo/jointEkf';
import { KneeGuard } from './servo/kneeGuard';
import { ActionSystem } from './actionSystem';
import { LeanReflex } from './leanReflex';
import type { Perception } from './perception';
import type { LateralSense } from './lateralSense';
import type { ManualControl } from './manual';
import { PROPOSALS, PROPOSAL_BUS_ID, propose, PRI } from './proposalBus';
import { baseState } from './servo/baseTable';   // ★ 提案总线（用户："所有的写手都是提案制"）
import { ConstraintLayer } from './constraints/constraintLayer';
import { JointLimitConstraint } from './constraints/jointLimit';
import { HipLateralConstraint } from './constraints/hipLateral';
import { PredictionLayer } from './prediction/predictionLayer';
import type { LowerBodyCommand } from './command/lowerBody';
import { StandServoCommand, type StandTurnOptions } from './standServo/standCommand';
import { SingleLegReducedCommand } from './singleLegServo/singleLegReducedCommand';
import { WalkServoCommand } from './walkServo/walkCommand';
import { updateStage0 } from './servo/stage0Frame';
import { SquatDownCommand } from './command/squatDownCommand';
import { RiseCommandV2 } from './standServo/riseCommandV2';
import { SquatCommand } from './command/squatCommand';
import { proposeFootPosture } from './command/footPosture';
import { applyLowerBodyPDDirect } from './command/lowerBodyPD';
import { squatCommandOwner, isSquatOwnedDofName } from './squatOwnership';
import { advanceStage, createFrameCommand, patchJoint } from './command/frameCommand';
import { auditStage3Commands } from './servo/stage3Gate';
import { auditJointCommands, snapshotJointAudit } from './servo/jointAudit';
import { applyAssistMagnet } from './servo/assistMagnet';
import { applyFootGripRoll } from './servo/footGripRoll';
import { applyFootGripPitch } from './servo/footGripPitch';
import { supportClean } from './servo/supportClean';
import { setMuscleImpedance, getMuscleImpedance, clearMuscleImpedance, type MuscleImpedanceCmd } from './servo/muscleImpedance';
import { BounceServo } from './command/bounceServo';
import { captureStepReceipt, getPreviousStepReceipt } from './riseServo/stepReceipt';
import { getRiseSession, endRiseSession } from './riseServo/riseSession';
import { adjudicateRiseFinal } from './riseServo/finalAdjudicate';
import { resetFootSensor } from './servo/footContact';
import { resetFootPoseRefs } from './servo/stage0';
import { resetFootAnchors } from './servo/footGrip';
import { resetAnklePosture } from './servo/anklePosture';
import { resetFootLateral } from './servo/supportReg';
import { resetFzBudget } from './servo/fzBudget';
import { resetStandRighting } from './standServo/standRighting';

export interface ControlOptions {
  comKp: number;
  comKd: number;
  maxForceFrac: number;
  postureTone: number;
}

export const DEFAULT_CONTROL_OPTIONS: ControlOptions = {
  comKp: 12,
  comKd: 7,   // ★ §2.215 Masani 2003：踝=CoM速度主导 PD（高微分增益）（5→10，此处是实际生效层）
  maxForceFrac: 0.35,
  postureTone: 8,
};

export class ControlModule {
  readonly sensors: Sensors;
  readonly perception: Perception;
  readonly lateral: LateralSense;
  /** 产出方：摔倒预警（平衡算法在它里面） */
  readonly warner: StabilityWarner;
  /** 反射执行器：垫脚（四向 CoP + 柔性足） */
  readonly pad: FootPad;
  readonly footAnkle: FootAnkleModule;
  readonly kneeGuard = new KneeGuard();
  /** 反射执行器：侧向重心转移（髋策略，按预警的 lean directive 执行） */
  readonly lean: LeanReflex;
  /** ★ 反射弧：落地消力（不需要提案；自触发自计算；§3.12） */
  /** 直控入口（最高优先级） */
  readonly manual: ManualControl;
  /** 动作层（独立系统：出动作提案，经本模块整合；伺服层同时默默工作） */
  readonly actions: ActionSystem;
  /** 唯一约束层：关节限位、虚拟安全筒、后续 CoM/CoP 约束 */
  readonly constraints: ConstraintLayer;
  /** 只读预测层：CoM/CoP/DCM 预测，不写力 */
  readonly prediction: PredictionLayer;
  /** 下盘命令层：状态切换只换这个实例；PD 执行层不换。 */
  lowerCommand: LowerBodyCommand;
  private combatTorsoTwist = 0;
  private readonly squatDownCommand: SquatDownCommand;
  private readonly riseV2Command: RiseCommandV2;
  private readonly squatCommand: SquatCommand;
  private readonly standCommand: StandServoCommand;
  private readonly singleLegCommand: SingleLegReducedCommand;
  private singleLegOn = false;
  private readonly walkCommand: WalkServoCommand;
  private walkOn = false;
  private walkSequence = 0;
  private walkHandoffStand = false;
  private readonly bounce: BounceServo;
  private prevSquatDownMode = false;
  private prevSquatRiseMode = false;
  private riseBlend = 0;
  private prevSquatMode = false;
  private ankleLpInit = false;
  private readonly ankleVelLp = new Float64Array(2);
  private readonly ankleAngLp = new Float64Array(2);
  private readonly ankleRefLp = new Float64Array(2);
  padEnabled = String(((globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {}).PAD ?? '1') !== '0';   // pad=踝 CoM 唯一执行器（关掉全灭实测）；PAD=0 对照
  /** 最近一拍的整合输入（回读：预警提案） */
  lastProposal: StabilityProposal | null = null;
  private readonly opt: ControlOptions;

  constructor(private readonly world: World, opt: Partial<ControlOptions> = {}) {
    const o = { ...DEFAULT_CONTROL_OPTIONS, ...opt };
    this.opt = o;
    this.sensors = new Sensors(world);
    this.perception = world.perception;
    this.lateral = world.lateral;
    // 预警：平衡算法；踝交给反射执行器（垫脚），基建由贡献方法给出
    this.warner = new StabilityWarner(world, {
      gravityComp: true,
      comKp: o.comKp,
      comKd: o.comKd,
      maxForceFrac: o.maxForceFrac,
      postureTone: o.postureTone,
      ankleStrategy: false,
      postureSkipAnkles: true,
    });
    this.pad = new FootPad(world, {}, this.warner.manual);
    this.footAnkle = new FootAnkleModule(world.body.dofs.length);
    this.lean = new LeanReflex(world, this.sensors, this.warner.manual);
    this.manual = this.warner.manual;
    this.world.drive.manualRef = this.manual;   // ★ IAP 让位判断用（§2.75）
    this.actions = new ActionSystem(world, this.warner, this.sensors);
    this.constraints = new ConstraintLayer();
    this.constraints.add(new JointLimitConstraint());
    this.constraints.add(new HipLateralConstraint());
    this.prediction = new PredictionLayer();
    this.standCommand = new StandServoCommand(world.body.dofs.length);
    this.singleLegCommand = new SingleLegReducedCommand(world.body.dofs.length);
    this.walkCommand = new WalkServoCommand(this.singleLegCommand);
    this.bounce = new BounceServo(world.body.dofs.length);
    this.lowerCommand = this.standCommand;
    this.squatDownCommand = new SquatDownCommand(world.body.dofs.length);
    this.riseV2Command = new RiseCommandV2(world.body.dofs.length);
    this.squatCommand = new SquatCommand(world.body.dofs.length);
  }

  /** 清掉不属于蹲起专属命令层的历史 PD 目标（仅下肢+脊柱；手臂/头颈不碰）。 */
  private clearSquatOwnedPD(): void {
    const b = this.world.body;
    for (const d of b.dofs) {
      if (!isSquatOwnedDofName(d.name)) continue;
      if (this.manual.hasAngle(d.dofIndex)) this.manual.clearAngle(d.name, d.axis);
      this.world.drive.clearAngle(d.dofIndex);
      this.world.drive.setTorque(d.dofIndex, 0);
    }
  }


  private handoverBounceToStand(): void {
    this.restoreDefaultStand();
    (globalThis as { __SQC_FORCE_STAND?: unknown }).__SQC_FORCE_STAND = 1;
  }

  /** Jump → stand handover through StandServo's built-in CoP/DCM capture. */
  private handoverJumpToStand(): void {
    const st0 = (globalThis as {
      __SQC_STAGE0?: { feet?: Array<{ footX?: number; footZ?: number; fz?: number }> };
    }).__SQC_STAGE0;
    let snap: { copX: number; copZ: number; shareL?: number; shareR?: number } | null = null;
    if (st0?.feet && st0.feet.length >= 2) {
      const f0 = st0.feet[0]!, f1 = st0.feet[1]!;
      const fzL = Math.max(0, Number(f0.fz ?? 0) || 0);
      const fzR = Math.max(0, Number(f1.fz ?? 0) || 0);
      const sum = fzL + fzR;
      snap = {
        copX: 0.5 * (Number(f0.footX ?? 0) + Number(f1.footX ?? 0)),
        copZ: 0.5 * (Number(f0.footZ ?? 0) + Number(f1.footZ ?? 0)),
        ...(sum > 1 ? { shareL: fzL / sum, shareR: fzR / sum } : {}),
      };
    }
    this.restoreDefaultStand();
    (globalThis as { __SQC_STAND_HANDOFF_MODE?: unknown }).__SQC_STAND_HANDOFF_MODE = 1;
    this.standCommand.beginHandoff(snap, 'walk');
  }

  /** 外部一次性重组/复位用：清空动作/手动接管并回到干净的站立状态。 */
  resetToDefaultStand(): void {
    this.prevSquatDownMode = this.prevSquatRiseMode = this.prevSquatMode = false;
    this.combatTorsoTwist = this.riseBlend = 0;
    delete (globalThis as { __SQC_STAND_HANDOFF_MODE?: unknown }).__SQC_STAND_HANDOFF_MODE;
    this.actions.abort();
    this.manual.clear();
    this.restoreDefaultStand();
    this.warner.setComTarget(0, 0);
  }

  /** Return exactly to the page-load default standing state (new Stand pipeline). */
  private restoreDefaultStand(): void {
    const keepHandoffSupport = Number((globalThis as { __SQC_STAND_HANDOFF_MODE?: unknown }).__SQC_STAND_HANDOFF_MODE ?? 0) === 1;
    this.world.switchPoseState('stand');
    this.resetCourt();
    if (keepHandoffSupport) (globalThis as { __SQC_STAND_HANDOFF_MODE?: unknown }).__SQC_STAND_HANDOFF_MODE = 1;
    this.world.drive.resetRestToStand();
    this.lowerCommand = this.standCommand;
    this.standCommand.reset();
    this.singleLegCommand.reset();
    this.singleLegOn = false;
    this.walkCommand.reset();
    this.walkOn = false;
    this.walkHandoffStand = false;
    this.squatCommand.reset();
    this.actions.status.t = 0;
    this.actions.status.phase = null;
    this.actions.idleEnabled = false;
    resetFootSensor(this.world);
    resetFootPoseRefs(this.world);
    resetFootAnchors(this.world);
    resetAnklePosture(this.world);
    resetFootLateral();
    resetFzBudget(this.world);
    const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env;
    if (env) {
      delete env.SQC_AUTO_RISE_ENABLE;
      delete env.SQC_RISE_HOLD_T;
    }
    const g = globalThis as Record<string, unknown>;
    const keep = new Set([
      '__SQC_PROBE', '__SQC_MAIN_READY', '__SQC_FRAME_COUNT', '__SQC_LAST_FRAME_AT',
      '__SQC_WEB_SEED', '__SQC_IS_SEEDED', '__SQC_RISE_WORLD',
    ]);
    for (const k of Object.keys(g)) {
      if (!/^__(SQC|SQR)_/.test(k)) continue;
      if (keep.has(k) || typeof g[k] === 'function') continue;
      delete g[k];
    }
  }

  get singleLegActive(): boolean {
    return this.singleLegOn;
  }

  requestSingleLegStep(stanceSide: 'l' | 'r' = 'r'): 'started' | 'queued' | 'duplicate' | 'rejected' {
    if (baseState() !== 'stand' || this.walkOn) return 'rejected';
    this.walkHandoffStand = false;
    if (this.singleLegOn && this.lowerCommand === this.singleLegCommand) {
      // 换侧先进入已有命令层的预约入口，不重置世界、上身参考或上一脚状态。
      return this.singleLegCommand.requestStep(stanceSide);
    }
    this.actions.abort();
    this.actions.idleEnabled = false;
    resetStandRighting(this.world);
    this.singleLegCommand.start(stanceSide);
    this.singleLegOn = true;
    this.lowerCommand = this.singleLegCommand;
    return 'started';
  }

  startSingleLeg(stanceSide: 'l' | 'r' = 'r'): boolean {
    const status = this.requestSingleLegStep(stanceSide);
    return status === 'started' || status === 'queued';
  }

  stopSingleLeg(): void {
    if (!this.singleLegOn && this.lowerCommand !== this.singleLegCommand) return;
    // 保持阶段收到显式退出请求时，先完成反向移重与摆脚回原位，再交回站立。
    if (this.singleLegCommand.requestExit()) return;
    this.cancelSingleLeg();
  }

  cancelSingleLeg(): void {
    if (!this.singleLegOn && this.lowerCommand !== this.singleLegCommand) return;
    this.singleLegOn = false;
    this.singleLegCommand.stop();
    this.singleLegCommand.reset();
    if (this.lowerCommand === this.singleLegCommand) this.lowerCommand = this.standCommand;
    this.standCommand.reset();
  }

  get walkActive(): boolean {
    return this.walkOn;
  }
  /** 只有成功接单才换编号，旧请求不能停掉下一条行走。 */
  get walkId(): number { return this.walkSequence; }
  get walkStepsDone(): number { return this.walkCommand.stepsDone; }
  get walkLastCycle() { return this.walkCommand.lastCycle; }
  get walkResult() { return this.walkCommand.result; }
  get walkPhase(): string | null { return this.walkOn ? this.walkCommand.phase : null; }

  startWalk(stanceSide: 'l' | 'r' = 'r', cycle = false, opts?: { targetSpeed?: number; stage2?: boolean; app?: boolean; maxSteps?: number; align?: boolean; plan?: import('./walkServo/walkStepPlan').StepPlan | null; turn?: import('./walkServo/turnPlanner').WalkTurnOptions | null }): boolean {
    if (baseState() !== 'stand' || this.walkOn) return false;
    this.standCommand.stopTurn();
    this.walkHandoffStand = false;
    const effOpts = opts?.turn ? { ...opts, app: true, stage2: opts.stage2 ?? true } : opts;
    if (!this.walkCommand.start(stanceSide, cycle, this.singleLegOn, effOpts)) {
      // 上一轮 hold/complete 留下的 singleLeg 保持器不是可续走状态：显式回退到站立后从站姿重新起一轮，
      // 否则 CW/CCW 连续切换会在这里被拒（startWalk=false）并让 startTurn 提前 abort 动作导致跌。
      if (!this.singleLegOn) return false;
      this.singleLegOn = false;
      this.singleLegCommand.reset();
      this.lowerCommand = this.standCommand;
      this.standCommand.reset();
      if (!this.walkCommand.start(stanceSide, cycle, false, effOpts)) return false;
    }
    this.actions.abort();
    this.manual.clear();
    this.actions.idleEnabled = false;
    if (!this.singleLegOn) resetStandRighting(this.world);
    this.singleLegOn = false;
    this.walkOn = true;
    this.walkSequence++;
    this.lowerCommand = this.walkCommand;
    return true;
  }

  stopWalk(): void {
    if (this.walkOn) this.walkCommand.requestStop();
  }

  /** 站立平衡下的髋/踝转向基元（固定双脚；命令层写 PD 目标，执行器 PD 出力）。 */
  startStandTurn(opts: StandTurnOptions = {}): boolean {
    if (baseState() !== 'stand' || this.walkOn || this.singleLegOn) return false;
    this.actions.abort();
    this.manual.clear();
    this.actions.idleEnabled = false;
    this.lowerCommand = this.standCommand;
    this.standCommand.startTurn(opts);
    return true;
  }

  stopStandTurn(): void {
    this.standCommand.stopTurn();
  }

  /** 战斗层叠加的转腰量：只加在站立伺服的脊柱 yaw 目标上，不覆盖右正/支撑反馈。 */
  setCombatTorsoTwist(rad: number): void {
    this.combatTorsoTwist = Number.isFinite(rad) ? rad : 0;
  }

  get standTurnActive(): boolean {
    return this.standCommand.turnRunning;
  }

  get standTurnBusy(): boolean {
    return this.standCommand.turnBusy;
  }

  /** 仅供重置或其他动作强制接管。正常停步由当前摆动脚完成接重。 */
  cancelWalk(): void {
    if (!this.walkOn && this.lowerCommand !== this.walkCommand) return;
    this.walkOn = false;
    this.singleLegCommand.reset();
    this.walkCommand.reset();
    if (this.lowerCommand === this.walkCommand) this.lowerCommand = this.standCommand;
    this.standCommand.reset();
  }

  /** 法庭重开：清控制器/执行器跨局残留。 */
  resetCourt(): void {
    this.standCommand.stopTurn();
    // Failure/reset/abort must release the rise owner; otherwise the next run in
    // the same World inherits the old mask and stage1.hold torque.
    endRiseSession(this.world);
    delete (globalThis as { __SQR_RISE_STAND_REQUEST?: unknown }).__SQR_RISE_STAND_REQUEST;
    delete (globalThis as { __SQC_RISE_V2_DONE?: unknown }).__SQC_RISE_V2_DONE;
    (globalThis as { __SQC_RISE_V2_ACTIVE?: unknown }).__SQC_RISE_V2_ACTIVE = 0;
    (globalThis as { __SQC_RISE_ACTIVE?: unknown }).__SQC_RISE_ACTIVE = 0;
    (globalThis as { __SQC_STAND_V2_ACTIVE?: unknown }).__SQC_STAND_V2_ACTIVE = 0;
    delete (globalThis as { __SQC_STAND_V2?: unknown }).__SQC_STAND_V2;
    delete (globalThis as { __SQC_STAND_STAGE1?: unknown }).__SQC_STAND_STAGE1;
    delete (globalThis as { __SQC_STAND_STAGE2?: unknown }).__SQC_STAND_STAGE2;
    resetStandRighting(this.world);
    this.actions.abort();
    this.actions.idleEnabled = false;
    this.manual.clear();
    this.pad.reset();
    this.footAnkle.reset();
    this.sensors.reset();
    this.warner.reset();
    this.warner.drive.resetRuntime();
    this.lateral.reset();
    this.lean.reset();
    this.constraints.reset();
    this.prediction.reset();
    this.lowerCommand.reset();
    this.standCommand.reset();
    this.singleLegCommand.reset();
    this.singleLegOn = false;
    this.walkCommand.reset();
    this.walkOn = false;
    this.squatCommand.reset();
    this.squatDownCommand.reset();
    this.riseV2Command.reset();
    this.kneeGuard.reset();
    resetWobblingMass(this.world);
    this.bounce.reset();
    delete (globalThis as { __SQC_BOUNCE_ACTIVE?: unknown }).__SQC_BOUNCE_ACTIVE;
    delete (globalThis as { __SQC_FORCE_STAND?: unknown }).__SQC_FORCE_STAND;
    this.ankleLpInit = false;
    clearMuscleImpedance(this.world.body);
    (globalThis as { __V3_FOOT0_PASSIVE?: boolean }).__V3_FOOT0_PASSIVE = false;
  }

  /** 命令层直接写某个关节的肌肉阻尼/刚度/软硬/加速度参考。 */
  setMuscleImpedance(name: string, axis: number, cmd: MuscleImpedanceCmd): void {
    setMuscleImpedance(this.world.body, name, axis, cmd);
  }

  getMuscleImpedance(name: string, axis: number): MuscleImpedanceCmd | undefined {
    return getMuscleImpedance(this.world.body, name, axis);
  }

  clearMuscleImpedance(name?: string, axis?: number): void {
    clearMuscleImpedance(this.world.body, name, axis);
  }

  setLowerBodyCommand(cmd: LowerBodyCommand): void {
    this.lowerCommand.reset();
    this.lowerCommand = cmd;
  }

  /** 物理步之后：硬约束投影（PBD 式） */
  project(_dt: number): void {
    this.constraints.project(this.world);
    // 只读上一物理步回执（applyAll 之后、下一次 beginStep 之前）。
    captureStepReceipt(this.world, this.sensors.com, this.sensors.comVel);
  }

  /** 每物理步（World 在 Drive 之前调用）：收命令 → 整合 → 反射 → 写关节 */
  /** ★ 省力通道状态（2026-10-16 用户："那个省力通道不要了"——通道逻辑已删；字段保留供探针读取，恒 false） */
  channelMode = false;

  /**
   * 踝侧向被动刚度（内/外翻）：foot0 的韧带/骨性止挡。
   *
   * 显式弹簧-阻尼在 240Hz 下会被 foot0 的数值速度噪声打成每帧翻号；
   * 这里对角/速度先低通（20ms），再出被动力矩。刚度/阻尼仍是 K=600/B=60。
   */
  private applyAnkleLateralPassive(dt: number): void {
    const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
    const g = globalThis as { __V3_FOOT0_PASSIVE?: boolean };
    if (String(env.V3_ANKLE_LAT_ON ?? '1') === '0') { this.ankleLpInit = false; g.__V3_FOOT0_PASSIVE = false; return; }
    g.__V3_FOOT0_PASSIVE = true;
    const K = Number(env.V3_ANKLE_LAT_K ?? 1200);
    const B = Number(env.V3_ANKLE_LAT_B ?? 60);
    const CAP = Math.abs(Number(env.V3_ANKLE_LAT_CAP ?? 80));
    const tauF = Math.max(1e-4, Number(env.V3_ANKLE_LAT_TAU ?? 0.05));
    const a = 1 - Math.exp(-dt / tauF);
    for (const [k, side] of (['l', 'r'] as const).entries()) {
      const i = this.world.body.dofByName(`foot_${side}`, 0);
      if (i < 0) continue;
      const d = this.world.body.dofs[i]!;
      if (!this.ankleLpInit) {
        this.ankleAngLp[k] = d.angle;
        this.ankleVelLp[k] = d.vel;
        this.ankleRefLp[k] = d.angle;
      } else {
        this.ankleAngLp[k]! += (d.angle - this.ankleAngLp[k]!) * a;
        this.ankleVelLp[k]! += (d.vel - this.ankleVelLp[k]!) * a;
      }
      let tau = -K * (this.ankleAngLp[k]! - this.ankleRefLp[k]!) - B * this.ankleVelLp[k]!;
      tau = Math.max(-CAP, Math.min(CAP, tau));
      if (Math.abs(tau) > 1e-6) this.world.executor.addPassiveTorque(i, tau);
    }
    this.ankleLpInit = true;
  }

  private setAnkleWide(on: boolean): void {
    const wide = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_ANKLE_WIDE ?? 1);
    for (const d of this.world.body.dofs) {
      if (!/^(hip_|knee_|foot_)/.test(d.name)) continue;
      if (on && wide !== 0) {
        const lateral = d.axis === 0 || d.axis === 1;
        const isFoot = /^foot_/.test(d.name);
        const lim = Math.abs(wide) * (d.axis === 2 ? 0.9 : lateral ? (isFoot ? 0.55 : 1.0) : 0.55);
        d.min = Math.min(d.min, -lim);
        d.max = Math.max(d.max, lim);
        const ej = d.engineJoint as unknown as { setLimits?: (a: number, b: number) => void } | null;
        if (d.engineLimited && ej?.setLimits) ej.setLimits(d.rest + d.min, d.rest + d.max);
      } else {
        this.world.applyJointLimits(baseState());
      }
    }
  }

  step(dt: number): void {
    if ((globalThis as { __SQC_RISE_V2_DONE?: unknown }).__SQC_RISE_V2_DONE === 1) {
      const jumpDone = !!(globalThis as { __SQC_JUMP_STATE?: unknown }).__SQC_JUMP_STATE
        || (globalThis as { __SQC_JUMP_ACTIVE?: unknown }).__SQC_JUMP_ACTIVE === 1;
      if (jumpDone) this.handoverJumpToStand();
      else this.restoreDefaultStand();
    }
    // C handover: consume the pending stand request at the start of the *next*
    // control step, after the last rise physical step receipt is complete, and
    // before command selection / base parameters.
    {
      const req = (globalThis as { __SQR_RISE_STAND_REQUEST?: { stepId: number; sessionId: number } }).__SQR_RISE_STAND_REQUEST;
      const sess = getRiseSession(this.world);
      if (req && sess && sess.id === req.sessionId && sess.phase === 'done') {
        const rec = getPreviousStepReceipt(this.world);
        if (rec && rec.stamp.stepId === req.stepId) {
          this.restoreDefaultStand();
        }
      }
    }
    // ★ §2.345（用户：大腿发力不够/hip_r/0对拉 415）：每帧清陈旧 M2（supportColumn 不跑的帧，pelvisDamp 残留上一帧值在髇上与动作伺服对拉）
    this.warner.drive.legReflex.pelvisDamp = 0;
    // ① 感知
    this.sensors.update(dt);
    applyWobblingMass(this.world);
    if (this.world.opt.headless) sampleDriveAcceleration(this.world);
    else {
      sampleAccObserver(this.world);
      sampleJointEkf(this.world);
    }
    this.world.setCarryWristFlex(!!this.world.heldLoad);
    // 手持重物：把重量按实际作用点施加到躯干；Stage0 生成人+物合系统快照，行走/转身/站立共用。
    {
      const hl = this.world.heldLoad;
      if (hl && hl.mass > 0) {
        const torsoRb = this.world.body.torso();
        torsoRb.applyImpulseAtPoint({ x: 0, y: -hl.mass * 9.81 * dt, z: 0 }, { x: hl.x, y: hl.y, z: hl.z }, true);
      }
    }
    // 统一基本层：本 tick 的 Stage0 快照在动作/弹跳/稳定/所有命令之前只构建一次。
    const stage0ThisTick = updateStage0(this.world, this);
    let bounceEvent: 'none' | 'enter' | 'handoff' | 'release' = this.bounce.update(this.world, this.sensors, dt);
    if (bounceEvent === 'handoff') {
      this.handoverBounceToStand();
      bounceEvent = 'none';
    } else if (bounceEvent === 'release') {
      this.bounce.reset();
      bounceEvent = 'none';
    }
    const bounceActive = bounceEvent === 'enter' || this.bounce.active;
    (globalThis as { __SQC_BOUNCE_ACTIVE?: unknown }).__SQC_BOUNCE_ACTIVE = bounceActive ? 1 : 0;
    for (const side of ['l','r'] as const) {
      const setD = (key: string, lin: number, ang: number): void => {
        const bi = this.world.body.indexByKey.get(key);
        if (bi === undefined) return;
        const rb = this.world.body.bodies[bi] as unknown as { setLinearDamping(v:number):void; setAngularDamping(v:number):void };
        rb.setLinearDamping(lin);
        rb.setAngularDamping(ang);
      };
      setD(`thigh_${side}`, 1.5, 2);
      setD(`shin_${side}`, 2, 3);
      const footLinDamp = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_FOOT_LIN_DAMP ?? 5);
      const footAngDamp = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_FOOT_ANG_DAMP ?? 40);
      setD(`foot_${side}`, footLinDamp, footAngDamp);
      setD(`arm_${side}`, 1, 1.5);
      setD(`hand_${side}`, 0.8, 1.2);
      setD(`palm_${side}`, 0.8, 1.2);
    }
    for (const key of ['torso','head'] as const) {
      const bi = this.world.body.indexByKey.get(key);
      if (bi === undefined) continue;
      const rb = this.world.body.bodies[bi] as unknown as { setLinearDamping(v:number):void; setAngularDamping(v:number):void };
      rb.setLinearDamping(1.5); rb.setAngularDamping(2);
    }
    {
      const standV2Pre = (globalThis as { __SQC_STAND_V2_ACTIVE?: unknown }).__SQC_STAND_V2_ACTIVE === 1;
      if (!standV2Pre) {
        const a = this.footAnkle.step(this.world);
        if (baseState() !== 'squat') proposeFootPosture(this.world, a, 'lowerCommand.ankleComp');
      }
    }
    const lowerRequested = String(((globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {}).V3_LOWER_CMD ?? '1') === '1';
    let actionUsesLower = false;
    if (this.actions.status.active) {
      if (this.actions.status.id === 'squatDown') actionUsesLower = this.actions.status.phase === '手下蹲';
      else if (this.actions.status.id === 'squatRise') actionUsesLower = true;
      for (const dof of this.actions.poseTargets().keys()) {
        if (/^(hip|knee|foot|ankle)_/.test(this.world.body.dofs[dof]?.name ?? '')) { actionUsesLower = true; break; }
      }
    }
    const upperOnly = this.actions.status.active && !actionUsesLower;
    const singleLegRequested = this.singleLegOn && baseState() === 'stand';
    const walkRequested = this.walkOn && baseState() === 'stand';
    if (this.actions.status.active) this.walkHandoffStand = false;
    const lowerExternal = lowerRequested && baseState() === 'stand' && (!this.actions.status.active || upperOnly || singleLegRequested || walkRequested || this.walkHandoffStand);
    const squatDownMode = this.actions.status.id === 'squatDown' && this.actions.status.phase === '手下蹲';
    const riseHandoff = (globalThis as { __SQC_RISE_HANDOFF?: { t?: number } }).__SQC_RISE_HANDOFF;
    const riseDone = (globalThis as { __SQC_RISE_CMD?: { done?: number } }).__SQC_RISE_CMD?.done === 1;
    // handoff 还是入口；纯蹲下启动时会在 SquatRuntime.start 清空，避免残留污染。
    const autoRiseNow = !!((globalThis as { __SQC_AUTO_RISE?: unknown }).__SQC_AUTO_RISE);
    const riseV2Started = (globalThis as { __SQC_RISE_V2_ACTIVE?: unknown }).__SQC_RISE_V2_ACTIVE === 1;
    let riseV2Active = riseV2Started || ((!!riseHandoff || autoRiseNow) && !riseDone && baseState() === 'squat');
    if (riseV2Active && !riseV2Started) {
      this.world.switchPoseState('stand');
      this.world.drive.resetRestToStand();
      (globalThis as { __SQC_RISE_V2_ACTIVE?: unknown }).__SQC_RISE_V2_ACTIVE = 1;
      this.riseV2Command.reset();
      this.clearSquatOwnedPD();
      riseV2Active = true;
    }
    (globalThis as { __SQC_RISE_ACTIVE?: unknown }).__SQC_RISE_ACTIVE = riseV2Active ? 1 : 0;
    const squatMode = baseState() === 'squat';
    if (riseV2Active) {
      (globalThis as { __SQC_RISE_MODE?: unknown }).__SQC_RISE_MODE = { t: +this.world.clock.toFixed(3), id: this.actions.status.id, base: baseState(), phase: this.actions.status.phase, handoff: (globalThis as { __SQC_RISE_HANDOFF?: { t?: number } }).__SQC_RISE_HANDOFF?.t ?? null };
      this.riseBlend = 1;
    }

    if (squatDownMode && !this.prevSquatDownMode) {
      resetStandRighting(this.world);
      this.squatDownCommand.reset();
      this.clearSquatOwnedPD();
      this.kneeGuard.reset();
      this.setAnkleWide(true);
    } else if (!squatDownMode && this.prevSquatDownMode) {
      this.setAnkleWide(false);
    }
    if (squatMode && !this.prevSquatMode) {
      this.clearSquatOwnedPD();
      this.lowerCommand = this.squatCommand;
    } else if (!squatMode && this.prevSquatMode) {
      // 蹲起开始/结束后进入新一轮站立：清掉上一轮行走交接留下的 handoff 状态/entryQ。
      this.standCommand.reset();
      this.lowerCommand = this.standCommand;
    }
    this.prevSquatDownMode = squatDownMode;
    this.prevSquatRiseMode = riseV2Active;
    this.prevSquatMode = squatMode;
    const commandActive = !bounceActive && (lowerExternal || squatDownMode || squatMode || riseV2Active);
    (globalThis as { __V3_LOWER_CMD?: boolean }).__V3_LOWER_CMD = commandActive;
    if (!commandActive) (globalThis as { __SQC_STAND_V2_ACTIVE?: unknown }).__SQC_STAND_V2_ACTIVE = 0;
    if (commandActive) {
      const cmd = riseV2Active ? this.riseV2Command : squatDownMode ? this.squatDownCommand : squatMode ? this.squatCommand : (walkRequested ? this.walkCommand : singleLegRequested ? this.singleLegCommand : this.lowerCommand);
      const riseV2Owned = cmd === this.riseV2Command;
      const standV2Owned = cmd === this.standCommand;
      const singleLegOwned = cmd === this.singleLegCommand;
      const walkOwned = cmd === this.walkCommand;
      const lowerV2Owned = standV2Owned || riseV2Owned || singleLegOwned || walkOwned;
      // 全阶段统一 Stage0：消费本 tick 开头构建的同一快照。
      const stage0Now = stage0ThisTick;
      (globalThis as { __SQC_STAND_V2_ACTIVE?: unknown }).__SQC_STAND_V2_ACTIVE = lowerV2Owned ? 1 : 0;
      const out = cmd.step({ world: this.world, sensors: this.sensors, dt, upperOnly, setComTarget: (x, z) => this.warner.setComTarget(x, z), supportClean: (side) => supportClean({ sensors: this.sensors, bal: this.warner, body: this.world.body, world: this.world }, side), stage0: stage0Now });
      if (out.qRef && Math.abs(this.combatTorsoTwist) > 1e-4 && (standV2Owned || riseV2Owned)) {
        const add = this.combatTorsoTwist / 3;
        for (const sg of ['spine1', 'spine2', 'spine3'] as const) {
          const di = this.world.body.dofByName(sg, 1);
          if (di >= 0) {
            out.qRef[di] = (out.qRef[di] ?? 0) + add;
            if (out.kp) out.kp[di] = Math.max(out.kp[di] ?? 0, 650);
            if (out.kd) out.kd[di] = Math.max(out.kd[di] ?? 0, 38);
          }
        }
      }
      if (out.delegate) {
        (globalThis as { __V3_LOWER_CMD?: boolean }).__V3_LOWER_CMD = false;
        if (singleLegOwned) {
          // 最后一拍旧保持器仍完整提交；下一拍站立伺服接管并延续 CoP/姿态快照。
          applyLowerBodyPDDirect(this.world, out);
          const snap = (globalThis as { __SQC_STAND_HANDOFF_SNAPSHOT?: { copX?: number; copZ?: number; shareL?: number; shareR?: number } }).__SQC_STAND_HANDOFF_SNAPSHOT;
          this.singleLegOn = false;
          this.singleLegCommand.stop();
          if (this.lowerCommand === this.singleLegCommand) this.lowerCommand = this.standCommand;
          this.standCommand.reset();
          this.standCommand.beginHandoff(snap && Number.isFinite(snap.copX!) && Number.isFinite(snap.copZ!)
            ? { copX: snap.copX!, copZ: snap.copZ!, shareL: snap.shareL, shareR: snap.shareR } : null);
          this.walkHandoffStand = true;
        }
        if (walkOwned) {
          const finalHandoff = (globalThis as { __SQC_WALK_FINAL_HANDOFF?: unknown }).__SQC_WALK_FINAL_HANDOFF === 1;
          if (finalHandoff && out.kp !== undefined && out.kd !== undefined) {
            // The final step owns this frame. Apply its valid support output
            // while keeping lower command ownership so Drive cannot duplicate it.
            (globalThis as { __V3_LOWER_CMD?: boolean }).__V3_LOWER_CMD = true;
            applyLowerBodyPDDirect(this.world, out);
          }
          this.walkOn = false;
          this.singleLegCommand.stop();
          if (this.lowerCommand === this.walkCommand) this.lowerCommand = this.standCommand;
          this.standCommand.reset();
          if (finalHandoff) {
            const snap = (globalThis as { __SQC_STAND_HANDOFF_SNAPSHOT?: { copX?: number; copZ?: number; shareL?: number; shareR?: number } }).__SQC_STAND_HANDOFF_SNAPSHOT;
            this.standCommand.beginHandoff(snap && Number.isFinite(snap.copX!) && Number.isFinite(snap.copZ!)
              ? { copX: snap.copX!, copZ: snap.copZ!, shareL: snap.shareL, shareR: snap.shareR } : null,
              this.walkCommand.usesCycleTable ? 'cycle' : 'walk');
            this.walkHandoffStand = true;
            delete (globalThis as { __SQC_WALK_FINAL_HANDOFF?: unknown }).__SQC_WALK_FINAL_HANDOFF;
          }
        }
      }
      else if (riseV2Active) {
        applyLowerBodyPDDirect(this.world, out);
        this.riseBlend = 1;
      }
      else applyLowerBodyPDDirect(this.world, out);
      if (walkOwned && !out.delegate && this.walkCommand.complete) {
        // 继续保持实际落脚形成的双支撑，允许按钮从同一状态接着走。
        this.walkOn = false;
        this.singleLegOn = true;
        this.lowerCommand = this.singleLegCommand;
      }
      {
        const b = this.world.body;
        const pick = (arr: Float64Array | undefined, n: string): number | null => {
          if (!arr) return null; const i = b.dofByName(n, 2); return i >= 0 ? +arr[i]!.toFixed(2) : null;
        };
        const applied = (n: string): number => { const i = b.dofByName(n, 2); return i >= 0 ? +((this.world.executor.ledger[i]?.applied ?? 0)).toFixed(2) : 0; };
        const cmdOf = (n: string): number => { const i = b.dofByName(n, 2); return i >= 0 ? +((this.world.executor.ledger[i]?.cmd ?? 0)).toFixed(2) : 0; };
        const qOf = (n: string): number => { const i = b.dofByName(n, 2); return i >= 0 ? +(b.dofs[i]!.angle).toFixed(3) : 0; };
        const fl = stage0Now.feet[0]!.sensor, fr = stage0Now.feet[1]!.sensor;
        const rec = {
          t: +this.world.clock.toFixed(3), cmd: cmd.id, mode: out.mode, delegate: out.delegate ? 1 : 0,
          riseMode: riseV2Active ? 1 : 0, downMode: squatDownMode ? 1 : 0, squatMode: squatMode ? 1 : 0,
          handoff: (globalThis as { __SQC_RISE_HANDOFF?: { t?: number } }).__SQC_RISE_HANDOFF?.t ?? null,
          court: (globalThis as { __SQC_COURT_STATE?: { released?: boolean } }).__SQC_COURT_STATE ?? null,
          qRefHipL: pick(out.qRef, 'hip_l'), qRefKneeL: pick(out.qRef, 'knee_l'), qRefFootL: pick(out.qRef, 'foot_l'),
          kpHipL: pick(out.kp, 'hip_l'), kpKneeL: pick(out.kp, 'knee_l'), kpFootL: pick(out.kp, 'foot_l'),
          ffHipL: pick(out.ff, 'hip_l'), ffKneeL: pick(out.ff, 'knee_l'), ffFootL: pick(out.ff, 'foot_l'),
          apHipL: applied('hip_l'), apKneeL: applied('knee_l'), apFootL: applied('foot_l'),
          apHipR: applied('hip_r'), apKneeR: applied('knee_r'), apFootR: applied('foot_r'),
          cmdHipL: cmdOf('hip_l'), cmdKneeL: cmdOf('knee_l'), cmdFootL: cmdOf('foot_l'),
          cmdHipR: cmdOf('hip_r'), cmdKneeR: cmdOf('knee_r'), cmdFootR: cmdOf('foot_r'),
          qHipL: qOf('hip_l'), qKneeL: qOf('knee_l'), qFootL: qOf('foot_l'),
          cL: fl.contact ? 1 : 0, cR: fr.contact ? 1 : 0, fzL: +fl.fzFiltered.toFixed(0), fzR: +fr.fzFiltered.toFixed(0),
        };
        (globalThis as { __SQC_CMD_PD?: unknown }).__SQC_CMD_PD = rec;
        const g = globalThis as unknown as { __SQC_CMD_PD_TRAIL?: Array<typeof rec> };
        const tr = g.__SQC_CMD_PD_TRAIL ?? (g.__SQC_CMD_PD_TRAIL = []);
        tr.push(rec); if (tr.length > 60000) tr.shift();
      }
    }
    if (bounceActive) {
      const out = this.bounce.build(this.world, this.sensors, dt);
      applyLowerBodyPDDirect(this.world, out);
      (globalThis as { __SQC_BOUNCE_OUT?: unknown }).__SQC_BOUNCE_OUT = {
        t: +this.world.clock.toFixed(3), phase: this.bounce.phase, mode: out.mode,
      };
    }
    // ①.05 踝侧向被动刚度：蹲下/蹲姿期间常开（脚抓地后的骨性止挡）
    if (squatDownMode || squatMode) this.applyAnkleLateralPassive(dt);
    else { this.ankleLpInit = false; (globalThis as { __V3_FOOT0_PASSIVE?: boolean }).__V3_FOOT0_PASSIVE = false; }
    // ①.06 膝横向约束：额状面 kneeZ = footZ（v3 虚拟接触层，不写 qRef）
    if (squatDownMode || squatMode) this.kneeGuard.step(this.world, dt);
    // ①.1 只读预测层：CoM/CoP/DCM
    this.prediction.update(this.world, this.sensors, this.perception, dt);
    // 柔性足始终启用：FootPad 是独立抓地层，不随 LowerBodyCommand 开关。
    // ①.2 唯一约束层：关节限位 / 虚拟安全筒
    this.constraints.step(this.world, this.sensors, dt);

    // ② 直控命令（最高优先级：写 Drive 目标 / manual 力矩表）
    this.manual.step(dt);

    // ④ 动作层出提案（动作目标 + 重心轨道）
    //   ★ 2026-10-16 架构：默认 PRI.action(40) < 预测层(60)；手动声明 ACT_OVER_PRED=1 → PRI.actOver(65) 盖预测
    const actPri = String(((globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {}).ACT_OVER_PRED ?? '0') === '1' ? PRI.actOver : PRI.action;
    this.actions.step(dt);
    const progSet = new Set<number>();
    if (this.actions.status.active) {
      for (const [dof, t] of this.actions.poseTargets()) {
        if (this.manual.hasAngle(dof)) continue;      // 直控优先
        // ★ §2.452 用户：还有让腿落地的写手！——pair 驱动的轴（肌肉对上岗）姿态表必须让位，
        //   否则旧姿态目标每帧用 postureTone 覆盖 pair 的保持力。
        if (this.warner.drive.pairCTarget[dof]! > 0) continue;
        const d = this.world.body.dofs[dof]!;
        // ★ pin + 有主动 ff = 主动发力接管（用户定调：主动发力不能有屈膝反射/姿势回写）——
        //   程序姿态关键帧（kp=0→postureTone 默认）让位，否则残留 PD 吃掉主动伸展 ff。
        if (this.manual.isPinned(d.name, d.axis) && Math.abs(this.warner.drive.ffOf(dof)) > 1) continue;
        const lim = Math.max(Math.abs(d.min), Math.abs(d.max), 0.3);
        const kp = t.kp > 0 ? t.kp : this.warner.opt.postureTone * 0.5 * d.tauMax / lim;
        // ★ 2026-10-16 提案制：动作层姿态 → 总线（kind='angle'，PRI.action=40）
        propose({ dof, kind: 'angle', pri: actPri, rad: t.rad, kp, src: 'actions.pose' });
        progSet.add(dof);
      }
      const c = this.actions.comTarget();
      if (c.x !== 0 || c.z !== 0) {
        const t = relToWorldXZ(this.world.body, c);
        this.warner.setComTarget(t.x, t.z);
      }
      // 动作的附着力矩（直控没表态的轴）
      for (const [dof, tau] of this.actions.torqueTargets()) {
        // ★ 2026-10-16 提案制：动作层力矩 → 总线（kind='torque'，PRI.action=40）
        if (this.manual.torqueOf(dof) === 0 && tau !== 0) propose({ dof, kind: 'torque', pri: actPri, tau, src: 'actions.torque' });
      }
    }

    // ⑤ 摔倒预警提案（含反射用法）——先传动作相位（单支撑语义相位驱动，§2.23）
    this.warner.setActionPhase(this.actions.status.active ? this.actions.status.phase : null);
    const prop = this.warner.propose();
    this.lastProposal = prop;

    // ⑥ 反射执行：按预警提案里的 directives（被动工具箱）
    const squatOwnerReflex = squatCommandOwner();
    let sawLean = false, sawPosture = false, sawTrunk = false, sawSupport = false;
    for (const d of prop.reflexDirectives) {
      if (d.id === 'pad') {
        this.pad.enabled = this.padEnabled;   // ★ 激活交给独立层（⑥.5 自主抓地）
      } else if (d.id === 'lean') {
        const p = d.params ?? {};
        // ★ 差动加载力偶（Winter 律=双支撑机制）在单腿动作期间让位（用户定调 2026-10）：
        //   u* 上限 ±0.85×半跨距——单支撑时支撑脚 CoP 必超限 → u* 顶格、载差 u→1.0 天然，
        //   该律满舵 −45 恒定压住支撑外展、还主动把转移往 0.85 封顶拉回（实测拦截转移）。
        if (!lowerExternal && !squatOwnerReflex) { this.lean.applyLateral(p.copZ ?? this.sensors.com[2]!, dt); sawLean = true; }
      } else if (d.id === 'load') {
        const p = d.params ?? {};
        if (!lowerExternal && !squatOwnerReflex) this.lean.applySupportBrace((p.side ?? 0) === 0 ? 'l' : 'r', p.tau ?? 0);
      } else if (d.id === 'posture') {
        // ★ 腰椎 · 轴L（侧向/滚转）执行
        const p = d.params ?? {};
        if (!lowerExternal && !squatOwnerReflex) { this.lean.applyPosture(p.hip ?? 0, p.spine ?? 0, dt); sawPosture = true; }
      } else if (d.id === 'trunk') {
        // ★ 腰椎 · 轴S（矢状/俯仰）执行
        const p = d.params ?? {};
        if (!lowerExternal && !squatOwnerReflex) { this.lean.applyTrunk(p.tau ?? 0, p.fold ?? 0, (p.side ?? 0) as 0 | 1 | 2, dt); sawTrunk = true; }
      } else if (d.id === 'support') {
        const p = d.params ?? {};
        sawSupport = true;
      }
    }
    // 提案缺席 → 限速归零（不硬切）
    if (!sawLean) this.lean.releaseLateral(dt);
    if (!sawPosture) this.lean.releasePosture(dt);
    if (!sawTrunk) this.lean.releaseTrunk(dt);

    // ⑥.5 落地消力（不需要提案的反射弧：自触发、自计算，§3.12）
    //   ★ 动作抑制：播放中 + 0.5s 尾随期让位（主动蹬地/挺腰的力尖峰不是"落地"）
    // ★ §2.447 上落地消力模块已删（用户：什么玩意啊删了吧）——此处无消力更新

    // ⑥.9 躯干链已迁至 trunkClean（supportClean 唯一入口调用；旧 upperBase 已删 2026-10-15）

    // ⑥.5 柔性足独立层（★ 2026-10-16 用户定调："柔性足独立、自主抓地——它的存在目的就是抓地，
    //     不吃动作指令"）。引擎马达通道（arch/mfoot），架构上独立于三层（收不了力矩）。
    //     常态抓地：四向 CoP + 足弓；comTarget 跟随回正力目标。
    const standV2PadSkip = (globalThis as { __SQC_STAND_V2_ACTIVE?: unknown }).__SQC_STAND_V2_ACTIVE === 1;
    if (this.padEnabled && !standV2PadSkip) {
      this.pad.enabled = true;
      this.pad.auto = true;
      this.pad.comTargetX = this.warner.getComTarget().x;
      this.pad.comTargetZ = this.warner.getComTarget().z;
      this.pad.autoKp = this.warner.opt.comKp;
      this.pad.autoKd = this.warner.opt.comKd;
      this.pad.step(dt, this.sensors);
    }
    // ⑦ 平衡基建（重力补偿 + 姿势张力；跳过直控/动作接管/踝）
    //   ★ 2026-10-16 用户："对抗重力的力用关节发力，要走审批，别凭空发力"——移到仲裁前：gcomp 走提案总线（PRI.servo）
    this.warner.contributeBaseline(progSet);

    // ⑥.95 提案总线：逐轴仲裁（高优先级胜）→ 统一施加（唯一出口）
    {
      // ★ 蹲姿写手白名单：只允许 squat 提案进入仲裁。
      //   文档 §112；其它层即使还活着也不能再写蹲姿执行器。
      const squatMode = baseState() === 'squat';
      const SQUAT_WRITERS = new Set([
        'squat.upperBase', 'squat.upperRighting', 'squat.spinePair', 'squat.hip0', 'squat.hip1', 'squat.hip2', 'squat.knee0', 'squat.knee1', 'squat.knee2',
        'squat.footPosture', 'muscle.foot0', 'muscle.foot1', 'muscle.foot2',
        'stage1.hip2', 'stage1.knee2', 'stage1.foot0', 'stage1.foot1', 'stage1.foot2',
        'stage1.upperBase', 'stage1.hold', 'stage1.final', 'stage1.lock', 'stage1.anchor',
        'stage2.upperRighting', 'stage2.spinePair',
      ]);
      // rise 段直接用蹲下伺服的支撑写手；不再是独立 rise Stage1。
      const RISE_SUPPORT_WRITERS = new Set([
        ...SQUAT_WRITERS,
        'supportClean', 'supportClean.arm', 'squat.risePosture',
        'stage1.hip2', 'stage1.knee2', 'stage1.foot0', 'stage1.foot1', 'stage1.foot2',
        'stage1.upperBase', 'stage1.final', 'stage1.lock', 'stage1.anchor', 'stage2.upperRighting', 'stage2.spinePair',
      ]);
      const lowerExternalNow = (globalThis as { __V3_LOWER_CMD?: boolean }).__V3_LOWER_CMD === true;
      const standV2ActiveFlag = (globalThis as { __SQC_STAND_V2_ACTIVE?: unknown }).__SQC_STAND_V2_ACTIVE === 1;
      const activeWriters = standV2ActiveFlag ? null : squatMode ? SQUAT_WRITERS : null;
      (globalThis as { __SQC_CONTROL_BUS?: unknown }).__SQC_CONTROL_BUS = { id: PROPOSAL_BUS_ID, len: PROPOSALS.length, stage1: PROPOSALS.filter((p) => (p.src ?? '').startsWith('stage1.')).length };
      const squatOwnerBus = squatCommandOwner();
      const proposalsRaw = bounceActive ? [] : (activeWriters
        ? PROPOSALS.filter((p) => activeWriters.has(p.src))
        : PROPOSALS).filter((p) => !(standV2ActiveFlag && p.src === 'lowerCommand.ankleComp')).filter((p) => {
          const nm = this.world.body.dofs[p.dof]?.name ?? '';
          if (squatOwnerBus && isSquatOwnedDofName(nm)) {
            const src = p.src ?? '';
            return src.startsWith('squat.') || src.startsWith('stage1.') || src.startsWith('stage2.')
              || src.startsWith('muscle.foot') || src === 'lowerCommand.ankleComp';
          }
          if (standV2ActiveFlag && /^(spine\d*|neck)$/.test(nm) && p.src !== 'actions' && !(p.src ?? '').startsWith('manual')) return false;
          return !lowerExternalNow || !/^(hip|knee|foot|ankle|spine|neck|shoulder)_/.test(nm) || !!p.src?.startsWith('lowerCommand') || !!p.src?.startsWith('stage1.') || !!p.src?.startsWith('stage2.');
        });
      // Rise owner is an explicit per-World mask (session) consumed by Control,
      // Drive and Executor. Do not infer it from handoff/CMD globals; those are
      // sticky and used to keep old squat writers alive one frame behind.
      const riseSession = getRiseSession(this.world);
      const riseOwnedNow = !bounceActive && !!riseSession?.active;
      const traceCtl = (globalThis as { __SQC_TRACE?: Array<Record<string, unknown>> }).__SQC_TRACE ?? ((globalThis as { __SQC_TRACE?: Array<Record<string, unknown>> }).__SQC_TRACE = []);
      const proposals = proposalsRaw.filter((p) => {
        const d = this.world.body.dofs[p.dof];
        if (!d) return true;
        if (!riseOwnedNow || riseSession!.ownedMask[p.dof] !== 1) return true;
        const src = p.src ?? '';
        return src.startsWith('stage1.') || src.startsWith('stage2.');
      });
      // ★ 2026-10-16 antiG（抗重力）：**叠加通道，不参与仲裁**——力矩物理叠加
      const antiG = new Map<number, number>();
      for (const p of proposals) {
        if (p.kind !== 'antiG') continue;
        const d = this.world.body.dofs[p.dof];
        if (squatOwnerBus && d && isSquatOwnedDofName(d.name)) continue;
        antiG.set(p.dof, (antiG.get(p.dof) ?? 0) + (p.tau ?? 0));
      }
      const best = new Map<string, (typeof PROPOSALS)[number]>();
      for (const p of proposals) {
        if (p.kind === 'antiG') continue;
        const k = `${p.dof}|${p.kind}|${p.channel ?? 'default'}`;
        const cur = best.get(k);
        if (!cur || p.pri >= cur.pri) best.set(k, p);
      }
      const list = [...best.values()].sort((a, b) => a.pri - b.pri);
      // 每个 rise-owned 轴恰好一次最终裁决；先裁决，再进入 FrameCommand。
      const riseFinal = riseOwnedNow && riseSession
        ? adjudicateRiseFinal(proposals, riseSession, this.world.clock, this.world.body.dofs, this.world.dt)
        : null;
      const commitList = riseFinal
        ? list.filter((p) => riseSession!.ownedMask[p.dof] !== 1)
        : list;
      if (riseFinal) {
        (globalThis as { __SQC_STAGE1_FINALS?: unknown }).__SQC_STAGE1_FINALS = {
          t: +this.world.clock.toFixed(4),
          valid: riseSession!.stage1ValidThisStep ? 1 : 0,
          phase: riseSession!.phase,
          finals: [...riseFinal.finals.entries()].map(([dof, f]) => ({
            dof, name: this.world.body.dofs[dof]?.name, axis: this.world.body.dofs[dof]?.axis,
            tau: f.tau, src: f.src, present: f.present ? 1 : 0, reasons: f.reasons,
          })),
          missing: riseFinal.missing,
          failed: riseSession!.failedReason,
        };
        for (const [dof, f] of riseFinal.finals) {
          riseSession!.lastFinal[dof] = f.tau;
          riseSession!.lastPresent[dof] = f.present ? 1 : 0;
        }
      }
      traceCtl.push({
        t: +this.world.clock.toFixed(3), stage: 'control',
        raw: proposalsRaw.length, rawStage1: proposalsRaw.filter((p) => (p.src ?? '').startsWith('stage1.')).length,
        filtered: proposals.length, filteredStage1: proposals.filter((p) => (p.src ?? '').startsWith('stage1.')).length,
        list: commitList.length, listStage1: commitList.filter((p) => (p.src ?? '').startsWith('stage1.')).length,
        riseOwned: riseOwnedNow ? 1 : 0,
      });
      if (traceCtl.length > 300) traceCtl.shift();
      {
        const audit: Record<string, string> = {};
        const all: Record<string, string[]> = {};
        for (const p of commitList) {
          const d = this.world.body.dofs[p.dof];
          if (!d) continue;
          if (/^(hip|knee|foot|ankle)_/.test(d.name)) audit[`${d.name}/${d.axis}`] = `${p.kind}:${p.src ?? '?'}`;
        }
        if (riseFinal) {
          for (const [dof, f] of riseFinal.finals) {
            const d = this.world.body.dofs[dof];
            if (!d) continue;
            if (/^(hip|knee|foot|ankle|spine|neck)/.test(d.name)) audit[`${d.name}/${d.axis}`] = `ext:${f.src}`;
          }
        }
        for (const p of proposals) {
          const d = this.world.body.dofs[p.dof];
          if (!d) continue;
          if (!/^(hip|knee|foot|ankle)_/.test(d.name)) continue;
          const key = `${d.name}/${d.axis}`;
          (all[key] ??= []).push(`${p.kind}:${p.channel ?? 'default'}:${p.src ?? '?'}@${p.pri}`);
        }
        (globalThis as { __SQC_FINAL_WRITER?: Record<string, string> }).__SQC_FINAL_WRITER = audit;
        (globalThis as { __SQC_ALL_WRITERS?: Record<string, string[]> }).__SQC_ALL_WRITERS = all;
        {
          const g = globalThis as unknown as { __SQC_FINAL_WRITER_TRAIL?: Array<Record<string, unknown>> };
          const tr = g.__SQC_FINAL_WRITER_TRAIL ?? (g.__SQC_FINAL_WRITER_TRAIL = []);
          tr.push({ t: +this.world.clock.toFixed(3), w: audit, a: all });
          if (tr.length > 60000) tr.shift();
        }
        const ca = (globalThis as {
          __SQC_CMD_AUDIT?: { t: number; items: Record<string, Array<Record<string, unknown>>> };
        }).__SQC_CMD_AUDIT ?? { t: this.world.clock, items: {} };
        if (ca.t !== this.world.clock) { ca.t = this.world.clock; ca.items = {}; }
        for (const p of proposals) {
          const d = this.world.body.dofs[p.dof];
          if (!d || !/^(hip|knee|foot|ankle)_/.test(d.name)) continue;
          const key = `${d.name}/${d.axis}`;
          (ca.items[key] ??= []).push({
            src: p.src, kind: p.kind, channel: p.channel ?? 'default', pri: p.pri,
            rad: p.rad ?? null, tau: p.tau ?? null, kp: p.kp ?? null, kd: p.kd ?? null,
          });
        }
        (globalThis as { __SQC_CMD_AUDIT?: unknown }).__SQC_CMD_AUDIT = ca;
      }
      const frameSkip = new Set<(typeof commitList)[number]>();
      {
        const frame = createFrameCommand(this.world.body.dofs);
        const lowerDofs = new Set<number>();
        const footTasks = (globalThis as { __SQC_FOOT_CONTACT?: Record<string, { gripOk?: boolean }> }).__SQC_FOOT_CONTACT;
        for (let i = 0; i < this.world.body.dofs.length; i++) {
          const d = this.world.body.dofs[i]!;
          if (!/^foot_/.test(d.name)) continue;
          const side = d.name.endsWith('_l') ? 'l' : 'r';
          const task = footTasks?.[side];
          frame.joints[i]!.contact = !!task?.gripOk;
          frame.joints[i]!.locked = task ? !task.gripOk : false;
        }
        advanceStage(frame, 0);
        for (let i = 0; i < this.world.body.dofs.length; i++) {
          const d = this.world.body.dofs[i]!;
          if (/^(hip|knee|foot|ankle)_/.test(d.name)) lowerDofs.add(i);
        }
        for (const p of commitList) {
          const d = this.world.body.dofs[p.dof];
          if (!d || !lowerDofs.has(p.dof)) continue;
          frameSkip.add(p);
          if (p.kind === 'angle' || p.kind === 'pd') {
            patchJoint(frame, p.dof, { qRef: p.rad ?? d.angle, kp: p.kp ?? 0, kd: p.kd ?? 0, hasAngle: true });
            if (p.kind === 'pd') frame.joints[p.dof]!.driveTau += p.tau ?? 0;
          } else if (p.kind === 'ext') {
            const c = frame.joints[p.dof]!;
            if (p.channel === 'passive') c.passive += p.tau ?? 0;
            else if (p.channel === 'external') { c.external += p.tau ?? 0; c.externalCap = Math.max(c.externalCap, p.cap ?? 0); }
            else c.tau += p.tau ?? 0;
          } else if (p.kind === 'torque') frame.joints[p.dof]!.driveTau += p.tau ?? 0;
        }
        for (const [dof, tau] of antiG) {
          if (riseFinal && riseSession!.ownedMask[dof] === 1) continue;
          if (lowerDofs.has(dof) && frame.joints[dof]!.driveTau === 0) frame.joints[dof]!.gravityTau += tau;
        }
        applyFootGripRoll(this.world, frame);
        applyFootGripPitch(this.world, frame);
        auditStage3Commands(this.world, frame);
        applyAssistMagnet(this.world, frame);
        // FinalPD is the last write for owned axes: strip every other channel.
        if (riseFinal) {
          for (const [dof, f] of riseFinal.finals) {
            const d = this.world.body.dofs[dof]!;
            if (!/^(hip|knee|foot|ankle)_/.test(d.name)) continue;
            const c = frame.joints[dof]!;
            c.tau = f.tau;
            c.driveTau = 0;
            c.gravityTau = 0;
            c.muscleTau = 0;
            c.passive = 0;
            c.external = 0;
            c.externalCap = 0;
            c.hasAngle = false;
            c.kp = 0;
            c.kd = 0;
          }
        }
        auditJointCommands(this.world, frame);
        (globalThis as { __SQC_JOINT_AUDIT?: unknown }).__SQC_JOINT_AUDIT = snapshotJointAudit(this.world);
        (globalThis as { __SQC_FRAME_COMMAND?: unknown }).__SQC_FRAME_COMMAND = frame;
        {
          for (const dof of lowerDofs) {
            const c = frame.joints[dof]!;
            const d = this.world.body.dofs[dof]!;
            if (c.hasAngle) this.warner.manual.setAngle(d.name, d.axis, c.qRef, c.kp, c.kd);
            if (Math.abs(c.tau + c.muscleTau) > 1e-9) this.world.executor.addTorque(dof, c.tau + c.muscleTau);
            if (Math.abs(c.passive) > 1e-9) this.world.executor.addPassiveTorque(dof, c.passive);
            if (Math.abs(c.external) > 1e-9) this.world.executor.addExternalTorque(dof, c.external, c.externalCap);
            if (Math.abs(c.driveTau + c.gravityTau) > 1e-9) this.warner.drive.setTorque(dof, c.driveTau + c.gravityTau);
          }
          if (riseFinal) {
            for (const [dof, f] of riseFinal.finals) {
              const d = this.world.body.dofs[dof]!;
              if (/^(hip|knee|foot|ankle)_/.test(d.name)) continue;
              if (Math.abs(f.tau) > 1e-9) this.world.executor.addTorque(dof, f.tau);
            }
          }
        }
      }
      const tqCovered = new Set<number>();
      // ★ 写手深挖（WR_DBG=1）：手臂每帧所有提案（含被淘汰的）
      if (String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.WR_DBG ?? '0') === '1') {
        const g9 = globalThis as { __wrN?: number };
        if (g9.__wrN === undefined) g9.__wrN = 0;
        g9.__wrN++;
        if (g9.__wrN % 12 === 0 && g9.__wrN < 2000) {
          const srcSet = new Map<string, string>();
          for (const p of proposals) {
            const d = this.world.body.dofs[p.dof];
            if (!d) continue;
            const key = `${p.kind}:${p.src ?? '?'}`;
            if (!srcSet.has(key)) srcSet.set(key, `${key}(例:${d.name}/${d.axis} tau=${(p.tau ?? 0).toFixed(0)})`);
          }
          if (srcSet.size) console.log(`WRALL ${[...srcSet.values()].join(' | ')}`);
        }
      }
      for (const p of commitList) {
        if (frameSkip.has(p)) continue;
        if (p.kind === 'pair') this.world.executor.commandPair(p.dof, (p.c ?? 0) * Math.max(0, Math.min(1, this.warner.drive.outputScale)), p.rad ?? 0, (p.tau ?? 0) * Math.max(0, Math.min(1, this.warner.drive.outputScale)));
        else if (p.kind === 'angle') {
          const d = this.world.body.dofs[p.dof];
          if (d) this.warner.manual.setAngle(d.name, d.axis, p.rad ?? 0, p.kp, p.kd);
        } else if (p.kind === 'clear') {
          const d = this.world.body.dofs[p.dof];
          if (d) this.warner.manual.clearAngle(d.name, d.axis);
        } else if (p.kind === 'motor') {
          (this.world.body as unknown as { setEngineMotorTarget(di: number, tgt: number, kp: number, kd: number): void })
            .setEngineMotorTarget(p.dof, p.rad ?? 0, p.kp ?? 800, p.kd ?? 60);
        } else if (p.kind === 'ext') {
          // ★ 被动/外力通道单独记账：不占 active cmd，也不受肌肉 τmax 饱和
          if (p.channel === 'passive') this.world.executor.addPassiveTorque(p.dof, p.tau ?? 0);
          else if (p.channel === 'external') this.world.executor.addExternalTorque(p.dof, p.tau ?? 0, p.cap ?? 0);
          else this.world.executor.addTorque(p.dof, p.tau ?? 0);
        } else {
          tqCovered.add(p.dof);
          this.warner.drive.setTorque(p.dof, (p.tau ?? 0) + (antiG.get(p.dof) ?? 0));
        }
      }
      for (const [dof, tau] of antiG) {
        if (/^(hip|knee|foot|ankle)_/.test(this.world.body.dofs[dof]?.name ?? '')) continue;
        if (!tqCovered.has(dof) && Math.abs(tau) > 1e-9) this.warner.drive.setTorque(dof, tau);
      }
      PROPOSALS.length = 0;
    }
  }
}
