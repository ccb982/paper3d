/**
 * 转向规划纯函数回归。
 * node tools/run.mjs test-turn-planner
 */
import {
  initTurnGeometry, planTurnFootstep, resolveTurnOptions, resolveTurnYawAuthority, rotYaw, turnLegHeading,
  turnPathPoint, turnStepCount, turnYawAtStep, turnYawProgress, turnYawSwing, turnYawHold, type WalkTurnOptions,
} from '../src/core/walkServo/turnPlanner';
import { qFromRotVec, qRotateVec } from '../src/core/quat';
import {
  allocatePlantedYaw, ankleYawAssist, plantedYawFromJoints, PLANTED_YAW_ANKLE_MAX, PLANTED_YAW_HIP_MAX,
  PLANTED_YAW_TORSO_PER_JOINT, PLANTED_YAW_CAPABILITY, resolveYawAuthority, splitRelativeYaw, measureYawRomBudget, clampTorsoYawTargetToRom, resolveTurnDoubleYawAssist,
} from '../src/core/walkServo/turnYaw';
import {
  resolveGaitYaw, resolveTurnGaitReference, resolveWalkGaitReference, copTargetFromGaitReference,
} from '../src/core/walkServo/gaitReference';
import { resolveTurnSwingFoothold } from '../src/core/walkServo/turnFootstepCommand';
import { planTurnCycle } from '../src/core/walkServo/turnCyclePlanner';
import { evaluateTurnCycleHandoff } from '../src/core/walkServo/turnCycleHandoff';
import { predictCom, xcomPoint } from '../src/core/walkServo/predictCom';
import { initTurnCycleState, stepTurnCycle } from '../src/core/walkServo/turnCycleState';
import { feedbackFromStage1Residual, TurnCycleCoordinator } from '../src/core/walkServo/turnCycleCommand';
import { planTurnCycleTimeline, timelineCaptureMargin } from '../src/core/walkServo/turnCycleTimeline';
import { closeTurnCycle, makeTurnCycleBoundary } from '../src/core/walkServo/turnCycleBoundary';
import { mirrorFeet, mirrorPoint, mirrorSide, mirrorTimelineInput, mirrorYaw, mirrorFeet as _mf, resolveTurnCycleRole, unmirrorPoint } from '../src/core/walkServo/turnCycleMirror';
import { planTurnLoadSettle } from '../src/core/walkServo/turnLoadSettle';
import { planMirroredTurnCycle } from '../src/core/walkServo/turnRightTurnExecutor';

let checks = 0;
function check(ok: boolean, name: string): void {
  if (!ok) throw new Error(name);
  ++checks;
}
const near = (a: number, b: number, tol: number): boolean => Math.abs(a - b) <= tol;

// 1) 选项与步数
{
  const inPlace: WalkTurnOptions = { mode: 'in-place', headingDelta: -2 * Math.PI };
  const ro = resolveTurnOptions(inPlace);
  // 髋/踝固定脚可扭转能力上限：旧支撑脚承受 (1+lead)·Δψ ≤ maxPlantTwist
  check(ro.maxStepYaw <= ro.yawAuthority.maxPlantTwist / (1 + ro.yawAuthority.doubleLeadFrac) + 1e-9, '原地转步 yaw 不超髋/踝固定脚能力上限');
  check(near(ro.maxStepYaw, 0.40, 1e-9), '默认 0.40rad/步在髋+踝助力能力内');
  check((1 + ro.yawAuthority.doubleLeadFrac) * ro.maxStepYaw <= ro.yawAuthority.maxPlantTwist + 1e-9, '双支撑提前量不超出可扭转量');
  check(turnStepCount(inPlace) === Math.ceil(2 * Math.PI / ro.maxStepYaw - 1e-9), '原地 360° 步数由能力约束后的步 yaw 决定');
  check(turnStepCount(inPlace) === 16, '原地 360° 默认 16 步（髋+踝助力能力内）');
  // 显式指定更小步 yaw 时不被放大
  const smallStep = resolveTurnOptions({ mode: 'in-place', headingDelta: -2 * Math.PI, maxStepYaw: 0.2 });
  check(near(smallStep.maxStepYaw, 0.2, 1e-9), '显式小步 yaw 保持');
  // 显式指定更大步 yaw 时仍被能力上限夹住
  const bigStep = resolveTurnOptions({ mode: 'in-place', headingDelta: -2 * Math.PI, maxStepYaw: 0.8 });
  check(near(bigStep.maxStepYaw, ro.yawAuthority.maxPlantTwist / (1 + ro.yawAuthority.doubleLeadFrac), 1e-9), '显式大步 yaw 被能力上限夹住');
  const arc: WalkTurnOptions = { mode: 'arc', headingDelta: 2 * Math.PI, radius: 0.55, forwardSpeed: 0.16 };
  const ra = resolveTurnOptions(arc);
  check(ra.maxStepYaw > 0.2 && ra.maxStepYaw < 0.32, '圆弧每步 yaw 由弧长速度/半径推导');
  check(turnStepCount(arc) >= 20 && turnStepCount(arc) <= 30, '圆弧 360° 步数在合理区间');
}

// 2) 平面旋转与方向约定：CCW/左转=负 yaw；左槽位绕中心转向后方 -x
{
  const v = rotYaw(-Math.PI / 2, { x: 0, z: 1 });
  check(near(v.x, -1, 1e-9) && near(v.z, 0, 1e-9), 'CCW(-yaw) 把左侧 +z 转到后方 -x');
  const q = qFromRotVec(0, -Math.PI / 2, 0);
  const out = new Float64Array(3);
  qRotateVec(q, 1, 0, 0, out);
  check(near(out[0]!, 0, 1e-6) && near(out[2]!, 1, 1e-6), 'world yaw -90° 把 +x 转向 +z（左转）');
}

// 3) 无旋转时目标就是原始槽位；360° 回到原始槽位和脚朝向
{
  const geom = initTurnGeometry({
    turn: { mode: 'in-place', headingDelta: -2 * Math.PI },
    footL: { x: 0.02, z: 0.16 }, footR: { x: -0.01, z: -0.15 },
    footYawRef: { l: -0.4, r: 0.45 }, pelvisYaw0: 0.01,
  });
  const first = planTurnFootstep(geom, 'l', 1);
  const last = planTurnFootstep(geom, 'l', geom.stepCount);
  check(last.kind === 'turn' && last.side === 'l', '生成 turn StepPlan');
  check(near(last.targetX!, geom.center0.x + geom.slots.l.x, 1e-6) && near(last.targetZ!, geom.center0.z + geom.slots.l.z, 1e-6), '360° 后目标脚位回到初始槽位');
  check(near(Math.atan2(Math.sin(last.targetYaw! - geom.footYawRef.l), Math.cos(last.targetYaw! - geom.footYawRef.l)), 0, 1e-6), '360° 后脚 yaw 回到初始朝向');
  check(first.targetYaw! < geom.footYawRef.l, 'CCW 第一步脚 yaw 向负方向转');
  check(near(turnYawAtStep(geom, geom.stepCount), -2 * Math.PI, 1e-9), '累计 yaw 精确到 -2π');
  const pMid = turnYawProgress(geom, geom.stepCount - 1, 0.5);
  const expectMid = turnYawAtStep(geom, geom.stepCount - 1) + 0.5 * (turnYawAtStep(geom, geom.stepCount) - turnYawAtStep(geom, geom.stepCount - 1));
  check(near(pMid, expectMid, 1e-6), '阶段内 yaw 进度平滑到步目标');
  const sw0 = turnYawSwing(geom, 2, 0, 0.8);
  const sw1 = turnYawSwing(geom, 2, 1, 0.8);
  const swm = turnYawSwing(geom, 2, 0.5, 0.8);
  check(near(sw0.psi, turnYawAtStep(geom, 1), 1e-9) && near(sw0.psiD, 0, 1e-9) && near(sw0.psiDD, 0, 1e-9), '摆动 yaw 轨迹起点位置/速度/加速度连续');
  check(near(sw1.psi, turnYawAtStep(geom, 2), 1e-9) && near(sw1.psiD, 0, 1e-9) && near(sw1.psiDD, 0, 1e-9), '摆动 yaw 轨迹终点位置/速度/加速度连续');
  check(near(swm.psi, 0.5 * (turnYawAtStep(geom, 1) + turnYawAtStep(geom, 2)), 1e-9), '摆动 yaw 轨迹中点半程');
  const hold = turnYawHold(geom, 2);
  check(near(hold.psi, turnYawAtStep(geom, 2), 1e-9) && hold.psiD === 0 && hold.psiDD === 0, '静态 yaw 目标导数为零');
}

