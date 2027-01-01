import type { EntityBase } from '../../entity/EntityBase';
import type { BulletEntity } from '../combat/BulletEntity';

type Point={x:number;y:number;z:number};

/** 所有外力入口。point 和 impulse 使用主场景世界轴，impulse 是总冲量，不是每帧力。 */
export interface BodyImpact {
  kind:'bullet'|'character'|'fire';
  point:Point;
  impulse:Point;
}

export interface FootContact extends Point {
  /** 足底向外方向，供热刺激产生抬脚、外撤反应。 */
  outX:number;
  outZ:number;
}

export function bulletImpact(b:BulletEntity,point:Point,damage:number):BodyImpact {
  // Rapier 通知时速度可能已经反弹。优先从入射段恢复来向。
  const prev=b.prevPhysPos;
  const v=b.velocity;
  let x=prev?point.x-prev.x:0,y=prev?point.y-prev.y:0,z=prev?point.z-prev.z:0;
  let len=Math.hypot(x,y,z);
  if(len<1e-4) { x=v.x;y=v.y;z=v.z;len=Math.hypot(x,y,z); }
  const speed=Math.max(12,Math.min(80,Math.hypot(v.x,v.y,v.z)));
  const magnitude=Math.min(105,Math.sqrt(Math.max(1,damage))*4.8*speed/40);
  const k=magnitude/Math.max(1e-5,len);
  return {kind:'bullet',point,impulse:{x:x*k,y:y*k,z:z*k}};
}

export function characterImpact(source:EntityBase,point:Point,v:Point):BodyImpact|null {
  // 只转入朝接触面运动的速度。静止贴靠、分离和场景传送均不产生额外冲量。
  const p=source.position,dx=point.x-p.x,dz=point.z-p.z;
  const length=Math.hypot(dx,dz);
  if(length<1e-4 || Math.hypot(v.x,v.y,v.z)>60) return null;
  const closing=(v.x*dx+v.z*dz)/length;
  if(closing<.45)return null;
  const k=Math.min(80,closing*6)/length;
  return {kind:'character',point,impulse:{x:k*dx,y:Math.max(-20,Math.min(20,v.y*3)),z:k*dz}};
}

export function fireImpact(foot:FootContact,count:number):BodyImpact {
  const magnitude=Math.min(115,72*Math.sqrt(count));
  return {kind:'fire',point:{x:foot.x,y:foot.y,z:foot.z},
    impulse:{x:magnitude*.55*foot.outX,y:magnitude,z:magnitude*.55*foot.outZ}};
}
