import type { ChunkData } from '../ChunkGenerator';
import {isRegion,type RegionName} from '../RegionStyle';
import {InteriorBatch} from './InteriorBatch';
import type {Facade} from './InteriorPlan';

const soot=0x252832,brass=0xc69752,lamp=0xffdc8c,slate=0x3b505c,iron=0x49545c;
const kits: Record<RegionName, [number,number,number,number]> = {
  // Base plinth, eave, metal trim, glazing.
  victoria:[0x4c4243,0x31424d,0xd1b28a,0xffcf82],
  rim:[0x604735,0xa04d2e,0xe1bd72,0x9eb8a6],
  columbia:[0x34465c,0xdce4df,0x507da1,0x94f1fe],
  siesta:[0x352f3a,0x993e32,0xd19e76,0xff9951],
  kjerag:[0x52536a,0xcddfee,0x844543,0xffda83],
  leithanien:[0x463852,0x6d4260,0xd0a85a,0xf0bfef],
  iberia:[0x4a453f,0x42595d,0xd1b487,0xb6c8be],
  aegir:[0x193e55,0xe0eeea,0x56899a,0x70e5d9],
};

function clock(b:InteriorBatch,y:number) {
  b.disc(0,y,.22,1.53,soot,24);
  b.disc(0,y,.24,1.36,brass,24);
  b.disc(0,y,.26,1.22,0xffdf99,24);
  for(let i=0;i<12;i++){
    const x=Math.sin(i*Math.PI/6),z=Math.cos(i*Math.PI/6);
    b.strip(x*.91,y+z*.91,x*1.17,y+z*1.17,.28,i%3?.06:.13,soot);
  }
  b.strip(-.68,y+.32,0,y,.30,.12,soot);
  b.strip(0,y,.48,y+.87,.31,.08,soot);
  b.disc(0,y,.32,.12,soot);
}

// The voussoirs span all three bays, so draw them once on the centre bay.
// All projections stay above the original 5.5 m clear opening.
function gatehouse(b:InteriorBatch,start:number,h:number) {
  for(const side of [-1,1]){
    b.box(5.81*side,start+1.98,.19,.38,3.96,.48,soot,'stone');
    b.box(5.81*side,h-.52,.27,.65,.52,.65,0xa59077,'stone');
    b.box(5.81*side,start+.44,.31,.65,.42,.7,0xbaa692,'stone');
    for(let i=0;i<7;i++){
      const angle=(i+.04)*.186, end=(i+.965)*.186;
      const x=(v:number)=>side*(5.53-2.87*Math.sin(v));
      const y=(v:number)=>start+.21+1.83*Math.cos(v);
      b.strip(x(angle),y(angle),x(end),y(end),.405,.33,i%2?0xb39c7e:0xc5b095);
    }
    b.strip(1.31*side,h-1.03,4.85*side,h-.65,.282,.085,brass);
    b.box(2.34*side,h-.17,.14,.25,.95,.31,soot,'plain');
    b.vessel(side*2.34,h+.18,.14,[[0,.2],[.25,.2],[.86,0]],[brass,slate]);
    b.panel(2.48*side,start+1.39,.126,.61,1.93,'standard',0xdab28f);
    b.panel(1.96*side,start+1.41,.145,.16,2.76,'plain',0xbba184);
  }
  b.box(0,h-.19,.16,4.96,.28,.44,slate,'stone');
  b.box(0,h-.42,.16,4.83,.1,.42,brass,'plain');
  clock(b,(h+start)/2);
}

function sash(b:InteriorBatch,y:number,tint:number,arch:boolean){
  if(arch){
    b.disc(0,y+.41,.061,.86,soot);
    b.disc(0,y+.41,.068,.68,tint);
  }
  b.panel(0,y,.073,1.72,1.95,'plain',soot);
  b.panel(0,y,.081,1.36,1.63,'plain',tint,.36);
  b.panel(0,y+.07,.096,.09,arch?2.18:1.74,'plain',soot);
  b.panel(0,y+.39,.099,1.52,.1,'plain',soot);
  b.box(0,y-1,.12,1.97,.16,.32,iron,'stone');
}

