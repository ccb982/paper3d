// Game-only placement animation: authored visual arc between two virtual points.
// Never used by the game's attack/aim/collision simulation.
export type DeployPoint={x:number;y:number;z:number};
export const DEPLOY_ITEM_RADIUS=40;
export type DeployItemArc={from:DeployPoint;to:DeployPoint;duration:number;lift:number};
export function clampDeployPoint(origin:DeployPoint,selected:DeployPoint,height:(x:number,z:number)=>number):DeployPoint{
  const dx=selected.x-origin.x,dz=selected.z-origin.z,d=Math.hypot(dx,dz);
  if(d<=DEPLOY_ITEM_RADIUS)return {...selected};
  const ratio=DEPLOY_ITEM_RADIUS/d,x=origin.x+dx*ratio,z=origin.z+dz*ratio;
  return {x,y:height(x,z),z};
}
export function makeDeployArc(from:DeployPoint,to:DeployPoint):DeployItemArc{
  const distance=Math.hypot(to.x-from.x,to.z-from.z);
  const ratio=Math.min(1,distance/DEPLOY_ITEM_RADIUS);
  return {from:{...from},to:{...to},duration:1.15+ratio*.8,lift:2.5+ratio*5};
}
export function sampleDeployArc(arc:DeployItemArc,phase:number,p:DeployPoint,tangent?:DeployPoint){
  const t=Math.max(0,Math.min(1,phase)),a=arc.from,b=arc.to;
  // A deliberately stylized quadratic keyframe curve, not a physics solver.
  p.x=a.x+(b.x-a.x)*t;p.z=a.z+(b.z-a.z)*t;
  p.y=a.y+(b.y-a.y)*t+arc.lift*4*t*(1-t);
  if(tangent){
    tangent.x=(b.x-a.x)/arc.duration;
    tangent.y=(b.y-a.y+arc.lift*4*(1-2*t))/arc.duration;
    tangent.z=(b.z-a.z)/arc.duration;
  }
}
