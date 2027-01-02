import type {Landform} from './WorldLandforms';
import type {Hsl} from './TerrainPalette';

// Keep tile ids, navigation, damage, water and save keys independent of art.
export const regionNames = ['rim','columbia','siesta','kjerag','leithanien','iberia','aegir','victoria'] as const;
export type RegionName = typeof regionNames[number];
export const regionLabels = ['雷姆必拓 · 勘探荒野','哥伦比亚 · 重力试验场','汐斯塔 · 黑曜石断层','谢拉格 · 圣山驿路',
  '莱塔尼亚 · 乐庭石林','伊比利亚 · 旧港河谷','阿戈尔 · 湖心观测站','维多利亚 · 雾都城堡'];
const regions:Record<Landform,RegionName>={gorge:'rim',dunes:'rim',cave:'rim',karst:'leithanien',ruins:'victoria',
  impact:'siesta',abyss:'siesta',mesa:'columbia',river:'iberia',lakeIsles:'aegir',massif:'kjerag'};
export function regionFor(kind:Landform,wet=false):RegionName{return wet?'iberia':regions[kind];}
export function isRegion(key:string):key is RegionName{return (regionNames as readonly string[]).includes(key);}

function hsl(hex:number):Hsl{
  const r=(hex>>>16)/255,g=(hex>>8&255)/255,b=(hex&255)/255;
  const hi=Math.max(r,g,b),lo=Math.min(r,g,b),l=(hi+lo)/2,d=hi-lo;
  if(!d)return {h:0,s:0,l};
  const h=hi===r?(g-b)/d:hi===g?(b-r)/d+2:(r-g)/d+4;
  return {h:((h+6)%6)/6,s:d/(1-Math.abs(2*l-1)),l};
}
// One coherent palette per landscape, shared by coarse vertices, worker bakes and shader tables.
// Columns: gravel, rock, moss, paving, turf, timber, trail, strata, wall, masonry.
const ids=[11,13,15,16,17,18,19,20,21,24];
const rows:Record<RegionName,number[]>={
  rim:[0x947958,0x815444,0x68774f,0x947e69,0x6c8150,0x7e5335,0xab8457,0x995e42,0x776958,0x84634e],
  columbia:[0x6e808b,0x415361,0x758991,0x9aadb2,0x8d9fa6,0x6a777e,0x718693,0x435665,0x9eafb4,0x657a89],
  siesta:[0x695b59,0x393742,0x5c4c4e,0x897573,0x695753,0x705042,0x7d6d65,0x484049,0x635659,0x514049],
  kjerag:[0x9dafc2,0x526781,0x748c99,0x8193a9,0xb1c3d5,0x725145,0x96afc5,0x566981,0x70809a,0x607188],
  leithanien:[0xb09a80,0x544961,0x747155,0xc9b99e,0x908b6c,0x855539,0xa9947e,0x6d5b70,0x716377,0x534558],
  iberia:[0x817c6e,0x545c5e,0x596a54,0x897661,0x697659,0x684c39,0x968972,0x68665c,0x786e62,0x695a50],
  aegir:[0xa5bfbd,0x2c4e59,0x477676,0xc2cec5,0x558780,0x799e9b,0x91aea8,0x365969,0x75a0ad,0x386475],
  victoria:[0x786d63,0x544e4b,0x586452,0x706e70,0x5c664a,0x734b35,0x887862,0x6e5b53,0x515b65,0x6c4540],
};
const colors=new Map<RegionName,Map<number,Hsl>>();
for(const key of regionNames)colors.set(key,new Map(ids.map((id,i)=>[id,hsl(rows[key][i])])));
function extra(key:RegionName,id:number,value:number){colors.get(key)!.set(id,hsl(value));}
extra('rim',22,0x796251);extra('rim',23,0x845842);
extra('iberia',12,0x626a5b);extra('aegir',12,0x597876);
extra('kjerag',10,0x84a4bd);extra('kjerag',14,0xa0bdd1);
extra('kjerag',12,0x8fa5b7);extra('rim',12,0x66583e);extra('columbia',12,0x647781);
export function regionColor(region:RegionName,id:number){return colors.get(region)?.get(id);}
