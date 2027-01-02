import {clusterAndGenerateTexturesV2} from '../../utils/colorCompressor';
import {packMultiFrameToBinary,type FrameExportData} from '../../utils/multiFrameExport';
import {quantizeH,quantizeS,quantizeL,packRGB565} from '../../core/ftxCore';
import type {SharedBaseColor} from '../../stores/useAppStore';

/** Relay material master, authored inside the texture/effect editor. The atlas
 * uses 16 painted material families; RGB surface atlas stores relief, roughness,
 * metalness. Both share the editor's native base-color/residual FTX encoding. */
export const RELAY_ATLAS_SIZE=2048;
export const RELAY_TILE_SIZE=512;
export const RELAY_MATERIALS=['alloy','gunmetal','copper','torn-alloy','carved-stone','fractured-stone','engraved-gold','crystal','glazed-roof','lacquered-wood','masonry','jade','weathered-wood','broken-roof','indicator','plain'] as const;
// All authored paths use a 256-unit drafting canvas, sampled at 512px per surface.
const T=256;
function canvas(){const c=document.createElement('canvas');c.width=c.height=RELAY_ATLAS_SIZE;return c;}
const rgba=(v:number,a=1)=>'rgba('+v+','+v+','+v+','+a+')';
const byte=(v:number)=>Math.round(255*Math.max(0,Math.min(1,v)));
// Non-color channels are linear data, not sRGB.
const packed=(h:number,r:number,m:number)=>'rgb('+byte(h)+','+byte(r)+','+byte(m)+')';

