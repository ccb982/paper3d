/**
 * 步/支撑命令层纯函数回归。
 * node tools/run.mjs test-step-command
 */
import {
  allocateTwoFootCop, azrMargin, buildAllowableZmpRegion, comCenterTarget, convexHullXZ, estimateFootLocalHalfExtents, projectToPolygonXZ, swingComCompensation, turnSupportInnerLocal,
} from '../src/core/walkServo/supportCommand';
import { resolveTurnDoubleEnd, resolveTurnSingleSupportTarget } from '../src/core/walkServo/stepCommand';
import { clipCopToFoot, summarizeStage1Residual } from '../src/core/walkServo/walkStage1';
import { evaluateDoubleSupportGate, evaluateTouchdownGate } from '../src/core/walkServo/stepGate';

let checks = 0;
function check(ok: boolean, name: string): void {
  if (!ok) throw new Error(name);
  ++checks;
}
const near = (a: number, b: number, tol: number): boolean => Math.abs(a - b) <= tol;

// 1) 两脚 CoP 迭代分配：目标在两脚之间可达时加权和命中目标
{
  const poly1 = [{ x: -0.1, z: -0.05 }, { x: 0.1, z: -0.05 }, { x: 0.1, z: 0.05 }, { x: -0.1, z: 0.05 }];
  const poly2 = [{ x: 0.3, z: 0.15 }, { x: 0.5, z: 0.15 }, { x: 0.5, z: 0.3 }, { x: 0.3, z: 0.3 }];
  const target = { x: 0.35, z: 0.22 };
  const r = allocateTwoFootCop({ target, poly1, poly2, share2Min: 0.05, share2Max: 0.95, iterate: true });
  check(r.share1 + r.share2 > 0.999 && r.share1 + r.share2 < 1.001, '两脚 share 和=1');
  const tx = r.share1 * r.cop1.x + r.share2 * r.cop2.x;
  const tz = r.share1 * r.cop1.z + r.share2 * r.cop2.z;
  check(near(tx, target.x, 1e-3) && near(tz, target.z, 1e-3), '迭代分配加权 CoP 命中可达目标');
  const noIt = allocateTwoFootCop({ target, poly1, poly2, share2Min: 0.05, share2Max: 0.95, iterate: false });
  check(near(noIt.cop1.x, 0.1, 1e-9) && near(noIt.cop2.x, 0.35, 1e-9), '非迭代按各自投影');
  // 投影：矩形内点不动，外点落到边界
  const p = projectToPolygonXZ({ x: 0, z: 0 }, poly1);
  check(near(p.x, 0, 1e-9) && near(p.z, 0, 1e-9), '多边形内投影不变');
  const q = projectToPolygonXZ({ x: 0, z: 1 }, poly1);
  check(near(q.z, 0.05, 1e-9), '多边形外投影到边界');
}

