import type { Cell } from './WorldLandforms';

/** Local grid in the same rotated frame as the cave. A tile can only contain
 * one tunnel floor. Keep switchbacks separated by untouched solid rock. */
export type MinePart = 'timber'|'survey'|'cart'|'winch'|'fan'|'ore'|'rail';
export interface MineDetail {part:MinePart; dx:number; dz:number; hopper?:boolean}
interface Section {y:number; detail?:MineDetail; vault?:number}
const index=(u:number,v:number)=>(v+32)*64+u+32;
const gallery=new Map<number,Section>();
function put(u:number,v:number,y:number,detail?:MineDetail,vault?:number) {
  gallery.set(index(u,v),{y,detail,vault});
}
function station(u:number,v:number,part:MinePart,dx:number,dz:number) {
  const section=gallery.get(index(u,v));
  if (!section) throw Error('矿井设备离开巷道');
  section.detail={part,dx,dz};
}

// Flat landings at turns keep both sides of the 12 m passage level.
// Only the three straight descents lose 12 m each (24 x 0.5 m).
const stops=[
  [12,-12,-6],[12,-20,-6],[-12,-20,-18],[-18,-20,-18],[-18,-25,-18],
  [6,-25,-30],[10,-25,-30],[22,-25,-36],[22,-23,-36],[22,-11,-42],[22,0,-42],
];
for(let k=1;k<stops.length;k++){
  const [x,z,h]=stops[k-1], [toX,toZ,toH]=stops[k];
  const dx=Math.sign(toX-x),dz=Math.sign(toZ-z),n=Math.abs(toX-x)+Math.abs(toZ-z);
  for(let i=0;i<=n;i++){
    const u=x+dx*i,v=z+dz*i,y=h+(toH-h)*i/n;
    for(let side=-1;side<=1;side++){
      const a=u+side*dz,b=v-side*dx;
      if(side && gallery.get(index(a,b))?.detail)continue;
      put(a,b,y,side?undefined:{part:i%4===2?'timber':'rail',dx:-dx,dz:-dz});
    }
  }
}
// A winding alcove beside the -30 m platform, independent from the main road.
for(let u=6;u<=10;u++)put(u,-23,-30);
for(let u=7;u<=9;u++)gallery.delete(index(u,-24));
// Two ways around a rock pillar in the working face.
for(let v=-6;v<=5;v++)for(let u=17;u<=25;u++){
  if(((u-21)/4.4)**2+(v/5.8)**2>1)continue;
  if(Math.abs(u-21)<=1&&Math.abs(v)<=1){gallery.delete(index(u,v));continue;}
  put(u,v,-42,undefined,9);
}
station(12,-17,'survey',0,1);
station(-14,-21,'cart',-1,0);
station(6,-24,'winch',0,1);
station(23,-4,'fan',0,-1);
station(18,1,'ore',1,0);
station(23,3,'ore',-1,0);

export function mineCell(u:number,v:number,original:Cell):Cell{
  if(u< -19||u>25||v< -26||v>5)return original;
  const s=gallery.get(index(u,v));
  if(!s)return original;
  // The spur only starts inside the east chamber. Preserve every natural
  // floor, existing chest site and pre-existing roof height at that junction.
  if(original.surface==='caveFloor'){
    if(s.y===-6&&s.detail?.part==='survey')return {...original,mine:s.detail};
    return original;
  }
  const cap=original.height;
  return {height:s.y,surface:'caveFloor',cap,ceiling:s.y+(s.vault??5),mine:s.detail};
}
