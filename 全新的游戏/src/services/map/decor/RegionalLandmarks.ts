import {COURT} from '../RegionalSites';
export {COURT};
import type {InteriorBatch} from './InteriorBatch';

// Shared metal, lamp and enamel entries in the outdoor finish palette.
const iron=0x303945,steel=0x44515c,alloy=0x87949f,gold=0xc3975c,brass=0x916538;
const violet=0xdeacfa,light=0xffd58e,amethyst=0x875ab8,plum=0x372640,ivory=0xd7c1aa;
export const HOIST_Z=4.28,SHEAVE_Y=6.57;
const pi=Math.PI;
function crystal(b:InteriorBatch,x:number,y:number,z:number,r:number,h:number){
  b.vessel(x,y,z,[[0,.003],[h*.33,r],[h*.39,r*.93],[h*.57,r*.86],[h,.001]],
    [amethyst,light,0xbd87de,violet]);
}

// The court is a single instrument. Four tuning forks hold a gemstone each,
// the rising notes in the inner stave trace the rhythm of the two pedals.
export function recitalCourt(a:InteriorBatch,ring:InteriorBatch){
  a.frame(0,0,COURT);
  a.annulus(.022,0,3.54,plum);
  a.annulus(.029,3.396,3.49,gold);
  a.annulus(.032,3.18,3.342,0x806477);
  a.annulus(.034,3.12,3.17,light);
  a.annulus(.031,0,2.944,0x50405f);
  a.annulus(.041,2.77,2.906,brass);
  a.annulus(.052,2.814,2.855,ivory);
  // Large segments of quiet, worn stone rather than a repeating ground stamp.
  for(let i=0;i<12;i++){
    const th=i*pi/6;
    a.annulus(.044,1.31,2.728,i%3===0?0x65506c:0x5c4969,th+.016,th+pi/6-.016,6);
    a.annulus(.049,3.228,3.318,i%3===0?light:gold,th-.184,th+.184,5);
    const x=Math.sin(th),z=Math.cos(th);
    a.ribbon(x*3.03,z*3.03,x*3.35,z*3.35,.055,.174,.017,i%3===0?violet:ivory);
    if(i%2!==0)continue;
    // Six pointed leaves, like the tracery of an arched recital hall.
    for(const s of [-1,1]){
      const u=x*1.72+s*.63*z,v=z*1.72-s*.63*x;
      a.ribbon(x*1.05,z*1.05,u,v,.061,.044,.061,gold);
      a.ribbon(u,v,x*2.7,z*2.7,.062,.061,.014,ivory);
      const tx=x*1.76+s*.31*z,tz=z*1.76-s*.31*x;
      a.ribbon(x*1.42,z*1.42,tx,tz,.077,.022,.044,amethyst);
      a.ribbon(tx,tz,x*2.47,z*2.47,.077,.044,.016,gold);
    }
    a.ribbon(x*1.68,z*1.68,x*2.12,z*2.12,.071,.113,.015,violet);
  }
  a.annulus(.059,0,1.396,plum);
  a.annulus(.072,1.24,1.306,gold);
  a.annulus(.082,1.153,1.191,light);
  a.annulus(.068,0,1.03,0x826b84);
  for(const s of [-1,1]){
    for(const d of [-1,1]){
      a.ribbon(.618*s,0,0,.99*d,.088,.089,.034,light);
      a.ribbon(.33*s,0,0,.54*d,.09,.063,.029,violet);
    }
    a.ribbon(.19*s,0,0,.41,.098,.28,.015,ivory);
    a.ribbon(.19*s,0,0,-.41,.098,.28,.015,ivory);
    for(const front of [-1,1]){
      const x=s*2.93,z=front*1.73,h=front<0?1.49:.89;
      a.top(x,.069,z,1.16,1.16,'shade');
      a.vessel(x,.035,z,[[0,.422],[.167,.381],[.227,.294],[.331,.273],[h*.71,.157],[h*.71+.059,.19]],
        [plum,gold,brass,0x503959,light]);
      for(const wing of [-1,1]){
        a.beam([x+.12*wing,.34,z],[x+.355*wing,h+.37,z],.085,.102,gold);
        a.wedge(x+.34*wing,h+.28,z,.117,.37,.141,.02,.02,.034*wing,0,ivory);
      }
      crystal(a,x,h*.71+.16,z,.178,.72);
    }
  }
  a.frame(0,0,0);
  // Rotation is local to the array centre, independent of the four map headings.
  for(let j=0;j<3;j++){
    const q=j*pi*2/3;
    ring.annulus(0,1.468,1.501,light,q+.31,q+1.82,19);
    ring.annulus(.014,1.514,1.548,violet,q+.58,q+1.84,16);
    const x=Math.sin(q),z=Math.cos(q);
    crystal(ring,1.49*x,-.015,1.49*z,.091,.268);
    ring.ribbon(x*1.32,z*1.32,x*1.72,z*1.72,.016,.196,.01,light);
  }
}