// 1b) 两脚 CoP 分配：目标在双脚凸包外时，迭代结果应落在凸包最近点（用满可达支撑）
{
  const poly1 = [{ x: -0.1, z: -0.05 }, { x: 0.1, z: -0.05 }, { x: 0.1, z: 0.05 }, { x: -0.1, z: 0.05 }];
  const poly2 = [{ x: 0.3, z: 0.15 }, { x: 0.5, z: 0.15 }, { x: 0.5, z: 0.3 }, { x: 0.3, z: 0.3 }];
  const hull = convexHullXZ([...poly1, ...poly2]);
  for (const target of [
    { x: 0.2, z: -0.4 }, { x: 0.4, z: 0.6 }, { x: -0.5, z: 0.2 }, { x: 0.7, z: 0.05 },
    { x: 0.2, z: 0.1 }, { x: 0.0, z: 0.3 },
  ]) {
    const r = allocateTwoFootCop({ target, poly1, poly2, share2Min: 0, share2Max: 1, iterate: true });
    const tx = r.share1 * r.cop1.x + r.share2 * r.cop2.x;
    const tz = r.share1 * r.cop1.z + r.share2 * r.cop2.z;
    const want = projectToPolygonXZ(target, hull);
    check(near(tx, want.x, 1e-4) && near(tz, want.z, 1e-4), `凸包外目标 CoP 达凸包最近点 (${target.x},${target.z})`);
    check(r.cop1.x >= -0.1 - 1e-9 && r.cop1.x <= 0.1 + 1e-9 && r.cop1.z >= -0.05 - 1e-9 && r.cop1.z <= 0.05 + 1e-9, 'cop1 在脚1多边形内');
    check(r.cop2.x >= 0.3 - 1e-9 && r.cop2.x <= 0.5 + 1e-9 && r.cop2.z >= 0.15 - 1e-9 && r.cop2.z <= 0.3 + 1e-9, 'cop2 在脚2多边形内');
  }
  // 极限份额仍须保持在最近点：全压在单脚时 share 到边界
  const far = allocateTwoFootCop({ target: { x: 0.4, z: 0.7 }, poly1, poly2, share2Min: 0, share2Max: 1, iterate: true });
  check(near(far.share2, 1, 1e-6) && near(far.cop2.x, 0.4, 1e-3) && near(far.cop2.z, 0.3, 1e-3), '全在脚2支撑时 share2=1 且 CoP 落最近点');
}

// 2) COM 回中：位置/速度阻尼与限幅；积分项生效
{
  const r = comCenterTarget({
    base: { x: 0, z: 0 }, foot: { x: 0.05, z: 0 },
    com: { x: 0, z: 0, vx: 0.2, vz: 0 }, kp: 0.4, kd: 0.12, clamp: 0.10,
  });
  check(near(r.x, 0.4 * 0.05 - 0.12 * 0.2, 1e-9), 'COM 回中 kp/kd 公式');
  check(near(r.z, 0, 1e-9), 'z 无误差无修正');
  const cl = comCenterTarget({ base: { x: 0, z: 0 }, foot: { x: 1, z: 0 }, com: { x: 0, z: 0 }, kp: 1, kd: 0, clamp: 0.06 });
  check(near(cl.x, 0.06, 1e-9), 'COM 修正限幅');
  const ig = comCenterTarget({
    base: { x: 0.1, z: 0 }, foot: { x: 0, z: 0 }, com: { x: 0, z: 0 }, kp: 0, kd: 0, clamp: 0.1,
    integ: { x: -0.02, z: 0.03 },
  });
  check(near(ig.x, 0.08, 1e-9) && near(ig.z, 0.03, 1e-9), 'COM 积分项叠加');
}

// 3) 摆动腿质量前馈：反向偏置、限幅
{
  const c = swingComCompensation({ stanceFoot: { x: 0, z: 0.1 }, swingFoot: { x: 0.05, z: -0.1 }, gain: 0.15, clamp: 0.05 });
  check(near(c.x, -0.0075, 1e-9), '支撑→摆动 x 反向');
  check(c.z > 0.029 && c.z <= 0.05, '支撑→摆动 z 反向且限幅');
  const z0 = swingComCompensation({ stanceFoot: { x: 0, z: 0 }, swingFoot: { x: 0, z: 0 }, gain: 0.15, clamp: 0.05 });
  check(z0.x === 0 && z0.z === 0, '重合无补偿');
}

// 4) 单支撑目标解析（门槛/使能）
{
  const base = { x: 0, z: 0.1 };
  const swing = { x: 0, z: -0.1 };
  const off = resolveTurnSingleSupportTarget({
    stanceFoot: base, swingFoot: swing, swingCompGain: 0.15, swingCompClamp: 0.05, minAbsPsi: 1.4, psi: 1.0, enabled: true,
  });
  check(off.target.x === base.x && off.target.z === base.z, '低 yaw 不启用摆动腿前馈');
  const on = resolveTurnSingleSupportTarget({
    stanceFoot: base, swingFoot: swing, swingCompGain: 0.15, swingCompClamp: 0.05, minAbsPsi: 1.4, psi: 2.0, enabled: true,
  });
  check(on.comp.z > 0 && near(on.target.z, base.z + on.comp.z, 1e-9), '高 yaw 目标向支撑侧偏置');
}