type Layer={color:CanvasRenderingContext2D;relief:CanvasRenderingContext2D;rough:number;metal:number};
function line(ctx:CanvasRenderingContext2D,pts:number[][],color:string,width=1){
 ctx.strokeStyle=color;ctx.lineWidth=width;ctx.lineJoin='round';ctx.lineCap='round';ctx.beginPath();ctx.moveTo(pts[0][0],pts[0][1]);for(const p of pts.slice(1))ctx.lineTo(p[0],p[1]);ctx.stroke();
}
function stroke(a:Layer,pts:number[][],width=2,c=110,height=.34){
 line(a.color,pts,rgba(c),width);line(a.relief,pts,packed(height,a.rough,a.metal),width);
}
function rect(a:Layer,x:number,y:number,w:number,h:number,c:number,depth=.52){
 a.color.fillStyle=rgba(c);a.color.fillRect(x,y,w,h);a.relief.fillStyle=packed(depth,a.rough,a.metal);a.relief.fillRect(x,y,w,h);
}
function round(a:Layer,x:number,y:number,r:number,c:number,depth=.66){
 for(const [ctx,color] of [[a.color,rgba(c)],[a.relief,packed(depth,a.rough,a.metal)]] as const){ctx.fillStyle=color;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();}
}
function frame(a:Layer,inset=18){
 stroke(a,[[inset,inset],[T-inset,inset],[T-inset,T-inset],[inset,T-inset],[inset,inset]],3,126,.32);
 stroke(a,[[inset+4,T-inset-4],[inset+4,inset+4],[T-inset-4,inset+4]],2,250,.64);
 for(const x of [inset+8,T-inset-8])for(const y of [inset+8,T-inset-8]){round(a,x,y,6,145,.35);round(a,x,y,4,232,.68);stroke(a,[[x-2,y],[x+2,y]],1,95,.34);}
}
function crack(a:Layer,pts:number[][]){
 stroke(a,pts,5,164,.38);stroke(a,pts,2,78,.22);
 const o=pts[Math.floor(pts.length/2)];stroke(a,[o,[o[0]+20,o[1]-12],[o[0]+39,o[1]-9]],2,110,.29);
}
function base(a:Layer,top:number,bottom:number){
 const g=a.color.createLinearGradient(0,0,T,T);g.addColorStop(0,rgba(top));g.addColorStop(.48,rgba(Math.round((top+bottom)/2)));g.addColorStop(1,rgba(bottom));a.color.fillStyle=g;a.color.fillRect(0,0,T,T);
 a.relief.fillStyle=packed(.5,a.rough,a.metal);a.relief.fillRect(0,0,T,T);
}
function masonry(a:Layer,broken=false){
 for(let row=-1;row<5;row++)for(let col=-1;col<4;col++){
   const x=col*98+(row%2?49:0),y=row*65;
   rect(a,x+2,y+2,94,61,205+((row*7+col*11+77)%23),.55);
   stroke(a,[[x+4,y+61],[x+4,y+4],[x+94,y+4]],2,239,.62);
   stroke(a,[[x+4,y+63],[x+96,y+63],[x+96,y+4]],2,140,.34);
 }
 if(broken){crack(a,[[4,20],[70,77],[64,117],[125,148],[143,224],[200,256]]);crack(a,[[256,50],[203,68],[180,111],[126,148]]);}
}
function armor(a:Layer,dark=false,broken=false){
 frame(a,13);
 rect(a,35,30,186,145,dark?198:237,.55);
 stroke(a,[[35,175],[35,30],[221,30]],3,248,.67);
 stroke(a,[[35,175],[221,175],[221,30]],3,125,.29);
 rect(a,44,192,168,27,dark?151:193,.36);
 for(let i=0;i<8;i++)rect(a,49+i*20,198,12,14,98,.25);
 for(let i=0;i<3;i++)stroke(a,[[43,55+i*7],[105,55+i*7]],1.5,184,.42);
 for(let i=0;i<4;i++)rect(a,185+i*7,54,3,19,165,.4);
 // Fine silk-screened fabrication marks; stay inside the frame, not random grain.
 a.color.fillStyle=rgba(dark?126:143);a.color.font='bold 8px monospace';a.color.fillText('RELAY / 07',45,48);
 a.color.font='7px monospace';a.color.fillText('SERVICE MODULE',45,160);
 for(let j=0;j<5;j++)stroke(a,[[45+j*7,166],[48+j*7,166]],1,160,.43);
 stroke(a,[[44,135],[55,146],[75,146]],1.2,165,.43);
 for(const x of [42,212])for(const y of [112,168]){round(a,x,y,2.4,137,.32);round(a,x,y,1.25,246,.56);}

 if(broken){crack(a,[[0,21],[61,52],[78,115],[136,131],[160,191],[232,237]]);rect(a,40,31,48,12,164,.27);}
}
function engraved(a:Layer,kind:'gold'|'stone'){
 frame(a,10);
 for(const x of [16,240])for(let y=28;y<235;y+=12){round(a,x,y,1.2,175,.40);}
 for(let j=0;j<4;j++){
   const y=44+j*49;stroke(a,[[26,y],[58,y],[70,y-15],[82,y],[110,y]],3,155,.28);
   stroke(a,[[146,y],[174,y],[186,y-15],[198,y],[230,y]],3,155,.28);
   stroke(a,[[70,y+6],[80,y+15],[70,y+24],[60,y+15],[70,y+6]],2,245,.65);
   stroke(a,[[186,y+6],[196,y+15],[186,y+24],[176,y+15],[186,y+6]],2,245,.65);
 }
 stroke(a,[[128,27],[154,88],[128,128],[102,88],[128,27]],5,kind==='gold'?247:172,.72);
 stroke(a,[[128,128],[154,168],[128,229],[102,168],[128,128]],5,kind==='gold'?247:172,.72);
 for(const y of [88,168]){
   stroke(a,[[128,y-18],[140,y],[128,y+18],[116,y],[128,y-18]],1.6,250,.64);
   for(const x of [94,162])round(a,x,y,1.8,160,.30);
 }

}
function wood(a:Layer,broken=false){
 // Broad lacquered grain with engraved fine strokes, no stochastic noise.
 for(let j=0;j<24;j++){
  const x=8+j*10, bend=(j%4-1.5)*3;
  line(a.color,[[x,0],[x+bend,43],[x-bend,103],[x+bend,167],[x,256]],rgba(203+(j%4)*9,.52),.8);
 }
 for(let i=0;i<9;i++){const x=i*32;stroke(a,[[x,0],[x+4,61],[x-5,110],[x+6,171],[x,256]],1.4,220-(i%3)*12,.47);}
 frame(a,15);for(let y of [57,199]){rect(a,22,y-4,212,8,157,.33);stroke(a,[[22,y-4],[234,y-4]],2,242,.61);}
 if(broken){crack(a,[[20,0],[59,48],[56,91],[100,152],[112,180],[157,255]]);}
}
function roof(a:Layer,broken=false){
 for(let row=-1;row<6;row++)for(let col=-1;col<5;col++){
   const x=col*64+(row%2?32:0),y=row*46;
   const g=a.color.createLinearGradient(x,y,x+60,y);g.addColorStop(0,rgba(155));g.addColorStop(.45,rgba(239));g.addColorStop(1,rgba(186));a.color.fillStyle=g;a.color.fillRect(x+2,y+2,60,42);
   a.relief.fillStyle=packed(.54,a.rough,a.metal);a.relief.fillRect(x+2,y+2,60,42);
   stroke(a,[[x+2,y+43],[x+62,y+43]],2.5,125,.25);
   stroke(a,[[x+5,y+4],[x+59,y+4]],2,245,.66);
   line(a.color,[[x+14,y+9],[x+14,y+35]],rgba(220,.56),1);
   line(a.color,[[x+48,y+9],[x+48,y+35]],rgba(184,.45),1);

 }
 if(broken)crack(a,[[19,0],[84,40],[73,87],[140,133],[148,196],[211,256]]);
}
function crystal(a:Layer){
 const facets=[[[0,0],[128,0],[80,120]],[[128,0],[256,0],[176,106]],[[0,0],[80,120],[0,256]],[[80,120],[176,106],[128,256],[0,256]],[[176,106],[256,0],[256,256],[128,256]]];
 facets.forEach((p,i)=>{a.color.fillStyle=rgba([234,213,197,253,217][i]);a.color.beginPath();a.color.moveTo(p[0][0],p[0][1]);for(const x of p.slice(1))a.color.lineTo(x[0],x[1]);a.color.closePath();a.color.fill();});
 for(const p of facets)stroke(a,[...p,p[0]],1.2,244,.56);
}

