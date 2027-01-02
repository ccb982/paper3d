import * as THREE from 'three';
import {COURT,pithead,recitalCourt,SHEAVE_Y} from './RegionalLandmarks';
import { InteriorBatch } from './InteriorBatch';
import type { DeviceKind, RegionalSite } from '../RegionalSites';

// The same finishes follow the outdoor sun/moon on all buildings and
// fixtures. Powered lenses are isolated from diffuse stone, metal and wood.
const steel=0x44515c,alloy=0x87949f,gold=0xc3975c,rust=0xa65d3d,blue=0x8cd4e2,light=0xffd58e,coal=0x353340;
const white=0xdde4e4,red=0x8d403c,wood=0x80533b,iron=0x303945,brass=0x916538;
const orange=0xff7329,fire=0xffb747,teal=0x66e4d7,ion=0x8ee3ff,violet=0xdeacfa,mint=0xb8dedb;
const finishes=new Map<number,[number,number,number]>([
  [steel,[.47,.28,0]],[alloy,[.34,.38,0]],[iron,[.58,.27,0]],[gold,[.35,.35,0]],[brass,[.48,.34,0]],
  [white,[.39,.07,0]],[blue,[.29,.08,.25]],[teal,[.21,.07,.84]],[ion,[.25,.08,1.08]],
  [light,[.42,.04,.76]],[orange,[.32,.08,1.43]],[fire,[.43,.04,1.45]],[violet,[.28,.07,.83]],
]);
const batch=()=>new InteriorBatch(finishes);

function lantern(b:InteriorBatch,y:number,tint:number) {
  b.vessel(0,y,0,[[0,.49],[.08,.54],[.21,.41],[.29,.38],[1.01,.38],[1.1,.45],[1.16,.55],[1.27,.52],[1.47,.13],[1.68,.05]],
    [steel,gold,iron,tint,brass,gold,steel,0x397074,brass]);
  for(let i=0;i<8;i++){
    const a=i*Math.PI/4;
    b.box(.38*Math.sin(a),y+.67,.38*Math.cos(a),.043,.79,.043,iron,'plain');
  }
}

