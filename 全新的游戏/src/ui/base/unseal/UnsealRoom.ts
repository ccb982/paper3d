import * as THREE from 'three';

function map(n:number,draw:(c:CanvasRenderingContext2D)=>void) {
  const canvas=document.createElement('canvas');canvas.width=canvas.height=n;
  draw(canvas.getContext('2d')!);
  const t=new THREE.CanvasTexture(canvas);
  t.colorSpace=THREE.SRGBColorSpace;t.anisotropy=4;
  return t;
}

// 舰内接收台，环带、导轨和安全漆烘在一张运行时生成的台面上。
function deck(){
  return map(1024,c=>{
    const g=c.createRadialGradient(512,512,120,512,512,512);
    g.addColorStop(0,'#263640');g.addColorStop(.67,'#233039');g.addColorStop(1,'#0e1821');
    c.fillStyle=g;c.fillRect(0,0,1024,1024);
    c.translate(512,512);
    const arc=(r:number,w:number,ink:string,start=0,end=Math.PI*2)=>{
      c.beginPath();c.strokeStyle=ink;c.lineWidth=w;c.arc(0,0,r,start,end);c.stroke();
    };
    for(let i=-6;i<7;i++){
      c.fillStyle='#56647030';
      c.fillRect(i*78,-506,1,1012);c.fillRect(-506,i*78,1012,1);
    }
    for(const r of [329,344,436,452,496]){
      arc(r,5,'#0a121ae0');arc(r+3,1.5,'#9ecad361');
    }
    arc(463,2,'#67858a');
    for(let i=0;i<120;i++){
      c.rotate(Math.PI/60);
      c.fillStyle=i%5===0?'#a4bdba':'#57707a';
      c.fillRect(-1.5,466,3,i%5===0?14:6);
    }
    for(let i=0;i<12;i++){
      c.rotate(Math.PI/6);
      arc(444,3,i%3===0?'#f79048':'#7da7a8',.027,.496);
      c.fillStyle='#0d1821';c.fillRect(-2,345,4,114);
      arc(485,9,'#060d12',.09,.42);
      arc(485,5,i%3===0?'#ffa24d':'#9dd8db',.096,.413);
      if(i%3===1){
        for(let j=0;j<8;j++){
          c.save();c.rotate(.07+j*.041);c.transform(1,0,.42,1,-167,0);
          c.fillStyle='#b5723c';c.fillRect(-4,391,9,22);c.restore();
        }
      }
    }
  });
}
function hangar(){
  return map(768,c=>{
    const grad=c.createLinearGradient(0,0,0,768);
    grad.addColorStop(0,'#02070c');grad.addColorStop(.66,'#172934');grad.addColorStop(1,'#080f16');
    c.fillStyle=grad;c.fillRect(0,0,768,768);
    for(let i=0;i<18;i++){
      const x=i*48;
      c.fillStyle='#03101b80';c.fillRect(x+3,340,42,385);
      c.fillStyle='#6b909e22';c.fillRect(x+4,340,1,383);
      c.fillStyle='#53768255';c.fillRect(x+12,622,25,2);
      if(i%2===1){
        c.shadowColor='#95eaff';c.shadowBlur=22;
        c.fillStyle='#83b2c4';c.fillRect(x+8,629,33,2);c.shadowBlur=0;
      }
      for(let j=0;j<6;j++){c.fillStyle='#19313b';c.fillRect(x+8,652+j*7,32,2)}
    }
    const fog=c.createRadialGradient(384,669,0,384,669,283);
    fog.addColorStop(0,'#6f9baa9c');fog.addColorStop(1,'#2e526100');
    c.fillStyle=fog;c.fillRect(0,0,768,768);
  });
}

