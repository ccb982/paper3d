import type {Cell} from './WorldLandforms';
const clamp=(x:number)=>Math.max(0,Math.min(1,x));
const smooth=(x:number)=>{x=clamp(x);return x*x*(3-2*x);};
const step=(x:number)=>Math.round(x*2)/2;
const dist=(x:number,z:number,ax:number,az:number,bx:number,bz:number)=>{
  const vx=bx-ax,vz=bz-az,t=clamp(((x-ax)*vx+(z-az)*vz)/(vx*vx+vz*vz));
  return Math.hypot(x-ax-t*vx,z-az-t*vz);
};
/** 露天入口、真实负标高坡道、带分支洞厅。洞底和顶面/岩层下表面来自同一结构。
 * 不是把一条直走廊盖一层薄板，厚岩顶同外山体相接。 */
export function caveCell(u:number,v:number,salt:number,edge:number,warp:number,erosion:number,detail:number):Cell{
  const p=(salt&255)*Math.PI/128;
  const bendN=2.5*(Math.sin(v*.16+p)-Math.sin(p));
  const bendW=2.2*(Math.sin(u*.15-p)-Math.sin(-p));
  const n=v>=0?Math.abs(u-bendN):Infinity;
  const w=u<=0?Math.abs(v-bendW):Infinity;
  const trunk=Math.min(n,w);
  // 相交椭圆构造主厅瓣状轮廓；格心噪声只用于岩体表面和净高，不能挖出孤立孔格。
  const chamber1=Math.min(Math.hypot(u/(8.2+.6*Math.sin(p)),v/7.3),Math.hypot((u-4)/5.6,(v-2)/4.5));
  const chamber2=Math.min(Math.hypot((u-12)/6.4,(v+10)/5.7),Math.hypot((u-13)/4.5,(v+7)/4.1));
  const chamber3=Math.min(Math.hypot((u+11)/5.7,(v+11)/6.5),Math.hypot((u+14)/4.2,(v+10)/4.6));
  const chamber=Math.min(chamber1,chamber2,chamber3);
  const branch=Math.min(dist(u,v,0,0,7,-5),dist(u,v,7,-5,12,-10),dist(u,v,0,0,-6,-6),dist(u,v,-6,-6,-11,-11));
  const hallway=trunk<=1.8||branch<=1.6+warp*.3;
  const opening=hallway||chamber<=1;
  const crown=16+((salt>>>10)%5)*.5; // 外山体与厚实岩顶同一高程
  let floor=-6;
  if(n<=1.8)floor=Math.max(floor,-Math.max(0,Math.min(6,(26-v)*.5)));
  if(w<=1.8)floor=Math.max(floor,-Math.max(0,Math.min(6,(26+u)*.5)));
  if(opening){
    // 洞厅外围的坚实岩柱与崩塌岩台，通道骨架绝不被随机柱覆盖。
    const pillar=Math.min(Math.hypot(u-4,v-3),Math.hypot(u-14,v+7),Math.hypot(u+13,v+9));
    if(!hallway&&chamber<.65&&pillar<1.2+.4*warp)return {height:crown,surface:'caveRock'};
    if(!hallway&&chamber>.72&&detail>.25)floor+=.5;
    floor=step(floor);
    const covered=Math.hypot(u*.88,v)<22&&Math.abs(u)<23&&Math.abs(v)<23;
    if(!covered)return {height:floor,surface:'caveFloor'};
    const vault=3.8+4.8*smooth((1-chamber)/.9)+.6*detail;
    const ceiling=step(floor+Math.max(3.8,vault));
    return {height:floor,surface:'caveFloor',cap:crown,ceiling,chest:chamber<.82&&vault>=5?1:undefined};
  }
  const radius=Math.hypot(u*.84,v)+1.8*warp+1.1*erosion;
  // 围住三厅的真实山体岩壁，外圈风化坡/延伸副岩脊。
  const h=step(crown*smooth((28-radius)/6)*smooth((edge-1)/3));
  return {height:h,surface:h>=1?'caveRock':'lowland'};
}