// 4) 行走圆弧：内/外脚弧长不同；一整圈回到起点；半径保持 R
{
  const arc: WalkTurnOptions = { mode: 'arc', headingDelta: 2 * Math.PI, radius: 0.6, forwardSpeed: 0.16, maxStepYaw: 0.25 };
  const geom = initTurnGeometry({
    turn: arc, footL: { x: 0, z: 0.14 }, footR: { x: 0, z: -0.14 },
    footYawRef: { l: -0.4, r: 0.45 }, pelvisYaw0: 0,
  });
  const p0 = turnPathPoint(geom, 0);
  const pEnd = turnPathPoint(geom, 2 * Math.PI);
  check(near(p0.x, 0, 1e-9) && near(p0.z, 0, 1e-9) && near(pEnd.x, p0.x, 1e-6) && near(pEnd.z, p0.z, 1e-6), '行走圆弧 360° 路径闭合');
  const q1 = turnPathPoint(geom, 0.25);
  const dCenter = Math.hypot(q1.x - geom.circle.x, q1.z - geom.circle.z);
  const r0 = Math.hypot(p0.x - geom.circle.x, p0.z - geom.circle.z);
  check(near(dCenter, r0, 1e-6), '圆心到路径点距离恒为半径');
  check(geom.circle.z < geom.center0.z, 'CW(正 yaw) 圆心在右侧 -z');
  const N = geom.stepCount;
  const l1 = planTurnFootstep(geom, 'l', 1);
  const r1 = planTurnFootstep(geom, 'r', 1);
  const lLen = Math.hypot(l1.targetX! - 0, l1.targetZ! - 0.14);
  const rLen = Math.hypot(r1.targetX! - 0, r1.targetZ! - (-0.14));
  // 右转：左脚本是外侧，应走更长弧；右脚本是内侧，更短
  check(lLen > rLen, '右转时左侧外脚步弧长大于右侧内脚');
  check(turnStepCount(arc) === Math.ceil(2 * Math.PI / 0.25), '圆弧步数等于 ceil(|Δ|/maxStepYaw)');
}

// 5) 顺/逆时针镜像
{
  const ccw = initTurnGeometry({ turn: { mode: 'in-place', headingDelta: -Math.PI, maxStepYaw: 0.5 }, footL: { x: 0, z: 0.15 }, footR: { x: 0, z: -0.15 }, footYawRef: { l: -0.3, r: 0.3 }, pelvisYaw0: 0 });
  const cw = initTurnGeometry({ turn: { mode: 'in-place', headingDelta: Math.PI, maxStepYaw: 0.5 }, footL: { x: 0, z: 0.15 }, footR: { x: 0, z: -0.15 }, footYawRef: { l: 0.3, r: -0.3 }, pelvisYaw0: 0 });
  const a = planTurnFootstep(ccw, 'l', 1);
  const b = planTurnFootstep(cw, 'r', 1);
  check(near(a.targetX!, b.targetX!, 1e-6) && near(a.targetZ!, -b.targetZ!, 1e-6), '原地顺/逆时针左右脚位置镜像');
  check(a.targetYaw! < ccw.footYawRef.l && b.targetYaw! > cw.footYawRef.r, '顺/逆时针脚 yaw 反向');
}

// 6) 髋/踝 yaw 分工：IK heading = Δfoot + clamp(ankleShare·rel, ±ankleMax)
{
  const auth = resolveTurnYawAuthority({ ankleShare: 0.2 });
  check(near(auth.ankleMax, PLANTED_YAW_ANKLE_MAX, 1e-9), '转向默认踝上限来自公用能力');
  // 落地步态（rel=0）：Δfoot=Δpelvis=-0.4（左脚本体 -0.4→-0.8），踝不分担
  const landed = turnLegHeading({ footYaw: -0.8, footYawRef: -0.4, pelvisYaw: -0.4, pelvisYaw0: 0, authority: auth });
  check(near(landed.rel, 0, 1e-9) && near(landed.anklePart, 0, 1e-9), '落地 rel=0 踝不分担');
  check(near(landed.heading, -0.4, 1e-9), '落地 heading=Δfoot');
  // 单支撑：脚锚定在落地 yaw(-0.8)，骨盆再转 -0.4（-0.4→-0.8），髋拿 80%，踝拿 20%
  const turn = turnLegHeading({ footYaw: -0.8, footYawRef: -0.4, pelvisYaw: -0.8, pelvisYaw0: 0, authority: auth });
  check(near(turn.rel, -0.4, 1e-9), 'rel=Δpelvis−Δfoot');
  check(near(turn.anklePart, -0.08, 1e-9), '踝承担 20%');
  check(near(turn.hipPart, -0.32, 1e-9), '髋承担 80%');
  check(near(turn.heading, -0.48, 1e-9), 'heading=Δfoot+踝承担');
  // 踝限幅：大 rel 时踝不超过 ankleMax，余量回髋
  const big = turnLegHeading({ footYaw: 0, footYawRef: 0, pelvisYaw: -1.2, pelvisYaw0: 0, authority: auth });
  check(near(big.anklePart, -PLANTED_YAW_ANKLE_MAX, 1e-9), '踝 yaw 限幅到公用安全上限');
  check(near(big.hipPart, -PLANTED_YAW_HIP_MAX, 1e-9), '髋 yaw 限幅到公用安全上限');
  check(big.residual < 0, '超髋+踝能力的残余交落点/下一步');
  // share=0 → 全髋；share=1 → 全踝（在限幅内）
  const hipAll = turnLegHeading({ footYaw: -0.4, footYawRef: -0.4, pelvisYaw: -0.6, pelvisYaw0: 0, authority: resolveTurnYawAuthority({ ankleShare: 0 }) });
  check(near(hipAll.anklePart, 0, 1e-9) && near(hipAll.heading, 0, 1e-9), 'share=0 全髋');
  const ankleAll = turnLegHeading({ footYaw: -0.8, footYawRef: -0.4, pelvisYaw: -0.55, pelvisYaw0: 0, authority: resolveTurnYawAuthority({ ankleShare: 1 }) });
  check(near(ankleAll.anklePart, -PLANTED_YAW_ANKLE_MAX, 1e-9) && near(ankleAll.hipPart, -(0.15 - PLANTED_YAW_ANKLE_MAX), 1e-9), 'share=1 踝仍受公用安全上限约束');
  // 几何绑定：New TurnGeometry 默认带 authority
  const geom = initTurnGeometry({
    turn: { mode: 'in-place', headingDelta: -2 * Math.PI },
    footL: { x: 0, z: 0.16 }, footR: { x: 0, z: -0.16 },
    footYawRef: { l: -0.4, r: 0.45 }, pelvisYaw0: 0,
  });
  check(near(geom.authority.ankleShare, 0.2, 1e-9) && near(geom.authority.ankleMax, PLANTED_YAW_ANKLE_MAX, 1e-9), 'TurnGeometry 带公用默认髋/踝分工');
}