// Material-specific microbrush pass. The seeded strokes are editor-only;
// they are baked into the FTX luminance residual, never evaluated in gameplay.
function rng(seed:number){let x=seed|0;return()=>{x=Math.imul(x^x>>>15,0x2c1b3c6d);x=Math.imul(x^x>>>12,0x297a2d39);x^=x>>>15;return (x>>>0)/4294967296;};}
function brush(a:Layer,pts:number[][],width:number,shade:number,alpha:number,height:number,depthAlpha=.65){
 line(a.color,pts,rgba(shade,alpha),width);
 a.relief.save();a.relief.globalAlpha=depthAlpha;line(a.relief,pts,packed(height,a.rough,a.metal),width);a.relief.restore();
}
function stain(a:Layer,x:number,y:number,r:number,tint:string,alpha:number){
 a.color.save();a.color.globalAlpha=alpha;
 const g=a.color.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,tint);g.addColorStop(1,'rgba(0,0,0,0)');
 a.color.fillStyle=g;a.color.fillRect(x-r,y-r,r*2,r*2);a.color.restore();
}
function chip(a:Layer,x:number,y:number,size:number,shade:number,rand:()=>number){
 const pts=[[x,y],[x+size*.58,y-size*.13],[x+size,y+size*.35],[x+size*.52,y+size*.62],[x-size*.12,y+size*.35]];
 for(const [ctx,fill] of [[a.color,rgba(shade,.83)],[a.relief,packed(.34,a.rough,a.metal)]] as const){
   ctx.fillStyle=fill;ctx.beginPath();ctx.moveTo(pts[0][0],pts[0][1]);for(const q of pts.slice(1))ctx.lineTo(q[0],q[1]);ctx.closePath();ctx.fill();
 }
 brush(a,[[x,y],[x+size*.58,y-size*.13],[x+size,y+size*.35]],.56,246,.8,.67,.9);
}
function metalMicro(a:Layer,rand:()=>number,broken:boolean,copper=false){
 // Brushed direction is coherent over the panel. Short transverse gouges are
 // concentrated around the seams rather than a uniform salt/pepper overlay.
 for(let j=0;j<720;j++){
   const x=8+rand()*240,y=8+rand()*240,l=3+rand()*45;
   const dark=rand()<.47;
   brush(a,[[x,y],[Math.min(248,x+l),y+(rand()-.5)*.55]],.24+rand()*.47,dark?108:252,dark?.22:.50,dark?.41:.59,.46);
 }
 for(let j=0;j<108;j++){
   const edge=rand()<.70,x=edge?(rand()<.5?8+rand()*28:220+rand()*28):25+rand()*205,y=8+rand()*240;
   const l=1.7+rand()*(broken?20:7);
   brush(a,[[x,y],[x+l*.65,y+l*.3],[x+l,y+l*.44]],.34+rand()*.56,broken?76:146,.6,.33,.85);
   brush(a,[[x,y+.65],[x+l*.65,y+l*.3+.65]],.36,252,.64,.66,.85);
 }
 for(let j=0;j<12;j++){
   const x=15+rand()*225,y=16+rand()*224;
   stain(a,x,y,8+rand()*27,copper?'rgba(56,99,70,.7)':broken?'rgba(91,65,44,.85)':'rgba(67,74,79,.65)',broken?.45:.14);
 }
 if(broken)for(let j=0;j<55;j++){const x=rand()<.5?rand()*36:220+rand()*36;chip(a,x,rand()*256,1.8+rand()*7,108+rand()*40,rand);}
 // Engraved identification grid and micro perforations.
 for(let j=0;j<3;j++)for(let k=0;k<12;k++){
   const x=51+k*5.8,y=179+j*3.3;round(a,x,y,.62,128,.28);
 }
}
function stoneMicro(a:Layer,rand:()=>number,broken:boolean){
 // Chisel ridges, pits grouped into tool marks, and thin mineral inclusions.
 for(let j=0;j<150;j++){
   const x=rand()*256,y=rand()*256,angle=.9+rand()*.7,l=3+rand()*11;
   const dx=Math.cos(angle)*l,dy=Math.sin(angle)*l;
   brush(a,[[x,y],[x+dx,y+dy]],.43+rand()*.75,119+rand()*45,.45,.37,.75);
   brush(a,[[x+.9,y],[x+dx+.9,y+dy]],.45,250,.54,.64,.68);
 }
 for(let j=0;j<88;j++){
   const x=rand()*256,y=rand()*256;
   for(let k=0;k<4;k++){const dx=(rand()-.5)*10,dy=(rand()-.5)*8;round(a,x+dx,y+dy,.34+rand()*1.15,142+rand()*55,.37+rand()*.12);}
 }
 for(let j=0;j<32;j++){
   const x=rand()*256,y=rand()*256,l=5+rand()*18;
   brush(a,[[x,y],[x+l*.28,y-2],[x+l*.60,y+3],[x+l,y-1]],.40,245,.7,.63,.64);
 }
 for(let j=0;j<10;j++)stain(a,rand()*256,rand()*256,16+rand()*34,broken?'rgba(80,70,63,.72)':'rgba(67,68,85,.55)',broken?.28:.15);
 if(broken){
   for(let j=0;j<35;j++)chip(a,rand()*256,rand()*256,1.5+rand()*5,143+rand()*40,rand);
   for(let j=0;j<9;j++){const x=rand()*256,y=rand()*256;brush(a,[[x,y],[x+5,y+3],[x+9,y-2],[x+15,y+6]],.67,78,.61,.28,.9);}
 }
}
function filigree(a:Layer,rand:()=>number,gold:boolean){
 for(let row=0;row<6;row++)for(let col=0;col<6;col++){
   const x=24+col*41,y=25+row*41;
   const pts:number[][]=[];
   for(let j=0;j<=24;j++){const t=j/24*Math.PI*2,r=12+3*Math.cos(4*t);pts.push([x+Math.cos(t)*r,y+Math.sin(t)*r]);}
   brush(a,pts,.67,gold?121:158,.71,.31,.91);
   const inner=pts.map(([px,py])=>[x+(px-x)*.79,y+(py-y)*.79]);
   brush(a,inner,.42,248,.78,.69,.93);
   for(let q=0;q<4;q++){const t=q*Math.PI/2;round(a,x+Math.cos(t)*6,y+Math.sin(t)*6,.82,241,.65);}
 }
 for(let i=0;i<60;i++){const x=8+rand()*240,y=8+rand()*240;brush(a,[[x,y],[x+2+rand()*5,y+.7]],.4,147,.42,.41,.6);}
}
function timberMicro(a:Layer,rand:()=>number,broken:boolean){
 // Growth rings curve around knots; fine fiber strokes have parallel direction,
 // subtle double relief and local old-lacquer wear.
 const knots=[{x:70,y:70},{x:176,y:182},{x:222,y:119}];
 for(let j=0;j<164;j++){
   const x=rand()*256,phase=rand()*6.28,pts:number[][]=[];
   for(let y=-4;y<=260;y+=7){
     let px=x+Math.sin(y*.025+phase)*1.9+Math.sin(y*.074+phase)*.8;
     for(const k of knots){const dx=x-k.x,dy=y-k.y;px+=Math.sign(dx||1)*9*Math.exp(-(dx*dx/230+dy*dy/1050));}
     pts.push([px,y]);
   }
   const light=j%3===0;
   brush(a,pts,.26+rand()*.48,light?252:100,light?.47:.29,light?.60:.41,.63);
 }
 for(const k of knots){
   for(let j=1;j<=9;j++){
     const pts:number[][]=[];
     for(let t=0;t<=32;t++){const q=t/32*Math.PI*2;pts.push([k.x+Math.cos(q)*j*1.5,k.y+Math.sin(q)*j*4.1]);}
     brush(a,pts,.56,111,.45,.33+j*.015,.85);
   }
 }
 for(let j=0;j<90;j++){const x=rand()*256,y=rand()*256;brush(a,[[x,y],[x+.9,y+2+rand()*9]],.4,broken?79:158,.49,.37,.7);}
 if(broken){
   for(let j=0;j<18;j++){const x=rand()<.5?rand()*39:217+rand()*39;chip(a,x,rand()*256,2+rand()*8,128+rand()*43,rand);}
   for(let j=0;j<12;j++)stain(a,rand()*256,rand()*256,10+rand()*22,'rgba(88,66,42,.76)',.45);
 }
}
function glazeMicro(a:Layer,rand:()=>number,broken:boolean){
 for(let row=-1;row<6;row++)for(let col=-1;col<5;col++){
   const x=col*64+(row%2?32:0),y=row*46;
   // Curved glaze ribs and glazed tile-end floral stamps.
   for(let j=0;j<7;j++){
     const xx=x+7+j*7;
     const pts=[[xx,y+6],[xx+1.2,y+17],[xx,y+30],[xx-1,y+37]];
     brush(a,pts,.4,j%2?247:117,.56,j%2?.62:.40,.6);
   }
   const cx=x+32,cy=y+35;
   const pts:number[][]=[];
   for(let j=0;j<=20;j++){const t=j/20*Math.PI*2,r=3.6+1*Math.cos(5*t);pts.push([cx+Math.cos(t)*r,cy+Math.sin(t)*r]);}
   brush(a,pts,.6,239,.8,.69,.9);
   for(let j=0;j<3;j++)round(a,x+12+j*18,y+7,1.1,163,.42);
 }
 for(let j=0;j<38;j++){
   const x=rand()*256,y=rand()*256,l=2+rand()*9;
   brush(a,[[x,y],[x+l*.3,y+2],[x+l*.6,y-2],[x+l,y+1]],.40,broken?96:140,broken?.6:.3,.36,.75);
 }
 if(broken)for(let j=0;j<42;j++)chip(a,rand()*256,rand()*256,1.3+rand()*4,132+rand()*61,rand);
}
function crystalMicro(a:Layer,rand:()=>number,jade:boolean){
 for(let j=0;j<(jade?115:75);j++){
   const x=rand()*256,y=rand()*256,l=4+rand()*35,dx=l*(jade?.7:.35),dy=l*(jade?.46:1.05);
   const pts=[[x,y],[x+dx*.31,y+dy*.28+2],[x+dx*.6,y+dy*.68-3],[x+dx,y+dy]];
   brush(a,pts,.34+rand()*.70,j%4===0?120:249,jade?.64:.43,j%4===0?.36:.64,.65);
   if(j%5===0)brush(a,[pts[1],[pts[1][0]-4,pts[1][1]+8],[pts[1][0]-10,pts[1][1]+12]],.45,247,.7,.66,.7);
 }
 for(let j=0;j<30;j++){const x=rand()*256,y=rand()*256;round(a,x,y,.44+rand()*.85,220+rand()*30,.61);}
 for(let j=0;j<9;j++)stain(a,rand()*256,rand()*256,10+rand()*25,jade?'rgba(107,168,139,.75)':'rgba(157,134,211,.72)',.18);
}
function microDetail(a:Layer,i:number){
 const rand=rng(64037+i*5119);
 switch(i){
  case 0:metalMicro(a,rand,false);break;case 1:metalMicro(a,rand,false);break;
  case 2:metalMicro(a,rand,false,true);filigree(a,rand,true);break;
  case 3:metalMicro(a,rand,true);break;
  case 4:stoneMicro(a,rand,false);filigree(a,rand,false);break;
  case 5:stoneMicro(a,rand,true);break;
  case 6:metalMicro(a,rand,false,true);filigree(a,rand,true);break;
  case 7:crystalMicro(a,rand,false);break;
  case 8:glazeMicro(a,rand,false);break;
  case 9:timberMicro(a,rand,false);break;
  case 10:stoneMicro(a,rand,false);break;
  case 11:crystalMicro(a,rand,true);filigree(a,rand,true);break;
  case 12:timberMicro(a,rand,true);break;
  case 13:glazeMicro(a,rand,true);break;
  case 14:
    for(let j=0;j<15;j++){const y=34+j*13,x=26+(j%3)*4;
      brush(a,[[x,y],[x+26,y],[x+37,y+5],[x+91,y+5],[x+112,y+10],[229,y+10]],.8,132,.76,.36,.86);
      round(a,x,y,1.8,140,.35);round(a,229,y+10,1.8,239,.66);
    }break;
  default:metalMicro(a,rand,false);
 }
}
export function paintRelayMaterialAtlases(){
 const color=canvas(),surface=canvas(),c=color.getContext('2d')!,r=surface.getContext('2d')!;
 for(let i=0;i<16;i++){
   const x=i%4*RELAY_TILE_SIZE,y=Math.floor(i/4)*RELAY_TILE_SIZE;c.save();r.save();c.translate(x,y);r.translate(x,y);c.scale(2,2);r.scale(2,2);
   for(const ctx of [c,r]){ctx.beginPath();ctx.rect(0,0,T,T);ctx.clip();}
   const rough=[.41,.47,.42,.65,.80,.90,.33,.23,.36,.61,.85,.28,.82,.68,.35,.73][i],metal=[.66,.78,.76,.52,.03,.02,.8,.10,.08,.04,0,.05,.04,.02,.20,.10][i];
   const a:Layer={color:c,relief:r,rough,metal};base(a,248,214);
   switch(i){
    case 0:armor(a);break;case 1:armor(a,true);break;case 2:engraved(a,'gold');break;case 3:armor(a,true,true);break;
    case 4:engraved(a,'stone');break;case 5:masonry(a,true);break;case 6:engraved(a,'gold');break;case 7:crystal(a);break;
    case 8:roof(a);break;case 9:wood(a);break;case 10:masonry(a);break;case 11:crystal(a);frame(a,14);break;
    case 12:wood(a,true);break;case 13:roof(a,true);break;case 14:rect(a,22,22,212,212,251,.67);frame(a,5);break;default:frame(a,10);
   }
   microDetail(a,i);
   c.restore();r.restore();
 }
 return {color,surface};
}
/** Real editor compression and multi-frame export; no parallel codec. */
export function exportRelaySurfaceFtx(size=RELAY_ATLAS_SIZE){
 if(size!==RELAY_ATLAS_SIZE&&size!==RELAY_ATLAS_SIZE/2)throw new Error('unsupported atlas size');
 const master=paintRelayMaterialAtlases();
 const scale=(source:HTMLCanvasElement)=>{
   if(size===RELAY_ATLAS_SIZE)return source;
   const dst=document.createElement('canvas');dst.width=dst.height=size;
   const ctx=dst.getContext('2d')!;ctx.imageSmoothingQuality='high';ctx.drawImage(source,0,0,size,size);return dst;
 };
 const color=scale(master.color),surface=scale(master.surface),canvasList=[color,surface];
 const palette:SharedBaseColor[]=[],frames:FrameExportData[]=[];
 for(let i=0;i<canvasList.length;i++){
   const bitmap=canvasList[i].getContext('2d')!.getImageData(0,0,size,size);
   const bbox={x:0,y:0,w:size,h:size};
   const res=clusterAndGenerateTexturesV2(new Uint8Array(bbox.w*bbox.h).fill(1),bbox,bitmap,bbox.w);
   if(!res.regionIdTex)throw new Error('empty relay material atlas');
   const offset=palette.length;
   const name=i===0?'relay-albedo':'relay-surface',areas=new Uint32Array(res.baseColors.length);
   for(const id of res.regionIdTex)if(id>0)areas[id-1]++;
   for(const [j,base] of res.baseColors.entries())palette.push({id:palette.length+1,...base,frameIds:[name],area:areas[j]});
   if(palette.length>254)throw new Error('relay material palette exceeds FTX limit: '+palette.length);
   const ids=res.regionIdTex.slice();for(let p=0;p<ids.length;p++)if(ids[p])ids[p]+=offset;
   frames.push({name,width:bbox.w,height:bbox.h,bbox,regionIdTex:ids,deltaPacked:res.deltaPacked,blockFlags:res.blockFlags});
 }
 // Dedicated residual relief: the height source is already in linear red.
 // A single neutral base across the whole atlas means no false derivatives at
 // color-region boundaries. Height is mapped into the native +/- .25 residual.
 const heightPixels=surface.getContext('2d')!.getImageData(0,0,size,size).data;
 const heightId=palette.length+1,heightName='relay-relief-residual';
 palette.push({id:heightId,h:0,s:0,l:.5,frameIds:[heightName],area:size*size});
 if(palette.length>254)throw Error('relay palette exceeds FTX limit');
 const delta=new Uint16Array(size*size),ids=new Uint16Array(size*size).fill(heightId);
 const qH=quantizeH(0,.25),qS=quantizeS(0,.25);
 for(let i=0;i<delta.length;i++)delta[i]=packRGB565(qS,qH,quantizeL((heightPixels[i*4]/255-.5)*.5,.25));
 frames.push({name:heightName,width:size,height:size,bbox:{x:0,y:0,w:size,h:size},regionIdTex:ids,deltaPacked:delta,blockFlags:(1n<<64n)-1n});
 return {bytes:packMultiFrameToBinary(palette,frames,false),palette:palette.length,color,surface};
}

