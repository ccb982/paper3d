// 游戏舰船航程：纯表现层。出击借用基地太空背景；返航只创建一次同源背景几何。
// 独立镜头不创建战场实体、不改存档，不增加音乐。
import * as THREE from 'three';
import { ShipRenderer } from '../../entity/ship/ShipRenderer';
import { createSpaceBackdrop, type SpaceBackdrop } from '../../services/render/SpaceBackdrop';
import { updateRoomTime } from '../../services/render/RoomSurfaceMaterial';
import { getCloudNoiseTexture } from '../../services/fx/cloudNoise';

export const DEPARTURE_DURATION=10.6;
export const RETURN_DURATION=8.8;
export type FlightDirection='outbound'|'return';
const SPACE_END=6.1;
const ease=(v:number)=>THREE.MathUtils.smoothstep(v,0,1);

/** Clip-space atmospheric view. Uses the existing shared cloud density texture.
 * One draw, no new cloud solver, texture or per-frame geometry. */
function atmosphereMaterial():THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms:{uCloud:{value:null},uHasCloud:{value:0},uTime:{value:0},uDepth:{value:0},uHeat:{value:0},uShip:{value:new THREE.Vector2(.5,.5)}},
    depthWrite:false,depthTest:false,
    vertexShader:`varying vec2 vUv; void main(){vUv=uv;gl_Position=vec4(position.xy,0.9999,1.);}`,
    fragmentShader:`
      varying vec2 vUv; uniform sampler2D uCloud;
      uniform float uHasCloud,uTime,uDepth,uHeat; uniform vec2 uShip;
      float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
      float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
      void main(){
        vec2 uv=vUv;
        vec3 upper=mix(vec3(.015,.055,.14),vec3(.07,.23,.50),uDepth);
        vec3 horizon=mix(vec3(.29,.52,.75),vec3(.55,.72,.84),uDepth);
        float h=exp(-pow((uv.y-.21)*2.5,2.0));
        vec3 col=mix(upper,horizon,h);
        vec2 p=vec2(uv.x/(.65+uv.y*.50),uv.y*1.5)+vec2(uTime*.044,-uTime*.038);
        float cloud=noise(p*6.)*.66+noise(p*13.)*.34;
        if(uHasCloud>.5)cloud=texture2D(uCloud,fract(p)).a*.75+texture2D(uCloud,fract(p*1.9+.21)).a*.25;
        float field=smoothstep(.18,.64,cloud)*(1.-smoothstep(.42,.95,uv.y));
        col=mix(col,vec3(.77,.86,.93),field*.80);
        // Warm, very soft compression glow at the beginning of the atmospheric shot.
        vec2 d=(uv-uShip)*vec2(1.7,1.);
        float wake=exp(-dot(d*vec2(4.,10.),d*vec2(4.,10.)))*uHeat;
        col+=vec3(.82,.24,.04)*wake*.36;
        col=mix(col,vec3(.71,.82,.91),exp(-pow((uv.y-.15)*5.,2.))*.12);
        gl_FragColor=vec4(col,1.);
        #include <colorspace_fragment>
      }`,
  });
}

export class DepartureSequence {
  private readonly scene=new THREE.Scene();
  private readonly camera=new THREE.PerspectiveCamera(42,1,.1,320);
  private readonly ship:ShipRenderer;
  private readonly overlay:HTMLDivElement;
  private readonly blackout:HTMLDivElement;
  private readonly title:HTMLDivElement;
  private readonly path=new THREE.CubicBezierCurve3(
    new THREE.Vector3(-17,8,10),new THREE.Vector3(-24,9,-4),
    new THREE.Vector3(-11,5,-24),new THREE.Vector3(4,0,-33));
  private readonly airPath=new THREE.CubicBezierCurve3(
    new THREE.Vector3(-14,7,-5),new THREE.Vector3(-11,5,-12),
    new THREE.Vector3(0,-1,-18),new THREE.Vector3(9,-5,-24));
  private readonly pos=new THREE.Vector3();
  private readonly dir=new THREE.Vector3();
  private readonly look=new THREE.Vector3();
  private readonly projected=new THREE.Vector3();
  private readonly earth:THREE.Mesh;
  private readonly dome:THREE.Mesh;
  private readonly stars:THREE.Points;
  private readonly atmosphere:THREE.Mesh<THREE.PlaneGeometry,THREE.ShaderMaterial>;
  private readonly sun:THREE.DirectionalLight;
  private readonly ownedBackdrop:SpaceBackdrop|null;
  private readonly baseTime:number;
  readonly duration:number;
  private t=0;
  private disposed=false;

