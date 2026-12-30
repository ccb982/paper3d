// ============================================================
// Director —— 攻势播报器（M3.5 收敛：旧"日节律/波次/预算"已删）
// ============================================================
// 节奏唯一来源 = PostureFn（schedule + provocation）；
// 本模块只做 UI 播报：每个实际波次边界、提前30秒预警、开战提示。
// （旧实现里的刷怪订单/预算/计划全部删除；兵力由账本 releaseCap + 指挥器释放。）
// ============================================================

// （本模块不再依赖难度画像：旧 setThreat 是空实现，已随架构收敛删除 —— 难度画像由 WorldSpawner/WorldMode 直接读）

/** 攻击意图（代理索敌偏好；255 = 无意图，维持"游走 + 仇恨圈"旧观感） */

import {ASSAULT_INTERVAL_SECONDS,FINAL_WAVE,waveIndexAt,waveAgeSeconds} from '../../core/DayLength';

export type DirectorPhase = 'calm' | 'warning' | 'assault' | 'lull';


/** UI 播报钩子 */
export interface DirectorHooks {
  /** 预警（secondsLeft = 0 表示"即将来袭"；null = 清除） */
  onWarning?: (secondsLeft: number, targetLabel: string) => void;
  /** 开战播报 */
  onAssault?: (targetLabel: string) => void;
  /** 结束播报（清除预警/战报） */
  onClear?: () => void;
}

export class Director {
  phase: DirectorPhase = 'calm';
  private hooks: DirectorHooks | undefined;
  private announcedWave=0;
  private lastWarning=-1;

  beginDay(hooks?: DirectorHooks): void {
    this.hooks=hooks;this.phase='calm';this.announcedWave=0;this.lastWarning=-1;
    hooks?.onClear?.();
  }

  /** 战斗日程发令来自 EngineBridge；这里只播报每一波，Boss 仍落地即总攻。 */
  announce(progress:number,boss=false,interval=ASSAULT_INTERVAL_SECONDS):void {
    const h=this.hooks;if(!h)return;
    const wave=boss?FINAL_WAVE:waveIndexAt(progress);
    const age=boss?0:waveAgeSeconds(progress,interval);
    const label=(n:number)=>n===FINAL_WAVE?'角色 / 舰船 · 最终总攻':'角色 / 舰船 · 第'+n+'波攻势';
    if(wave<this.announcedWave){this.announcedWave=wave;this.phase='calm';this.lastWarning=-1;h.onClear?.();}
    if(wave>this.announcedWave){
      this.announcedWave=wave;this.lastWarning=-1;
      this.phase='assault';h.onAssault?.(label(wave));
      return;
    }
    if(boss)return;
    if(this.phase==='assault'&&age>=15){this.phase='lull';h.onClear?.();}
    if(wave<FINAL_WAVE){
      const left=Math.ceil(interval-age);
      if(left<=30&&left>0&&left!==this.lastWarning){
        this.lastWarning=left;this.phase='warning';h.onWarning?.(left,label(wave+1));
      }
    }
  }
}
