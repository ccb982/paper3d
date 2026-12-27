/**
 * 步/支撑命令层纯函数回归。
 * node tools/run.mjs test-step-command
 */
import {
  allocateTwoFootCop, comCenterTarget, projectToPolygonXZ, swingComCompensation, turnSupportInnerLocal,
} from '../src/core/walkServo/supportCommand';
import { resolveTurnDoubleEnd, resolveTurnSingleSupportTarget } from '../src/core/walkServo/stepCommand';
import { clipCopToFoot } from '../src/core/walkServo/walkStage1';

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

// 6) Stage1 CoP 裁剪/余量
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

console.log(JSON.stringify({ pass: true, checks }));