// 5) 双支撑终点：高 yaw/非末步用脚心；末步或低 yaw 用留边内缘点
{
  const newFoot = { x: 0.1, z: 0.12, yaw: -1.5 };
  const oldFoot = { x: -0.1, z: 0.12 };
  const hi = resolveTurnDoubleEnd({
    newFoot, oldFoot, center0: { x: 0, z: 0 }, psi: 1.6, isLastStep: false, centerAfterYaw: 1.4,
    innerMargin: 0.02, localL: 0.14, localW: 0.04,
  });
  check(hi.useCenter && near(hi.end.x, 0.1, 1e-9) && near(hi.end.z, 0.12, 1e-9), '高 yaw 非末步→脚心');
  const last = resolveTurnDoubleEnd({
    newFoot, oldFoot, center0: { x: 0, z: 0 }, psi: 1.6, isLastStep: true, centerAfterYaw: 1.4,
    innerMargin: 0.02, localL: 0.14, localW: 0.04,
  });
  check(!last.useCenter, '末步不用脚心');
  const lo = resolveTurnDoubleEnd({
    newFoot, oldFoot, center0: { x: 0, z: 0 }, psi: 0.3, isLastStep: false, centerAfterYaw: 1.4,
    innerMargin: 0.02, localL: 0.14, localW: 0.04,
  });
  check(!lo.useCenter, '低 yaw 用内缘点');
  // 内缘点在脚局部矩形内且朝旧脚方向
  const dx = lo.end.x - newFoot.x, dz = lo.end.z - newFoot.z;
  const c = Math.cos(newFoot.yaw), s = Math.sin(newFoot.yaw);
  const lu = c * dx - s * dz, lv = s * dx + c * dz;
  check(Math.abs(lu) <= 0.14 - 0.02 + 1e-9 && Math.abs(lv) <= 0.04 - 0.02 + 1e-9, '内缘点在脚掌局部留边内');
  // 与 turnSupportInnerLocal 同口径
  const direct = turnSupportInnerLocal(newFoot, oldFoot, 0.02, 0.14, 0.04);
  check(near(lo.end.x, direct.x, 1e-9) && near(lo.end.z, direct.z, 1e-9), '双支撑终点与局部内缘一致');
}

// 6) Stage1 CoP 裁剪/余量 + 命令层 residual 契约
{
  const r = summarizeStage1Residual(
    [{ fz: 500, copX: 0.2, copZ: 0 }, { fz: 500, copX: 0.2, copZ: 0 }],
    [{ fz: 500, copX: 0.1, copZ: 0 }, { fz: 450, copX: 0.1, copZ: 0 }],
  );
  check(near(r.residual.copX, 0.1, 1e-9) && near(r.residual.copZ, 0, 1e-9), 'Stage1 residual 输出目标/可达 CoP 差');
  check(near(r.residual.fz, 50, 1e-9), 'Stage1 residual 输出法向力差');
  check(near(r.maxReachableCop.x, 0.1, 1e-9), 'Stage1 maxReachableCop 为裁剪后加权 CoP');
  const zero = summarizeStage1Residual([], []);
  check(zero.residual.copX === 0 && zero.residual.fz === 0, '无目标时 residual 清零');
}

