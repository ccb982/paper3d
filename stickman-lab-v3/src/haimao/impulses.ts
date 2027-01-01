import type { World } from '../core/world';
import { qRotateVec } from '../core/quat';
import type { BodyImpulse, HitPart, Point } from './contract';

/** 足底的小接触块只用于伺服，游戏侧每只鞋合为一个盒子，防止一次命中多次扣血。 */
export function hitParts(sim: World): HitPart[] {
  const parts:HitPart[] = [];
  sim.sk.bodies.forEach(({key,colliders},bone)=>{
    if (/^(arch|mfoot)_/.test(key)) return;
    const c=colliders[0]!;
    if (key.startsWith('foot_')) {
      parts.push({bone,key,offset:{x:0,y:-.023,z:0},shape:{type:'cuboid',hx:.14,hy:.046,hz:.05}});
    } else {
      const offset={x:c.offsetX??0,y:c.offsetY,z:c.offsetZ??0};
      const shape = c.shape==='capsule'
        ? {type:'capsule' as const,halfHeight:c.halfHeight,radius:c.radius}
        : {type:'cuboid' as const,hx:c.hx,hy:c.hy,hz:c.hz};
      parts.push({bone,key,offset,shape});
    }
  });
  return parts;
}

type Pulse = BodyImpulse & {left:number};
const SINGLE_IMPULSE_LIMIT=64; // 海猫游戏手感上限，原骨架质量不变
const BATCH_IMPULSE_LIMIT=80; // 同批累积仍有限，避免并发命中瞬间炸飞
// Game-only proximity tuning; full gain within 5 m, fades smoothly to normal at 15 m.
export function proximityImpactGain(distanceM:number) {
  const t=Math.max(0,Math.min(1,(15-distanceM)/10));
  return 1+.30*t*t*(3-2*t);
}
const finite=(v:Point)=>Number.isFinite(v.x)&&Number.isFinite(v.y)&&Number.isFinite(v.z);

/** 一次外力在固定的短接触时间内释放，积分不随主游戏帧率改变。 */
export class ImpactSolver {
  private pulses:Pulse[]=[];
  private rotated=new Float64Array(3);
  private pressure=0;
  private lastHit=-Infinity;
  clear() { this.pulses.length=0; this.pressure=0; this.lastHit=-Infinity; }

  add(sim:World, hits:readonly BodyImpulse[], stance:'both'|'l'|'r'|'none'='both', proximity=1) {
    // 仅海猫战斗的韧性；按仿真时钟恢复，未命中时不积累。
    this.pressure=Math.max(0,this.pressure-Math.max(0,sim.clock-this.lastHit)*.55);
    this.lastHit=sim.clock;
    const n=Math.max(1,Math.round(.018/sim.dt));
    const first=this.pulses.length;
    let sum=0;
    for (const {bone,kind,localPoint,impulse} of hits) {
      if (!Number.isInteger(bone)||!sim.bodies[bone]||!finite(localPoint)||!finite(impulse)) continue;
      const len=Math.hypot(impulse.x,impulse.y,impulse.z);
      if (len<1e-7 || Math.hypot(localPoint.x,localPoint.y,localPoint.z)>.4) continue;
      const single=stance==='l'||stance==='r';
      const key=sim.sk.bodies[bone]!.key;
      const weak=single && (key==='foot_'+stance || key==='shin_'+stance);
      const bullet=kind===undefined||kind==='bullet';
      const cap=single ? (bullet ? SINGLE_IMPULSE_LIMIT : 24) : 9;
      // 站稳/换脚时抗冲击，真正单支撑时开放更强反馈。
      // 同一串弹击逐渐加大实际冲量；绝不强制倒地或改 PD。
      const gain=bullet ? (single ? Math.min(1,.28+.23*this.pressure+(weak ? .77 : 0)) : .17) : (single ? .36 : .15);
      // Keep two-foot support substantially more resistant even at point-blank range.
      const close=bullet&&Number.isFinite(proximity)?Math.max(1,Math.min(1.3,proximity)):1;
      const capGain=single?close:1+(close-1)*.4;
      const actual=Math.min(cap*capGain,len*gain*close);
      if (bullet) this.pressure=Math.min(4,this.pressure+Math.min(1,len/45));
      const scale=actual/len/n;
      sum+=actual;
      this.pulses.push({bone,localPoint,left:n,impulse:{x:impulse.x*scale,y:impulse.y*scale,z:impulse.z*scale}});
    }
    // 线程繁忙时多帧命中会合并到一包。等比限制同批冲量，保留各受击部位和相对方向。
    const batchLimit=stance==='l'||stance==='r'?BATCH_IMPULSE_LIMIT*proximity:18*(1+(proximity-1)*.4);
    if (sum>batchLimit) for (let i=first;i<this.pulses.length;i++) {
      const j=this.pulses[i]!.impulse;
      j.x*=batchLimit/sum; j.y*=batchLimit/sum; j.z*=batchLimit/sum;
    }
  }

  step(sim:World, frameYaw:number) {
    if (!this.pulses.length) return;
    // 取物时刚体在随身坐标系。局部命中点随刚体转，来向只需反转取物坐标系。
    const c=Math.cos(frameYaw),s=Math.sin(frameYaw),v=this.rotated;
    for (let i=this.pulses.length-1;i>=0;i--) {
      const hit=this.pulses[i]!,{bone,localPoint:a,impulse:j}=hit;
      const rb=sim.bodies[bone]!;
      const force={x:c*j.x-s*j.z,y:j.y,z:s*j.x+c*j.z};
      if (rb.isDynamic()) {
        const p=rb.translation();
        qRotateVec(rb.rotation(),a.x,a.y,a.z,v);
        rb.applyImpulseAtPoint(force,{x:p.x+v[0]!,y:p.y+v[1]!,z:p.z+v[2]!},true);
      } else if (sim.controlledFlight) {
        sim.hoverImpulse?.(bone,a,force);
      }
      if (--hit.left<=0) this.pulses.splice(i,1);
    }
  }
}
