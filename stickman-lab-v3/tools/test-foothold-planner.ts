/**
 * 落点规划 + 全身动量控制纯函数回归。
 * node tools/run.mjs test-foothold-planner
 */
import {
  advanceLipm, brakingDistance, planCruiseFoothold, planStopFoothold,
  type ComState2,
} from '../src/core/walkServo/footholdPlanner';
import { WalkMomentumController } from '../src/core/walkServo/walkMomentum';
import type { SupportCapabilitySnapshot } from '../src/core/servo/supportCapability';

let checks = 0;
function check(ok: boolean, name: string): void {
  if (!ok) throw new Error(name);
  ++checks;
}
const near = (a: number, b: number, tol: number): boolean => Math.abs(a - b) <= tol;

// 1) LIPM 解析推进 vs 细步积分
{
  const st: ComState2 = { x: 0.1, z: -0.02, vx: 0.25, vz: 0.03 };
  const cop = { x: 0, z: 0 };
  const omega = 3.2;
  const dt = 0.4;
  const next = advanceLipm(st, cop, omega, dt);
  let x = st.x, vx = st.vx, z = st.z, vz = st.vz;
  const n = 40000;
  const h = dt / n;
  for (let i = 0; i < n; i++) {
    const ax = omega * omega * (x - cop.x);
    const az = omega * omega * (z - cop.z);
    vx += ax * h; x += vx * h;
    vz += az * h; z += vz * h;
  }
  check(near(next.x, x, 2e-4) && near(next.vx, vx, 2e-3), 'LIPM 解析解与数值积分一致');
  check(near(next.z, z, 2e-4) && near(next.vz, vz, 2e-3), 'LIPM 横向解析一致');
}

// 2) 制动距离
{
  const h = 0.93;
  const d02 = brakingDistance(0.2, h);
  const vOverOmega = 0.2 / Math.sqrt(9.81 / h);
  check(d02 > vOverOmega && d02 < vOverOmega + 0.002, '制动距离略大于 v/ω');
  check(brakingDistance(-0.2, h) === -d02, '制动距离有符号且反对称');
}

