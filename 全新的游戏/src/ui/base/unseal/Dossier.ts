import * as THREE from 'three';
import { paintInsignia } from './UnsealRoom';
import { sheet } from './RewardArt';

const ease=THREE.MathUtils.smoothstep;
const ratio=.725;
export const DOSSIER_END=4.87;

function insignia(c:CanvasRenderingContext2D,x:number,y:number,size:number){
  c.save();c.translate(x,y);c.scale(size/600,size/600);paintInsignia(c);c.restore();
}

function cover(){
  const c=sheet(464,640);
  const paper=c.createLinearGradient(80,-20,410,655);
  for(const [p,color] of ['#303639','#0c1114','#101618','#1d2429','#0a0e12'].entries())paper.addColorStop(p/4,color);
  c.fillStyle=paper;c.fillRect(0,0,464,640);
  c.strokeStyle='#ffffff24';c.strokeRect(2,2,460,636);
  c.fillStyle='#0005';c.fillRect(11,0,2,640);c.fillStyle='#ffffff0b';c.fillRect(14,0,1,640);
  const tab=c.createLinearGradient(450,0,464,0);
  tab.addColorStop(0,'#07283c');tab.addColorStop(.32,'#49d4ff');tab.addColorStop(1,'#009deb');
  c.fillStyle=tab;c.fillRect(448,221,16,155);
  insignia(c,333,510,224);
  // 纸纤维和磨损只在建材质时生成，不使用抽奖的随机数流。
  let seed=922;
  const random=()=>(seed=Math.imul(seed,16807)>>>0)/4294967296;
  for(let i=0;i<22000;i++){
    c.fillStyle=i%2?'#d1daed11':'#00000023';
    c.fillRect(random()*464,random()*640,random()*3+.3,random()*1.8);
  }
  return c.canvas;
}

function record(){
  const c=sheet(696,960);
  const ink='#181a1d', yellow='#ffde20';
  const rect=(x:number,y:number,w:number,h:number,color=ink)=>{c.fillStyle=color;c.fillRect(x,y,w,h)};
  const print=(text:string,x:number,y:number,size:number,color=ink)=>{
    c.font='bold '+size+'px monospace';c.fillStyle=color;c.fillText(text,x,y);
  };
  rect(0,0,696,960,'#f7f6f0');
  c.strokeStyle='#535657';c.lineWidth=2;c.strokeRect(17,16,662,926);
  rect(18,18,524,58);rect(18,93,196,27,yellow);
  print('R.I.  //  SUPPLY RECORD',30,39,16,'white');
  for(let i=0;i<42;i++)rect(34+i*12,47,3+i%7,21,'white');
  print('CONFIDENTIAL',35,113,18);insignia(c,605,74,143);
  for(let i=0;i<3;i++){
    rect(32+i*131,143,123,161,['#626767','#16181b','#151619'][i]);
    print(['ID.','SCAN','X⁺'][i],47+i*131,223,32,'#f8f7ee');
    print('FILE  /  0'+(i+1),40+i*131,297,15,'#f8f7ee');
  }
  rect(431,136,222,23);print('R.I.  /  DATABASE',441,153,15,'white');
  rect(434,159,13,313,yellow);rect(33,902,624,18,yellow);
  // 两列密排登记表，推镜时也保留细小的栏线。
  for(const [x,y,w,n] of [[32,317,388,44],[454,171,205,55]]){
    for(let i=0;i<n;i++){
      const row=y+i*13;
      rect(x,row,w,i%11===0?5:1,'#565656');
      if(i%11===0)continue;
      for(let j=0;j<4;j++){
        rect(x+w*j/4,row,1,13,'#848484');
        const len=3+(i*37+j*13)%8;
        for(let k=0;k<len;k++)rect(x+5+w*j/4+k*3,row+3,1+(k%3),6,'#282930');
      }
    }
  }
  c.save();c.translate(195,687);c.rotate(-.64);
  rect(-90,-138,184,279);rect(-79,-125,162,253,'#fff');rect(-73,-117,150,238);
  rect(-73,-30,150,57,'#22b8ea');insignia(c,0,0,152);c.restore();
  rect(32,667,235,233);rect(39,674,221,219,'white');
  for(let i=0;i<33;i++)for(let j=0;j<33;j++){
    if((i*311+j*37+i*j*17)%13<6)rect(49+i*6,684+j*6,6,6);
  }
  for(const [x,y] of [[49,684],[205,684],[49,840]]){
    rect(x,y,42,42);rect(x+6,y+6,30,30,'white');rect(x+12,y+12,18,18);
  }
  return c.canvas;
}

function leaf(canvas:HTMLCanvasElement){
  const map=new THREE.CanvasTexture(canvas);
  map.colorSpace=THREE.SRGBColorSpace;map.anisotropy=4;
  const face=new THREE.MeshBasicMaterial({map});
  const edge=new THREE.MeshBasicMaterial({color:0x525254});
  return new THREE.Mesh(new THREE.BoxGeometry(ratio,1,.007),[edge,edge,edge,edge,face,face]);
}

