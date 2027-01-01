// ============================================================
// main —— v2 入口：wasm → World（执行层）→ ControlModule（控制模块）→ Viewer
// ============================================================
// 控制模块只做四件事：收命令 / 整合两提案 / 反射 / 写关节（唯一写手）。
// 按钮 → 动作层（独立系统，出提案）；执行时伺服层默默工作（控制模块每拍照跑）。

import * as THREE from 'three';   // ★ 姿势预览绘制
import { initRapierWasm } from './core/rapierWasm';
import { World, DEFAULT_WORLD_OPTIONS } from './core/world';
import { ControlModule } from './core/control';
import { setBaseState, baseState, baseParams, resetBaseTable } from './core/servo/baseTable';
import { WEB_DEFAULTS } from './core/webDefaults';
import { upperOff, setUpperOff, setRigidUpper, rigidUpperOn, freezeUpperStep, lastRescueDbg } from './core/servo/rescue';   // ★ §2.669-671 上身力开关 + 刚体上身 + 方向力矩 UI
import type { CourtState } from './core/court';
import { squatFrame } from './core/servo/squat';
import { estimateHipLevel } from './core/servo/squatHipLevel';
import { supportClean } from './core/servo/supportClean';
import { resetFootSensor } from './core/servo/footContact';   // ★ 回正力写手：每帧双腿（正常站立也走它）   // ★ 法庭网页实装（与探针 _tmp-hold10 同流程）
import { measureJointLoads } from './core/servo/fullInverseDynamics';
import { Viewer } from './render/viewer';
import { SquatRuntime } from './core/squatRuntime';
import { DashRuntime } from './core/dashRuntime';
import { createDashWall, type DashWall } from './core/dashWall';
import { createDashBullet, type DashBullet } from './core/dashBullet';
import { ReassembleRuntime, type ReassembleOptions } from './core/reassembleRuntime';
import type { LimbEntity } from './core/combat/limbEntities';
import { ARM_BODY_KEYS, restVisualQuatOf, invQuatOf } from './core/skeleton';
import { SummonRuntime, type SummonKind } from './core/summonRuntime';
import { applyHandPose, applyArmPose, BOMB_RADIUS, palmPoint, propAnchor, guardPose, holdPose, reachPose, relaxedPose, mixPose, pose, type ArmPose } from './core/combat/handPoses';
import { ATTACK_SPECS, HAIMAO_RANGE, type RangedKind, CombatArena, type AttackKind, type AttackSpec, type CombatWeapon } from './core/combat/combatArena';
import { CombatDirector } from './core/combat/combatDirector';
import { combatArmPoses, combatTorsoPose } from './core/combat/combatArmPoses';
import { resetJumpHome } from './core/squatStance';
import { supportCleanReset } from './core/servo/supportClean';
import { resetRescueState } from './core/servo/rescue';
import { WalkDisturbanceDirector } from './core/walkServo/walkDisturbance';
import { worldAngles } from './core/singleLegServo/singleLegFootPath';
import { ChunkTerrain, CHUNK_PRESETS, WATER_LEVEL } from './core/terrain/terrainChunks';
import { TILES } from './core/terrain/tileDefs';
import { planRoute, type MoveAction, type RouteOptions, type RoutePlan } from './core/movement/routePlanner';
import { buildChunkTerrainView } from './render/terrainChunkView';
import { RoamingPlayer } from './core/movement/roamingPlayer';
import { RoamingPlayerView } from './render/roamingPlayerView';
import { ChaseDirector } from './core/chase/chaseDirector';
import { HaimaoPilot } from './core/chase/haimaoPilot';
import { cycleWalk, lookupArcSegment } from './core/walkServo/arcSegmentTable';
import type { WalkCycleResult } from './core/walkServo/walkCycle';
import type { WalkState } from './core/walkServo/walkCommand';
import { randomWalkStream, singleArcCheck, walkPace, type WalkCheck } from './walkCheck';
import { seededRandom } from './seededRandom';
import type { ChaseInput } from './core/chase/chaseTypes';
import type { PilotHost } from './core/chase/haimaoPilot';
import type { Stage0State } from './core/servo/pipelineTypes';
import { standingReady } from './core/standServo/standingReady';
import { GroundSupport, canStand, needsJump, pointAt, groundAt, recoveryPoint, heading, wrapYaw } from './core/chase/groundSupport';
import { Flight } from './core/chase/flight';
import { DashAttack } from './core/chase/dashAttack';
import { SkillCooldowns } from './core/chase/skills';
import { keepSwordMoving, preferredRanged } from './core/chase/ranged';
import { DASH } from './core/chase/dashMotion';
import { ChaseWarning } from './render/chaseWarning';
import { FrameClock } from './frameClock';
import { ActionWatchdog } from './core/chase/actionWatchdog';
import { ChasePath } from './render/chasePath';

const q = new URLSearchParams(location.search);
const GRAV_OFF = q.get('grav') === 'off';
const DRIVE_OFF = q.get('drive') === 'off';
// 地形与巡游种子独立。未指定 terrainSeed（兼容 tseed）时每局随机生成地形。
const terrainSeedQ = q.get('terrainSeed') ?? q.get('tseed');
// 海猫本体保持原样（1.8m / 70kg / 原伺服与力矩）；对他而言“世界等比缩小 3 倍”。
// 世界缩放因子统一进地形/导航/渲染坐标系：chunk 60→20m、地块 4→1.333m、高度与距离同步 ×1/3。
const HAIMAO_WORLD_SCALE = 1 / 3;
const terrainScaleQ = Number(q.get('worldScale'));
const TERRAIN_WORLD_SCALE = Number.isFinite(terrainScaleQ) && terrainScaleQ > 0.02 ? terrainScaleQ : HAIMAO_WORLD_SCALE;
const TERRAIN_SEED_EXPLICIT = terrainSeedQ !== null && terrainSeedQ.trim() !== '' && Number.isFinite(Number(terrainSeedQ));
const TERRAIN_SEED_INIT = TERRAIN_SEED_EXPLICIT ? Math.floor(Number(terrainSeedQ)) : Math.floor(Math.random() * 1_000_000_000);

// ★ 2026-10-16 浏览器 env shim（用户："无变化啊"——网页是浏览器，process.env 不存在，
//   之前所有 TR_*/SC_*/TENSION_* 环境变量在网页全部无效、一直用代码默认值！）
//   用法：URL 参数 ?TR_B0_LAT=300 或控制台 globalThis.__ENV.TR_B0_LAT=300（实时生效）
const __ENV: Record<string, string> = Object.fromEntries(q.entries());
// ★ 默认：被动刚度 + 托髋支柱（URL 参数可覆盖）
const __DEFAULTS: Record<string, string> = WEB_DEFAULTS;;
for (const k of Object.keys(__DEFAULTS)) if (__ENV[k] === undefined) __ENV[k] = __DEFAULTS[k]!;
// v3：网页默认开辅助回正；URL ?V3_AR_MODE=monitor 可退回只监控
if (__ENV.V3_AR_MODE === undefined) __ENV.V3_AR_MODE = 'assist';
(globalThis as Record<string, unknown>).__ENV = __ENV;
console.log(`[V3_AR] mode=${__ENV.V3_AR_MODE} root=${__ENV.V3_AR_ROOT ?? 'on'}`);
(globalThis as Record<string, unknown>).process ??= { env: __ENV };
(globalThis as { __IK_DBG?: boolean }).__IK_DBG = String(__ENV.SQC_IK_DBG ?? '1') !== '0';