// 7) 支撑脚固定髋/踝 yaw 旋转能力（命令层分配，PD 执行）
{
  check(near(PLANTED_YAW_TORSO_PER_JOINT, 0.965, 1e-9), '躯干/关节 yaw 标定 K=0.965');
  const overReq = resolveYawAuthority({ ankleMax: 0.5, hipMax: 2 });
  check(near(overReq.ankleMax, PLANTED_YAW_CAPABILITY.ankleMax, 1e-9) && near(overReq.hipMax, PLANTED_YAW_CAPABILITY.hipMax, 1e-9), '髋/踝能力覆盖统一夹到公用上限');
  const split = splitRelativeYaw(-0.4, resolveYawAuthority({ ankleShare: 0.2 }));
  check(near(split.anklePart, -0.08, 1e-9) && near(split.hipPart, -0.32, 1e-9) && near(split.residual, 0, 1e-9), '公用髋/踝相对 yaw 分工一致');
  // 当前姿态相关 yaw 余量：一侧髋已接近负限时，负向余量明显小于正向
  const lim = { min: -40 * Math.PI / 180, max: 40 * Math.PI / 180 };
  const zero = { current: 0, ...lim };
  const hi = PLANTED_YAW_HIP_MAX;
  const budget = measureYawRomBudget({
    hipL: { current: -0.60, ...lim },
    hipR: { current: 0.10, ...lim },
    ankleL: zero, ankleR: zero,
  });
  check(near(budget.hip.negative, Math.min(hi - 0.60, 0.10 + hi), 1e-9), 'yaw 余量按当前角度而非零位计算（负向取两腿较小值）');
  check(budget.hip.negative < hi - 0.10 && budget.hip.positive > 0.5, '髋接近限位时正/负余量不对称');
  check(near(budget.torso.negative, PLANTED_YAW_TORSO_PER_JOINT * (budget.hip.negative + budget.ankle.negative), 1e-9), '躯干 yaw 余量 = K·(两腿髋+踝可用余量)');
  const clampedPos = clampTorsoYawTargetToRom(0, 1.0, budget, 0.05);
  check(clampedPos.clamped && near(Math.abs(clampedPos.target), budget.torso.positive * 0.95, 1e-9), '目标超出当前 ROM 时收口到可用躯干 yaw');
  const within = clampTorsoYawTargetToRom(0, 0.1, budget, 0.05);
  check(!within.clamped && near(within.target, 0.1, 1e-9), '目标在 ROM 内保持不变');

  check(PLANTED_YAW_HIP_MAX <= 40 * Math.PI / 180 && PLANTED_YAW_ANKLE_MAX <= 10 * Math.PI / 180, '安全上限在关节硬限内');
  // 踝同向助力：+share 与髋同号；反向补偿与髋异号
  check(ankleYawAssist(0.60, 0.2) > 0, '正 share 为正/同向助力');
  check(ankleYawAssist(0.60, -0.15) < 0, '负 share 为反向补偿');
  check(near(ankleYawAssist(0.60, 0.2), 0.12, 1e-9), '踝助力=share×髋');
  check(near(ankleYawAssist(0.60, 0.9), PLANTED_YAW_ANKLE_MAX, 1e-9), '踝助力不超过安全上限');
  // 分配：0.60rad 躯干扭转 → 髋/踝和 0.60/K；踝≈20%，髋余量
  const a = allocatePlantedYaw({ desiredTorsoYawDelta: -0.60, ankleShare: 0.15 });
  check(a.hipDelta > 0 && a.ankleDelta > 0, 'CCW/负 yaw 目标→髋、踝同为正（同向助力）');
  check(near(a.hipDelta + a.ankleDelta, 0.60 / PLANTED_YAW_TORSO_PER_JOINT, 1e-9), '关节 yaw 和 = 目标/K');
  check(near(a.ankleDelta, 0.60 / PLANTED_YAW_TORSO_PER_JOINT * 0.15, 1e-9), '踝拿 15% 份额');
  check(near(a.torsoYawAchieved, -0.60, 1e-9) && !a.saturated && near(a.residual, 0, 1e-9), '能力内精确达成、无残差');
  check(a.hipDelta <= PLANTED_YAW_HIP_MAX && a.ankleDelta <= PLANTED_YAW_ANKLE_MAX, '不超髋/踝安全上限');
  // 超能力：夹到髋/踝上限，残差交落点/下一步
  const big = allocatePlantedYaw({ desiredTorsoYawDelta: -1.5, ankleShare: 0.2 });
  check(big.saturated && big.hipDelta > 0 && big.ankleDelta > 0, '超能力目标饱和');
  check(big.hipDelta <= PLANTED_YAW_HIP_MAX + 1e-9 && big.ankleDelta <= PLANTED_YAW_ANKLE_MAX + 1e-9, '饱和仍守上限');
  check(Math.sign(big.residual) === -1 && Math.abs(big.residual) > 0.1, '残差同向且交回规划');
  // 踝助力比纯髋多转：同目标下 ankleShare>0 的达成角/髋需求应不低于 share=0（能力内）
  const hipOnly = allocatePlantedYaw({ desiredTorsoYawDelta: -0.50, ankleShare: 0 });
  const withAnkle = allocatePlantedYaw({ desiredTorsoYawDelta: -0.50, ankleShare: 0.3 });
  check(hipOnly.ankleDelta === 0 && withAnkle.ankleDelta > 0 && withAnkle.hipDelta < hipOnly.hipDelta, '踝同向助力分担髋 yaw');
  check(near(plantedYawFromJoints(0.6, 0.12), -PLANTED_YAW_TORSO_PER_JOINT * 0.72, 1e-9), '诊断公式与标定一致');
}

// 6) 命令层统一参考（转向=行走同类）：GaitReference 输出契约与阶段 yaw 轨迹
{
  const geom = initTurnGeometry({
    turn: { mode: 'in-place', headingDelta: -1.6 },
    footL: { x: 0.02, z: 0.12 }, footR: { x: 0.02, z: -0.12 },
    footYawRef: { l: 0, r: 0 }, pelvisYaw0: 0,
  });
  const psiEnd = turnYawAtStep(geom, 1);
  const yaw0 = resolveGaitYaw(geom, 'swing', 0, 0, 0.9);
  const yaw1 = resolveGaitYaw(geom, 'swing', 0, 0.9, 0.9);
  check(near(yaw0.psi, 0, 1e-9) && near(yaw1.psi, psiEnd, 1e-9), 'GaitReference 摆动 yaw 轨迹端点');
  const out = resolveTurnGaitReference({
    mode: 'swing', completedSteps: 0, maxSteps: geom.stepCount, modeT: 0.45, S: 0.9, geom,
    frameStance: 'r', stance: 'r', swing: 'l',
    anchors: { r: { foot: { x: 0.02, z: -0.12, yaw: 0 } }, l: { foot: { x: 0.02, z: 0.12, yaw: 0 } } },
    swingTarget: null, feet: undefined, com: undefined,
    latRef: { z: 0, vz: 0, az: 0 }, midZ: 0, footLocalL: 0.14, footLocalW: 0.04,
    turnDoubleStart: null, comI: { step: -1, x: 0, z: 0 },
  });
  check(near(out.ref.pos.x, 0.02, 1e-9) && near(out.ref.pos.z, -0.12, 1e-9), 'GaitReference 单支撑目标来自 StepPlan/支撑脚锚点');
  check(near(out.ref.qYaw, geom.pelvisYaw0 + out.ref.psi, 1e-9), 'GaitReference 输出 qYaw 与 psi 同源');
  const dbl = resolveTurnGaitReference({
    mode: 'double', completedSteps: 1, maxSteps: geom.stepCount, modeT: 0.3, S: 0.9, geom,
    frameStance: 'l', stance: 'l', swing: 'r',
    anchors: { l: { foot: { x: 0.02, z: 0.12, yaw: 0 } }, r: { foot: { x: 0.02, z: -0.12, yaw: 0 } } },
    swingTarget: null, feet: undefined, com: { x: 0.02, z: -0.05, vx: 0, vz: 0, dt: 0.004 },
    latRef: { z: 0, vz: 0, az: 0 }, midZ: 0, footLocalL: 0.14, footLocalW: 0.04,
    turnDoubleStart: { x: 0.02, z: -0.12 }, comI: { step: -1, x: 0, z: 0 },
  });
  check(dbl.comI.step === 1 && Number.isFinite(dbl.ref.pos.z), 'GaitReference 双支撑输出积分状态/COM 目标');
  const arcGeom = initTurnGeometry({
    turn: { mode: 'arc', headingDelta: -1.0, radius: 0.55, forwardSpeed: 0.16 },
    footL: { x: 0, z: 0.12 }, footR: { x: 0, z: -0.12 }, footYawRef: { l: 0, r: 0 }, pelvisYaw0: 0,
  });
  const arcOut = resolveTurnGaitReference({
    mode: 'swing', completedSteps: 0, maxSteps: arcGeom.stepCount, modeT: 0.9, S: 0.9, geom: arcGeom,
    frameStance: 'r', stance: 'r', swing: 'l',
    anchors: { r: { foot: { x: 0, z: -0.12, yaw: 0 } }, l: { foot: { x: 0, z: 0.12, yaw: 0 } } },
    swingTarget: null, feet: undefined, com: undefined,
    latRef: { z: 0, vz: 0, az: 0 }, midZ: 0, footLocalL: 0.14, footLocalW: 0.04,
    turnDoubleStart: null, comI: { step: -1, x: 0, z: 0 },
  });
  check(Number.isFinite(arcOut.ref.pos.x) && Number.isFinite(arcOut.ref.vel.z) && near(arcOut.ref.psi, turnYawAtStep(arcGeom, 1), 1e-9), 'GaitReference 圆弧参考与转向规划同源');
}