/** 档案从真实布面后飞出。十连的内页共享一份纸张网格和印刷纹理。 */
export class Dossier {
  readonly root=new THREE.Group();
  private readonly folder=leaf(cover());
  private readonly page=leaf(record());
  private readonly stack:ReturnType<typeof leaf>[]=[];
  private count=1;
  private readonly origin=new THREE.Vector3();

  constructor(){
    this.root.visible=false;
    // 夹背也盖住登记表，翻转经过相机前不会先露出倒置的内页。
    this.page.material[5]=this.folder.material[4];
    this.root.add(this.folder,this.page);
  }

  prepare(count:number){
    this.count=count;
    while(this.stack.length<count-1){
      const copy=this.page.clone();
      this.stack.push(copy);
      this.root.add(copy);
    }
    this.stack.forEach(p=>p.visible=false);
    this.page.scale.setScalar(1);
  }

  // 封套左滑时后九张留在原处。只有最前面一张掠过镜头。
  private spread(t:number,aspect:number){
    const {folder,page}=this;
    const open=ease(t,2.84,3.16),fan=1-(1-ease(t,3.14,3.61))**3;
    const off=ease(t,3.81,4.13);
    const zoom=ease(t,4.34,4.95)**2;
    const width=Math.min(1,aspect/1.88);
    const x=.125*open;
    folder.position.set(-.105*open-(aspect+.85)*off,.019*open-.1*off,.025+.11*off);
    folder.rotation.z=.102*open+.11*off;
    for(let i=1;i<this.count;i++){
      const copy=this.stack[i-1],f=i/(this.count-1);
      copy.visible=fan>0;
      copy.position.set(x+width*f*.744*fan,(.008+.029*Math.sin(i*4.3))*fan,-.011*i);
      copy.rotation.z=(.105*Math.sin(i*2.92)-.038)*fan;
    }
    page.position.set(x-.08*zoom,.008*fan-.51*zoom,1.83*zoom);
    page.rotation.z=-.073*fan+.069*zoom;
    page.scale.setScalar(1+1.36*zoom);
  }

  stamp(image:HTMLCanvasElement|null){
    const map=this.page.material[4].map!;
    const c=(map.image as HTMLCanvasElement).getContext('2d')!;
    c.fillStyle='#626767';c.fillRect(32,143,123,132);
    if(image){
      c.save();c.filter='grayscale(1) contrast(1.3)';c.globalAlpha=.65;
      const scale=Math.min(118/image.width,130/image.height);
      c.translate(94,209);c.scale(scale,scale);c.drawImage(image,-image.width/2,-image.height/2);c.restore();
    }else{
      insignia(c,94,209,112);
    }
    map.needsUpdate=true;
  }

  update(t:number,camera:THREE.PerspectiveCamera,seam:THREE.Vector3){
    const {root,folder,page}=this;
    root.visible=t>.32 && t<DOSSIER_END;
    if(!root.visible)return;
    const fly=ease(t,.32,1.24),settle=ease(t,1.28,2.23);
    const crack=ease(t,2.8,3.24),pull=ease(t,3.34,3.83),slide=ease(t,3.78,4.18);
    const multi=this.count>1;
    const zoom=multi?0:Math.pow(ease(t,4.22,4.93),2.25);
    const p=camera.worldToLocal(this.origin.copy(seam));
    const d=THREE.MathUtils.lerp(-p.z,3.8,fly)-.33*settle-2.95*zoom;
    const frame=2*d*Math.tan(THREE.MathUtils.degToRad(camera.fov*.5));
    const bob=Math.sin(t*4.8)*.008;
    const x=-.09*fly*(1-settle)-.035*settle+(multi?-.056*settle:.035*slide);
    const y=.14*fly*(1-settle)+.024*settle+bob-.30*zoom;
    root.position.set(p.x*(1-fly)+frame*x,p.y*(1-fly)+frame*y,-d);
    camera.localToWorld(root.position);
    root.quaternion.copy(camera.quaternion);
    root.rotateZ(.18*(1-fly)+.093*Math.sin((t-1.38)*5.3)*Math.exp(-Math.max(0,t-1.4)*2)+(multi?0:-.03*pull+.045*slide));
    root.rotateY(.48*Math.sin(fly*Math.PI)+.09*Math.sin(6*t)*(1-settle));
    root.rotateX(-3.64*(1-ease(t,.34,1.17))+.12*Math.sin(6*t)*(1-settle));
    const fit=Math.min(1,camera.aspect/.95);
    root.scale.setScalar(frame*(.16+.43*fly+.146*settle+.09*Math.sin(Math.PI*fly))*fit/(1-.89*zoom));
    folder.material[4].color.setScalar(.85+.15*Math.sin(fly*8.7));
    if(multi){this.spread(t,camera.aspect);return}
    // 内页先露边，再反向抽出。封套脱手后滑出取景范围。
    folder.position.set(-.081*crack-.123*pull-(camera.aspect+.84)*slide,.023*crack-.15*slide,.025+.24*slide);
    folder.rotation.z=.094*crack+.11*slide;
    page.position.set(.03*crack+.105*pull-.135*slide,0,0);
    page.rotation.z=-.122*pull+.112*slide;
  }
}