// Each bay belongs to the solid tile behind it. No geometry crosses the
// horizontal opening of a gate or the walkable surface of a wall walk.
function facade(b:InteriorBatch,f:Facade,key:RegionName){
  const [foot,roof,trim,glass]=kits[key];
  const h=f.top-f.bottom;
  const start=f.opening===undefined?0:f.opening-f.bottom;
  const tall=key==='victoria'&&h>=9;
  const gap=f.opening!==undefined;
  if(!gap)b.box(0,.34,.047,4,.68,.18,foot,'stone');
  b.box(0,h-.26,.09,4,.42,.28,roof,'stone');
  b.panel(0,h-.54,.168,4,.11,'plain',trim);
  if(gap){
    b.box(0,start+.14,.14,4,.28,.36,foot,'stone');
    b.panel(0,start+.24,.333,3.95,.08,'plain',trim);
    if(tall && f.middle){
      if(start===5.5)gatehouse(b,start,h);
      else clock(b,(h+start)/2);
    }
    else if(h-start>1.75){
      b.panel(0,start+.92,.11,1.46,.91,'plain',foot);
      b.panel(0,start+.92,.118,1.16,.62,'inlay',trim);
    }
    if(key==='kjerag'||key==='rim'||key==='iberia')b.awning(start+.69,.85,.33,roof);
    return;
  }
  if(tall){
    // Outer towers are punctuated by arched casements, arrow loops and
    // iron string courses. Only the keep's four 20 m turrets have finials.
    b.box(0,2.72,.065,4,.26,.24,trim,'stone');
    b.panel(0,2.45,.086,4,.27,'plain',foot);
    b.panel(-1.68,h*.5,.116,.32,h-.68,'stone',foot);
    if(f.top===20||f.top===13||f.top===15){
      sash(b,h-2.65,glass,true);
      b.panel(0,h-6.23,.084,1.16,3.44,'standard',0xe8ba9c);
      b.box(0,h-4.5,.121,1.47,.12,.19,brass,'plain');
      for(const side of [-1,1])b.strip(side*.87,h-2.02,0,h-.95,.139,.15,trim);
      if(f.corner){
        b.box(1.65,h*.5,.119,.45,h-.25,.48,foot,'stone');
        for(let rise=1;rise<h;rise+=3)b.box(1.65,rise,.16,.58,.25,.55,trim,'stone');
      }
      if(f.top===20){
        b.vessel(0,h-.25,0,[[0,.54],[.42,.54],[.54,.43],[2.68,.10],[2.83,.15],[3.28,0]],
          [soot,brass,slate,brass,brass]);
        b.box(0,h-4.03,.15,4,.2,.36,brass,'plain');
      }
    }else{
      b.panel(0,h-2.53,.055,.52,2.16,'stone',trim);
      b.panel(0,h-2.53,.071,.26,1.84,'plain',soot);
      b.panel(0,h-2.61,.08,.13,1.38,'plain',0x161720);
    }
    return;
  }
  const y=Math.min(h-2.02,2.34);
  switch(key){
    case 'victoria':
      sash(b,y,glass,true);
      b.box(-1.62,h/2,.09,.22,h,.21,soot,'plain');
      for(const yy of [1,h-.9])b.box(-1.62,yy,.1,.3,.21,.28,brass,'plain');
      if(f.corner)b.box(-1.62,h+.47,.03,.38,1.22,.36,foot,'stone');
      break;
    case 'rim':
      b.awning(h-.28,.71,.31,roof);
      for(const s of [-1,1]){
        b.box(s*1.72,h*.5,.08,.23,h,.24,foot);
        b.strip(s*1.74,.64,0,h-.65,.13,.21,trim);
      }
      b.panel(0,y,.145,1.54,1.17,'plain',foot);
      for(let i=-2;i<3;i++)b.panel(0,y+i*.21,.166,1.32,.117,'plain',glass);
      break;
    case 'columbia':
      b.box(-1.71,h/2,.08,.49,h,.28,roof,'plain');
      b.panel(.18,y,.054,3.24,1.53,'plain',foot);
      b.panel(.18,y+.42,.07,3.24,.19,'plain',glass);
      for(let i=0;i<6;i++)b.panel(-1.16+i*.28,y-.18,.076,.15,.64,'plain',trim);
      if(f.corner)b.box(-1.71,h+.43,.02,.38,1.23,.36,trim,'plain');
      break;
    case 'siesta':
      b.panel(0,y,.046,2.65,2.18,'stone',foot);
      for(let i=-2;i<=2;i++)b.panel(i*.46,y,.06,.22,1.45-Math.abs(i)*.23,'plain',glass,.21);
      for(const s of [-1,1])b.strip(s*1.85,h-.69,0,h-1.34,.098,.22,trim);
      if(f.corner)b.vessel(-1.64,h-.4,.06,[[0,.34],[1.72,.26],[1.82,.36],[2,.35]], [soot,roof,trim]);
      break;
    case 'kjerag':
      b.awning(h,.86,.43,roof);
      b.box(0,h-.64,.12,4,.26,.32,trim);
      for(const s of [-1,1]){
        b.box(s*1.65,h/2-.21,.1,.3,h-.42,.27,0x573c35);
        b.strip(s*1.66,h-1.75,s*.72,h-.76,.15,.19,0x613c31);
      }
      sash(b,y,glass,false);
      break;
    case 'leithanien':
      for(let i=-2;i<=2;i++){
        const len=h-1.23-Math.abs(i)*.53;
        b.box(i*.51,.7+len/2,.097,.3,len,.21,trim,'plain');
        b.panel(i*.51,len+.44,.22,.22,.28,'plain',foot);
      }
      b.disc(0,y,.24,.74,foot);
      b.disc(0,y,.26,.52,glass);
      if(f.corner)b.vessel(-1.54,h-.12,0,[[0,.4],[.43,.45],[.84,.28],[2.5,0]],[trim,roof,trim]);
      break;
    case 'iberia':
      sash(b,y,glass,true);
      for(const s of [-1,1]){
        b.panel(s*1.16,y,.086,.64,1.9,'wood',roof);
        b.panel(s*1.16,y+.58,.096,.58,.1,'plain',trim);
      }
      b.awning(h-.24,.63,.33,roof);
      if(f.corner)b.box(-1.73,h/2,.07,.31,h,.3,trim,'stone');
      break;
    case 'aegir':
      b.panel(0,y,.065,4,1.08,'plain',foot);
      b.panel(0,y-.06,.082,4,.18,'plain',glass);
      b.disc(0,y,.094,1.21,roof);
      b.disc(0,y,.12,.96,foot);
      b.disc(0,y,.142,.72,glass);
      b.disc(0,y,.155,.49,trim);
      if(f.corner)b.vessel(1.42,h-.12,0,[[0,.48],[.51,.32],[1.95,.05]],[roof,glass]);
      break;
  }
}

