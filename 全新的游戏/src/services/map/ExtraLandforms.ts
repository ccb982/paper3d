import { hash2 } from './TerrainNoise';
import type { Cell, Surface } from './WorldLandforms';

/** 额外地貌只输出原有高度场/材质；不创建实体、另一套水体或运行时修路。
 * 与老地貌共用世界种子、区域旋转、弧边及网格/物理管线。 */
export const EXTRA_LANDFORM_NAMES = {
  karst: '莱塔尼亚共鸣石林',
  impact: '汐斯塔火山',
  dunes: '长风沙丘',
  lakeIsles: '群岛湖沼',
  abyss: '雷姆必拓露天矿场',
} as const;
export type ExtraLandform = keyof typeof EXTRA_LANDFORM_NAMES;
export function isExtraLandform(kind: string): kind is ExtraLandform {
  return Object.prototype.hasOwnProperty.call(EXTRA_LANDFORM_NAMES, kind);
}
const clamp = (t: number) => Math.max(0, Math.min(1, t));
const smooth = (t: number) => { const a = clamp(t); return a * a * (3 - 2 * a); };
const cell = (h: number, surface: Surface): Cell => ({height: Math.round(h * 2) / 2, surface});
const phase = (s: number) => (s & 255) * Math.PI / 128;

// 两条交错风蚀通道以中心为原点，相邻格横移小于一格，至少 12m 宽。
function winds(u: number, v: number, salt: number) {
  const p = phase(salt);
  const a = u - 3 * (Math.sin(v * .18 + p) - Math.sin(p));
  const b = v - 2.6 * (Math.sin(u * .19 - p) - Math.sin(-p));
  return Math.min(Math.abs(a), Math.abs(b));
}

interface Spire { x: number; z: number; rx: number; rz: number; h: number; twist: number }
// 在规则大格中扰动采样，仅缓存有限的区域形态参数，不持有 chunk。
const spireCache = new Map<number, Map<number, Spire>>();
function spireGrid(salt: number): Map<number, Spire> {
  const previous = spireCache.get(salt);
  if (previous) return previous;
  const grid = new Map<number, Spire>();
  for (let z = -4; z <= 4; z++) for (let x = -4; x <= 4; x++) {
    const r = (n: number) => hash2(x,z,salt + n * 347);
    // 高低错落的风化岩柱，群间保留 4~12m 的间隔。
    grid.set(x + z * 32, {x: x * 8 + 3.2 * (r(1) - .5), z: z * 8 + 3.2 * (r(2) - .5),
      rx: 1.6 + 2.2 * r(3), rz: 1.8 + 2.4 * r(4), h: 8 + 20 * r(5), twist: r(6)});
  }
  if (spireCache.size >= 48) spireCache.delete(spireCache.keys().next().value!);
  spireCache.set(salt, grid);
  return grid;
}
function karst(u: number, v: number, salt: number, edge: number, warp: number, detail: number): Cell {
  const route = winds(u,v,salt);
  if (route <= 1.8 || Math.hypot(u,v) <= 3.5) return cell(0,'gravel');
  const gx = Math.round(u / 8), gz = Math.round(v / 8), grid = spireGrid(salt);
  let top = 0;
  for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
    const p = grid.get(gx + dx + (gz + dz) * 32);
    if (!p) continue;
    const x = u-p.x, z = v-p.z;
    const r = Math.hypot((x + .24 * z * p.twist)/p.rx, (z - .18*x)/p.rz)
      + .12 * warp + .09 * detail;
    if (r < 1.25) {
      // 不规则帽沿/风化台阶：不是一整片山丘，柱间谷底留低区。
      const h = r <= .56 ? p.h * (1 - .12 * r)
        : r <= .94 ? p.h * (.52 + .23 * smooth((.94-r)/.38))
        : Math.max(0, 2.5 * smooth((1.25-r)/.31));
      top = Math.max(top, h);
    }
  }
  top *= smooth((route-1.8)/1.5)*smooth((edge-2)/5);
  return cell(top,top>=2 ? (top>15?'rock':'strata') : detail>0?'gravel':'sand');
}

