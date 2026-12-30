import type { InteriorBatch } from './InteriorBatch';
import type { Furnishing } from './InteriorPlan';

type Batch = InteriorBatch;
const oak=0xa26b45, dark=0x573629, edge=0xc58d56, iron=0x383437, brass=0xe6b369;
const limestone=0xc3afa0, ash=0x716260;

export function lantern(b:Batch,x:number,y:number,z:number,s=1) {
  b.box(x,y,z-.15*s,.14*s,.25*s,.26*s,iron,'plain');
  b.box(x,y,z,.18*s,.31*s,.18*s,0xffecad,'plain');
  for(const k of [-1,1]){
    b.box(x,y+k*.168*s,z,.255*s,.05*s,.25*s,brass,'plain');
    b.box(x+k*.092*s,y,z+.086*s,.022*s,.32*s,.024*s,iron,'plain');
  }
  b.vessel(x,y+.18*s,z,[[0,.155*s],[.122*s,.044*s]],[iron,brass]);
  b.panel(x,y,z+.135*s,1.13*s,1.25*s,'halo');
}

function framed(b:Batch,x:number,y:number,z:number,w:number,h:number,chart=false) {
  b.box(x,y,z,w,h,.082,dark);
  b.panel(x,y,z+.043,w-.07,h-.07,'plain',brass);
  b.panel(x,y,z+.047,w-.12,h-.12,'plain',iron);
  b.panel(x,y,z+.051,w-.16,h-.16,chart?'chart':'portrait');
}

function pottery(b:Batch,x:number,y:number,z:number,color:number,s=1) {
  b.vessel(x,y,z,[[0,.103*s],[.14*s,.15*s],[.23*s,.14*s],[.32*s,.073*s],[.35*s,.086*s]],
    [color,color,color,brass,0x3b2326]);
}

function bed(b:Batch) {
  b.body(0,.31,.55,2.2,.62,1.02);
  for(const k of [-1,1]){
    const h=k<0?1.06:.74;
    b.box(k*1.065,h/2,.55,.1,h,1.04,oak);
    b.box(k*1.065,h+.015,.55,.145,.064,1.08,edge);
    b.box(k*1.065,h*.5,1.06,.15,h,.128,dark);
    b.box(k*1.065,h+.04,1.06,.16,.07,.16,brass,'plain');
  }
  b.box(0,.31,.55,2.13,.25,.98,dark);
  b.box(0,.412,1.045,2.04,.064,.043,edge);
  b.box(0,.544,.55,2.02,.233,.96,0xedd6ae,'plain');
  b.box(-.742,.718,.55,.45,.137,.77,0xffe6bc,'plain');
  b.box(.255,.602,.55,1.47,.186,.97,0x446870,'plain');
  b.top(.255,.698,.55,1.47,.98,'quilt');
  b.panel(.255,.495,1.06,1.47,.41,'quilt',0xe1d4c4,.67);
  b.box(-.46,.699,.55,.105,.041,1,0xd8b27a,'plain');
  framed(b,0,1.94,.085,1.64,.94);
}

function hearth(b:Batch) {
  b.body(0,.83,.384,1.94,1.66,.768);
  b.box(0,.8,.283,1.87,1.59,.48,ash,'stone');
  b.box(0,.088,.52,2.12,.176,.958,0x93776b,'stone');
  for(const k of [-1,1]){
    for(let i=0;i<4;i++)b.box(k*.788,.315+i*.295,.42,.355,.284,.68,i%2?limestone:0xa48b78,'stone');
    b.box(k*.79,1.33,.413,.46,.106,.769,0xdec7ac,'stone');
    b.box(k*.79,.21,.414,.44,.13,.762,0x8a7162,'stone');
  }
  b.box(0,1.46,.42,1.99,.216,.69,limestone,'stone');
  b.box(0,1.615,.447,2.16,.126,.816,dark);
  b.box(0,1.67,.447,2.21,.047,.82,edge);
  b.panel(0,.789,.528,1.23,1.16,'embers');
  for(let i=0;i<3;i++)b.box(0,.236+i*.074,.667+(i%2)*.087,1.07-i*.113,.11,.135,i===1?0x994228:0x512a23);
  for(let i=-2;i<=2;i++)b.box(i*.214,.375,.841,.038,.393,.042,iron,'plain');
  b.box(0,.474,.839,1.19,.039,.057,iron,'plain');
  b.panel(0,.69,.901,2.43,1.84,'halo',0xffbc77);
  b.top(0,.025,1.09,2.52,1.715,'halo',0xe5a472);
  pottery(b,-.79,1.694,.42,0x9b5636,1.24);
  pottery(b,.748,1.694,.448,0x598481,.84);
  framed(b,0,2.158,.079,.76,.768,true);
}