async function boot(): Promise<void> {
  const status = document.getElementById('boot');
  const setStatus = (s: string) => { if (status) status.textContent = s; };

  setStatus('加载 rapier wasm…');
  await initRapierWasm();

  // ★ 2026-10-15 用户："这个回读是不是没种子"——?seed=N 固定随机（预历史可复现；与实验室 mulberry32(N*100+1) 同款）
  const seedQ = q.get('seed');
  const fixedSeed = seedQ !== null && Number.isFinite(Number(seedQ)) ? Math.trunc(Number(seedQ)) : null;
  let currentSeed: number | null = fixedSeed;
  const setSeededRandom = (seed: number): void => {
    Math.random = seededRandom(seed);
    currentSeed = seed;
    (globalThis as { __SQC_WEB_SEED?: number }).__SQC_WEB_SEED = seed;
  };
  const nextRandomSeed = (): number => {
    try {
      const a = new Uint32Array(1);
      crypto.getRandomValues(a);
      return 1000 + (a[0]! % 9000);
    } catch {
      return 1000 + Math.floor(Math.random() * 9000);
    }
  };
  const beginSeed = (action: string): number => {
    const seed = fixedSeed !== null ? fixedSeed : nextRandomSeed();
    setSeededRandom(seed);
    console.log(`[SQC_SEED] ${seed} (${action})`);
    return seed;
  };
  if (fixedSeed !== null) setSeededRandom(fixedSeed);

  setStatus('装配骨架 / 串联铰链 / 执行器…');
  const makeSim = (): { sim: World; control: ControlModule } => {
    const nextSim = new World({ ...DEFAULT_WORLD_OPTIONS, gravityY: GRAV_OFF ? 0 : -9.81 });
    const nextControl = new ControlModule(nextSim, { postureTone: 8 });
    nextControl.actions.idleEnabled = false;
    nextSim.controller = nextControl;
    nextSim.reset();
    return { sim: nextSim, control: nextControl };
  };
  let { sim, control } = makeSim();
  const appDisturbance = new WalkDisturbanceDirector();
  const attachAppDisturbanceHook = (target: World): void => {
    target.externalStepHook = (w, dt) => appDisturbance.step(w, dt);
  };
  attachAppDisturbanceHook(sim);
  (globalThis as { __SQC_RISE_WORLD?: unknown }).__SQC_RISE_WORLD = sim;
  const DT = sim.dt;

  setStatus('控制模块…');
  let upperGravityZero = false;
  const setUpperGravityZero = (on: boolean): void => {
    upperGravityZero = on;
    const keys = ['torso', 'spine1', 'spine2', 'spine3', 'spine4', 'neck', 'head', ...ARM_BODY_KEYS];
    for (const k of keys) {
      const i = sim.body.indexByKey.get(k);
      if (i !== undefined) sim.body.bodies[i]!.setGravityScale(on ? 0 : 1, true);
    }
    let low = 0, total = 0;
    for (const b of sim.sk.bodies) {
      total += b.mass;
      if (/^(thigh|shin|foot|arch|mfoot)_/.test(b.key)) low += b.mass;
    }
    __ENV.SQC_PAIR_SCALE = on ? (low / Math.max(1e-6, total)).toFixed(3) : '0.95';
    __ENV.SQC_LOCK_HIP = on ? '0' : '1';
    __ENV.SQC_LAT_LOCK_HIP_DEG = on ? '0' : '1.5';
    __ENV.SQC_NB_LOAD_BALANCE = on ? '1' : '0';
    console.log(`[NO_UPPER] upper gravityScale=${on ? 0 : 1} pairScale=${__ENV.SQC_PAIR_SCALE}`);
  };
  control.actions.idleEnabled = false;   // 行走优先：空闲随机微动会在起步前留下 COM/肢体残差，干扰支撑脚抓地
  (globalThis as { __PRED_OFF_RT?: boolean }).__PRED_OFF_RT = true;   // ★ 2026-10-16 用户："让反射默认关吧"（预测层默认暂停；按钮可开）
  sim.controller = control;
  sim.reset();
  (globalThis as { __SQC_START_SLS?: unknown }).__SQC_START_SLS = (side: 'l' | 'r' = 'r'): boolean => {
    control.actions.abort();
    control.actions.idleEnabled = false;
    return control.startSingleLeg(side === 'l' ? 'l' : 'r');
  };
  (globalThis as { __SQC_STOP_SLS?: unknown }).__SQC_STOP_SLS = (): void => control.stopSingleLeg();
  (globalThis as { __SQC_START_WALK?: unknown }).__SQC_START_WALK = (side: 'l' | 'r' = 'r'): boolean => {
    control.actions.abort();
    control.actions.idleEnabled = false;
    return control.startWalk(side === 'l' ? 'l' : 'r');
  };
  (globalThis as { __SQC_STOP_WALK?: unknown }).__SQC_STOP_WALK = stopWalking;
  (globalThis as { __SQC_STAND_TURN?: unknown }).__SQC_STAND_TURN = (
    hipYawDeg = 40, duration = 2.0, ankleYawShare = 0.15, ankleRollComp = 0.5,
  ): boolean => {
    control.actions.abort();
    control.actions.idleEnabled = false;
    return control.startStandTurn({
      hipYaw: hipYawDeg * Math.PI / 180,
      duration, ankleYawShare, ankleRollComp,
    });
  };
  (globalThis as { __SQC_START_WALK_CYCLE?: unknown }).__SQC_START_WALK_CYCLE = (side: 'l' | 'r' = 'r'): boolean => {
    control.actions.abort();
    control.actions.idleEnabled = false;
    return control.startWalk(side === 'l' ? 'l' : 'r', true);
  };
  const startTurn = (
    mode: 'in-place' | 'arc' = 'in-place',
    dir: 'ccw' | 'cw' = 'ccw',
    opts?: { radius?: number; forwardSpeed?: number; maxStepYaw?: number; targetYaw?: number; stance?: 'l' | 'r' },
  ): boolean => {
    control.actions.abort();
    control.actions.idleEnabled = false;
    // worldAngles yaw 正方向把 +x 转向 -z（右/顺时针）；CCW 左转为负 yaw 增量。
    const headingDelta = opts?.targetYaw ?? (dir === 'ccw' ? -2 * Math.PI : 2 * Math.PI);
    const turn = {
      mode: mode === 'arc' ? 'arc' as const : 'in-place' as const,
      headingDelta,
      radius: opts?.radius,
      forwardSpeed: opts?.forwardSpeed,
      maxStepYaw: opts?.maxStepYaw,
    };
    // step-turn：首摆脚 = 转向同侧（CCW→左，CW→右）；FastWalkEngine 的 side 是初始支撑脚。
    const stance = opts?.stance ?? (dir === 'ccw' ? 'r' : 'l');
    const targetSpeed = turn.mode === 'arc' ? (opts?.forwardSpeed ?? 0.16) : 0;
    return control.startWalk(stance, true, { targetSpeed, stage2: true, app: true, turn });
  };
  (globalThis as { __SQC_START_TURN?: unknown }).__SQC_START_TURN = startTurn;
  (globalThis as { __SQC_START_REASSEMBLE?: unknown }).__SQC_START_REASSEMBLE = (): boolean => { if (!reassembleButton) return false; void act('reassemble', reassembleButton); return true; };
  (globalThis as { __SQC_MAIN_READY?: unknown }).__SQC_MAIN_READY = { t: performance.now(), reset: true };
  let court: CourtState | null = null;
  let squatRt: SquatRuntime | null = null;

  const support = new GroundSupport();
  const cooldowns = new SkillCooldowns();
  let nextRanged: RangedKind = 'swordWave';
  const watchdog = new ActionWatchdog();
  let jumpFlight: Flight | null = null;
  function clearJumpFlight(): void {
    jumpFlight?.dispose();
    jumpFlight = null;
  }
  let dashRt: DashRuntime | DashAttack | null = null;
  let dashWall: DashWall | null = null;
  let dashWallMesh: THREE.Group | null = null;
  let dashBullet: DashBullet | null = null;
  let dashBulletMesh: THREE.Mesh | null = null;
  let dashBulletAt = -1;
  let dashEnded = false;
  let dashCleanup: (() => void) | null = null;
  let armorRt: ReassembleRuntime | null = null;
  type ArmorFragment = {
    entity: LimbEntity;
    mesh: THREE.Mesh;
    snapPos: THREE.Vector3;
    snapQuat: THREE.Quaternion;
    scatterPos: THREE.Vector3;
    scatterQuat: THREE.Quaternion;
  };
  let armorFragments: ArmorFragment[] = [];
  let armorRevealed = false;
  let fallDownT = 0;
  let summonRt: SummonRuntime | null = null;
  type HeldProp = { kind: SummonKind; hand: 'l' | 'r'; group: THREE.Group };
  let heldProp: HeldProp | null = null;
  let bombAim = 0;
  let combatAttackHand: 'l' | 'r' = 'r';
  let wavesWithSword = 0;
  let stepsWithSword = 0;
  let stepsAtWaveEnd = 0;
  let stepsAfterBomb: number | null = null;
  let combatArena: CombatArena | null = null;
  let combatDirector: CombatDirector | null = null;
  let combatHudLine = '';
  let combatApproachActive = false;
  type SquatReqName = 'squat' | 'squatdown' | 'jump';
  let pendingSquat: SquatReqName | null = null;
  let pendingSquatBtn: HTMLButtonElement | null = null;
  let pendingSquatReadyT = -1;
  let pendingJumpAfterCurrent = false;
  let queuedJumpAt = -1;
  let activeSquatName: SquatReqName | null = null;
  let jumpAwaitStand = false;
  let jumpStandReadyAt = -1;
  const probeOn = __ENV.SQC_BROWSER_PROBE === '1';
  const probeFrames: Array<Record<string, number | string>> = [];
  if (probeOn) {
    (globalThis as { __SQC_PROBE?: { frames: Array<Record<string, number | string>>; clear: () => void; readonly viewer: Viewer } }).__SQC_PROBE = {
      frames: probeFrames,
      get viewer() { return viewer; },
      clear: () => { probeFrames.length = 0; },
    };
  }
  const probeStep = (): void => {
    if (!probeOn) return;
    const riseDbg = (globalThis as { __SQC_RISE_CMD?: { t?: number; done?: number } }).__SQC_RISE_CMD;
    const liveCourt = !!court && court.released;
    if (!liveCourt && !riseDbg) return;
    const probeT = liveCourt ? court!.t : (riseDbg?.t ?? 0);
    const probeFall = liveCourt ? court!.fall : -1;
    const b = sim.body as unknown as {
      dofByName(n: string, a: number): number;
      dofs: Array<{ name: string; angle: number; vel: number; anchorWorld: Float64Array }>;
      footNormalForce(s: 'l' | 'r', dt: number): number;
    };
    const led = sim.executor.ledger;
    const idx = (n: string, a: number): number => b.dofByName(n, a);
    const ap = (n: string, a: number): number => { const i = idx(n, a); return i >= 0 ? (led[i]?.applied ?? 0) : 0; };
    const wr = (n: string, a: number): number => { const i = idx(n, a); return i >= 0 ? (led[i]?.writes ?? 0) : 0; };
    const an = (n: string, a: number): number => { const i = idx(n, a); return i >= 0 ? (b.dofs[i]?.angle ?? 0) : 0; };
    const hx = (n: string): number => { const i = idx(n, 2); return i >= 0 ? (b.dofs[i]?.anchorWorld[0] ?? 0) : 0; };
    const hy = (n: string): number => { const i = idx(n, 2); return i >= 0 ? (b.dofs[i]?.anchorWorld[1] ?? 0) : 0; };
    const hz = (n: string): number => { const i = idx(n, 2); return i >= 0 ? (b.dofs[i]?.anchorWorld[2] ?? 0) : 0; };
    const hipTarget = (globalThis as { __SQC_HIP_TARGET_TRACK?: Record<'l' | 'r', { x: number; y: number; z: number }> }).__SQC_HIP_TARGET_TRACK;
    const hipLX = hx('hip_l'), hipLY = hy('hip_l'), hipLZ = hz('hip_l');
    const hipRX = hx('hip_r'), hipRY = hy('hip_r'), hipRZ = hz('hip_r');
    const hipSep = hipLZ - hipRZ;
    const pelvisX = 0.5 * (hipLX + hipRX);
    const pelvisY = 0.5 * (hipLY + hipRY);
    const pelvisZ = 0.5 * (hipLZ + hipRZ);
    const tgtHipL = hipTarget?.l;
    const tgtHipR = hipTarget?.r;
    const pelvisTargetX = tgtHipL && tgtHipR ? 0.5 * (tgtHipL.x + tgtHipR.x) : 0;
    const pelvisTargetY = tgtHipL && tgtHipR ? 0.5 * (tgtHipL.y + tgtHipR.y) : 0;
    const pelvisTargetZ = tgtHipL && tgtHipR ? 0.5 * (tgtHipL.z + tgtHipR.z) : 0;
    const hipTargetSep = tgtHipL && tgtHipR ? tgtHipL.z - tgtHipR.z : 0;
    const dbg = (globalThis as { __SQC_KNEE_FOOT_DBG?: Record<string, Record<string, number>> }).__SQC_KNEE_FOOT_DBG?.l ?? {};
    const dbgR = (globalThis as { __SQC_KNEE_FOOT_DBG?: Record<string, Record<string, number>> }).__SQC_KNEE_FOOT_DBG?.r ?? {};
    const fzb = (globalThis as { __FZ_BUDGET?: { fzLTarget?: number; fzRTarget?: number; valid?: boolean } }).__FZ_BUDGET ?? {};
    const macc = (globalThis as { __MOTION_ACC?: Record<string, number>; __ACC_OBS?: Record<string, number> }).__MOTION_ACC ?? {};
    const accObs = (globalThis as { __ACC_OBS?: Record<string, number> }).__ACC_OBS ?? {};
    const limbAcc = (globalThis as { __LIMB_ACC?: Record<string, number> }).__LIMB_ACC ?? {};
    const jekf = (globalThis as { __JOINT_EKF?: Record<string, number> }).__JOINT_EKF ?? {};
    const legId = (globalThis as { __LEG_ID?: Record<string, Record<string, number>> }).__LEG_ID?.l ?? {};
    const sqp = (globalThis as { __SQC_SUPPORT_QP?: Record<string, number> }).__SQC_SUPPORT_QP ?? {};
    const loads = measureJointLoads(sim as unknown as Parameters<typeof measureJointLoads>[0]);
    const loadHip = loads.find((x) => x.name === 'hip_l');
    const loadKnee = loads.find((x) => x.name === 'knee_l');
    const loadAnkle = loads.find((x) => x.name === 'foot_l');
    const body = sim.body as unknown as {
      indexByKey: Map<string, number>;
      bodies: Array<{ translation(): { x: number; y: number; z: number }; rotation(): { x: number; y: number; z: number; w: number } }>;
    };
    const fbi = body.indexByKey.get('foot_l');
    const sbi = body.indexByKey.get('shin_l');
    const footBody = fbi !== undefined ? body.bodies[fbi]! : null;
    const shinBody = sbi !== undefined ? body.bodies[sbi]! : null;
    const fp = footBody?.translation();
    const fq = footBody?.rotation();
    const fv = (footBody as unknown as { linvel?: () => { x: number; y: number; z: number } } | null)?.linvel?.();
    const sq = shinBody?.rotation();
    const footTgt = control.footAnkle.world.pose.get('l');
    const tilt = (q: { x: number; y: number; z: number; w: number } | undefined): [number, number] => {
      if (!q) return [0, 0];
      const ux = 2 * (q.x * q.y - q.w * q.z);
      const uy = 1 - 2 * (q.x * q.x + q.z * q.z);
      const uz = 2 * (q.w * q.x + q.y * q.z);
      return [Math.atan2(ux, uy) * 57.29578, Math.atan2(uz, Math.hypot(ux, uy)) * 57.29578];
    };
    const [footPitch, footRoll] = tilt(fq);
    const [shankPitch, shankRoll] = tilt(sq);
    const [footTargetPitch, footTargetRoll] = tilt(footTgt?.q);
    const frameCmd = (globalThis as { __SQC_FRAME_COMMAND?: { stage: number; joints: Array<{ qRef: number; kp: number; kd: number; tau: number; muscleTau: number; passive: number; external: number; driveTau: number; gravityTau: number; contact?: boolean; locked?: boolean }> } }).__SQC_FRAME_COMMAND;
    const foot2Frame = frameCmd ? frameCmd.joints[b.dofByName('foot_l', 2)] : undefined;
    const hip2Frame = frameCmd ? frameCmd.joints[b.dofByName('hip_l', 2)] : undefined;
    const knee2Frame = frameCmd ? frameCmd.joints[b.dofByName('knee_l', 2)] : undefined;
    const s0p = (globalThis as { __SQC_STAGE0?: any }).__SQC_STAGE0;
    const planP = (globalThis as { __SQC_FOOT_LOAD_PLAN?: any }).__SQC_FOOT_LOAD_PLAN;
    const rightP = (globalThis as { __SQC_FOOT_RIGHTING?: any }).__SQC_FOOT_RIGHTING;
    const apdP = (globalThis as { __SQC_ANKLE_PD?: any }).__SQC_ANKLE_PD;
    const budgetP = (globalThis as { __SQC_ANKLE_BUDGET?: any }).__SQC_ANKLE_BUDGET;
    probeFrames.push({
      stage0: JSON.stringify((globalThis as { __SQC_STAGE0?: unknown }).__SQC_STAGE0 ?? null),
      stage2: JSON.stringify((globalThis as { __SQC_STAGE2_STATE?: unknown }).__SQC_STAGE2_STATE ?? null),
      stage2Auth: JSON.stringify((globalThis as { __SQC_STAGE2_AUTHORITY?: unknown }).__SQC_STAGE2_AUTHORITY ?? null),
      stage2Posture: JSON.stringify((globalThis as { __SQC_STAGE2_POSTURE?: unknown }).__SQC_STAGE2_POSTURE ?? null),
      stage2Gains: JSON.stringify((globalThis as { __SQC_STAGE2_GAINS?: unknown }).__SQC_STAGE2_GAINS ?? null),
      stage2Feas: JSON.stringify((globalThis as { __SQC_STAGE2_FEAS?: unknown }).__SQC_STAGE2_FEAS ?? null),
      supportBudget: JSON.stringify((globalThis as { __SQC_SUPPORT_BUDGET?: unknown }).__SQC_SUPPORT_BUDGET ?? null),
      stage3Gate: JSON.stringify((globalThis as { __SQC_STAGE3_GATE?: unknown }).__SQC_STAGE3_GATE ?? null),
      stage3Audit: JSON.stringify((globalThis as { __SQC_STAGE3_AUDIT?: unknown }).__SQC_STAGE3_AUDIT ?? null),
      humanPosture: JSON.stringify((globalThis as { __SQC_HUMAN_POSTURE?: unknown }).__SQC_HUMAN_POSTURE ?? null),
      postureAuthority: JSON.stringify((globalThis as { __SQC_POSTURE_AUTHORITY?: unknown }).__SQC_POSTURE_AUTHORITY ?? null),
      stage2Damping: JSON.stringify((globalThis as { __SQC_STAGE2_DAMPING?: unknown }).__SQC_STAGE2_DAMPING ?? null),
      jointDirection: JSON.stringify((globalThis as { __SQC_JOINT_DIRECTION?: unknown }).__SQC_JOINT_DIRECTION ?? null),
      assistMagnet: JSON.stringify((globalThis as { __SQC_ASSIST_MAGNET?: unknown }).__SQC_ASSIST_MAGNET ?? null),
      lateralHold: JSON.stringify((globalThis as { __SQC_LATERAL_HOLD?: unknown }).__SQC_LATERAL_HOLD ?? null),
      footGripRoll: JSON.stringify((globalThis as { __SQC_FOOT_GRIP_ROLL?: unknown }).__SQC_FOOT_GRIP_ROLL ?? null),
      jointAudit: JSON.stringify((globalThis as { __SQC_JOINT_AUDIT?: unknown }).__SQC_JOINT_AUDIT ?? null),
      frameStage: frameCmd?.stage ?? -1,
      frameFoot2QRef: foot2Frame?.qRef ?? 0,
      frameFoot2Kp: foot2Frame?.kp ?? 0,
      frameFoot2Kd: foot2Frame?.kd ?? 0,
      frameFoot2Tau: foot2Frame?.tau ?? 0,
      frameFoot2TauR: (frameCmd ? frameCmd.joints[b.dofByName('foot_r', 2)] : undefined)?.tau ?? 0,
      frameHip2Tau: hip2Frame?.tau ?? 0,
      frameKnee2Tau: knee2Frame?.tau ?? 0,
      hip2ExecCmd: idx('hip_l', 2) >= 0 ? led[idx('hip_l', 2)]?.cmd ?? 0 : 0,
      knee2ExecCmd: idx('knee_l', 2) >= 0 ? led[idx('knee_l', 2)]?.cmd ?? 0 : 0,
      hip2Limit: idx('hip_l', 2) >= 0 ? led[idx('hip_l', 2)]?.limit ?? 0 : 0,
      knee2Limit: idx('knee_l', 2) >= 0 ? led[idx('knee_l', 2)]?.limit ?? 0 : 0,
      hip2Pair: idx('hip_l', 2) >= 0 ? led[idx('hip_l', 2)]?.pair ?? 0 : 0,
      knee2Pair: idx('knee_l', 2) >= 0 ? led[idx('knee_l', 2)]?.pair ?? 0 : 0,
      frameHip2Total: hip2Frame ? hip2Frame.tau + hip2Frame.muscleTau + hip2Frame.passive + hip2Frame.external + hip2Frame.driveTau + hip2Frame.gravityTau + hip2Frame.kp * (hip2Frame.qRef - (b.dofs[b.dofByName('hip_l', 2)]?.angle ?? 0)) - hip2Frame.kd * (b.dofs[b.dofByName('hip_l', 2)]?.vel ?? 0) : 0,
      frameKnee2Total: knee2Frame ? knee2Frame.tau + knee2Frame.muscleTau + knee2Frame.passive + knee2Frame.external + knee2Frame.driveTau + knee2Frame.gravityTau + knee2Frame.kp * (knee2Frame.qRef - (b.dofs[b.dofByName('knee_l', 2)]?.angle ?? 0)) - knee2Frame.kd * (b.dofs[b.dofByName('knee_l', 2)]?.vel ?? 0) : 0,
      frameLowerJson: frameCmd ? JSON.stringify(frameCmd.joints.map((c, i) => ({ dof: i, name: b.dofs[i]?.name ?? '', qRef: c.qRef, kp: c.kp, kd: c.kd, tau: c.tau, passive: c.passive, external: c.external, driveTau: c.driveTau, gravityTau: c.gravityTau, muscleTau: c.muscleTau, contact: c.contact, locked: c.locked })).filter((c) => /^(hip|knee|foot|ankle)_/.test(c.name))) : '',
      tsidFeasible: (globalThis as { __SQC_FULL_TSID?: { feasible?: boolean } }).__SQC_FULL_TSID?.feasible ? 1 : 0,
      floatingBaseResidualMax: (() => { const f = (globalThis as { __SQC_FLOATING_ID?: { baseResidual?: number[] } }).__SQC_FLOATING_ID; return f?.baseResidual ? Math.max(...f.baseResidual.map((v) => Math.abs(v))) : 0; })(),
      floatingW: JSON.stringify((globalThis as { __SQC_FLOATING_ID?: { wrench?: number[][] } }).__SQC_FLOATING_ID?.wrench ?? []),
      floatingAudit: JSON.stringify((globalThis as { __SQC_FLOATING_ID?: { audit?: unknown } }).__SQC_FLOATING_ID?.audit ?? null),
      moduleAudit: JSON.stringify((globalThis as { __SQC_MODULE_AUDIT?: unknown }).__SQC_MODULE_AUDIT ?? null),
      floatingDebug: JSON.stringify((globalThis as { __SQC_FLOATING_DEBUG?: unknown }).__SQC_FLOATING_DEBUG ?? null),
      fullShadow: JSON.stringify((globalThis as { __SQC_FULL_SHADOW?: unknown }).__SQC_FULL_SHADOW ?? null),
      fullShadowDebug: JSON.stringify((globalThis as { __SQC_FULL_DEBUG?: unknown }).__SQC_FULL_DEBUG ?? null),
      supportWbc: JSON.stringify((globalThis as { __SQC_SUPPORT_WBC?: unknown }).__SQC_SUPPORT_WBC ?? null),
      support6dShadow: JSON.stringify((globalThis as { __SQC_SUPPORT_6D_SHADOW?: unknown }).__SQC_SUPPORT_6D_SHADOW ?? null),
      supportChainV2: JSON.stringify((globalThis as { __SQC_SUPPORT_CHAIN_V2?: unknown }).__SQC_SUPPORT_CHAIN_V2 ?? null),
      splitProbe: JSON.stringify((globalThis as { __PD_SPLIT?: unknown }).__PD_SPLIT ?? null),
      stage1Ext: JSON.stringify((globalThis as { __SQC_STAGE1_EXT?: unknown }).__SQC_STAGE1_EXT ?? null),
      stage1Constraint: JSON.stringify((globalThis as { __SQC_STAGE1_CONSTRAINT?: unknown }).__SQC_STAGE1_CONSTRAINT ?? null),
      anklePosture: JSON.stringify((globalThis as { __SQC_ANKLE_POSTURE?: unknown }).__SQC_ANKLE_POSTURE ?? null),
      supportFirst: JSON.stringify((globalThis as { __SQC_STAGE2_SUPPORT_FIRST?: unknown }).__SQC_STAGE2_SUPPORT_FIRST ?? null),
      ankleIk: JSON.stringify((globalThis as { __SQC_ANKLE_IK?: unknown }).__SQC_ANKLE_IK ?? null),
      pdCommand: JSON.stringify((globalThis as { __SQC_PD_COMMAND?: unknown }).__SQC_PD_COMMAND ?? null),
      footGripPush: JSON.stringify((globalThis as { __SQC_FOOT_GRIP_PUSH?: unknown }).__SQC_FOOT_GRIP_PUSH ?? null),
      footLoadPlan: JSON.stringify((globalThis as { __SQC_FOOT_LOAD_PLAN?: unknown }).__SQC_FOOT_LOAD_PLAN ?? null),
      footRighting: JSON.stringify((globalThis as { __SQC_FOOT_RIGHTING?: unknown }).__SQC_FOOT_RIGHTING ?? null),
      finalWriter: JSON.stringify((globalThis as { __SQC_FINAL_WRITER?: unknown }).__SQC_FINAL_WRITER ?? null),
      allWriters: JSON.stringify((globalThis as { __SQC_ALL_WRITERS?: unknown }).__SQC_ALL_WRITERS ?? null),
      worldIk: JSON.stringify((globalThis as { __SQC_WORLD_IK?: unknown }).__SQC_WORLD_IK ?? null),
      latRef: JSON.stringify((globalThis as { __SQC_LAT_REF?: unknown }).__SQC_LAT_REF ?? null),
      footAnchor: JSON.stringify((globalThis as { __SQC_FOOT_ANCHOR?: unknown }).__SQC_FOOT_ANCHOR ?? null),
      ikSane: JSON.stringify((globalThis as { __SQC_IK_SANE?: unknown }).__SQC_IK_SANE ?? null),
      stage2Damp: JSON.stringify((globalThis as { __SQC_STAGE2_DAMP?: unknown }).__SQC_STAGE2_DAMP ?? null),
      stage2DampAuth: JSON.stringify((globalThis as { __SQC_STAGE2_DAMP_AUTH?: unknown }).__SQC_STAGE2_DAMP_AUTH ?? null),
      ikGateWorld: JSON.stringify((globalThis as { __SQC_IK_GATE?: unknown }).__SQC_IK_GATE ?? null),
      postureGate: JSON.stringify((globalThis as { __SQC_POSTURE_GATE?: unknown }).__SQC_POSTURE_GATE ?? null),
      stage1Pressure: JSON.stringify((globalThis as { __SQC_STAGE1_PRESSURE?: unknown }).__SQC_STAGE1_PRESSURE ?? null),
      stage1Legacy: JSON.stringify((globalThis as { __SQC_STAGE1_LEGACY?: unknown }).__SQC_STAGE1_LEGACY ?? null),
      lowerCmd: (globalThis as { __V3_LOWER_CMD?: boolean }).__V3_LOWER_CMD ? 1 : 0,
      useStage1: JSON.stringify((globalThis as { __SQC_USE_STAGE1?: unknown }).__SQC_USE_STAGE1 ?? null),
      stage1Bus: JSON.stringify((globalThis as { __SQC_STAGE1_BUS?: unknown }).__SQC_STAGE1_BUS ?? null),
      controlBus: JSON.stringify((globalThis as { __SQC_CONTROL_BUS?: unknown }).__SQC_CONTROL_BUS ?? null),
      fullDebug: JSON.stringify((globalThis as { __SQC_STAGE1_FULL_DEBUG?: unknown }).__SQC_STAGE1_FULL_DEBUG ?? null),
      poseDebug: JSON.stringify((globalThis as { __SQC_POSE_DEBUG?: unknown }).__SQC_POSE_DEBUG ?? null),
      cmdAudit: JSON.stringify((globalThis as { __SQC_CMD_AUDIT?: unknown }).__SQC_CMD_AUDIT ?? null),
      anklePos: JSON.stringify((globalThis as { __SQC_ANKLE_POS_HOLD?: unknown }).__SQC_ANKLE_POS_HOLD ?? null),
      sixdTau: JSON.stringify((globalThis as { __SQC_6D_TAU?: unknown }).__SQC_6D_TAU ?? null),
      sixdQRef: JSON.stringify((globalThis as { __SQC_6D_QREF?: unknown }).__SQC_6D_QREF ?? null),
      floatingTau: JSON.stringify((globalThis as { __SQC_FLOATING_TAU?: Record<string, number> }).__SQC_FLOATING_TAU ?? {}),
      tsidMessage: (globalThis as { __SQC_FULL_TSID?: { message?: string } }).__SQC_FULL_TSID?.message ?? '',
      tsidBaseResidualMax: Math.max(0, ...((globalThis as { __SQC_FULL_TSID?: { baseResidual?: number[] } }).__SQC_FULL_TSID?.baseResidual ?? []).map(Math.abs)),
      tsidContactResidualMax: Math.max(0, ...((globalThis as { __SQC_FULL_TSID?: { contactResidual?: number[] } }).__SQC_FULL_TSID?.contactResidual ?? []).map(Math.abs)),
      supportCmdFzL: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { fz: number }> }).__SQC_SUPPORT_CMD?.l?.fz ?? 0,
      supportCmdFzR: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { fz: number }> }).__SQC_SUPPORT_CMD?.r?.fz ?? 0,
      supportCmdCopL: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { copX: number }> }).__SQC_SUPPORT_CMD?.l?.copX ?? 0,
      supportCmdCopR: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { copX: number }> }).__SQC_SUPPORT_CMD?.r?.copX ?? 0,
      supportCmdTauL: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { tau: number }> }).__SQC_SUPPORT_CMD?.l?.tau ?? 0,
      supportCmdTauR: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { tau: number }> }).__SQC_SUPPORT_CMD?.r?.tau ?? 0,
      contactPhaseL: (globalThis as { __SQC_CONTACT_STATE?: { l?: { phase?: string } } }).__SQC_CONTACT_STATE?.l?.phase ?? '',
      contactPhaseR: (globalThis as { __SQC_CONTACT_STATE?: { r?: { phase?: string } } }).__SQC_CONTACT_STATE?.r?.phase ?? '',
      contactSupportL: (globalThis as { __SQC_CONTACT_STATE?: { l?: { supportActive?: boolean } } }).__SQC_CONTACT_STATE?.l?.supportActive ? 1 : 0,
      contactSupportR: (globalThis as { __SQC_CONTACT_STATE?: { r?: { supportActive?: boolean } } }).__SQC_CONTACT_STATE?.r?.supportActive ? 1 : 0,
      contactHoldL: (globalThis as { __SQC_CONTACT_STATE?: { l?: { postureHold?: boolean } } }).__SQC_CONTACT_STATE?.l?.postureHold ? 1 : 0,
      contactHoldR: (globalThis as { __SQC_CONTACT_STATE?: { r?: { postureHold?: boolean } } }).__SQC_CONTACT_STATE?.r?.postureHold ? 1 : 0,
      contactRecoverL: (globalThis as { __SQC_CONTACT_STATE?: { l?: { recoverActive?: boolean } } }).__SQC_CONTACT_STATE?.l?.recoverActive ? 1 : 0,
      contactRecoverR: (globalThis as { __SQC_CONTACT_STATE?: { r?: { recoverActive?: boolean } } }).__SQC_CONTACT_STATE?.r?.recoverActive ? 1 : 0,
      supportCmdActFzL: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { fzAct: number }> }).__SQC_SUPPORT_CMD?.l?.fzAct ?? 0,
      supportCmdActFzR: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { fzAct: number }> }).__SQC_SUPPORT_CMD?.r?.fzAct ?? 0,
      supportCmdActCopL: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { copAct: number }> }).__SQC_SUPPORT_CMD?.l?.copAct ?? 0,
      supportCmdActCopR: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { copAct: number }> }).__SQC_SUPPORT_CMD?.r?.copAct ?? 0,
      supportCmdGripL: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { gripOk: boolean }> }).__SQC_SUPPORT_CMD?.l?.gripOk ? 1 : 0,
      supportCmdGripR: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { gripOk: boolean }> }).__SQC_SUPPORT_CMD?.r?.gripOk ? 1 : 0,
      supportCmdCopMarginL: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { copMargin: number }> }).__SQC_SUPPORT_CMD?.l?.copMargin ?? 0,
      supportCmdCopMarginR: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { copMargin: number }> }).__SQC_SUPPORT_CMD?.r?.copMargin ?? 0,
      supportCmdTauDesL: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { tauDes: number }> }).__SQC_SUPPORT_CMD?.l?.tauDes ?? 0,
      supportCmdTauDesR: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { tauDes: number }> }).__SQC_SUPPORT_CMD?.r?.tauDes ?? 0,
      supportCmdTauActL: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { tauAct: number }> }).__SQC_SUPPORT_CMD?.l?.tauAct ?? 0,
      supportCmdTauActR: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { tauAct: number }> }).__SQC_SUPPORT_CMD?.r?.tauAct ?? 0,
      supportCmdTauErrL: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { tauErr: number }> }).__SQC_SUPPORT_CMD?.l?.tauErr ?? 0,
      supportCmdTauErrR: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { tauErr: number }> }).__SQC_SUPPORT_CMD?.r?.tauErr ?? 0,
      supportCmdFzErrL: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { fzErr: number }> }).__SQC_SUPPORT_CMD?.l?.fzErr ?? 0,
      supportCmdFzErrR: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { fzErr: number }> }).__SQC_SUPPORT_CMD?.r?.fzErr ?? 0,
      supportCmdCopErrL: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { copErr: number }> }).__SQC_SUPPORT_CMD?.l?.copErr ?? 0,
      supportCmdCopErrR: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { copErr: number }> }).__SQC_SUPPORT_CMD?.r?.copErr ?? 0,
      supportCmdSmallGripL: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { smallGrip: boolean }> }).__SQC_SUPPORT_CMD?.l?.smallGrip ? 1 : 0,
      supportCmdSmallGripR: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { smallGrip: boolean }> }).__SQC_SUPPORT_CMD?.r?.smallGrip ? 1 : 0,
      supportCmdDirectScaleL: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { directScale: number }> }).__SQC_SUPPORT_CMD?.l?.directScale ?? 0,
      supportCmdDirectScaleR: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { directScale: number }> }).__SQC_SUPPORT_CMD?.r?.directScale ?? 0,
      supportCmdAnkleTauNeedL: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { ankleTauNeed: number }> }).__SQC_SUPPORT_CMD?.l?.ankleTauNeed ?? 0,
      supportCmdAnkleTauNeedR: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { ankleTauNeed: number }> }).__SQC_SUPPORT_CMD?.r?.ankleTauNeed ?? 0,
      supportCmdAnkleFeasibleL: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { ankleFeasible: boolean }> }).__SQC_SUPPORT_CMD?.l?.ankleFeasible ? 1 : 0,
      supportCmdAnkleFeasibleR: (globalThis as { __SQC_SUPPORT_CMD?: Record<string, { ankleFeasible: boolean }> }).__SQC_SUPPORT_CMD?.r?.ankleFeasible ? 1 : 0,
      tsidWLFz: (globalThis as { __SQC_FULL_TSID?: { W?: number[] } }).__SQC_FULL_TSID?.W?.[1] ?? 0,
      tsidWRFz: (globalThis as { __SQC_FULL_TSID?: { W?: number[] } }).__SQC_FULL_TSID?.W?.[7] ?? 0,
      tsidWLCop: (() => { const W = (globalThis as { __SQC_FULL_TSID?: { W?: number[] } }).__SQC_FULL_TSID?.W; return W && Math.abs(W[1]!) > 1e-6 ? hx('foot_l') + W[5]! / W[1]! : 0; })(),
      tsidWRCop: (() => { const W = (globalThis as { __SQC_FULL_TSID?: { W?: number[] } }).__SQC_FULL_TSID?.W; return W && Math.abs(W[7]!) > 1e-6 ? hx('foot_r') + W[11]! / W[7]! : 0; })(),
      gripAccFootL: (globalThis as { __SQC_FOOT_CONTACT?: Record<string, { accDes?: number[] }> }).__SQC_FOOT_CONTACT?.l?.accDes?.[0] ?? 0,
      gripAccFootR: (globalThis as { __SQC_FOOT_CONTACT?: Record<string, { accDes?: number[] }> }).__SQC_FOOT_CONTACT?.r?.accDes?.[0] ?? 0,
      gripOkL: (globalThis as { __SQC_FOOT_CONTACT?: Record<string, { gripOk?: boolean; rotErr?: number; posErr?: number; angVelErr?: number }> }).__SQC_FOOT_CONTACT?.l?.gripOk ? 1 : 0,
      gripOkR: (globalThis as { __SQC_FOOT_CONTACT?: Record<string, { gripOk?: boolean; rotErr?: number; posErr?: number; angVelErr?: number }> }).__SQC_FOOT_CONTACT?.r?.gripOk ? 1 : 0,
      gripRotErrL: (globalThis as { __SQC_FOOT_CONTACT?: Record<string, { rotErr?: number }> }).__SQC_FOOT_CONTACT?.l?.rotErr ?? 0,
      gripRotErrR: (globalThis as { __SQC_FOOT_CONTACT?: Record<string, { rotErr?: number }> }).__SQC_FOOT_CONTACT?.r?.rotErr ?? 0,
      tsidFoot2Tau: (globalThis as { __SQC_FULL_TSID?: { tau: number[] } }).__SQC_FULL_TSID?.tau?.[b.dofByName('foot_l', 2)] ?? 0,
      tsidFoot2TauR: (globalThis as { __SQC_FULL_TSID?: { tau: number[] } }).__SQC_FULL_TSID?.tau?.[b.dofByName('foot_r', 2)] ?? 0,
      tsidContactFoot2L: (globalThis as { __SQC_FULL_TSID?: { tauContact: number[] } }).__SQC_FULL_TSID?.tauContact?.[b.dofByName('foot_l', 2)] ?? 0,
      tsidContactFoot2R: (globalThis as { __SQC_FULL_TSID?: { tauContact: number[] } }).__SQC_FULL_TSID?.tauContact?.[b.dofByName('foot_r', 2)] ?? 0,
      tsidHip2Tau: (globalThis as { __SQC_FULL_TSID?: { tau: number[] } }).__SQC_FULL_TSID?.tau?.[b.dofByName('hip_l', 2)] ?? 0,
      tsidKnee2Tau: (globalThis as { __SQC_FULL_TSID?: { tau: number[] } }).__SQC_FULL_TSID?.tau?.[b.dofByName('knee_l', 2)] ?? 0,
      squatFrameLowerJson: (globalThis as { __SQC_SQUAT_FRAME?: { joints: Array<{ qRef: number; kp: number; kd: number; tau: number; passive: number; external: number; driveTau: number; gravityTau: number; muscleTau: number; contact?: boolean; locked?: boolean }> } }).__SQC_SQUAT_FRAME ? JSON.stringify((globalThis as { __SQC_SQUAT_FRAME?: { joints: Array<{ qRef: number; kp: number; kd: number; tau: number; passive: number; external: number; driveTau: number; gravityTau: number; muscleTau: number; contact?: boolean; locked?: boolean }> } }).__SQC_SQUAT_FRAME!.joints.map((c, i) => ({ dof: i, name: b.dofs[i]?.name ?? '', qRef: c.qRef, kp: c.kp, kd: c.kd, tau: c.tau, passive: c.passive, external: c.external, driveTau: c.driveTau, gravityTau: c.gravityTau, muscleTau: c.muscleTau, contact: c.contact, locked: c.locked })).filter((c) => /^(hip|knee|foot|ankle)_/.test(c.name))) : '',
      footWorldX: fp?.x ?? 0, footWorldY: fp?.y ?? 0, footWorldZ: fp?.z ?? 0,
      footWorldVX: fv?.x ?? 0, footWorldVY: fv?.y ?? 0,
      contactFxL: s0p?.feet?.[0]?.contactWrench?.fx ?? 0, contactFxR: s0p?.feet?.[1]?.contactWrench?.fx ?? 0,
      contactJtL: (s0p?.feet?.[0]?.contactPatch ?? []).reduce((a: number, c: { jt?: number }) => a + (c.jt ?? 0), 0),
      contactJtR: (s0p?.feet?.[1]?.contactPatch ?? []).reduce((a: number, c: { jt?: number }) => a + (c.jt ?? 0), 0),
      footPitch, footRoll, shankPitch, shankRoll,
      footTargetX: footTgt?.p.x ?? 0, footTargetY: footTgt?.p.y ?? 0, footTargetZ: footTgt?.p.z ?? 0,
      footTargetPitch, footTargetRoll,
      t: probeT, fall: probeFall, stale: probeT < 0.01 ? 1 : 0,
      riseT: (globalThis as { __SQC_RISE_CMD?: { t?: number } }).__SQC_RISE_CMD?.t ?? 0,
      riseP: (globalThis as { __SQC_RISE_CMD?: { p?: number } }).__SQC_RISE_CMD?.p ?? 0,
      riseFeetOk: (globalThis as { __SQC_RISE_CMD?: { feetOk?: number } }).__SQC_RISE_CMD?.feetOk ?? 0,
      riseCop: (globalThis as { __SQC_RISE_CMD?: { copMargin?: number } }).__SQC_RISE_CMD?.copMargin ?? 0,
      knee2T: dbg.knee2T ?? 0, knee2Cmd: dbg.knee2Cmd ?? 0, kneeFf: dbg.kneeFf ?? 0, kneeBudget: dbg.kneeBudget ?? 0,
      contactLatch: dbg.contactLatch ?? 0, contactLatchSince: dbg.contactLatchSince ?? 0, contactLatchLost: dbg.contactLatchLost ?? 0, contactFzLp: dbg.contactFzLp ?? 0,
      hip2T: dbg.hip2T ?? 0, hip2Cmd: dbg.hip2Cmd ?? 0, hipFf: dbg.hipFf ?? 0,
      baseHipFf: dbg.baseHipFf ?? 0, supHip: dbg.supHip ?? 0, comHip: dbg.comHip ?? 0, thigh2: dbg.thigh2 ?? 0,
      idHip: dbg.idHip ?? 0, idKnee: dbg.idKnee ?? 0, idAnkle: dbg.idAnkle ?? 0, fzUse: dbg.fzUse ?? 0, fzRawUse: dbg.fzRawUse ?? 0, fzFloor: dbg.fzFloor ?? 0, fzCom: dbg.fzCom ?? 0, comY: dbg.comY ?? 0, comYTarget: dbg.comYTarget ?? 0, comYAcc: dbg.comYAcc ?? 0, copXUse: dbg.copXUse ?? 0, supportCopX: dbg.supportCopX ?? 0, supportCopZ: dbg.supportCopZ ?? 0, supportWrenchFeasible: dbg.supportWrenchFeasible ?? 0, fzAbsMax: dbg.fzAbsMax ?? 0, fzAbsFloor: dbg.fzAbsFloor ?? 0, hipErrFz: dbg.hipErrFz ?? 0, hipAccDes: dbg.hipAccDes ?? 0, fzTotalDesired: dbg.fzTotalDesired ?? 0, fzShare: dbg.fzShare ?? 0, fzDesired: dbg.fzDesired ?? 0, fzCmd: dbg.fzCmd ?? 0, hipTargetForFz: dbg.hipTargetForFz ?? 0, hipYForFz: dbg.hipYForFz ?? 0,
      idHipGrav: legId.hip_lGrav ?? 0, idHipContact: legId.hip_lContact ?? 0, idHipBoundary: legId.hip_lBoundary ?? 0,
      idKneeGrav: legId.knee_lGrav ?? 0, idKneeContact: legId.knee_lContact ?? 0, idKneeBoundary: legId.knee_lBoundary ?? 0,
      idAnkleGrav: legId.foot_lGrav ?? 0, idAnkleContact: legId.foot_lContact ?? 0, idAnkleBoundary: legId.foot_lBoundary ?? 0,
      idHipX: legId.hipX ?? 0, supportContactCount: legId.contactCount ?? 0,
      loadHip: loadHip?.torque ?? 0, loadKnee: loadKnee?.torque ?? 0, loadAnkle: loadAnkle?.torque ?? 0,
      loadHipRaw: loadHip?.rawTorque ?? 0, loadKneeRaw: loadKnee?.rawTorque ?? 0, loadAnkleRaw: loadAnkle?.rawTorque ?? 0,
      chainHip: dbg.chainHip ?? 0, chainKnee: dbg.chainKnee ?? 0, chainAnkle: dbg.chainAnkle ?? 0,
      chainFx: dbg.chainFx ?? 0, chainFy: dbg.chainFy ?? 0, chainFz: dbg.chainFz ?? 0,
      chainCopX: dbg.chainCopX ?? 0, chainCopZ: dbg.chainCopZ ?? 0,
      chainContact: dbg.chainContact ?? 0, chainCopInside: dbg.chainCopInside ?? 0,
      chainResHip: dbg.chainResHip ?? 0, chainResKnee: dbg.chainResKnee ?? 0, chainResAnkle: dbg.chainResAnkle ?? 0,
      fullHip: dbg.fullHip ?? 0, fullKnee: dbg.fullKnee ?? 0, fullAnkle: dbg.fullAnkle ?? 0, fullOn: dbg.fullOn ?? 0,
      fullHipRaw: dbg.fullHipRaw ?? 0, fullKneeRaw: dbg.fullKneeRaw ?? 0, fullAnkleRaw: dbg.fullAnkleRaw ?? 0,
      fullHipDesired: dbg.fullHipDesired ?? 0, fullKneeDesired: dbg.fullKneeDesired ?? 0, fullAnkleDesired: dbg.fullAnkleDesired ?? 0,
      hipYNow: dbg.hipYNow ?? 0, hipY0: dbg.hipY0 ?? 0, hipLift: dbg.hipLift ?? 0, hipHeightScale: dbg.hipHeightScale ?? 0,
      supportPulse: dbg.supportPulse ?? 0, pulseOn: dbg.pulseOn ?? 0,
      fullHipPulsed: dbg.fullHipPulsed ?? 0, fullKneePulsed: dbg.fullKneePulsed ?? 0, fullAnklePulsed: dbg.fullAnklePulsed ?? 0,
      kneePasK: dbg.kneePasK ?? 0, kneePasB: dbg.kneePasB ?? 0,
      foot2Local: dbg.foot2Local ?? 0, supportContact: dbg.supportContact ?? 0,
      handoffU: dbg.handoffU ?? 0, handHip: dbg.handHip ?? 0, handKnee: dbg.handKnee ?? 0, handAnkle: dbg.handAnkle ?? 0,
      prevHip: dbg.prevHip ?? 0, prevKnee: dbg.prevKnee ?? 0, prevAnkle: dbg.prevAnkle ?? 0,
      dynAccHip: dbg.accHip ?? 0, dynAccKnee: dbg.accKnee ?? 0, dynAccAnkle: dbg.accAnkle ?? 0,
      copCorr: dbg.copCorr ?? 0, ikHipDbg: dbg.ikHip ?? 0, ikKneeDbg: dbg.ikKnee ?? 0, ikAnkleDbg: dbg.ikAnkle ?? 0, staticGate: dbg.staticGate ?? 0, ikGate: dbg.ikGate ?? 0, ikDev: dbg.ikDev ?? 0,
      supportContactR: dbgR.supportContact ?? 0, contactR: dbgR.contact ?? 0, fzUseR: dbgR.fzUse ?? 0, foot2R: ap('foot_r', 2), idAnkleR: dbgR.idAnkle ?? 0,
      qpFeasible: sqp.feasible ?? 0, qpUse: sqp.useQp ?? 0, qpFzL: sqp.fzL ?? 0, qpFzR: sqp.fzR ?? 0, qpTotalFz: sqp.totalFz ?? 0, qpFzTotal: sqp.qpFzTotal ?? 0, qpAY: sqp.aY ?? 0, qpCopXL: sqp.copXL ?? 0, qpCopXR: sqp.copXR ?? 0, qpFzRefL: sqp.fzRefL ?? 0, qpFzRefR: sqp.fzRefR ?? 0,
      fzLTarget: fzb.fzLTarget ?? 0, fzRTarget: fzb.fzRTarget ?? 0, fzBudgetValid: fzb.valid ? 1 : 0,
      comAccX: macc.comAccX ?? 0, comAccY: macc.comAccY ?? 0, comAccZ: macc.comAccZ ?? 0,
      baseAccX: accObs.baseAccX ?? 0, baseAccY: accObs.baseAccY ?? 0, baseAccZ: accObs.baseAccZ ?? 0,
      obsComAccX: accObs.comAccX ?? 0, obsComAccY: accObs.comAccY ?? 0, obsComAccZ: accObs.comAccZ ?? 0,
      obsComErr: Math.hypot((accObs.comAccX ?? 0)-(macc.comAccX ?? 0),(accObs.comAccY ?? 0)-(macc.comAccY ?? 0),(accObs.comAccZ ?? 0)-(macc.comAccZ ?? 0)),
      qddHipObs: accObs.qddHip ?? 0, qddKneeObs: accObs.qddKnee ?? 0, qddAnkleObs: accObs.qddAnkle ?? 0, accConfidence: accObs.confidence ?? 0,
      shinAz: limbAcc.shin_lAz ?? 0, shinWz: limbAcc.shin_lWz ?? 0, thighAz: limbAcc.thigh_lAz ?? 0, footAz: limbAcc.foot_lAz ?? 0, torsoAz: limbAcc.torsoAz ?? 0,
      ekfQddHip: jekf.qddHip ?? 0, ekfQddKnee: jekf.qddKnee ?? 0, ekfQddAnkle: jekf.qddAnkle ?? 0, ekfUsed: jekf.used ?? 0,
      contactAccX: macc.contactAccX ?? 0, contactAccY: macc.contactAccY ?? 0, contactAccZ: macc.contactAccZ ?? 0,
      hip2Acc: macc.hip2Acc ?? 0, knee2Acc: macc.knee2Acc ?? 0, ankle2Acc: macc.ankle2Acc ?? 0,
      contact: dbg.contact ?? 0, copValid: dbg.copValid ?? 0, 
      comX: control.sensors.com[0]!, comZ: control.sensors.com[2]!,
      hipX: hx('hip_l'), kneeX: hx('knee_l'), footX: hx('foot_l'),
      hipY: hy('hip_l'), kneeY: hy('knee_l'), footY: hy('foot_l'),
      hipZ: hz('hip_l'), kneeZ: hz('knee_l'), footZ: hz('foot_l'),
      hipLX, hipLY, hipLZ, hipRX, hipRY, hipRZ,
      hipSep, stanceWidth: Math.abs(hipSep),
      pelvisX, pelvisY, pelvisZ,
      hipTargetLX: tgtHipL?.x ?? 0, hipTargetLY: tgtHipL?.y ?? 0, hipTargetLZ: tgtHipL?.z ?? 0,
      hipTargetRX: tgtHipR?.x ?? 0, hipTargetRY: tgtHipR?.y ?? 0, hipTargetRZ: tgtHipR?.z ?? 0,
      hipTargetSep, pelvisTargetX, pelvisTargetY, pelvisTargetZ,
      pelvisCenterErrX: pelvisX - pelvisTargetX,
      pelvisCenterErrY: pelvisY - pelvisTargetY,
      pelvisCenterErrZ: pelvisZ - pelvisTargetZ,
      hipSepErr: hipSep - hipTargetSep,
      hip2: ap('hip_l', 2), knee2: ap('knee_l', 2), foot2: ap('foot_l', 2),
      hip2w: wr('hip_l', 2), knee2w: wr('knee_l', 2), foot2w: wr('foot_l', 2),
      hip2a: an('hip_l', 2), knee2a: an('knee_l', 2), foot2a: an('foot_l', 2),
      hip0Applied: ap('hip_l', 0), hip1Applied: ap('hip_l', 1), hip2Applied: ap('hip_l', 2),
      idUseHip: dbg.idUseHip ?? 0, idUseKnee: dbg.idUseKnee ?? 0, idUseAnkle: dbg.idUseAnkle ?? 0, floatingActive: dbg.floatingActive ?? 0, floatingAnkleLocal: dbg.floatingAnkleLocal ?? 0, mixUse: dbg.mixUse ?? -1, footSafe: dbg.footSafe ?? -1,
      ankleBase: dbg.ankleBase ?? 0, ankleCmdTrim: dbg.ankleCmdTrim ?? 0, ankleFf: dbg.ankleFf ?? 0,
      hipSec: dbg.hipSec ?? 0, kneeSec: dbg.kneeSec ?? 0, ankleSec: dbg.ankleSec ?? 0,
      projHip: dbg.projHip ?? 0, projKnee: dbg.projKnee ?? 0, projAnkle: dbg.projAnkle ?? 0,
      knee1Applied: ap('knee_l', 1), knee2Applied: ap('knee_l', 2), foot1Applied: ap('foot_l', 1), foot2Applied: ap('foot_l', 2), foot1AppliedR: ap('foot_r', 1), foot2AppliedR: ap('foot_r', 2),
      hip1A: an('hip_l', 1), knee1A: an('knee_l', 1), foot1A: an('foot_l', 1),
      hip0A: an('hip_l', 0), knee0A: an('knee_l', 0), foot0A: an('foot_l', 0),
      hip0V: b.dofs[idx('hip_l', 0)]?.vel ?? 0, knee0V: b.dofs[idx('knee_l', 0)]?.vel ?? 0,
      hip1V: b.dofs[idx('hip_l', 1)]?.vel ?? 0, knee1V: b.dofs[idx('knee_l', 1)]?.vel ?? 0, foot1V: b.dofs[idx('foot_l', 1)]?.vel ?? 0,
      spine1Applied: ap('spine1', 2), spine2Applied: ap('spine2', 2), spine3Applied: ap('spine3', 2), neckApplied: ap('neck', 0),
      spine1A: an('spine1', 2), spine2A: an('spine2', 2), spine3A: an('spine3', 2), neckA: an('neck', 0),
      spine1V: b.dofs[idx('spine1', 2)]?.vel ?? 0, spine2V: b.dofs[idx('spine2', 2)]?.vel ?? 0, spine3V: b.dofs[idx('spine3', 2)]?.vel ?? 0, neckV: b.dofs[idx('neck', 0)]?.vel ?? 0,
      dynRawHip: dbg.dynRawHip ?? 0, dynRawKnee: dbg.dynRawKnee ?? 0, dynRawAnkle: dbg.dynRawAnkle ?? 0,
      dynMHip: dbg.dynMHip ?? 0, dynMKnee: dbg.dynMKnee ?? 0, dynMAnkle: dbg.dynMAnkle ?? 0,
      dynCHip: dbg.dynCHip ?? 0, dynCKnee: dbg.dynCKnee ?? 0, dynCAnkle: dbg.dynCAnkle ?? 0,
      resHip: dbg.resHip ?? 0, resKnee: dbg.resKnee ?? 0, resAnkle: dbg.resAnkle ?? 0,
      pdHip: dbg.pdHip ?? 0, pdKnee: dbg.pdKnee ?? 0, pdAnkle: dbg.pdAnkle ?? 0,
      tauCorrAccHip: dbg.tauCorrAccHip ?? 0, tauCorrAccKnee: dbg.tauCorrAccKnee ?? 0, tauCorrAccAnkle: dbg.tauCorrAccAnkle ?? 0,
      hip2CmdT: dbg.hipCmdT ?? 0, knee2CmdT: dbg.kneeCmdT ?? 0,
      hip2Passive: dbg.hipPassive ?? 0, knee2Passive: dbg.kneePassive ?? 0,
      foot0a: an('foot_l', 0), foot1a: an('foot_l', 1),
      foot0v: b.dofs[idx('foot_l', 0)]?.vel ?? 0, foot1v: b.dofs[idx('foot_l', 1)]?.vel ?? 0, foot2v: b.dofs[idx('foot_l', 2)]?.vel ?? 0,
      hip0v: b.dofs[idx('hip_l', 0)]?.vel ?? 0, hip2v: b.dofs[idx('hip_l', 2)]?.vel ?? 0,
      fzL: b.footNormalForce('l', sim.dt), fzR: b.footNormalForce('r', sim.dt),
      footRollL: s0p?.feet?.[0]?.footWorldRoll ?? 0, footRollR: s0p?.feet?.[1]?.footWorldRoll ?? 0,
      footPitchL: s0p?.feet?.[0]?.footWorldPitch ?? 0, footPitchR: s0p?.feet?.[1]?.footWorldPitch ?? 0,
      gripRollL: s0p?.feet?.[0]?.gripPose?.roll ?? 0, gripPitchL: s0p?.feet?.[0]?.gripPose?.pitch ?? 0,
      archL: s0p?.feet?.[0]?.sensor?.parts?.arch ?? 0, archR: s0p?.feet?.[1]?.sensor?.parts?.arch ?? 0,
      mfootL: s0p?.feet?.[0]?.sensor?.parts?.mfoot ?? 0, mfootR: s0p?.feet?.[1]?.sensor?.parts?.mfoot ?? 0,
      planFzL: planP?.l?.fz ?? 0, planFzR: planP?.r?.fz ?? 0, planArchDefL: planP?.l?.archDeficit ?? 0, planArchDefR: planP?.r?.archDeficit ?? 0,
      rhTauL: rightP?.l?.tauRoll ?? 0, rhTauR: rightP?.r?.tauRoll ?? 0, rhRollL: rightP?.l?.rollError ?? 0,
      gripPitchR: s0p?.feet?.[1]?.gripPose?.pitch ?? 0,
      q0L: an('foot_l', 0), q2L: an('foot_l', 2), q0R: an('foot_r', 0), q2R: an('foot_r', 2),
      ar0L: s0p?.feet?.[0]?.ankleRef0 ?? 0, ar2L: s0p?.feet?.[0]?.ankleRef2 ?? 0,
      ar0R: s0p?.feet?.[1]?.ankleRef0 ?? 0, ar2R: s0p?.feet?.[1]?.ankleRef2 ?? 0,
      pdQ0L: apdP?.l?.q0 ?? 0, pdQ2L: apdP?.l?.q2 ?? 0, pdRef0L: apdP?.l?.ref0 ?? 0, pdRef2L: apdP?.l?.ref2 ?? 0,
      pdT0L: apdP?.l?.pd0 ?? 0, pdT2L: apdP?.l?.pd2 ?? 0,
      pdQ0R: apdP?.r?.q0 ?? 0, pdQ2R: apdP?.r?.q2 ?? 0, pdRef0R: apdP?.r?.ref0 ?? 0, pdRef2R: apdP?.r?.ref2 ?? 0,
      pdT0R: apdP?.r?.pd0 ?? 0, pdT2R: apdP?.r?.pd2 ?? 0,
      budFootL: budgetP?.l?.footOnly ?? 0, budPdL: budgetP?.l?.pd2 ?? 0, budTotL: budgetP?.l?.ankleCmd ?? 0, budBlkL: budgetP?.l?.alloc?.footBlocked ? 1 : 0,
      budFootR: budgetP?.r?.footOnly ?? 0, budPdR: budgetP?.r?.pd2 ?? 0, budTotR: budgetP?.r?.ankleCmd ?? 0, budBlkR: budgetP?.r?.alloc?.footBlocked ? 1 : 0,
    });
    if (probeFrames.length > 6000) probeFrames.shift();
  };
  const stepCtx = { sensors: control.sensors, bal: control.warner, body: sim.body, world: sim };
  function rebuildSim(): void {
    resetBaseTable();
    const previous = sim;
    const next = makeSim();
    sim = next.sim;
    // 玩家、战斗和地形仍在同一个游戏时间轴。只换掉海猫及其旧的接触缓存。
    sim.clock = previous.clock;
    sim.steps = previous.steps;
    control = next.control;
    stepCtx.sensors = control.sensors;
    stepCtx.bal = control.warner;
    stepCtx.body = sim.body;
    stepCtx.world = sim;
    squatRt = null;
    appDisturbance.stop();
    attachAppDisturbanceHook(sim);
    (globalThis as { __SQC_RISE_WORLD?: unknown }).__SQC_RISE_WORLD = sim;
    for (const [i, fragment] of armorFragments.entries()) fragment.entity = sim.limbs.entities[i]!;
    previous.world.free();
  }

  const canvas = document.getElementById('view') as HTMLCanvasElement | null;
  if (!canvas) throw new Error('缺少 #view canvas');

  setStatus('建渲染层…');
  const viewer = new Viewer(canvas, sim.sk, 1, { assetBase: '' });
  viewer.followShowcase = true;
  const clearDashWall = (): void => {
    if (dashWall) { dashWall.remove(); dashWall = null; }
    if (dashWallMesh) {
      viewer.actor.remove(dashWallMesh);
      dashWallMesh.traverse((obj) => {
        const m = obj as THREE.Mesh | THREE.LineSegments;
        m.geometry?.dispose();
        const mat = m.material;
        if (Array.isArray(mat)) for (const x of mat) x.dispose();
        else mat?.dispose();
      });
      dashWallMesh = null;
    }
  };
  const clearDashBullet = (): void => {
    if (dashRt instanceof DashRuntime) dashRt.setBullet(null);
    if (dashBullet) { dashBullet.remove(); dashBullet = null; }
    if (dashBulletMesh) {
      viewer.actor.remove(dashBulletMesh);
      dashBulletMesh.geometry.dispose();
      (dashBulletMesh.material as THREE.Material).dispose();
      dashBulletMesh = null;
    }
    dashBulletAt = -1;
  };
  dashCleanup = (): void => {
    if (dashRt) { dashRt.dispose(); dashRt = null; }
    clearDashBullet();
    dashEnded = false;
    delete (globalThis as { __SQC_DASH_STATE?: unknown }).__SQC_DASH_STATE;
    clearDashWall();
  };

  const armorFixQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
  const armorTexLoader = new THREE.TextureLoader();
  const entityVisualPose = (e: LimbEntity, outPos: THREE.Vector3, outQuat: THREE.Quaternion): void => {
    const def = sim.sk.bodies[e.primaryBodyDefIndex];
    const rb = e.primaryBody;
    const t = rb.translation();
    const q = rb.rotation();
    if (e.key === 'torso' && e.bodies.length > 1) {
      let ax = 0, ay = 0, az = 0;
      for (const b of e.bodies) { const p = b.translation(); ax += p.x; ay += p.y; az += p.z; }
      outPos.set(ax / e.bodies.length, ay / e.bodies.length, az / e.bodies.length);
    } else {
      outPos.set(t.x, t.y, t.z);
    }
    const qBody = new THREE.Quaternion(q.x, q.y, q.z, q.w);
    const [rx, ry, rz, rw] = invQuatOf(restVisualQuatOf(def.restTiltRad));
    const qRestInv = new THREE.Quaternion(rx, ry, rz, rw);
    const qRel = qBody.clone().multiply(qRestInv);
    outQuat.copy(qRel).multiply(armorFixQ);
    const shift = def.plateUv ? def.part.bh * sim.sk.px2m * (def.plateUv.y + def.plateUv.height / 2 - 0.5) : 0;
    const off = new THREE.Vector3(def.plateOffset[0], def.plateOffset[1] + shift, def.plateOffset[2]).applyQuaternion(qBody);
    outPos.add(off);
  };
  const clearArmorFragments = (): void => {
    for (const f of armorFragments) {
      viewer.actor.remove(f.mesh);
      if (viewer.armMesh(f.entity.primaryBodyDefIndex)) continue;
      f.mesh.geometry.dispose();
      const mat = f.mesh.material as THREE.MeshBasicMaterial;
      mat.map?.dispose();
      mat.dispose();
    }
    armorFragments = [];
    armorRevealed = false;
  };
  const buildArmorFragments = (targetX: number, targetZ: number): void => {
    clearArmorFragments();
    const n = Math.max(1, sim.limbs.entities.length);
    const tmpPos = new THREE.Vector3();
    const tmpQ = new THREE.Quaternion();
    sim.limbs.entities.forEach((e, idx) => {
      const def = sim.sk.bodies[e.primaryBodyDefIndex];
      // 手臂碎片保留同一套腕蒙皮。只复制场景节点，复用原网格和材质。
      const arm = viewer.armMesh(e.primaryBodyDefIndex);
      let mesh: THREE.Mesh;
      if (arm) {
        mesh = arm.clone(false);
      } else {
        const part = def.part;
        const tex = armorTexLoader.load(part.file);
        tex.colorSpace = THREE.SRGBColorSpace;
        const uv = def.plateUv;
        if (uv) {
          tex.repeat.set(uv.width, uv.height);
          tex.offset.set(uv.x, uv.y);
        }
        const w = part.bw * sim.sk.px2m;
        const h = part.bh * sim.sk.px2m * (uv ? uv.height : 1);
        const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
        mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
      }
      mesh.renderOrder = 500 + idx;
      entityVisualPose(e, tmpPos, tmpQ);
      const snapPos = tmpPos.clone();
      const snapQuat = tmpQ.clone();
      const f = summonRt?.frame;
      if (f) {
        const q = new THREE.Quaternion().setFromAxisAngle(tmpPropUp, f.yaw);
        snapPos.applyQuaternion(q);
        snapPos.x += f.x;
        snapPos.z += f.z;
        snapQuat.premultiply(q);
      }
      mesh.position.copy(snapPos);
      mesh.quaternion.copy(snapQuat);
      viewer.actor.add(mesh);
      const ang = (idx / n) * Math.PI * 2 + 0.4;
      const rad = 0.85 + 0.3 * (((idx * 7) % 5) / 4);
      const hgt = 1.05 + 0.45 * (((idx * 3) % 7) / 6);
      const scatterPos = new THREE.Vector3(targetX + Math.cos(ang) * rad, hgt, targetZ + Math.sin(ang) * rad);
      const scatterQuat = snapQuat.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(
        0.7 * (((idx * 5) % 3) - 1), 0.9 * (((idx * 3) % 4) - 1.5), 0.5 * (((idx * 7) % 3) - 1),
      )));
      armorFragments.push({ entity: e, mesh, snapPos, snapQuat, scatterPos, scatterQuat });
    });
  };
  const updateArmorFragments = (): void => {
    if (!armorRt || armorFragments.length === 0) return;
    const phase = armorRt.phase;
    const t = armorRt.phaseT;
    if (phase === 'scatter' || phase === 'converge') {
      viewer.showTextures = false;
      for (const f of armorFragments) {
        const mesh = f.mesh;
        if (phase === 'scatter') {
          const u = Math.max(0, Math.min(1, t / armorRt.scatterDur));
          const s = u * u * (3 - 2 * u);
          mesh.position.lerpVectors(f.snapPos, f.scatterPos, s);
          mesh.position.y += Math.sin(Math.PI * s) * 0.18;
          mesh.quaternion.copy(f.snapQuat).slerp(f.scatterQuat, s);
        } else {
          const u = Math.max(0, Math.min(1, t / armorRt.convergeDur));
          const s = u * u * (3 - 2 * u);
          entityVisualPose(f.entity, tmpArmorPos, tmpArmorQuat);
          // 使用同一条转向曲线汇合各块护甲，显形那一帧已经与站立骨架同向。
          if (armorRt.turn) {
            const { targetX, targetZ } = armorRt.opts;
            const rotation = tmpPropQuat.setFromAxisAngle(tmpPropUp, armorRt.turn * (s - 1));
            tmpArmorPos.x -= targetX; tmpArmorPos.z -= targetZ;
            tmpArmorPos.applyQuaternion(rotation);
            tmpArmorPos.x += targetX; tmpArmorPos.z += targetZ;
            tmpArmorQuat.premultiply(rotation);
          }
          mesh.position.lerpVectors(f.scatterPos, tmpArmorPos, s);
          mesh.position.y += Math.sin(Math.PI * s) * 0.08;
          mesh.quaternion.copy(f.scatterQuat).slerp(tmpArmorQuat, s);
        }
        f.entity.setFlightPose(mesh.position, mesh.quaternion);
        mesh.visible = true;
      }
    } else if (!armorRevealed) {
      armorRevealed = true;
      viewer.showTextures = true;
      for (const f of armorFragments) { f.mesh.visible = false; f.entity.reattach(); }
    }
  };
  const tmpArmorPos = new THREE.Vector3();
  const tmpArmorQuat = new THREE.Quaternion();

  const tmpPropPos = new THREE.Vector3();
  const tmpPropDir = new THREE.Vector3();
  const tmpPropRadial = new THREE.Vector3();
  const tmpPropNormal = new THREE.Vector3();
  const tmpPropZ = new THREE.Vector3();
  const tmpPropX = new THREE.Vector3();
  const tmpPropMatrix = new THREE.Matrix4();
  const tmpPropQuat = new THREE.Quaternion();
  const tmpPropUp = new THREE.Vector3(0, 1, 0);
  const makePropMesh = (kind: SummonKind): THREE.Group => {
    const g = new THREE.Group();
    const add = (geo: THREE.BufferGeometry, color: number, pos: [number, number, number], rot?: [number, number, number]): THREE.Mesh => {
      const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color }));
      m.position.set(pos[0], pos[1], pos[2]);
      if (rot) m.rotation.set(rot[0], rot[1], rot[2]);
      g.add(m);
      return m;
    };
    if (kind === 'knife') {
      add(new THREE.CylinderGeometry(0.022, 0.024, 0.16, 10), 0x3b2b22, [0, 0, 0]);
      add(new THREE.BoxGeometry(0.03, 0.02, 0.15), 0xc9a24a, [0, 0.085, 0]);
      add(new THREE.BoxGeometry(0.012, 0.30, 0.05), 0xdce7f0, [0, 0.245, 0]);
      add(new THREE.ConeGeometry(0.035, 0.10, 4), 0xdce7f0, [0, 0.445, 0], [0, Math.PI / 4, 0]);
      add(new THREE.SphereGeometry(0.027, 8, 6), 0xc9a24a, [0, -0.085, 0]);
    } else {
      const bodyMat = new THREE.MeshBasicMaterial({ color: 0x22262c });
      const ball = new THREE.Mesh(new THREE.SphereGeometry(BOMB_RADIUS, 18, 14), bodyMat);
      g.add(ball);
      const hiMat = new THREE.MeshBasicMaterial({ color: 0x3a4048 });
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.038, 0.045, 10), hiMat);
      cap.position.set(0, 0.13, 0); g.add(cap);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.116, 0.010, 6, 20), new THREE.MeshBasicMaterial({ color: 0x8a7448 }));
      ring.rotation.x = Math.PI / 2; g.add(ring);
      const fuse = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.085, 6), new THREE.MeshBasicMaterial({ color: 0xbfa36a }));
      fuse.position.set(0.012, 0.195, 0.012); fuse.rotation.z = -0.35; g.add(fuse);
      const spark = new THREE.Mesh(new THREE.SphereGeometry(0.022, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffb347 }));
      spark.position.set(0.028, 0.242, 0.012); g.add(spark);
    }
    return g;
  };
  // 仅用于各自拥有几何体与材质的道具和战斗特效，角色共用的贴图不在这里释放。
  function disposeVisual(obj: THREE.Object3D): void {
    obj.removeFromParent();
    obj.traverse(o => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      if (Array.isArray(m.material)) for (const mat of m.material) mat.dispose();
      else m.material?.dispose();
    });
  }
  const detachHeldProp = (): HeldProp | null => {
    const prop = heldProp;
    heldProp = null;
    sim.heldLoad = null;
    if (bombAim !== 0) {
      bombAim = 0;
      for (const sg of ['spine1', 'spine2', 'spine3'] as const) control.manual.clearAngle(sg, 1);
    }
    return prop;
  };
  const clearHeldProp = (): void => {
    const prop = detachHeldProp();
    if (prop) disposeVisual(prop.group);
  };
  const discarded: Array<{ group: THREE.Group; velocity: THREE.Vector3; landed: number }> = [];
  function discardHeldProp(): void {
    if (!heldProp) return;
    syncPropMesh();
    const prop = detachHeldProp()!;
    viewer.scene.attach(prop.group);
    const yaw = combatYaw();
    discarded.push({ group: prop.group, landed: 0,
      velocity: new THREE.Vector3(-Math.sin(yaw) * 2, 1.5, -Math.cos(yaw) * 2) });
    control.manual.clear();
  }
  function updateDiscarded(dt: number): void {
    for (let i = discarded.length - 1; i >= 0; i--) {
      const item = discarded[i]!, g = item.group;
      if (!item.landed) {
        g.position.addScaledVector(item.velocity, dt);
        item.velocity.y -= dt * 9.81;
        g.rotateX(8 * dt);
        const floor = groundAt(terrainMap, g.position.x, g.position.z) + 0.04;
        if (g.position.y > floor) continue;
        g.position.y = floor;
        g.rotation.set(Math.PI / 2, 0, Math.atan2(item.velocity.x, item.velocity.z));
        item.landed = sim.clock;
      }
      const opacity = Math.min(1, 1.6 - (sim.clock - item.landed) * 2);
      if (opacity <= 0) { disposeVisual(g); discarded.splice(i, 1); }
      else if (opacity < 1) g.traverse(o => {
        if (o instanceof THREE.Mesh) { o.material.transparent = true; o.material.opacity = opacity; }
      });
    }
  }
  const syncPropMesh = (): void => {
    if (!heldProp) return;
    const g = heldProp.group;
    g.visible = summonRt?.phase !== 'crouch' && summonRt?.phase !== 'brace';
    if (!g.visible) return;
    viewer.armFrames.propAnchor(sim, heldProp.kind, heldProp.hand, g.position);
    if (summonRt?.phase === 'conjure') {
      const u = Math.max(0, Math.min(1, summonRt.phaseT / summonRt.conjureT));
      const s = u * u * (3 - 2 * u);
      g.position.y = -0.45 + (g.position.y + 0.45) * s;
    }
    if (heldProp.kind === 'knife') {
      const pl = palmPoint(sim, 'l'), pr = palmPoint(sim, 'r');
      tmpPropDir.set(pl[0] - pr[0], pl[1] - pr[1], pl[2] - pr[2]);
      const ri = sim.body.indexByKey.get('palm_r')!;
      const rq = sim.body.bodies[ri]!.rotation();
      tmpPropQuat.set(rq.x, rq.y, rq.z, rq.w);
      tmpPropNormal.set(1, 0, 0).applyQuaternion(tmpPropQuat);
      tmpPropDir.addScaledVector(tmpPropNormal, -tmpPropDir.dot(tmpPropNormal));
      const tp = sim.body.torso().translation();
      tmpPropRadial.set(g.position.x - tp.x, 0, g.position.z - tp.z);
      if (tmpPropRadial.lengthSq() < 1e-6) tmpPropRadial.set(1, 0, 0);
      tmpPropRadial.normalize();
      if (tmpPropDir.lengthSq() < 1e-6) tmpPropDir.copy(tmpPropRadial);
      else tmpPropDir.normalize();
      if (tmpPropDir.dot(tmpPropRadial) < 0) tmpPropDir.negate();
      tmpPropDir.addScaledVector(tmpPropRadial, 0.25).normalize();
      if (tmpPropDir.y > 0.72) { tmpPropDir.y = 0.72; tmpPropDir.normalize(); }
      tmpPropZ.copy(tmpPropUp).addScaledVector(tmpPropDir, -tmpPropDir.y);
      if (tmpPropZ.lengthSq() < 1e-5) tmpPropZ.set(0, 0, 1).addScaledVector(tmpPropDir, -tmpPropDir.z);
      tmpPropZ.normalize();
      tmpPropX.crossVectors(tmpPropDir, tmpPropZ).normalize();
      tmpPropZ.crossVectors(tmpPropX, tmpPropDir).normalize();
      tmpPropMatrix.makeBasis(tmpPropX, tmpPropDir, tmpPropZ);
      g.quaternion.setFromRotationMatrix(tmpPropMatrix);
    } else {
      g.quaternion.identity();
    }
  };
  const maintainHeldProp = (): void => {
    if (!heldProp) return;
    const p = heldProp;
    if (p.kind === 'knife') {
      for (const sd of ['l', 'r'] as const) applyHandPose(control.manual, p.kind, p.hand, sd, 'hold');
    } else {
      applyHandPose(control.manual, p.kind, p.hand, p.hand, 'hold');
      applyHandPose(control.manual, p.kind, p.hand, p.hand === 'l' ? 'r' : 'l', 'guard');
      for (const sg of ['spine1', 'spine2', 'spine3'] as const) {
        control.manual.setAngle(sg, 1, bombAim / 3, 140, 12);
      }
    }
    // 物理负载使用当前刚体的掌心，显示滤波只作用于网格。
    tmpPropPos.set(...propAnchor(sim, p.kind, p.hand));
    const massEnv = Number(p.kind === 'knife' ? (__ENV.SQC_KNIFE_MASS ?? 1.2) : (__ENV.SQC_BOMB_MASS ?? 6.0));
    sim.heldLoad = {
      mass: Number.isFinite(massEnv) ? Math.max(0, massEnv) : 0,
      x: tmpPropPos.x, y: tmpPropPos.y, z: tmpPropPos.z,
      kind: p.kind, hand: p.hand,
    };
  };

  // ── 动作按钮 → 动作层（独立系统）──
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('#actions button'));
  const walkComBtn = document.getElementById('walkcom') as HTMLButtonElement | null;
  if (walkComBtn) {
    const modes = ['dynamic', 'calibrated', 'compare'] as const;
    let modeIdx = 0;
    walkComBtn.textContent = '步态CoM: dynamic';
    walkComBtn.addEventListener('click', () => {
      modeIdx = (modeIdx + 1) % modes.length;
      const m = modes[modeIdx]!;
      (globalThis as { __SQC_WALK_STEP_COM_MODE?: string }).__SQC_WALK_STEP_COM_MODE = m;
      walkComBtn.textContent = `步态CoM: ${m}`;
    });
  }
  const squatButton = buttons.find((b) => b.dataset.act === 'squat') ?? null;
  const jumpButton = buttons.find((b) => b.dataset.act === 'jump') ?? null;
  const dashButton = buttons.find((b) => b.dataset.act === 'dash') ?? null;
  const reassembleButton = buttons.find((b) => b.dataset.act === 'reassemble') ?? null;
  const knifeButton = buttons.find((b) => b.dataset.act === 'knife') ?? null;
  const bombButton = buttons.find((b) => b.dataset.act === 'bomb') ?? null;
  const pairBtn = buttons.find((b) => b.dataset.act === 'pairpause');
  if (pairBtn) pairBtn.textContent = `驱动层：${__ENV.SQC_PASSIVE_MODE === '1' ? '被动刚度' : 'pairPD'}`;
  const setActive = (btn?: HTMLButtonElement | null): void => {
    for (const b of buttons) {
      if (!['chaseToggle', 'freeArcToggle', 'roamToggle'].includes(b.dataset.act ?? '')) b.classList.toggle('active', b === btn);
    }
  };
  const originalSqdT = __ENV.SQD_T;
  const originalPreSquatTol = __ENV.SQC_PRE_SQUAT_TOL;
  const originalPreSquatWidth = __ENV.SQC_PRE_SQUAT_WIDTH;
  const originalPreSquatHome = __ENV.SQC_PRE_SQUAT_HOME;
  const originalPreSquatYawTol = __ENV.SQC_PRE_SQUAT_YAW_TOL;
  const originalJumpHomeTargets = __ENV.SQC_JUMP_HOME_TARGETS;
  const originalPreSpacingOnly = __ENV.SQC_PRE_SQUAT_SPACING_ONLY;
  const originalAlignConfirmShare = __ENV.SQC_FAST_ALIGN_CONFIRM_SHARE;
  const originalAlignConfirmT = __ENV.SQC_FAST_ALIGN_CONFIRM_T;
  const originalJumpAirLatK = __ENV.SQC_JUMP_AIR_LAT_K;
  let sqdTOverriddenForJump = false;
  const restoreSqdT = (): void => {
    if (!sqdTOverriddenForJump) return;
    sqdTOverriddenForJump = false;
    if (originalSqdT === undefined) delete __ENV.SQD_T;
    else __ENV.SQD_T = originalSqdT;
    if (originalPreSquatTol === undefined) delete __ENV.SQC_PRE_SQUAT_TOL;
    else __ENV.SQC_PRE_SQUAT_TOL = originalPreSquatTol;
    if (originalPreSquatWidth === undefined) delete __ENV.SQC_PRE_SQUAT_WIDTH;
    else __ENV.SQC_PRE_SQUAT_WIDTH = originalPreSquatWidth;
    if (originalPreSquatHome === undefined) delete __ENV.SQC_PRE_SQUAT_HOME;
    else __ENV.SQC_PRE_SQUAT_HOME = originalPreSquatHome;
    if (originalPreSquatYawTol === undefined) delete __ENV.SQC_PRE_SQUAT_YAW_TOL;
    else __ENV.SQC_PRE_SQUAT_YAW_TOL = originalPreSquatYawTol;
    if (originalJumpHomeTargets === undefined) delete __ENV.SQC_JUMP_HOME_TARGETS;
    else __ENV.SQC_JUMP_HOME_TARGETS = originalJumpHomeTargets;
    if (originalPreSpacingOnly === undefined) delete __ENV.SQC_PRE_SQUAT_SPACING_ONLY;
    else __ENV.SQC_PRE_SQUAT_SPACING_ONLY = originalPreSpacingOnly;
    if (originalAlignConfirmShare === undefined) delete __ENV.SQC_FAST_ALIGN_CONFIRM_SHARE;
    else __ENV.SQC_FAST_ALIGN_CONFIRM_SHARE = originalAlignConfirmShare;
    if (originalAlignConfirmT === undefined) delete __ENV.SQC_FAST_ALIGN_CONFIRM_T;
    else __ENV.SQC_FAST_ALIGN_CONFIRM_T = originalAlignConfirmT;
    if (originalJumpAirLatK === undefined) delete __ENV.SQC_JUMP_AIR_LAT_K;
    else __ENV.SQC_JUMP_AIR_LAT_K = originalJumpAirLatK;
  };

  const startSquatRequest = (name: SquatReqName, btn: HTMLButtonElement): void => {
    pendingJumpAfterCurrent = false;
    queuedJumpAt = -1;
    activeSquatName = name;
    jumpAwaitStand = false;
    supportCleanReset();
    resetRescueState();
    __ENV.SQC_AUTO_RISE_ENABLE = name === 'squat' || name === 'jump' ? '1' : '0';
    __ENV.SQC_JUMP_MODE = name === 'jump' ? '1' : '0';
    if (name === 'jump') {
      sqdTOverriddenForJump = true;
      __ENV.SQD_T = __ENV.SQC_JUMP_DESCENT_T ?? '1.0';
      __ENV.SQC_PRE_SQUAT_TOL = __ENV.SQC_JUMP_PRE_TOL ?? '0.004';
      __ENV.SQC_PRE_SQUAT_WIDTH = __ENV.SQC_JUMP_PRE_WIDTH ?? '0.32';
      __ENV.SQC_PRE_SQUAT_SPACING_ONLY = '1';
      __ENV.SQC_FAST_ALIGN_CONFIRM_SHARE = '0.05';
      __ENV.SQC_FAST_ALIGN_CONFIRM_T = '0.05';
      __ENV.SQC_JUMP_AIR_LAT_K = '0';
    } else restoreSqdT();
    squatRt = new SquatRuntime(sim, control);
    squatRt.start();
    setActive(btn);
  };
  const finishSquatRequest = (): void => {
    const wasJump = activeSquatName === 'jump';
    activeSquatName = null;
    squatRt = null;
    restoreSqdT();
    __ENV.SQC_JUMP_MODE = '0';
    if (squatButton?.classList.contains('active') || jumpButton?.classList.contains('active')) setActive(null);
    jumpAwaitStand = wasJump;
    if (pendingJumpAfterCurrent) {
      pendingJumpAfterCurrent = false;
      queuedJumpAt = sim.clock + 0.35;
    }
  };

  const startDashRequest = (btn: HTMLButtonElement): void => {
    if (dashRt || dashEnded) return;
    control.actions.abort();
    control.actions.idleEnabled = false;
    if (control.walkActive) control.cancelWalk();
    if (control.singleLegActive) control.cancelSingleLeg();
    control.manual.clear();
    resetJumpHome(sim);
    clearDashBullet();
    clearDashWall();
    if (dashButton) dashButton.textContent = '冲刺（蹲姿保持→蹲姿虚空飞行→撞墙/子弹/倒地结束）';
    const c0 = new Float64Array(3);
    sim.body.com(c0);
    const dist = Math.max(0.4, Number(__ENV.SQC_DASH_WALL_DIST ?? 20.0) || 20.0);
    const faceX = c0[0]! + dist;
    const wall = createDashWall(sim, faceX);
    dashWall = wall;
    const geo = new THREE.BoxGeometry(0.24, 2.0, 2.6);
    const group = new THREE.Group();
    const panel = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({ color: 0xc0392b, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide }),
    );
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(geo),
      new THREE.LineBasicMaterial({ color: 0xe74c3c }),
    );
    group.add(panel, edges);
    group.position.set(wall.centerX, 1.0, 0);
    viewer.actor.add(group);
    dashWallMesh = group;
    dashRt = new DashRuntime(sim, control, { wall });
    dashRt.start();
    setActive(btn);
  };
  const finishDashRequest = (): void => {
    if (!dashRt) return;
    const directed = dashRt instanceof DashAttack;
    const impact = dashRt.end === 'impact';
    dashRt.dispose();
    dashRt = null;
    clearDashBullet();
    if (impact) {
      startReassembleRequest(reassembleButton, 'impact');
      return;
    }
    if (directed) return;
    dashEnded = true;
    setActive(null);
    if (dashButton) dashButton.textContent = '冲刺（已结束，点复位重来）';
  };
  const fireDashBullet = (): void => {
    if (!(dashRt instanceof DashRuntime)) { console.log('[DASH] bullet only during manual demo'); return; }
    clearDashBullet();
    const bi = sim.body.indexByKey.get('spine3') ?? sim.body.indexByKey.get('torso');
    if (bi === undefined) return;
    const tp = sim.body.bodies[bi]!.translation();
    const c = new Float64Array(3); sim.body.com(c);
    const from = { x: tp.x + 0.9, y: tp.y + 0.15, z: 0.85 };
    const to = { x: tp.x + 0.12, y: tp.y, z: 0 };
    const bullet = createDashBullet(sim, from, to, 26, 0.07);
    dashBullet = bullet;
    dashBulletAt = sim.clock;
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.07, 12, 8),
      new THREE.MeshBasicMaterial({ color: 0xffdd55 }),
    );
    mesh.position.set(from.x, from.y, from.z);
    viewer.actor.add(mesh);
    dashBulletMesh = mesh;
    dashRt.setBullet(bullet.collider, bullet.dir);
    console.log('[DASH] bullet fired');
  };

  const finishSummonRequest = (): void => {
    if (!summonRt) return;
    summonRt.dispose();
    summonRt = null;
    setActive(null);
  };
  const startSummonRequest = (kind: SummonKind, btn: HTMLButtonElement | null, inPlace = false): boolean => {
    if (summonRt || armorRt || dashRt || squatRt || jumpFlight || combatDirector?.active) return false;
    const c0 = new Float64Array(3);
    sim.body.com(c0);
    if (sim.controller !== control || c0[1]! < 0.82) return false;
    discardHeldProp();
    wavesWithSword = stepsWithSword = stepsAtWaveEnd = 0;
    stepsAfterBomb = null;
    pendingJumpAfterCurrent = false;
    queuedJumpAt = -1;
    jumpAwaitStand = false;
    pendingSquat = null;
    pendingSquatBtn = null;
    pendingSquatReadyT = -1;
    activeSquatName = null;
    dashEnded = false;
    appDisturbance.stop();
    clearDashBullet();
    clearDashWall();
    delete (globalThis as { __SQC_DASH_STATE?: unknown }).__SQC_DASH_STATE;
    const ho = __ENV.SQC_SUMMON_HAND === 'l' || __ENV.SQC_SUMMON_HAND === 'r'
      ? __ENV.SQC_SUMMON_HAND as 'l' | 'r' : undefined;
    const rt = new SummonRuntime(sim, control, inPlace
      ? { kind, hand: 'r', inPlace, crouchP: 0.7, descentT: 0.7, conjureT: 0.4, grabT: 0.16, riseT: 0.95, holdT: 0.25 }
      : { kind, hand: ho });
    const group = makePropMesh(kind);
    group.visible = false;
    viewer.actor.add(group);
    heldProp = { kind, hand: rt.hand, group };
    summonRt = rt;
    setActive(btn);
    console.log(`[SUMMON] start ${kind} hand=${rt.hand}`);
    rt.start();
    return true;
  };

  const finishReassembleRequest = (): void => {
    if (!armorRt) return;
    armorRt.dispose();
    armorRt = null;
    clearArmorFragments();
    viewer.showTextures = true;
    setActive(null);
    if (dashButton) dashButton.textContent = '冲刺（蹲姿保持→蹲姿虚空飞行→撞墙/子弹/倒地结束）';
  };
  function resetActorActions(): void {
    // 所有 owner 在释放旧物理世界前退出。保留场景、玩家状态、开关和已发出的投掷物。
    appDisturbance.stop();
    summonRt?.dispose();
    summonRt = null;
    clearHeldProp();
    clearJumpFlight();
    dashCleanup?.();
    restoreSqdT();
    __ENV.SQC_JUMP_MODE = '0';
    squatRt = court = null;
    pendingJumpAfterCurrent = jumpAwaitStand = false;
    queuedJumpAt = jumpStandReadyAt = pendingSquatReadyT = -1;
    pendingSquat = pendingSquatBtn = activeSquatName = null;
    fallDownT = 0;
    if (posePreview) {
      posePreview = false;
      if (overlay) { viewer.actor.remove(overlay); overlay.geometry.dispose(); overlay = null; }
      const button = buttons.find(b => b.dataset.act === 'posepreview');
      if (button) button.textContent = '姿势预览：关';
    }
    if (upperGravityZero) setUpperGravityZero(false);
    combatDirector?.reset();
    combatApproachActive = false;
    meleeEnd = combatLowerIdleAt = combatChargeLastPulse = -99;
    bombAim = 0;
    combatAttackHand = 'r';
    nextRanged = 'swordWave';
    wavesWithSword = stepsWithSword = stepsAtWaveEnd = 0;
    stepsAfterBomb = null;
    if (combatChargeBeam) combatChargeBeam.visible = false;
    if (combatPredictMarker) combatPredictMarker.visible = false;
    walking = freePlan = freeStream = null;
    freeCompleted = freeArcNextAt = 0;
    recentCycles.length = 0;
    pace = walkPace(recentCycles);
    freeFailure = null;
    clearFreeArcVisual();
    watchdog.reset();
    haimaoPilot.reset();
    pilotState = haimaoPilot.getState();
    chaseDirector.reset();
    chaseAwaitStand = chaseEnabled;
    chasePath.clear();
    chaseLockRing.visible = false;
    rebuildSim();
    if (dashButton) dashButton.textContent = '冲刺（蹲姿保持→蹲姿虚空飞行→撞墙/子弹/倒地结束）';
  }

  const startReassembleRequest = (btn: HTMLButtonElement | null, cause: NonNullable<ReassembleOptions['cause']>): void => {
    if (armorRt) {
      if (cause !== 'stuck') return;
      armorRt.dispose();
      armorRt = null;
      clearArmorFragments();
    }
    const p = combatRobotPos();
    const at = recoveryPoint(terrainMap, p, support.standingY);
    const yaw = chaseEnabled ? combatYaw() : 0;
    const face = chaseEnabled ? () => roamer : undefined;
    console.log(`[REASSEMBLE] ${cause} at (${at.x.toFixed(2)}, ${at.z.toFixed(2)})`);
    buildArmorFragments(at.x, at.z);
    for (const f of armorFragments) f.snapPos.y += support.y - at.y;
    resetActorActions();
    support.reset(terrainMap, at);
    viewer.showTextures = false;
    armorRt = new ReassembleRuntime(sim, control, { targetX: at.x, targetZ: at.z, yaw, face, cause });
    armorRt.start();
    setActive(btn);
  };
  function checkActionProgress(advanced: boolean): void {
    if (String(__ENV.SQC_AUTO_REASSEMBLE ?? '1') === '0') { watchdog.reset(); return; }
    const observe = (owner: object | string | null, label = '', stage = '') => {
      if (watchdog.update(DT, owner, label, stage)) {
        console.warn('[REASSEMBLE] 动作停滞 5s', label, stage);
        startReassembleRequest(reassembleButton, 'stuck');
      }
    };
    // 每次真正消费一个物理拍后调用。即使执行器漏掉 advance，也能退出，暂停时不计时。
    if (!advanced) return observe('clock', '物理时钟');
    if (armorRt) return observe(armorRt, '重组', armorRt.phase);
    if (dashRt instanceof DashAttack) {
      const m = dashRt.motion;
      return observe(dashRt, '冲刺', m.phase === 'approach' ? '接近/' + Math.floor(m.travelled / 5) : m.phase);
    }
    if (jumpFlight) return observe(jumpFlight, actionNames[jumpFlight.action.kind], jumpFlight.phase);
    // 同步挥剑时，下肢按真实准备、摆腿、触地、接重推进。上身收招不能掩盖停住的脚。
    if (control.walkActive) return observe('walk/' + control.walkId + '/' + control.walkStepsDone,
      '行走', control.walkPhase ?? 'start');
    if (combatDirector?.active) return observe(combatDirector.active, '攻击', combatDirector.active.released ? '收招' : '起手');
    if (summonRt) return observe(summonRt, '召唤', summonRt.phase);
    const debug = globalThis as { __SQC_DASH_STATE?: { phase?: string }; __SQC_JUMP_STATE?: { phase?: string } };
    if (dashRt) return observe(dashRt, '演示冲刺', debug.__SQC_DASH_STATE?.phase);
    if (squatRt && activeSquatName !== 'squatdown') {
      return observe(squatRt, '蹲起', debug.__SQC_JUMP_STATE?.phase ?? (squatRt.handoffT < 0 ? '下蹲' : '起立'));
    }
    if (jumpAwaitStand || pendingSquat || queuedJumpAt >= 0) return observe('handoff', '等待交接');
    if (control.standTurnBusy) return observe('turn', '转身');
    if (chaseEnabled && !squatRt && (chaseAwaitStand || pilotState.mode === 'wait_ready' || pilotState.mode === 'wait_stop')) {
      return observe('ready', '等待站稳');
    }
    observe(null);
  }

  const checkAutoReassemble = (dt: number): void => {
    if (String(__ENV.SQC_AUTO_REASSEMBLE ?? '1') === '0') { fallDownT = 0; return; }
    if (armorRt || sim.controlledFlight) { fallDownT = 0; return; }
    const c = new Float64Array(3);
    sim.body.com(c);
    const tv = sim.body.torso().linvel();
    const speed = Math.hypot(tv.x, tv.y, tv.z);
    // 先确认已经倒地，再等一会儿（默认 1.8s）才自动裂解重组。
    const fallen = (sim.controller === null && c[1]! < 0.46 && speed < 2.2)
      || (c[1]! < 0.38 && speed < 1.5);
    if (fallen) fallDownT += dt; else fallDownT = 0;
    const delay = Math.max(0.1, Number(__ENV.SQC_AUTO_REASSEMBLE_DELAY ?? 1.8) || 1.8);
    if (fallDownT >= delay) {
      fallDownT = 0;
      startReassembleRequest(reassembleButton, 'fall');
    }
  };

  async function act(name: string, btn: HTMLButtonElement): Promise<void> {
    if (name === 'knife' || name === 'bomb') { startSummonRequest(name, btn); return; }
    if (name === 'bullet') { fireDashBullet(); return; }
    if (name === 'combatAuto') { combatToggleAuto(btn); return; }
    if (name === 'combatAttack') { combatRequestManualAttack(); return; }
    if (name === 'combatBall') { if (combatArena) { const b = combatArena.spawnBall(); combatSpawnBallVisual(b); } return; }
    if (name === 'combatBall10' || name === 'combatBall20' || name === 'combatBall40') {
      if (combatArena) {
        const x = name === 'combatBall10' ? 10 : name === 'combatBall20' ? 20 : 40;
        const b = combatArena.spawnBall({ x, z: (Math.random() - 0.5) * 0.9 });
        combatSpawnBallVisual(b);
      }
      return;
    }
    if (name === 'combatClear') { combatClearAll(); return; }
    if (terrainRunAction(name)) return;
    if (name === 'reassemble') { startReassembleRequest(btn, 'manual'); return; }
    if (jumpFlight && name !== 'reset') return;
    if (summonRt && name !== 'reset') { console.log('[SUMMON] busy'); return; }
    if (armorRt && name !== 'reset') { console.log('[REASSEMBLE] busy'); return; }
    if (dashRt && name !== 'dash' && name !== 'reset') { console.log('[DASH] busy'); return; }
    if (dashEnded && name !== 'reset') { if (name === 'dash') console.log('[DASH] ended - press reset'); return; }
    if (squatRt && name !== 'jump' && name !== 'reset') { console.log('[SQUAT] busy'); return; }
    const CARRY_ACTIONS = new Set([
      'slsR', 'slsL', 'walk', 'walkcycle', 'walkcycleL', 'walkapp', 'walkstop',
      'standTurnL', 'standTurnR', 'turnInL', 'turnInR', 'turnArcL', 'turnArcR',
    ]);
    const bombAimAct = name === 'aimL' ? -1 : name === 'aimR' ? 1 : name === 'aimC' ? 0 : null;
    if (bombAimAct !== null) {
      if (!heldProp || heldProp.kind !== 'bomb') return;
      bombAim = name === 'aimC' ? 0 : Math.max(-0.72, Math.min(0.72, bombAim + bombAimAct * 0.18));
      maintainHeldProp();
      return;
    }
    if (heldProp?.kind === 'bomb' && (name === 'standTurnL' || name === 'standTurnR')) {
      bombAim = Math.max(-0.72, Math.min(0.72, bombAim + (name === 'standTurnL' ? -1 : 1) * 0.18));
      maintainHeldProp();
      return;
    }
    const startsWalk = name === 'walkapp' || name === 'walkcycle' || name === 'walkcycleL'
      || name === 'turnInL' || name === 'turnInR' || name === 'turnArcL' || name === 'turnArcR';
    if (startsWalk && (control.walkActive || control.singleLegActive || control.standTurnBusy)) {
      console.log('[WALK] busy lower-body motion');
      return;
    }
    const carryingAction = !!heldProp && heldProp.kind === 'knife' && CARRY_ACTIONS.has(name);
    if (heldProp && !carryingAction) { clearHeldProp(); control.manual.clear(); }
    if (name !== 'jump' && name !== 'dash') resetJumpHome(sim);
    if (name === 'jump' && (squatRt || jumpAwaitStand)) {
      if (squatRt) {
        pendingJumpAfterCurrent = true;
        console.log('[JUMP] queued after current action');
      } else {
        if (queuedJumpAt < 0) queuedJumpAt = sim.clock + 0.35;
        console.log('[JUMP] queued after stand handoff');
      }
      return;
    }
    if (jumpAwaitStand && (name === 'squat' || name === 'squatdown') && !squatRt) {
      pendingSquat = name;
      pendingSquatBtn = btn;
      pendingSquatReadyT = -1;
      setActive(btn);
      return;
    }
    const isSquatReq = name === 'squat' || name === 'squatdown' || name === 'jump';
    if (name !== 'jump') { pendingJumpAfterCurrent = false; queuedJumpAt = -1; }
    if (!isSquatReq) { pendingSquat = null; pendingSquatBtn = null; pendingSquatReadyT = -1; }
    if (name !== 'squatdown') squatRt = null;
    if (name !== 'court' && name !== 'writerdbg') court = null;
    const stepping = ['slsR', 'slsL', 'walk', 'walkcycle', 'walkcycleL', 'walkapp', 'walkstop', 'turnInL', 'turnInR', 'turnArcL', 'turnArcR'].includes(name);
    if (name !== 'walkapp') appDisturbance.stop();
    if (isSquatReq && control.standTurnBusy) {
      console.log('[SQUAT] busy stand turn');
      return;
    }
    if (isSquatReq && (control.walkActive || control.singleLegActive)) {
      if (control.walkActive) control.stopWalk();
      pendingSquat = name as SquatReqName;
      pendingSquatBtn = btn;
      pendingSquatReadyT = -1;
      setActive(btn);
      return;
    }
    const needsStand = name === 'bow' || name === 'push' || name.startsWith('g:')
      || name === 'standTurnL' || name === 'standTurnR';
    if (needsStand && (control.walkActive || control.singleLegActive || control.standTurnBusy)) {
      console.log('[ACTION] busy lower-body motion');
      return;
    }
    if ((name === 'slsR' || name === 'slsL') && control.standTurnBusy) {
      console.log('[ACTION] busy stand turn');
      return;
    }
    if (!stepping && control.singleLegActive) control.cancelSingleLeg();
    if (!stepping && control.walkActive) control.cancelWalk();
    switch (name) {
      case 'bow':
        control.actions.playPart('鞠躬');   // ★ 新动作层（用户：旧关键帧遗留→重写）
        setActive(btn);
        break;
      case 'walk': {
        control.actions.abort();
        control.actions.idleEnabled = false;
        const ok = control.startWalk('r');
        setActive(ok ? btn : null);
        break;
      }
      case 'walkcycleL':
      case 'walkcycle': {
        if (control.startWalk(name === 'walkcycleL' ? 'l' : 'r', true)) setActive(btn);
        break;
      }
      case 'walkapp': {
        const ok = control.startWalk('r', true, { targetSpeed: 0.20, stage2: true, app: true, maxSteps: 20 });
        if (ok) {
          // 扰动暂不启用：先完成无扰动 1/4 速，扰动入口保留但默认关闭。
          appDisturbance.stop();
          setActive(btn);
        } else {
          appDisturbance.stop();
          setActive(null);
        }
        break;
      }
      case 'walkstop': {
        appDisturbance.stop();
        stopWalking();
        setActive(null);
        break;
      }
      case 'standTurnL':
      case 'standTurnR': {
        appDisturbance.stop();
        if (control.walkActive) control.cancelWalk();
        if (control.singleLegActive) control.cancelSingleLeg();
        if (heldProp) {
          const ccw = name === 'standTurnL';
          const ok = startTurn('in-place', ccw ? 'ccw' : 'cw', {
            targetYaw: (ccw ? -40 : 40) * Math.PI / 180,
            stance: heldProp.kind === 'bomb' ? heldProp.hand : undefined,
          });
          setActive(ok ? btn : null);
          break;
        }
        const ok = control.startStandTurn({
          hipYaw: (name === 'standTurnL' ? 40 : -40) * Math.PI / 180,
          duration: 2.0,
          ankleYawShare: 0.15,
          ankleRollComp: 0.5,
        });
        setActive(ok ? btn : null);
        break;
      }
      case 'turnInL':
      case 'turnInR':
      case 'turnArcL':
      case 'turnArcR': {
        appDisturbance.stop();
        const arc = name.startsWith('turnArc');
        const dir = name.endsWith('L') ? 'ccw' as const : 'cw' as const;
        const carryStance = arc && heldProp?.kind === 'bomb'
          ? (heldProp.hand === 'l' ? 'r' : 'l')
          : undefined;
        const ok = startTurn(arc ? 'arc' : 'in-place', dir, carryStance ? { stance: carryStance } : undefined);
        setActive(ok ? btn : null);
        break;
      }
      case 'slsR':
      case 'slsL': {
        const side = name === 'slsL' ? 'l' : 'r';
        const status = control.requestSingleLegStep(side);
        if (status === 'started' || status === 'queued') {
          if (status === 'started') {
            control.actions.abort();
            control.actions.idleEnabled = false;
          }
          setActive(btn);
        }
        break;
      }
      case 'push':
        control.actions.play('pushRise');   // ★ 旧路径（新层腿力矩实测侧向失稳——腿发力需蹲的专项）
        setActive(btn);
        break;
      case 'squat': {
        pendingSquat = null; pendingSquatBtn = null; pendingSquatReadyT = -1;
        startSquatRequest('squat', btn);
        break;
      }
      case 'jump': {
        pendingSquat = null; pendingSquatBtn = null; pendingSquatReadyT = -1;
        startSquatRequest('jump', btn);
        break;
      }
      case 'dash': {
        pendingSquat = null; pendingSquatBtn = null; pendingSquatReadyT = -1;
        startDashRequest(btn);
        break;
      }
      case 'g:对折': case 'g:举手': case 'g:叉腰': case 'g:抱胸': case 'g:摸头': case 'g:摸脸':
      case 'g:甩头': case 'g:晃臂': case 'g:转体': case 'g:重心移':
        control.actions.playPart(name.slice(2));
        setActive(btn);
        break;
      case 'posepreview': {
        // ★ 用户：'连重力也不要，浮在天上，只要姿势'——零重力姿势预览
        posePreview = !posePreview;
        if (posePreview) {
          sim.setGravityZero();
          // ★ 只关受力层（控制器留着——手动弹簧在控制器里，关了就没人摆姿势）
          control.warner.opt.gravityComp = false;   // 关重力补偿
          control.actions.abort();                  // ★ 用户：'除了蹲下的姿态以外别再写任何动作'
          control.actions.idleEnabled = false;
          drawPoseOverlay();   // ★ 画设想骨架
          // ★★ 正确序列（用户：'腰弯不下去'真身=被动刚度把腿拉回站立）：
          //   ① 先手动摆到红骨架姿势（硬弹簧）
          for (const sd of ['l', 'r'] as const) {
            control.manual.setAngle(`hip_${sd}`, 2, 0.65, 2000, 80);
            control.manual.setAngle(`knee_${sd}`, 2, -2.4, 2000, 80);
            control.manual.setAngle(`foot_${sd}`, 2, 0.0, 2000, 80);   // ★ 脚底朝下承重（用户）
            control.manual.setAngle(`hip_${sd}`, 0, sd === 'l' ? 0.15 : -0.15, 2000, 80);   // ★ 收回外撇
          }
          //   ② 1.5s 后（姿势到位）：重捕获被动基准（站立S→蹲姿）→ 交给回正力
          window.setTimeout(() => {
            if (!posePreview) return;
            sim.switchPoseState('squat');         // ★★ 原子切换（用户架构：所有层一次切完）
            control.warner.setComTarget(baseParams().comX, 0);   // ★ CoM 状态参数
            for (const sd of ['l', 'r'] as const) {
              control.manual.clearAngle(`hip_${sd}`, 2);
              control.manual.clearAngle(`knee_${sd}`, 2);
              control.manual.clearAngle(`foot_${sd}`, 2);
              control.manual.clearAngle(`hip_${sd}`, 0);
            }
          }, 1500);
        } else {
          sim.setGravity(-9.81);
          control.warner.opt.gravityComp = true;
          control.actions.idleEnabled = true;
          setBaseState('stand');
          if (overlay) { viewer.actor.remove(overlay); overlay.geometry.dispose(); overlay = null; }
          for (const sd of ['l', 'r'] as const) {
            control.manual.clearAngle(`hip_${sd}`, 2);
            control.manual.clearAngle(`knee_${sd}`, 2);
            control.manual.clearAngle(`foot_${sd}`, 2);
            control.manual.clearAngle(`hip_${sd}`, 0);
          }

        }
        btn.textContent = `姿势预览：${posePreview ? '开' : '关'}`;
        setActive(posePreview ? btn : null);
        break;
      }
      case 'pairpause': {
        const on = __ENV.SQC_PASSIVE_MODE !== '1';
        __ENV.SQC_PASSIVE_MODE = on ? '1' : '0';
        __ENV.SQC_PASSIVE_ONLY = on ? '1' : '0';
        __ENV.SQC_JOINT_LOAD = on ? '1' : '0';
        __ENV.SQC_PB_C_LOAD = '5';
        __ENV.SQC_PASSIVE_B = '2';
        __ENV.SQC_PA_K = '100';
        __ENV.SQC_PA_B = '4';
        __ENV.SQC_PA_CAP = '5';
        __ENV.SQC_LEG_UP = '50';
        __ENV.SQC_LEG_SIGN = '-1';
        __ENV.SQC_LEG_SHARE_A = '2';
        __ENV.SQC_LEG_SHARE_K = '0.5';
        __ENV.SQC_PAIR_OFF = '0';
        __ENV.SQC_SAG_PASSIVE = '0';
        btn.textContent = `驱动层：${on ? '被动刚度' : 'pairPD'}`;
        setActive(on ? btn : null);
        break;
      }
      case 'squatstate': {
        // ★ 用户：蹲下状态——'先进入姿势之后再接受受力'（瞬移姿势→释放给三层）
        const on = baseState() === 'squat';
        if (!on) {
          // ① 先姿势：手动直接摆到蹲姿态（强弹簧瞬移；同时标记让位=三层暂不施力）
          for (const sd of ['l', 'r'] as const) {
            control.manual.setAngle(`hip_${sd}`, 2, 1.0, 400, 50);
            control.manual.setAngle(`knee_${sd}`, 2, -1.0, 400, 50);
            control.manual.setAngle(`foot_${sd}`, 2, -0.3, 400, 50);
          }
          // ② 后受力：0.5s 后释放手动→三层架构（squat 表）接管
          window.setTimeout(() => {
            for (const sd of ['l', 'r'] as const) {
              control.manual.clearAngle(`hip_${sd}`, 2);
              control.manual.clearAngle(`knee_${sd}`, 2);
              control.manual.clearAngle(`foot_${sd}`, 2);
            }
            setBaseState('squat');
          }, 700);
        } else {
          setBaseState('stand');
        }
        btn.textContent = `蹲下状态：${on ? '关' : '开'}`;
        setActive(on ? null : btn);
        break;
      }
      case 'idle':
        control.actions.idleEnabled = !control.actions.idleEnabled;
        btn.textContent = `空闲行为：${control.actions.idleEnabled ? '开' : '关'}`;
        setActive(control.actions.idleEnabled ? btn : null);
        break;
      case 'reflex': {
        // ★ 2026-10-16 用户："加按钮，手动开关反射"——__PRED_OFF_RT 运行时开关（预测层整段暂停）
        const g = globalThis as { __PRED_OFF_RT?: boolean };
        g.__PRED_OFF_RT = !(g.__PRED_OFF_RT === true);
        const off = g.__PRED_OFF_RT === true;
        btn.textContent = `反射：${off ? '关' : '开'}`;
        setActive(off ? null : btn);
        break;
      }
      case 'limp':
        control.actions.abort();
        control.manual.clear();
        sim.controller = null;              // 松手：控制模块全撤
        setActive(btn);
        break;
      case 'noupper': {
        const on = !upperGravityZero;
        setUpperGravityZero(on);
        btn.textContent = `上身重力：${on ? '0' : '正常'}`;
        setActive(on ? btn : null);
        break;
      }
      case 'reset':
        armorRt?.dispose();
        armorRt = null;
        clearArmorFragments();
        viewer.showTextures = true;
        resetActorActions();
        cooldowns.reset();
        nextRanged = 'swordWave';
        control.resetToDefaultStand();
        support.reset(terrainMap, combatRobotPos());
        resetRoamer();
        terrainClock = gameClock = sim.clock;
        checkRandom = seededRandom(checkSeed);
        setActive(btn);
        break;
      case 'squatdown': {
        pendingSquat = null; pendingSquatBtn = null; pendingSquatReadyT = -1;
        startSquatRequest('squatdown', btn);
        break;
      }
      case 'writerdbg': {
        const on = __ENV.WR_DBG !== '1';
        __ENV.WR_DBG = on ? '1' : '0';
        btn.textContent = on ? '写手审计：开' : '写手审计：关';
        console.log(`[WRITER] WR_DBG=${__ENV.WR_DBG}`);
        break;
      }
    }
    if (carryingAction && heldProp) maintainHeldProp();
  }
  // ── 战斗靶场（攻击 / 移动两类动作）──────────────────────────────
  function combatWrap(a: number): number { return Math.atan2(Math.sin(a), Math.cos(a)); }
  function combatYaw(): number {
    const ti = sim.body.indexByKey.get('torso');
    const yaw = ti === undefined ? 0 : worldAngles(sim.body.bodies[ti]!.rotation())[1];
    return combatWrap(yaw + (summonRt?.frame?.yaw ?? 0));
  }
  function combatRobotPos(): { x: number; y: number; z: number } {
    const c = new Float64Array(3); sim.body.com(c);
    const f = summonRt?.frame;
    if (!f) return { x: c[0]!, y: c[1]!, z: c[2]! };
    const dx = c[0]!, dz = c[2]!, cs = Math.cos(f.yaw), sn = Math.sin(f.yaw);
    return { x: f.x + cs * dx + sn * dz, y: c[1]!, z: f.z - sn * dx + cs * dz };
  }
  const combatColors = [0xff5a3c, 0xffb020, 0x36c5f0, 0xd95bff];
  const combatTargetVisuals = new Map<number, { group: THREE.Group; mat: THREE.MeshBasicMaterial; radius: number; color: number }>();
  const combatProjectileVisuals = new Map<number, THREE.Object3D>();
  const combatWaveTrailAt = new Map<number, number>();
  const combatFxList: Array<{ obj: THREE.Object3D; mat: THREE.Material & { opacity: number; transparent: boolean }; age: number; life: number; grow: number; fade: number; spin?: number; delay?: number; vel?: THREE.Vector3; baseOpacity?: number }> = [];
  const combatBombTrailAt = new Map<number, number>();
  let combatPredictMarker: THREE.Mesh | null = null;
  let combatChargeBeam: THREE.Mesh | null = null;
  let combatChargeLastPulse = -99;
  let combatLowerIdleAt = -99;
  let meleeEnd = -99;
  let combatLastHpText = '';

  function combatSpawnBallVisual(ball: { id: number; color: number; radius: number }): void {
    if (combatTargetVisuals.has(ball.id)) return;
    const g = new THREE.Group();
    const color = combatColors[ball.id % combatColors.length] ?? 0xff5a3c;
    const mat = new THREE.MeshBasicMaterial({ color });
    const body = new THREE.Mesh(new THREE.SphereGeometry(ball.radius, 20, 14), mat);
    g.add(body);
    const band = new THREE.Mesh(
      new THREE.TorusGeometry(ball.radius * 1.02, ball.radius * 0.08, 6, 24),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.75 }),
    );
    band.rotation.x = Math.PI / 2;
    g.add(band);
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(ball.radius * 1.1, ball.radius * 1.25, 20),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.45, side: THREE.DoubleSide }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = -ball.radius + 0.12;
    g.add(ring);
    viewer.scene.add(g);
    combatTargetVisuals.set(ball.id, { group: g, mat, radius: ball.radius, color });
  }

  function combatFxRing(x: number, z: number, color: number, radius: number, life = 0.35, y = 0.04): void {
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false });
    const mesh = new THREE.Mesh(new THREE.RingGeometry(radius * 0.78, radius, 32), mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(x, groundAt(terrainMap, x, z) + y, z);
    viewer.scene.add(mesh);
    combatFxList.push({ obj: mesh, mat, age: 0, life, grow: 1.35, fade: 1 });
  }

  function combatFxSphere(x: number, y: number, z: number, color: number, radius: number, life = 0.4, grow = 2.0, opacity = 0.55, delay = 0, vel?: THREE.Vector3): void {
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending });
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 16, 10), mat);
    mesh.position.set(x, y, z);
    mesh.visible = delay <= 0;
    viewer.scene.add(mesh);
    combatFxList.push({ obj: mesh, mat, age: 0, life, grow, fade: 1, delay, vel, baseOpacity: opacity });
  }

  /** 挥砍：竖直/斜向大弧光 + 残影层 + 火星；朝角色面向方向展开。 */
  function combatFxArc(origin: { x: number; z: number }, yaw: number, radius: number, color: number): void {
    const fx = origin.x + Math.cos(yaw) * 0.56;
    const fz = origin.z - Math.sin(yaw) * 0.56;
    const layers: Array<{ inner: number; outer: number; color: number; opacity: number; delay: number; sweep: number; tilt: number; grow: number; life: number }> = [
      { inner: radius * 0.5, outer: radius * 1.06, color, opacity: 0.55, delay: 0, sweep: 2.15, tilt: 0.78, grow: 1.38, life: 0.38 },
      { inner: radius * 0.68, outer: radius * 1.02, color: 0xffffff, opacity: 0.9, delay: 0.025, sweep: 2.05, tilt: 0.86, grow: 1.3, life: 0.3 },
      { inner: radius * 0.82, outer: radius * 0.98, color: 0xeaffff, opacity: 0.95, delay: 0.05, sweep: 1.9, tilt: 0.94, grow: 1.22, life: 0.22 },
    ];
    for (const L of layers) {
      const mat = new THREE.MeshBasicMaterial({ color: L.color, transparent: true, opacity: L.opacity, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
      const mesh = new THREE.Mesh(new THREE.RingGeometry(L.inner, L.outer, 40, 1, -0.95, L.sweep), mat);
      mesh.position.set(fx, support.y + 1.02, fz);
      mesh.rotation.order = 'YXZ';
      mesh.rotation.y = yaw;
      mesh.rotation.z = L.tilt;
      mesh.visible = L.delay <= 0;
      viewer.scene.add(mesh);
      combatFxList.push({ obj: mesh, mat, age: 0, life: L.life, grow: L.grow, fade: 1, delay: L.delay, baseOpacity: L.opacity });
    }
    for (let k = 0; k < 6; k++) {
      const a = 0.55 + k * 0.28;
      const rr = radius * (0.72 + 0.08 * (k % 3));
      const px = origin.x + Math.cos(yaw) * (0.5 + Math.cos(a) * rr);
      const pz = origin.z - Math.sin(yaw) * (0.5 + Math.cos(a) * rr) - Math.sin(yaw) * 0;
      const py = support.y + 1.02 + Math.sin(a) * rr * 0.8;
      combatFxSphere(px, py, pz, k % 2 ? 0xffffff : color, 0.035, 0.22, 0.7, 0.85, 0.05 + k * 0.012);
    }
  }

  function combatFxDash(from: { x: number; z: number }, to: { x: number; z: number }): void {
    const dx = to.x - from.x, dz = to.z - from.z;
    const len = Math.hypot(dx, dz) || 0.1;
    const midX = (from.x + to.x) / 2, midZ = (from.z + to.z) / 2;
    const mat = new THREE.MeshBasicMaterial({ color: 0x54e6ff, transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.AdditiveBlending });
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.3, len, 8, 1, true), mat);
    mesh.position.set(midX, support.y + 0.55, midZ);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, 0, dz / len));
    viewer.scene.add(mesh);
    combatFxList.push({ obj: mesh, mat, age: 0, life: 0.28, grow: 1.0, fade: 1.5 });
    combatFxRing(to.x, to.z, 0x54e6ff, 1.0, 0.32);
    combatFxSphere(midX, support.y + 0.6, midZ, 0x8ff4ff, 0.45, 0.24, 1.6);
  }

  function combatSpawnProjectileVisual(p: { id: number; kind: 'swordWave' | 'bomb' }): void {
    if (combatProjectileVisuals.has(p.id)) return;
    if (p.kind === 'swordWave') {
      const g = new THREE.Group();
      const outer = new THREE.Mesh(
        new THREE.RingGeometry(0.26, 0.66, 36, 1, -0.95, 1.9),
        new THREE.MeshBasicMaterial({ color: 0x4fe8ff, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }),
      );
      const mid = new THREE.Mesh(
        new THREE.RingGeometry(0.38, 0.58, 32, 1, -0.88, 1.76),
        new THREE.MeshBasicMaterial({ color: 0xbffaff, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }),
      );
      const core = new THREE.Mesh(
        new THREE.RingGeometry(0.49, 0.56, 28, 1, -0.75, 1.5),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }),
      );
      g.add(outer, mid, core);
      const halo = new THREE.Mesh(new THREE.SphereGeometry(0.3, 12, 8), new THREE.MeshBasicMaterial({ color: 0x8ff4ff, transparent: true, opacity: 0.25, depthWrite: false, blending: THREE.AdditiveBlending }));
      g.add(halo);
      viewer.scene.add(g);
      combatProjectileVisuals.set(p.id, g);
      return;
    }
    const mat = new THREE.MeshBasicMaterial({ color: 0x2b2b33 });
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.15, 14, 10), mat);
    viewer.scene.add(mesh);
    combatProjectileVisuals.set(p.id, mesh);
  }

  function combatHandleEvent(ev: { type: string; hit?: { kind: string; targetId: number; x: number; z: number; damage: number; hp: number; maxHp: number; killed: boolean }; targetId?: number; x?: number; z?: number; radius?: number; by?: string; kind?: string }): void {
    if (ev.type === 'hit' && ev.hit) {
      const h = ev.hit;
      combatFxRing(h.x, h.z, 0xffd166, Math.max(0.32, 0.22 + h.damage * 0.008), 0.26);
      combatFxSphere(h.x, groundAt(terrainMap, h.x, h.z) + 0.25, h.z, 0xfff0b0, 0.12, 0.18, 2.4);
      combatLastHpText = `最近命中: ${h.kind} -${h.damage} → 靶${h.targetId} HP ${h.hp}/${h.maxHp}${h.killed ? '（击杀）' : ''}`;
    } else if (ev.type === 'kill' && ev.x !== undefined && ev.z !== undefined) {
      combatFxRing(ev.x, ev.z, 0xffffff, 0.7, 0.45);
    } else if (ev.type === 'explode') {
      const kind = ev.kind ?? 'punch';
      const color = kind === 'swordWave' ? 0x66efff : kind === 'bombThrow' ? 0xff8a3c : kind === 'dashImpact' ? 0x54e6ff : kind === 'swordSlash' ? 0xffd166 : 0xfff0b0;
      const rad = ev.radius ?? 0.6;
      combatFxRing(ev.x ?? 0, ev.z ?? 0, color, rad, kind === 'bombThrow' ? 0.55 : 0.34);
      if (kind === 'bombThrow') {
        const ex = ev.x ?? 0, ez = ev.z ?? 0, y = groundAt(terrainMap, ex, ez);
        combatFxSphere(ex, y + 0.38, ez, 0xff5a1f, 0.42, 0.55, 3.0, 0.65);
        combatFxSphere(ex, y + 0.42, ez, 0xffb347, 0.3, 0.42, 2.6, 0.75);
        combatFxSphere(ex, y + 0.5, ez, 0xfff3b0, 0.2, 0.28, 2.0, 0.9);
        combatFxRing(ex, ez, 0xffd166, rad * 0.8, 0.46, 0.08);
        combatFxRing(ex, ez, 0xff7b2e, rad, 0.62, 0.05);
        for (let k = 0; k < 10; k++) {
          const a = (k / 10) * Math.PI * 2 + 0.3;
          const speed = 1.1 + (k % 3) * 0.45;
          const v = new THREE.Vector3(Math.cos(a) * speed, 0.9 + (k % 4) * 0.35, Math.sin(a) * speed);
          combatFxSphere(ex, y + 0.25, ez, k % 2 ? 0xffd166 : 0xff7b2e, 0.055, 0.5, 0.35, 0.95, 0.02, v);
        }
      }
    }
  }

  const combatWalkBtn = document.querySelector<HTMLButtonElement>('[data-act="walkapp"]');
  combatArena = new CombatArena({ autoRespawn: true, groundAt: (x, z) => groundAt(terrainMap, x, z) });
  const combatHost = {
    getPose: () => { const p = combatRobotPos(); return { x: p.x, z: p.z, yaw: combatYaw() }; },
    getHand: (kind: 'knife' | 'bomb' | 'none') => {
      if (kind === 'knife' && heldProp?.kind === 'knife') { const a = propAnchor(sim, 'knife', 'r'); return { x: a[0], y: a[1] + support.y, z: a[2] }; }
      if (kind === 'bomb' && heldProp?.kind === 'bomb') { const a = propAnchor(sim, 'bomb', heldProp.hand); return { x: a[0], y: a[1] + support.y, z: a[2] }; }
      const p = palmPoint(sim, 'r');
      return { x: p[0], y: p[1] + support.y, z: p[2] };
    },
    getWeapon: (): CombatWeapon => summonRt ? 'none' : heldProp?.kind ?? 'none',
    consumeBomb: (id: number): void => {
      if (heldProp?.kind !== 'bomb') return;
      const bomb = detachHeldProp()!;
      viewer.scene.attach(bomb.group);
      combatProjectileVisuals.set(id, bomb.group);
    },
    canAct: (): boolean => baseState() === 'stand' && !dashEnded
      && !control.walkActive && !control.singleLegActive && !control.standTurnBusy
      && !summonRt && !armorRt && !dashRt && !squatRt && !jumpFlight
      && ((globalThis as { __SQC_STAND_V2_ACTIVE?: number }).__SQC_STAND_V2_ACTIVE ?? 0) === 1
      && (chaseEnabled || combatLowerIdleAt < 0 || sim.clock - combatLowerIdleAt >= 1.0),
    canFireWalking: (): boolean => control.walkActive && !control.standTurnBusy
      && !summonRt && !armorRt && !dashRt && !squatRt && !jumpFlight,
    isTurning: (): boolean => control.standTurnBusy || control.walkActive,
    turnTo: (deltaYaw: number): void => {
      control.actions.abort(); control.actions.idleEnabled = false;
      control.startStandTurn({ hipYaw: Math.max(-0.6, Math.min(0.6, -deltaYaw)), duration: 0.34, ankleYawShare: 0.15, ankleRollComp: 0.5 });
    },
    isApproaching: (): boolean => combatApproachActive && control.walkActive,
    startApproach: (): void => {
      if (control.walkActive) return;
      control.actions.abort(); control.actions.idleEnabled = false;
      const ok = control.startWalk('r', true, { targetSpeed: 0.2, stage2: true, app: true, maxSteps: 20 });
      if (ok) { combatApproachActive = true; setActive(combatWalkBtn); }
    },
    stopApproach: (): void => { if (control.walkActive) control.stopWalk(); combatApproachActive = false; setActive(null); },
    onAttackStart: (): void => { combatAttackHand = heldProp?.hand ?? 'r'; },
    onAttackRelease: (kind: AttackKind, spec: AttackSpec, aim: { x: number; z: number }): void => {
      if (kind === 'swordWave') wavesWithSword++;
      if (kind === 'bombThrow') nextRanged = 'swordWave';
      const o = combatRobotPos(); const yaw = combatYaw();
      if (kind === 'punch' || kind === 'elbow' || kind === 'swordSlash') {
        const col = kind === 'swordSlash' ? 0x8ff4ff : kind === 'elbow' ? 0xffb020 : 0xffe08a;
        combatFxArc({ x: o.x, z: o.z }, yaw, Math.min(1.45, spec.areaRadius), col);
        combatFxSphere(aim.x, groundAt(terrainMap, aim.x, aim.z) + 0.9, aim.z, col, 0.12, 0.2, 2.0);
        combatFxRing(aim.x, aim.z, col, spec.areaRadius, 0.4, 0.035);
        combatFxRing(aim.x, aim.z, 0xffffff, spec.areaRadius * 0.96, 0.28, 0.04);
      } else if (kind === 'dashImpact') {
        combatFxDash({ x: o.x, z: o.z }, aim);
        combatFxRing(aim.x, aim.z, 0x54e6ff, spec.areaRadius, 0.42, 0.035);
      } else if (kind === 'swordWave') {
        combatFxArc({ x: o.x, z: o.z }, yaw, 1.38, 0x66efff);
        combatFxRing(o.x, o.z, 0x8ff4ff, 0.75, 0.42, 0.05);
        combatFxSphere(o.x + Math.cos(yaw) * 0.65, support.y + 1.02, o.z - Math.sin(yaw) * 0.65, 0xc9fbff, 0.22, 0.28, 2.4, 0.8);
      }
    },
    onAttackEnd: (kind: AttackKind): void => {
      if (kind === 'swordWave') stepsAtWaveEnd = stepsWithSword;
      if (kind === 'bombThrow') stepsAfterBomb = 0;
      if (kind === 'elbow' || kind === 'punch' || kind === 'swordSlash') meleeEnd = sim.clock;
      sim.combatArmsActive = false;
      control.setCombatTorsoTwist(0);
      if (!heldProp) control.manual.clear();
    },
    onCombatEvent: combatHandleEvent,
  };
  combatDirector = new CombatDirector(combatHost, combatArena);
  let chaseEnabled = q.get('chase') !== '0';
  // 默认追击只生成巡游玩家。训练球会在近处游走，容易被误认为被海猫忽略的目标。
  if (!chaseEnabled) combatSpawnBallVisual(combatArena.spawnBall());

  const predGeo = new THREE.RingGeometry(0.12, 0.17, 24);
  const predMat = new THREE.MeshBasicMaterial({ color: 0x54e6ff, transparent: true, opacity: 0.65, side: THREE.DoubleSide, depthWrite: false });
  combatPredictMarker = new THREE.Mesh(predGeo, predMat);
  combatPredictMarker.rotation.x = -Math.PI / 2;
  combatPredictMarker.position.y = 0.035;
  combatPredictMarker.visible = false;
  viewer.scene.add(combatPredictMarker);
  const chargeBeamMat = new THREE.MeshBasicMaterial({ color: 0x7ff4ff, transparent: true, opacity: 0.45, depthWrite: false, blending: THREE.AdditiveBlending });
  combatChargeBeam = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 8, 1, true), chargeBeamMat);
  combatChargeBeam.visible = false;
  viewer.scene.add(combatChargeBeam);

  (globalThis as { __COMBAT_API?: unknown }).__COMBAT_API = {
    spawn: (
      x: number, z: number, opts?: { hp?: number; vx?: number; vz?: number; moving?: boolean },
    ): number => {
      if (!combatArena) return -1;
      const b = combatArena.spawnBall({ x, z, hp: opts?.hp ?? 100 });
      b.vx = opts?.vx ?? 0;
      b.vz = opts?.vz ?? 0;
      if (!opts?.moving) { b.wanderT = 1e9; b.frozen = true; }
      combatSpawnBallVisual(b);
      return b.id;
    },
    clear: (): void => combatClearAll(),
    get: (): unknown => (globalThis as { __SQC_COMBAT?: unknown }).__SQC_COMBAT ?? null,
  };

  // ── 地形、随机玩家与追击队列──────────
  let terrainSeed = TERRAIN_SEED_INIT;
  let terrainMap = new ChunkTerrain({ seed: terrainSeed, worldScale: TERRAIN_WORLD_SCALE });
  let terrainView = buildChunkTerrainView(terrainMap, { radius: 1 });
  terrainView.update(0, 0);
  viewer.scene.add(terrainView.group);
  viewer.setGroundGridVisible(false);
  // 橙色巡游玩家 = 唯一追击目标（按 worldScale 缩小，属于世界）；不再有任何假海猫模型。
  const roamBounds = () => {
    // 恢复橙色巡游玩家在整片已加载 3×3 chunk 内到处跑。
    const p = combatRobotPos();
    const cs = terrainMap.chunksAround(p.x, p.z, 1);
    let minCx = Infinity, maxCx = -Infinity, minCz = Infinity, maxCz = -Infinity;
    for (const c of cs) { minCx = Math.min(minCx, c.cx); maxCx = Math.max(maxCx, c.cx); minCz = Math.min(minCz, c.cz); maxCz = Math.max(maxCz, c.cz); }
    const size = terrainMap.chunkSize, m = size * 0.1;
    return { minX: minCx * size + m, maxX: (maxCx + 1) * size - m, minZ: minCz * size + m, maxZ: (maxCz + 1) * size - m };
  };
  const checkSeed = fixedSeed ?? nextRandomSeed();
  let roamRandom = seededRandom(checkSeed);
  // 实验场从侧前方的步行距离接敌，避免每局都以近冲、自毁、重组开场。
  // 出生后不干预巡游路线与技能派发。玩家主动靠近仍可触发近冲。
  function playerSpawn() {
    const origin = pointAt(terrainMap, 0, 0);
    const candidates = [1, -1].flatMap(sign => [3.5, 0, -3.5].map(x => pointAt(terrainMap, x, sign * 11.5)));
    const safe = candidates.filter(p => canStand(terrainMap, p));
    return safe.find(p => !needsJump(terrainMap, origin, p)) ?? safe[0] ?? candidates[0]!;
  }
  const roamer = new RoamingPlayer(terrainMap, roamBounds, {
    ...playerSpawn(), rng: () => roamRandom(),
    speedFactor: Number(q.get('playerSpeed') ?? 0.5),
  });
  function resetRoamer(): void {
    roamRandom = seededRandom(checkSeed);
    const spawn = playerSpawn();
    roamer.teleport(spawn.x, spawn.z);
    const target = combatArena?.targets.find(t => t.external);
    if (target) { target.hp = target.maxHp; target.alive = true; target.respawnT = 0; }
  }
  support.reset(terrainMap, combatRobotPos());
  const roamView = new RoamingPlayerView({ modelScale: terrainMap.worldScale });
  viewer.scene.add(roamView.group);
  let roamEnabled = true;
  // 路线只是测试输入。单独的随机序列使渲染、战斗和角色随机数消耗不影响复现。
  let checkRandom = seededRandom(checkSeed);
  let freeArcEnabled = !chaseEnabled;
  let freeArcNextAt = 0;
  let terrainClock = sim.clock;
  let chaseAwaitStand = chaseEnabled;
  const walkRow = lookupArcSegment(0.25);
  let walking: { id: number; owner: 'free' | 'chase' } | null = null;
  let freePlan: WalkCheck | null = null;
  let freeStream: ReturnType<typeof randomWalkStream> | null = null;
  let freeCompleted = 0;
  const recentCycles: WalkCycleResult[] = [];
  let pace = walkPace(recentCycles);
  let freeFailure: string | null = null;

  function ownsWalk(owner: 'free' | 'chase'): boolean {
    return walking?.owner === owner && walking.id === control.walkId && control.walkActive;
  }
  function startWalkCheck(source: WalkCheck | ReturnType<typeof randomWalkStream>): boolean {
    if (!walkRow || chaseEnabled || robotMoveReadyReason()) return false;
    const check = 'current' in source ? source.current : source;
    const initialSide = check.segments[0]!.stepYaw < 0 ? 'l' : 'r';
    if (!control.startWalk(initialSide, true, {
      targetSpeed: walkRow.targetSpeed, stage2: true, app: true, turn: cycleWalk(source.input, walkRow),
    })) return false;
    walking = { id: control.walkId, owner: 'free' };
    freeStream = 'current' in source ? source : null;
    freePlan = check;
    freeCompleted = 0;
    recentCycles.length = 0;
    pace = walkPace(recentCycles);
    freeFailure = null;
    drawFreeArcPath(check, walkRow.stepLength);
    return true;
  }
  // 物理步结束时处理交接。暂停没有物理步，快进和单帧运行也不会跳过交接。
  function tickWalkCheck(): void {
    if (walking?.owner === 'free' && walking.id === control.walkId) {
      if (control.walkStepsDone > freeCompleted) {
        const last = control.walkLastCycle;
        if (last && last.index + 1 === control.walkStepsDone && !last.stopped) {
          recentCycles.push(last);
          if (recentCycles.length > 10) recentCycles.shift();
          pace = walkPace(recentCycles);
        }
      }
      freeCompleted = control.walkStepsDone;
      if (walkRow && freeStream && freePlan !== freeStream.current) {
        freePlan = freeStream.current;
        if (!chaseEnabled) drawFreeArcPath(freePlan, walkRow.stepLength);
      }
      if (control.walkActive) return;
      const result = control.walkResult;
      if (result?.status === 'failed' || result?.reason === 'slip-stop') {
        freeFailure = result.reason;
        setFreeArcEnabled(false);
      }
      const gap = Number(__ENV.SQC_FREE_ARC_GAP ?? 0.02);
      freeArcNextAt = sim.clock + (Number.isFinite(gap) ? Math.max(0, gap) : 0.02);
    }
    if (walking && !ownsWalk(walking.owner)) walking = null;
    if (chaseEnabled || !freeArcEnabled || !walkRow || sim.clock < freeArcNextAt || robotMoveReadyReason()) return;
    if (!startWalkCheck(randomWalkStream(walkRow, checkRandom))) freeArcNextAt = sim.clock + 0.2;
  }
  function setFreeArcEnabled(on: boolean): boolean {
    if (on && chaseEnabled) setChaseEnabled(false);
    freeArcEnabled = on;
    if (!on && ownsWalk('free')) control.stopWalk();
    freeArcNextAt = 0;
    const button = buttons.find(b => b.dataset.act === 'freeArcToggle');
    if (button) {
      button.textContent = '随机行走：' + (on ? '开' : '关');
      button.classList.toggle('active', on);
    }
    return freeArcEnabled;
  }
  function stopWalking(): void {
    const manual = control.walkActive && !ownsWalk('free') && !ownsWalk('chase');
    setFreeArcEnabled(false);
    if (chaseEnabled) setChaseEnabled(false);
    if (manual) control.stopWalk();
  }
  const requestedRange = Number(q.get('playerRange'));
  const chaseDirector = new ChaseDirector(terrainMap, {
    ...(requestedRange > 0 && requestedRange < HAIMAO_RANGE ? { playerRange: requestedRange } : {}),
    worldScale: terrainMap.worldScale, stepHeight: terrainMap.stepHeight,
  });
  const haimaoPilot = new HaimaoPilot();
  const pilotHost: PilotHost = {
    input: (): ChaseInput => {
      const t = roamer.getState();
      const target = combatArena?.targets.find(b => b.id === roamCombatTargetId);
      const p = combatRobotPos();
      const weapon = combatHost.getWeapon();
      const d = Math.hypot(p.x - t.x, p.z - t.z);
      const swinging = combatDirector?.active?.kind === 'swordWave';
      const follow = keepSwordMoving(weapon, wavesWithSword, swinging, stepsWithSword - stepsAtWaveEnd, d, chaseDirector.cfg);
      nextRanged = follow ? 'swordWave' : preferredRanged(weapon, wavesWithSword, stepsWithSword, d, chaseDirector.cfg);
      const spec = weapon === 'knife' ? ATTACK_SPECS.swordSlash : ATTACK_SPECS.punch;
      const ready = !!combatDirector && !combatDirector.active && combatDirector.cooldown <= 0;
      return {
        // 追击从巡游实体直接读位置。血量和受击状态只影响战斗结算，不影响观测与走步。
        target: { x: t.x, z: t.z, groundY: t.groundY, vx: t.vx, vz: t.vz, speed: t.speed },
        caps: { canAttack: !!target?.alive, canJump: !follow && cooldowns.ready('jump', sim.clock), canHop: cooldowns.ready('hop', sim.clock),
          canDash: !follow && cooldowns.ready('dash', sim.clock), canTurn: true, weaponReach: weapon === 'bomb' ? 0 : spec.maxRange,
          ranged: { preferred: nextRanged, ready, weapon, walking: control.walkActive,
            walkSteps: control.walkActive ? control.walkStepsDone : 0,
            followingWave: follow && (swinging || wavesWithSword > 0),
            advanceBeforeEquip: d <= chaseDirector.cfg.playerRange &&
              ((weapon === 'none' && stepsAfterBomb !== null && stepsAfterBomb < chaseDirector.cfg.advanceBeforeEquip)
                || (weapon === 'knife' && !wavesWithSword && stepsWithSword < chaseDirector.cfg.advanceBeforeEquip)) },
          attackDuration: spec.duration, attackLead: spec.windup },
        robot: { x: p.x, z: p.z, y: support.standingY, yaw: combatYaw(), notReadyReason: robotDirectorSafetyReason(),
          canStartAttack: ready },
      };
    },
    readyReason: robotMoveReadyReason,
    busy: () => control.walkActive || control.singleLegActive || control.standTurnBusy || !!squatRt || !!dashRt
      || !!armorRt || !!summonRt || !!jumpFlight || jumpAwaitStand || !!combatDirector?.active,
    startWalk: (firstYaw, handoff) => {
      if (!walkRow) return false;
      let stepYaw = firstYaw;
      const turn = cycleWalk({
        count: null,
        // 贴身挥击刚收招时躯干还有旋转余势，首步以当前两脚和重心为起点主动换重。
        preload: sim.clock - meleeEnd < walkRow.prepTime,
        readYaw: () => stepYaw,
        onHandoff: () => {
          if (heldProp?.kind === 'knife') stepsWithSword++;
          else if (stepsAfterBomb !== null) stepsAfterBomb++;
          const next = handoff();
          if (next === null) return false;
          stepYaw = next;
          return true;
        },
      }, walkRow);
      // 持剑及投弹后的宽站姿先用发力侧承重。若脚位前后错开，执行器会优先用实测前脚。
      const stance = heldProp?.kind === 'knife' ? heldProp.hand : stepsAfterBomb === 0 ? combatAttackHand
        : firstYaw < 0 ? 'l' : 'r';
      const ok = control.startWalk(stance, true, {
        app: true, stage2: true, targetSpeed: walkRow.targetSpeed, turn,
      });
      if (ok) walking = { id: control.walkId, owner: 'chase' };
      return ok;
    },
    stopWalk: () => { if (ownsWalk('chase')) control.stopWalk(); },
    startJump: action => {
      if (squatRt || jumpFlight || dashRt || !cooldowns.start(action.kind, sim.clock)) return false;
      // 小跳是持剑走步的过障衔接。保留手里的剑，落地后可直接续走和出招。
      if (action.kind !== 'hop' || heldProp?.kind !== 'knife') discardHeldProp();
      jumpFlight = new Flight(sim, control, action, support);
      return true;
    },
    startDash: () => {
      if (dashRt || squatRt || jumpFlight || !cooldowns.start('dash', sim.clock)) return false;
      discardHeldProp();
      dashRt = new DashAttack(sim, control, {
        player: () => {
          const t = roamer.getState();
          return { x: t.x, y: t.y, z: t.z, vx: t.vx, vz: t.vz, viewX: Math.sin(t.facing), viewZ: Math.cos(t.facing) };
        },
        floor: p => groundAt(terrainMap, p.x, p.z),
        baseY: () => support.y,
        canSee: (boss, player) => terrainMap.lineOfSight(
          { ...player, y: roamer.groundY + roamer.lift + terrainMap.worldScale * 1.57 },
          { ...boss, y: support.y + 0.85 }, 0.04).visible,
        clear: (p, next) => !needsJump(terrainMap, pointAt(terrainMap, p.x, p.z),
          pointAt(terrainMap, next.x, next.z)),
        travel: (p, attacking) => {
          const tile = pointAt(terrainMap, p.x, p.z);
          if (tile.y !== support.standingY && canStand(terrainMap, tile)) {
            if (!attacking || Math.abs(tile.y - support.standingY) <= terrainMap.stepHeight + 1e-6) support.changeLevel(tile.y, 0.16);
          }
          return attacking && !!combatArena?.resolveDashContact(roamCombatTargetId,
            { x: p.x, y: support.y, z: p.z }, terrainMap.stepHeight);
        },
      });
      dashRt.start();
      return true;
    },
    startEquip: a => startSummonRequest(a.weapon, null, true),
    startAttack: a => combatDirector?.tryStartAttackOn(roamCombatTargetId, a.to, a.lead, a.ranged) ?? false,
  };
  const warning = new ChaseWarning(viewer.scene);
  const chasePath = new ChasePath(viewer.scene);

  // 紫色为按净步距估计的路线中心，青色为实测重心轨迹。两条线复用缓冲区。
  const freeArcOverlay = new THREE.Group();
  freeArcOverlay.name = 'free-arc-overlay';
  viewer.scene.add(freeArcOverlay);
  const trailCapacity = 600;
  const freeArcTrailPts: THREE.Vector3[] = [];
  function arcLine(color: number, order: number) {
    const line = new THREE.Line(new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.95, depthTest: false }));
    line.renderOrder = order;
    line.frustumCulled = false;
    line.visible = false;
    freeArcOverlay.add(line);
    return line;
  }
  const preview = arcLine(0xd946ff, 29);
  const trail = arcLine(0x2ee6ff, 28);
  const trailPosition = new THREE.BufferAttribute(new Float32Array(trailCapacity * 3), 3);
  trail.geometry.setAttribute('position', trailPosition);
  function clearFreeArcVisual(): void {
    preview.visible = trail.visible = false;
    freeArcTrailPts.length = 0;
    trail.geometry.setDrawRange(0, 0);
  }
  function drawFreeArcPath(plan: WalkCheck, length: number): void {
    clearFreeArcVisual();
    const points = plan.preview(combatRobotPos(), combatYaw(), length)
      .map(p => new THREE.Vector3(p.x, terrainMap.heightAt(p.x, p.z) + 0.08, p.z));
    preview.geometry.dispose();
    preview.geometry = new THREE.BufferGeometry().setFromPoints(points);
    preview.visible = true;
    updateFreeArcTrail();
  }
  function updateFreeArcTrail(): void {
    const p = combatRobotPos();
    const last = freeArcTrailPts[freeArcTrailPts.length - 1];
    if (last && Math.hypot(p.x - last.x, p.z - last.z) < 0.035) return;
    if (freeArcTrailPts.length === trailCapacity) {
      freeArcTrailPts.shift();
      trailPosition.array.copyWithin(0, 3);
    }
    const y = terrainMap.heightAt(p.x, p.z) + 0.06;
    trailPosition.setXYZ(freeArcTrailPts.length, p.x, y, p.z);
    trailPosition.needsUpdate = true;
    freeArcTrailPts.push(new THREE.Vector3(p.x, y, p.z));
    trail.geometry.setDrawRange(0, freeArcTrailPts.length);
    trail.visible = true;
  }
  (globalThis as { __FREE_ARC_API?: unknown }).__FREE_ARC_API = {
    enable: (on: boolean) => setFreeArcEnabled(!!on),
    step: (delta: number): boolean => !!walkRow && Number.isFinite(delta)
      && startWalkCheck(singleArcCheck(delta, walkRow)),
  };
  (globalThis as { __FREE_ARC_STATE?: unknown }).__FREE_ARC_STATE = () => {
    const p = combatRobotPos();
    const active = ownsWalk('free');
    const totalCompleted = active ? control.walkStepsDone : freeCompleted;
    const completed = totalCompleted - (freeStream?.start ?? 0);
    const seg = freePlan?.segmentAt(completed);
    const planSteps = freePlan?.input.count ?? 0;
    return {
      seed: checkSeed, enabled: freeArcEnabled, active, busy: control.walkActive || control.singleLegActive || control.standTurnBusy,
      id: active ? control.walkId : null, phase: active ? control.walkPhase : null,
      batch: freeStream?.batch ?? 0, totalCompleted, pace: { ...pace }, continuous: !!freeStream, failure: freeFailure,
      delta: freePlan?.headingDelta ?? 0, stepDelta: seg?.stepYaw ?? 0,
      completed, planSteps, remainSteps: active ? Math.max(0, planSteps - completed) : 0,
      segment: seg?.index ?? 0, segments: freePlan?.segments.length ?? 0, segmentSteps: seg?.steps ?? 0,
      segmentRemaining: active && seg ? Math.max(0, seg.start + seg.steps - completed) : 0,
      planPoints: preview.visible ? preview.geometry.getAttribute('position').count : 0,
      x: +p.x.toFixed(3), y: +p.y.toFixed(3), z: +p.z.toFixed(3), yaw: +combatYaw().toFixed(3),
      cmd: (globalThis as { __SQC_CMD_PD?: { cmd?: string } }).__SQC_CMD_PD?.cmd ?? null,
      trailCount: freeArcTrailPts.length, trail: freeArcTrailPts.slice(-30).map(v => [+v.x.toFixed(2), +v.z.toFixed(2)]),
    };
  };
  const chaseLockRing = new THREE.Mesh(
    new THREE.RingGeometry(0.42, 0.52, 36),
    new THREE.MeshBasicMaterial({ color: 0xff7a1a, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthTest: false }),
  );
  chaseLockRing.rotation.x = -Math.PI / 2;
  chaseLockRing.renderOrder = 26;
  chaseLockRing.visible = false;
  viewer.scene.add(chaseLockRing);
  let roamCombatTargetId = -1;
  let pilotState = haimaoPilot.getState();
  /** 橙色巡游玩家在战斗层的移动目标适配：每帧同步位置/速度，不显示球靶网格。 */
  function ensureRoamCombatTarget(): number {
    if (!combatArena) return -1;
    let t = combatArena.targets.find(x => x.external);
    if (!t) {
      t = combatArena.spawnExternalTarget({ x: roamer.x, z: roamer.z, hp: 100, radius: 0.16 });
    }
    roamCombatTargetId = t.id;
    return t.id;
  }
  ensureRoamCombatTarget();
  const terrainOverlay = new THREE.Group();
  terrainOverlay.name = 'terrain-route';
  viewer.scene.add(terrainOverlay);
  let terrainLastPlan: RoutePlan | null = null;
  let terrainHudLine = '';

  function terrainCharacterQuery() {
    const c = combatRobotPos();
    const pose = terrainMap.characterPose(c.x, c.z, c.y);
    const t = pose.tile;
    return {
      x: +pose.x.toFixed(3), z: +pose.z.toFixed(3),
      comY: +(c.y + support.y).toFixed(3),
      groundH: +groundAt(terrainMap, c.x, c.z).toFixed(3),
      supportY: +support.y.toFixed(3),
      clearance: +c.y.toFixed(3),
      kind: pose.kind, slope: +pose.slope.toFixed(3),
      yaw: +combatYaw().toFixed(3),
      chunk: { cx: t.chunkX, cz: t.chunkZ },
      tile: { tx: t.tx, tz: t.tz, key: t.def.key, label: t.def.label, height: +t.height.toFixed(2) },
    };
  }
  function terrainOcclusion(target: { x: number; z: number; y?: number }) {
    const c = combatRobotPos();
    const gh = support.y;
    const from = { x: c.x, y: gh + 1.55, z: c.z };
    const to = { x: target.x, y: terrainMap.heightAt(target.x, target.z) + (target.y ?? 1.1), z: target.z };
    return terrainMap.lineOfSight(from, to, 0.12);
  }
  function terrainClearRoute(): void {
    terrainLastPlan = null;
    for (const o of [...terrainOverlay.children]) {
      terrainOverlay.remove(o);
      if (o instanceof THREE.Mesh || o instanceof THREE.Line) {
        o.geometry.dispose();
        const m = o.material as THREE.Material | THREE.Material[];
        if (Array.isArray(m)) m.forEach(x => x.dispose()); else m.dispose();
      }
    }
  }
  function terrainDrawRoute(route: RoutePlan): void {
    terrainClearRoute();
    terrainLastPlan = route;
    const pts: THREE.Vector3[] = [];
    const kindColor: Record<MoveAction['kind'], number> = { walk: 0x66ff9c, dash: 0x54c8ff, jump: 0xffc857 };
    const push = (x: number, y: number, z: number): void => { pts.push(new THREE.Vector3(x, y, z)); };
    for (const a of route.actions) {
      if (a.kind === 'jump') {
        const n = 28;
        let arc = 2.2;
        for (let i = 1; i < n; i++) {
          const u = i / n;
          const x = a.from.x + (a.to.x - a.from.x) * u, z = a.from.z + (a.to.z - a.from.z) * u;
          const need = (terrainMap.heightAt(x, z) + 0.28 - (a.from.y + (a.to.y - a.from.y) * u)) / Math.max(0.05, Math.sin(Math.PI * u));
          arc = Math.max(arc, need);
        }
        for (let i = 0; i <= n; i++) {
          const u = i / n;
          const x = a.from.x + (a.to.x - a.from.x) * u, z = a.from.z + (a.to.z - a.from.z) * u;
          const y = Math.max(terrainMap.heightAt(x, z) + 0.1, a.from.y + (a.to.y - a.from.y) * u + 4 * u * (1 - u) * arc);
          push(x, y + 0.12, z);
        }
      } else {
        const n = Math.max(2, Math.ceil(a.distance / 0.6));
        for (let i = 0; i <= n; i++) {
          const u = i / n;
          const x = a.from.x + (a.to.x - a.from.x) * u, z = a.from.z + (a.to.z - a.from.z) * u;
          push(x, terrainMap.heightAt(x, z) + (a.kind === 'dash' ? 0.2 : 0.1), z);
        }
      }
      const mk = new THREE.Mesh(new THREE.SphereGeometry(a.kind === 'jump' ? 0.18 : 0.14, 14, 10), new THREE.MeshBasicMaterial({ color: kindColor[a.kind] }));
      mk.position.set(a.to.x, terrainMap.heightAt(a.to.x, a.to.z) + 0.22, a.to.z);
      terrainOverlay.add(mk);
    }
    if (pts.length >= 2) {
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0.95, depthTest: false }));
      line.renderOrder = 20;
      terrainOverlay.add(line);
    }
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.3, 0.38, 28), new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity: 0.8, depthTest: false }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(route.goal.x, terrainMap.heightAt(route.goal.x, route.goal.z) + 0.14, route.goal.z);
    ring.renderOrder = 21;
    terrainOverlay.add(ring);
  }
  function terrainPlanTo(gx: number, gz: number, opts: RouteOptions = {}): RoutePlan {
    const c = combatRobotPos();
    const route = planRoute(terrainMap, { x: c.x, z: c.z }, { x: gx, z: gz }, opts);
    terrainDrawRoute(route);
    return route;
  }

  const terrainApi = {
    map: terrainMap,
    rule: { stepHeight: terrainMap.stepHeight, higherUsesJump: true, lowerAutoHeight: true, waterLevel: terrainMap.waterLevel, worldScale: terrainMap.worldScale, chunkSize: terrainMap.chunkSize, cell: terrainMap.cell },
    view: terrainView,
    seed: () => terrainSeed,
    params: () => terrainMap.params,
    presets: () => CHUNK_PRESETS,
    setVisible: (on: boolean) => { terrainView.group.visible = on; viewer.setGroundGridVisible(!on); },
    sample: (x: number, z: number) => terrainMap.sample(x, z),
    tileAt: (x: number, z: number) => {
      const t = terrainMap.tileAt(x, z);
      return { tx: t.tx, tz: t.tz, chunkX: t.chunkX, chunkZ: t.chunkZ, height: t.height, key: t.def.key, label: t.def.label, kind: t.def.kind, groupKey: t.group.key };
    },
    chunkAt: (cx: number, cz: number) => {
      const c = terrainMap.chunkAt(cx, cz);
      return { cx, cz, presetKey: c.presetKey, presetLabel: c.presetLabel, groupKey: c.groupKey, groupLabel: c.group.label, group: c.group, heights: Array.from(c.heights), blockTypes: Array.from(c.blockTypes) };
    },
    chunks: () => terrainView.stats(),
    character: () => terrainCharacterQuery(),
    occlusion: (target: { x: number; z: number; y?: number }) => terrainOcclusion(target),
    los: (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }, clearance?: number) => terrainMap.lineOfSight(a, b, clearance),
    blocked: (ax: number, az: number, bx: number, bz: number) => terrainMap.segmentBlocked({ x: ax, z: az }, { x: bx, z: bz }),
    plan: (gx: number, gz: number, opts?: RouteOptions) => terrainPlanTo(gx, gz, opts),
    planFrom: (sx: number, sz: number, gx: number, gz: number, opts?: RouteOptions) => {
      const route = planRoute(terrainMap, { x: sx, z: sz }, { x: gx, z: gz }, opts);
      terrainDrawRoute(route);
      return route;
    },
    lastRoute: () => terrainLastPlan,
    clear: () => terrainClearRoute(),
    reseed: (seed?: number): number => terrainReseed(seed),
  };
  (globalThis as { __TERRAIN_API?: unknown }).__TERRAIN_API = terrainApi;
  const playerFireButton = buttons.find(b => b.dataset.act === 'playerFire');
  function shotWindow() {
    const player = combatArena?.targets.find(t => t.id === roamCombatTargetId);
    const p = combatRobotPos();
    const distance = Math.hypot(roamer.x - p.x, roamer.z - p.z);
    const torso = sim.limbs.get('torso');
    const from = { x: roamer.x, y: roamer.groundY + roamer.lift + terrainMap.worldScale * 1.3, z: roamer.z };
    const to = { x: p.x, y: p.y + support.y, z: p.z };
    const canFire = !!player?.alive && !!torso?.alive && !armorRt && timeScale > 0
      && distance <= chaseDirector.cfg.playerRange && terrainMap.lineOfSight(from, to, 0.04).visible;
    return { distance, canFire, torso, from, to };
  }

  /** 实验场玩家只在主动操作时开火。复用现有的躯干护甲受击接口。 */
  function playerFire(): boolean {
    const { canFire, torso, from, to } = shotWindow();
    if (!canFire || !torso) return false;
    torso.hit(10);
    const mat = new THREE.LineBasicMaterial({ color: 0xff7a1a, transparent: true });
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(
      [new THREE.Vector3().copy(from), new THREE.Vector3().copy(to)]), mat);
    viewer.scene.add(line);
    combatFxList.push({ obj: line, mat, age: 0, life: 0.22, grow: 1, fade: 1 });
    combatFxSphere(to.x, to.y, to.z, 0xff7a1a, 0.14, 0.3, 1.8);
    return true;
  }

  const roamApi = {
    fire: playerFire,
    state: () => roamer.getState(),
    enable: (on: boolean) => setRoamEnabled(!!on),
    toggle: () => setRoamEnabled(!roamEnabled),
    goTo: (x: number, z: number) => { const r = roamer.goTo(x, z); return r ? { actions: r.actions.map(a => ({ kind: a.kind, distance: +a.distance.toFixed(2), squats: a.squats ?? 0 })) } : null; },
    teleport: (x: number, z: number) => { roamer.teleport(x, z); return roamer.getState(); },
    lookAt: (x: number, z: number) => {
      if (Number.isFinite(x) && Number.isFinite(z)) roamer.facing = Math.atan2(x - roamer.x, z - roamer.z);
      return roamer.facing;
    },
  };
  (globalThis as { __ROAM_API?: unknown }).__ROAM_API = roamApi;
  const chaseApi = {
    state: () => ({ enabled: chaseEnabled, clock: sim.clock, seed: checkSeed, terrainSeed,
      walkPhase: control.walkPhase, released: !!combatDirector?.active?.released,
      playerHp: combatArena?.targets.find(b => b.id === roamCombatTargetId)?.hp,
      discarded: discarded.length, weapon: combatHost.getWeapon(), summonPhase: summonRt?.phase ?? null, taking: summonRt?.kind ?? null,
      playerVisible: roamView.group.visible, pathSegments: chasePath.segments, canPlayerFire: shotWindow().canFire, torsoHp: sim.limbs.get('torso')?.hp,
      attack: combatDirector?.active?.kind ?? null, nextRanged, stepsWithSword, wavesWithSword, attackRange: HAIMAO_RANGE, cooldowns: cooldowns.remaining(sim.clock), watchdog: watchdog.state, decision: chaseDirector.getSnapshot().decision, snapshot: chaseDirector.getSnapshot(), target: roamer.getState(), pilot: pilotState, config: chaseDirector.cfg }),
    enable: (on: boolean) => setChaseEnabled(!!on),
    toggle: () => setChaseEnabled(!chaseEnabled),
    reset: () => { haimaoPilot.cancel(pilotHost); pilotState = haimaoPilot.getState(); chaseDirector.reset(); chasePath.clear(); return chaseDirector.getSnapshot(); },
  };
  (globalThis as { __CHASE_API?: unknown }).__CHASE_API = chaseApi;
  function terrainReseed(nextSeed?: number): number {
    let s = nextSeed === undefined ? terrainSeed : Math.floor(Number(nextSeed));
    if (!Number.isFinite(s)) s = terrainSeed;
    s = Math.abs(s) % 2147483647;
    const visible = terrainView.group.visible;
    terrainView.dispose();
    terrainSeed = s;
    haimaoPilot.cancel(pilotHost);
    terrainMap = new ChunkTerrain({ seed: terrainSeed, worldScale: TERRAIN_WORLD_SCALE });
    roamer.setTerrain(terrainMap);
    chaseDirector.setTerrain(terrainMap);
    support.reset(terrainMap, combatRobotPos());
    chasePath.clear();
    terrainView = buildChunkTerrainView(terrainMap, { radius: 1 });
    viewer.scene.add(terrainView.group);
    terrainView.group.visible = visible;
    if (visible) viewer.setGroundGridVisible(false);
    terrainView.update(0, 0);
    terrainClearRoute();
    terrainApi.map = terrainMap;
    terrainApi.view = terrainView;
    const input = document.getElementById('terrain-seed') as HTMLInputElement | null;
    if (input) input.value = String(terrainSeed);
    (globalThis as { __SQC_TERRAIN_SEED?: number }).__SQC_TERRAIN_SEED = terrainSeed;
    try {
      const u = new URL(location.href);
      u.searchParams.set('terrainSeed', String(terrainSeed));
      history.replaceState(null, '', u);
    } catch { /* file:// 等场景忽略 URL 同步 */ }
    return terrainSeed;
  }
  {
    const input = document.getElementById('terrain-seed') as HTMLInputElement | null;
    if (input) {
      input.value = String(terrainSeed);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') terrainReseed(Number(input.value)); });
    }
    if (!TERRAIN_SEED_EXPLICIT) {
      try {
        const u = new URL(location.href);
        u.searchParams.set('terrainSeed', String(terrainSeed));
        history.replaceState(null, '', u);
      } catch { /* ignore */ }
    }
  }
  /** 最近高地块（超限台阶/高原/遗迹墙/岩柱）中心，作为“跳上去”规划目标。 */
  function terrainHighTarget(): { x: number; z: number } {
    const c = combatRobotPos();
    let best: { x: number; z: number; score: number } | null = null;
    for (const cc of terrainMap.chunksAround(c.x, c.z, 1)) {
      const ch = terrainMap.chunkAt(cc.cx, cc.cz);
      for (let lz = 1; lz <= 13; lz++) for (let lx = 1; lx <= 13; lx++) {
        const h = ch.heights[lz * 15 + lx]!;
        if (h < 1.1) continue;
        const x = (cc.cx * 15 + lx + 0.5) * terrainMap.cell, z = (cc.cz * 15 + lz + 0.5) * terrainMap.cell;
        const d = Math.hypot(x - c.x, z - c.z);
        if (d < 1.5) continue;
        const score = d - Math.max(0, h) * 2;
        if (!best || score < best.score) best = { x, z, score };
      }
    }
    return best ? { x: best.x, z: best.z } : { x: c.x + 24, z: c.z };
  }
  /** 最近特殊 chunk 内的低处可走落点（供禁跳绕行演示）。 */
  function terrainGroundTarget(): { x: number; z: number } {
    const c = combatRobotPos();
    let best: { x: number; z: number; score: number } | null = null;
    for (const cc of terrainMap.chunksAround(c.x, c.z, 1)) {
      const ch = terrainMap.chunkAt(cc.cx, cc.cz);
      if (ch.presetKey === 'plain') continue;
      for (let lz = 1; lz <= 13; lz++) for (let lx = 1; lx <= 13; lx++) {
        const i = lz * 15 + lx;
        const h = ch.heights[i]!;
        const def = TILES[ch.blockTypes[i]!];
        if (!def || !def.walkable || h < -0.5 || h > 0.5) continue;
        const x = (cc.cx * 15 + lx + 0.5) * terrainMap.cell, z = (cc.cz * 15 + lz + 0.5) * terrainMap.cell;
        const d = Math.hypot(x - c.x, z - c.z);
        if (d < 2.5) continue;
        const score = d + (ch.presetKey === 'corridor' ? -8 : 0);
        if (!best || score < best.score) best = { x, z, score };
      }
    }
    return best ? { x: best.x, z: best.z } : terrainHighTarget();
  }
  function setRoamEnabled(on: boolean): boolean {
    roamEnabled = roamer.setEnabled(on);
    const btn = buttons.find(b => b.dataset.act === 'roamToggle') ?? null;
    if (btn) { btn.textContent = `巡游玩家：${roamEnabled ? '开' : '关'}`; btn.classList.toggle('active', roamEnabled); }
    return roamEnabled;
  }
  function setChaseEnabled(on: boolean): boolean {
    if (on) setFreeArcEnabled(false);
    chaseEnabled = on;
    chaseAwaitStand = on;
    const btn = buttons.find(b => b.dataset.act === 'chaseToggle') ?? null;
    if (btn) { btn.textContent = `追击算法：${chaseEnabled ? '开' : '关'}`; btn.classList.toggle('active', chaseEnabled); }
    if (on) clearFreeArcVisual();
    if (!chaseEnabled) {
      haimaoPilot.cancel(pilotHost);
      pilotState = haimaoPilot.getState();
      chaseDirector.reset();
      chaseLockRing.visible = false;
      chasePath.clear();
    }
    else if (combatDirector?.auto) {
      // 追击模块开启时关闭 CombatDirector 自主选招，只接受 ChaseDirector 的攻击命令。
      combatDirector.setAuto(false);
      const cb = buttons.find(b => b.dataset.act === 'combatAuto') ?? null;
      if (cb) { cb.textContent = '自动战斗（攻击/移动）：关'; cb.classList.remove('active'); }
    }
    return chaseEnabled;
  }
  if (chaseEnabled) {
    viewer.camAz = 2.55;
    viewer.camEl = 0.42;
    viewer.camDist = 7.2;
    setChaseEnabled(true);
  } else { setChaseEnabled(false); setFreeArcEnabled(true); }

  /** 行走衔接安全门：不要求 1s 站立静置，只要真正回到 stand/双脚已落稳即可接下一步。 */
  function robotMoveReadyReason(): string | null {
    if (pendingSquat || jumpAwaitStand || pendingJumpAfterCurrent || queuedJumpAt >= 0 || jumpFlight) return 'queued_action';
    if (baseState() !== 'stand') return `stand:${baseState()}`;
    if (control.walkActive || control.singleLegActive || control.standTurnBusy) return 'lower_busy';
    if (summonRt) return 'summon'; if (armorRt) return 'armor'; if (dashRt) return 'dash'; if (squatRt) return 'squat';
    if (((globalThis as { __SQC_STAND_V2_ACTIVE?: number }).__SQC_STAND_V2_ACTIVE ?? 0) !== 1) return 'stand_v2_inactive';
    return null;
  }
  /** 执行层安全门：Director 只感知外部异常（倒地/重组/召唤/冲刺/蹲起），不把自己的物理走/转当异常。 */
  function robotDirectorSafetyReason(): string | null {
    // 所有动作（跳/冲/走/蹲起/攻击）都是执行层自己主动发出的命令，不能把 squatRt/dashRt 当外部异常。
    // 这里只保留真正的物理失败：倒地/重心过低。
    const p = combatRobotPos();
    if (armorRt) return 'reassemble';
    if (p.y < 0.38) return 'fallen';
    return null;
  }
  function terrainRunAction(name: string): boolean {
    if (name === 'playerFire') { playerFire(); return true; }
    if (name === 'roamToggle') { setRoamEnabled(!roamEnabled); return true; }
    if (name === 'chaseToggle') { setChaseEnabled(!chaseEnabled); return true; }
    if (name === 'freeArcToggle') { setFreeArcEnabled(!freeArcEnabled); return true; }
    if (name === 'terrainReseed') {
      const input = document.getElementById('terrain-seed') as HTMLInputElement | null;
      const n = Number(input?.value ?? terrainSeed);
      terrainReseed(Number.isFinite(n) ? n : undefined);
      return true;
    }
    if (name === 'terrainSeedRandom') { terrainReseed(Math.floor(Math.random() * 1_000_000_000)); return true; }
    if (name === 'terrainFlat') { terrainPlanTo(-18, 0); return true; }
    if (name === 'terrainRidge') { const t = terrainHighTarget(); terrainPlanTo(t.x, t.z); return true; }
    if (name === 'terrainDetour') { const t = terrainGroundTarget(); terrainPlanTo(t.x, t.z, { jumpAllowed: false }); return true; }
    if (name === 'terrainClear') { terrainClearRoute(); return true; }
    if (name === 'terrainOverview') {
      terrainView.setOverviewMode(true);
      const ow = terrainMap.worldScale;
      viewer.focusOverview(30 * ow, 30 * ow, Math.max(6, 235 * ow), 0.62, 1.05);
      viewer.setUiHudVisible(false);
      document.body.classList.add('terrain-overview');
      const ex = document.getElementById('overview-exit');
      if (ex) ex.textContent = `退出总览 · 回到角色视角（seed=${terrainSeed}）`;
      return true;
    }
    if (name === 'terrainFollow') {
      terrainView.setOverviewMode(false);
      viewer.followCharacter();
      viewer.setUiHudVisible(true);
      document.body.classList.remove('terrain-overview');
      return true;
    }
    return false;
  }
  // 与仿真同步，暂停不刷新、不取招。一步闭合时的同拍交接在 onHandoff 中完成。
  let gameClock = sim.clock;
  function tickGame(): void {
    const dt = sim.clock - gameClock;
    gameClock = sim.clock;
    checkActionProgress(dt > 0);
    if (dt <= 0) return;
    checkAutoReassemble(dt);
    support.advance(dt);
    const st = (globalThis as { __SQC_STAGE0?: Stage0State }).__SQC_STAGE0;
    if (st?.feet && !jumpFlight && !armorRt && !dashRt && !summonRt) support.follow(terrainMap, combatRobotPos(), st.feet);
    const targetId = ensureRoamCombatTarget();
    const target = combatArena?.targets.find(t => t.id === targetId);
    roamer.update(dt);
    const t = roamer.getState();
    if (target) {
      target.x = t.x; target.y = t.y; target.z = t.z;
      target.vx = t.vx; target.vz = t.vz;
    }
    combatDirector?.update(dt);
    if (!chaseEnabled) return;
    if (chaseAwaitStand && !robotMoveReadyReason() && standingReady(sim, control)) chaseAwaitStand = false;
    if (!chaseAwaitStand) {
      haimaoPilot.update(dt, chaseDirector, pilotHost);
      pilotState = haimaoPilot.getState();
    }
  }

  function terrainUpdateFrame(): void {
    const f = summonRt?.frame;
    viewer.setActorFrame(f?.x ?? 0, support.y, f?.z ?? 0, f?.yaw ?? 0);
    warning.update(dashRt instanceof DashAttack ? dashRt.motion : null, jumpFlight, support.standingY);
    const c = terrainCharacterQuery();
    terrainView.update(c.x, c.z);
    terrainView.setOverviewMode(viewer.isOverview());
    const cs = terrainView.stats();
    const rdt = Math.max(0, sim.clock - terrainClock);
    terrainClock = sim.clock;

    // 橙色巡游玩家（目标，属于被缩放世界；相对 Boss 是正常人体型）
    const roam = roamer.getState();
    if (dashRt instanceof DashAttack) {
      const t = Math.max(0, Math.min(1, (dashRt.motion.elapsed - DASH.crouch) / 1.1));
      viewer.actionFocus = { x: roam.x, y: roam.y + terrainMap.worldScale, z: roam.z, blend: t * t * (3 - 2 * t) };
    } else viewer.actionFocus = null;
    roamView.sync(roam, rdt);
    const snap = chaseDirector.getSnapshot();
    const chaseDec = chaseEnabled ? snap.decision : null;
    if (rdt > 0 && preview.visible && ownsWalk('free')) updateFreeArcTrail();
    chaseLockRing.visible = !!chaseDec;
    if (chaseDec) {
      const active = combatDirector?.active;
      chasePath.update(terrainMap, snap, { x: c.x, y: support.y, z: c.z }, active && !active.released ? active.aim : undefined);
      chaseLockRing.position.set(roam.x, roam.groundY + 0.04, roam.z);
      chaseLockRing.scale.setScalar(terrainMap.worldScale * (1 + (chaseDec.type === 'attack' ? 0.1 * Math.sin(sim.clock * 9) : 0)));
    }
    const route = terrainLastPlan;
    let routeText = '路线=无';
    if (route) {
      const seq = route.actions.map(a => a.kind === 'walk' ? '走' : a.kind === 'dash' ? '冲' : '跳(2蹲)').join('→') || '原地';
      routeText = `路线=${seq} 跳=${route.usedJump ? 1 : 0} 冲=${route.usedDash ? 1 : 0} 绕=${route.detour ? 1 : 0} 遮挡=${route.occluded ? 1 : 0}`;
    }
    const types = [...new Set(cs.chunks.map(ch => ch.presetLabel))].join('/');
    let hud = `地形[seed=${terrainSeed} 世界÷${(1 / terrainMap.worldScale).toFixed(2)} chunk${terrainMap.chunkSize.toFixed(1)}m/地块${terrainMap.cell.toFixed(2)}m 高差>${terrainMap.stepHeight}m跳/≤${terrainMap.stepHeight}m走自动抬升]: 角色(${c.x.toFixed(2)},${c.z.toFixed(2)}) 块(${c.chunk.cx},${c.chunk.cz}) 地块(${c.tile.tx},${c.tile.tz} ${c.tile.label} h=${c.tile.height.toFixed(2)}) 重心高=${c.comY.toFixed(2)} 离地=${c.clearance.toFixed(2)} yaw=${(c.yaw * 57.3).toFixed(1)}°\n`;
    hud += `Chunk场景[seed=${terrainSeed}]: 中心(${cs.center[0]},${cs.center[1]}) 已载${cs.loaded}块 类型=[${types}] 数据缓存${cs.cachedData} 顶点${cs.totalVerts} 三角${cs.totalTris} | ${routeText}\n`;
    const roamKind = roam.kind === 'squat' ? `蹲起(${roam.squatNeed}蹲)` : roam.kind === 'idle' ? '待机' : roam.kind === 'walk' ? '走' : roam.kind === 'dash' ? '冲' : '腾空';
    hud += `橙色巡游玩家[${roamEnabled ? '开' : '关'}·正常体型÷${(1 / terrainMap.worldScale).toFixed(2)}]: 位(${roam.x.toFixed(2)},${roam.z.toFixed(2)}) 地面=${roam.groundY.toFixed(2)} 速度=(${roam.vx.toFixed(1)},${roam.vz.toFixed(1)}) 动作=${roamKind} 路线=${roam.routeActions.join('→') || '无'} 完成=${roam.completedRoutes}\n`;
    if (chaseDec) {
      const goal = snap.predicted;
      const routeSeq = snap.pending.map(o => o.action.kind).reverse().join(' → ') || '无';
      hud += `海猫追击 · 当前 #${chaseDec.actionId} ${chaseDec.type} · 队列第 ${snap.replanCount} 版 · 完成 ${snap.completed} · 失败 ${snap.failures}\n`;
      if (goal) hud += `拦截点 (${goal.x.toFixed(2)}, ${goal.z.toFixed(2)}) · 提前 ${goal.lead.toFixed(2)} s · 后续 ${routeSeq}\n`;
    } else hud += chaseEnabled ? '海猫追击等待站稳\n' : '海猫追击已关闭\n';
    hud += `执行层: 模式=${pilotState.mode} ${pilotState.detail} 物理走=${control.walkActive ? 1 : 0} 已闭步=${pilotState.walks} 其中转弯=${pilotState.turnSteps}` + String.fromCharCode(10);
    terrainHudLine = hud;
    (globalThis as { __SQC_TERRAIN?: unknown }).__SQC_TERRAIN = {
      seed: terrainSeed, seedParams: terrainMap.params, character: c, chunkScene: cs,
      roamer: roam, chase: chaseDec ? { enabled: chaseEnabled, decision: chaseDec, snapshot: snap } : { enabled: chaseEnabled, snapshot: snap }, pilot: pilotState,
      route: route ? {
        usedJump: route.usedJump, usedDash: route.usedDash, usedWalk: route.actions.some(a => a.kind === 'walk'),
        directBlocked: route.directBlocked, detour: route.detour, occluded: route.occluded,
        actions: route.actions.map(a => ({ kind: a.kind, distance: +a.distance.toFixed(2), squats: a.squats ?? 0, followTerrain: a.followTerrain ?? false, to: { x: +a.to.x.toFixed(2), y: +a.to.y.toFixed(2), z: +a.to.z.toFixed(2) } })),
      } : null,
    };
  }
  function combatToggleAuto(btn: HTMLButtonElement | null): void {
    if (!combatDirector) return;
    const next = !combatDirector.auto;
    control.actions.abort(); control.actions.idleEnabled = false;
    if (!next) { if (combatApproachActive) combatHost.stopApproach(); }
    combatDirector.setAuto(next);
    if (btn) btn.textContent = `自动战斗（攻击/移动）：${next ? '开' : '关'}`;
    setActive(next ? btn : null);
  }
  function combatRequestManualAttack(): void {
    if (!combatDirector) return;
    if (combatApproachActive) combatHost.stopApproach();
    control.actions.abort(); control.actions.idleEnabled = false;
    combatDirector.requestAttack();
  }
  function combatClearAll(): void {
    if (!combatArena) return;
    if (combatDirector) { combatDirector.setAuto(false); combatDirector.reset(); }
    control.setCombatTorsoTwist(0);
    if (!heldProp) control.manual.clear();
    combatBombTrailAt.clear();
    combatArena.clearTargets();
    for (const [, v] of combatTargetVisuals) viewer.scene.remove(v.group);
    combatTargetVisuals.clear();
    for (const [, m] of combatProjectileVisuals) disposeVisual(m);
    combatProjectileVisuals.clear();
    if (combatPredictMarker) combatPredictMarker.visible = false;
    if (combatChargeBeam) combatChargeBeam.visible = false;
    combatChargeLastPulse = -99;
    combatWaveTrailAt.clear();
  }

  function applyCombatPose(): void {
    const active = combatDirector?.active;
    if (!active) return;
    sim.combatArmsActive = true;
    const aimYaw = active.kind === 'bombThrow' ? wrapYaw(heading(active.origin, active.aim) - active.origin.yaw) : 0;
    const poses = combatArmPoses(active.kind, active.t, active.spec, combatAttackHand, aimYaw);
    applyArmPose(control.manual, 'l', poses.l);
    applyArmPose(control.manual, 'r', poses.r);
    // 行走伺服保留腰部的平衡控制，站定投弹可以借腰发力。
    control.setCombatTorsoTwist(control.walkActive ? 0 : combatTorsoPose(active.kind, active.t, active.spec, aimYaw).twist);
  }

  function combatUpdateFrame(dt: number): void {
    if (!combatArena || !combatDirector) return;
    const simDt = Math.min(0.1, Math.max(0, dt));
    updateDiscarded(simDt);
    const lowerNow = control.walkActive || control.singleLegActive || control.standTurnBusy
      || !!summonRt || !!armorRt || !!dashRt || !!squatRt || !!jumpFlight;
    if (lowerNow) combatLowerIdleAt = sim.clock;
    const active = combatDirector.active;
    // 蓄力剑气：光束锁定预瞄点 + 蓄能火星/光环；释放瞬间转成挥砍弧光与月牙剑气。
    const charging = !!active && active.kind === 'swordWave' && !active.released;
    if (combatChargeBeam) {
      if (charging && active) {
        const u = Math.min(1, active.t / Math.max(0.01, active.spec.windup));
        const hand = combatHost.getHand('knife');
        const aim = { x: active.aim.x, y: groundAt(terrainMap, active.aim.x, active.aim.z) + 0.96, z: active.aim.z };
        const dx = aim.x - hand.x, dy = aim.y - hand.y, dz = aim.z - hand.z;
        const len = Math.hypot(dx, dy, dz) || 0.1;
        const mid = new THREE.Vector3((hand.x + aim.x) / 2, (hand.y + aim.y) / 2, (hand.z + aim.z) / 2);
        const dir = new THREE.Vector3(dx / len, dy / len, dz / len);
        combatChargeBeam.position.copy(mid);
        combatChargeBeam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
        const rad = 0.006 + 0.009 * u + 0.002 * Math.sin(sim.clock * 34);
        combatChargeBeam.scale.set(rad, len, rad);
        const m = combatChargeBeam.material as THREE.MeshBasicMaterial;
        m.opacity = 0.15 + 0.35 * u + 0.07 * Math.sin(sim.clock * 28);
        combatChargeBeam.visible = true;
        if (sim.clock - combatChargeLastPulse > Math.max(0.065, 0.15 - 0.09 * u)) {
          combatChargeLastPulse = sim.clock;
          const o = combatRobotPos();
          combatFxSphere(hand.x, hand.y, hand.z, 0xbffaff, 0.025 + 0.04 * u, 0.18, 1.4, 0.4 + 0.3 * u);
          combatFxSphere(hand.x, hand.y, hand.z, 0x4fe8ff, 0.045 + 0.07 * u, 0.22, 1.4, 0.18 + 0.16 * u);
          combatFxRing(o.x, o.z, 0x54e6ff, 0.5 + 0.7 * u, 0.32, 0.045);
          combatFxRing(aim.x, aim.z, 0x8ff4ff, 0.32 + 0.2 * u, 0.34, 0.05);
          for (let k = 0; k < 3; k++) {
            const a = sim.clock * 7.5 + k * 2.1;
            const rr = 0.13 + 0.15 * u;
            combatFxSphere(hand.x + Math.cos(a) * rr, hand.y + Math.sin(a * 1.3) * rr * 0.6, hand.z + Math.sin(a) * rr, 0xd8fdff, 0.018 + 0.016 * u, 0.24, 0.5, 0.85);
          }
        }
      } else {
        combatChargeBeam.visible = false;
      }
    }

    // 靶球网格同步（外部移动目标=橙色玩家，已有自己的模型，不画球）
    for (const ball of combatArena.targets) {
      if (ball.external) {
        const ev = combatTargetVisuals.get(ball.id);
        if (ev) { viewer.scene.remove(ev.group); combatTargetVisuals.delete(ball.id); }
        continue;
      }
      let v = combatTargetVisuals.get(ball.id);
      if (!v) { combatSpawnBallVisual(ball); v = combatTargetVisuals.get(ball.id)!; }
      v.group.visible = ball.alive;
      if (ball.alive) {
        v.group.position.set(ball.x, ball.y + 0.06 * Math.abs(Math.sin(ball.spawnT * 5 + ball.id)), ball.z);
        const s = 1 + 0.06 * Math.sin(ball.spawnT * 7 + ball.id) + ball.hitFlash * 0.32;
        v.group.scale.setScalar(s);
        v.group.rotation.y += simDt * 1.7;
        v.mat.color.setHex(ball.hitFlash > 0.08 ? 0xffffff : (combatColors[ball.id % combatColors.length] ?? 0xff5a3c));
      }
    }
    for (const [id, v] of [...combatTargetVisuals.entries()]) {
      if (!combatArena.targets.some(t => t.id === id)) {
        viewer.scene.remove(v.group); combatTargetVisuals.delete(id);
      }
    }
    // 投射物网格同步
    const liveProj = new Set<number>();
    for (const p of combatArena.projectiles) {
      if (!p.alive) continue;
      liveProj.add(p.id);
      combatSpawnProjectileVisual(p);
      const mesh = combatProjectileVisuals.get(p.id)!;
      mesh.visible = true;
      mesh.position.set(p.x, p.y, p.z);
      if (p.kind === 'bomb') {
        mesh.rotation.set(p.spin, p.spin * 0.6, p.spin * 0.3);
        const lastTrail = combatBombTrailAt.get(p.id) ?? -99;
        if (p.t - lastTrail > 0.048) {
          combatBombTrailAt.set(p.id, p.t);
          combatFxSphere(p.x, p.y, p.z, 0xffb347, 0.085, 0.24, 0.45, 0.7);
          combatFxSphere(p.x, p.y, p.z, 0xff6b2b, 0.13, 0.3, 0.35, 0.35);
        }
      } else {
        mesh.lookAt(p.tx, p.ty, p.tz);
        const u = Math.min(1, p.t / Math.max(0.05, p.duration));
        mesh.scale.setScalar(0.9 + 0.35 * Math.sin(u * Math.PI * 0.9) + 0.06 * Math.sin(p.t * 32));
        const lastTrail = combatWaveTrailAt.get(p.id) ?? -99;
        if (p.t - lastTrail > 0.038) {
          combatWaveTrailAt.set(p.id, p.t);
          combatFxSphere(p.x + (Math.random() - 0.5) * 0.18, p.y + (Math.random() - 0.5) * 0.22, p.z + (Math.random() - 0.5) * 0.18, 0x8ff4ff, 0.11, 0.26, 0.35, 0.55);
          combatFxSphere(p.x, p.y, p.z, 0x3bd7ee, 0.17, 0.22, 0.3, 0.3);
        }
      }
    }
    for (const [id, mesh] of [...combatProjectileVisuals.entries()]) {
      if (!liveProj.has(id)) { disposeVisual(mesh); combatProjectileVisuals.delete(id); combatBombTrailAt.delete(id); combatWaveTrailAt.delete(id); }
    }
    // 命中/爆炸特效
    for (let i = combatFxList.length - 1; i >= 0; i--) {
      const fx = combatFxList[i]!;
      const delay = fx.delay ?? 0;
      if (fx.age + simDt < delay) { fx.age += simDt; fx.obj.visible = false; continue; }
      if (!fx.obj.visible) fx.obj.visible = true;
      fx.age += simDt;
      const tLive = fx.age - delay;
      const u = Math.min(1, tLive / Math.max(0.01, fx.life));
      if (fx.vel) fx.obj.position.addScaledVector(fx.vel, simDt);
      const sc = 1 + (fx.grow - 1) * u;
      fx.obj.scale.setScalar(sc);
      fx.mat.opacity = Math.max(0, (1 - u * u) * (fx.baseOpacity ?? 0.75));
      if (fx.spin) fx.obj.rotation.y += fx.spin * simDt;
      if (u >= 1) { disposeVisual(fx.obj); combatFxList.splice(i, 1); }
    }
    if (combatPredictMarker) {
      const ball = combatDirector.active ? null : combatArena.nearestAlive(combatHost.getPose());
      const p = active?.aim ?? (ball && combatDirector.auto ? combatArena.predict(ball, 0.35) : null);
      combatPredictMarker.visible = !!p;
      if (p) {
        combatPredictMarker.position.set(p.x, groundAt(terrainMap, p.x, p.z) + 0.04, p.z);
        const m = combatPredictMarker.material as THREE.MeshBasicMaterial;
        m.color.setHex(combatDirector.actionType === 'attack' ? 0xffd166 : 0x54e6ff);
      }
    }
    const snap = combatDirector.snapshot();
    (globalThis as { __SQC_COMBAT?: unknown }).__SQC_COMBAT = {
      ...snap,
      predictRingVisible: !!combatPredictMarker?.visible,
      projectiles: combatArena.projectiles.filter(p => p.alive).map(p => ({ id: p.id, kind: p.kind, x: +p.x.toFixed(3), y: +p.y.toFixed(3), z: +p.z.toFixed(3) })),
      fxCount: combatFxList.length,
      lastHitText: combatLastHpText,
    };
    const s2 = combatDirector;
    const targetText = snap.balls.filter(b => b.alive).map(b => `靶${b.id} HP ${b.hp}/${b.maxHp} 距${b.dist.toFixed(2)}m`).join(' | ') || '无靶';
    const activeText = s2.active ? `${s2.active.spec.label} t=${s2.active.t.toFixed(2)}/${s2.active.spec.duration.toFixed(2)}` : planLabel(snap.plan);
    const actionLabel = snap.actionType === 'attack' ? '攻击' : snap.actionType === 'move' ? '移动' : '待机';
    combatHudLine = `战斗 · 动作=${actionLabel} 计划=${activeText} 武器=${snap.weapon === 'none' ? '空手' : snap.weapon === 'knife' ? '剑' : '炸弹'} 转向误差=${(snap.facingErr * 57.3).toFixed(0)}°\n`
      + `靶: ${targetText}\n`
      + (combatLastHpText ? `${combatLastHpText}\n` : '')
      + (snap.lastEvent ? `最近: ${snap.lastEvent}\n` : '');
  }
  function planLabel(plan: string): string {
    if (plan === 'approach') return '移动·面向等待（移动层未接）';
    if (plan === 'turn') return '移动·转向预瞄';
    if (plan === 'idle') return '待机';
    return ATTACK_SPECS[plan as AttackKind]?.label ?? plan;
  }

  for (const b of buttons) {
    b.addEventListener('click', () => { void act(b.dataset.act ?? '', b); });
  }
  document.getElementById('overview-exit')?.addEventListener('click', () => { terrainRunAction('terrainFollow'); });

  // ── 渲染 + 物理循环 ──
  let last = performance.now();
  const frameClock = new FrameClock(DT, 32);
  // ★ §2.250 帧控（用户：慢速/暂停/单帧逐帧查）
  let timeScale = 1;    // 0=暂停
  let stepRemain = 0;   // 单帧剩余物理帧数
  let posePreview = false;   // ★ 姿势预览（零重力悬浮）
  // ★ 用户：'用绘制的方式，绘制你设想中的关节'——纯 FK 画骨架（不跑物理）
  let overlay: THREE.LineSegments | null = null;
  let ikOverlay: THREE.LineSegments | null = null;
  let magnetOverlay: THREE.LineSegments | null = null;
  const drawPoseOverlay = (): void => {
    const h = 1.5, k = -2.4, f = -0.3, h0 = -0.15, lean = 0.75;   // ★ 大腿抬到水平上方（躯干-大腿真45°）
    const th = 0.43, sh = 0.35, ft = 0.20;
    const pts: number[] = [];
    const seg = (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number): void => { pts.push(x1, y1, z1, x2, y2, z2); };
    for (const sgn of [-1, 1]) {
      const z0 = sgn * 0.08;
      const hx = 0, hy = 0.85, hz = z0 + sgn * h0 * 0.4;
      const a1 = h;
      const kx = hx + th * Math.sin(a1), ky = hy - th * Math.cos(a1), kz = hz;
      const a2 = a1 + k;
      const ax = kx + sh * Math.sin(a2), ay = ky - sh * Math.cos(a2), az = kz;
      const a3 = a2 + f + Math.PI;   // ★ 脚要Z字形：从折叠小腿再折回来指向前方（脚底朝下承重）
      const tx = ax + ft * Math.sin(a3), ty = ay - ft * Math.cos(a3), tz = az;
      seg(hx, hy, hz, kx, ky, kz);
      seg(kx, ky, kz, ax, ay, az);
      seg(ax, ay, az, tx, ty, tz);
    }
    // 躯干：骨盆→脊柱（前倾 lean）→ 头
    const sx = 0 + Math.sin(lean) * 0.5, sy = 0.85 + Math.cos(lean) * 0.5;
    seg(0, 0.85, 0, sx, sy, 0);
    seg(sx, sy, 0, sx + Math.sin(lean) * 0.25, sy + Math.cos(lean) * 0.25, 0);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    if (overlay) { viewer.actor.remove(overlay); overlay.geometry.dispose(); }
    overlay = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xff2222, depthTest: false }));
    overlay.renderOrder = 999;
    viewer.actor.add(overlay);
  };
  const drawIkOverlay = (): void => {
    type P3 = { x: number; y: number; z: number };
    type Side = { H: P3; targetKnee: P3; A: P3; eq?: { F?: { y: number }; cop?: { x: number; z: number } } };
    const hide = (): void => {
      if (ikOverlay) { viewer.actor.remove(ikOverlay); ikOverlay.geometry.dispose(); ikOverlay = null; }
    };
    if (!court || !court.released) { hide(); return; }
    const st = (globalThis as { __SQC_WORLD_IK?: Record<string, Side>; __IK_STATE?: Record<string, Side> }).__SQC_WORLD_IK
      ?? (globalThis as { __IK_STATE?: Record<string, Side> }).__IK_STATE;
    if (!st) { hide(); return; }
    const pos: number[] = [];
    const col: number[] = [];
    const line = (a: P3, b: P3, c: number): void => {
      pos.push(a.x, a.y, a.z, b.x, b.y, b.z);
      const r = ((c >> 16) & 255) / 255, g = ((c >> 8) & 255) / 255, bl = (c & 255) / 255;
      col.push(r, g, bl, r, g, bl);
    };
    const sub = (a: P3, b: P3): P3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
    const add = (a: P3, b: P3): P3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
    const mul = (a: P3, k: number): P3 => ({ x: a.x * k, y: a.y * k, z: a.z * k });
    const len = (a: P3): number => Math.hypot(a.x, a.y, a.z);
    const norm = (a: P3): P3 => { const n = len(a) || 1; return { x: a.x / n, y: a.y / n, z: a.z / n }; };
    const cross = (a: P3, b: P3): P3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
    const arrow = (from: P3, dir: P3, length: number): void => {
      const tip = add(from, mul(dir, length));
      line(from, tip, 0xffaa00);
      let side = cross(dir, { x: 0, y: 1, z: 0 });
      if (len(side) < 1e-6) side = cross(dir, { x: 1, y: 0, z: 0 });
      side = norm(side);
      const back = add(tip, mul(dir, -0.035));
      line(tip, add(back, mul(side, 0.018)), 0xffaa00);
      line(tip, add(back, mul(side, -0.018)), 0xffaa00);
    };
    for (const sideName of ['l', 'r'] as const) {
      const d = st[sideName];
      if (!d) continue;
      const ok = [d.H, d.targetKnee, d.A].every((p) => Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z));
      if (!ok) continue;
      line(d.H, d.targetKnee, 0x00e5ff);
      line(d.targetKnee, d.A, 0x00e5ff);
      const ki = sim.body.dofByName(`knee_${sideName}`, 2);
      if (ki >= 0) {
        const ka = sim.body.dofs[ki]!.anchorWorld;
        line(d.targetKnee, { x: ka[0]!, y: ka[1]!, z: ka[2]! }, 0xffd24a);
      }
      const u = norm(sub(d.targetKnee, d.A));
      const f = Math.max(0, d.eq?.F?.y ?? 0);
      arrow(d.A, u, Math.min(0.4, f * 0.0004));
      const cop = d.eq?.cop;
      if (cop) {
        const y = 0.02;
        line({ x: cop.x - 0.03, y, z: cop.z }, { x: cop.x + 0.03, y, z: cop.z }, 0xff00ff);
        line({ x: cop.x, y, z: cop.z - 0.03 }, { x: cop.x, y, z: cop.z + 0.03 }, 0xff00ff);
      }
    }
    if (pos.length === 0) { hide(); return; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    if (ikOverlay) { viewer.actor.remove(ikOverlay); ikOverlay.geometry.dispose(); }
    ikOverlay = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false }));
    ikOverlay.renderOrder = 999;
    viewer.actor.add(ikOverlay);
  };
  const drawMagnetOverlay = (): void => {
    const hide = (): void => {
      if (magnetOverlay) { viewer.actor.remove(magnetOverlay); magnetOverlay.geometry.dispose(); magnetOverlay = null; }
    };
    if (!court || !court.released) { hide(); return; }
    const mag = (globalThis as { __SQC_ASSIST_MAGNET?: Record<string, number> }).__SQC_ASSIST_MAGNET ?? {};
    const ik = (globalThis as { __SQC_WORLD_IK?: Record<string, { H?: {x:number;y:number;z:number}; targetKnee?: {x:number;y:number;z:number} }> }).__SQC_WORLD_IK;
    const pts: number[] = [];
    const line = (a: {x:number;y:number;z:number}, b: {x:number;y:number;z:number}): void => { pts.push(a.x,a.y,a.z,b.x,b.y,b.z); };
    for (const key of ['hip','knee'] as const) {
      const tau = mag[key] ?? 0;
      for (const side of ['l','r'] as const) {
        const i = sim.body.dofByName(`${key}_${side}`, 2);
        if (i < 0) continue;
        const d = sim.body.dofs[i]!;
        const ikSide = ik?.[side];
        const p0 = key === 'hip' ? ikSide?.H : ikSide?.targetKnee;
        if (!p0) continue;
        line({x:p0.x-0.025,y:p0.y,z:p0.z},{x:p0.x+0.025,y:p0.y,z:p0.z});
        line({x:p0.x,y:p0.y-0.025,z:p0.z},{x:p0.x,y:p0.y+0.025,z:p0.z});
        const ax = d.axisWorld;
        const len = Math.max(-0.12, Math.min(0.12, tau * 0.0015));
        if (Math.abs(len) > 1e-4) line(p0, {x:p0.x+ax[0]!*len,y:p0.y+ax[1]!*len,z:p0.z+ax[2]!*len});
      }
    }
    if (pts.length === 0) { hide(); return; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    if (magnetOverlay) { viewer.actor.remove(magnetOverlay); magnetOverlay.geometry.dispose(); }
    magnetOverlay = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xff00ff, depthTest: false }));
    magnetOverlay.renderOrder = 1000;
    viewer.actor.add(magnetOverlay);
  };
  const pbBtn = (id: string): HTMLButtonElement | null => document.getElementById(id) as HTMLButtonElement | null;
  const setSpeed = (v: number): void => {
    timeScale = v; stepRemain = 0; frameClock.reset();
    for (const [id, val] of [['pb-slow', 0.1], ['pb-half', 0.5], ['pb-norm', 1], ['pb-pause', 0]] as const) {
      pbBtn(id)?.classList.toggle('active', v === val);
    }
  };
  pbBtn('pb-slow')?.addEventListener('click', () => setSpeed(0.1));
  pbBtn('pb-half')?.addEventListener('click', () => setSpeed(0.5));
  pbBtn('pb-norm')?.addEventListener('click', () => setSpeed(1));
  pbBtn('pb-pause')?.addEventListener('click', () => setSpeed(0));
  pbBtn('pb-step1')?.addEventListener('click', () => { setSpeed(0); stepRemain += 1; });
  pbBtn('pb-step10')?.addEventListener('click', () => { setSpeed(0); stepRemain += 10; });

  // 关节回读：角度、速度、指令、实际、分层力矩
  const jointDump = (): string[] => {
    const body = sim.body as unknown as {
      dofs: Array<{ dofIndex: number; name: string; axis: number; angle: number; vel: number; tauMax: number }>;
    };
    const drv = (sim as unknown as { drive?: { lastBreakdown?: Array<Record<string, number>>; dampingParts?: Array<Record<string, number>> } }).drive;
    const ex = (sim as unknown as { executor?: { ledger: Array<{ cmd: number; applied: number; writes: number; saturated: boolean }> } }).executor;
    const L = ['name/axis	angle_deg	vel_rad_s	tau	cmd	applied	tauMax	sat	writes	act	servo	stiff	damp	ff	B_act	B_ref	B_tgt	B_joint'];
    for (const d of body.dofs) {
      const b = (drv?.lastBreakdown?.[d.dofIndex] ?? {}) as Record<string, number>;
      const dp = (drv?.dampingParts?.[d.dofIndex] ?? {}) as Record<string, number>;
      const l = ex?.ledger[d.dofIndex];
      const tau = (b.act ?? 0) + (b.itb ?? 0) + (b.lum ?? 0) + (b.servo ?? 0) + (b.ff ?? 0) + (b.damp ?? 0) + (b.stiff ?? 0);
      L.push(`${d.name}/${d.axis}	${(d.angle * 57.29578).toFixed(2)}	${d.vel.toFixed(4)}	${tau.toFixed(2)}	${(l?.cmd ?? 0).toFixed(2)}	${(l?.applied ?? 0).toFixed(2)}	${d.tauMax}	${l?.saturated ? 1 : 0}	${l?.writes ?? 0}	${(b.act ?? 0).toFixed(2)}	${(b.servo ?? 0).toFixed(2)}	${(b.stiff ?? 0).toFixed(2)}	${(b.damp ?? 0).toFixed(2)}	${(b.ff ?? 0).toFixed(2)}	${(dp.actuator ?? 0).toFixed(2)}	${(dp.reflex ?? 0).toFixed(2)}	${(dp.target ?? 0).toFixed(2)}	${(dp.joint ?? 0).toFixed(2)}`);
    }
    return L;
  };
  (globalThis as { __jointDump?: () => string[] }).__jointDump = jointDump;

  // ★ §2.253 导出本帧（用户：复制此刻关节数据和 CoP）
  const exportFrame = (): void => {
    const body = sim.body as unknown as {
      dofs: Array<{ dofIndex: number; name: string; axis: number; angle: number; vel: number; tauMax: number }>;
    };
    const ctl = control as unknown as { sensors?: { com: number[]; comVel: number[]; feet: Array<Record<string, number | boolean | string>> }; warner?: unknown; drive?: unknown };
    const drv = (ctl.drive ?? (sim as unknown as { drive?: unknown }).drive) as { lastBreakdown?: Array<Record<string, number>> } | undefined;
    const s = ctl.sensors;
    const L: string[] = [];
    L.push(`# 帧导出  physFrame=${sim.steps}  t=${sim.clock.toFixed(4)}s`);
    if (s) {
      const mm = (v: number): string => (v * 1000).toFixed(1);
      L.push(`CoM_mm: x=${mm(s.com[0]!)} y=${mm(s.com[1]!)} z=${mm(s.com[2]!)}`);
      L.push(`CoMVel_mm_s: x=${mm(s.comVel[0]!)} y=${mm(s.comVel[1]!)} z=${mm(s.comVel[2]!)}`);
      for (const f of s.feet) {
        L.push(`foot_${f.side}: fz=${Number(f.fz).toFixed(1)}N loaded=${Boolean(f.loaded)} copValid=${Boolean(f.copValid)} copX=${mm(Number(f.copX))} copZ=${mm(Number(f.copZ))} posX=${mm(Number(f.x))} posZ=${mm(Number(f.z))}`);
      }
    }
    L.push(...jointDump());
    const text = L.join('\\n');
    console.log(text);
    const btn = pbBtn('pb-export');
    const done = (): void => { if (btn) { btn.textContent = '已复制✓'; setTimeout(() => { btn.textContent = '导出本帧(C)'; }, 900); } };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(done);
    } else done();
  };
  pbBtn('pb-export')?.addEventListener('click', exportFrame);
  document.getElementById('hud-toggle')?.addEventListener('click', () => {
    const hud = document.getElementById('hud');
    const toggle = document.getElementById('hud-toggle');
    if (!hud) return;
    const hide = hud.style.display !== 'none';
    hud.style.display = hide ? 'none' : '';
    if (toggle) toggle.textContent = hide ? '显示HUD' : '隐藏HUD';
  });
  const walkDetails = pbBtn('walk-details');
  walkDetails?.addEventListener('click', () => {
    const expanded = !hud?.classList.toggle('compact');
    walkDetails.textContent = expanded ? '精简数据' : '完整数据';
    walkDetails.setAttribute('aria-expanded', String(expanded));
  });
  pbBtn('hud-copy')?.addEventListener('click', () => {
    const btn = pbBtn('hud-copy');
    const text = `URL: ${location.href}
${hud?.textContent ?? ''}

${jointDump().join('\n')}`;
    const finish = (ok: boolean): void => {
      if (!btn) return;
      btn.textContent = ok ? '已复制✓' : '复制失败';
      setTimeout(() => { btn.textContent = '复制HUD'; }, 900);
    };
    const fallback = (): boolean => {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove();
      return ok;
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(() => finish(true)).catch(() => finish(fallback()));
    } else {
      finish(fallback());
    }
  });
  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'c' || ev.key === 'C') exportFrame();
    if (ev.key === 'f' || ev.key === 'F') {
      const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env;
      if (env) {
        const on = env.SQC_FLOATING_ID !== '1';
        env.SQC_FLOATING_ID = on ? '1' : '0';
        if (on && env.SQC_FLOATING_MIX === undefined) env.SQC_FLOATING_MIX = '0.05';
        console.log(`[FLOATING_ID] ${on ? 'on' : 'off'} mix=${env.SQC_FLOATING_MIX ?? '1'}`);
      }
    }
    if (ev.key === 'l' || ev.key === 'L') {
      const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env;
      if (env) {
        const on = (env.SQC_SUPPORT_FZ_LOAD_K ?? '0') === '0';
        env.SQC_SUPPORT_FZ_LOAD_K = on ? '0.01' : '0';
        env.SQC_SUPPORT_FZ_LOAD_KI = on ? '0.3' : '0';
        console.log(`[FZ_LOAD] ${on ? 'on' : 'off'} K=${env.SQC_SUPPORT_FZ_LOAD_K} KI=${env.SQC_SUPPORT_FZ_LOAD_KI}`);
      }
    }
    if (ev.key === 'w' || ev.key === 'W') {
      const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env;
      if (env) {
        const on = env.SQC_FLOATING_BASE_SOLVE !== '1';
        env.SQC_FLOATING_BASE_SOLVE = on ? '1' : '0';
        if (on) {
          if (env.SQC_FLOATING_W_ANKLE_W === undefined) env.SQC_FLOATING_W_ANKLE_W = '0.2';
          if (env.SQC_FLOATING_W_PRESSURE_W === undefined) env.SQC_FLOATING_W_PRESSURE_W = '20';
        }
        console.log(`[W_QP] ${on ? 'on' : 'off'} ankle=${env.SQC_FLOATING_W_ANKLE_W ?? '0'} pressure=${env.SQC_FLOATING_W_PRESSURE_W ?? '0'}`);
      }
    }
    if (ev.key === 'r' || ev.key === 'R') {
      const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env;
      if (env) {
        const on = env.SQC_FOOT_RECOVER !== '1';
        env.SQC_FOOT_RECOVER = on ? '1' : '0';
        if (on) {
          if (env.SQC_FOOT_RECOVER_KP === undefined) env.SQC_FOOT_RECOVER_KP = '200';
          if (env.SQC_FOOT_RECOVER_KD === undefined) env.SQC_FOOT_RECOVER_KD = '20';
        }
        console.log(`[FOOT_RECOVER] ${on ? 'on' : 'off'} KP=${env.SQC_FOOT_RECOVER_KP ?? '0'} KD=${env.SQC_FOOT_RECOVER_KD ?? '0'}`);
      }
    }
    if (ev.key === 'g' || ev.key === 'G') {
      const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env;
      if (env) {
        const on = (env.SQC_COP_CENTER_BLEND ?? '0') === '0';
        env.SQC_COP_CENTER_BLEND = on ? '0.5' : '0';
        console.log(`[COP_CENTER] ${on ? 'on' : 'off'} blend=${env.SQC_COP_CENTER_BLEND}`);
      }
    }
  });

  function frame(now: number): void {
    const gFrame = globalThis as { __SQC_FRAME_COUNT?: number; __SQC_LAST_FRAME_AT?: number };
    gFrame.__SQC_FRAME_COUNT = (gFrame.__SQC_FRAME_COUNT ?? 0) + 1;
    gFrame.__SQC_LAST_FRAME_AT = now;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (!squatRt && !dashRt && !armorRt && !summonRt && !jumpFlight) {
      const pdCmd = (globalThis as { __SQC_CMD_PD?: { cmd?: string } }).__SQC_CMD_PD?.cmd;
      const riseStale = !!(globalThis as { __SQC_RISE_CMD?: unknown }).__SQC_RISE_CMD
        || !!(globalThis as { __SQC_JUMP_STATE?: unknown }).__SQC_JUMP_STATE;
      const normalStand = baseState() === 'stand' && pdCmd === 'stand' && !riseStale;
      if (jumpAwaitStand && normalStand) jumpAwaitStand = false;
      if (queuedJumpAt >= 0 && sim.clock >= queuedJumpAt && normalStand) {
        const busy = control.walkActive || control.singleLegActive;
        const feetDown = sim.body.footNormalForce('l', sim.dt) > 5 && sim.body.footNormalForce('r', sim.dt) > 5;
        if (!busy && feetDown && (jumpButton ?? squatButton)) {
          queuedJumpAt = -1;
          startSquatRequest('jump', (jumpButton ?? squatButton)!);
        }
      }
    }
    if (pendingSquat && !squatRt && !dashRt && !armorRt && !summonRt && !jumpFlight) {
      const busy = control.walkActive || control.singleLegActive;
      if (!busy && baseState() === 'stand') {
        if (pendingSquatReadyT < 0) pendingSquatReadyT = sim.clock;
        const feetDown = sim.body.footNormalForce('l', sim.dt) > 5 && sim.body.footNormalForce('r', sim.dt) > 5;
        if (feetDown && sim.clock - pendingSquatReadyT >= 0.12) {
          const nm = pendingSquat;
          const bt = pendingSquatBtn ?? squatButton;
          pendingSquat = null; pendingSquatBtn = null; pendingSquatReadyT = -1;
          if (bt) startSquatRequest(nm, bt);
        }
      } else pendingSquatReadyT = -1;
    }
    // ★ §2.670 刚体上身（任何时刻切换都生效：世界冻结+脊柱超刚锁，独立于控制器）
    freezeUpperStep(
      sim.body as unknown as { indexByKey: Map<string, number>; bodies: Array<unknown>; dofByName(j: string, a: number): number },
      control.warner.manual as unknown as { setAngle(j: string, a: number, r: number, kp?: number, kd?: number): void; pin(j: string, a: number, v: boolean): void; clearAngle(j: string, a: number): void },
    );
    // 正常播放、慢放和单帧共用同一入口。每拍只交给当前动作一次。
    const steps = stepRemain > 0 ? Math.min(stepRemain, frameClock.maxSteps) : frameClock.steps(dt, timeScale);
    if (stepRemain > 0) stepRemain -= steps;
    for (let i = 0; i < steps; i++) {
      if (heldProp && !summonRt) maintainHeldProp();
      applyCombatPose();
      if (DRIVE_OFF) sim.driveEnabled = false;
      if (summonRt) {
        summonRt.step();
        if (summonRt.finished) finishSummonRequest();
      } else if (armorRt) {
        armorRt.step();
        if (armorRt.finished) finishReassembleRequest();
      } else if (dashRt) {
        dashRt.step();
        if (dashRt.finished) finishDashRequest();
      } else if (jumpFlight) {
        jumpFlight.step();
        if (jumpFlight.finished) clearJumpFlight();
      } else if (squatRt) {
        squatRt.step();
        court = squatRt.court;
        if (squatRt.finished) finishSquatRequest();
      } else {
        if (sim.controller && (globalThis as { __SQC_STAND_V2_ACTIVE?: unknown }).__SQC_STAND_V2_ACTIVE !== 1) {
          supportClean(stepCtx, 'r'); supportClean(stepCtx, 'l');
        }
        if (posePreview) {
          const rb = sim.body.root();
          rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
          rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
        }
        sim.advance(1);
        if (court) squatFrame(sim, control, court);
      }
      (globalThis as { __SQC_COURT_STATE?: { exists: boolean; released: boolean } }).__SQC_COURT_STATE = { exists: !!court, released: !!court?.released };
      tickWalkCheck();
      tickGame();
      probeStep();
    }
    combatUpdateFrame(Math.max(0, sim.clock - terrainClock));
    terrainUpdateFrame();
    if (!summonRt) maintainHeldProp();
    drawIkOverlay();
    drawMagnetOverlay();
    updateArmorFragments();
    (globalThis as { __SQC_ENTITIES?: unknown }).__SQC_ENTITIES = {
      count: sim.limbs.entities.length,
      parts: sim.limbs.debugState(),
    };
    if (dashBullet && dashBulletMesh) {
      const bp = dashBullet.body.translation();
      dashBulletMesh.position.set(bp.x, bp.y, bp.z);
      if (dashBulletAt >= 0 && sim.clock - dashBulletAt > 1.2 && !dashEnded) clearDashBullet();
    }
    {
      let grip = 0;
      if (dashRt) grip = dashRt instanceof DashAttack ? Math.min(1.38, dashRt.motion.load * 1.75) : 1;
      else if (armorRt) grip = 0;
      else if (summonRt) {
        if (summonRt.phase === 'crouch') grip = 1;
        else if (summonRt.phase === 'conjure') grip = 0;
        else if (heldProp?.kind === 'knife') grip = summonRt.phase === 'grab' ? Math.min(1, summonRt.phaseT / summonRt.grabT) : 1;
      } else if (heldProp?.kind === 'knife') grip = 1;
      viewer.grip = grip;
    }
    viewer.syncShowcase(sim, dt);
    syncPropMesh();
    (globalThis as { __SQC_HELD_PROP?: unknown }).__SQC_HELD_PROP = heldProp
      ? { kind: heldProp.kind, hand: heldProp.hand, visible: heldProp.group.visible, pos: [+heldProp.group.position.x.toFixed(3), +heldProp.group.position.y.toFixed(3), +heldProp.group.position.z.toFixed(3)], dir: heldProp.kind === 'knife' && heldProp.group.visible ? tmpPropDir.toArray().map((v) => +v.toFixed(3)) : null, load: sim.heldLoad ? +sim.heldLoad.mass.toFixed(2) : 0 }
      : null;
    (globalThis as { __SQC_CARRY_STATE?: unknown }).__SQC_CARRY_STATE = heldProp
      ? {
          kind: heldProp.kind,
          hand: heldProp.hand,
          walking: control.walkActive,
          singleLeg: control.singleLegActive,
          action: control.actions.status.id || null,
          load: sim.heldLoad ? +sim.heldLoad.mass.toFixed(2) : 0,
        }
      : null;
    viewer.render();
    updateHud(now);
    requestAnimationFrame(frame);
  }

  const hud = document.getElementById('hud');
  const hudDetails = document.getElementById('hud-details');
  const walkSummary = document.getElementById('walk-summary');
  hud?.classList.add('compact');
  const phases: Record<string, string> = {
    prepare: '准备', shift: '移重', lift: '抬脚', single: '单支撑', land: '落脚', settle: '确认承重', hold: '保持', return: '回中',
  };
  // 接重阶段只解释本拍的交接结果，页面不按读数另判一次。
  const loadMessages: Record<string, string> = {
    contact: '等待接触', 'not-loaded': '等待承重', 'load-share': '等待移重',
    'lost-support': '等待支撑', 'no-support-polygon': '等待足底接触', 'grip-lost': '等待抓地',
    'com-outside-azr': '等待重心回稳', 'xcom-outside-azr': '等待重心回稳',
    'com-outside-next-stance': '等待重心移入', 'xcom-outside-next-stance': '等待重心移入',
    'com-speed': '等待减速', 'body-tilt': '等待身体回正', 'feet-tilt': '等待脚掌放平', settling: '确认稳定',
  };
  const actionNames = {
    jump: '大跳', hop: '小跳', dash: '冲刺', attack: '攻击', walk: '走一步',
    hold: '等待', recover: '恢复', equip: '取物',
  };
  function chaseSummary(): string {
    const snap = chaseDirector.getSnapshot();
    const player = combatArena?.targets.find(b => b.id === roamCombatTargetId);
    const cd = cooldowns.remaining(sim.clock);
    const remaining = (s: number) => s > 0 ? (Math.ceil(s * 10) / 10).toFixed(1) + 's' : '就绪';
    // 界面合并相邻的步子，实际队列仍然逐步取出。提前显示下一次过障和落地后的行动。
    const queued: string[] = [];
    let i = snap.pending.length - 1;
    while (i >= 0 && queued.length < 3) {
      const { action } = snap.pending[i--]!;
      if (action.kind === 'walk') {
        let count = 1;
        while (i >= 0) {
          const next = snap.pending[i]!.action;
          if (next.kind !== 'walk' || next.wave) break;
          count++;
          i--;
        }
        queued.push((action.wave ? '出剑走' : '走') + count + '步');
      } else if (action.kind === 'hop') queued.push('小跳' + action.distance.toFixed(1) + 'm');
      else if (action.kind === 'equip') queued.push(action.weapon === 'knife' ? '取剑' : '取弹');
      else if (action.kind === 'attack' && action.ranged) queued.push(ATTACK_SPECS[action.ranged].label);
      else queued.push(actionNames[action.kind]);
    }
    let phase = snap.decision ? actionNames[snap.decision.type] : '准备';
    if (snap.active?.action?.kind === 'walk' && snap.active.action.stepYaw) phase = '弧线行走';
    if (summonRt) {
      const label = { brace: '收脚', crouch: '下蹲', conjure: '升起', grab: '抓握', rise: '起身', settle: '站稳', done: '完成' };
      phase = (summonRt.kind === 'knife' ? '取剑' : '取弹') + ' · ' + label[summonRt.phase];
    }
    if (armorRt) phase = (armorRt.opts.cause === 'stuck' ? '卡死重组' : '重组') + (armorRt.phase === 'scatter' ? ' · 散开' : ' · 汇合');
    if (dashRt instanceof DashAttack) {
      const m = dashRt.motion;
      const flight = { flyover: '飞越头顶', front: '降至前方', show: '正面示警' }[m.stage];
      const label = { crouch: '悬浮深蹲', charge: '蓄力', approach: flight, aim: '锁定', strike: '冲撞',
        brake: '刹停', settle: '收招', ended: '结束' }[m.phase];
      const wait = m.phase === 'aim' ? DASH.aim - m.time : DASH.windup - m.elapsed;
      phase = '冲刺 · ' + label + (wait > 0 ? ' ' + remaining(wait) : '');
    }
    if (jumpFlight) {
      const { action, elapsed, timing, phase: stage } = jumpFlight;
      const label = { crouch: '下蹲', charge: '蓄力', launch: '蹬地', air: '腾空',
        land: '缓冲', settle: '站稳', done: '结束' }[stage];
      phase = actionNames[action.kind] + ' · ' + label
        + (elapsed < timing.windup ? ' ' + remaining(timing.windup - elapsed) : '');
    }
    const attacking = combatDirector?.active;
    if (attacking) {
      const left = attacking.spec.windup - attacking.t;
      phase = attacking.spec.label + (attacking.released
        ? attacking.kind === 'bombThrow' ? ' · 已投出' : ' · 收招'
        : ' ' + remaining(left));
    }
    // 追击中上身与脚步同时工作，显示下肢的实际相位。只有完成承重交接才计步。
    if (control.walkActive) {
      const stage = control.walkPhase;
      const step = pilotState.mode === 'wait_stop' ? '收脚回中'
        : stage === 'prepare' ? '起步移重' : stage === 'settle' ? '换重' : phases[stage ?? ''] ?? '准备';
      phase = (attacking ? phase : heldProp?.kind === 'knife' ? '持剑' : '空手') + ' · ' + step;
    }
    const hp = player ? player.hp + '/' + player.maxHp : '—';
    const shooting = shotWindow();
    const range = chaseDirector.cfg.playerRange;
    if (playerFireButton) {
      playerFireButton.disabled = !shooting.canFire;
      playerFireButton.textContent = '玩家反击 · ' + range + 'm';
    }
    const goal = snap.predicted;
    return [
      '海猫追击   ' + sim.clock.toFixed(1) + 's    玩家 ' + hp,
      '距离 ' + shooting.distance.toFixed(1) + 'm   射程  海猫 ' + HAIMAO_RANGE + 'm / 玩家 ' + range + 'm',
      phase + '   本轮 ' + pilotState.walks + ' 步',
      '冲刺 ' + remaining(cd.dash) + '   大跳 ' + remaining(cd.jump) + '   小跳 ' + remaining(cd.hop),
      '远冲 >' + chaseDirector.cfg.farDashDist + 'm   大跳 >' + chaseDirector.cfg.farJumpDist + 'm   近冲 2.5–8m',
      dashRt instanceof DashAttack
        ? '离地 ' + dashRt.motion.lift.toFixed(1) + 'm   飞越 → 正面示警 → 冲撞'
        : '待执行   ' + (queued.join(' → ') || '—') + (i >= 0 ? ' …' : ''),
      '黄线 当前步   青线 后续路线   粉虚线 瞄准',
      '躯干护甲 ' + (shooting.torso?.hp ?? 0) + (goal ? '    拦截点 (' + goal.x.toFixed(1) + ', ' + goal.z.toFixed(1) + ')' : ''),
      '种子   巡游 ' + checkSeed + '   地形 ' + terrainSeed,
    ].join('\n') + '\n';
  }

  function updateWalkSummary(): void {
    if (!walkSummary || !walkDetails) return;
    const checking = ownsWalk('free') && !chaseEnabled && !!freePlan;
    document.body.classList.toggle('walk-check', checking || chaseEnabled);
    document.body.classList.toggle('chasing', chaseEnabled);
    walkDetails.hidden = !(checking || chaseEnabled) || hud?.style.display === 'none';
    if (chaseEnabled) {
      walkSummary.textContent = chaseSummary();
      return;
    }
    if (!checking || !freePlan) {
      if (walkSummary.textContent) walkSummary.textContent = '';
      return;
    }
    const { __SQC_WALK_STATE: ws, __SQC_TURN_CYCLE: cycle } = globalThis as {
      __SQC_WALK_STATE?: WalkState; __SQC_TURN_CYCLE?: { reasons?: string[] };
    };
    const total = control.walkStepsDone;
    const done = total - (freeStream?.start ?? 0);
    const last = control.walkLastCycle;
    const stepYaw = freePlan.segmentAt(done)?.stepYaw ?? 0;
    const direction = stepYaw < 0 ? '左转' : stepYaw > 0 ? '右转' : '直行';
    const side = ws?.stanceSide === 'l' ? '左脚' : '右脚';
    const settling = ws?.phase === 'settle' || ws?.phase === 'hold';
    const phase = settling && (ws.stopping || last?.stopped) ? '停步回中'
      : ws?.phase === 'settle' ? `${side}已落地 · ${loadMessages[cycle?.reasons?.[0] ?? ''] ?? '确认承重'}`
      : (ws?.stanceSide ? side + '支撑 · ' : '') + (phases[ws?.phase ?? ''] ?? '准备');
    const title = freeStream ? `随机行走 · 第 ${freeStream.batch + 1} 批 · 种子 ${checkSeed}` : '手动行走';
    const rhythm = pace.steps
      ? `近${pace.steps}步 · ${Math.round(pace.cadence)} 步/分 · ${Math.round(pace.stepLength * 100)} cm/步 · ${pace.speed.toFixed(2)} m/s`
      : '等待首步闭合';
    const detail = last
      ? `上一步落脚偏差 ${Math.round(last.landingError * 1000)} mm · 朝向误差 ${(last.yawError * 180 / Math.PI).toFixed(1)}°\n`
        + `支撑余量 ${Math.round(last.xcomMargin * 1000)} mm · 换重 ${last.loadTime.toFixed(2)} s`
      : '';
    walkSummary.textContent = `${title}\n已闭合 ${done}/${freePlan.input.count} 步 · 累计 ${total} 步\n`
      + `${direction} · ${phase}\n${rhythm}\n${detail}\n`;
  }
  let fpsN = 0, fpsShown = 0, fpsT = 0;
  function updateHud(now: number): void {
    fpsN++;
    if (now - fpsT > 500) {
      fpsShown = Math.round((fpsN * 1000) / (now - fpsT));
      fpsN = 0; fpsT = now;
    }
    if (!hud || !hudDetails) return;
    updateWalkSummary();
    const t = sim.torso().translation();
    const weight = sim.sk.massTotal * 9.81;
    const fz = (sim.body.footNormalForce('l', DT) + sim.body.footNormalForce('r', DT)) / weight * 100;
    const st = control.actions.status;
    const actName = control.walkActive ? '行走' : st.id ? `${st.id}  t=${st.t.toFixed(1)}s${st.active ? '' : '（完）'}` : baseState() === 'squat' ? '蹲姿（空闲）' : '站定';
    const prop = control.lastProposal;
    const sup = prop?.support;
    const est = prop?.est;
    const tf = (v: number | undefined) => v === undefined || !isFinite(v) ? '∞' : v.toFixed(2);
    // ★ §2.671 方向力矩 UI 回读（受力解剖）：各方向链路净力矩（脊Σ/髋/膝/踝发动机电机）+ 救援量
    const drv = (control.warner as unknown as { drive: { lastBreakdown: Array<{ act: number; servo: number; stiff: number; damp: number; ff: number }>; dampingParts?: Array<Record<string, number>> } }).drive;
    const tq = (n: string, a: number): number => {
      const i = sim.body.dofByName(n, a);
      if (i < 0) return 0;
      const d0 = sim.body.dofs[i]!;
      if (d0.engineMotor) return (d0 as unknown as { motorTqEst?: number }).motorTqEst ?? 0;
      const b = drv.lastBreakdown[i] ?? { act: 0, servo: 0, stiff: 0, damp: 0, ff: 0 };
      return b.act + b.servo + b.stiff + b.damp + (b.ff ?? 0);   // ★ 补 ff（基础力/staticBalance/回正力全在 ff 通道）
    };
    const dirRow = (axis: number): string => {
      const spine = tq('spine1', axis) + tq('spine2', axis) + tq('spine3', axis);
      const hipL = tq('hip_l', axis), hipR = tq('hip_r', axis);
      const knee = tq('knee_r', axis), ank = tq('foot_r', axis);
      const hip = hipL + hipR;
      return `脊${spine.toFixed(0).padStart(5)} 髋L${hipL.toFixed(0).padStart(4)} 髋R${hipR.toFixed(0).padStart(4)} 膝${knee.toFixed(0).padStart(4)} 踝${ank.toFixed(0).padStart(5)} Σ${(spine + hip + knee + ank).toFixed(0).padStart(5)}`;
    };
    const hls = court ? estimateHipLevel(sim, court) : null;
    const dampOne = (n: string, a: number, tag: string): string => {
      const i = sim.body.dofByName(n, a);
      const p = i >= 0 ? drv.dampingParts?.[i] : undefined;
      if (!p) return `${tag}:--`;
      const f = (v: unknown): string => Number(v ?? 0).toFixed(0);
      return `${tag}:${f(p.actuator)}/${f(p.reflex)}/${f(p.target)}/${f(p.joint)}`;
    };
    const shankHudLine = (): string => {
      const sh = (globalThis as unknown as { __SQC_SHANK_HUD?: Record<string, { align: number; eLat: number; soft: number; targetDeg: number; actualDeg: number; active: number; fade: number; chainOk: number }> }).__SQC_SHANK_HUD;
      if (!sh) return '';
      const one = (s: 'l' | 'r'): string => {
        const v = sh[s];
        if (!v) return '-';
        return `align=${v.align} eLat=${v.eLat.toFixed(0)} soft=${v.soft.toFixed(2)} -> ${v.targetDeg.toFixed(1)}° (${v.actualDeg.toFixed(1)}°)`;
      };
      return `侧向踝: L ${one('l')} | R ${one('r')}
`;
    };
    const hipHudLine = (): string => {
      const hh = (globalThis as unknown as { __HIP_HUD?: Record<string, { knee0: number; fLat: number; fParallel: number; fParallelSigned: number; fPerpSag: number; hip0Delta: number; hip1Delta: number; valgusHip0: number; valgusHip1: number; hip0T: number; hip1T: number }> }).__HIP_HUD;
      if (!hh) return '';
      const one = (s: 'l' | 'r'): string => {
        const v = hh[s];
        if (!v) return '-';
        const d = (x: number): string => (x * 57.2958).toFixed(1);
        return `knee0=${d(v.knee0)}° fLat=${v.fLat.toFixed(0)} fSag=${v.fPerpSag.toFixed(0)} fParS=${v.fParallelSigned.toFixed(0)} hip0Δ=${d(v.hip0Delta)}° hip1Δ=${d(v.hip1Delta)}° val=${d(v.valgusHip0)}/${d(v.valgusHip1)}°`;
      };
      return `髋: L ${one('l')} | R ${one('r')}
`;
    };
    const sag16HudLine = (): string => {
      const sg = (globalThis as unknown as { __SAG16?: Record<string, { hipFf: number; idHip: number; idKnee: number }> }).__SAG16;
      if (!sg) return '';
      const one = (s: 'l' | 'r'): string => {
        const v = sg[s];
        if (!v) return '-';
        return `${s} hipFf=${v.hipFf.toFixed(0)} idHip=${v.idHip.toFixed(0)} idKnee=${v.idKnee.toFixed(0)}`;
      };
      return `矢状ID: ${one('l')} | ${one('r')}
`;
    };
    const dampLine = [
      dampOne('hip_l', 0, 'hL0'), dampOne('hip_l', 2, 'hL2'), dampOne('knee_l', 2, 'kL2'),
      dampOne('foot_l', 0, 'fL0'), dampOne('foot_l', 2, 'fL2'),
      dampOne('hip_r', 0, 'hR0'), dampOne('knee_r', 2, 'kR2'), dampOne('foot_r', 0, 'fR0'),
    ].join(' ');
    const seedLabel = currentSeed === null ? '--' : `${currentSeed}${fixedSeed !== null ? '（URL固定）' : ''}`;
    hudDetails.textContent =
      `种子: ${seedLabel}
` +
      `FPS ${fpsShown}\n` +
      (() => {
        const sls = (globalThis as unknown as { __SQC_SLS_STATE?: Record<string, unknown> }).__SQC_SLS_STATE;
        if (!sls || (!control.singleLegActive && (sls.phase !== 'done' || control.walkActive || control.actions.status.active))) return '';
        const n = (k: string, d = 0): number => { const v = Number(sls[k]); return Number.isFinite(v) ? v : d; };
        if (sls.phase === 'done') {
          const outcomes: Record<string, string> = {
            standing: '已落回原脚位并恢复双支撑',
            'recovered-step': '已应急落脚并恢复双支撑',
            'no-entry-support': '起姿缺少稳定双支撑',
            'no-weight-transfer': '未完成移重',
            'unavailable-gait': '没有匹配的步态表项',
            'illegal-posture': '单支撑姿态未通过',
            'lost-support': '支撑脚失去接触',
            'no-touchdown': '落脚未稳定接地',
            'unstable-landing': '双支撑未稳定',
          };
          return `单腿站立 · ${outcomes[String(sls.result)] ?? '已结束'}\n`;
        }
        const posture = sls.phase === 'single' ? (sls.legal ? ' · 姿态合格' : ' · 姿态越界') : '';
        const recovery = sls.emergencyLand ? ' · 应急落脚' : '';
        const next = sls.pendingSupport ?? sls.frontFootSide;
        const nextText = next && (sls.pendingSupport || sls.phase === 'hold')
          ? ` · ${sls.pendingSupport ? '已预约' : '下一步'}${next === 'l' ? '左' : '右'}支撑` : '';
        const done = n('closedCycles', n('completedSteps'));
        return `交替支撑 · 已完成 ${done} 步 · ${phases[String(sls.phase)] ?? '-'}${posture}${recovery}${nextText} · 脚位偏差 ${(1000 * n('horizontalError')).toFixed(1)} mm · 脚掌倾角 ${(n('swingTilt') * 180 / Math.PI).toFixed(1)}° · 髋位移 ${(1000 * n('hipDrift')).toFixed(1)} mm · 落脚承重 ${(100 * n('swingLoad')).toFixed(0)}%\n`;
      })() +
      (() => {
        if (!control.walkActive) return '';
        const f = (globalThis as unknown as { __SQC_WALK_FEET?: Record<string, unknown> }).__SQC_WALK_FEET;
        if (!f) return '';
        const fmtFoot = (v: unknown): string => {
          const o = v as Record<string, unknown> | null;
          if (!o) return '-';
          return `(${Number(o.x).toFixed(2)},${Number(o.y).toFixed(2)},${Number(o.z).toFixed(2)}) ${o.contact ? '接' : '离'}${o.flat ? '平' : ''}/${String(o.grip ?? '-')}`;
        };
        const fmtPt = (v: unknown): string => {
          const o = v as Record<string, number> | null;
          if (!o) return '-';
          return `(${Number(o.x).toFixed(2)},${Number(o.y).toFixed(2)},${Number(o.z).toFixed(2)})`;
        };
        const ws = (globalThis as unknown as { __SQC_WALK_STATE?: Record<string, unknown> }).__SQC_WALK_STATE;
        const space = f.spacing as { width: number };
        const side = (s: unknown) => s === 'l' ? '左' : s === 'r' ? '右' : '双脚';
        const label = ws?.stopping ? '等待落稳' : ws?.cycle ? '持续行走' : '迈一步';
        return `${label} · 已完成 ${String(ws?.stepCount ?? 0)} 步 · ${ws?.stepMode === 'repeat' ? '后续步' : '首步'} · ${String(f.phase)} · ${side(f.stance)}支撑 · 步宽 ${Math.round(space.width * 1000)} mm / 目标 ${Math.round(Number(ws?.stepWidth ?? 0) * 1000)} mm
左 ${fmtFoot(f.l)} 右 ${fmtFoot(f.r)} 目标 ${fmtPt(f.target)} 实际 ${fmtPt(f.actual)} 误差 ${fmtPt(f.err)}
`;
      })() +
      (() => {
        if (!control.walkActive) return '';
        if (ownsWalk('free')) return '';
        const tr = (globalThis as unknown as { __SQC_FAST_TURN?: { mode?: string; phase?: string; completed?: number; psi?: number; targetYaw?: number; feetTarget?: { x: number; z: number } | null } }).__SQC_FAST_TURN;
        if (!tr || tr.psi === undefined) return '';
        const torsoYaw = worldAngles(sim.torso().rotation())[1] * 180 / Math.PI;
        const psi = Number(tr.psi) * 180 / Math.PI;
        const tgt = tr.feetTarget ? ` 落点(${tr.feetTarget.x.toFixed(2)},${tr.feetTarget.z.toFixed(2)})` : '';
        return `转向 · 已完成 ${control.walkStepsDone} 步 · ${String(tr.mode)}/${String(tr.phase)} · 计划 ${psi.toFixed(1)}° / 躯干 ${torsoYaw.toFixed(1)}°${tgt}
`;
      })() +
      `动作: ${actName}   伺服: ${control.walkActive ? 'walk' : baseState()}${court ? ' · 法庭' : ''}   起立路径: ${
        (globalThis as { __SQC_USE_STAGE1?: { use?: number } }).__SQC_USE_STAGE1?.use === 1
          ? 'RiseCommand/Stage1B'
          : (globalThis as { __SQC_RISE_CMD?: unknown }).__SQC_RISE_CMD ? 'RiseCommand' : 'SquatRuntime/servo'
      }\n` +
      (st.phase ? `阶段: ${st.phase}\n` : '') +
      (court ? (court.released
        ? `法庭: ★★★已放开★★★ 放开于 t=${court.settle.toFixed(1)}s｜当前 t=${court.t.toFixed(2)}s（自由）`
        : `法庭: 静置中(扶) t=${court.t.toFixed(1)}/${court.settle.toFixed(1)}s — ${(court.settle - court.t).toFixed(1)}s 后放开`)
        + ` com=(${(control.sensors.com[0]! * 100).toFixed(1)},${(control.sensors.com[2]! * 100).toFixed(1)})cm tilt=(p${(control.sensors.torsoTilt[0]! * 57.3).toFixed(1)},r${(control.sensors.torsoTilt[1]! * 57.3).toFixed(1)})°${court.fall >= 0 ? `  ✗倒下@${court.fall.toFixed(2)}s ${court.reason}` : '  ✓站住'}${court.safeExit !== undefined && court.safeExit >= 0 ? `  安全区@${court.safeExit.toFixed(2)}s ${court.safeReason ?? ''}` : ''}\n` : '') +
      `预警: level=${prop?.level ?? '-'}  ${prop?.reason ?? ''}\n` +
      (sup ? `支撑: ${sup.mode}/${sup.phase} 负载${sup.loadOk ? 'ok' : 'NO'} 建议${sup.suggest}\n` : '') +
      (() => {
        const sh = (globalThis as unknown as { __SUPPORT_HUD?: { side: string; phase: string; targetDiff: number; upperLean: number } }).__SUPPORT_HUD;
        return sh ? `支撑侧: ${sh.side}  相位: ${sh.phase}  ΔFz目标: ${sh.targetDiff.toFixed(0)}N  upperLean: ${(sh.upperLean * 57.3).toFixed(1)}°
` : '';
      })() +
      (est ? `预测: risk=${est.risk} TTB x=${tf(est.ttbX)}s z=${tf(est.ttbZ)}s\n` : '') +
      (est ? `XCoM x=${est.xcomX.toFixed(3)} z=${est.xcomZ.toFixed(3)}\n` : '') +
      `胸腔 y = ${t.y.toFixed(4)} m   x = ${t.x.toFixed(4)} m\n` +
      `地面力 = ${fz.toFixed(0)}% 体重\n` +
      `摩擦 L=${(control.perception.feet[0]!.frictionUse * 100).toFixed(0)}% R=${(control.perception.feet[1]!.frictionUse * 100).toFixed(0)}%
` +
      `方矩左右: ${dirRow(0)}\n` +
      `方矩前后: ${dirRow(2)}\n` +
      `救援[前=${lastRescueDbg.sagD.toFixed(2)} 左=${lastRescueDbg.latRollD.toFixed(2)}] 上身力=${upperOff() ? '关' : '开'} 刚体=${rigidUpperOn() ? '开' : '关'}\n` +
      `重力=${GRAV_OFF ? 'off' : 'on'}  驱动=${DRIVE_OFF ? 'off' : 'on'}
` + shankHudLine() + hipHudLine() + sag16HudLine() + combatHudLine + terrainHudLine;
  }

  setStatus('就绪');
  if (status) status.style.display = 'none';
  requestAnimationFrame((t) => { last = t; fpsT = t; frame(t); });
}

boot().catch((e) => {
  const status = document.getElementById('boot');
  if (status) {
    status.style.display = 'block';
    status.textContent = `启动失败：${e instanceof Error ? e.message : String(e)}`;
    status.style.color = '#b4331f';
  }
  console.error(e);
});