{
  const foot = { supportMinX: -0.1, supportMaxX: 0.1, supportMinZ: -0.05, supportMaxZ: 0.05 } as never;
  const out = clipCopToFoot(foot, 0.2, 0, 0);
  check(out.clipped && near(out.x, 0.1, 1e-9) && near(out.marginX, 0, 1e-9), 'Stage1 CoP 越界裁剪');
  const inside = clipCopToFoot(foot, 0.02, 0, 0.004);
  check(!inside.clipped && near(inside.x, 0.02, 1e-9) && near(inside.marginX, 0.08, 1e-9) && near(inside.marginZ, 0.05, 1e-9), 'Stage1 CoP 余量计算');
  const pushed = clipCopToFoot(foot, 0.099, 0, 0.004);
  check(pushed.clipped && near(pushed.x, 0.096, 1e-9) && near(pushed.marginX, 0.004, 1e-9), 'Stage1 CoP 按 margin 内缩');
  // 复用 Stage0 公共抓地：仅 Stage0 判 slipping/rocking/lost 时收紧到 CWC；稳定阶段不改变支撑区。
  const footCwc = {
    supportMinX: -0.1, supportMaxX: 0.1, supportMinZ: -0.05, supportMaxZ: 0.05,
    gripState: 'slipping', gripLevel: 'degraded', gripOk: false,
    cwc: { copMinX: -0.08, copMaxX: 0.08, copMinZ: -0.03, copMaxZ: 0.03 },
  } as never;
  const riskyClip = clipCopToFoot(footCwc, 0.095, 0, 0, true);
  check(riskyClip.clipped && near(riskyClip.x, 0.08, 1e-9), 'Stage1 风险抓地时复用 Stage0 CWC 安全区');
  const riskyNoClip = clipCopToFoot(footCwc, 0.095, 0, 0, false);
  check(!riskyNoClip.clipped && near(riskyNoClip.x, 0.095, 1e-9), 'Stage1 CWC 裁剪可开关');
  const stableClip = clipCopToFoot({ ...(footCwc as object), gripState: 'stable', gripLevel: 'ok', gripOk: true } as never, 0.095, 0, 0, true);
  check(!stableClip.clipped && near(stableClip.x, 0.095, 1e-9), 'Stage1 稳定阶段保持物理支撑范围');
}

// 7) 通用双支撑门控：行走/转向走同一 evaluator，仅 StepPlan/几何参数不同
{
  const foot = (o: Record<string, unknown> = {}) => ({
    contact: true, fz: 400, footTilt: 0.05, footX: 0, footZ: 0,
    supportMinX: -0.14, supportMaxX: 0.14, supportMinZ: -0.10, supportMaxZ: 0.10,
    gripState: 'stable', gripOk: true, gripLevel: 'ok', ...o,
  });
  const base = {
    stance: foot(), swing: foot({ fz: 60 }), weight: 700, pelvisRoll: 0, pelvisPitch: 0,
    comX: 0, comY: 0.93, comZ: 0, comVX: 0.01, comVZ: 0.01,
    stanceAnchorYaw: 0, footLocalL: 0.14, footLocalW: 0.04,
    yawDelta: 0, yawGateErr: 0, completedSteps: 1, maxSteps: 8,
  };
  const walk = evaluateDoubleSupportGate({ ...base, kind: 'cruise', isTurnPlan: false });
  check(walk.stable && walk.rearGateOk && walk.yawGateOk, '直行双支撑门控通过');
  const walkIgnoresYaw = evaluateDoubleSupportGate({ ...base, stance: foot({ supportMinX: -0.5, supportMaxX: 0.5 }), kind: 'cruise', isTurnPlan: false, yawGateErr: 3, comVX: 0.5 });
  check(walkIgnoresYaw.stable && walkIgnoresYaw.yawGateOk && walkIgnoresYaw.speedOk, '直行不受转向 yaw/速度门控影响');
  const turnBad = evaluateDoubleSupportGate({ ...base, kind: 'turn', isTurnPlan: true, yawDelta: 2.0, yawGateErr: 0.05, comZ: 0.06 });
  check(!turnBad.stable && !turnBad.comOverOk, '转向双支撑 COM 超出脚掌局部容差被拒');
  const turnOk = evaluateDoubleSupportGate({ ...base, kind: 'turn', isTurnPlan: true, yawDelta: 2.0, yawGateErr: 0.05, comZ: 0.03 });
  check(turnOk.stable && turnOk.comOverOk && turnOk.rearGateOk, '转向双支撑同一门控通过');
  const turnYawLag = evaluateDoubleSupportGate({ ...base, kind: 'turn', isTurnPlan: true, yawDelta: 2.0, yawGateErr: 0.2, comZ: 0.03 });
  check(!turnYawLag.stable && !turnYawLag.yawGateOk, '转向 yaw 门控生效');
}