function impact(u: number, v: number, salt: number, edge: number, warp: number, erosion: number, detail: number): Cell {
  // 两个不对称的破口贯穿环形山体，12~20m 宽，直接连中心冲击盆地。
  const p=phase(salt);
  const north=Math.abs(u-2*(Math.sin(v*.14+p)-Math.sin(p)));
  const west=Math.abs(v-1.8*(Math.sin(u*.18-p)-Math.sin(-p)));
  if ((v >= 0 && north <= 2.4) || (u <= 0 && west <= 1.6)) return cell(0,'gravel');
  const a=Math.atan2(v,u);
  const r=Math.hypot(u*.91,v)+1.8*Math.sin(3*a+p)+.9*Math.cos(5*a-p)+1.6*warp;
  // 碎裂内壁陡立，外坡缓；环山中有二级崩塌平台。
  const q=r-(16.5+1.2*Math.sin(2*a+p));
  const peak=15+7*(.5+.5*Math.sin(a*3+p))+3*erosion;
  const ring=q<0 ? smooth((q+4.1)/3.0) : smooth((9-q)/9);
  let h=peak*ring;
  if (q < -3 && q > -7) h=Math.max(h, 2.5*smooth((q+7)/3));
  if (r<8) h=0;
  // 破口两侧自然坍落，保留其入口原始平地。
  const gap=Math.min(v>=0?north-2.4:Infinity,u<=0?west-1.6:Infinity);
  h*=smooth(gap/2.3)*smooth((edge-1)/5);
  h=Math.max(0,h);
  return cell(h,h>5?(erosion>0?'strata':'rock'):h>1?'shale':detail>-.25?'gravel':'sand');
}

function dunes(u: number, v: number, salt: number, edge: number, warp: number, erosion: number, detail: number): Cell {
  const p=phase(salt);
  // 纵向风纹沿世界连续曲线，非对称沙脊；宽阔迎风坡、较陡背风坡。
  const bend=2.5*Math.sin(v*.11+p)+1.5*Math.sin(v*.24-p)+warp*1.4;
  const wave=(u+bend+12+p)/10.5;
  const t=wave-Math.floor(wave);
  const ridge=t<.72?smooth(t/.72):smooth((1-t)/.28);
  const route=winds(u,v,salt);
  if(route<=2) return cell(0,'sand');
  const strength=(5.5+3.5*(.5+.5*erosion))*(.7+.3*Math.cos(v*.07+p)**2);
  const h=strength*ridge*smooth((route-2)/4)*smooth((edge-1)/7);
  return cell(h,h>1.5?'strata':detail>.42?'gravel':'sand');
}

interface Isle {x: number; z: number; r: number}
function lakeIsles(u: number, v: number, salt: number, edge: number, warp: number, detail: number): Cell {
  const p=phase(salt);
  const a=Math.atan2(v,u);
  const r=Math.hypot(u*.93,v)+1.6*Math.sin(a*3+p)+1.2*warp;
  const shore=20.5+1.6*Math.cos(a*2+p);
  const mainR=6.3+1.3*Math.sin(a*3-p);
  const main=Math.hypot(u,v)-mainR;
  let island=main;
  // 三座错落小岛，形态由种子决定。浅水岸带保证自然接壤。
  for(let i=0;i<3;i++){
    const a=p+i*2.1;
    const radius=12.5+hash2(i,1,salt)*2;
    const k:Isle={x:Math.cos(a)*radius,z:Math.sin(a)*radius,r:2.2+2*hash2(i,2,salt)};
    island=Math.min(island,Math.hypot(u-k.x,v-k.z)-k.r+.65*detail);
  }
  const causeway = v >= 0 && Math.abs(u-1.8*(Math.sin(v*.14+p)-Math.sin(p)))<=1.6;
  const ford = u <= 0 && Math.abs(v-1.8*(Math.sin(u*.14-p)-Math.sin(-p)))<=1.6;
  if(causeway) return cell(0,'gravel');
  if (r >= shore || edge < 3) {
    if(ford) return cell(0,'sand');
    const h=2.5*smooth((r-shore-1)/4)*smooth((edge-2)/4);
    return cell(h,h>1.5?'moss':detail>0?'turf':'mudbank');
  }
  if (island <= 0) {
    // 岛心低台地，湿岸为 0m；靠中心的浅滩与堤道保持同高。
    const h=ford?0:Math.min(1.5, Math.max(0, -island-1)*.5);
    return cell(h,h>=1?'turf':detail>.1?'sand':'mudbank');
  }
  const depth=ford ? .5 : .5+1.5*smooth(Math.min(island,shore-r)/3.2);
  return cell(-depth,'water');
}