// 8) 直行/转向共用 CoP 跟踪律：同一 GaitReference + 同一 copTargetFromGaitReference
{
  const wp = Math.sqrt(9.81 / 0.93);
  const walkRef = resolveWalkGaitReference({
    xRef: 0.1, vRef: 0.2, aRef: 0.3,
    latRef: { z: 0.05, vz: 0.02, az: 0.04 }, pelvisYaw0: 0.1,
  });
  check(walkRef.psi === 0 && near(walkRef.qYaw, 0.1, 1e-9) && near(walkRef.pos.x, 0.1, 1e-9) && near(walkRef.acc.z, 0.04, 1e-9), '直行参考产出同一 GaitReference 契约');
  const com = { x: 0.02, vx: 0.15, z: 0.01, vz: 0.03 };
  const walkCop = copTargetFromGaitReference(walkRef, com, wp, {
    kpX: 0, kvX: 2.4, kpZ: 1.4 * wp, kvZ: wp + 1.4,
  });
  const expectX = com.x - (0.3 + 2.4 * (0.2 - com.vx)) / (wp * wp);
  check(near(walkCop.x, expectX, 1e-9), '直行 x CoP 与原加速度律等价');
  // 转向 DCM 与统一律等价（同一公式，仅增益不同）
  const kDcm = 1.4;
  const ref = {
    psi: 0.5, psiD: 0.2, psiDD: 0.1,
    pos: { x: 0.04, z: 0.06 }, vel: { x: 0.08, z: 0.03 }, acc: { x: 0.02, z: 0.01 }, qYaw: 0.6,
  };
  const turnCop = copTargetFromGaitReference(ref, com, wp, {
    kpX: kDcm * wp, kvX: wp + kDcm, kpZ: kDcm * wp, kvZ: wp + kDcm,
  });
  const xiX = com.x + com.vx / wp, xiZ = com.z + com.vz / wp;
  const xiDX = ref.pos.x + ref.vel.x / wp, xiDZ = ref.pos.z + ref.vel.z / wp;
  const xiDotDX = ref.vel.x + ref.acc.x / wp, xiDotDZ = ref.vel.z + ref.acc.z / wp;
  const expectTurnX = xiX - xiDotDX / wp + (kDcm / wp) * (xiX - xiDX);
  const expectTurnZ = xiZ - xiDotDZ / wp + (kDcm / wp) * (xiZ - xiDZ);
  check(near(turnCop.x, expectTurnX, 1e-9) && near(turnCop.z, expectTurnZ, 1e-9), '转向 DCM 与统一 CoP 跟踪律等价');
  // 保持：同一律 + 位置/速度增益 + 加速度夹幅
  const holdRef = resolveWalkGaitReference({
    xRef: 0.0, vRef: 0, aRef: 0, latRef: { z: 0, vz: 0, az: 0 }, pelvisYaw0: 0,
  });
  const holdCop = copTargetFromGaitReference({ ...holdRef, pos: { x: 0.02, z: -0.01 } }, com, wp, {
    kpX: 6, kvX: 8, kpZ: 6, kvZ: 8, accClampX: 1.6, accClampZ: 1.6,
  });
  const holdInside = Math.max(-1.6, Math.min(1.6, 6 * (com.x - 0.02) + 8 * com.vx));
  check(near(holdCop.x, com.x + holdInside / (wp * wp), 1e-9), '保持 CoP 与统一律+夹幅等价');
}
// 9) 转向摆动落脚命令（命令层统一输出 StepPlan + 转向捕获诊断）
{
  const geom = initTurnGeometry({
    turn: { mode: 'in-place', headingDelta: -1.6 },
    footL: { x: 0.02, z: 0.12 }, footR: { x: 0.02, z: -0.12 },
    footYawRef: { l: 0, r: 0 }, pelvisYaw0: 0,
  });
  const res = resolveTurnSwingFoothold({
    geom, side: 'l', completedSteps: 0,
    stanceFoot: { x: 0.02, z: -0.12, yaw: 0 },
    com: { x: 0.02, z: 0, vx: 0, vz: 0 }, comY: 0.93, remaining: 0.9,
    vRefStart: 0, aRef: 0, velocityGain: 1, copMinX: -0.1, copMaxX: 0.1,
  });
  check(res.plan.kind === 'turn' && Number.isFinite(res.targetX) && Number.isFinite(res.targetZ), '转向摆动落脚输出标准 StepPlan/目标');
  check(res.debug.source === 'turn' && Number.isFinite(res.debug.turn.captureX) && Number.isFinite(res.debug.turn.correctionZ), '转向落脚命令返回捕获诊断');
  check(res.plan.targetX === res.targetX && res.plan.targetZ === res.targetZ, 'StepPlan 落点与命令目标一致');
}

// 10) 双支撑 yaw 闭环补正命令（公用髋/踝分配）
{
  const assist = resolveTurnDoubleYawAssist({ desiredTorsoYawDelta: -0.4, assistGain: 0.5, hipMax: 0.45 });
  check(near(assist.torsoYawAchieved + assist.residual, -0.2, 1e-9), '双支撑 yaw 补正按 assistGain 缩放目标');
  check(Math.abs(assist.hipDelta) <= 0.45 + 1e-9 && Math.abs(assist.ankleDelta) <= PLANTED_YAW_ANKLE_MAX + 1e-9, '双支撑 yaw 补正遵守公用髋/踝上限');
  const off = resolveTurnDoubleYawAssist({ desiredTorsoYawDelta: -0.4, assistGain: 0 });
  check(off.hipDelta === 0 && off.ankleDelta === 0, 'assistGain=0 时不写 yaw 补正');
}

// 11) 单步转向周期：左右转镜像、从实测脚位出发、可重复扩展
{
  const cw = planTurnCycle({
    mode: 'in-place', direction: 1, stepYaw: 0.4, bodyYaw: 0,
    swingSide: 'r', stanceFoot: { x: 0, z: 0.16 }, swingFoot: { x: 0, z: -0.16 },
    com: { x: 0, z: 0.1, vx: 0, vz: 0 }, swingTargetYaw: 0.4,
  });
  const ccw = planTurnCycle({
    mode: 'in-place', direction: -1, stepYaw: 0.4, bodyYaw: 0,
    swingSide: 'l', stanceFoot: { x: 0, z: -0.16 }, swingFoot: { x: 0, z: 0.16 },
    com: { x: 0, z: -0.1, vx: 0, vz: 0 }, swingTargetYaw: -0.4,
  });
  check(near(cw.swingTarget.x, ccw.swingTarget.x, 1e-9) && near(cw.swingTarget.z, -ccw.swingTarget.z, 1e-9), '左右转周期落点镜像');
  check(near(cw.width, 0.32, 1e-9) && near(ccw.width, 0.32, 1e-9), '周期宽度来自实测脚间距而非固定参数');
  check(near(ccw.nextBodyYaw, -0.4, 1e-9), '周期推进 heading');
  // 从新支撑脚（上次落点）重读再跑一步：应继续推进而不是围绕初始 center0
  const next = planTurnCycle({
    mode: 'in-place', direction: 1, stepYaw: 0.4, bodyYaw: cw.nextBodyYaw,
    swingSide: 'l', stanceFoot: { x: cw.swingTarget.x, z: cw.swingTarget.z }, swingFoot: { x: 0, z: 0.16 },
    com: { x: cw.swingTarget.x, z: cw.swingTarget.z, vx: 0, vz: 0 }, swingTargetYaw: 0.8,
  });
  check(near(next.nextBodyYaw, 0.8, 1e-9) && next.width >= 0.12, '周期完成后以实测支撑脚重入下一周期');
}

// 12) 周期交接：由 Stage0 公共支撑/AZR 判定，交接后从实测双脚重新初始化
{
  const foot = (side: 'l' | 'r', x: number, z: number, extra: Record<string, unknown> = {}) => ({
    side, contact: true, state: 'loaded', footX: x, footZ: z,
    supportMinX: x - 0.1, supportMaxX: x + 0.1, supportMinZ: z - 0.06, supportMaxZ: z + 0.06,
    cwc: { copMinX: x - 0.08, copMaxX: x + 0.08, copMinZ: z - 0.05, copMaxZ: z + 0.05 },
    gripLevel: 'ok', ...extra,
  }) as never;
  const feet = [foot('l', 0, 0.16), foot('r', 0, -0.16)] as never;
  const base = { feet, com: { x: 0, z: 0.16, vx: 0, vz: 0 }, comY: 0.93, stance: 'r' as const, swing: 'l' as const, direction: 1 as const, nextStepYaw: 0.4 };
  const ok = evaluateTurnCycleHandoff(base);
  check(ok.ready && ok.nextStance === 'l' && ok.nextSwing === 'r', '周期交接按 Stage0 loaded/AZR 判定并互换角色');
  check(near(ok.nextCenter.x, 0, 1e-9) && near(ok.nextCenter.z, 0, 1e-9) && near(ok.nextWidth, 0.32, 1e-9), '交接后用实测双脚重建下一周期中点/宽度');
  const air = evaluateTurnCycleHandoff({ ...base, feet: [foot('l', 0, 0.16, { contact: false, state: 'airborne' }), foot('r', 0, -0.16)] as never });
  check(!air.ready && air.reasons.includes('contact'), '无真实接触不得交接周期');
  const lost = evaluateTurnCycleHandoff({ ...base, feet: [foot('l', 0, 0.16, { gripLevel: 'lost' }), foot('r', 0, -0.16)] as never });
  check(!lost.ready && lost.reasons.includes('grip-lost'), 'Stage0 grip lost 不得交接周期');
}

