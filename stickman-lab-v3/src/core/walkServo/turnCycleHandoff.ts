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
  const bothContact = fl.contact && fr.contact;
  if (!bothContact) reasons.push('contact');
  // 交接是要抬起旧脚、由刚落地的新脚独立支撑下一周期：
  // 只要求“新支撑脚”已经 loaded/抓地正常；旧脚正在卸重（fz 可低于 15% 阈值），不能要求它 loaded，
  // 否则换重完成后 handoff 永远不过、引擎卡在 double 直到前倒。
  if (newFoot.state !== 'loaded') reasons.push('not-loaded');
  if (newFoot.gripLevel === 'lost' || newFoot.gripState === 'lost' || newFoot.gripState === 'slipping') reasons.push('grip-lost');

  const azr = buildAllowableZmpRegion(inp.feet, 0);
  const xcom = predictCom({ com: inp.com, comY: inp.comY }).xcom;
  const comM = azr.length >= 3 ? azrMargin({ x: inp.com.x, z: inp.com.z }, azr) : -1;
  const xcomM = azr.length >= 3 ? azrMargin(xcom, azr) : -1;
  if (comM < 0) reasons.push('com-outside-azr');
  if (xcomM < 0) reasons.push('xcom-outside-azr');
  // 下一步要抬旧脚：COM/XCoM 必须已进入“新支撑脚（当前摆动脚）”的公共 CWC/支撑范围，
  // 仅在双脚并集 AZR 里不够（那是双支撑静态区，不是单支撑可维持区）。
  const ns = newFoot;
  const c = ns.cwc;
  const bounds = c && fin(c.copMinX) && fin(c.copMaxX) && fin(c.copMinZ) && fin(c.copMaxZ) && c.copMaxX! > c.copMinX! && c.copMaxZ! > c.copMinZ!
    ? { minX: c.copMinX!, maxX: c.copMaxX!, minZ: c.copMinZ!, maxZ: c.copMaxZ! }
    : { minX: ns.supportMinX, maxX: ns.supportMaxX, minZ: ns.supportMinZ, maxZ: ns.supportMaxZ };
  const m = Math.max(0, inp.margin ?? 0);
  const inNew = (p: { x: number; z: number }): boolean =>
    p.x >= bounds.minX + m && p.x <= bounds.maxX - m && p.z >= bounds.minZ + m && p.z <= bounds.maxZ - m;
  if (!inNew({ x: inp.com.x, z: inp.com.z })) reasons.push('com-outside-next-stance');
  if (!inNew(xcom)) reasons.push('xcom-outside-next-stance');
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