export function bookcase(b:Batch) {
  b.body(0,1.128,.347,2.39,2.256,.648);
  b.box(0,1.106,.296,2.362,2.17,.531,dark);
  b.panel(0,1.398,.566,2.216,1.523,'shelves',0xfff1df,.84);
  b.panel(0,.355,.57,2.226,.566,'panels');
  for(let i=0;i<=4;i++)b.box(0,.638+i*.38,.597,2.285,.054,.135,oak);
  for(let i=-1;i<=1;i++){
    b.box(i*1.127,1.12,.59,.098,2.156,.121,oak);
    b.box(i*1.127,2.11,.596,.144,.102,.15,edge);
  }
  for(const k of [-1,1])b.box(k*.39,1.4,.597,.042,1.522,.092,dark);
  for(const y of [.084,2.187]){
    b.box(0,y,.378,2.455,.135,.726,oak);
    b.box(0,y+.065,.378,2.49,.038,.741,edge);
  }
  for(let k=-1;k<=1;k+=2)for(let i=0;i<2;i++)
    b.box(k*(.454+i*.206),.377,.612,.056,.078,.068,brass,'plain');
}

function desk(b:Batch) {
  b.body(0,.44,.47,2.21,.88,.78);
  b.box(0,.824,.47,2.28,.13,.82,oak);
  b.box(0,.864,.884,2.285,.04,.028,edge);
  for(const k of [-1,1]){
    b.box(k*.93,.399,.49,.174,.77,.636,dark);
    b.box(k*.93,.086,.49,.244,.145,.7,oak);
    b.box(k*.93,.675,.49,.229,.087,.677,brass,'plain');
  }
  b.box(0,.623,.641,1.76,.256,.315,dark);
  for(let i=-1;i<=1;i++){
    b.box(i*.55,.624,.802,.533,.218,.043,oak);
    b.box(i*.55,.621,.835,.105,.039,.035,brass,'plain');
  }
  b.top(-.095,.894,.496,.74,.586,'chart');
  for(let i=0;i<3;i++){
    b.box(.738,.926+i*.082,.479,.414+.03*i,.077,.331,0xffdfb3,'plain');
    b.box(.738,.927+i*.082,.648,.43+.03*i,.077,.028,[0x963d31,0x39656d,0x7b4128][i],'plain');
  }
  b.vessel(-.789,.89,.374,[[0,.14],[.055,.071],[.247,.045],[.27,.117]],[brass,iron,brass]);
  lantern(b,-.789,1.303,.374,.833);
  framed(b,.067,1.918,.079,1.468,1.23,true);
}

function supplies(b:Batch) {
  b.body(0,.47,.489,1.93,.94,.927);
  b.box(-.442,.449,.486,1.044,.871,.817,oak);
  b.panel(-.442,.448,.899,1.036,.869,'panels');
  for(const k of [-1,1]){
    b.box(-.442+k*.477,.449,.912,.072,.865,.066,edge);
    b.box(-.442,.449+k*.387,.913,1.052,.079,.081,edge);
  }
  for(const x of [-.898,.024])for(const y of [.08,.821])b.box(x,y,.974,.049,.05,.043,iron,'plain');
  const x=.559,z=.521;
  b.vessel(x,.015,z,[[0,.341],[.476,.416],[.962,.34]],[oak,oak,edge],'wood');
  for(const y of [.108,.427,.863]){
    const r=y>.31&&y<.7?.43:.375;
    b.vessel(x,y,z,[[0,r],[.079,r],[.08,r-.019]],[iron,brass,oak]);
  }
  pottery(b,-.641,.885,.467,0xab654b,1.17);
  pottery(b,-.236,.885,.54,0x789e9c,.81);
  b.box(0,1.806,.251,1.717,.088,.419,dark);
  for(const k of [-1,1])b.box(k*.627,1.653,.179,.1,.251,.214,oak);
  for(let i=-1;i<=1;i++)pottery(b,i*.435,1.85,.228,i?0x87574a:0xcba868,1.12-.23*i);
}

export function homeWall(b:Batch,kind:Furnishing,h:number,whole:boolean) {
  b.box(0,.125,.071,4,.25,.129,dark);
  b.box(0,.251,.088,4,.053,.174,edge);
  b.box(0,h-.19,.145,4,.292,.278,dark);
  b.box(0,h-.352,.132,4,.055,.252,oak);
  b.box(1.795,(h-.217)/2,.125,.253,h-.217,.24,oak);
  for(const y of [.34,h-.515])b.box(1.795,y,.147,.29,.097,.294,iron,'plain');
  if(kind==='lamp'){
    b.panel(0,1.614,.038,.881,1.823,'drape');
    b.box(0,2.562,.072,1.025,.067,.109,brass,'plain');
    lantern(b,1.171,1.904,.227,1.32);
  }else if(kind==='picture'){
    framed(b,0,1.783,.065,2.002,1.283);
  }else if(whole){
    b.top(0,.014,.51,3.45,1.97,'shade');
    b.panel(0,.632,.018,3.56,2.137,'shade');
    if(kind==='bed')bed(b);
    if(kind==='bookcase')bookcase(b);
    if(kind==='hearth')hearth(b);
    if(kind==='desk')desk(b);
    if(kind==='supplies')supplies(b);
  }
}