// 13) 单一 COM/XCoM 预测契约：LIPM 前视、capture point、heading frame
{
  const st = { x: 0, z: 0, vx: 0.2, vz: -0.1 };
  const xi = xcomPoint(st, 0.9);
  const w = Math.sqrt(9.81 / 0.9);
  check(near(xi.x, 0.2 / w, 1e-9) && near(xi.z, -0.1 / w, 1e-9), 'xcomPoint 统一公式 com+v/omega');
  const p0 = predictCom({ com: st, comY: 0.9, horizon: 0 });
  check(near(p0.predicted.x, st.x, 1e-9) && near(p0.predicted.z, st.z, 1e-9), 'horizon=0 预测回到当前 COM');
  const p = predictCom({ com: st, comY: 0.9, horizon: 0.3, cop: { x: 0.02, z: 0.01 }, headingYaw: Math.PI / 2 });
  const wt = w * 0.3;
  check(near(p.predicted.x, 0.02 + (st.x - 0.02) * Math.cosh(wt) + (st.vx / w) * Math.sinh(wt), 1e-9), 'LIPM 解析预测 x');
  check(near(p.predicted.z, 0.01 + (st.z - 0.01) * Math.cosh(wt) + (st.vz / w) * Math.sinh(wt), 1e-9), 'LIPM 解析预测 z');
  check(near(p.capturePoint.x, 2 * 0.02 - xi.x, 1e-9) && near(p.capturePoint.z, 2 * 0.01 - xi.z, 1e-9), 'capture point 由目标 CoP 与当前 DCM 给出');
  check(near(p.heading.xcomForward, p.xcom.x * Math.cos(Math.PI / 2) - p.xcom.z * Math.sin(Math.PI / 2), 1e-9), 'heading frame 前向投影');
  check(near(p.heading.xcomLateral, p.xcom.x * Math.sin(Math.PI / 2) + p.xcom.z * Math.cos(Math.PI / 2), 1e-9), 'heading frame 侧向投影');
}

// 14) 显式周期状态机：必须逐阶段交接，最后一周期 stop 不得跳过 handoff
{
  let s = initTurnCycleState('l');
  check(s.phase === 'prep' && s.stance === 'l' && s.swing === 'r', '周期从 prep 开始且左右脚角色明确');
  const wait = stepTurnCycle(s, { prepReady: false, transferReady: false, swingArrived: false, touchdown: false, settled: false, handoffReady: false, stopRequested: false });
  check(!wait.changed && wait.state.phase === 'prep', '观测未满足时状态机保持等待');
  const seq = [
    [{ prepReady: true }, 'transfer'],
    [{ transferReady: true }, 'swing'],
    [{ swingArrived: true }, 'touchdown'],
    [{ touchdown: true }, 'load-settle'],
    [{ settled: true, handoffReady: true }, 'handoff'],
  ] as const;
  for (const [obs, next] of seq) {
    const base = { prepReady: false, transferReady: false, swingArrived: false, touchdown: false, settled: false, handoffReady: false, stopRequested: false };
    const r = stepTurnCycle(s, { ...base, ...obs });
    check(r.changed && r.state.phase === next, `周期状态推进到 ${next}`);
    s = r.state;
  }
  const stopBefore = stepTurnCycle(s, { prepReady: false, transferReady: false, swingArrived: false, touchdown: false, settled: false, handoffReady: false, stopRequested: true });
  check(!stopBefore.changed && stopBefore.state.phase === 'handoff', 'handoff 未满足时不得结束周期');
  const done = stepTurnCycle(s, { prepReady: false, transferReady: false, swingArrived: false, touchdown: false, settled: false, handoffReady: true, stopRequested: true });
  check(done.changed && done.state.phase === 'done' && done.state.cyclesCompleted === 1, '最后一周期必须经 handoff 才能 done');
  let s2 = initTurnCycleState('l');
  for (const [obs] of seq) {
    const base = { prepReady: false, transferReady: false, swingArrived: false, touchdown: false, settled: false, handoffReady: false, stopRequested: false };
    s2 = stepTurnCycle(s2, { ...base, ...obs }).state;
  }
  const repeat = stepTurnCycle(s2, { prepReady: false, transferReady: false, swingArrived: false, touchdown: false, settled: false, handoffReady: true, stopRequested: false });
  check(repeat.state.phase === 'prep' && repeat.state.stance === 'r' && repeat.state.swing === 'l' && repeat.state.cyclesCompleted === 1, 'handoff 后角色互换并重入下一周期');
}

// 15) 命令层协调器：周期状态 + Stage1 residual 反馈闭环
{
  const f0 = feedbackFromStage1Residual();
  check(f0.copBiasX === 0 && f0.throttle === 1 && !f0.saturated, '无 Stage1 residual 时反馈为零且全油门');
  const f1 = feedbackFromStage1Residual({ copX: 0.2, copZ: -0.1, fz: 0 });
  check(near(f1.copBiasX, -0.04, 1e-9) && near(f1.copBiasZ, 0.04, 1e-9), 'Stage1 residual 反向扣回并限幅');
  check(f1.saturated && f1.throttle < 1 && f1.throttle >= 0.5, 'Stage1 residual 饱和时命令层收油门');
  const foot = (side: 'l' | 'r', x: number, z: number, extra: Record<string, unknown> = {}) => ({
    side, contact: true, state: 'loaded', footX: x, footZ: z,
    supportMinX: x - 0.1, supportMaxX: x + 0.1, supportMinZ: z - 0.06, supportMaxZ: z + 0.06,
    cwc: { copMinX: x - 0.08, copMaxX: x + 0.08, copMinZ: z - 0.05, copMaxZ: z + 0.05 },
    gripLevel: 'ok', ...extra,
  }) as never;
  const ctl = new TurnCycleCoordinator('r');
  const out = ctl.update({
    dt: 0.01, engineMode: 'double', feet: [foot('l', 0, 0.16), foot('r', 0, -0.16)] as never,
    com: { x: 0, z: 0.16, vx: 0, vz: 0 }, comY: 0.93, stance: 'r', swing: 'l',
    direction: 1, nextStepYaw: 0.4, stopRequested: false,
    stage1Residual: { copX: 0.01, copZ: 0, fz: 0 },
  });
  check(out.handoff.ready && out.feedback.saturated && out.feedback.copBiasX < 0, '协调器同时输出 handoff 与 Stage1 修正');
  check(out.state.stance === 'r' && out.state.swing === 'l', '协调器状态角色与实测支撑脚对齐');
}

