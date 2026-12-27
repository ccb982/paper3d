// Persistent scene fire: five live GPU-rendered templates shared by every world placement.
// No per-placement volume integration, particle buffers, shader or render target.
import * as THREE from 'three';
import {StudioBatch,type CloudUniforms} from './StudioBatch';
import type {StudioGroup} from './catalog';
import type {FxStudioSpec,FxStudioHandle} from '../../core/types';
import {FxFrame,persistentFxDistance} from '../../runtime/FxFrame';

const CAP=1216, WIDTH=3.6, BOTTOM=-1.05, TOP=2.9, HEIGHT=TOP-BOTTOM, CENTER=(TOP+BOTTOM)/2;
const RADIUS=Math.hypot(WIDTH/2,HEIGHT/2);
const SEEDS=[.137,.391,.782,.284,.913];
// Stable seed-to-template hash; variation never flickers with camera or LOD.
function hash(n:number){n=Math.imul((n>>>0)^0x9e3779b9,0x85ebca6b);n^=n>>>13;return n>>>0;}
type Placement={id:number;active:boolean;visible:boolean;x:number;y:number;z:number;size:number;strength:number;variant:number;mirror:number;billboard:boolean;angle:number};
const vert=`attribute float aStrength;
varying vec2 vUv;varying float vStrength;
void main(){vUv=uv;vStrength=aStrength;gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.);}`;
const frag=`uniform sampler2D uFire;varying vec2 vUv;varying float vStrength;
void main(){vec4 c=texture2D(uFire,vUv);gl_FragColor=c*vStrength;}`;
class Template{
  readonly source=new THREE.Scene();
  readonly group=new THREE.Group();
  readonly camera=new THREE.OrthographicCamera(-WIDTH/2,WIDTH/2,TOP,BOTTOM,.1,10);
  readonly clock={value:0};
  readonly seed:{value:number};
  readonly target=new THREE.WebGLRenderTarget(256,288,{depthBuffer:false,stencilBuffer:false,minFilter:THREE.LinearFilter,magFilter:THREE.LinearFilter});
  readonly mesh:THREE.InstancedMesh<THREE.PlaneGeometry,THREE.ShaderMaterial>;
  readonly alpha=new THREE.InstancedBufferAttribute(new Float32Array(CAP),1).setUsage(THREE.DynamicDrawUsage);
  batches:StudioBatch[]=[];
  definition:StudioGroup|null=null;
  lite=false; tier=-1; last=-Infinity; count=0; nearest=Infinity; coverage=0;
  constructor(scene:THREE.Scene,readonly index:number,private cloud:CloudUniforms){
    this.seed={value:SEEDS[index]};this.camera.position.z=5;this.source.add(this.group);
    const geo=new THREE.PlaneGeometry(1,1);geo.setAttribute('aStrength',this.alpha);
    const mat=new THREE.ShaderMaterial({uniforms:{uFire:{value:this.target.texture}},vertexShader:vert,fragmentShader:frag,
      transparent:true,depthWrite:false,side:THREE.DoubleSide,toneMapped:false,
      blending:THREE.CustomBlending,blendSrc:THREE.OneFactor,blendDst:THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha:THREE.OneFactor,blendDstAlpha:THREE.OneMinusSrcAlphaFactor});
    mat.forceSinglePass=true;
    this.mesh=new THREE.InstancedMesh(geo,mat,CAP);this.mesh.name='SharedFireTemplate'+index;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);this.mesh.count=0;this.mesh.visible=false;this.mesh.frustumCulled=false;scene.add(this.mesh);
  }
  begin(){this.count=0;this.nearest=Infinity;this.coverage=0;this.mesh.count=0;this.mesh.visible=false;}
  add(p:Placement,frame:FxFrame){
    const d=persistentFxDistance(frame.view,p.x,p.y,p.z);this.nearest=Math.min(this.nearest,d);
    const angle=frame.view?Math.atan2(frame.view.camX-p.x,frame.view.camZ-p.z):0;
    const heat=Math.max(0,Math.min(1,p.strength));
    const h=HEIGHT*p.size*(.2+.8*heat);
    if(p.billboard){
      if(frame.view)rot.copy(frame.view.cameraQuaternion);else rot.identity();
      rot.multiply(spin.setFromAxisAngle(Z,p.angle));
      shift.set(0,BOTTOM*p.size+h/2,0).applyQuaternion(rot);
      pos.set(p.x,p.y,p.z).add(shift);
    }else{
      pos.set(p.x,p.y+BOTTOM*p.size+h/2,p.z);
      rot.setFromAxisAngle(Y,angle);
    }
    size.set(WIDTH*p.size*p.mirror*(.55+.45*heat),h,1);
    matrix.compose(pos,rot,size);this.mesh.setMatrixAt(this.count,matrix);this.alpha.setX(this.count,heat*heat);
    this.count++;this.coverage+=frame.area(frame.pixels(p.x,p.y+CENTER*p.size,p.z,RADIUS*p.size));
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
          const b=this.batches[i]??(this.batches[i]=new StudioBatch(this.group,this.clock,this.seed,this.cloud));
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
    // Distant fire is not allowed to silently vanish under the transient FX budget.
    // Maximum 5 instanced draws, bounded by the existing logical world fire pools.
    frame.claim({calls:1,instances:this.count,coverage:this.coverage,reads:this.coverage,volume:0},true);
    this.mesh.count=this.count;this.mesh.visible=true;
    this.mesh.instanceMatrix.clearUpdateRanges();this.mesh.instanceMatrix.addUpdateRange(0,this.count*16);this.mesh.instanceMatrix.needsUpdate=true;
    this.alpha.clearUpdateRanges();this.alpha.addUpdateRange(0,this.count);this.alpha.needsUpdate=true;
  }
  dispose(){for(const b of this.batches)b.dispose();this.target.dispose();this.mesh.removeFromParent();this.mesh.geometry.dispose();this.mesh.material.dispose();}
}
const Y=new THREE.Vector3(0,1,0),Z=new THREE.Vector3(0,0,1),spin=new THREE.Quaternion(),shift=new THREE.Vector3(),matrix=new THREE.Matrix4(),pos=new THREE.Vector3(),rot=new THREE.Quaternion(),size=new THREE.Vector3();
export class SharedFirePool{
  private readonly placements=new Set<Placement>();
  private readonly free:Placement[]=[];
  private readonly templates:(Template|undefined)[]=Array(5);
  private sequence=0;private time=0;
  constructor(private scene:THREE.Scene,private cloud:CloudUniforms,private renderer?:THREE.WebGLRenderer){}
  spawn(spec:FxStudioSpec):FxStudioHandle{
    const no=():FxStudioHandle=>({kind:'studio',active:false,visible:false,setPosition(){},setStrength(){},dispose(){}});
    if(this.placements.size>=CAP||![spec.x,spec.y,spec.z,spec.scale??1].every(Number.isFinite)||(spec.scale??1)<=0)return no();
    const id=++this.sequence,h=hash(spec.seed??id),special=spec.groupId==='ifrit-spell-flame';
    const p=this.free.pop()??{} as Placement;
    Object.assign(p,{id,active:true,visible:false,x:spec.x,y:spec.y,z:spec.z,size:spec.scale??1,strength:1,
      variant:special?3+h%2:h%3,mirror:(h&8)?-1:1,billboard:spec.space==='billboard',angle:(spec.angle??0)*Math.PI/180});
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
    for(const p of this.placements){
      p.visible=p.strength>0&&frame.visible(p.x,p.y+(p.billboard?0:CENTER*p.size),p.z,(RADIUS+(p.billboard?Math.abs(CENTER):0))*p.size);
      if(!p.visible)continue;
      const t=this.templates[p.variant]??(this.templates[p.variant]=new Template(this.scene,p.variant,this.cloud));t.add(p,frame);
    }
    for(const t of this.templates)if(t){const def=t.index<3?regular:special;if(def)t.finish(frame,this.time,def,this.renderer);}
  }
  get stats(){return {placements:this.placements.size,visible:[...this.placements].filter(p=>p.visible).length,
    templates:this.templates.flatMap(t=>t&&t.count?[{index:t.index,count:t.count,tier:t.tier,width:t.target.width,last:t.last}]:[])};}
  private release(p:Placement){p.active=false;p.visible=false;this.placements.delete(p);this.free.push(p);}
  clear(){for(const p of this.placements)this.release(p);for(const t of this.templates)t?.begin();}
  dispose(){this.clear();for(const t of this.templates)t?.dispose();}
}
