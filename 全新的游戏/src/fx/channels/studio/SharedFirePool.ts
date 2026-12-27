// Persistent scene fire: five live GPU-rendered templates shared by every world placement.
// No per-placement volume integration, particle buffers, shader or render target.
import * as THREE from 'three';
import {StudioBatch,type CloudUniforms} from './StudioBatch';
import {prepareWorldTransparentMaterial} from '../../../services/render/WorldWaterClip';
import type {FxWarmupPass} from '../../runtime/FxWarmupPass';
import type {StudioGroup} from './catalog';
import type {FxStudioSpec,FxStudioHandle} from '../../core/types';
import {FxFrame,persistentFxDistance} from '../../runtime/FxFrame';

const CAP=1216, WIDTH=3.6, BOTTOM=-1.05, TOP=2.9, HEIGHT=TOP-BOTTOM, CENTER=(TOP+BOTTOM)/2;
const RADIUS=Math.hypot(WIDTH/2,HEIGHT/2);
const SEEDS=[.137,.391,.782,.284,.913];
// Stable seed-to-template hash; variation never flickers with camera or LOD.
function hash(n:number){n=Math.imul((n>>>0)^0x9e3779b9,0x85ebca6b);n^=n>>>13;return n>>>0;}
type Placement={id:number;active:boolean;visible:boolean;x:number;y:number;z:number;size:number;strength:number;variant:number;mirror:number;billboard:boolean;angle:number;depth:number};
// One world draw for all five templates. The sampler selection is instance data,
// so a distant red flame and a near orange flame can be interleaved correctly.
const vert=`attribute float aStrength;
attribute float aTemplate;
varying vec2 vUv;varying float vStrength;varying float vTemplate;
void main(){vUv=uv;vStrength=aStrength;vTemplate=aTemplate;gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.);}`;
const frag=`uniform sampler2D uFire0;uniform sampler2D uFire1;uniform sampler2D uFire2;
uniform sampler2D uFire3;uniform sampler2D uFire4;
varying vec2 vUv;varying float vStrength;varying float vTemplate;
void main(){
  vec4 c;
  if(vTemplate<.5)c=texture2D(uFire0,vUv);
  else if(vTemplate<1.5)c=texture2D(uFire1,vUv);
  else if(vTemplate<2.5)c=texture2D(uFire2,vUv);
  else if(vTemplate<3.5)c=texture2D(uFire3,vUv);
  else c=texture2D(uFire4,vUv);
  gl_FragColor=c*vStrength;
}`;
class Template{
  readonly source=new THREE.Scene();
  readonly group=new THREE.Group();
  readonly camera=new THREE.OrthographicCamera(-WIDTH/2,WIDTH/2,TOP,BOTTOM,.1,10);
  readonly clock={value:0};
  readonly seed:{value:number};
  readonly target=new THREE.WebGLRenderTarget(256,288,{depthBuffer:false,stencilBuffer:false,minFilter:THREE.LinearFilter,magFilter:THREE.LinearFilter});
  batches:StudioBatch[]=[];
  definition:StudioGroup|null=null;
  lite=false; tier=-1; last=-Infinity; count=0; nearest=Infinity;
  constructor(readonly index:number,private cloud:CloudUniforms){
    this.seed={value:SEEDS[index]};this.camera.position.z=5;this.source.add(this.group);
  }
  begin(){this.count=0;this.nearest=Infinity;}
  add(p:Placement,frame:FxFrame){
    this.nearest=Math.min(this.nearest,persistentFxDistance(frame.view,p.x,p.y,p.z));
    this.count++;
  }
  finish(frame:FxFrame,now:number,def:StudioGroup,renderer?:THREE.WebGLRenderer){
    if(!this.count)return;
    // A template follows its nearest visible consumer. Far-only templates update
    // at reduced cadence and resolution; all placements still draw every frame.
    const tier=this.nearest<=(this.tier===0?55:50)?0:this.nearest<=(this.tier===1?110:100)?1:2;
    const hz=[60,15,8][tier],resolution=[256,128,64][tier],height=[288,144,72][tier];
    const lite=tier>0,plan=lite?def.mobile:def.full;
    const change=this.definition!==def||this.tier!==tier;
    if(change||now-this.last>=1/hz-1e-6){
      this.clock.value=now+SEEDS[this.index]*11;
      if(change){
        this.definition=def;this.tier=tier;this.lite=lite;this.target.setSize(resolution,height);
        for(let i=0;i<plan.batches.length;i++){
          const b=this.batches[i]??(this.batches[i]=new StudioBatch(this.group,this.clock,this.seed,this.cloud,false));
          b.configure(plan.batches[i],lite,Math.floor(this.seed.value*0xffffffff),i+1,this.clock.value,undefined,true,1);
        }
        for(let i=plan.batches.length;i<this.batches.length;i++)this.batches[i].clear();
      }else for(let i=0;i<plan.batches.length;i++)this.batches[i].update(this.clock.value,undefined,1);
      if(renderer){
        const target=renderer.getRenderTarget(),viewport=renderer.getViewport(new THREE.Vector4()),scissor=renderer.getScissor(new THREE.Vector4());
        const scissorTest=renderer.getScissorTest(),clearColor=renderer.getClearColor(new THREE.Color()),clearAlpha=renderer.getClearAlpha(),auto=renderer.autoClear;
        try{
          renderer.setRenderTarget(this.target);
          renderer.setClearColor(0x000000,0);renderer.autoClear=false;renderer.clear(true,false,false);
          renderer.render(this.source,this.camera);
        }finally{
          renderer.setRenderTarget(target);if(!target){renderer.setViewport(viewport);renderer.setScissor(scissor);renderer.setScissorTest(scissorTest);}
          renderer.setClearColor(clearColor,clearAlpha);renderer.autoClear=auto;
        }
      }
      this.last=now;
      const area=resolution*height/(240*240);
      frame.claim({calls:plan.peak.calls,instances:plan.peak.instances,coverage:plan.peak.coverage*area,
        reads:plan.peak.reads*area,volume:plan.peak.volume*area},true);
    }
  }
  dispose(){for(const b of this.batches)b.dispose();this.target.dispose();}
}