// 3) 巡航落点：名义跟踪 → 不修正；超速 → 落点前移；低摩擦 → 缩短步幅/修正
{
  const com: ComState2 = { x: 0, z: 0, vx: 0.2, vz: 0 };
  const comY = 0.93;
  const omega = Math.sqrt(9.81 / comY);
  const remaining = 0.5;
  const td = advanceLipm(com, { x: 0, z: 0 }, omega, remaining);
  const baseInput = {
    side: 'l' as const, stanceSide: 'r' as const,
    stance: { x: 0, z: 0, yaw: 0 },
    com, comY,
    copSwing: { x: 0, z: 0 }, copTransfer: { x: 0.05, z: 0 },
    remaining, transferTime: 0.22, swingTime: 0.695,
    nominalTouchdown: { x: td.x, z: td.z, vx: td.vx, vz: td.vz },
    nominalFoot: { x: 0.10, z: 0.25 },
    minLead: 0.10, maxLead: 0.34, laneZ: 0.25,
    footHalfX: 0.09, footHalfZ: 0.05,
    nextStepLead: 0.10,
  };
  const nominal = planCruiseFoothold(baseInput);
  const xiBase = td.x + td.vx / omega;
  const loBase = Math.max(0 - 0.22, td.x - 0.22);
  const hiBase = Math.min(0.34, td.x + 0.30);
  const expectedBase = Math.max(Math.min(xiBase + 0.018, hiBase), loBase);
  check(near(nominal.plan.targetX!, expectedBase, 1e-6), '巡航落点以触地捕获点为锚并受腿部可达约束');
  check(nominal.plan.targetX! > 0.10 + 0.01, '旧名义落点明显滞后时，落点改由触地捕获点决定而非盲从名义');
  check(nominal.plan.targetZ === 0.25, '巡航横向保持固定落脚线');
  check(nominal.plan.kind === 'cruise' && nominal.prediction.feasible, '巡航规划可行');

  const faster = planCruiseFoothold({ ...baseInput, com: { ...com, vx: 0.45 } });
  check(faster.plan.targetX! > 0.10 + 0.01, 'COM 超速时落点前移');
  check(faster.prediction.deltaX > 0 && faster.prediction.correctionX > 0, '超速修正量可解释');
  check(faster.plan.targetX! <= 0.34 + 1e-6, '落点受最大步幅约束');

  const lagging = planCruiseFoothold({
    ...baseInput,
    side: 'r' as const, stanceSide: 'l' as const,
    stance: { x: 0.70, z: 0, yaw: 0 },
    com: { x: 0.55, z: 0, vx: 0.05, vz: 0 },
    copSwing: { x: 0.58, z: 0 }, copTransfer: { x: 0.60, z: 0 },
    nominalFoot: { x: 0.81, z: -0.25 }, laneZ: -0.25,
    nominalTouchdown: { x: 0.70, z: 0, vx: 0.2, vz: 0 },
  });
  check(lagging.plan.targetX! < 0.70, '支撑脚已越过 COM 时落点可回收到支撑脚后方追脚');
  check(lagging.plan.targetX! >= 0.70 - 0.22 - 1e-6, '回收落点仍受腿部后向可达约束');

  const cap: SupportCapabilitySnapshot = {
    t: 0, omega, comX: 0, comY, comZ: 0, comVX: 0.2, comVZ: 0,
    feet: [
      { side: 'l', contact: true, copEdge: 0.02, copMarginX: 0.02, copMarginZ: 0.02, frictionRatio: 0.1, frictionHeadroom: 0.9, torqueUtil: 0.1, torqueHeadroom: 0.9, gripOk: true, xcomX: 0, xcomZ: 0.25, xcomMargin: 0.02, captureHeadroom: 0.02 },
      { side: 'r', contact: true, copEdge: 0.02, copMarginX: 0.02, copMarginZ: 0.02, frictionRatio: 0.7, frictionHeadroom: 0.3, torqueUtil: 0.6, torqueHeadroom: 0.4, gripOk: true, xcomX: 0, xcomZ: 0, xcomMargin: 0.02, captureHeadroom: 0.02 },
    ],
    supportMinX: -0.1, supportMaxX: 0.1, supportMinZ: -0.05, supportMaxZ: 0.05,
    doubleSupport: true, supportSide: 'both',
  };
  const lowCap = planCruiseFoothold({ ...baseInput, com: { ...com, vx: 0.45 }, capability: cap });
  check((lowCap.plan.comPlan?.capabilityGate ?? 1) < 1, '低支撑能力降低落点修正门控');
  check((lowCap.plan.comPlan?.strideScale ?? 1) < 1, '低支撑能力缩短可用步幅');
  check((lowCap.plan.comPlan?.capabilityGate ?? 1) < (faster.plan.comPlan?.capabilityGate ?? 1), '低余量时能力门控低于正常');
}

// 4) 停止步：捕获点在并排双支撑内 → align；在前方 → brake 且凸包覆盖；过远 → 不可行
{
  const comY = 0.93;
  const stance = { x: 0, z: 0.125, yaw: 0 };
  const base = {
    side: 'r' as const, stanceSide: 'l' as const,
    stance, swingYaw: 0,
    com: { x: 0, z: 0.12, vx: 0.02, vz: 0 } as ComState2,
    comY, remaining: 0.2, copSwing: { x: 0, z: 0.12 },
    minLead: 0.10, maxLead: 0.34,
    laneZ: -0.125, targetWidth: 0.25, widthAxisYaw: 0,
    footHalfX: 0.09, footHalfZ: 0.05, stanceFootHalfX: 0.09, stanceFootHalfZ: 0.05,
    stopMargin: 0.010,
  };
  const align = planStopFoothold(base);
  check(align.alignCovered && align.plan.kind === 'align', '捕获点位于并排双支撑内 → 对齐步');
  check(near(align.plan.targetZ!, -0.125, 1e-6), '对齐步目标宽度正确');

  const brake = planStopFoothold({
    ...base,
    com: { x: 0.06, z: 0.12, vx: 0.2, vz: 0 },
  });
  check(brake.plan.kind === 'brake' && !brake.alignCovered, '捕获点在前方 → 制动步');
  check(brake.stopFeasible, '制动步凸包覆盖捕获点');
  const xi = brake.prediction.xcomTouchdown.x;
  check(brake.hull.maxX - 0.010 >= xi - 1e-6, '制动步支撑凸包前缘覆盖捕获点');
  check((brake.plan.targetX ?? 0) > 0.10, '制动步落点在支撑脚前方可达区内');

  const far = planStopFoothold({
    ...base,
    com: { x: 0.60, z: 0.12, vx: 0.5, vz: 0 },
  });
  check(!far.stopFeasible && far.prediction.reasons.includes('brake-reach'), '捕获点超出可达范围时明确不可行');
}

