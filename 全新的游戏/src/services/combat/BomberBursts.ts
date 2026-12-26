import type { FxRuntime, FxStudioHandle } from '../../fx';
import type { SwarmSystem } from '../../systems/swarm/SwarmSystem';
import { BOMBER_BLAST } from '../../systems/ai/aiconfig';
import type { SceneFirePool } from '../fx/SceneFirePool';
import type { AttackOptions } from './Attack';

type Burst = { x:number; y:number; z:number; damage:number; cause:'fuse'|'destroyed' };
type Cinder = {
  x:number; y:number; z:number; vx:number; vy:number; vz:number;
  handle: FxStudioHandle|null;
};
type Ground = (x:number,z:number,y:number)=>number;
type Agents = Pick<SwarmSystem,'count'|'agentAlive'|'agentX'|'agentY'|'agentZ'|'damageAgent'>;

/** 引信爆炸与击毁分流。击杀回调只记坐标，避免连锁爆炸重入死亡、掉落和对象回收。 */
export class BomberBursts {
  private readonly pending:Burst[]=[];
  private readonly falling:Cinder[]=[];
  private serial=0;
  enqueue(cause:Burst['cause'], x:number,y:number,z:number,attackPower:number) {
    this.pending.push({cause,x,y:y+.8,z,damage:BOMBER_BLAST.damage+attackPower});
  }

  /** 每个击毁事件只产生一次范围伤害和一枚火种，视锥或特效预算不干预结算。 */
  update(dt:number,attack:(opts:AttackOptions)=>void,agents:Agents,ground:Ground,fires:SceneFirePool,fx:FxRuntime|null) {
    dt=Number.isFinite(dt)?Math.max(0,dt):0;
    // 先推进上一帧已有的火种。新出生的一帧保留完整的空中起点。
    for(let i=this.falling.length-1;i>=0;i--){
      const c=this.falling[i];
      let landed=false;
      for(let left=dt;left>1e-8;left-=1/60){
        const h=Math.min(left,1/60);
        c.x+=c.vx*h;c.z+=c.vz*h;
        c.y+=c.vy*h-9*h*h;c.vy-=18*h;
        const floor=ground(c.x,c.z,c.y);
        if(c.y<=floor){
          fires.ignite(c.x,floor,c.z,.95);
          c.handle?.dispose();
          this.falling[i]=this.falling[this.falling.length-1];
          this.falling.pop();
          landed=true;
          break;
        }
      }
      if(!landed){
        if(!c.handle?.active)c.handle=this.sparks(c,fx);
        c.handle?.setPosition(c.x,c.y,c.z);
      }
    }
    const radius=BOMBER_BLAST.radius;
    // 同一帧新击毁的实体追加到队尾。代理由蜂群下一次死亡结算回调入队。
    for(let i=0;i<this.pending.length;i++){
      const {cause,x,y,z,damage}=this.pending[i];
      attack({type:'aoe',bomber:cause,source:null,camp:'enemy',x,y,z,radius,damage});
      if(cause==='fuse')continue;
      for(let j=0;j<agents.count;j++){
        if(!agents.agentAlive(j))continue;
        const dx=agents.agentX(j)-x,dz=agents.agentZ(j)-z;
        if(dx*dx+dz*dz<=radius*radius && Math.abs(agents.agentY(j)-y)<=3)agents.damageAgent(j,damage);
      }
      const angle=++this.serial*2.399963;
      const c:Cinder={x,y,z,vx:Math.cos(angle)*.85,vy:1.05,vz:Math.sin(angle)*.85,handle:null};
      c.handle=this.sparks(c,fx);
      this.falling.push(c);
    }
    this.pending.length=0;
  }
  private sparks(c:Cinder,fx:FxRuntime|null) {
    return fx?.spawn({kind:'studio',groupId:'bomber-embers',space:'upright',scale:1.16,x:c.x,y:c.y,z:c.z})??null;
  }
  clear() {
    for(const c of this.falling)c.handle?.dispose();
    this.falling.length=0;this.pending.length=0;this.serial=0;
  }
}
