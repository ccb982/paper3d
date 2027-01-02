import type { ChunkData } from '../ChunkGenerator';
import { InteriorBatch } from './InteriorBatch';

import type { InteriorTile } from './InteriorPlan';
import { homeWall, lantern, bookcase } from './InteriorFurniture';

const dark=0x433235, red=0x932e3d, stone=0xaa9783, gold=0xe7b661, ivory=0xdcc9ae;

function standard(b:InteriorBatch,y:number,w:number,h:number,blue=false) {
  const bottom=y-h/2,top=y+h/2;
  b.box(0,top+.064,.194,w+.41,.087,.093,gold,'plain');
  for(const k of [-1,1]){
    b.box(k*(w/2+.198),top+.064,.194,.158,.152,.152,dark,'plain');
    b.box(k*w*.385,top,.149,.121,.186,.086,gold,'plain');
  }
  b.panel(0,y,.186,w,h,blue?'drape':'standard',0xffffff,.66);
  b.box(0,bottom,.19,w,.048,.048,gold,'plain');
  for(let i=-4;i<=4;i++){
    const len=(5-Math.abs(i))*.031;
    b.panel(w*i/9,bottom-len/2,.183,w/10,len,'plain',gold);
  }
}

/** 两段收分柱脚和叠涩柱头。所有柱身都落在墙边，不挡门中心。 */
function pier(b:InteriorBatch,x:number,h:number) {
  b.box(x,h/2,.286,.528,h,.56,stone,'stone');
  b.box(x,h/2,.586,.348,h-.58,.09,ivory,'stone');
  b.box(x,h/2,.642,.108,h-.94,.053,dark,'stone');
  for(const [y,w,d,height,tint] of [
    [.221,.877,.882,.442,dark],[.546,.768,.761,.218,stone],[.687,.801,.81,.076,gold],
    [h-.91,.697,.695,.137,gold],[h-.688,.751,.763,.317,ivory],
    [h-.399,1.021,.883,.292,stone],[h-.147,1.203,.977,.256,dark],
  ])b.box(x,y,d/2,w,height,d,tint,'stone');
  lantern(b,x,2.178,.884,1.63);
}

function throne(b:InteriorBatch) {
  b.body(0,1.35,.571,1.781,2.7,1.088);
  b.box(0,.081,.566,2.354,.162,1.112,dark,'stone');
  b.box(0,.18,.556,2.226,.041,1.071,gold,'plain');
  b.box(0,.423,.578,1.628,.487,.887,0x623728);
  b.box(0,.721,.584,1.477,.181,.936,red,'plain');
  b.box(0,1.676,.198,1.721,2.516,.336,dark);
  b.panel(0,1.819,.371,1.455,2.127,'standard');
  for(const k of [-1,1]){
    b.box(.812*k,1.666,.304,.193,2.921,.33,0x814a2a);
    b.box(.812*k,3.162,.303,.224,.22,.351,gold,'plain');
    b.box(.812*k,.702,.913,.194,1.02,.252,dark);
    b.box(.812*k,1.228,.661,.243,.16,.85,gold,'plain');
    b.box(.812*k,.302,.913,.254,.11,.324,gold,'plain');
  }
  for(let i=0;i<3;i++)b.box(0,2.94+i*.144,.24,1.581-i*.452,.147,.343,i===1?dark:gold,'plain');
}

function keep(b:InteriorBatch,t:InteriorTile,floorIntact:boolean) {
  const {col,row,height:h,x,z,floor}=t;
  const {back,upper}=t.hallAxes!;
  const handedness = upper===(back+1)%4 ? 1 : -1;
  if(!col && floorIntact){
    b.frame(x,floor,z,back);
    b.top(0,.023,0,3.23,4,'runner');
    for(const k of [-1,1])b.top(k*1.632,.021,0,.031,4,'plain',gold);
  }
  if(row===0){
    b.frame(x,floor,z,back,2);
    // 贴在楼梯的竖直立面上。净高依次为 6、8、10 米，避开坡道边缘。
    const trim=col<0?4.16:col>0?8.08:6.058;
    b.box(0,.274,.113,4,.54,.223,dark,'stone');
    b.box(0,.563,.147,4,.076,.281,gold,'plain');
    b.box(0,trim,.156,4,.19,.312,stone,'stone');
    if(floorIntact)b.top(0,.018,.643,3.59,2.14,'shade');
    if(col===0) {
      if(floorIntact)throne(b);
      standard(b,4.671,2.42,2.21);
    }else{
      if(floorIntact)bookcase(b);
      standard(b,col<0?3.205:5.132,2.016,col<0?1.387:4.864,true);
    }
    if(!col)for(const k of [-1,1])lantern(b,k*1.598,1.962,.357,1.73);
  }
  if(col>0 || (col<0 && row===2)){
    b.frame(x,floor,z,col>0?upper:(upper+2)%4,2);
    b.box(0,.241,.151,4,.472,.294,dark,'stone');
    b.box(0,.52,.178,4,.114,.345,ivory,'stone');
    standard(b,6.421,1.988,6.751,row===1);
    pier(b,(row===2?col*1.317:-1.433)*handedness,h);
  }
}