const Y=new THREE.Vector3(0,1,0),Z=new THREE.Vector3(0,0,1),spin=new THREE.Quaternion(),shift=new THREE.Vector3(),matrix=new THREE.Matrix4(),pos=new THREE.Vector3(),rot=new THREE.Quaternion(),size=new THREE.Vector3();
// Global back-to-front ordering of visible alpha surfaces, independently of
// template, allocation order, age or LOD. True opaque depth testing remains on.
class FireWorldBatch{
  readonly mesh:THREE.InstancedMesh<THREE.PlaneGeometry,THREE.ShaderMaterial>;
  private readonly alpha=new THREE.InstancedBufferAttribute(new Float32Array(CAP),1).setUsage(THREE.DynamicDrawUsage);
  private readonly variant=new THREE.InstancedBufferAttribute(new Float32Array(CAP),1).setUsage(THREE.DynamicDrawUsage);
  private readonly center=new THREE.Vector3();
  constructor(scene:THREE.Scene){
    const geo=new THREE.PlaneGeometry(1,1);geo.setAttribute('aStrength',this.alpha);geo.setAttribute('aTemplate',this.variant);
    const uniforms=Object.fromEntries(SEEDS.map((_,i)=>['uFire'+i,{value:null as THREE.Texture|null}]));
    const mat=new THREE.ShaderMaterial({uniforms,vertexShader:vert,fragmentShader:frag,
      transparent:true,depthTest:true,depthWrite:false,side:THREE.DoubleSide,toneMapped:false,
      blending:THREE.CustomBlending,blendSrc:THREE.OneFactor,blendDst:THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha:THREE.OneFactor,blendDstAlpha:THREE.OneMinusSrcAlphaFactor});
    mat.forceSinglePass=true;prepareWorldTransparentMaterial(mat);
    this.mesh=new THREE.InstancedMesh(geo,mat,CAP);this.mesh.name='SharedFireDepthSorted';
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);this.mesh.count=0;this.mesh.visible=false;this.mesh.frustumCulled=false;
    this.mesh.boundingSphere=new THREE.Sphere();scene.add(this.mesh);
  }
  submit(placements:Placement[],templates:(Template|undefined)[],frame:FxFrame){
    if(!placements.length){this.hide();return;}
    const m=frame.view?.viewMatrix.elements;
    for(const p of placements){
      const heat=Math.max(0,Math.min(1,p.strength)),h=HEIGHT*p.size*(.2+.8*heat);
      // Billboard shift lies in the view plane; upright fire shifts along world Y.
      const y=p.y+(p.billboard?0:BOTTOM*p.size+h/2);
      p.depth=m?-(m[2]*p.x+m[6]*y+m[10]*p.z+m[14]):0;
    }
    placements.sort((a,b)=>b.depth-a.depth||a.id-b.id);
    for(let i=0;i<5;i++)this.mesh.material.uniforms['uFire'+i].value=templates[i]?.target.texture??null;
    let coverage=0;
    this.center.set(0,0,0);
    for(let i=0;i<placements.length;i++){
      const p=placements[i],heat=Math.max(0,Math.min(1,p.strength)),h=HEIGHT*p.size*(.2+.8*heat);
      const angle=frame.view?Math.atan2(frame.view.camX-p.x,frame.view.camZ-p.z):0;
      if(p.billboard){
        if(frame.view)rot.copy(frame.view.cameraQuaternion);else rot.identity();
        rot.multiply(spin.setFromAxisAngle(Z,p.angle));
        shift.set(0,BOTTOM*p.size+h/2,0).applyQuaternion(rot);
        pos.set(p.x,p.y,p.z).add(shift);
      }else{pos.set(p.x,p.y+BOTTOM*p.size+h/2,p.z);rot.setFromAxisAngle(Y,angle);}
      size.set(WIDTH*p.size*p.mirror*(.55+.45*heat),h,1);
      matrix.compose(pos,rot,size);this.mesh.setMatrixAt(i,matrix);this.alpha.setX(i,heat*heat);this.variant.setX(i,p.variant);
      this.center.add(pos);
      coverage+=frame.area(frame.pixels(pos.x,pos.y,pos.z,RADIUS*p.size));
    }
    this.center.divideScalar(placements.length);
    // A representative center helps Three sort this entire batch against other
    // transparency; per-instance sorting itself does not depend on that center.
    this.mesh.boundingSphere!.center.copy(this.center);
    this.mesh.boundingSphere!.radius=0;
    for(const p of placements)this.mesh.boundingSphere!.radius=Math.max(this.mesh.boundingSphere!.radius,
      Math.hypot(p.x-this.center.x,p.y-this.center.y,p.z-this.center.z)+(RADIUS+Math.abs(CENTER))*p.size);
    frame.claim({calls:1,instances:placements.length,coverage,reads:coverage,volume:0},true);
    this.mesh.count=placements.length;this.mesh.visible=true;
    for(const a of [this.mesh.instanceMatrix,this.alpha,this.variant]){
      a.clearUpdateRanges();a.addUpdateRange(0,placements.length*a.itemSize);a.needsUpdate=true;
    }
  }
  hide(){this.mesh.count=0;this.mesh.visible=false;}
  dispose(){this.mesh.removeFromParent();this.mesh.geometry.dispose();this.mesh.material.dispose();}
}
export class SharedFirePool{
  private readonly placements=new Set<Placement>();
  private readonly free:Placement[]=[];
  private readonly templates:(Template|undefined)[]=Array(5);
  private readonly visible:Placement[]=[];
  private batch:FireWorldBatch|null=null;
  private sequence=0;private time=0;
  constructor(private scene:THREE.Scene,private cloud:CloudUniforms,private renderer?:THREE.WebGLRenderer){}
  spawn(spec:FxStudioSpec):FxStudioHandle{
    const no=():FxStudioHandle=>({kind:'studio',active:false,visible:false,setPosition(){},setStrength(){},dispose(){}});
    if(this.placements.size>=CAP||![spec.x,spec.y,spec.z,spec.scale??1].every(Number.isFinite)||(spec.scale??1)<=0)return no();
    const id=++this.sequence,h=hash(spec.seed??id),special=spec.groupId==='ifrit-spell-flame';
    const p=this.free.pop()??{} as Placement;
    Object.assign(p,{id,active:true,visible:false,x:spec.x,y:spec.y,z:spec.z,size:spec.scale??1,strength:1,
      variant:special?3+h%2:h%3,mirror:(h&8)?-1:1,billboard:spec.space==='billboard',angle:(spec.angle??0)*Math.PI/180,depth:0});
    this.placements.add(p);
    const valid=()=>p.active&&p.id===id;
    return {kind:'studio',get active(){return valid();},get visible(){return valid()&&p.visible;},
      setPosition(x,y,z){if(valid()&&[x,y,z].every(Number.isFinite)){p.x=x;p.y=y;p.z=z;}},
      setStrength(v){if(valid()&&Number.isFinite(v))p.strength=Math.max(0,Math.min(1,v));},
      setAngle(v){if(valid()&&Number.isFinite(v))p.angle=v*Math.PI/180;},
      dispose:()=>{if(valid())this.release(p);}};
  }
  update(dt:number,frame:FxFrame,regular:StudioGroup|undefined,special:StudioGroup){
    this.time+=Math.max(0,Number.isFinite(dt)?dt:0);
    for(const t of this.templates)t?.begin();
    this.visible.length=0;
    for(const p of this.placements){
      p.visible=p.strength>0&&frame.visible(p.x,p.y+(p.billboard?0:CENTER*p.size),p.z,(RADIUS+(p.billboard?Math.abs(CENTER):0))*p.size);
      if(!p.visible)continue;
      const t=this.templates[p.variant]??(this.templates[p.variant]=new Template(p.variant,this.cloud));t.add(p,frame);this.visible.push(p);
    }
    for(const t of this.templates)if(t){const def=t.index<3?regular:special;if(def)t.finish(frame,this.time,def,this.renderer);}
    if(this.visible.length){(this.batch??(this.batch=new FireWorldBatch(this.scene))).submit(this.visible,this.templates,frame);}
    else this.batch?.hide();
  }
  prewarm(pass:FxWarmupPass,regular:StudioGroup|undefined,special:StudioGroup){
    if(this.placements.size)return;
    const frame=new FxFrame(pass.camera,64),samples:Placement[]=[];
    for(let i=0;i<5;i++){
      const p:Placement={id:i,active:true,visible:true,x:0,y:0,z:0,size:1,strength:1,variant:i,mirror:1,billboard:false,angle:0,depth:0};
      const t=this.templates[i]??(this.templates[i]=new Template(i,this.cloud));t.begin();t.add(p,frame);
      const def=i<3?regular:special;if(def){t.finish(frame,this.time,def,this.renderer);samples.push(p);}
    }
    if(samples.length){
      const batch=this.batch??(this.batch=new FireWorldBatch(this.scene));
      batch.submit(samples,this.templates,frame);pass.draw([batch.mesh]);batch.hide();
    }
    for(const t of this.templates)t?.begin();
  }
  get stats(){return {placements:this.placements.size,visible:this.visible.length,worldDraws:this.batch?.mesh.visible?1:0,
    templates:this.templates.flatMap(t=>t&&t.count?[{index:t.index,count:t.count,tier:t.tier,width:t.target.width,last:t.last}]:[])};}
  private release(p:Placement){p.active=false;p.visible=false;this.placements.delete(p);this.free.push(p);}
  clear(){for(const p of this.placements)this.release(p);for(const t of this.templates)t?.begin();this.visible.length=0;this.batch?.hide();}
  dispose(){this.clear();for(const t of this.templates)t?.dispose();this.batch?.dispose();this.batch=null;}
}
