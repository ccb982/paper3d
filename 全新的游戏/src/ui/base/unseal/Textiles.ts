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
function text(c:Ink,s:string,x:number,y:number,size:number,ink:string,weight=700){
  c.fillStyle=ink;
  c.font=weight+' '+size+'px Arial, sans-serif';
  c.fillText(s,x,y);
}
function panel(c:Ink,x:number,y:number,w:number,h:number,r:number,color:string){
  c.fillStyle=color;c.beginPath();c.roundRect(x,y,w,h,r);c.fill();
}
function line(c:Ink,x0:number,y0:number,x1:number,y1:number,width:number,color:string,dash:number[]=[]){
  c.strokeStyle=color;c.lineWidth=width;c.setLineDash(dash);
  c.beginPath();c.moveTo(x0,y0);c.lineTo(x1,y1);c.stroke();c.setLineDash([]);
}
const cream='#f3f0d7', orange='#ff7032', ink='#101c20';
function mark(c:Ink,x:number,y:number,size:number,color:string){
  c.save();c.translate(x,y);c.scale(size/100,size/100);c.fillStyle=color;
  for(const face of [[[0,80],[42,7],[66,7],[25,80]],[[42,80],[72,28],[100,80],[76,80],[71,68],[65,80]]]){
    c.beginPath();for(const [a,b] of face)c.lineTo(a,b);c.closePath();c.fill();
  }
  c.restore();
}
function label(c:Ink,x:number,y:number){
  panel(c,x,y,302,154,8,'#d1d5c7');
  text(c,'EXP  /  038',x+12,y+35,29,ink,900);
  text(c,'S-1',x+228,y+36,30,ink);
  line(c,x+12,y+47,x+290,y+47,3,ink);
  c.fillStyle=ink;
  for(let i=0;i<275;){
    const n=1+(i*19+5)%6;c.fillRect(x+13+i,y+60,n,53);i+=n+2+(i%3);
  }
  text(c,'4079    6621    1803     /     N7',x+14,y+140,18,ink,600);
}

/** 裁片 UV 的两条水平边位于拉链两侧。标签、接缝和磨痕随布面一起形变。 */
export function fabricAtlas(){
  return paint(1536,1536,c=>{
    c.fillStyle='#33434b';c.fillRect(0,0,1536,1536);
    for(let side=0;side<2;side++){
      c.save();
      if(side){c.translate(1536,1536);c.rotate(Math.PI)}
      const color=c.createLinearGradient(0,0,0,740);
      color.addColorStop(0,'#405461');color.addColorStop(.27,'#344957');
      color.addColorStop(.78,'#293a45');color.addColorStop(1,'#101920');
      c.fillStyle=color;c.fillRect(0,0,1536,768);
      // 防水拉链布带和压线
      c.fillStyle='#141e28';c.fillRect(0,0,1536,53);
      c.fillStyle='#d66727';c.fillRect(0,20,1536,9);
      line(c,0,45,1536,45,3,'#6d7980',[11,6]);
      line(c,0,68,1536,68,3,'#263037');
      line(c,0,76,1536,76,2,'#88928b',[8,6]);
      for(const x of [28,1462]){
        c.fillStyle='#18242d';c.fillRect(x,0,46,768);
        line(c,x+10,0,x+10,768,3,'#586065',[7,5]);
        line(c,x+36,0,x+36,768,3,'#586065',[7,5]);
      }
      for(const x of [333,1200]){
        c.fillStyle='#0007'; c.fillRect(x-55,98,110,660);
        c.fillStyle='#151d24';c.fillRect(x-44,96,88,655);
        for(let v=106;v<742;v+=6)line(c,x-41,v,x+41,v,2,'#344047');
        for(const d of [-35,35])line(c,x+d,99,x+d,752,2,'#738088',[7,6]);
        for(const y of [104,441]){
          line(c,x-33,y,x+33,y+64,3,'#6e767d',[8,4]);line(c,x+33,y,x-33,y+64,3,'#6e767d',[8,4]);
        }
        c.fillStyle=orange;c.fillRect(x-45,148,90,18);
        c.fillStyle='#151d24';c.fillRect(x-45,146,90,6);
      }
      for(const x of [104,1280]){
        panel(c,x,222,157,310,18,'#15222a');
        panel(c,x+6,226,145,300,13,'#394b52');
        for(let y=244;y<506;y+=55){
          panel(c,x+3,y,149,42,5,'#10181d');
          panel(c,x+9,y,138,35,4,'#27343a');
          line(c,x+14,y+7,x+141,y+7,2,'#536161');
        }
        c.fillStyle='#ec7135';c.fillRect(x+12,265,133,15);
      }
      // 双层前袋，斜切护角
      panel(c,409,189,717,354,36,'#0d151c');
      panel(c,416,194,703,337,26,'#273741');
      panel(c,427,206,681,314,20,'#334852');
      line(c,453,220,1080,220,3,'#84959b',[8,6]);
      line(c,434,245,1102,245,18,'#10171d');
      line(c,434,245,1102,245,7,'#7f8580',[3,4]);
      panel(c,987,238,91,17,6,orange);
      mark(c,471,281,126,cream);
      text(c,'NORTHLINE',610,346,68,cream,900);
      text(c,'F I E L D    S U P P L Y      / /      0 7',615,378,21,'#c5d5d1');
      line(c,475,405,1060,405,3,'#1b2a34');
      panel(c,479,427,228,59,3,orange);
      text(c,'SEALED',507,470,38,ink,900);
      for(let i=0;i<10;i++)line(c,739+12*i,483,763+12*i,431,6,'#abb9b6');
      text(c,'NL    7–18',909,470,30,'#aababd');
      c.fillStyle='#141f26';c.fillRect(0,565,1536,203);
      line(c,0,580,1536,580,3,'#67777c',[9,7]);
      for(let x=114;x<1450;x+=42)line(c,x,630,x+26,599,10,'#2f3d42');
      c.save();c.translate(830,87);c.scale(.83,.54);label(c,0,0);c.restore();
      for(let i=0;i<3;i++){
        const x=470+46*i;
        line(c,x,108,x+28,141,10,'#b2bfbe');line(c,x+28,141,x,173,10,'#b2bfbe');
      }
      text(c,'07',634,172,82,'#e0e7db',900);
      c.restore();
    }
    // 少量交叉织纹，受 mipmap 过滤，缩小后不会闪烁。
    for(let i=0;i<1536;i+=4){
      line(c,0,i,1536,i,1,'#00000030');
      line(c,i,0,i,1536,1,'#ffffff13');
    }
  });
}
export function endAtlas(){
  return paint(512,384,c=>{
    c.fillStyle='#233039';c.fillRect(0,0,512,384);
    panel(c,44,57,424,279,45,'#131e28');
    panel(c,53,65,406,246,35,'#394e58');
    for(let i=0;i<3;i++){
      const x=142+90*i;
      line(c,x,144,x+40,190,25,i===1?orange:cream);
      line(c,x+40,190,x,236,25,i===1?orange:cream);
    }
  });
}
export function webbingAtlas(){
  const map=paint(96,512,c=>{
    c.fillStyle='#1a232a';c.fillRect(0,0,96,512);
    for(let y=0;y<512;y+=5)line(c,0,y,96,y,2,'#35414a');
    line(c,6,0,6,512,3,'#879096',[6,5]);line(c,90,0,90,512,3,'#879096',[6,5]);
    c.fillStyle='#fa6b2c';c.fillRect(0,211,96,89);
    mark(c,14,221,68,'#1d2426');
  });
  return map;
}