/** 深裂谷：地表以下 44~52m，底面仍是普通岩石地面，不是致死 pit 或水。
 * 南北各一条真实折返岩道，先构造四邻接降坡，再对峡壁、岩台做形态取样。
 * 每段最少约 130 格，纵坡每格不超过 0.5m，玩家、现有通行表可原路上下。
 */
type AbyssRoute={depth:number,trail:Map<number,number>,shoulder:Map<number,{h:number,d:number}>};
const abyssCache=new Map<number,AbyssRoute>();
const akey=(u:number,v:number)=>u+128*v;
function abyssRoute(salt:number):AbyssRoute{
  const cached=abyssCache.get(salt);if(cached)return cached;
  const depth=44+((salt>>>8)%9);
  const trail=new Map<number,number>();
  const shoulder=new Map<number,{h:number,d:number}>();
  for(const sign of [-1,1]){
    const side=(salt&1?1:-1)*sign;
    const points=[[0,25],[-10,25],[-10,21],[10,21],[10,17],[-10,17],
      [-10,13],[10,13],[10,9],[-10,9],[-10,5],[0,5],[0,0]];
    const path:number[]=[];
    let [u,v]=points[0];
    for(const [x,z] of points.slice(1)){
      while(u!==x||v!==z){
        path.push(akey(u*side,v*sign));
        if(u!==x)u+=Math.sign(x-u);else v+=Math.sign(z-v);
      }
    }
    path.push(akey(0,0));
    for(let i=0;i<path.length;i++){
      const h=-Math.round(2*depth*i/(path.length-1))/2;
      trail.set(path[i],h);
    }
  }
  for(const [k,h] of trail)for(let dz=-2;dz<=2;dz++)for(let dx=-2;dx<=2;dx++){
    const d=Math.hypot(dx,dz);
    if(!d||d>2.1)continue;
    const key=k+akey(dx,dz),old=shoulder.get(key);
    if(!old||d<old.d||(d===old.d&&h>old.h))shoulder.set(key,{h,d});
  }
  if(abyssCache.size>=48)abyssCache.delete(abyssCache.keys().next().value!);
  const result={depth,trail,shoulder};abyssCache.set(salt,result);return result;
}
function abyss(u:number,v:number,salt:number,edge:number,warp:number,erosion:number,detail:number):Cell{
  const r=abyssRoute(salt),p=phase(salt),key=akey(u,v);
  // 外环地面和两端坡首明确留平，不能让肩部负标高切断外围通路。
  if(edge<=1 || (Math.abs(v)>25&&Math.abs(u)<=2))return cell(0,'gravel');
  const exact=r.trail.get(key);
  if(exact!==undefined)return cell(exact,'trail');
  const drift=3.2*Math.sin(v*.15+p)+1.6*warp;
  const width=12.5+2.2*Math.sin(v*.19-p)+1.4*erosion;
  const d=width-Math.abs(u-drift);
  // 真实下切的沟谷/破裂断面，底纵向收束于 240m 地貌内部。
  const inward=smooth(d/4.3);
  const longitudinal=smooth((27-Math.abs(v))/6);
  let h=-r.depth*inward*longitudinal;
  if(d<-1 && d>-5.5)h=4*smooth((d+5.5)/2.5)*smooth((-d-1)/1.8)*smooth((edge-1)/6);
  if(h<-2 && inward<.99)h=Math.round((h+1.1*detail)/1.5)*1.5;
  if(Math.abs(u)<=4&&Math.abs(v)<=3)h=-r.depth;
  h*=smooth((edge-1)/4);
  const adjacent=r.shoulder.get(key);
  if(adjacent){
    // 窄台阶沿真实纵坡，肩部与巨型断面渐变接合；不改变路径高程。
    h=adjacent.d<=1?adjacent.h:adjacent.h*.65+h*.35;
  }
  return cell(Math.max(-r.depth,h),adjacent?.d===1?'trail':h<-7?(erosion>0?'strata':'shale'):h<-1||h>1?'rock':'gravel');
}

export function extraLandformCell(kind: ExtraLandform, u: number, v: number, salt: number,
  edge: number, warp: number, erosion: number, detail: number): Cell {
  switch (kind) {
    case 'karst': return karst(u,v,salt,edge,warp,detail);
    case 'impact': return impact(u,v,salt,edge,warp,erosion,detail);
    case 'dunes': return dunes(u,v,salt,edge,warp,erosion,detail);
    case 'lakeIsles': return lakeIsles(u,v,salt,edge,warp,detail);
    case 'abyss': return abyss(u,v,salt,edge,warp,erosion,detail);
  }
}