  constructor(backdrop:SpaceBackdrop|null,private readonly direction:FlightDirection='outbound',installed:readonly string[]=[]) {
    this.duration=direction==='return'?RETURN_DURATION:DEPARTURE_DURATION;
    this.ownedBackdrop=backdrop?null:createSpaceBackdrop(new THREE.Scene());
    const source=backdrop??this.ownedBackdrop!;
    this.dome=source.dome.clone(false);this.stars=source.stars.clone(false);
    this.earth=source.earth.clone(false);
    this.earth.position.set(5,-3,-60);
    this.scene.background=new THREE.Color(0x03060b);
    this.scene.add(this.dome,this.stars,this.earth);
    this.baseTime=Number((source.earth.material as THREE.ShaderMaterial).uniforms.uTime?.value??0);
    this.atmosphere=new THREE.Mesh(new THREE.PlaneGeometry(2,2),atmosphereMaterial());
    this.atmosphere.frustumCulled=false;this.atmosphere.renderOrder=-100;this.scene.add(this.atmosphere);
    this.scene.add(new THREE.HemisphereLight(0xb8d6f1,0x243047,1.1));
    this.sun=new THREE.DirectionalLight(0xffe7cc,2.4);this.sun.position.set(-30,40,20);this.scene.add(this.sun);
    const rim=new THREE.DirectionalLight(0x6abfff,.85);rim.position.set(18,10,-38);this.scene.add(rim);
    this.ship=new ShipRenderer(this.scene,1.4,installed);

    this.overlay=document.createElement('div');this.overlay.className='departure-sequence';
    Object.assign(this.overlay.style,{position:'fixed',inset:'0',zIndex:'12000',pointerEvents:'auto',overflow:'hidden'});
    const bars=document.createElement('div');
    Object.assign(bars.style,{position:'absolute',inset:'0',borderTop:'min(5vh,34px) solid #05080c',borderBottom:'min(5vh,34px) solid #05080c',pointerEvents:'none',boxSizing:'border-box'});
    this.title=document.createElement('div');
    Object.assign(this.title.style,{position:'absolute',left:'5%',bottom:'calc(5vh + 16px)',color:'#d2dee7',font:'600 13px "Microsoft YaHei", sans-serif',letterSpacing:'4px',borderLeft:'2px solid #d9ad73',padding:'6px 12px',textShadow:'0 1px 8px #000',pointerEvents:'none'});
    this.blackout=document.createElement('div');
    Object.assign(this.blackout.style,{position:'absolute',inset:'0',background:'#04070b',opacity:'1',pointerEvents:'none'});
    this.overlay.append(bars,this.title,this.blackout);
    document.body.appendChild(this.overlay);
    this.overlay.addEventListener('contextmenu',this.onContextMenu);
    this.applyFrame(0);
  }
  private onContextMenu=(e:MouseEvent):void=>e.preventDefault();

