// ============================================================
// PostureFn —— 五分钟波次态势函数（M2；《RTS架构.md》§2/§3.5）
// ============================================================
// p = clamp(schedule(t) + provocation, 0, 1)
//   schedule：单日节律（时间主导：默认5/10/15分钟，抽数压缩至10分钟总攻）
//   provocation：挑衅累加（击杀/被击/工事被拆）→ 指数衰减，上限 +0.35
// 迟滞：上升快、回落慢；总攻进入后锁定，仅 withdraw 安全阀可打断。
// 已接线（M2）：data/SwarmData.tick 读太阳钟（日出=0 / 次日日出=1）+ 挑衅采样；
// 节奏口径 = 日出起算的标准化波次时间轴。
// ============================================================

import type { BattlePosture } from './Posture';
import { ASSAULT_INTERVAL_SECONDS,CYCLE_SECONDS,FINAL_WAVE,waveIndexAt } from '../../core/DayLength';

/** 0–5min 探索；默认5/10/15min 三波，最后 40% 为总攻预备兵。 */
const WAVE_PRESSURE = [.12,.34,.59,1] as const;
const WAVE_CUMULATIVE = [.08,.28,.60,1] as const;
export const ASSAULT_RESERVE_EARLIEST = FINAL_WAVE * ASSAULT_INTERVAL_SECONDS / CYCLE_SECONDS;
export const EARLY_DEPLOYMENT_END = ASSAULT_INTERVAL_SECONDS / CYCLE_SECONDS;
export function scheduleAt(dayT01:number):number {
  return WAVE_PRESSURE[waveIndexAt(dayT01)]!;
}

/** 挑衅只改变行动紧张度；不能提前消耗下一波的日兵力编制。 */
export function committedLimitAt(total:number,elapsedDay:number,finalReleased:boolean):number {
  if(total<=0)return 0;
  if(finalReleased)return Math.floor(total);
  const wave=Math.min(FINAL_WAVE-1,waveIndexAt(elapsedDay));
  const upper=Math.floor(total*WAVE_CUMULATIVE[wave]+1e-9);
  if(wave!==0)return upper;
  // 小股敌人分散逐步出现，速杀也留下一些骚扰兵力。
  const initial=Math.min(upper,Math.max(1,Math.floor(upper*.6)));
  return initial+Math.floor((upper-initial)*clamp01(elapsedDay/(EARLY_DEPLOYMENT_END*.9))+1e-9);
}

/** 姿态阈值（由 p 映射；assault 后锁定） */
const P_FORTIFY = 0.22;
const P_ADVANCE = 0.30;
const P_MASS = 0.55;
const P_ASSAULT = 0.80;

/** 挑衅衰减参数（秒） */
const PROV_TAU = 90;
const PROV_MAX = 0.35;
/** 姿态停留最短时间（秒；只约束"降级/平移"，升级立即生效） */
const DWELL: Partial<Record<BattlePosture, number>> = { fortify: 6, patrol: 10, advance: 8, mass: 6, assault: 5 };
/** 姿态强度次序（升级 = 立即；降级 = 过 DWELL 才回落） */
const POSTURE_RANK: Record<BattlePosture, number> = {
  fortify: 0, patrol: 1, advance: 2, withdraw: 2, mass: 3, assault: 4,
};

export interface PostureState {
  p: number;
  schedule: number;
  provocation: number;
  posture: BattlePosture;
  /** ★ 稳步推进闸门 0~1：整条战线离舰角落差的放行比例（只进不退，见 FRONT_TAU） */
  frontP: number;
}

/** ★ 稳步推进：各姿态的**离舰前沿放行上限**（fortify 起手顶多放开一点；总攻才贴近船）
 *  frontP 只增长、单调向目标值逼近 —— 事态再落也不再回拉阵地（《RTS架构.md》§3.9） */
const FRONT_BY_POSTURE: Record<BattlePosture, number> = {
  fortify: 0.00,
  patrol: 0.15,
  advance: 0.40,
  mass: 0.70,
  assault: 0.95,
  withdraw: 0.15,   // 撤退重组的"前沿锚"回落许可（但 frontP 单调，此处只影响目标值不再起作用）
};
/** 前沿放行的逼近时间常数（越大越"稳步"；63% 到达耗时）
 *  ★ 2026-09-25 用户定：40 → 18（第一波前压时间太长，加快放行） */
const FRONT_TAU = 18;

export class PostureFn {
  private prov = 0;
  private posture: BattlePosture = 'fortify';
  private since = 0;
  private locked = false;   // 总攻锁定（只有 withdraw 能解）
  private frontP = 0;       // ★ 稳步推进闸门（单调不降）

  reset(now: number): void {
    this.prov = 0;
    this.posture = 'fortify';
    this.since = now;
    this.locked = false;
    this.frontP = 0;
  }

  /** 调试/测试：强制切姿态（不走 p 阈值；总攻同样锁定） */
  force(p: BattlePosture, now: number): void {
    this.posture = p;
    this.since = now;
    this.locked = p === 'assault';
  }

  /** 事件挑衅：击杀 / 被击 / 工事被拆（外部按权重调用） */
  provoke(amount: number): void {
    this.prov = Math.min(PROV_MAX, this.prov + Math.max(0, amount));
  }

  /** 每拍更新（dt 秒；dayT01 = 当日进度 0~1；aliveRatio 供撤退安全阀） */
  update(dt: number, dayT01: number, aliveRatio: number, now: number): PostureState {
    if (this.since === 0) this.since = now;
    this.prov *= Math.exp(-dt / PROV_TAU);   // 回落慢

    const schedule = scheduleAt(dayT01);
    const p = Math.min(dayT01<EARLY_DEPLOYMENT_END?.27:dayT01<ASSAULT_RESERVE_EARLIEST?.79:1,clamp01(schedule + this.prov));
    const hold = now - this.since;

    let next = this.posture;
    if (this.locked) {
      // 总攻锁定：只受 withdraw 安全阀影响（损 60%）
      if (aliveRatio < 0.4) { next = 'withdraw'; this.locked = false; }
    } else {
      // ★ 上升快、回落慢：升级立即生效；降级要过最短停留（防抖）
      let target: BattlePosture = 'fortify';
      if (p >= P_ASSAULT && dayT01>=ASSAULT_RESERVE_EARLIEST) target = 'assault';
      else if (p >= P_MASS) target = 'mass';
      else if (p >= P_ADVANCE) target = 'advance';
      else if (p >= P_FORTIFY) target = 'patrol';
      const up = POSTURE_RANK[target] > POSTURE_RANK[this.posture];
      if (up || hold >= (DWELL[this.posture] ?? 0)) next = target;
      if (this.posture === 'withdraw' && (hold > 30 || p >= P_ADVANCE)) next = 'patrol';
    }
    if (next !== this.posture) {
      this.posture = next;
      this.since = now;
      if (next === 'assault') this.locked = true;
    }
    // ★ 稳步推进闸门：随姿态档单调放开（只进不退；FRONT_TAU 决定"再稳一点"）
    const fpTarget = FRONT_BY_POSTURE[this.posture];
    if (this.frontP < fpTarget) {
      this.frontP += (fpTarget - this.frontP) * (1 - Math.exp(-dt / FRONT_TAU));
    }
    return { p, schedule, provocation: clamp01(this.prov), posture: this.posture, frontP: this.frontP };
  }
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
