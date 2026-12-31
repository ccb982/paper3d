import * as THREE from 'three';
import { PIN_R, PIN_SIZE, PIVOT, TONGUE, TAU } from './PrintingWheel';

/** 盘面只有油墨是贴图，盘体、滚花、轴帽、销钉和拨片都有独立的立体轮廓。 */
export function paintPlate(map:THREE.CanvasTexture,labels:string[],materials:boolean) {
  const paper=map.image as HTMLCanvasElement, c=paper.getContext('2d')!;
  const scale=paper.width/440, slice=TAU/labels.length;
  c.setTransform(scale,0,0,scale,paper.width/2,paper.width/2);
  c.fillStyle='#11171d';
  c.fillRect(-220,-220,440,440);
  c.textBaseline='middle';
  c.textAlign='center';
  for(let i=0;i<labels.length;i++) {
    c.save();
    c.rotate(i*slice);
    const light=i%2===0;
    const lo=-Math.PI/2-slice*.5+.008, hi=-Math.PI/2+slice*.5-.008;
    const ink=light?'#14212d':'#fff6e4';
    c.beginPath();c.moveTo(0,0);c.arc(0,0,221,lo,hi);c.closePath();
    const g=c.createRadialGradient(0,0,62,0,0,221);
    g.addColorStop(0,light?'#777065':'#090e13');
    g.addColorStop(.16,light?'#e9dfc9':'#21303b');
    g.addColorStop(.75,light?'#faf6e8':'#2f414f');
    g.addColorStop(1,light?'#bcb5a6':'#1b2732');
    c.fillStyle=g;c.fill();
    c.strokeStyle=light?'#978a71':'#697788';
    c.lineWidth=1;
    c.beginPath();c.arc(0,0,198,lo+.015,hi-.015);c.stroke();
    for(let j=-8;j<=8;j++){
      c.save();c.rotate(slice*j/18);
      c.fillStyle=ink;
      c.fillRect(j%3?-0.6:-1.5,-214,j%3?1.2:3,j%3?6:11);
      c.restore();
    }
    c.fillStyle=ink;
    const parts=labels[i].split(' / ');
    c.font=materials?'bold 36px "Microsoft YaHei",sans-serif':'900 96px Arial,sans-serif';
    parts.forEach((s,j)=>c.fillText(s,0,-141+(j-(parts.length-1)*.5)*39,119));
    c.fillStyle=light?'#aa682e':'#ffb153';
    for(let j=0;j<3;j++) c.fillRect(j*8-10,-92,5,3);
    c.restore();
  }
  map.needsUpdate=true;
}

type Profile=[radius:number,z:number,color:number][];
const steel=0xb7bbc0, edge=0xeff3f3, iron=0x596774, dark=0x222c37, shadow=0x0d1117;
const brass=0xe79845, gold=0xffd282, amber=0xff9c1d, bronze=0x874317;

// 一条车削剖面生成整圈，横截面上的明暗是金属基色，实际反光由法向和灯光计算。
function lathe(profile:Profile, sides:number) {
  const geo=new THREE.LatheGeometry(profile.map(([r,z])=>new THREE.Vector2(r,z)),sides);
  geo.rotateX(Math.PI/2);
  const tint=profile.map(p=>new THREE.Color(p[2]));
  const colors=new Float32Array(geo.attributes.position.count*3);
  for(let i=0;i<colors.length/3;i++)tint[i%tint.length].toArray(colors,i*3);
  geo.setAttribute('color',new THREE.BufferAttribute(colors,3));
  return geo;
}

function badge() {
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=192;
  const c=canvas.getContext('2d')!;
  c.fillStyle='#19232b';c.fillRect(0,0,192,192);
  c.fillStyle='#ffb349';
  c.setTransform(1,0,-.2,1,18,0);
  c.fillRect(40,39,109,7);c.fillRect(40,140,109,7);
  c.font='900 78px Arial'; c.textAlign='center';
  c.fillStyle='#fff8eb';c.fillText('RP',96,122);
  const map=new THREE.CanvasTexture(canvas);
  map.colorSpace=THREE.SRGBColorSpace;
  return map;
}