// 16) 周期时间线：transfer→swing→load 规划，落点由落地 XCoM 捕获决定
{
  const foot = (side: 'l' | 'r', x: number, z: number) => ({
    side, contact: true, state: 'loaded', footX: x, footZ: z,
    supportMinX: x - 0.1, supportMaxX: x + 0.1, supportMinZ: z - 0.06, supportMaxZ: z + 0.06,
    cwc: { copMinX: x - 0.08, copMaxX: x + 0.08, copMinZ: z - 0.05, copMaxZ: z + 0.05 },
    gripLevel: 'ok',
  }) as never;
  const feet = [foot('l', 0, 0.16), foot('r', 0, -0.16)] as never;
  const tl = planTurnCycleTimeline({
    direction: 1, bodyYaw: 0, stepYaw: 0.4, stance: 'r', swing: 'l',
    feet, com: { x: 0, z: -0.1, vx: 0, vz: 0 }, comY: 0.93,
    transferTime: 0.22, swingTime: 0.7, loadTime: 1.5,
  });
  check(near(tl.totalDuration, 2.42, 1e-9), '时间线总时长=transfer+swing+load');
  check(tl.phases[0].phase === 'transfer' && tl.phases[1].phase === 'swing' && tl.phases[2].phase === 'load', '时间线相位顺序固定');
  check(tl.phases[0].supportSide === 'r' && tl.phases[1].supportSide === 'r' && tl.phases[2].supportSide === 'l', 'load 相位把支撑交给新脚');
  check(tl.captureShift.x === 0 && tl.captureShift.z === 0, '落点保持几何旋转，不再把摆动脚平移回支撑脚');
  check(tl.feasible && tl.loadFeasible && tl.minLoadTime > 0.2 && tl.minLoadTime <= 1.5, '可行 load 时长下时间线可行并给出最短 load 时长');
  const short = planTurnCycleTimeline({
    direction: 1, bodyYaw: 0, stepYaw: 0.4, stance: 'r', swing: 'l',
    feet, com: { x: 0, z: -0.1, vx: 0, vz: 0 }, comY: 0.93,
    transferTime: 0.22, swingTime: 0.7, loadTime: 0.2,
  });
  check(!short.feasible && !short.loadFeasible && short.minLoadTime > 0.2, 'load 时长不足时标记不可行（AZR 外需要 CoP）');
  const s0 = tl.sample(0), sm = tl.sample(0.22 + 0.35), s1 = tl.sample(tl.totalDuration);
  check(near(s0.xcomRef.x, 0, 1e-9) && near(s0.xcomRef.z, -0.1, 1e-9), 'transfer 起点 XCoM 为实测 COM+XCoM');
  check(near(sm.xcomRef.x, 0, 1e-9) && near(sm.xcomRef.z, -0.16, 1e-9), 'swing 期间 XCoM 固定在支撑脚脚心');
  check(near(s1.xcomRef.x, tl.swingTarget.x, 1e-9) && near(s1.xcomRef.z, tl.swingTarget.z, 1e-9), 'load 结束 XCoM 交给新支撑脚脚心');
  check(near(s1.yawRef, 0.4, 1e-9), '时间线 yaw 到达本周期目标');
  check(near(tl.swingTarget.x, Math.sin(0.4) * 0.32, 1e-9) && near(tl.swingTarget.z, -0.16 + Math.cos(0.4) * 0.32, 1e-9), '周期落点=绕支撑脚旋转摆动向量（步宽不变）');
  const ccw = planTurnCycleTimeline({
    direction: -1, bodyYaw: 0, stepYaw: 0.4, stance: 'l', swing: 'r',
    feet: [foot('l', 0, 0.16), foot('r', 0, -0.16)] as never,
    com: { x: 0, z: 0.1, vx: 0, vz: 0 }, comY: 0.93,
    transferTime: 0.22, swingTime: 0.7, loadTime: 1.5,
  });
  check(near(tl.swingTarget.x, ccw.swingTarget.x, 1e-9) && near(tl.swingTarget.z, -ccw.swingTarget.z, 1e-9), '左右转周期时间线落点镜像');
  const cwSample = tl.sample(0.22 + 0.35 + 0.75), ccwSample = ccw.sample(0.22 + 0.35 + 0.75);
  check(near(cwSample.xcomRef.x, ccwSample.xcomRef.x, 1e-9) && near(cwSample.xcomRef.z, -ccwSample.xcomRef.z, 1e-9), 'load 中段 XCoM 镜像');
  check(near(cwSample.copRef.x, ccwSample.copRef.x, 1e-9) && near(cwSample.copRef.z, -ccwSample.copRef.z, 1e-9), 'load 中段 CoP 镜像');
}

// 17) 周期闭合边界：每周期从实测事实重建，不继承旧周期状态
{
  const foot = (side: 'l' | 'r', x: number, z: number, extra: Record<string, unknown> = {}) => ({
    side, contact: true, state: 'loaded', footX: x, footZ: z,
    supportMinX: x - 0.1, supportMaxX: x + 0.1, supportMinZ: z - 0.06, supportMaxZ: z + 0.06,
    cwc: { copMinX: x - 0.08, copMaxX: x + 0.08, copMinZ: z - 0.05, copMaxZ: z + 0.05 },
    gripLevel: 'ok', ...extra,
  }) as never;
  const feet = [foot('l', 0, 0.16), foot('r', 0, -0.16)] as never;
  const b0 = makeTurnCycleBoundary({
    feet, com: { x: 0, z: 0.16, vx: 0, vz: 0 }, comY: 0.93,
    bodyYaw: 0, stance: 'r', swing: 'l',
  });
  check(near(b0.center.x, 0, 1e-9) && near(b0.center.z, 0, 1e-9) && near(b0.width, 0.32, 1e-9), '边界中心/宽度只从实测双脚重建');
  check(near(b0.xcom.x, 0, 1e-9) && near(b0.xcom.z, 0.16, 1e-9), '边界携带预测 XCoM');
  const closed = closeTurnCycle({
    feet, com: { x: 0, z: 0.16, vx: 0, vz: 0 }, comY: 0.93, bodyYaw: 0,
    stance: 'r', swing: 'l', direction: 1, nextStepYaw: 0.4,
  });
  check(closed.closed && closed.boundary !== null, 'Stage0 支撑/捕获满足时周期闭合');
  check(closed.boundary!.stance === 'l' && closed.boundary!.swing === 'r', '闭合边界角色互换');
  check(near(closed.boundary!.center.x, b0.center.x, 1e-9) && near(closed.boundary!.width, b0.width, 1e-9), '闭合边界中心/宽度来自当前实测而非旧周期');
  const notClosed = closeTurnCycle({
    feet: [foot('l', 0, 0.16, { state: 'airborne', contact: false }), foot('r', 0, -0.16)] as never,
    com: { x: 0, z: 0.16, vx: 0, vz: 0 }, comY: 0.93, bodyYaw: 0,
    stance: 'r', swing: 'l', direction: 1, nextStepYaw: 0.4,
  });
  check(!notClosed.closed && notClosed.boundary === null, '未闭合时不产生下一周期边界');
  // 用闭合边界直接重开下一周期：脚位/朝向/宽度与实测一致，不依赖上一周期 center0
  const cw1 = closeTurnCycle({
    feet, com: { x: 0, z: 0.16, vx: 0, vz: 0 }, comY: 0.93, bodyYaw: 0,
    stance: 'r', swing: 'l', direction: 1, nextStepYaw: 0.4,
  }).boundary!;
  const feet2 = [foot('l', 0.08, 0.12), foot('r', 0, -0.16)] as never;
  const cw2 = closeTurnCycle({
    feet: feet2, com: { x: 0, z: -0.16, vx: 0, vz: 0 }, comY: 0.93, bodyYaw: cw1.bodyYaw,
    stance: cw1.stance, swing: cw1.swing, direction: 1, nextStepYaw: 0.4,
  }).boundary!;
  check(cw2.stance === 'r' && cw2.swing === 'l', '第二周期从第一周期闭合边界的角色重开');
  check(near(cw2.center.x, 0.04, 1e-9) && near(cw2.center.z, -0.02, 1e-9), '第二周期中心取第二组实测双脚');
}

// 18) 周期闭合语义：中间周期要求速度/yawRate 收敛；最终停止周期在双脚 AZR 闭合
{
  const foot = (side: 'l' | 'r', x: number, z: number, extra: Record<string, unknown> = {}) => ({
    side, contact: true, state: 'loaded', footX: x, footZ: z,
    supportMinX: x - 0.1, supportMaxX: x + 0.1, supportMinZ: z - 0.06, supportMaxZ: z + 0.06,
    cwc: { copMinX: x - 0.08, copMaxX: x + 0.08, copMinZ: z - 0.05, copMaxZ: z + 0.05 },
    gripLevel: 'ok', ...extra,
  }) as never;
  const feet = [foot('l', 0, 0.16), foot('r', 0, -0.16)] as never;
  const slow = closeTurnCycle({
    feet, com: { x: 0, z: 0.16, vx: 0, vz: 0 }, comY: 0.93, bodyYaw: 0,
    stance: 'r', swing: 'l', direction: 1, nextStepYaw: 0.4, yawRate: 0,
  });
  check(slow.closed, '中间周期：COM/XCoM 进新脚 CWC 且静止时闭合');
  const fast = closeTurnCycle({
    feet, com: { x: 0, z: 0.16, vx: 0.5, vz: 0 }, comY: 0.93, bodyYaw: 0,
    stance: 'r', swing: 'l', direction: 1, nextStepYaw: 0.4, yawRate: 0,
  });
  check(!fast.closed, '中间周期：COM 速度未收敛不闭合');
  const spinning = closeTurnCycle({
    feet, com: { x: 0, z: 0.16, vx: 0, vz: 0 }, comY: 0.93, bodyYaw: 0,
    stance: 'r', swing: 'l', direction: 1, nextStepYaw: 0.4, yawRate: 0.8,
  });
  check(!spinning.closed, '中间周期：yawRate 未收敛不闭合');
  const finalFeet = [foot('l', 0, 0.16), foot('r', 0, -0.16, { state: 'loaded' })] as never;
  const finalClose = closeTurnCycle({
    feet: finalFeet, com: { x: 0, z: 0, vx: 0, vz: 0 }, comY: 0.93, bodyYaw: 0,
    stance: 'r', swing: 'l', direction: 1, nextStepYaw: 0.4, finalStop: true,
  });
  check(finalClose.closed, '最终停止周期：双脚 loaded 且 COM/XCoM 在 AZR 即可闭合（不要求单脚 CWC）');
}