// A-frames, triangulated cantilever and dual ropes span the measured drop.
// The rope batch is scaled from its upper attachment as the loaded skip rises.
export function pithead(a:InteriorBatch,skip:InteriorBatch,rope:InteriorBatch,crossRail:boolean){
  const red=0xb34b2c,primer=0x793624,ochre=0xeaa43e,black=0x282731;
  const z=HOIST_Z;
  a.top(0,.026,0,4.2,3.98,'shade');
  for(const s of [-1,1]){
    if(crossRail)a.box(0,.06,.77*s,4,.069,.113,alloy,'plain');
    else a.box(.77*s,.06,-1.23,.113,.069,1.52,alloy,'plain');
    for(const v of [-1.34,1.26]){
      a.wedge(s*1.443,-.066,v,.871,.55,.918,.637,.681,0,0,0x746459,'stone');
      a.box(s*1.443,.55,v,.723,.158,.679,steel,'plain');
      a.beam([s*1.443,.54,v],[s*.96,6.69,.13],.32,.36,red);
      a.beam([s*1.405,.68,v],[s*1.34,1.47,v*.84],.371,.384,iron);
      a.beam([s*1.358,1.22,v*.88],[s*1.345,1.44,v*.84],.39,.403,ochre);
    }
    for(let i=0;i<3;i++){
      const y=.88+i*1.63,x=(1.433-i*.131)*s,v=1.19-.305*i;
      a.beam([x,y,v],[x,y,-v],.165,.196,primer);
      for(const d of [-1,1])a.beam([x,y,v*d],[x-.13*s,y+1.62,-(v-.31)*d],.113,.116,steel);
    }
    a.beam([1.37*s,1.43,-1.11],[-1.02*s,5.69,-.32],.143,.136,steel);
    a.beam([s*.936,6.88,-1.29],[s*.936,6.88,z+.27],.252,.28,red);
    a.beam([s*.936,5.94,-1.29],[s*.936,5.94,z+.27],.243,.27,red);
    for(let j=0;j<7;j++){
      const u=-1.24+j*.821;
      a.beam([s*.935,j%2?6.86:5.95,u],[s*.935,j%2?5.95:6.86,u+.818],.14,.136,ochre);
    }
    a.beam([s*1.14,4.19,.55],[s*.935,5.98,2.77],.193,.187,primer);
    a.beam([s*.56,6.83,z],[s*.78,8.52,-.09],.063,.066,iron);
    a.beam([s*.78,8.52,-.09],[s*1.42,.66,-1.38],.073,.076,steel);
    a.beam([s*.84,6.84,.93],[s*.78,8.52,-.09],.191,.206,red);
    a.box(.78*s,7.58,-.09,.192,1.84,.21,primer,'plain');
    a.box(s*.93,6.44,z+.11,.311,1.27,.303,steel,'plain');
    a.box(.94*s,5.76,z,.15,.248,.17,light,'plain');
    const x=s*.511;
    a.vessel(x,6.18,z,[[0,.28],[.1,.313],[.637,.304],[.69,.271]],[iron,ochre,steel]);
    rope.box(x,-.5,z,.047,1,.047,black,'plain');
    // Hoist shoes and diagonal bridle stay connected throughout the stroke.
    skip.beam([s*.513,1.69,z],[s*.893,.98,z],.086,.092,iron);
    skip.box(s*.513,1.65,z,.134,.214,.131,gold,'plain');
  }
  for(const v of [0,1.95,z]){
    a.box(0,6.82,v,2.06,.22,.21,primer,'plain');
    if(v!==z)a.box(0,5.97,v,2.11,.187,.219,steel,'plain');
  }
  a.box(0,8.51,-.08,1.95,.258,.33,ochre,'plain');
  a.box(0,8.79,-.08,.24,.31,.255,light,'plain');
  a.box(0,5.94,-1.2,2.55,1.87,1.17,iron,'plain');
  a.box(0,6.27,-1.25,2.632,.693,1.23,red,'plain');
  a.box(0,5.62,-1.26,2.631,.391,1.23,alloy,'plain');
  a.box(0,.76,-.55,2.53,1.14,1.94,iron,'plain');
  a.box(0,1.21,-.57,2.67,.31,1.976,red,'plain');
  for(let i=-3;i<=3;i++)a.strip(i*.323-.127,.576,i*.323+.166,1.011,.437,.151,ochre);
  a.box(0,1.58,-.832,1.98,.49,.931,steel,'plain');
  for(let i=-4;i<=4;i++)a.box(i*.19,1.609,-.356,.084,.331,.089,black,'plain');
  skip.wedge(0,0,z,1.39,1.023,1.04,1.94,1.51,0,0,red,'stone');
  for(const h of [.172,.91])skip.box(0,h,z,1.64+h*.417,.164,1.22+h*.403,iron,'plain');
  skip.box(0,.75,z,1.88,.149,1.44,ochre,'plain');
  for(let j=0;j<8;j++){
    const u=.61*Math.sin(j*2.479),v=.492*Math.cos(j*2.479);
    skip.wedge(u,.967,z+v,.62,.27+.17*(j%3),.52,.23,.157,-.079,.066,
      [0x55403a,0x9c5e36,0x503934,0x483a39][j%4],'stone');
  }
}
