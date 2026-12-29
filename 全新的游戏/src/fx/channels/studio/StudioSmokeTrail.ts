// World-space adapter for the released Studio smoke unit. One batch, same package
// vertex motion, fragment density, shared cloud textures; no second smoke shader.
import * as THREE from 'three';
import {worldVertexShader,worldFragmentShader} from './studioWorldShader';
import {WARP_MODES,DEFAULT_WARP} from '../../studio-v6/runtime/warpModes';
import {FRACTAL_SCALE} from '../../studio-v6/runtime/fractal';
import {builtinSmokeLook} from './catalog';
import type {Look} from '../../studio-v6/presets';
import type {StudioCloudFrame} from '../StudioChannel';
import type {FxFrame} from '../../runtime/FxFrame';

export interface TrailVisualSource {
  readonly isActive:boolean;
  readonly position:{x:number;y:number;z:number};
  readonly velocity:{x:number;y:number;z:number};
  /** Optional visual-only variation; ordinary smoke trails keep their existing look. */
  readonly smokeScale?:number;
  readonly smokeOpacity?:number;
  readonly smokeDensity?:number;
}
type Sources=()=>Iterable<TrailVisualSource>;
const CAP=256,INTERVAL=.055;
type Puff={x:number;y:number;z:number;vx:number;vy:number;vz:number;born:number;life:number;scale:number;seed:number;angle:number;opacity:number;density:number};
const attrs=['aPose','aColor','aStyle','aTime','aPowerWarp','aRig','aRig2'] as const;
export class StudioSmokeTrail {
  private readonly sources=new Set<Sources>();
  private readonly puffs:Puff[]=[];
  private readonly visible:{p:Puff;pixels:number;depth:number;near:boolean}[]=[];
  private readonly geometry=new THREE.InstancedBufferGeometry();
  private readonly material:THREE.ShaderMaterial;
  readonly mesh:THREE.Mesh<THREE.InstancedBufferGeometry,THREE.ShaderMaterial>;
  private readonly defaultLook=builtinSmokeLook();
  private full=false;
  private time=0;
  private accum=0;
  constructor(scene:THREE.Scene,private cloudFrame?:()=>StudioCloudFrame,private lookProvider?:()=>Look){
    const plane=new THREE.PlaneGeometry(1,1);
    this.geometry.setAttribute('position',plane.getAttribute('position'));
    this.geometry.setAttribute('uv',plane.getAttribute('uv'));
    this.geometry.setIndex(plane.index);plane.dispose();
    for(const name of attrs)this.geometry.setAttribute(name,new THREE.InstancedBufferAttribute(new Float32Array(CAP*4),4).setUsage(THREE.DynamicDrawUsage));
    for(const name of ['aWorldOrigin','aWorldRight','aWorldUp'])this.geometry.setAttribute(name,new THREE.InstancedBufferAttribute(new Float32Array(CAP*3),3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('aReleaseSeed',new THREE.InstancedBufferAttribute(new Float32Array(CAP),1).setUsage(THREE.DynamicDrawUsage));
    this.geometry.instanceCount=0;
    this.material=new THREE.ShaderMaterial({vertexShader:worldVertexShader,fragmentShader:worldFragmentShader,transparent:true,depthWrite:false,depthTest:true,
      side:THREE.DoubleSide,toneMapped:false,uniforms:{
        uKind:{value:3},uClock:{value:0},uParticles:{value:1},uAspect:{value:1},uFtx:{value:false},uLiveFtx:{value:false},
        uImage:{value:null},uPalettes:{value:null},uBox:{value:new THREE.Vector4()},
        uCur:{value:null},uPrev:{value:null},uBlend:{value:1},uCloud:{value:false},
        uLite:{value:true},uNoiseView:{value:false},uMaterialSeed:{value:0}
      }});
    this.material.forceSinglePass=true;
    this.mesh=new THREE.Mesh(this.geometry,this.material);
    this.mesh.name='StudioSmokeTrail';this.mesh.visible=false;this.mesh.frustumCulled=false;this.mesh.renderOrder=19;
    scene.add(this.mesh);
  }
  register(sources:Sources){this.sources.add(sources);return ()=>this.sources.delete(sources);}
  private hide(){this.mesh.visible=false;this.geometry.instanceCount=0;}
  update(dt:number,frame:FxFrame,emitSources=true){
    if(dt<=0||!Number.isFinite(dt))return;
    if(!this.puffs.length){
      let active=false;
      if(emitSources)for(const sources of this.sources)for(const s of sources())if(s.isActive){active=true;break;}
      if(!active){this.time=0;this.accum=0;this.hide();return;}
    }
    this.time+=dt;this.accum+=dt;
    const emit=this.accum>=INTERVAL;
    if(emit)this.accum%=INTERVAL;
    if(emit&&emitSources)for(const sources of this.sources)for(const s of sources()){
      if(!s.isActive)continue;
      const p=s.position,v=s.velocity;
      // This is a visual-only emitter: no simulation/control changes.
      const speed=Math.hypot(v.x,v.y,v.z);if(speed<3)continue;
      if(!frame.visible(p.x,p.y,p.z,3))continue;
      const pixels=frame.pixels(p.x,p.y,p.z,.8);
      if(!frame.near(p.x,p.y,p.z,3)&&(pixels<3||(pixels<36&&Math.random()<.65)))continue;
      if(this.puffs.length>=CAP)continue;
      this.puffs.push({x:p.x-v.x/speed*.45+(Math.random()-.5)*.18,y:p.y-v.y/speed*.45+(Math.random()-.5)*.18,
        z:p.z-v.z/speed*.45+(Math.random()-.5)*.18,vx:-v.x*.07+(Math.random()-.5)*.5,
        vy:.18+Math.random()*.30,vz:-v.z*.07+(Math.random()-.5)*.5,born:this.time,life:.9+Math.random()*.5,
        scale:(.7+Math.random()*.5)*(s.smokeScale??1),seed:Math.random(),angle:(Math.random()-.5)*1.1,opacity:s.smokeOpacity??1,density:s.smokeDensity??1});
    }
    this.visible.length=0;
    const damp=Math.pow(.5,dt/.4);
    let kept=0;
    for(const p of this.puffs){
      if(this.time-p.born>=p.life)continue;
      this.puffs[kept++]=p;
      p.vx*=damp;p.vy=p.vy*damp+.22*dt;p.vz*=damp;
      p.x+=p.vx*dt;p.y+=p.vy*dt;p.z+=p.vz*dt;
      const r=p.scale*1.5;
      if(!frame.visible(p.x,p.y,p.z,r))continue;
      const pixels=frame.pixels(p.x,p.y,p.z,p.scale*.55);
      const near=frame.near(p.x,p.y,p.z,r);
      if(!near&&pixels<2)continue;
      const v=frame.view;
      const m=v?.viewMatrix.elements;
      const depth=m?-(m[2]*p.x+m[6]*p.y+m[10]*p.z+m[14]):0;
      this.visible.push({p,pixels,depth,near});
    }
    this.puffs.length=kept;
    if(!this.visible.length){this.hide();if(!kept&&!this.sources.size){this.time=0;this.accum=0;}return;}
    // First admit nearby parcels, then render back-to-front to preserve normal alpha blending.
    this.visible.sort((a,b)=>Number(b.near)-Number(a.near)||b.pixels-a.pixels);
    // One depth-sorted smoke batch: when a near puff is visible it uses full quality.
    this.full=this.visible[0].near||this.visible[0].pixels>=(this.full?36:54);
    const accepted:typeof this.visible=[];
    let first=true;
    for(const candidate of this.visible){
      const coverage=frame.area(candidate.pixels)*.6;
      if(frame.claim({calls:first?1:0,instances:1,coverage,reads:coverage*(this.full?4:2),volume:0},candidate.near)){
        first=false;accepted.push(candidate);
      }
    }
    if(!accepted.length){this.hide();return;}
    accepted.sort((a,b)=>b.depth-a.depth);
    const cloud=this.cloudFrame?.(),u=this.material.uniforms;
    u.uClock.value=this.time;u.uCur.value=cloud?.current??null;u.uPrev.value=cloud?.previous??cloud?.current??null;
    u.uBlend.value=cloud?.blend??1;u.uCloud.value=!!cloud?.current;
    const attr=(name:string)=>this.geometry.getAttribute(name) as THREE.InstancedBufferAttribute;
    u.uLite.value=!this.full;
    const l=this.lookProvider?.()??this.defaultLook;
    const q=frame.view?.cameraQuaternion??new THREE.Quaternion();
    const right=new THREE.Vector3(1,0,0).applyQuaternion(q),up=new THREE.Vector3(0,1,0).applyQuaternion(q);
    for(let i=0;i<accepted.length;i++){
      const p=accepted[i].p;
      attr('aWorldOrigin').setXYZ(i,p.x,p.y,p.z);
      attr('aWorldRight').setXYZ(i,right.x,right.y,right.z);attr('aWorldUp').setXYZ(i,up.x,up.y,up.z);attr('aReleaseSeed').setX(i,p.seed);
      attr('aPose').setXYZW(i,0,0,p.scale*Math.cos(p.angle),p.scale*Math.sin(p.angle));
      // Color/density overrides are instance data, not a new smoke unit.
      attr('aColor').setXYZW(i,.54,.56,.59,Math.min(1,l.opacity*.58*p.opacity));
      attr('aStyle').setXYZW(i,l.shape,l.width,l.warp,l.cloud);
      attr('aTime').setXYZW(i,p.born,p.born+p.life,l.fractal??0,p.seed);
      attr('aPowerWarp').setXYZW(i,l.power,WARP_MODES[l.warpMode??DEFAULT_WARP].id,0,l.fractalScale??FRACTAL_SCALE);
      attr('aRig').setXYZW(i,0,0,0,0);
      attr('aRig2').setXYZW(i,0,0,0,(l.smokeDensity??1)*.65*p.density);
    }
    for(const name of [...attrs,'aWorldOrigin','aWorldRight','aWorldUp','aReleaseSeed']){
      const a=attr(name);a.clearUpdateRanges();a.addUpdateRange(0,accepted.length*a.itemSize);a.needsUpdate=true;
    }
    this.geometry.instanceCount=accepted.length;this.mesh.visible=true;
  }
  clear(){this.puffs.length=0;this.visible.length=0;this.time=0;this.accum=0;this.full=false;this.hide();}
  dispose(){this.clear();this.sources.clear();this.mesh.removeFromParent();this.geometry.dispose();this.material.dispose();}
}