function gallery(b:InteriorBatch,part:string,hopper=false){
  if(part==='ore')return;
  if(part==='rail'||part==='timber'||part==='survey'){
    for(const z of [-1.5,-.5,.5,1.5])b.top(0,.039,z,2.18,.23,'wood',0x604332);
    for(const x of [-.77,.77])b.box(x,.056,0,.113,.069,3.98,0x85888a,'plain');
    if(hopper){
      for(const s of [-1,1])for(const v of [-.89,.89]){
        b.box(s*.77,.262,v,.19,.396,.44,iron,'plain');
        b.box(s*.864,.26,v,.078,.181,.185,brass,'plain');
      }
      b.box(0,.469,0,1.91,.236,2.77,iron,'plain');
      b.wedge(0,.58,0,1.51,.91,2.12,2.04,2.586,0,0,0xab4d2d,'stone');
      b.box(0,1.42,0,2.18,.18,2.69,iron,'plain');
      for(const s of [-1,1])b.box(s*.976,1.271,0,.088,.153,2.49,0xe29d3a,'plain');
      for(let j=0;j<10;j++)b.wedge(.652*Math.sin(j*2.7),1.51,.801*Math.cos(j*2.7),.674,.23+j%3*.159,.613,.27,.39,
        -.066,.041,j%3===0?0x865039:0x503b34,'stone');
    }
    if(part==='rail')return;
    for(const s of [-1,1]){
      b.box(4.98*s,2.39,0,.37,4.8,.48,0x72513a);
      b.strip(4.96*s,3,3.31*s,4.63,.26,.29,brass);
      b.box(4.94*s,1.58,0,.45,.23,.58,iron,'plain');
    }
    b.box(0,4.67,0,10.54,.38,.48,0x745039);
    b.box(0,4.32,0,1.32,.22,.38,lamp,'plain');
    b.panel(0,4.22,.29,3.25,1.53,'halo',lamp);
  }
  b.arrow(0,.105,0,0xffecb5);
}

export function assembleArchitecture(cd:ChunkData){
  const group=cd.groupKey,plan=cd.building;
  const b=new InteriorBatch(new Map<number,[number,number,number]>([
    [brass,[.37,.39,0]],[iron,[.47,.32,0]],[lamp,[.41,.07,1.12]],[0xffdf99,[.51,.08,.46]],
    ...Object.values(kits).map(([, , ,glass]):[number,[number,number,number]]=>[glass,[.33,.08,.76]]),
  ]));
  if(!plan)return b;
  if(isRegion(group))for(const f of plan.facades??[]){
    if(f.opening!==undefined && !Number.isFinite(cd.caveCap?.[f.index]))continue;
    b.frame(f.index%15*4+2,f.bottom,Math.floor(f.index/15)*4+2,(f.face+2)%4,-2);
    facade(b,f,group);
  }
  for(const s of plan.shafts??[]){
    b.frame(s.index%15*4+2,s.y,Math.floor(s.index/15)*4+2,s.dx<0?1:s.dx>0?3:s.dz<0?2:0);
    gallery(b,s.part,s.hopper);
  }
  return b;
}
