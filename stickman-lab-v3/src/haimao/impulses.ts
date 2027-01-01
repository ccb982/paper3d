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
const finite=(v:Point)=>Number.isFinite(v.x)&&Number.isFinite(v.y)&&Number.isFinite(v.z);

/** 一次外力在固定的短接触时间内释放，积分不随主游戏帧率改变。 */
export class ImpactSolver {
  private pulses:Pulse[]=[];
  private rotated=new Float64Array(3);
  clear() { this.pulses.length=0; }

  add(sim:World, hits:readonly BodyImpulse[]) {
    const n=Math.max(1,Math.round(.032/sim.dt));
    for (const {bone,localPoint,impulse} of hits) {
      if (!Number.isInteger(bone)||!sim.bodies[bone]||!finite(localPoint)||!finite(impulse)) continue;
      const len=Math.hypot(impulse.x,impulse.y,impulse.z);
      if (len<1e-7 || Math.hypot(localPoint.x,localPoint.y,localPoint.z)>.4) continue;
      const scale=Math.min(1,24/len)/n;
      this.pulses.push({bone,localPoint,left:n,impulse:{x:impulse.x*scale,y:impulse.y*scale,z:impulse.z*scale}});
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