  private applyFrame(t:number):void{
    const progress=THREE.MathUtils.clamp(t/this.duration,0,1);
    const rev=this.direction==='return';
    const timeline=(rev?1-progress:progress)*DEPARTURE_DURATION;
    const air=timeline>=SPACE_END;
    this.dome.visible=this.stars.visible=this.earth.visible=!air;
    this.atmosphere.visible=air;
    let stage=0;
    if(!air){
      stage=THREE.MathUtils.clamp(timeline/SPACE_END,0,1);
      const p=Math.pow(stage,1.45);
      this.path.getPoint(p,this.pos);this.path.getTangent(p,this.dir);
      const d=ease(stage);
      this.camera.position.set(7-6*d,12-5*d,43-17*d);
      this.look.set(-2+5*d,0,-50);
      this.title.textContent=rev?'航行中  /  返回罗德岛号':'航行中  /  接近地球';
      this.sun.color.setHex(0xffe7cc);this.sun.intensity=2.4;
    }else{
      stage=THREE.MathUtils.clamp((timeline-SPACE_END)/(DEPARTURE_DURATION-SPACE_END),0,1);
      this.airPath.getPoint(stage,this.pos);this.airPath.getTangent(stage,this.dir);
      this.camera.position.set(3+stage*3,9-stage*2,31-stage*5);
      this.look.set(-2+stage*4,-2-stage*1.5,-18);
      this.title.textContent=rev?'爬升中  /  脱离大气层':(stage<.38?'再入中  /  大气层':'下降中  /  穿越云层');
      this.sun.color.setHex(stage<.3&&!rev?0xffc49b:0xe7efff);this.sun.intensity=2.8;
      const mat=this.atmosphere.material;
      const cloud=getCloudNoiseTexture();
      mat.uniforms.uCloud.value=cloud;mat.uniforms.uHasCloud.value=cloud?1:0;
      mat.uniforms.uTime.value=timeline;mat.uniforms.uDepth.value=stage;
      mat.uniforms.uHeat.value=rev?0:1-THREE.MathUtils.smoothstep(stage,.12,.65);
    }
    this.camera.lookAt(this.look);
    this.camera.updateMatrixWorld(true);
    if(air){
      this.projected.copy(this.pos).project(this.camera);
      this.atmosphere.material.uniforms.uShip.value.set(this.projected.x*.5+.5,this.projected.y*.5+.5);
    }
    if(rev)this.dir.negate();
    const yaw=Math.atan2(this.dir.x,this.dir.z);
    const pitch=Math.atan2(this.dir.y,Math.hypot(this.dir.x,this.dir.z));
    this.ship.setPosition(this.pos.x,this.pos.y,this.pos.z);
    this.ship.setAttitude(yaw,pitch,.15*Math.sin(Math.PI*stage)*(rev?-1:1));
    this.ship.setThrottle(.35+.65*ease(rev?progress:stage));
    updateRoomTime(this.baseTime+t*.32);

    const fadeIn=1-THREE.MathUtils.smoothstep(t,0,.45);
    const fadeOut=THREE.MathUtils.smoothstep(t,this.duration-.70,this.duration);
    // Brief atmospheric haze masks the camera scale cut, without a strobe.
    const haze=1-THREE.MathUtils.smoothstep(Math.abs(timeline-SPACE_END),.055,.44);
    const black=Math.max(fadeIn,fadeOut);
    this.blackout.style.background=haze>black?'#c9e1ef':'#04070b';
    this.blackout.style.opacity=String(Math.max(black,haze));
    this.title.style.opacity=String((1-black)*(1-haze));
  }
  update(dt:number):boolean{
    if(this.disposed)return true;
    this.t=Math.min(this.duration,this.t+Math.max(0,Math.min(dt,.15)));
    this.applyFrame(this.t);
    return this.t>=this.duration;
  }
  render(renderer:THREE.WebGLRenderer):void{
    if(this.disposed)return;
    const canvas=renderer.domElement;
    const aspect=canvas.width/Math.max(1,canvas.height);
    if(this.camera.aspect!==aspect){this.camera.aspect=aspect;this.camera.updateProjectionMatrix();}
    const prev=renderer.autoClear;
    renderer.autoClear=true;
    renderer.setRenderTarget(null);
    try{renderer.render(this.scene,this.camera);}finally{renderer.autoClear=prev;}
  }
  dispose():void{
    if(this.disposed)return;
    this.disposed=true;
    this.overlay.removeEventListener('contextmenu',this.onContextMenu);this.overlay.remove();
    this.ship.dispose();
    this.atmosphere.geometry.dispose();this.atmosphere.material.dispose();
    this.scene.clear();
    this.ownedBackdrop?.dispose();
  }
}
