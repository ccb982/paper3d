import * as THREE from 'three';

type Ink = CanvasRenderingContext2D;
function paint(w:number,h:number,draw:(ctx:Ink)=>void) {
  const canvas=document.createElement('canvas');
  canvas.width=w;canvas.height=h;
  const ctx=canvas.getContext('2d')!;
  draw(ctx);
  const map=new THREE.CanvasTexture(canvas);
  map.colorSpace=THREE.SRGBColorSpace;
  map.anisotropy=4;
  return map;
}

// 黑色涂层布的细颗粒，固定噪声，重播时纹路不跳动。
function grain(c:Ink,strength:number) {
  const {width:w,height:h}=c.canvas,im=c.getImageData(0,0,w,h);
  let seed=391;
  for(let i=0;i<im.data.length;i+=4){
    seed=(Math.imul(1664525,seed)+1013904223)>>>0;
    const noise=(seed/4294967296-.5)*strength;
    for(let k=0;k<3;k++)im.data[i+k]+=noise;
  }
  c.putImageData(im,0,0);
}
function stitch(c:Ink,curve:Path2D){
  for(const [y,w,color] of [[1,11,'#0008'],[2,5,'#39393c'],[-1,5,'#060608'],[-5,1,'#66666a']] as const){
    c.save();c.translate(0,y);c.strokeStyle=color;c.lineWidth=w;
    if(w===1)c.setLineDash([6,4]);
    c.stroke(curve);c.restore();
  }
}
function print(c:Ink){
  c.save();c.translate(929,139);c.rotate(-.018);
  c.fillStyle='#ffffff';
  c.fill(new Path2D('M4 0 L82 0 Q74 62 95 133 L5 133 L5 128 Q32 73 16 24 L4 13 Z'));
  c.strokeStyle='#23242b';c.lineWidth=3;
  c.stroke(new Path2D('M12 0 L12 10 L23 24 Q37 73 13 129 L13 135'));
  c.save();c.scale(1.1,1);
  c.font='1000 66px Arial Black, Arial, sans-serif';
  c.lineWidth=3;c.strokeStyle='#fff';
  for(const [name,y] of [['HUMAN',49],['RESOURCE',103]] as const){
    c.strokeText(name,89,y,360);c.fillText(name,89,y,360);
  }
  c.restore();
  c.fillRect(100,109,253,29);
  c.fillStyle='#111216';c.font='900 27px Arial, sans-serif';c.letterSpacing='2px';
  c.fillText('DEPARTMENT',104,134,246);
  c.restore();
}

/** UV 从两侧布唇延伸到包底，防水压边、弧形裁片和印刷都随布料运动。 */
export function fabricAtlas(){
  return paint(1536,1536,c=>{
    for(let side=0;side<2;side++){
      c.save();
      if(side){c.translate(1536,1536);c.rotate(Math.PI)}
      const color=c.createLinearGradient(0,0,0,760);
      color.addColorStop(0,'#1c1d20');color.addColorStop(.26,'#222327');
      color.addColorStop(.47,'#17171a');color.addColorStop(.62,'#0b0c0d');color.addColorStop(1,'#1a1b1d');
      c.fillStyle=color;c.fillRect(0,0,1536,768);
      const seam=new Path2D('M0 257 C620 287 825 41 1536 94');
      stitch(c,seam);
      stitch(c,new Path2D('M0 312 Q325 302 562 318 T988 313 T1536 306'));
      stitch(c,new Path2D('M0 535 C472 428 896 604 1536 509'));
      c.fillStyle='#0a0a0c';c.fillRect(0,0,1536,24);
      c.fillStyle='#38393d';c.fillRect(0,12,1536,6);
      for(let i=0;i<1536;i+=7){
        c.fillStyle='#5f6064';c.fillRect(i,19,4,1);
        c.fillStyle='#111215';c.fillRect(i,0,2,17);
      }
      for(const x of [18,1518]){
        c.fillStyle='#101014';c.fillRect(x-17,0,34,768);
        stitch(c,new Path2D('M'+x+' 0v768'));
      }
      for(const x of [461,1075]){
        c.fillStyle='#060608';c.fillRect(x-58,306,116,240);
        for(let i=0;i<226;i+=4){
          c.fillStyle='#303033';c.fillRect(x-52,312+i,104,1);
        }
        c.save();c.translate(x,317);c.strokeStyle='#545459';c.lineWidth=1.4;c.setLineDash([5,3]);
        c.stroke(new Path2D('M-43 0H43V91H-43ZM-43 0L43 91M43 0L-43 91'));c.restore();
      }
      if(!side)print(c);
      c.restore();
    }
    grain(c,15);
  });
}
export function endAtlas(){
  return paint(512,384,c=>{
    const fall=c.createLinearGradient(0,0,0,384);
    for(let i=0;i<=10;i++)fall.addColorStop(i*.1,i%2?'#292a2c':'#0b0b0d');
    c.fillStyle=fall;c.fillRect(0,0,512,384);
    const rim=new Path2D();rim.roundRect(22,21,468,342,105);
    stitch(c,rim);grain(c,14);
  });
}
export function webbingAtlas(){
  return paint(128,1024,c=>{
    c.fillStyle='#222327';c.fillRect(0,0,128,1024);
    for(let y=0;y<1024;y+=4){
      c.fillStyle='#111214';c.fillRect(0,y,128,1);
      c.fillStyle='#353539';c.fillRect(0,y+2,128,1);
    }
    c.fillStyle='#111215';c.fillRect(0,0,6,1024);c.fillRect(122,0,6,1024);
    for(let i=0;i<1024;i+=10){
      c.fillStyle='#535357';c.fillRect(8,i,1,6);c.fillRect(119,i,1,6);
    }
    grain(c,12);
  });
}