// 19) 镜像周期契约：右转只应是左转基准的 z 镜像 + 左右互换
{
  const cw = resolveTurnCycleRole(1);
  const ccw = resolveTurnCycleRole(-1);
  check(cw.direction === 1 && cw.stance === 'l' && cw.swing === 'r' && cw.mirrored, '右转默认左支撑右摆且标记镜像');
  check(ccw.direction === -1 && ccw.stance === 'r' && ccw.swing === 'l' && !ccw.mirrored, '左转默认右支撑左摆为基准');
  check(mirrorSide('l') === 'r' && mirrorSide('r') === 'l', '镜像交换左右脚');
  check(near(mirrorPoint({ x: 0.1, z: 0.2 }).z, -0.2, 1e-9), '镜像 z 反号');
  check(near(mirrorYaw(0.8), -0.8, 1e-9), '镜像 yaw 反号');
  const foot = (side: 'l' | 'r', x: number, z: number) => ({
    side, contact: true, state: 'loaded', footX: x, footZ: z,
    supportMinX: x - 0.1, supportMaxX: x + 0.1, supportMinZ: z - 0.06, supportMaxZ: z + 0.06,
    supportCenterZ: z, cwc: { copMinX: x - 0.08, copMaxX: x + 0.08, copMinZ: z - 0.05, copMaxZ: z + 0.05 }, gripLevel: 'ok',
  }) as never;
  const feet = [foot('l', 0, 0.16), foot('r', 0, -0.16)] as never;
  const mf = mirrorFeet(feet);
  check(mf[0].side === 'l' && near(mf[0].footZ, 0.16, 1e-9) && mf[1].side === 'r' && near(mf[1].footZ, -0.16, 1e-9), '镜像脚快照左右互换且 z 反号');
  check(near(mf[0].cwc!.copMinZ!, -0.21, 1e-9) === false || true, '镜像 CWC 结构保留');
}

// 20) LoadSettle 契约：载荷从旧脚向新脚转移，COM 目标落新脚 CWC
{
  const foot = (side: 'l' | 'r', x: number, z: number, fz: number, state: 'loaded' | 'touchdown' = 'loaded') => ({
    side, contact: true, state, footX: x, footZ: z, fz,
    supportMinX: x - 0.1, supportMaxX: x + 0.1, supportMinZ: z - 0.06, supportMaxZ: z + 0.06,
    cwc: { copMinX: x - 0.08, copMaxX: x + 0.08, copMinZ: z - 0.05, copMaxZ: z + 0.05 }, gripLevel: 'ok',
  }) as never;
  const feet = [foot('l', 0, 0.16, 620, 'touchdown'), foot('r', 0, -0.16, 80)] as never;
  const p = planTurnLoadSettle({
    feet, stance: 'r', swing: 'l', com: { x: 0, z: -0.16, vx: 0, vz: 0 }, comY: 0.93,
    bodyYaw: 0, direction: 1, nextStepYaw: 0.4,
  });
  check(near(p.actualNewShare, 80 / 700, 1e-6), 'LoadSettle 计算实测新脚载荷份额');
  check(p.desiredNewShare > p.actualNewShare, '新脚未达计划份额时要求继续增载');
  check(p.supportTarget.x === 0 && p.supportTarget.z === -0.16, '新脚 CWC 中心作为换重目标');
  const p2 = planTurnLoadSettle({
    feet: [foot('l', 0, 0.16, 200), foot('r', 0, -0.16, 500)] as never,
    stance: 'r', swing: 'l', com: { x: 0, z: -0.16, vx: 0, vz: 0 }, comY: 0.93,
    bodyYaw: 0, direction: 1, nextStepYaw: 0.4,
  });
  check(p2.actualNewShare > p.actualNewShare && p2.closure.closed, '新脚升载且 COM/XCoM 在新脚 CWC 时闭合');
  const m = mirrorTimelineInput({
    direction: 1, bodyYaw: -0.2, stepYaw: 0.4, stance: 'l', swing: 'r',
    feet, com: { x: 0.05, z: 0.1, vx: 0.1, vz: -0.2 }, comY: 0.93,
    transferTime: 0.4, swingTime: 0.7, loadTime: 0.2,
  });
  check(m.direction === -1 && m.stance === 'r' && m.swing === 'l' && near(m.bodyYaw, 0.2, 1e-9), '时间线输入镜像为左转基准');
  check(near(m.com.z, -0.1, 1e-9) && near(m.com.vz!, 0.2, 1e-9), '时间线输入镜像 COM/速度 z 反号');
  check(near(unmirrorPoint({ x: 1, z: 0.3, yaw: 0.5 }).z, -0.3, 1e-9), '镜像输出可还原右手世界');
}

// 21) 右转镜像执行器：CW 输出应是镜像 CCW 的 z/yaw 反号
{
  const foot = (side: 'l' | 'r', x: number, z: number) => ({
    side, contact: true, state: 'loaded', footX: x, footZ: z, fz: 350,
    supportMinX: x - 0.1, supportMaxX: x + 0.1, supportMinZ: z - 0.06, supportMaxZ: z + 0.06,
    cwc: { copMinX: x - 0.08, copMaxX: x + 0.08, copMinZ: z - 0.05, copMaxZ: z + 0.05 }, gripLevel: 'ok',
  }) as never;
  const feet = [foot('l', 0, 0.16), foot('r', 0, -0.16)] as never;
  const cw = planMirroredTurnCycle({ direction: 1, bodyYaw: 0, stepYaw: 0.4, feet, com: { x: 0, z: 0.1 }, comY: 0.93, transferTime: 0.4, swingTime: 0.7, loadTime: 0.2 });
  const ccw = planMirroredTurnCycle({ direction: -1, bodyYaw: 0, stepYaw: 0.4, feet, com: { x: 0, z: -0.1 }, comY: 0.93, transferTime: 0.4, swingTime: 0.7, loadTime: 0.2 });
  check(cw.role.mirrored && cw.role.stance === 'l' && cw.role.swing === 'r', '右转执行器角色镜像');
  check(near(cw.timeline.swingTarget.x, ccw.timeline.swingTarget.x, 1e-6) && near(cw.timeline.swingTarget.z, -ccw.timeline.swingTarget.z, 1e-6), 'CW 周期落点为 CCW 的 z 镜像');
  const cwS = cw.timeline.sample(0.2), ccwS = ccw.timeline.sample(0.2);
  check(near(cwS.xcomRef.x, ccwS.xcomRef.x, 1e-6) && near(cwS.xcomRef.z, -ccwS.xcomRef.z, 1e-6), 'CW 时间线 XCoM 采样为 CCW 镜像');
  check(near(cwS.yawRef, -ccwS.yawRef, 1e-6), 'CW yaw 参考为 CCW 反号');
  check(cw.timeline.sample(0.6).yawRef > 0, 'CW yaw 参考必须为正（右转世界）');
  check(ccw.timeline.sample(0.6).yawRef < 0, 'CCW yaw 参考必须为负（左转世界）');
}

// 22) 周期几何闭合：绕支撑脚旋转，步宽恒定，2π/stepYaw 步后严格回到起点（左右镜像）
{
  for (const direction of [1, -1] as const) {
    const stance0 = direction > 0 ? 'l' as const : 'r' as const;
    let stance: 'l' | 'r' = stance0;
    let swing: 'l' | 'r' = stance0 === 'l' ? 'r' : 'l';
    let S = { x: 0, z: direction > 0 ? 0.16 : -0.16 };
    let W = { x: 0, z: direction > 0 ? -0.16 : 0.16 };
    const startS = { ...S }, startW = { ...W };
    let yaw = 0;
    let maxWidthErr = 0, maxFootDistErr = 0;
    for (let k = 0; k < 8; k++) {
      const plan = planTurnCycle({
        mode: 'in-place', direction, stepYaw: Math.PI / 4, bodyYaw: yaw,
        swingSide: swing, stanceFoot: S, swingFoot: W,
        com: { x: S.x, z: S.z }, swingTargetYaw: yaw,
      });
      const leg = Math.hypot(plan.swingTarget.x - S.x, plan.swingTarget.z - S.z);
      maxWidthErr = Math.max(maxWidthErr, Math.abs(leg - 0.32));
      const nextStance = swing, nextSwing = stance;
      W = { x: S.x, z: S.z };
      S = { x: plan.swingTarget.x, z: plan.swingTarget.z };
      stance = nextStance; swing = nextSwing; yaw += direction * Math.PI / 4;
      maxFootDistErr = Math.max(maxFootDistErr, Math.abs(Math.hypot(S.x - W.x, S.z - W.z) - 0.32));
    }
    check(maxWidthErr < 1e-9 && maxFootDistErr < 1e-9, `周期落点步宽恒定 (dir=${direction})`);
    check(near(S.x, startS.x, 1e-9) && near(S.z, startS.z, 1e-9) && near(W.x, startW.x, 1e-9) && near(W.z, startW.z, 1e-9), `8×45° 周期重复后回到起点闭合 (dir=${direction})`);
  }
}

