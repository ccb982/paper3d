/**
 * 行走命令层 · 转向周期交接（Cycle Handoff）
 *
 * 周期边界不是“yaw/位置容差过了就算”，而是 Stage0 公共支撑事实：
 *   - 双脚真实接触且 Stage0 判 loaded/非 lost；
 *   - COM 与 XCoM 都落在双脚公共 AZR 内（可支撑、可捕获）；
 *   - 交接后下一周期全部从实测双脚重新初始化（中点/宽度/角色互换），
 *     不再沿用初始 center0、累计槽位或落地锚点；左右转仅 direction 符号不同。
 */
import type { Stage0FootState } from '../servo/pipelineTypes';
import type { SingleLegSide } from '../singleLegServo/singleLegPosture';
import { azrMargin, buildAllowableZmpRegion } from './supportCommand';
import { predictCom } from './predictCom';

export interface TurnCycleHandoffInput {
  feet: readonly [Stage0FootState, Stage0FootState];
  com: { x: number; z: number; vx?: number; vz?: number };
  comY: number;
  /** 当前支撑脚/摆动脚（周期结束前角色）。 */
  stance: SingleLegSide;
  swing: SingleLegSide;
  /** 下一周期转向方向与目标 yaw 增量（仅作诊断/交接确认）。 */
  direction: 1 | -1;
  nextStepYaw: number;
  /** 新支撑脚 CWC/支撑范围内的安全内缩（m，缺省 0）。 */
  margin?: number;
  /** 交接时新支撑脚最小载荷份额（缺省 0.52，与直行双支撑 stanceMinFrac 同口径）。 */
  loadShareMin?: number;
}

export interface TurnCycleHandoffResult {
  ready: boolean;
  reasons: string[];
  /** 周期结束后新支撑脚 = 当前摆动脚。 */
  nextStance: SingleLegSide;
  nextSwing: SingleLegSide;
  /** 下一周期从实测双脚重新初始化的几何（不使用初始 center0/锚点）。 */
  nextCenter: { x: number; z: number };
  nextWidth: number;
  azrMargin: number;
  xcomAzrMargin: number;
  xcom: { x: number; z: number };
}

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function evaluateTurnCycleHandoff(inp: TurnCycleHandoffInput): TurnCycleHandoffResult {
  const [fl, fr] = inp.feet;
  const reasons: string[] = [];
  const oldFoot = inp.stance === 'l' ? fl : fr;
  const newFoot = inp.swing === 'l' ? fl : fr;
  // 交接是要抬起旧脚、由刚落地的新脚独立支撑下一周期：
  // 只要求“新支撑脚”真实接触、loaded、抓地正常；旧脚此时通常已卸重到 fz≈0
  // （Stage0 contact 会变 false），不能要求旧脚 contact/loaded，否则换重完成后永远卡在 double。
  if (!newFoot.contact) reasons.push('contact');
  if (newFoot.state !== 'loaded') reasons.push('not-loaded');
  if (newFoot.gripLevel === 'lost' || newFoot.gripState === 'lost' || newFoot.gripState === 'slipping') reasons.push('grip-lost');
  // 与直行双支撑一致：新支撑脚已接过主要载荷（旧脚已基本卸重）才允许抬旧脚。
  const fzN = Number(newFoot.fz), fzO = Number(oldFoot.fz);
  if (Number.isFinite(fzN) && Number.isFinite(fzO) && fzN + fzO > 1) {
    const shareMin = Math.max(0.5, Math.min(0.9, inp.loadShareMin ?? 0.52));
    if (fzN / (fzN + fzO) < shareMin) reasons.push('load-share');
  }

  const azr = buildAllowableZmpRegion(inp.feet, 0);
  const xcom = predictCom({ com: inp.com, comY: inp.comY }).xcom;
  const comM = azr.length >= 3 ? azrMargin({ x: inp.com.x, z: inp.com.z }, azr) : -1;
  const xcomM = azr.length >= 3 ? azrMargin(xcom, azr) : -1;
  if (comM < 0) reasons.push('com-outside-azr');
  if (xcomM < 0) reasons.push('xcom-outside-azr');
  // 周期边界取“行走式双支撑换重”：新脚已承重 >52%，COM/XCoM 在双脚 AZR 且进入新脚实际支撑区
  // （接触多边形/支撑 AABB，而非更窄的 CWC）。把 COM 完全收进新脚脚心由下一周期 swing 的
  // XCoM 参考（支撑脚脚心）+ 单支撑控制完成（与直行换侧相同）；若在这里要求 CWC 单支撑捕获，
  // 等于要求在双支撑里完成 100% 侧向移重，窄脚宽下 CoP 权限不够会卡死/前倒。
  const ns = newFoot;
  const m = Math.max(0, inp.margin ?? 0);
  const hull = Array.isArray(ns.supportPolygon) && ns.supportPolygon.length >= 3
    ? ns.supportPolygon.map((q) => ({ x: q.x, z: q.z }))
    : null;
  if (hull) {
    if (azrMargin({ x: inp.com.x, z: inp.com.z }, hull) < m) reasons.push('com-outside-next-stance');
    if (azrMargin(xcom, hull) < m) reasons.push('xcom-outside-next-stance');
  } else {
    const bounds = {
      minX: ns.supportMinX + m, maxX: ns.supportMaxX - m,
      minZ: ns.supportMinZ + m, maxZ: ns.supportMaxZ - m,
    };
    const inNew = (p: { x: number; z: number }): boolean =>
      p.x >= bounds.minX && p.x <= bounds.maxX && p.z >= bounds.minZ && p.z <= bounds.maxZ;
    if (!inNew({ x: inp.com.x, z: inp.com.z })) reasons.push('com-outside-next-stance');
    if (!inNew(xcom)) reasons.push('xcom-outside-next-stance');
  }
  void oldFoot;
  const center = { x: 0.5 * (fl.footX + fr.footX), z: 0.5 * (fl.footZ + fr.footZ) };
  const width = Math.hypot(fl.footX - fr.footX, fl.footZ - fr.footZ);
  // 下一周期角色互换：当前摆动脚落地成为新支撑脚
  const nextStance = inp.swing;
  const nextSwing = inp.stance;
  return {
    ready: reasons.length === 0,
    reasons,
    nextStance,
    nextSwing,
    nextCenter: center,
    nextWidth: width,
    azrMargin: comM,
    xcomAzrMargin: xcomM,
    xcom,
  };
}
