import {quantizeH,quantizeS,quantizeL,packRGB565} from '../../core/ftxCore';
import {packMultiFrameToBinary,type FrameExportData} from '../../utils/multiFrameExport';
import type {SharedBaseColor} from '../../stores/useAppStore';

/** Compact material vocabulary: each surface is independently paintable and
 * repeatable. Geometry owns color and optical parameters; the single FTX
 * luminance residual supplies both tonal modulation and micro-relief. */
export const RELAY_TILE_SIZE=256;
export const RELAY_ATLAS_WIDTH=1024,RELAY_ATLAS_HEIGHT=512;
export const RELAY_MATERIALS=['panel','brushed-metal','natural-stone','wood','glaze','crystal','engraved-trim','damaged-metal'] as const;
const T=248,G=4;
const canvas=(w:number,h:number)=>{const c=document.createElement('canvas');c.width=w;c.height=h;return c;};
const gray=(v:number,a=1)=>{const n=Math.round(Math.max(0,Math.min(255,v)));return 'rgba('+n+','+n+','+n+','+a+')';};
function random(seed:number){let x=seed>>>0;return()=>{x=(Math.imul(x,1664525)+1013904223)>>>0;return x/4294967296;};}
function line(ctx:CanvasRenderingContext2D,p:number[][],v:number,width=1,alpha=1){
 ctx.strokeStyle=gray(v,alpha);ctx.lineWidth=width;ctx.lineJoin='round';ctx.lineCap='round';ctx.beginPath();ctx.moveTo(p[0][0],p[0][1]);for(const q of p.slice(1))ctx.lineTo(q[0],q[1]);ctx.stroke();
}
function dot(ctx:CanvasRenderingContext2D,x:number,y:number,r:number,v:number,alpha=1){ctx.fillStyle=gray(v,alpha);ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();}
function rect(ctx:CanvasRenderingContext2D,x:number,y:number,w:number,h:number,v:number){ctx.fillStyle=gray(v);ctx.fillRect(x,y,w,h);}
function brushEdges(ctx:CanvasRenderingContext2D,x:number,y:number,w:number,h:number){
 line(ctx,[[x,y+h],[x,y],[x+w,y]],175,2);line(ctx,[[x,y+h],[x+w,y+h],[x+w,y]],81,2);
}
function radial(ctx:CanvasRenderingContext2D,x:number,y:number,r:number,delta:number){
 const gradient=ctx.createRadialGradient(x,y,0,x,y,r);gradient.addColorStop(0,gray(delta,.55));gradient.addColorStop(1,gray(delta,0));
 ctx.fillStyle=gradient;ctx.fillRect(x-r,y-r,r*2,r*2);
}
function metal(ctx:CanvasRenderingContext2D,rand:()=>number,damaged=false){
 // Directional milling grooves. Streaks and scuffs share this tile on
 // the white shell, dark steel, copper and gold components, rather than
 // storing a copy of the same scratches for each hue.
 for(let i=0;i<220;i++){
   const x=rand()*T,y=rand()*T,len=5+rand()*54,level=i%3===0?169:93+rand()*24;
   line(ctx,[[x,y],[x+len,y+(rand()-.5)*.4]],.4+rand()*.52,level,.63);
 }
 for(let i=0;i<18;i++){
   const x=rand()*T,y=rand()*T;
   line(ctx,[[x,y],[x+4,y+2],[x+12,y+5]],damaged?74:107,damaged?1.25:.7,.75);
 }
 if(damaged){
   for(let i=0;i<17;i++){const x=rand()*T,y=rand()*T;radial(ctx,x,y,6+rand()*18,74);}
   line(ctx,[[6,8],[63,44],[80,111],[130,132],[147,196],[235,247]],74,4);
   line(ctx,[[8,7],[64,43],[81,110],[131,131],[148,195],[236,246]],178,1.3);
   for(let i=0;i<30;i++){const x=rand()<.5?rand()*26:T-rand()*26,y=rand()*T;
     rect(ctx,x,y,1.5+rand()*5,1+rand()*3,75+rand()*22);}
 }
}
function panel(ctx:CanvasRenderingContext2D,rand:()=>number){
 metal(ctx,rand);
 rect(ctx,13,13,T-26,3,89);rect(ctx,13,T-16,T-26,3,89);
 brushEdges(ctx,20,20,T-40,T-40);
 rect(ctx,31,35,T-62,145,144);brushEdges(ctx,31,35,T-62,145);
 for(let j=0;j<6;j++)rect(ctx,42+j*27,196,16,11,81);
 for(const x of [29,T-29])for(const y of [28,T-28]){dot(ctx,x,y,4.5,84);dot(ctx,x,y,3.1,175);line(ctx,[[x-2,y],[x+2,y]],82,1);}
 ctx.fillStyle=gray(86);ctx.font='8px monospace';ctx.fillText('RELAY / 07',44,50);ctx.fillText('SERVICE',44,168);
}
function stone(ctx:CanvasRenderingContext2D,rand:()=>number){
 // Real cut limestone/granite-like texture: tonal mineral patches and small,
 // irregular pits. No black grid or repeated cartoon brick outlines.
 const data=ctx.createImageData(T,T);
 // Periodic, irregular editor brush swatches. Only exported texels reach
 // the game; the stone grain is not a runtime noise or second cloud system.
 const field=(n:number)=>{const a=Array.from({length:n*n},()=>rand()*2-1);
   return (x:number,y:number)=>{const u=x/T*n,v=y/T*n,ix=Math.floor(u),iy=Math.floor(v);
     const fx=u-ix,fy=v-iy,tx=fx*fx*(3-2*fx),ty=fy*fy*(3-2*fy);
     const at=(a0:number,b0:number)=>a[((b0%n+n)%n)*n+(a0%n+n)%n];
     return (at(ix,iy)*(1-tx)+at(ix+1,iy)*tx)*(1-ty)+(at(ix,iy+1)*(1-tx)+at(ix+1,iy+1)*tx)*ty;
   };
 };
 const coarse=field(6),medium=field(17),aggregate=field(44);
 for(let y=0;y<T;y++)for(let x=0;x<T;x++){
   const broad=coarse(x,y)*18,grain=medium(x,y)*13+aggregate(x,y)*9,fine=(rand()-.5)*6;
   const h=Math.round(133+broad+grain+fine),k=(y*T+x)*4;
   data.data[k]=data.data[k+1]=data.data[k+2]=h;data.data[k+3]=255;
 }
 ctx.putImageData(data,0,0);
 for(let i=0;i<180;i++){
   const x=rand()*T,y=rand()*T,r=.45+rand()*1.45;
   dot(ctx,x,y,r,90+rand()*16,.76);dot(ctx,x+.55,y-.42,r*.55,177,.66);
 }
 for(let i=0;i<34;i++){
   const x=rand()*T,y=rand()*T,l=2+rand()*6;
   line(ctx,[[x,y],[x+l*.46,y+1],[x+l,y-.5]],108,.5,.68);
 }
 for(let i=0;i<6;i++){const x=rand()*T,y=rand()*T;radial(ctx,x,y,12+rand()*24,116);}
}
function wood(ctx:CanvasRenderingContext2D,rand:()=>number){
 const knots=[{x:61,y:76},{x:185,y:170}];
 for(let j=0;j<116;j++){
   const x=rand()*T,phase=rand()*6.28,p:number[][]=[];
   for(let y=-2;y<=T+4;y+=7){let xx=x+Math.sin(y*.034+phase)*1.5;for(const k of knots){const dx=x-k.x,dy=y-k.y;xx+=Math.sign(dx||1)*10*Math.exp(-(dx*dx/240+dy*dy/920));}p.push([xx,y]);}
   line(ctx,p,j%3===0?172:104,.35+rand()*.72,.8);
 }
 for(const k of knots)for(let j=1;j<9;j++){ctx.strokeStyle=gray(99+j*3,.7);ctx.lineWidth=.75;ctx.beginPath();ctx.ellipse(k.x,k.y,j*1.8,j*4.3,0,0,Math.PI*2);ctx.stroke();}
}
function glaze(ctx:CanvasRenderingContext2D,rand:()=>number){
 // Geometry already owns the ceramic rolls and overlaps. The shared glaze
 // residual describes only fine fired-clay variation, never another grid.
 for(let i=0;i<40;i++){
   const x=rand()*T,y=rand()*T,r=9+rand()*26;
   const g=ctx.createRadialGradient(x,y,0,x,y,r);
   g.addColorStop(0,gray(i%2?152:107,.23));g.addColorStop(1,gray(128,0));
   ctx.fillStyle=g;ctx.fillRect(x-r,y-r,r*2,r*2);
 }
 for(let i=0;i<82;i++)dot(ctx,rand()*T,rand()*T,.38+rand()*.65,i%2?158:104,.32);
}
function crystal(ctx:CanvasRenderingContext2D,rand:()=>number){
 for(let i=0;i<24;i++){const x=rand()*T,y=rand()*T;radial(ctx,x,y,9+rand()*26,116+rand()*42);}
 for(let i=0;i<54;i++){const x=rand()*T,y=rand()*T,l=4+rand()*22;line(ctx,[[x,y],[x+l*.26,y+l*.42+1],[x+l*.4,y+l]],i%4?160:107,.46,.66);}
}
function trim(ctx:CanvasRenderingContext2D){
 // Modular carved arabesque strip; repeating trim can be shared between
 // arcane stone, jade lantern ornament and gilded rims.
 for(let row=0;row<6;row++)for(let col=0;col<6;col++){
   const x=20+col*41,y=20+row*41,p:number[][]=[];
   for(let j=0;j<=28;j++){const t=j/28*Math.PI*2,r=12+3*Math.cos(4*t);p.push([x+Math.cos(t)*r,y+Math.sin(t)*r]);}
   line(ctx,p,89,1.7);line(ctx,p.map(([xx,yy])=>[x+(xx-x)*.83,y+(yy-y)*.83]),178,.86);
   dot(ctx,x,y,1.8,174);
 }
}
function paintTile(i:number){
 const c=canvas(T,T),ctx=c.getContext('2d')!,rnd=random(65019+i*817);
 rect(ctx,0,0,T,T,133);
 if(i===0)panel(ctx,rnd);else if(i===1)metal(ctx,rnd);else if(i===2)stone(ctx,rnd);else if(i===3)wood(ctx,rnd);else if(i===4)glaze(ctx,rnd);else if(i===5)crystal(ctx,rnd);else if(i===6)trim(ctx);else metal(ctx,rnd,true);
 return c;
}
export function paintRelayMaterialAtlases(){
 const color=canvas(RELAY_ATLAS_WIDTH,RELAY_ATLAS_HEIGHT),surface=canvas(RELAY_ATLAS_WIDTH,RELAY_ATLAS_HEIGHT),ctx=surface.getContext('2d')!;
 for(let i=0;i<8;i++){
   const tile=paintTile(i),x=i%4*RELAY_TILE_SIZE,y=Math.floor(i/4)*RELAY_TILE_SIZE;
   ctx.save();ctx.beginPath();ctx.rect(x,y,RELAY_TILE_SIZE,RELAY_TILE_SIZE);ctx.clip();
   // 4-pixel wrap gutters copied from the opposite sides, including corners.
   for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++)ctx.drawImage(tile,x+G+dx*T,y+G+dy*T);
   ctx.restore();
 }
 // Workbench preview only; the shipped asset is one neutral-palette residual.
 const img=ctx.getImageData(0,0,RELAY_ATLAS_WIDTH,RELAY_ATLAS_HEIGHT),out=new ImageData(RELAY_ATLAS_WIDTH,RELAY_ATLAS_HEIGHT);
 for(let i=0;i<img.data.length;i+=4){const h=img.data[i]/255;const role=Math.floor((i/4)%RELAY_ATLAS_WIDTH/256)+Math.floor((i/4)/RELAY_ATLAS_WIDTH/256)*4;
 const levels=[.88,.86,.88,.84,.86,.94,.86,.78],contrast=[.86,.72,1.04,.95,.82,.40,.85,.98];
 const shade=Math.round(255*Math.max(.25,Math.min(1,levels[role]+(h-.5)*contrast[role])));out.data[i]=out.data[i+1]=out.data[i+2]=shade;out.data[i+3]=255;}
 color.getContext('2d')!.putImageData(out,0,0);
 return {color,surface};
}
/** A single shared base color with one adaptive luminance residual per texel;
 * the editor's native FTX codec exports the tiles without duplicate color,
 * height, mobile or roughness/metalness frames. */
export function exportRelaySurfaceFtx(){
 const {color,surface}=paintRelayMaterialAtlases(),w=RELAY_ATLAS_WIDTH,h=RELAY_ATLAS_HEIGHT,name='relay-shared-residual';
 const data=surface.getContext('2d')!.getImageData(0,0,w,h).data,palette:SharedBaseColor[]=[{id:1,h:0,s:0,l:.5,frameIds:[name],area:w*h}];
 const ids=new Uint16Array(w*h).fill(1),delta=new Uint16Array(w*h);
 const qH=quantizeH(0,.25),qS=quantizeS(0,.25);
 for(let i=0;i<delta.length;i++)delta[i]=packRGB565(qS,qH,quantizeL((data[i*4]/255-.5)*.5,.25));
 const frames:FrameExportData[]=[{name,width:w,height:h,bbox:{x:0,y:0,w,h},regionIdTex:ids,deltaPacked:delta,blockFlags:(1n<<64n)-1n}];
 return {bytes:packMultiFrameToBinary(palette,frames,false),palette:palette.length,color,surface};
}

