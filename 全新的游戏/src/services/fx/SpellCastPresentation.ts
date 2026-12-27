// Fictional cast presentation only. One icon draw, existing shared fire and
// smoke players, normalized keyframed motion; no new physics or targeting path.
import * as THREE from 'three';
import type {FxRuntime,FxStudioHandle,FxPoint} from '../../fx';
import type {Visibility} from '../visibility';
import type {FxFrame} from '../../fx/runtime/FxFrame';
import {loadStaticFtxIconCanvas} from '../item/ItemIconRegistry';

export const CAST_VISUAL_SECONDS=.85;
const ICON_HEIGHT=1.70,TAIL_SCALE=1.02;
type Point={x:number;y:number;z:number};
export type SpellCastVisual={
  isActive:boolean;phase:number;from:Point;to:Point;position:Point;velocity:Point;
  seed:number;tail:FxStudioHandle|null;burst:FxStudioHandle|null;landed:boolean;shown:boolean;
  smokeScale:number;smokeOpacity:number;smokeDensity:number;
};
export function makeCastVisual(from:FxPoint,to:FxPoint,seed:number):SpellCastVisual{
  return {isActive:true,phase:0,from:{...from},to:{...to},position:{...from},velocity:{x:0,y:0,z:0},
    seed,tail:null,burst:null,landed:false,shown:false,smokeScale:1.6,smokeOpacity:1.55,smokeDensity:1.25};
}
export function sampleCastVisual(c:SpellCastVisual,phase:number){
  const t=Math.max(0,Math.min(1,phase));c.phase=t;
  const {from:a,to:b,position:p,velocity:v}=c;
  // Purely authored visual keyframe arc between the already selected locations.
  const rise=2.35*Math.sin(Math.PI*t);
  p.x=a.x+(b.x-a.x)*t;p.y=a.y+(b.y-a.y)*t+rise;p.z=a.z+(b.z-a.z)*t;
  // Animation tangent, consumed solely by the existing smoke presentation.
  v.x=(b.x-a.x)/CAST_VISUAL_SECONDS;v.y=(b.y-a.y+2.35*Math.PI*Math.cos(Math.PI*t))/CAST_VISUAL_SECONDS;v.z=(b.z-a.z)/CAST_VISUAL_SECONDS;
  if(t>=1){c.isActive=false;c.landed=true;c.tail?.dispose();c.tail=null;}
}
export function cancelCastVisual(c:SpellCastVisual){c.isActive=false;c.tail?.dispose();c.tail=null;c.burst?.dispose();c.burst=null;}

const pos=new THREE.Vector3(),scale=new THREE.Vector3(),q=new THREE.Quaternion(),spin=new THREE.Quaternion(),zAxis=new THREE.Vector3(0,0,1),m=new THREE.Matrix4();
export class SpellCastPresentation{
  private readonly mesh:THREE.InstancedMesh<THREE.PlaneGeometry,THREE.MeshBasicMaterial>;
  private texture:THREE.CanvasTexture|null=null;
  private aspect=174/254;
  private dead=false;
  private readonly detachDraw:()=>void;
  private readonly detachSmoke:()=>void;
  constructor(scene:THREE.Scene,private fx:FxRuntime,private sources:()=>Iterable<SpellCastVisual>){
    this.mesh=new THREE.InstancedMesh(new THREE.PlaneGeometry(1,1),new THREE.MeshBasicMaterial({
      color:0xffffff,transparent:true,depthTest:true,depthWrite:false,alphaTest:.01,toneMapped:false,side:THREE.DoubleSide,
    }),16);
    this.mesh.name='IfritCastIcons';this.mesh.frustumCulled=false;this.mesh.visible=false;this.mesh.count=0;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);scene.add(this.mesh);
    this.detachDraw=fx.registerWorldPresentation((_dt,camera,frame)=>this.draw(camera,frame));
    this.detachSmoke=fx.registerSmokeTrail(sources);
    // Start loading at world setup; share the disk decode with all inventory icons.
    loadStaticFtxIconCanvas('ifrit_residual_flame').then(canvas=>{
      if(this.dead||!canvas)return;
      const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;
      this.aspect=canvas.width/canvas.height;this.texture=texture;
      this.mesh.material.map=texture;this.mesh.material.needsUpdate=true;
    }).catch(err=>console.warn('[fx] ifrit flight icon unavailable',err));
  }
  present(c:SpellCastVisual,view:Visibility|null){
    if(c.landed){
      if(!c.shown){
        c.shown=true;
        // Existing explosion group is used exclusively as a visual release.
        c.burst=this.fx.spawn({kind:'studio',groupId:'bomber-explosion',x:c.to.x,y:c.to.y,z:c.to.z,scale:1.95,seed:c.seed,space:'billboard'});
      }
      return;
    }
    if(!c.isActive)return;
    const p=c.position,v=c.velocity,len=Math.hypot(v.x,v.y,v.z)||1;
    const x=p.x-v.x/len*.98,y=p.y-v.y/len*.98,z=p.z-v.z/len*.98;
    if(!c.tail?.active)c.tail=this.fx.spawn({kind:'studio',groupId:'volume-fire-demo',x,y,z,scale:TAIL_SCALE,seed:c.seed,sustain:true,space:'billboard'});
    c.tail.setPosition(x,y,z);
    const mat=view?.viewMatrix.elements;
    const sx=mat?mat[0]*v.x+mat[4]*v.y+mat[8]*v.z:v.x;
    const sy=mat?mat[1]*v.x+mat[5]*v.y+mat[9]*v.z:v.y;
    // Local +Y flame points in the opposite direction of the screen motion.
    if(Math.hypot(sx,sy)>.001)c.tail.setAngle?.(Math.atan2(sx,-sy)*180/Math.PI);
    c.tail.setStrength(.99);
  }
  private draw(camera:THREE.Camera,frame:FxFrame){
    let count=0,coverage=0;
    if(this.texture)for(const c of this.sources()){
      if(!c.isActive||count>=16)continue;
      const p=c.position;if(!frame.visible(p.x,p.y,p.z,ICON_HEIGHT))continue;
      pos.set(p.x,p.y,p.z);
      if(frame.view)q.copy(frame.view.cameraQuaternion);else camera.getWorldQuaternion(q);
      q.multiply(spin.setFromAxisAngle(zAxis,-Math.PI*.66+c.phase*Math.PI*2));
      scale.set(ICON_HEIGHT*this.aspect,ICON_HEIGHT,1);m.compose(pos,q,scale);
      this.mesh.setMatrixAt(count++,m);coverage+=frame.area(frame.pixels(p.x,p.y,p.z,ICON_HEIGHT));
    }
    this.mesh.count=count;this.mesh.visible=!!count;
    if(count){frame.claim({calls:1,instances:count,coverage,reads:coverage,volume:0},true);this.mesh.instanceMatrix.clearUpdateRanges();this.mesh.instanceMatrix.addUpdateRange(0,count*16);this.mesh.instanceMatrix.needsUpdate=true;}
  }
  hide(){this.mesh.count=0;this.mesh.visible=false;}
  dispose(){this.dead=true;this.detachDraw();this.detachSmoke();this.hide();this.mesh.removeFromParent();this.texture?.dispose();this.mesh.geometry.dispose();this.mesh.material.dispose();}
}