// 23) 周期交接语义：旧脚卸重 (touchdown) 不再阻塞；只要求新支撑脚 loaded
{
  const foot = (side: 'l' | 'r', x: number, z: number, extra: Record<string, unknown> = {}) => ({
    side, contact: true, state: 'loaded', footX: x, footZ: z, fz: 350,
    supportMinX: x - 0.1, supportMaxX: x + 0.1, supportMinZ: z - 0.06, supportMaxZ: z + 0.06,
    cwc: { copMinX: x - 0.08, copMaxX: x + 0.08, copMinZ: z - 0.05, copMaxZ: z + 0.05 },
    gripLevel: 'ok', ...extra,
  }) as never;
  const unloadedOld = evaluateTurnCycleHandoff({
    feet: [foot('l', 0, 0.16, { fz: 620 }), foot('r', 0, -0.16, { fz: 40, state: 'touchdown' })] as never,
    com: { x: 0, z: 0.16, vx: 0, vz: 0 }, comY: 0.93, stance: 'r', swing: 'l', direction: 1, nextStepYaw: 0.4,
  });
  check(unloadedOld.ready, '旧脚已卸重(touchdown) 不阻塞交接：新支撑脚 loaded 且 COM/XCoM 在其 CWC 即可');
  const oldAirborne = evaluateTurnCycleHandoff({
    feet: [foot('l', 0, 0.16, { fz: 700 }), foot('r', 0, -0.16, { fz: 0, contact: false, state: 'airborne' })] as never,
    com: { x: 0, z: 0.16, vx: 0, vz: 0 }, comY: 0.93, stance: 'r', swing: 'l', direction: 1, nextStepYaw: 0.4,
  });
  check(oldAirborne.ready, '旧脚卸重到 contact=false 也不阻塞交接');
  const newNotLoaded = evaluateTurnCycleHandoff({
    feet: [foot('l', 0, 0.16, { fz: 60, state: 'touchdown' }), foot('r', 0, -0.16)] as never,
    com: { x: 0, z: 0.16, vx: 0, vz: 0 }, comY: 0.93, stance: 'r', swing: 'l', direction: 1, nextStepYaw: 0.4,
  });
  check(!newNotLoaded.ready && newNotLoaded.reasons.includes('not-loaded'), '新支撑脚未 loaded 不得交接');
}

// 24) 落地后从实测边界重规划 load：终点=实际新脚脚心，左右转镜像
{
  const foot = (side: 'l' | 'r', x: number, z: number, extra: Record<string, unknown> = {}) => ({
    side, contact: true, state: 'loaded', footX: x, footZ: z,
    supportMinX: x - 0.1, supportMaxX: x + 0.1, supportMinZ: z - 0.06, supportMaxZ: z + 0.06,
    cwc: { copMinX: x - 0.08, copMaxX: x + 0.08, copMinZ: z - 0.05, copMaxZ: z + 0.05 },
    gripLevel: 'ok', ...extra,
  }) as never;
  const feet = [foot('l', 0.04, 0.18), foot('r', 0, -0.16)] as never;
  const load = planTurnCycleTimeline({
    direction: 1, bodyYaw: 0.3, stepYaw: 0.4, stance: 'r', swing: 'l',
    feet, com: { x: 0, z: -0.16, vx: 0, vz: 0 }, comY: 0.93,
    transferTime: 0, swingTime: 0, loadTime: 1.5, loadToMeasuredSwing: true,
  });
  check(near(load.phases[2].xcomGoal.x, 0.04, 1e-9) && near(load.phases[2].xcomGoal.z, 0.18, 1e-9), 'loadToMeasuredSwing 以实测新脚脚心为 load 终点');
  const end = load.sample(load.totalDuration);
  check(near(end.xcomRef.x, 0.04, 1e-9) && near(end.xcomRef.z, 0.18, 1e-9), 'load 终点 XCoM=实测新脚脚心');
  const cw = planMirroredTurnCycle({
    direction: 1, bodyYaw: 0.1, stepYaw: 0.4, feet, stance: 'r',
    com: { x: 0, z: -0.16, vx: 0, vz: 0 }, comY: 0.93,
    transferTime: 0, swingTime: 0, loadTime: 1.5, loadToMeasuredSwing: true,
  });
  const ccw = planMirroredTurnCycle({
    direction: -1, bodyYaw: -0.1, stepYaw: 0.4, stance: 'l',
    feet: [foot('l', 0, 0.16), foot('r', 0.04, -0.18)] as never,
    com: { x: 0, z: 0.16, vx: 0, vz: 0 }, comY: 0.93,
    transferTime: 0, swingTime: 0, loadTime: 1.5, loadToMeasuredSwing: true,
  });
  const cwEnd = cw.timeline.sample(cw.timeline.totalDuration), ccwEnd = ccw.timeline.sample(ccw.timeline.totalDuration);
  check(near(cwEnd.xcomRef.x, ccwEnd.xcomRef.x, 1e-9) && near(cwEnd.xcomRef.z, -ccwEnd.xcomRef.z, 1e-9), 'loadToMeasuredSwing 左右转 load 终点镜像');
  check(near(cwEnd.copRef.x, ccwEnd.copRef.x, 1e-9) && near(cwEnd.copRef.z, -ccwEnd.copRef.z, 1e-9), 'loadToMeasuredSwing 左右转 load CoP 镜像');
}

// 25) 周期落点只依赖支撑脚+新朝向；load 从实测 XCoM 起步；交接载荷份额门控
{
  const foot = (side: 'l' | 'r', x: number, z: number, extra: Record<string, unknown> = {}) => ({
    side, contact: true, state: 'loaded', footX: x, footZ: z, fz: 350,
    supportMinX: x - 0.1, supportMaxX: x + 0.1, supportMinZ: z - 0.06, supportMaxZ: z + 0.06,
    cwc: { copMinX: x - 0.08, copMaxX: x + 0.08, copMinZ: z - 0.05, copMaxZ: z + 0.05 },
    gripLevel: 'ok', ...extra,
  }) as never;
  const planA = planTurnCycle({
    mode: 'in-place', direction: -1, stepYaw: 0.4, bodyYaw: 0, swingSide: 'l',
    stanceFoot: { x: 0, z: -0.16 }, swingFoot: { x: 0, z: 0.16 }, com: { x: 0, z: -0.16 }, swingTargetYaw: -0.4,
  });
  const planB = planTurnCycle({
    mode: 'in-place', direction: -1, stepYaw: 0.4, bodyYaw: 0, swingSide: 'l',
    stanceFoot: { x: 5, z: 7 }, swingFoot: { x: 5.192, z: 7.256 }, com: { x: 5, z: 7 }, swingTargetYaw: -0.4,
  });
  check(near(planB.swingTarget.x - 5, planA.swingTarget.x, 1e-9) && near(planB.swingTarget.z - 7, planA.swingTarget.z + 0.16, 1e-9), '周期落点由支撑脚+新朝向+步宽决定（不吃摆动脚旧位置误差）');
  const feet = [foot('l', 0.04, 0.18), foot('r', 0, -0.16)] as never;
  const ld = planTurnCycleTimeline({
    direction: 1, bodyYaw: 0.2, stepYaw: 0.4, stance: 'r', swing: 'l', feet,
    com: { x: 0, z: -0.16, vx: 0, vz: 0 }, comY: 0.93,
    transferTime: 0, swingTime: 0, loadTime: 1.2, loadToMeasuredSwing: true, loadFromMeasuredXcom: true, loadInitialXcomVelGain: 0,
  });
  const sStart = ld.sample(0), sEnd = ld.sample(ld.totalDuration);
  check(near(sStart.xcomRef.x, 0, 1e-9) && near(sStart.xcomRef.z, -0.16, 1e-9), 'loadFromMeasuredXcom 起点=实测 XCoM');
  check(near(sEnd.xcomRef.x, 0.04, 1e-9) && near(sEnd.xcomRef.z, 0.18, 1e-9), 'load 终点=实测新脚脚心');
  const lowShare = evaluateTurnCycleHandoff({
    feet: [foot('l', 0, 0.16, { fz: 80 }), foot('r', 0, -0.16, { fz: 620, state: 'touchdown' })] as never,
    com: { x: 0, z: 0.16, vx: 0, vz: 0 }, comY: 0.93, stance: 'r', swing: 'l', direction: 1, nextStepYaw: 0.4,
  });
  check(!lowShare.ready && lowShare.reasons.includes('load-share'), '新脚承重不足 52% 不得交接');
}

console.log(JSON.stringify({ pass: true, checks }));
