import * as THREE from 'three';

// 一份 4×4 图集供所有建筑共用。四周留出取样保护区，避免远景串色。
export const swatches = ['plain','wood','stone','quilt','carpet','runner','standard','portrait',
  'chart','embers','shelves','panels','halo','shade','drape','inlay'] as const;
export type Swatch = typeof swatches[number];
const size = 256, ink = '#30212a', gold = '#e3b46b', cream = '#ffdf99', wine = '#78253a', blue = '#244456';
type Pen = CanvasRenderingContext2D;
let shared: { solid: THREE.MeshBasicMaterial; soft: THREE.MeshBasicMaterial; outdoor: THREE.MeshStandardMaterial } | undefined;

function paint(c: Pen, kind: Swatch) {
  let state = 7021;
  const rnd = () => ((state = Math.imul(state,1664525)+1013904223 >>> 0)/4294967296);
  const rect = (color:string,x=0,y=0,w=256,h=256) => {c.fillStyle=color;c.fillRect(x,y,w,h);};
  function poly(color:string, ...points:number[]) {
    c.beginPath();
    for(let i=0;i<points.length;i+=2)c.lineTo(points[i],points[i+1]);
    c.closePath();c.fillStyle=color;c.fill();
  }
  function diamond(x:number,y:number,w:number,h:number,color:string) {
    poly(color,x-w,y,x,y-h,x+w,y,x,y+h);
  }
  function star(x:number,y:number,s:number) {
    for(let a=0;a<8;a++){
      c.save();c.translate(x,y);c.rotate(a*Math.PI/4);c.scale(s,s);
      poly(a%2?gold:cream,-9,-9,0,a%2?-32:-52,9,-9,0,-4);c.restore();
    }
    diamond(x,y,s*10,s*10,ink);diamond(x,y,s*5,s*5,cream);
  }
  const border=(n:number,open:boolean,color:string,w=2)=>{
    rect(color,n,0,w,256);rect(color,256-n-w,0,w,256);
    if(!open){rect(color,0,n,256,w);rect(color,0,256-n-w,256,w);}
  };
  if(kind==='halo'||kind==='shade'){
    const g=c.createRadialGradient(128,128,0,128,128,126);
    if(kind==='shade'){
      g.addColorStop(0,'#190b0bd6');g.addColorStop(.6,'#1c0b0d76');g.addColorStop(1,'#1c0b0d00');
    }else{
      g.addColorStop(0,'#fff499ed');g.addColorStop(.22,'#ffb55391');g.addColorStop(1,'#fb723600');
    }
    c.fillStyle=g;c.fillRect(0,0,256,256);return;
  }
  rect('#fff');
  if(kind==='plain')return;
  if(kind==='wood'||kind==='stone'){
    rect('#ece6dd');
    if(kind==='wood'){
      for(let i=0;i<185;i++){
        const x=rnd()*320-120,y=rnd()*256;
        const a=rnd()*6-3;
        c.beginPath();c.moveTo(x,y);c.bezierCurveTo(x+42,y+a,x+90,y-a*2,x+180,y+a);
        c.strokeStyle=i%3?'#55312525':'#fff7d878';c.lineWidth=rnd()*2;c.stroke();
      }
    }else{
      for(let i=0;i<170;i++)rect('#40383823',rnd()*256,rnd()*256,rnd()*8,rnd()*4);
    }
  }else if(kind==='panels'){
    rect('#65503d');
    for(let i=0;i<4;i++){
      const x=i*64;
      rect('#9e734f',x+1,0,61);rect('#c29565',x+2,0,2);
      for(let j=0;j<24;j++)rect('#4529282a',x+rnd()*60,rnd()*200,1,rnd()*130);
      rect('#493536',x+7,8,47,240);rect('#775139',x+11,11,40,231);rect('#956444',x+13,15,38,227);
    }
  }else if(kind==='shelves'){
    rect('#302426');
    const covers=['#8c4741','#616950','#83633e','#375a61','#92523b','#443c46','#595c78','#b08151'];
    for (let row=0;row<4;row++){
      const bottom=64*(row+1);
      for(let x=5;x<241;){
        const w=7+Math.floor(rnd()*10),h=30+Math.floor(rnd()*23);
        rect(covers[Math.floor(rnd()*covers.length)],x,bottom-h-5,w,h);
        rect('#ffdaa748',x+1,bottom-h-5,2,h);rect(gold,x,bottom-h+1,w,1);rect(gold,x,bottom-11,w,2);
        if(rnd()<.45)rect('#f0c997',x+2,bottom-h+7,w-4,8);
        x+=w+1+(rnd()<.12?10:0);
      }
      rect('#bb8151',0,bottom-6,256,2);rect('#61402f',0,bottom-4,256,4);
    }
  }else if(kind==='portrait'){
    const sky=c.createLinearGradient(0,0,0,256);
    sky.addColorStop(0,'#364e6c');sky.addColorStop(.55,'#e89c6b');sky.addColorStop(1,'#fae6b5');
    c.fillStyle=sky;c.fillRect(0,0,256,256);
    c.fillStyle='#ffe9a5';c.beginPath();c.arc(169,99,33,0,Math.PI*2);c.fill();
    for(let row=0;row<3;row++){
      const ridge:number[]=[];
      for(let x=0;x<=256;x+=16)ridge.push(x,108+row*43+Math.sin(x*.036+row*4)*22-rnd()*23);
      poly(['#a66d61','#594556','#252f40'][row],0,256,...ridge,256,256);
    }
    for(let k=0;k<5;k++){const h=[41,59,49,67,33][k];rect(ink,52+k*14,172-h,14,h);rect(ink,51+k*14,167-h,16,4);}
    for(let i=0;i<8;i++)rect('#e8b467',56+Math.floor(rnd()*8)*7,134+rnd()*14,2,4);
  }else if(kind==='chart'){
    rect('#d8b580');border(8,false,'#8f6743');
    for(let k=0;k<6;k++){rect('#80503433',k*42,0,1);rect('#80503433',0,k*42,256,1);}
    for(let k=0;k<80;k++){
      const x=25+rnd()*206,y=55+x*.62+rnd()*55;
      poly('#82614088',x-8,y+8,x,y-6,x+9,y+10,x,y+2);
    }
    c.beginPath();c.moveTo(0,60);c.bezierCurveTo(211,39,63,207,256,200);
    c.strokeStyle='#47838b';c.lineWidth=5;c.stroke();star(197,54,.62);
    for(let k=0;k<13;k++)rect('#86392b',43+k*11,194-k*9+Math.sin(k*.7)*19,5,5);
  }else if(kind==='embers'){
    rect('#241921');
    for(let i=0;i<40;i++){
      const x=40+rnd()*176,h=50+rnd()*140;
      poly('#c14726',x-40,239,x-16,210-h*.27,x+18,239-h,x+10,211-h*.35,x+32,239);
      poly('#ff932e',x-17,244,x-8,230-h*.33,x+16,230-h*.6,x+23,244);
    }
    for(let i=0;i<23;i++)diamond(26+rnd()*205,232,8+rnd()*18,20+rnd()*42,cream);
  }else if(kind==='standard'||kind==='drape'){
    rect(kind==='drape'?blue:wine);
    border(10,true,ink,13);border(10,true,gold,4);border(22,true,gold,2);
    for(let i=0;i<6;i++)diamond(128,12+i*45,12,7,'#ffd79128');
    diamond(128,111,90,62,gold);diamond(128,111,84,58,ink);
    diamond(128,111,73,51,kind==='drape'?blue:wine);star(128,111,1.24);
    poly(cream,105,54,128,16,151,54,128,43);
    poly(gold,106,165,128,220,150,165,128,177);
    for(let i=0;i<256;i++)rect('rgba(15,0,20,'+(.13+.105*Math.cos(i*.14))+')',i,0,1);
  }else if(kind==='quilt'){
    rect('#557880');
    for(let i=-256;i<256;i+=24){
      poly('#b4b18065',i,0,i+2,0,i+258,256,i+256,256);
      poly('#233e516b',i,256,i+2,256,i+258,0,i+256,0);
    }
    border(10,true,cream,3);border(17,true,ink,2);
  }else{
    const runner=kind==='runner',fabric=kind==='inlay'?blue:wine;
    rect(fabric);border(3,runner,ink,20);border(4,runner,gold,3);border(20,runner,gold,3);
    border(28,runner,cream,1);
    for(let i=0;i<16;i++)for(const j of [13,243]){
      diamond(j,8+i*16,4,6,gold);
      if(!runner)diamond(8+i*16,j,6,4,gold);
    }
    for(let x=48;x<240;x+=32)for(let y=48;y<240;y+=32)diamond(x,y,6,7,'#f4d49e48');
    diamond(128,128,95,87,gold);diamond(128,128,91,83,ink);diamond(128,128,78,70,fabric);
    diamond(128,128,72,64,ink);star(128,128,1.12);
    for(const x of [48,208])for(const y of [48,208])star(x,y,.35);
  }
  for(let i=0;i<6200;i++)rect(i%2?'#20091015':'#fff4c81a',rnd()*256,rnd()*256,1.7,1);
}