export function buildMachine(scene:THREE.Scene,plate:THREE.CanvasTexture) {
  const base=new THREE.Group(), rotor=new THREE.Group(), lever=new THREE.Group();
  scene.add(base);
  base.add(rotor,lever);
  const metal=new THREE.MeshPhongMaterial({vertexColors:true,specular:0x8493a5,shininess:52});
  const graphite=new THREE.MeshPhongMaterial({color:dark,specular:0x62717c,shininess:18});
  const signal=new THREE.MeshBasicMaterial({color:0xffaa33});
  const ink=new THREE.MeshPhongMaterial({map:plate,specular:0x171519,shininess:18});
  const capMap=badge();
  function part(group:THREE.Group,geo:THREE.BufferGeometry,mat:THREE.Material=metal,z=0) {
    const m=new THREE.Mesh(geo,mat);
    group.add(m);
    m.position.z=z;
    return m;
  }
  // 同种小零件各用一次绘制调用，避免给手机提交上百个独立网格。
  function around(group:THREE.Group,geo:THREE.BufferGeometry,mat:THREE.Material,
    count:number,r:number,z:number,offset=0) {
    const m=new THREE.InstancedMesh(geo,mat,count);
    const pose=new THREE.Object3D();
    for(let i=0;i<count;i++){
      const a=TAU*i/count+offset;
      pose.rotation.z=-a;
      pose.position.set(r*Math.sin(a),r*Math.cos(a),z);
      pose.updateMatrix();
      m.setMatrixAt(i,pose.matrix);
    }
    group.add(m);
    return m;
  }

  // 固定铸铁底座，带散热槽和两圈铜边。
  part(base,lathe([[261,-96,shadow],[283,-88,dark],[289,-80,iron],[289,-68,dark],
    [291,-63,iron],[290,-58,steel],[284,-54,iron],[277,-54,dark],[274,-57,shadow],
    [269,-57,brass],[266,-57,bronze],[260,-60,shadow],[12,-60,shadow]],112));
  around(base,new THREE.BoxGeometry(9,4,12),graphite,88,289,-73);
  around(base,lathe([[6,-1,shadow],[6,2,steel],[4,4,iron],[2,4,dark],[1,1,shadow]],6),metal,24,282,-54);
  part(base,new THREE.RingGeometry(269,272,112),signal,-53);
  part(base,lathe([[37,-64,shadow],[37,12,steel],[28,17,iron]],48));

  // 带凹槽的旋转飞轮，轮缘滚花与侧壁一同旋转。
  part(rotor,lathe([[231,-53,dark],[256,-51,shadow],[265,-45,iron],[266,-41,steel],
    [266,-37,iron],[262,-35,dark],[262,-13,dark],[268,-11,iron],[268,-5,edge],
    [265,0,steel],[260,2,dark],[257,2,iron],[256,4,brass],[253,5,gold],[250,4,bronze],
    [248,3,shadow],[246,4,iron],[225,4,dark],[223,6,steel],[220,6,iron],[218,3,shadow],
    [1,3,shadow]],128));
  around(rotor,new THREE.BoxGeometry(7,5,19),graphite,112,263,-24);
  around(rotor,new THREE.BoxGeometry(14,3,5),signal,24,265,-17,TAU/48);
  part(rotor,new THREE.CircleGeometry(220,128),ink,4).receiveShadow=true;
  // 盘面分区与物理销钉都以十二点钟为第 0 格中心。
  around(rotor,lathe([[14,2,shadow],[14,6,bronze],[12,8,gold],[9,9,brass],
    [PIN_SIZE,11,bronze],[PIN_SIZE,29,brass],[8,31,gold],[8,34,bronze],
    [6,36,gold],[3,36,edge],[1,36,steel]],16),metal,6,PIN_R,0,TAU/12).castShadow=true;
  around(rotor,lathe([[4,3,dark],[4,5,steel],[3,6,iron],[1,6,shadow]],8),metal,24,PIN_R,0,TAU/48);
  const marker=part(rotor,new THREE.RingGeometry(224,231,32,Math.PI/3+.055,Math.PI/3-.11),signal,6);

  // 转子、固定轴帽和确认灯分层，近端的螺栓能遮住远端的盘面。
  part(rotor,lathe([[77,3,shadow],[75,10,dark],[72,13,steel],[65,14,iron],
    [59,14,dark],[57,21,brass],[54,22,gold],[50,22,dark],[1,22,shadow]],80)).castShadow=true;
  around(rotor,lathe([[4,1,shadow],[4,3,edge],[3,4,steel],[2,4,shadow]],6),metal,8,65,13);
  part(base,lathe([[50,21,shadow],[50,29,dark],[49,32,steel],[47,34,iron],
    [44,35,dark],[42,36,brass],[40,36,gold],[38,34,shadow],[1,34,shadow]],64));
  const cap=part(base,new THREE.CircleGeometry(39,64),new THREE.MeshBasicMaterial({map:capMap}),35);
  const confirm=part(base,new THREE.RingGeometry(53,59,96,Math.PI/2),signal,23);

  // 拨片底座从轮后绕到销钉上方，舌尖与销钉在同一深度相遇。
  const pillar=part(base,new THREE.BoxGeometry(44,21,98),graphite);
  pillar.position.set(0,287,-12);
  const pivot=part(base,lathe([[23,-8,dark],[23,0,steel],[20,3,iron],[16,3,shadow],
    [13,6,brass],[11,8,gold],[8,8,bronze],[8,10,iron],[1,10,steel]],32));
  pivot.position.set(0,PIVOT,39);
  lever.position.set(0,PIVOT,20);
  const outline=new THREE.Shape();
  outline.moveTo(-12,4); outline.lineTo(12,4); outline.lineTo(8,-25);
  outline.lineTo(3,-TONGUE);outline.lineTo(-3,-TONGUE);outline.lineTo(-8,-25);
  outline.closePath();
  const tongue=part(lever,new THREE.ExtrudeGeometry(outline,{depth:10,bevelSize:1.2,bevelThickness:1.4,bevelSegments:2}),
    new THREE.MeshPhongMaterial({color:amber,emissive:0x7e2101,specular:0xffcb66,shininess:22}));
  tongue.castShadow=true;
  const stripe=part(lever,new THREE.BoxGeometry(4,24,1),new THREE.MeshBasicMaterial({color:0xffefb8}));
  stripe.position.set(0,-31,12);
  const tick=part(base,new THREE.ConeGeometry(6,14,4),signal);
  tick.position.set(0,207,9);tick.rotation.z=Math.PI;

  return {rotor,lever,marker,cap,confirm,signal,capMap};
}
