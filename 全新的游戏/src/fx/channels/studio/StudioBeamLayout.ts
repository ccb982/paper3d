// Visual-only world-space layout of the animation package's four beam components.
// The game supplies the two already-resolved visual positions; no gameplay calculations.
import * as THREE from 'three';
import type {FxBeamSpec,FxPoint} from '../../core/types';
import type {FxFrame,FxCost} from '../../runtime/FxFrame';
import type {Resolved} from '../../studio-v2/presets';
import {beamFrame,isBeamKind,spansBeam,type BeamPart} from '../../studio-v2/runtime/beam';
import {activeAt,particleCount,type Plan} from '../../studio-v2/budget';

type Part={kind:BeamPart|'decoration';scale:number;halfHeight:number;radius:number};
const finitePoint=(p:FxPoint)=>Number.isFinite(p.x)&&Number.isFinite(p.y)&&Number.isFinite(p.z);
const positive=(n:number|undefined)=>n===undefined||Number.isFinite(n)&&n>0;
export function validBeamVisual(spec:FxBeamSpec){
  return finitePoint(spec.start)&&finitePoint(spec.end)&&positive(spec.lifetime)&&positive(spec.width)&&positive(spec.originSize)&&positive(spec.hitSize);
}
export class StudioBeamLayout {
  readonly from=new THREE.Vector3();
  readonly to=new THREE.Vector3();
  readonly center=new THREE.Vector3();
  readonly orientation=new THREE.Quaternion();
  readonly endpointRight=new THREE.Vector3();
  readonly endpointUp=new THREE.Vector3();
  private readonly axis=new THREE.Vector3();
  private readonly up=new THREE.Vector3();
  private readonly normal=new THREE.Vector3();
  private readonly sample=new THREE.Vector3();
  private readonly clipFrom=new THREE.Vector3();
  private readonly clipTo=new THREE.Vector3();
  private readonly matrix=new THREE.Matrix4();
  private readonly parts=new Map<string,Part>();
  private spanRadius=.01;
  private startRadius=.01;
  private endRadius=.01;
  length=0;
  visibleLength=0;
  visibleOffset=0;
  pixels=0;
  private spanPixels=0;
  private spanWidthPixels=0;
  private fromPixels=0;
  private toPixels=0;
  near=false;
  showStart=false;
  showEnd=false;
  showSpan=false;
  coreOnly=false;
  omitFlow=false;
  capScale=1;
  coreCrop=1;
  capsOnly=false;
  constructor(rows:Resolved[],spec:FxBeamSpec){
    // Derive the transverse dimensions once from the package's own geometry function.
    for(const row of rows){
      if(!isBeamKind(row.kind)){
        // Existing additive ring, spark and smoke units are end-anchored visual accents.
        const scale=row.scale*(spec.hitSize??.75),radius=scale*(row.kind==='spark'?2.1:row.kind==='smoke'?1.6:1.3);
        this.parts.set(row.id,{kind:'decoration',scale,halfHeight:radius,radius});this.endRadius=Math.max(this.endRadius,radius);continue;
      }
      const f=beamFrame({...row,x:0,y:0,angle:0},1e6,1e6);
      const diameter=spansBeam(row.kind)?spec.width:row.kind==='beam-emitter'?spec.originSize:spec.hitSize;
      const scale=diameter===undefined?row.scale:diameter/Math.max(.001,2*f.height);
      const radius=f.height*scale;
      this.parts.set(row.id,{kind:row.kind,scale,halfHeight:f.height,radius});
      if(spansBeam(row.kind))this.spanRadius=Math.max(this.spanRadius,radius);
      else if(row.kind==='beam-emitter')this.startRadius=Math.max(this.startRadius,radius);
      else this.endRadius=Math.max(this.endRadius,radius);
    }
    this.set(spec.start,spec.end);
  }
  set(from:FxPoint,to:FxPoint){
    if(!finitePoint(from)||!finitePoint(to))return false;
    this.from.set(from.x,from.y,from.z);this.to.set(to.x,to.y,to.z);
    this.center.copy(this.from).lerp(this.to,.5);
    this.length=this.from.distanceTo(this.to);return true;
  }
  get boundsRadius(){return this.length*.5+Math.max(this.spanRadius,this.startRadius,this.endRadius);}
  prepare(frame:FxFrame){
    this.coreOnly=false;this.omitFlow=false;this.capScale=1;this.coreCrop=1;this.capsOnly=false;this.showSpan=this.showStart=this.showEnd=false;this.pixels=0;this.near=false;
    if(!(this.length>1e-5)||!Number.isFinite(this.length))return false;
    this.axis.copy(this.to).sub(this.from).multiplyScalar(1/this.length);
    const view=frame.view;
    this.normal.set(0,0,1);
    if(view?.perspective)this.normal.set(view.camX,view.camY,view.camZ).sub(this.center).normalize();
    else if(view)this.normal.applyQuaternion(view.cameraQuaternion);
    this.up.crossVectors(this.normal,this.axis);
    if(this.up.lengthSq()<1e-8){
      this.normal.set(0,1,0);
      if(view)this.normal.applyQuaternion(view.cameraQuaternion);
      this.up.crossVectors(this.normal,this.axis);
      if(this.up.lengthSq()<1e-8){this.normal.set(Math.abs(this.axis.x)<.8?1:0,Math.abs(this.axis.x)<.8?0:1,0);this.up.crossVectors(this.normal,this.axis);}
    }
    this.up.normalize();this.normal.crossVectors(this.axis,this.up).normalize();
    this.orientation.setFromRotationMatrix(this.matrix.makeBasis(this.axis,this.up,this.normal));
    // End glows remain camera-facing even when the strip points into the camera.
    this.normal.set(0,0,1);if(view)this.normal.applyQuaternion(view.cameraQuaternion);
    this.endpointRight.copy(this.axis).addScaledVector(this.normal,-this.axis.dot(this.normal));
    if(this.endpointRight.lengthSq()<1e-8){
      this.endpointRight.set(1,0,0);if(view)this.endpointRight.applyQuaternion(view.cameraQuaternion);
    }
    this.endpointRight.normalize();this.endpointUp.crossVectors(this.normal,this.endpointRight).normalize();

    // Clip only the visible strip. Its UVs retain distance to both original endpoints.
    // This avoids inventing new end glows at the viewport edge or stretching texture grain.
    let lo=0,hi=1;
    if(view)for(const plane of view.frustum.planes){
      const a=plane.distanceToPoint(this.from)+this.spanRadius+.10;
      const b=plane.distanceToPoint(this.to)+this.spanRadius+.10;
      if(a<0&&b<0){lo=1;hi=0;break;}
      if(a<0)lo=Math.max(lo,a/(a-b));
      else if(b<0)hi=Math.min(hi,a/(a-b));
    }
    this.showSpan=hi>lo;
    this.visibleLength=this.showSpan?(hi-lo)*this.length:0;
    this.visibleOffset=((lo+hi)*.5-.5)*this.length;
    this.showStart=frame.visible(this.from.x,this.from.y,this.from.z,this.startRadius);
    this.showEnd=frame.visible(this.to.x,this.to.y,this.to.z,this.endRadius);
    // A long rendered strip can cross the near zone even with a distant midpoint.
    // Only its visible portion and visible endpoint bounds participate in LOD.
    this.near=(this.showStart&&frame.near(this.from.x,this.from.y,this.from.z,this.startRadius))||
      (this.showEnd&&frame.near(this.to.x,this.to.y,this.to.z,this.endRadius));
    if(this.showSpan&&!this.near){
      const along=view?((view.camX-this.from.x)*this.axis.x+(view.camY-this.from.y)*this.axis.y+(view.camZ-this.from.z)*this.axis.z):0;
      this.sample.copy(this.from).addScaledVector(this.axis,Math.max(lo*this.length,Math.min(hi*this.length,along)));
      this.near=frame.near(this.sample.x,this.sample.y,this.sample.z,this.spanRadius);
    }
    this.sample.copy(this.center).addScaledVector(this.axis,this.visibleOffset);
    const maxPixels=Math.max(1,frame.height*2.5);
    const px=(p:THREE.Vector3,r:number)=>view?Math.min(maxPixels,frame.pixels(p.x,p.y,p.z,r)):64;
    // End glows are camera-facing planes, not spheres. Project their center
    // plane diameter instead of the nearest sphere surface (which exaggerates
    // close-camera coverage and previously made both caps disappear).
    const capPixels=(p:THREE.Vector3,r:number)=>view
      ?Math.min(maxPixels,frame.pixels(p.x,p.y,p.z,.001)*r/.001):64;
    this.fromPixels=this.showStart?capPixels(this.from,this.startRadius):0;
    this.toPixels=this.showEnd?capPixels(this.to,this.endRadius):0;
    this.spanWidthPixels=this.showSpan?capPixels(this.sample,this.spanRadius):0;
    const unitPixels=view?capPixels(this.sample,.5):64;
    this.spanPixels=Math.min(maxPixels,this.visibleLength*unitPixels);
    if(this.showSpan&&view&&frame.camera){
      // Project the already-clipped visual segment into screen pixels. The
      // width estimate uses the view-plane diameter, not a sphere's nearest
      // surface; foreshortening also counts (previously it was overcharged).
      const a=this.clipFrom.copy(this.from).lerp(this.to,lo).applyMatrix4(view.viewMatrix);
      const b=this.clipTo.copy(this.from).lerp(this.to,hi).applyMatrix4(view.viewMatrix);
      if(!view.perspective||(a.z<-.05&&b.z<-.05)){
        if(view.perspective){
          const scaled=this.spanRadius*view.projectionY*frame.height;
          this.spanWidthPixels=Math.min(maxPixels,(scaled/(-a.z)+scaled/(-b.z))*.5);
        }
        const projection=frame.camera.projectionMatrix;
        a.applyMatrix4(projection);b.applyMatrix4(projection);
        const aspect=Math.abs(projection.elements[5]/projection.elements[0]);
        const length=Math.hypot((a.x-b.x)*frame.height*aspect*.5,(a.y-b.y)*frame.height*.5);
        if(Number.isFinite(length))this.spanPixels=Math.min(maxPixels,length);
      }
    }
    this.pixels=Math.max(this.fromPixels,this.toPixels,this.spanWidthPixels*3);
    return this.showSpan||this.showStart||this.showEnd;
  }
  rowVisible(row:Resolved){
    const p=this.parts.get(row.id);if(!p)return false;
    if(this.coreOnly&&p.kind!=='beam-core')return false;
    if(this.capsOnly&&spansBeam(p.kind))return false;
    if(this.omitFlow&&(p.kind==='beam-flow'||p.kind==='decoration'))return false;
    return spansBeam(p.kind)?this.showSpan:p.kind==='beam-emitter'?this.showStart:this.showEnd;
  }
  decorationScale(row:Resolved){return this.parts.get(row.id)?.scale??row.scale;}
  layout(row:Resolved){
    const p=this.parts.get(row.id)!;
    if(spansBeam(p.kind)){
      const half=this.length*.5;
      return {x:this.visibleOffset,scale:p.scale,source:(half+this.visibleOffset)/p.scale,
        target:(half-this.visibleOffset)/p.scale,half:this.visibleLength*.5/p.scale,
        height:p.halfHeight*(p.kind==='beam-core'?this.coreCrop:1)};
    }
    return {x:p.kind==='beam-emitter'?-this.length*.5:this.length*.5,scale:p.scale*this.capScale,
      source:0,target:0,half:p.halfHeight,height:p.halfHeight};
  }
  cost(plan:Plan,time:number):FxCost{
    const cost:FxCost={calls:0,instances:0,coverage:0,reads:0,volume:0};
    for(const batch of plan.batches){
      let active=false;
      for(const row of batch){
        if(!activeAt(row,time)||!this.rowVisible(row))continue;
        const p=this.parts.get(row.id)!;
        // Bound estimates to visible projected area, not distance between offscreen endpoints.
        const area=spansBeam(p.kind)
          ?Math.min(4,this.spanPixels*this.spanWidthPixels*(p.kind==='beam-core'?this.coreCrop:1)/(240*240))
          :Math.min(4,((p.kind==='beam-emitter'?this.fromPixels:this.toPixels)*this.capScale)**2/(240*240));
        const n=p.kind==='decoration'?particleCount(row,plan.lite):1;
        active=true;cost.instances+=n;cost.coverage+=area*n;
        cost.reads+=area*n*(row.look.cloud>0?(plan.lite?1:2):0);
      }
      if(active)cost.calls++;
    }
    return cost;
  }
}