export class UnsealRoom {
  readonly scene=new THREE.Scene();
  readonly camera=new THREE.PerspectiveCamera(33,1,.08,55);
  readonly shadow=new THREE.Mesh(new THREE.PlaneGeometry(5.6,3.8),new THREE.MeshBasicMaterial({
    transparent:true,depthWrite:false,map:map(256,c=>{
      const g=c.createRadialGradient(128,128,30,128,128,128);
      g.addColorStop(0,'#020307ff');g.addColorStop(.49,'#010308e8');g.addColorStop(1,'#02030800');
      c.fillStyle=g;c.fillRect(0,0,256,256);
    }),
  }));
  private readonly seal=new THREE.MeshBasicMaterial({color:0xffcf83,side:THREE.DoubleSide});
  private readonly cards:THREE.Group[]=[];
  constructor(){
    const s=this.scene;
    s.background=new THREE.Color(0x08111a);
    s.fog=new THREE.FogExp2(0x101c26,.036);
    const wall=new THREE.Mesh(new THREE.PlaneGeometry(34,14),new THREE.MeshBasicMaterial({map:hangar()}));
    wall.position.set(0,6.04,-4.8);s.add(wall);
    const floor=new THREE.Mesh(new THREE.PlaneGeometry(35,35),new THREE.MeshStandardMaterial({
      color:0x13222c,roughness:.67,metalness:.12,
    }));
    floor.position.y=-.785;floor.rotation.x=-Math.PI/2;s.add(floor);
    const disk=new THREE.Mesh(new THREE.CircleGeometry(3.08,96),new THREE.MeshBasicMaterial({map:deck()}));
    disk.position.y=-.708;disk.rotation.x=-Math.PI/2;s.add(disk);
    const pedestal=new THREE.Mesh(new THREE.CylinderGeometry(3.08,3.18,.067,96),new THREE.MeshStandardMaterial({color:0x1f3340}));
    pedestal.position.y=-.745;s.add(pedestal);
    this.shadow.position.y=-.705;this.shadow.rotation.x=-Math.PI/2;s.add(this.shadow);
    s.add(new THREE.HemisphereLight(0xcde5ff,0xa0b1c3,1.23));
    for(const [color,brightness,x,y,z] of [
      [0xffe6cd,2.25,-3,5,3],[0x9bdefe,3.65,2,2,-3],[0xff9d55,1.3,-4,.7,-1],
    ]){
      const lamp=new THREE.DirectionalLight(color,brightness);lamp.position.set(x,y,z);s.add(lamp);
    }
    const chassis=new THREE.BoxGeometry(.58,.82,.026);
    const skin=new THREE.MeshStandardMaterial({color:0x253442,metalness:.35,roughness:.46});
    const stripe=new THREE.BoxGeometry(.46,.045,.035);
    const frame=new THREE.BoxGeometry(.61,.85,.018);
    for(let i=0;i<10;i++){
      const card=new THREE.Group();
      const body=new THREE.Mesh(chassis,skin);
      const border=new THREE.Mesh(frame,this.seal);
      card.add(border,body);
      for(const y of [.31,-.31]){
        const bar=new THREE.Mesh(stripe,this.seal);bar.position.y=y;card.add(bar);
      }
      for(let k=-1;k<2;k++){
        const icon=new THREE.Mesh(stripe,this.seal);
        icon.position.x=k*.094;icon.rotation.z=1.12;icon.scale.x=.52;card.add(icon);
      }
      card.visible=false;this.cards.push(card);s.add(card);
    }
  }
  updateCamera(aspect:number,open:number){
    const cam=this.camera, d=Math.max(6.64,8.45/aspect)*(1-.072*open);
    cam.aspect=aspect;
    const angle=.526+.134*open;
    cam.position.set(.22,d*Math.sin(angle),d*Math.cos(angle));
    cam.lookAt(0,.075+.19*open,0);cam.updateProjectionMatrix();cam.updateMatrixWorld();
  }
  reveal(t:number,count:number,tone:number,origin:THREE.Vector3){
    this.seal.color.setHex(tone);
    for(let i=0;i<this.cards.length;i++){
      const a=THREE.MathUtils.clamp((t-.033*i)/.57,0,1);
      const card=this.cards[i];card.visible=i<count&&a>0;
      if(!card.visible)continue;
      const f=1-(1-a)**3;
      const offset=count<=1?0:i/(count-1)-.5;
      card.position.copy(origin);
      card.position.x+=offset*3.14*f;
      card.position.y+=(1.21-.89*offset*offset)*f-.17;
      card.position.z+=.027*i+.09*a;
      card.scale.setScalar((count===1?1.14:.80)*Math.min(1,a*4));
      card.rotation.set(-.45,1.06*(1-f)+offset*.34,-offset*.89*f);
    }
  }
}