function passage(b:InteriorBatch,t:InteriorTile) {
  for(const {face} of t.walls){
    const h=t.height;
    b.frame(t.x,t.floor,t.z,face,2);
    if(t.kind==='entry'){
      for(const k of [-1,1]){
        b.box(k*1.79,h/2,.156,.342,h,.298,0x694635);
        for(const y of [.191,h-.52])b.box(k*1.79,y,.18,.368,.161,.346,0x423637,'plain');
      }
      b.box(0,h-.192,.157,4,.357,.312,0x744632);
      lantern(b,0,1.949,.294,1.24);
    }else if(t.kind==='gate'){
      standard(b,3.18,1.92,3.268);
      pier(b,1.33,h);
    }else if(h>3.25){
      // 栏旗离台阶至少两米，不在行走斜面上放柱脚或箱子。
      const len=Math.min(h-2.7,5.831);
      standard(b,h-.54-len/2,1.747,len,true);
      lantern(b,1.36,Math.min(2.67,h-.46),.26,1.32);
    }
  }
}

/** 地板被挖穿时隐去该格落地物与对应实体，墙面构件保留。 */
function intact(cd:ChunkData,t:InteriorTile) {
  for(let z=t.z-2;z<t.z+2;z++)for(let x=t.x-2;x<t.x+2;x++){
    if(cd.levels[z*60+x]>=2)return false;
  }
  return true;
}

/** 梁、灯和天花板同生共灭。直接挂在砖顶下，击穿一格只移除这一格的吊件。 */
export function assembleCeiling(cd:ChunkData) {
  const b=new InteriorBatch();
  for(const t of cd.building?.tiles??[]){
    if(!Number.isFinite(cd.caveCap?.[t.index]))continue;
    const hall=t.kind==='hall';
    if(!hall && t.kind!=='home' && t.kind!=='entry')continue;
    b.frame(t.x,t.floor+t.height,t.z,t.hallAxes?.back??0);
    const depth=hall ? .33 : .147;
    const wood=hall?0x4f4540:0x815238;
    b.box(0,-depth/2,-1.91,4,depth,.18,wood);
    b.box(-1.91,-depth/2,0,.18,depth,4,wood);
    if(t.kind==='entry'||t.col||t.row!==(hall?1:0))continue;
    b.box(0,-.084,0,.662,.168,.662,dark);
    b.box(0,-.177,0,.451,.048,.451,gold,'plain');
    if(!hall){
      b.box(0,-.268,0,.057,.151,.057,dark,'plain');
      b.vessel(0,-.563,0,[[0,.163],[.192,.228],[.265,.106]],[0xffe1a1,gold,dark]);
      b.box(0,-.581,0,.311,.044,.311,gold,'plain');
    }else{
      // 八角吊灯，中心净高超过七米；不向楼梯或上层露台伸出。
      b.box(0,-1.911,0,.104,3.56,.104,dark,'plain');
      b.vessel(0,-3.984,0,[[0,.39],[.191,1.262],[.397,1.262],[.434,1.29]],
        [gold,dark,gold,0x7d5839]);
      b.box(0,-4.01,0,.52,.125,.52,gold,'plain');
      for(let i=0;i<8;i++){
        const x=Math.cos(i*Math.PI/4)*1.277,z=Math.sin(i*Math.PI/4)*1.277;
        b.box(x,-3.687,z,.237,.164,.237,gold,'plain');
        b.box(x,-3.421,z,.166,.394,.166,0xffe7a7,'plain');
        b.box(x,-3.21,z,.213,.064,.213,dark,'plain');
      }
    }
  }
  return b;
}

export function assembleInterior(cd:ChunkData) {
  const b=new InteriorBatch();
  for(const t of cd.building?.tiles??[]){
    const whole=intact(cd,t);
    if(t.kind==='home'){
      if(!t.row && !t.col && whole){
        b.frame(t.x,t.floor,t.z);
        b.top(0,.021,0,2.912,2.912,t.style%2?'carpet':'inlay');
      }
      for(const wall of t.walls){
        b.frame(t.x,t.floor,t.z,wall.face,2);
        homeWall(b,wall.furnishing!,t.height,whole);
      }
    }else if(t.kind==='hall')keep(b,t,whole);
    else passage(b,t);
  }
  return b;
}
