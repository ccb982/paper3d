import type { FxRuntime, FxStudioHandle } from '../../fx';
import type { SwarmSystem } from '../../systems/swarm/SwarmSystem';
import { BOMBER_BLAST } from '../../systems/ai/aiconfig';
import type { SceneFirePool } from '../fx/SceneFirePool';
import type { AttackOptions } from './Attack';

type Burst = { x:number; y:number; z:number; damage:number; cause:'fuse'|'destroyed' };
type Cinder = {
  x:number; y:number; z:number; vx:number; vy:number; vz:number;
  gravity:number; age:number; size:number;
  handle: FxStudioHandle|null;
};
// 方位偏移（弧度）、水平初速、竖直初速、火场大小。高低弧交错，留一枚近落的熔芯。
const fragments=[
  [0,4.05,3.0,1.18], [1.06,4.25,6.1,1.28], [2.05,3.8,3.9,1.1],
  [3.16,4.15,4.95,1.28], [4.12,4.55,3.35,1.16], [5.25,3.36,6.9,1.32],
  [2.54,.42,1.25,1.30],
] as const;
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

  /** 每次击毁只结算一次范围伤害。火种分别碰地，视锥和特效预算不干预落点。 */
  update(dt:number,attack:(opts:AttackOptions)=>void,agents:Agents,ground:Ground,fires:SceneFirePool,fx:FxRuntime|null) {
    dt=Number.isFinite(dt)?Math.max(0,dt):0;
    // 先推进上一帧已有的火种。新出生的一帧保留完整的空中起点。
    for(let i=this.falling.length-1;i>=0;i--){
      const c=this.falling[i];
      let landed=false;
      for(let left=dt;left>1e-8;left-=1/60){
        const h=Math.min(left,1/60);
        c.x+=c.vx*h;c.z+=c.vz*h;
        c.y+=c.vy*h-.5*c.gravity*h*h;c.vy-=c.gravity*h;
        c.age+=h;
        const floor=ground(c.x,c.z,c.y);
        if(c.y<=floor){
          // 空中已在燃烧，落地从明亮的火苗接续，避免熔芯消失后闪空。
          fires.ignite(c.x,floor,c.z,c.size,undefined,.20);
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
      const phase=++this.serial*2.399963;
      for(const [offset,speed,vy,size] of fragments){
        const angle=phase+offset;
        const c:Cinder={x,y,z,vx:Math.cos(angle)*speed,vy,vz:Math.sin(angle)*speed,
          gravity:19.6,age:0,size,handle:null};
        c.handle=this.sparks(c,fx);
        this.falling.push(c);
      }
    }
    this.pending.length=0;
  }
  private sparks(c:Cinder,fx:FxRuntime|null) {
    return fx?.spawn({kind:'studio',groupId:'bomber-embers',space:'upright',scale:c.size*.72,
      x:c.x,y:c.y,z:c.z,trajectory:c})??null;
  }
  clear() {
    for(const c of this.falling)c.handle?.dispose();
    this.falling.length=0;this.pending.length=0;this.serial=0;
  }
}