export function interiorMaterials() {
  if(shared)return shared;
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=size*4;
  const ctx=canvas.getContext('2d')!;
  swatches.forEach((name,i)=>{
    ctx.save();ctx.translate(i%4*size,Math.floor(i/4)*size);
    ctx.beginPath();ctx.rect(0,0,size,size);ctx.clip();paint(ctx,name);ctx.restore();
  });
  const map=new THREE.CanvasTexture(canvas);
  map.colorSpace=THREE.SRGBColorSpace;map.anisotropy=4;
  const solid=new THREE.MeshBasicMaterial({map,vertexColors:true});
  const soft=new THREE.MeshBasicMaterial({map,vertexColors:true,transparent:true,depthWrite:false});
  solid.userData.decorShared=soft.userData.decorShared=map.userData.decorShared=true;
  // One exterior draw for metal, stone, timber and lit glazing. Packing the
  // finishes per face keeps animated parts batched and leaves rooms unchanged.
  const outdoor=new THREE.MeshStandardMaterial({map,vertexColors:true});
  outdoor.userData.decorShared=true;
  outdoor.onBeforeCompile=shader=>{
    shader.vertexShader='attribute vec3 finishData; varying vec3 vFinish;\n'+shader.vertexShader
      .replace('#include <color_vertex>','#include <color_vertex>\n vFinish=finishData;');
    shader.fragmentShader='varying vec3 vFinish;\n'+shader.fragmentShader
      .replace('#include <roughnessmap_fragment>','#include <roughnessmap_fragment>\n roughnessFactor=vFinish.x;')
      .replace('#include <metalnessmap_fragment>','#include <metalnessmap_fragment>\n metalnessFactor=vFinish.y;')
      .replace('#include <emissivemap_fragment>','#include <emissivemap_fragment>\n totalEmissiveRadiance+=diffuseColor.rgb*vFinish.z*2.;');
  };
  outdoor.customProgramCacheKey=()=> 'regional-fixture-v1';
  shared={solid,soft,outdoor};return shared;
}

export function disposeInteriorShared() {
  shared?.solid.map?.dispose();shared?.solid.dispose();shared?.soft.dispose();shared?.outdoor.dispose();shared=undefined;
}
