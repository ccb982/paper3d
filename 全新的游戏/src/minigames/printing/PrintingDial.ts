import * as THREE from 'three';
import { TAU, type PrintingWheel } from './PrintingWheel';
import { buildMachine, paintPlate } from './PrintingWheelMesh';

/** 专用于印刷委托的透视机位。轮盘静止时只更新 DOM 发力条，不重绘 WebGL。 */
export class PrintingDial {
  private readonly scene=new THREE.Scene();
  private readonly camera=new THREE.PerspectiveCamera(24.5,1,500,2400);
  private readonly renderer:THREE.WebGLRenderer;
  private readonly plate:THREE.CanvasTexture;
  private readonly model:ReturnType<typeof buildMachine>;
  private readonly sizeObserver:ResizeObserver;
  private readonly plane=new THREE.Plane(new THREE.Vector3(0,0,1),-4);
  private readonly ray=new THREE.Raycaster();
  private readonly ndc=new THREE.Vector2();
  private readonly hit=new THREE.Vector3();
  private lastAngle=NaN;
  private lastPointer=0;
  private lastRest=0;
  private lastBroken=false;
  private slice=0;

  constructor(private canvas:HTMLCanvasElement) {
    this.renderer=new THREE.WebGLRenderer({canvas,antialias:true,alpha:true});
    this.renderer.setClearColor(0,0);
    this.camera.position.set(198,-693,1150);
    this.camera.lookAt(0,-31,0);
    this.camera.updateMatrixWorld();
    const light=(color:number,intensity:number,x:number,y:number,z:number)=>{
      const source=new THREE.DirectionalLight(color,intensity);
      source.position.set(x,y,z);
      this.scene.add(source);
      return source;
    };
    this.scene.add(new THREE.HemisphereLight(0xe1f1ff,0x978877,1.32));
    const key=light(0xfff1d7,2.1,-400,400,600);
    // 只有轴帽、销钉和拨片投影到盘面，移动时阴影随轮转动。
    this.renderer.shadowMap.enabled=true;
    this.renderer.shadowMap.type=THREE.PCFShadowMap;
    key.castShadow=true;
    Object.assign(key.shadow.camera,{left:-270,right:270,top:270,bottom:-270,near:460,far:1180});
    key.shadow.camera.updateProjectionMatrix();
    key.shadow.mapSize.set(512,512);
    key.shadow.bias=-.0004;
    key.shadow.radius=3;
    light(0xbcd9ff,1.34,6,2,2);
    light(0xffbc71,1.24,-3,-4,-2);
    const label=document.createElement('canvas');
    label.width=label.height=1024;
    this.plate=new THREE.CanvasTexture(label);
    this.plate.colorSpace=THREE.SRGBColorSpace;
    this.plate.anisotropy=Math.min(4,this.renderer.capabilities.getMaxAnisotropy());
    this.model=buildMachine(this.scene,this.plate);
    this.sizeObserver=new ResizeObserver(this.resize);
    this.sizeObserver.observe(canvas);
    canvas.addEventListener('webglcontextrestored',this.resize);
  }

  private resize=()=>{
    const {clientWidth:w,clientHeight:h}=this.canvas;
    if(w<1 || h<1)return;
    const scale=Math.min(2,Math.max(1.35,window.devicePixelRatio),1000/w);
    this.renderer.setSize(Math.round(w*scale),Math.round(h*scale),false);
    this.camera.aspect=w/h;
    this.camera.updateProjectionMatrix();
    this.renderer.render(this.scene,this.camera);
  };

  /** 将触点投回飞轮表面。直接用屏幕上的圆心计算会让前后两侧的角速度不一致。 */
  point(e:PointerEvent) {
    const r=this.canvas.getBoundingClientRect();
    this.ndc.set((e.clientX-r.left)/r.width*2-1,1-(e.clientY-r.top)/r.height*2);
    this.ray.setFromCamera(this.ndc,this.camera);
    const p=this.ray.ray.intersectPlane(this.plane,this.hit);
    return p?{angle:Math.atan2(-p.y,p.x),radius:Math.hypot(p.x,p.y)/268}:{angle:0,radius:0};
  }

  setFace(labels:string[],material:boolean) {
    this.lastAngle=NaN;
    this.slice=TAU/labels.length;
    paintPlate(this.plate,labels,material);
  }

  draw(w:PrintingWheel) {
    const progress=w.restProgress;
    if(this.lastAngle===w.angle && Math.abs(this.lastPointer-w.pointer)<.0005 &&
       this.lastRest===progress && this.lastBroken===w.broken)return;
    this.lastAngle=w.angle;
    this.lastPointer=w.pointer;
    this.lastRest=progress;
    this.lastBroken=w.broken;
    const {rotor,lever,marker,confirm,signal,cap}=this.model;
    rotor.rotation.z=-w.angle;
    rotor.rotation.x=w.broken ? .08+.04*Math.cos(w.angle*2) : 0;
    rotor.position.y=w.broken?-14:0;
    cap.rotation.z=w.broken?-.4:0;
    lever.rotation.z=w.broken?1.27:w.pointer;
    marker.visible=!w.broken;
    marker.rotation.z=-w.sector()*this.slice;
    signal.color.setHex(w.broken?0xf0391f:0xffae30);
    confirm.geometry.setDrawRange(0,Math.floor(progress*96)*6);
    if(this.camera.aspect===1)this.resize();
    else this.renderer.render(this.scene,this.camera);
  }

  dispose() {
    this.canvas.removeEventListener('webglcontextrestored',this.resize);
    this.sizeObserver.disconnect();
    const materials=new Set<THREE.Material>();
    this.scene.traverse(o=>{
      if(!(o instanceof THREE.Mesh))return;
      if(o instanceof THREE.InstancedMesh)o.dispose();
      o.geometry.dispose();
      if(Array.isArray(o.material))o.material.forEach(m=>materials.add(m));
      else materials.add(o.material);
    });
    materials.forEach(m=>m.dispose());
    this.plate.dispose();
    this.model.capMap.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}