// 8) 通用触地门控：行走/转向/对齐走同一 evaluator
{
  const t = (o: Record<string, unknown> = {}) => ({
    kind: 'cruise' as const, isTurnPlan: false, alignMode: false, alignLandingStep: false,
    swingU: 0.9, footX: 0.01, footZ: 0.01, targetX: 0, targetZ: 0, footY: 0, groundY: 0,
    footTilt: 0.1, slipSpeed: 0.01, contact: true, gripState: 'stable',
    actualFootYaw: 0, targetFootYaw: 0, ...o,
  });
  check(evaluateTouchdownGate(t()).touchBase, '直行触地门控通过');
  const yawBad = evaluateTouchdownGate(t({ kind: 'turn', isTurnPlan: true, targetFootYaw: 0.5 }));
  check(!yawBad.touchBase && !yawBad.yawOk, '转向触地 yaw 超限被拒');
  const yawOk = evaluateTouchdownGate(t({ kind: 'turn', isTurnPlan: true, targetFootYaw: 0.1 }));
  check(yawOk.touchBase && yawOk.yawOk, '转向触地 yaw 到点通过');
  const alignBad = evaluateTouchdownGate(t({ alignLandingStep: true, alignMode: true, footX: 0.05, footZ: 0 }));
  check(!alignBad.touchBase && !alignBad.passed, '对齐步径向误差超限被拒');
  const alignOk = evaluateTouchdownGate(t({ alignLandingStep: true, alignMode: false, footX: 0.03, footZ: 0.05 }));
  check(alignOk.touchBase && alignOk.passed, '对齐步分轴容差生效');
  const turnAir = evaluateTouchdownGate(t({ kind: 'turn', isTurnPlan: true, contact: false }));
  check(!turnAir.touchBase, '转向也必须真实触地才确认（不再空中换重）');
  const cruiseAir = evaluateTouchdownGate(t({ contact: false }));
  check(!cruiseAir.touchBase, '直行仍要求真实接触');
}

// 9) AZR 凸包与边距（双支撑不同脚 yaw 公共支撑区）
{
  const hull = convexHullXZ([{ x: 0, z: 0 }, { x: 1, z: 0 }, { x: 1, z: 1 }, { x: 0, z: 1 }, { x: 0.5, z: 0.5 }]);
  check(hull.length === 4, 'AZR 凸包剔除内部点');
  const azr = buildAllowableZmpRegion([
    { contact: true, cwc: { copMinX: -0.1, copMaxX: 0.1, copMinZ: -0.05, copMaxZ: 0.05 } },
    { contact: true, cwc: { copMinX: 0.3, copMaxX: 0.5, copMinZ: -0.05, copMaxZ: 0.05 } },
  ], 0);
  check(azr.length === 4, '双支撑 AZR = 两脚公共支撑凸包');
  const inside = azrMargin({ x: 0.2, z: 0 }, azr);
  check(inside > 0.03, 'AZR 内点边距为正');
  check(azrMargin({ x: 0.2, z: 0.2 }, azr) < 0, 'AZR 外点边距为负');
  check(azrMargin({ x: 0, z: 0.1 }, buildAllowableZmpRegion([{ contact: false, cwc: { copMinX: -1, copMaxX: 1, copMinZ: -1, copMaxZ: 1 } }])) < 0, '无接触脚时 AZR 无效');
}

// 10) 脚掌局部半长/半宽反解（toe-out AABB → 局部尺寸）
{
  const L = 0.14, W = 0.04, th = 25 * Math.PI / 180;
  const hx = L * Math.cos(th) + W * Math.sin(th);
  const hz = L * Math.sin(th) + W * Math.cos(th);
  const est = estimateFootLocalHalfExtents(hx, hz, { l: th, r: th });
  check(near(est.localL, L, 1e-9) && near(est.localW, W, 1e-9), '脚掌局部尺寸反解与 toe-out 投影一致');
}

console.log(JSON.stringify({ pass: true, checks }));