function shelter(b:InteriorBatch,key:DeviceKind) {
  const alpine=key==='kjerag',port=key==='iberia',victorian=key==='victoria';
  const trim=alpine?red:port?0x416360:victorian?0x694339:wood;
  const tile=alpine?0xbbcfdf:port?0x517678:victorian?0x364856:0x99583d;
  for(const s of [-1,1]){
    for(const z of [-1.28,1.28]){
      const x=s*1.62;
      b.top(x,.018,z,1.17,1.16,'shade');
      b.wedge(x,0,z,.54,.45,.52,.41,.41,0,0,0x5b6162,'stone');
      b.box(x,.51,z,.47,.15,.48,alloy,'stone');
      b.box(x,2.16,z,.236,3.25,.24,trim);
      for(const h of [.63,.85,3.15,3.59])b.box(x,h,z,.29,.084,.294,h===3.15?gold:iron,'plain');
      b.box(x,3.65,z,.43,.17,.39,trim);
      b.beam([x,2.87,z],[s*.84,3.78,z],.147,.15,trim,'wood');
      b.beam([x,2.89,z],[x,3.75,z*.47],.13,.14,trim,'wood');
    }
    b.box(0,3.82,1.28*s,3.88,.29,.31,trim);
    b.box(1.61*s,3.86,0,.24,.24,3.74,trim);
    if(!port&&!victorian){
      // Split overhang, rafters and a timber fascia under the snow load.
      const fall=alpine?1.06:.61;
      b.frame(0,0,0,s===1?0:2);
      const peak=4.03+fall;
      for(const r of [-1.9,-.89,0,.89,1.9])b.beam([r,peak-.16,0],[r,3.88,1.99],.14,.13,trim,'wood');
      b.awning(peak,2.03,fall,tile);
      b.box(0,3.9,2.03,4.18,.16,.17,trim);
      b.box(0,3.84,2.03,4.2,.045,.19,alpine?brass:iron,'plain');
      if(alpine){
        b.awning(peak+.12,2.08,fall,0xe2ebef);
        for(let j=0;j<7;j++){
          const u=-1.69+.55*j;
          b.wedge(u,3.99,2.018,.54,.19,.21,.51,.17,.03,.04,0xdce7ed);
          if(j===1||j===2||j===5)b.wedge(u,3.59+.083*(j%3),2.09,.015,.45-.083*(j%3),.015,.103,.11,.016,0,0x99bdcf);
        }
      }else{
        for(const r of [-1.67,-.77,.48,1.57])b.beam([r,peak+.014,0],[r,4.04,2.04],.039,.05,0xb6724d);
      }
    }
  }
  b.frame(0,0,0);
  if(port){
    // Salt-worn stone lantern tower with a projecting octagonal gallery.
    b.vessel(0,3.75,0,[[0,2.31],[.18,2.32],[.35,2.14],[.69,1.29],[.75,1.25],[1.54,1.04],[1.68,1.03],[2.32,.86],[2.45,1.1],[2.59,1.11]],
      [iron,0x76847d,tile,gold,0xe1d6bd,brass,0x9d463b,steel,gold]);
    for(let i=0;i<8;i++){
      const p=(j:number):[number,number,number]=>[1.04*Math.sin(j*Math.PI/4),6.73,1.04*Math.cos(j*Math.PI/4)];
      const [x,,z]=p(i);b.box(x,6.52,z,.051,.46,.051,iron,'plain');
      b.beam(p(i),p(i+1),.05,.05,iron);
    }
    lantern(b,6.34,light);
  }else if(alpine){
    b.box(0,5.13,0,4.23,.21,.31,trim);
    b.box(0,5.27,0,4.27,.12,.43,white,'plain');
    for(const side of [-1,1]){
      b.beam([side*1.6,3.69,1.51],[0,3.33,1.54],.025,.025,brass);
      for(let j=0;j<3;j++){
        const u=side*(.226+j*.433);
        b.panel(u,3.21+j*.086,1.54,.31,j%2?.32:.42,'plain',
          (side<0?[0x416272,0xd8c59a,red]:[red,0xc29659,0x48737d])[j]);
      }
      b.vessel(side*1.52,2.43,1.28,[[0,.15],[.08,.22],[.67,.18],[.77,.22],[.94,.04]],[iron,light,brass,steel]);
    }
    b.vessel(0,4.95,0,[[0,.3],[.52,.26],[.59,.31],[.82,.24],[.9,.37],[.98,.31],[1.07,.15]],
      [steel,alloy,iron,iron,brass,steel]);
  }else if(victorian){
    b.vessel(0,3.69,0,[[0,2.51],[.18,2.5],[.27,2.39],[.73,1.37],[.94,1.23],[1.14,1.19],[2.9,.19],[3.05,.26],[3.18,.14],[3.75,.019]],
      [iron,brass,tile,iron,0x795146,0x3d5668,gold,brass,gold]);
    for(let j=0;j<8;j++){
      const x=Math.sin(j*Math.PI/4),z=Math.cos(j*Math.PI/4);
      b.beam([x*1.19,4.83,z*1.19],[x*.194,6.61,z*.194],.06,.05,iron);
    }
    b.panel(1.15,3.09,1.48,.62,1.26,'standard');
  }else{
    b.box(0,4.64,0,4.23,.16,.24,iron,'plain');
    b.box(-1.61,3.16,-1.28,.09,3.17,.08,steel,'plain');
    b.box(-1.61,4.68,-1.28,.45,.13,.53,alloy,'plain');
    b.vessel(-1.61,4.75,-1.28,[[0,.14],[.28,.1],[.32,.13]],[light,iron]);
    b.box(1.24,.49,-.99,.77,.91,.84,wood);
    b.box(1.24,.91,-.99,.84,.11,.94,brass,'plain');
    b.box(1.24,.52,-.541,.69,.39,.035,0x55616c,'plain');
  }
}

