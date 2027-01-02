import { advanceCooldown } from '../../services/SimClock';
import { attackInterval, projectilePower, type FinalStats } from '../../services/combat/FinalStats';
import { finalizeDamage } from '../../services/combat/DamagePipeline';
import { PLAYER_ATTACK_INTERVAL, PLAYER_BULLET_ATK_RATIO, PLAYER_BULLET_MIN_DAMAGE } from '../../modes/world/WorldConfig';

export type TrialStats=Pick<FinalStats,'attackPower'|'attackSpeed'>;
const formula={min:PLAYER_BULLET_MIN_DAMAGE,ratio:PLAYER_BULLET_ATK_RATIO};

/** 只统计真正抵达目标的普通弹。靶子零防御、无闪避，不参与世界伤害事件。 */
export class TrialScore {
  elapsed=0;
  total=0;
  hits=0;
  shots=0;
  falls=0;
  cooldown=0;
  recent=0;
  private window:{time:number;amount:number}[]=[];
  private pressure=0;
  readonly knockThreshold=40;

  get ready(){return this.cooldown<=1e-7}
  get average(){return this.elapsed>0?this.total/this.elapsed:0}
  get dps3(){return this.elapsed>0?this.recent/Math.min(3,this.elapsed):0}
  get balance(){return 1-this.pressure/this.knockThreshold}

  step(dt:number){
    if(!this.shots)return;
    this.elapsed+=dt;
    this.cooldown=advanceCooldown(this.cooldown,dt);
    while(this.window.length&&this.window[0].time<=this.elapsed-3+1e-8){
      this.recent-=this.window.shift()!.amount;
    }
  }

  fire(stats:TrialStats){
    if(!this.ready)return false;
    this.shots++;
    this.cooldown=attackInterval(stats,PLAYER_ATTACK_INTERVAL);
    return true;
  }

  hit(stats:TrialStats,canFall:boolean){
    const amount=finalizeDamage(projectilePower(stats,formula),true);
    this.hits++;this.total+=amount;this.recent+=amount;
    this.window.push({time:this.elapsed,amount});
    // 翻滚期间命中照计，起稳前不重复击倒，也不截断溢出伤害。
    if(canFall)this.pressure+=amount;
    const knock=this.pressure>=this.knockThreshold;
    if(knock){this.pressure=0;this.falls++}
    return {amount,knock};
  }
}