// 5) 全身动量控制：角动量误差 → CMP/CoP 修正；摆臂对侧；能力门控
{
  const ctl = new WalkMomentumController();
  const baseInput = {
    dt: 1 / 480, mode: 'swing' as const, stance: 'r' as const, swing: 'l' as const, swingU: 1,
    vRef: 0.2, aRef: 0,
    comZ: 0, comVZ: 0, latZ: 0, latVz: 0, latAz: 0,
    momentum: {
      t: 0, mass: 70, com: { x: 0, y: 0.93, z: 0 }, comVel: { x: 0.2, y: 0, z: 0 },
      angular: { x: 0, y: 0, z: 0 }, angularNorm: 0, angularRate: { x: 0, y: 0, z: 0 },
      cmp: { x: 0, z: 0 }, upperMass: 30, upperCom: { x: 0, y: 1.2, z: 0 },
      upperVel: { x: 0, y: 0, z: 0 }, upperAngular: { x: 0, y: 0, z: 0 }, lowerAngular: { x: 0, y: 0, z: 0 },
    },
    weight: 70 * 9.81, stopRequested: false,
    pelvisYaw: 0, pelvisYawRef: 0, pelvisOmegaY: 0,
  };
  const zero = ctl.step(baseInput);
  check(zero.angularError.z === 0 && near(zero.copAngularX, 0, 1e-9), '零角动量 → 零 CoP 角动量修正');
  const errMomentum = {
    ...baseInput.momentum!,
    angular: { x: 0, y: 0, z: 5 },
    angularNorm: 0.05,
  };
  const resp = ctl.step({ ...baseInput, momentum: errMomentum });
  check(resp.angularError.z === -5 && resp.ldotDes.z < 0, 'L_z>0 时产生负向 Ldot 需求');
  check(resp.copAngularX < 0, '角动量修正把 CoP 投向所需方向');
  for (let i = 0; i < 120; i++) ctl.step({ ...baseInput, momentum: errMomentum });
  const arm = ctl.step({ ...baseInput, swing: 'l', swingU: 1 });
  check(arm.armPitchR > arm.armPitchL, '左腿前摆时右臂前摆（对侧摆臂）');
  const lowGate = ctl.step({ ...baseInput, momentum: errMomentum, capability: {
    t: 0, omega: 3.25, comX: 0, comY: 0.93, comZ: 0, comVX: 0.2, comVZ: 0,
    feet: [
      { side: 'l', contact: false, copEdge: 0, copMarginX: 0, copMarginZ: 0, frictionRatio: 0, frictionHeadroom: 1, torqueUtil: 0, torqueHeadroom: 1, gripOk: false, xcomX: 0, xcomZ: 0, xcomMargin: 0, captureHeadroom: 0 },
      { side: 'r', contact: true, copEdge: 0.002, copMarginX: 0.002, copMarginZ: 0.002, frictionRatio: 0.9, frictionHeadroom: 0.1, torqueUtil: 0.5, torqueHeadroom: 0.5, gripOk: true, xcomX: 0, xcomZ: 0, xcomMargin: 0.002, captureHeadroom: 0.002 },
    ],
    supportMinX: -0.1, supportMaxX: 0.1, supportMinZ: -0.05, supportMaxZ: 0.05,
    doubleSupport: false, supportSide: 'r',
  } });
  check(lowGate.capabilityGate < 0.6 && Math.abs(lowGate.copAngularX) <= 0.025, '支撑能力低时角动量修正被限幅');

  const stopCtl = new WalkMomentumController();
  let stopOut = stopCtl.step({ ...baseInput, momentum: errMomentum, stopRequested: true });
  for (let i = 0; i < 80; i++) stopOut = stopCtl.step({ ...baseInput, momentum: errMomentum, stopRequested: true });
  check(Math.abs(stopOut.copAngularX) > 1e-4, '停止阶段仍保留角动量→CoP 控制（不再清零）');
  const holdCtl = new WalkMomentumController();
  let holdOut = holdCtl.step({ ...baseInput, mode: 'hold', momentum: { ...errMomentum, angular: { x: 0, y: 0, z: 5 } }, stopRequested: true, strong: true });
  for (let i = 0; i < 120; i++) holdOut = holdCtl.step({ ...baseInput, mode: 'hold', momentum: { ...errMomentum, angular: { x: 0, y: 0, z: 5 } }, stopRequested: true, strong: true });
  check(Math.abs(holdOut.copAngularX) > 1e-4, 'hold 阶段仍有角动量→CoP 控制');
}

console.log(JSON.stringify({ pass: true, checks }));