// The chassis and moving parts use a shared atlas. Lamps/uncovered seams
// occupy one optional batch so a culled particle never hides the machine state.
export function deviceBatches(t:RegionalSite){
  const a=batch(),m=batch(),glow=batch(),k=t.kind;
  const ring=k==='leithanien'?batch():undefined;
  if(!t.bankPost&&(k==='kjerag'||k==='iberia'||k==='victoria'||k==='rim'))shelter(a,k);
  if(k!=='leithanien'&&k!=='aegir'&&k!=='siesta'&&k!=='winch'&&k!=='cart'&&k!=='pithead'){
    const size=t.bankPost?.63:1;
    a.top(0,.024,0,3.39*size,3.31*size,'shade');
    a.vessel(0,0,0,[[0,1.07*size],[.122,1.06*size],[.19,.99*size],[.23,.87*size],[.29,.82*size]],
      [iron,alloy,steel,k==='kjerag'?0x6d6258:brass,iron]);
  }
  switch(k){
    case 'pithead':pithead(a,m,glow,!!t.crossRail);break;
    case 'survey':case 'rim':
      for(let i=0;i<3;i++){
        const x=.76*Math.sin(i*2*Math.PI/3),z=.76*Math.cos(i*2*Math.PI/3);
        a.beam([x,.24,z],[x*.24,1.55,z*.24],.138,.147,0xd0984e);
        a.beam([x,.24,z],[x*.78,.63,z*.78],.184,.18,steel);
        a.box(x,.34,z,.231,.18,.29,iron,'plain');
      }
      a.vessel(0,.26,0,[[0,.13],[.24,.21],[.43,.17],[.98,.17],[1.11,.37],[1.29,.37]],[brass,iron,alloy,steel,gold]);
      m.vessel(0,1.54,0,[[0,.47],[.16,.47],[.21,.43],[.47,.38],[.51,.28],[.56,.11]],[iron,gold,rust,steel,brass]);
      m.box(0,1.81,.186,.26,.23,1.44,steel,'plain');
      m.box(0,1.81,-.49,.38,.33,.28,rust,'plain');
      m.disc(0,1.81,.918,.126,light);
      m.ribbon(-.23,.46,0,1.07,2.01,.093,.073,light);
      m.ribbon(.23,.46,0,1.07,2.01,.093,.073,light);
      break;
    case 'victoria':
      a.box(0,3.11,0,.13,1.34,.13,steel,'plain');
      a.box(0,2.82,0,1.72,.28,.33,wood);
      for(const s of [-1,1]){
        a.box(.71*s,3.22,0,.107,.91,.14,iron,'plain');
        a.box(.71*s,2.83,0,.16,.36,.38,brass,'plain');
        a.disc(.71*s,2.82,.201,.08,gold);
      }
      // Bell pivots at the yoke. The clapper, flared lip and crown swing together.
      m.vessel(0,-1.54,0,[[0,.82],[.11,.82],[.18,.76],[.21,.72],[.31,.62],[.52,.54],[.89,.45],[1.14,.44],[1.24,.39],[1.33,.16],[1.52,.105]],
        [brass,gold,iron,gold,brass,0xb8884e,gold,brass,gold,steel]);
      m.vessel(0,-1.89,0,[[0,.13],[.16,.208],[.28,.097],[.62,.064]],[iron,brass,steel]);
      a.vessel(1.36,.02,0,[[0,.24],[.13,.24],[.21,.19],[.33,.21]],[iron,steel,alloy,iron]);
      a.box(0,.28,0,.19,.17,.93,iron,'plain');
      break;
    case 'kjerag':
      a.vessel(0,.25,0,[[0,.64],[.17,.65],[.22,.55],[.38,.58],[1.04,.53],[1.12,.64],[1.22,.64],[1.45,.22],[3.78,.18]],
        [iron,brass,rust,iron,rust,gold,coal,steel]);
      for(const h of [1.76,2.03,3.4])a.vessel(0,h,0,[[0,.201],[.076,.213]],[brass]);
      glow.vessel(0,.633,0,[[0,.594],[.64,.55]],[fire]);
      for(let j=0;j<8;j++){
        const x=.572*Math.sin(j*Math.PI/4),z=.572*Math.cos(j*Math.PI/4);
        a.box(x,.957,z,.083,.76,.083,rust,'plain');
      }
      a.panel(0,.908,.604,.48,.43,'plain',iron);
      for(let j=0;j<3;j++)glow.panel(0,.798+.109*j,.617,.338,.058,'plain',orange);
      glow.top(0,.037,0,3.69,3.57,'halo',0xffb65e);
      // Separate plates with a shared frost cap; low residual ice on the sill
      // remains after the six-second melt, clear of the former collider.
      for(let i=0;i<6;i++){
        const h=[1.28,1.71,1.59,1.94,1.66,1.39][i],z=-1.154+i*.46,shift=i%2?.06:-.05;
        m.wedge(-1.39,.038,z,.28,h,.5,.19,.40,shift,shift, i%3===1?0x8fbcca:0x9dcddd);
        m.wedge(-1.39+shift,h+.027,z+shift,.209,.13,.408,.145,.33,-.02,.03,0xdcecf3);
        a.wedge(-1.39,0,z,.42,.155+.05*(i%3),.52,.32,.39,0,.02,0x89afc7);
      }
      break;
    case 'columbia':
      a.wedge(0,.24,0,1.44,.46,1.09,1.13,.88,0,0,iron);
      a.box(0,1.18,0,.93,1.04,.72,steel,'plain');
      a.wedge(0,1.55,0,1.56,.45,1.02,1.33,.93,0,-.03,white);
      a.box(0,1.811,.488,1.26,.187,.089,iron,'plain');
      a.box(0,1.81,.54,.76,.069,.023,ion,'plain');
      a.box(0,2.013,-.023,.91,.032,.55,steel,'plain');
      for(let j=-2;j<=2;j++)a.top(j*.157,2.034,0,.064,.363,'plain',iron);
      for(const s of [-1,1]){
        const x=s*.97;
        a.box(.51*s,1.10,-.01,.148,.84,.79,white,'plain');
        a.panel(s*.269,1.22,.377,.19,.426,'plain',s<0?0xe1ac5b:blue);
        a.top(x,.027,4.61,1.32,8.23,'shade');
        a.box(x,.045,4.63,.831,.09,7.72,0x606e79,'plain');
        a.box(x,.093,4.63,.52,.026,7.46,0x354554,'plain');
        for(const rail of [-.316,.316]){
          a.box(x+rail,.116,4.63,.082,.09,7.48,alloy,'plain');
          a.top(x+rail,.166,4.63,.025,7.35,'plain',white);
        }
        for(let i=0;i<4;i++){
          const v=1.68+i*1.84;
          a.box(x+.415*s,.11,v,.18,.143,.43,white,'plain');
          a.top(x+.412*s,.187,v,.11,.261,'plain',0x52758b);
        }
        a.wedge(x,.05,8.48,.99,.32,.53,.81,.37,0,.04,steel);
        a.box(x,.275,8.297,.66,.091,.06,0xe0984c,'plain');
      }
      for(let i=0;i<4;i++)glow.top(.0,.179,1.68+i*1.84,.084,1.46,'plain',ion);
      m.wedge(0,.17,0,1.05,.42,1.37,.92,1.26,0,.04,iron);
      m.wedge(0,.59,0,1.07,.49,1.32,.81,.98,0,-.055,white);
      m.box(0,.59,.0,1.09,.121,1.35,0xe6a34a,'plain');
      m.box(0,1.074,-.06,.36,.037,.75,steel,'plain');
      m.box(0,.487,.676,.51,.064,.03,ion,'plain');
      break;
    case 'siesta':{
      a.top(0,.016,0,4.17,3.85,'shade');
      // Abandoned observation collar, broken sampling frame and fallen slag.
      a.vessel(0,.01,0,[[0,1.26],[.18,1.21],[.26,1.11],[.37,.99],[.38,.83]],
        [0x46434b,steel,brass,0x453b38,0x241e23]);
      for(const side of [-1,1]){
        const x=side*1.18;
        a.wedge(x,0,0,.43,.69,1.36,.3,1.12,0,.03,0x5a5050,'stone');
        a.box(x,.71,0,.32,.101,1.19,alloy,'plain');
        a.box(x,.42,0,.46,.22,.34,0xbd6432,'plain');
        for(const z of [-.41,.41])a.vessel(x,.75,z,[[0,.093],[.076,.08]],[iron]);
      }
      a.box(.86,.93,-.91,.18,1.87,.21,steel,'plain');
      a.beam([.86,1.55,-.91],[.15,1.93,-.91],.087,.095,brass);
      a.box(.55,1.97,-.91,1.03,.15,.26,alloy,'plain');
      a.box(.142,1.76,-.91,.29,.33,.32,rust,'plain');
      a.disc(.142,1.76,-.736,.094,light);
      m.vessel(0,.28,0,[[0,.94],[.35,.88],[.44,.81],[.69,.68],[.76,.61]],
        [0x3c343e,orange,0x51414a,0x443c43,coal],'stone');
      for(let j=0;j<7;j++){
        const x=.49*Math.cos(j*2.41),z=.46*Math.sin(j*2.41),h=.19+.071*(j%3);
        m.wedge(x,.926,z,.61,h,.57,.41,.32,-.083,.07,j%2?0x4d4752:0x403c49,'stone');
      }
      m.ribbon(-.63,-.18,.25,.22,1.273,.042,.067,orange);
      // A single uneven fracture branches into capillaries and cool flakes.
      // Five equal batches are revealed with the actual pressure wave.
      const path=[.04,-.19,.07,.31,-.11,-.07,-.31,.09,-.02,.27,.11,-.19,.18,.23,-.08,.03];
      for(let i=0;i<15;i++){
        const x=path[i],u=path[i+1],z=.31+.48*i,v=z+.49;
        const w=.21+.091*Math.sin(i*3.75),s=i%2?1:-1;
        a.ribbon(x,z,u,v,.037,w*1.67,.29,0x544647);
        a.ribbon(x,z,u,v,.043,w*.89,.15,0x362f35);
        a.ribbon(u,v,u+.53*s,v+.32,.04,.071,.006,0x514246);
        if(i%3!==2)a.wedge(u+.31*s,.009,v+.14,.25,.073+.04*(i%2),.29,.138,.22,.04,.055,i%2?0x50464b:0x615051,'stone');
        glow.ribbon(x,z,u,v,.052,w*.77,.119,orange);
        glow.ribbon(u,v,u+.49*s,v+.28,.054,.043,.008,orange);
        glow.ribbon(x,z,u,v,.057,w*.33,.042,fire);
      }
      break;
    }
    case 'leithanien':
      a.top(0,.013,-.54,5.29,3.39,'shade');
      a.wedge(0,.03,-.89,3.75,.52,1.46,3.39,1.27,0,.014,0x4d3948);
      a.box(0,.57,-.89,3.62,.107,1.37,brass,'plain');
      a.box(0,.69,-.89,3.48,.152,1.19,0x654054);
      for(let i=-4;i<=4;i++){
        const x=i*.331,h=2.27+(4-Math.abs(i))*.431+i*.155;
        a.vessel(x,.72,-.94,[[0,.136],[.37,.144],[.54,.11],[.76,.132],[h-.47,.132],[h-.39,.159],[h-.091,.139],[h,.17]],
          [brass,steel,gold,0xb78950,brass,gold,gold,0x514135]);
        a.panel(x,1.68,-.801,.149,.11,'plain',0x493942);
        a.panel(x,1.748,-.799,.17,.036,'plain',0xe2c99c);
      }
      for(const s of [-1,1]){
        a.wedge(s*1.63,.33,-.89,.43,1.51,.91,.32,.48,0,-.08,0x513553);
        a.vessel(s*1.63,1.84,-.97,[[0,.25],[.1,.24],[.23,.16],[.41,.113],[.71,.02]],[brass,gold,0x684e75,gold]);
        a.beam([1.61*s,1.43,-.52],[.52*s,1.09,-.52],.116,.108,gold);
        a.wedge(s*.88,0,.76,1.46,.14,1.79,1.36,1.68,0,-.04,0x423440);
        a.box(s*.88,.16,.754,1.25,.099,1.6,s>0?0x94769f:0xd2bb8d,'plain');
        a.top(s*.88,.213,.424,.38,s>0?1.17:.51,'plain',coal);
        a.top(s*.88,.214,1.357,.84,.059,'plain',s>0?violet:light);
        a.ribbon(1.18*s,1.46,1.46*s,1.87,.091,.119,.14,gold);
        glow.top(s*1.18,.132,0,.088,1.22,'plain',s<0?light:violet);
      }
      recitalCourt(a,ring!);
      m.disc(0,1.32,-.392,.414,brass);
      m.disc(0,1.32,-.358,.352,coal);
      m.disc(0,1.32,-.336,.251,violet);
      for(const s of [-1,1])for(const j of [-1,1])m.strip(.28*s,1.32,0,1.32+j*.432,-.313,.059,gold);
      break;
    case 'iberia':
      a.vessel(0,.26,0,[[0,.42],[.21,.38],[.28,.31],[.91,.24],[1.02,.29],[1.12,.42]],
        [steel,brass,0x356060,alloy,gold]);
      lantern(a,1.36,0xb9945b);
      m.vessel(0,1.66,0,[[0,.392],[.704,.392]],[fire]);
      m.box(0,1.98,.62,.19,.09,.87,gold,'plain');
      m.arrow(0,2.09,1.07,light);
      // Use low, slim chevrons instead of an opaque road across the water.
      for(let l=3;l<t.reach;l+=4)for(const s of [-1,1])m.ribbon(s*.435,l-.23,0,l+.184,.178,.081,.095,light);
      break;
    case 'aegir':
      a.top(0,.016,0,4.63,3.81,'shade');
      a.vessel(0,0,0,[[0,1.61],[.111,1.69],[.19,1.57],[.27,1.43],[.28,1.26]],
        [0x234853,0x549195,white,alloy,0x254954]);
      for(const s of [-1,1]){
        const x=1.37*s;
        a.vessel(x,.12,0,[[0,.44],[.29,.39],[.38,.33],[.48,.34]],[steel,alloy,white]);
        a.wedge(x,.52,0,.41,2.24,.91,.19,.43,s*.31,-.53,0x376275);
        a.wedge(x+s*.093,.61,.195,.39,1.89,.48,.16,.32,s*.21,-.52,white);
        a.wedge(x+s*.31,2.734,-.53,.192,.56,.43,.042,.11,s*.051,-.29,mint);
        a.beam([x-s*.202,.6,.314],[x+s*.17,2.61,-.356],.049,.08,teal);
        a.box(x,.386,.299,.341,.078,.096,teal,'plain');
      }
      m.vessel(0,.29,0,[[0,1.17],[.056,1.2],[.091,1.15],[.109,1.06]],
        [steel,teal,0x478185,0x27666e]);
      m.vessel(0,.404,0,[[0,.38],[.068,.31],[.124,.17]],[alloy,blue,teal]);
      for(const s of [-1,1])m.ribbon(s*.29,.57,0,.98,.422,.062,.081,teal);
      glow.vessel(0,.524,0,[[0,.148],[.112,.074]],[teal]);
      break;
    case 'cart':
      for(const x of [-.74,.74])a.box(x,.055,1.49,.12,.11,6.8,0x868888,'plain');
      m.box(0,.76,0,1.84,.96,2.24,rust,'stone');
      m.box(0,1.21,0,2,.17,2.38,steel,'plain');
      m.top(0,1.31,0,1.68,2.09,'plain',coal);
      for(const x of [-.78,.78])for(const z of [-.78,.78])m.box(x,.25,z,.26,.48,.44,steel,'plain');
      break;
    case 'winch':
      for(const s of [-1,1])a.box(s*1.85,2.43,0,.26,4.86,.5,wood);
      a.box(0,4.53,0,4,.56,.48,rust,'plain');
      for(let j=-4;j<=4;j++)m.box(j*.38,1.63,0,.19,3.26,.16,steel,'plain');
      for(const y of [.18,2.97])m.box(0,y,0,3.56,.24,.3,gold,'plain');
      break;
    case 'fan':
      a.box(0,1.72,0,3.15,3.4,.57,steel,'plain');
      a.disc(0,1.8,.32,1.42,coal);
      for(let j=0;j<6;j++){
        const d=j*Math.PI/3;
        m.strip(0,0,Math.cos(d)*1.24,Math.sin(d)*1.24,.39,.34,0x89adb1);
      }
      m.disc(0,0,.41,.32,gold);break;
  }
  return {base:a,mover:m,glow,ring};
}

export function buildFixture(t:RegionalSite){
  const {base,mover,glow,ring}=deviceBatches(t);
  const root=base.finish('regional-'+t.kind)??new THREE.Group();
  const part=mover.finish('moving-part')!;
  const heat=glow.finish('heat');
  if(heat){heat.visible=false;root.add(heat);}
  const sigil=ring?.finish('recital-stave');
  if(sigil){sigil.position.set(0,.134,COURT);root.add(sigil);}
  if(t.kind==='pithead'&&heat){heat.visible=true;heat.position.y=SHEAVE_Y;}
  if(t.kind==='victoria')part.position.y=2.82;
  root.add(part);
  root.rotation.y=Math.atan2(t.dx,t.dz);
  // Each section of the fracture has the same number of ribbon indices.
  const exposeFault=t.kind!=='siesta'||!heat?undefined:(sections:number)=>{
    for(const mesh of heat.children)if(mesh instanceof THREE.Mesh){
      const geo=mesh.geometry;
      if(geo.index)geo.setDrawRange(0,geo.index.count*sections/5);
    }
  };
  return {root,part,heat,exposeFault,sigil};
}
export function releaseFixture(root:THREE.Group){
  root.removeFromParent();
  root.traverse(o=>{if(o instanceof THREE.Mesh)o.geometry.dispose();});
}
