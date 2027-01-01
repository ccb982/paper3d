import { Quaternion, Vector3 } from 'three';
import { METRES_PER_GAME_UNIT as unit, type BodyImpulse, type HitPart, type Point, type Pose } from '@haimao/contract';
import type { BodyImpact, FootContact } from '../../services/physics/BodyImpact';
import type { PhysicsWorld } from '../../services/physics/PhysicsWorld';
import type { SceneAdapter } from './sceneAdapter';

type Part=HitPart & {p:Vector3;q:Quaternion};
const clamp=(v:number,half:number)=>Math.max(-half,Math.min(half,v));
const MAX_IMPACTS=32;
/** 游戏冲量的手感增益，仅作用于海猫的接入边界；不改骨架质量、PD 或伤害。
 * 9:1 尺度转换仍保留，物理线程仍统一限制单次/同批冲量。 */
export const HAIMAO_IMPACT_GAIN:Readonly<Record<BodyImpact['kind'],number>> = Object.freeze({
  bullet:16, character:10, fire:6,
});

/** 主场景只做碰撞检测。冲量绑定到当时命中的骨骼，交给下一包观测带走一次。 */
export class HaimaoBody {
  private parts:Part[]=[];
  private setPart?:ReturnType<PhysicsWorld['bindKinematicParts']>;
  private feet:FootContact[]=[];
  private pending:BodyImpulse[]=[];
  private readonly v=new Vector3();
  private readonly r=new Quaternion();
  private readonly at=new Vector3();
  private readonly offset=new Vector3();
  private readonly root=new Vector3();
  private readonly local=new Vector3();
  private readonly closest=new Vector3();
  private readonly boxCenter=new Vector3();
  private readonly minPoint=new Vector3();
  private scattered=false;
  get footContacts():readonly FootContact[]{return this.scattered?[]:this.feet;}

  bind(physics:PhysicsWorld,id:number,rig:HitPart[]) {
    this.parts=rig.map(part=>({...part,p:new Vector3(),q:new Quaternion()}));
    this.setPart=physics.bindKinematicParts(id,rig.map(({shape:s})=>s.type==='cuboid'
      ? {type:'cuboid',hx:s.hx/unit,hy:s.hy/unit,hz:s.hz/unit}
      : {type:'capsule',radius:s.radius/unit,halfHeight:s.halfHeight/unit}));
    this.feet=this.parts.filter(p=>p.key.startsWith('foot_')).map(()=>({x:0,y:0,z:0,outX:0,outZ:0}));
    this.pending.length=0;
  }

  update(pose:Pose,adapter:SceneAdapter,root:Point) {
    this.scattered=pose.scatter>0;
    if(this.scattered)this.pending.length=0;
    this.root.copy(root);
    let foot=0;
    for(let i=0;i<this.parts.length;i++){
      const part=this.parts[i],j=part.bone*7;
      part.p.fromArray(pose.bones,j).multiplyScalar(1/unit);
      part.p.x+=adapter.origin.x;
      part.p.z+=adapter.origin.z;
      part.q.fromArray(pose.bones,j+3).normalize();
      this.offset.copy(part.offset).applyQuaternion(part.q).multiplyScalar(1/unit).add(part.p).sub(this.root);
      this.setPart?.(i,this.offset,part.q);
      if(part.key.startsWith('foot_')){
        const f=this.feet[foot++],side=part.key.endsWith('_l')?1:-1;
        const sole=this.v.set(0,-.068,0).applyQuaternion(part.q).multiplyScalar(1/unit).add(part.p);
        f.x=sole.x;f.y=sole.y;f.z=sole.z;
        f.outX=side*Math.sin(pose.yaw);f.outZ=side*Math.cos(pose.yaw);
      }
    }
  }

  /** 在各段自身坐标系里投到盒子或胶囊表面，不按人形高度猜部位。 */
  contact(point:Point) {
    if(this.scattered||!this.parts.length)return;
    const at=this.at.copy(point);
    let distance=Infinity,chosen:Part|undefined;
    for(const part of this.parts){
      const o=this.boxCenter.copy(part.offset),s=part.shape;
      const a=this.local.subVectors(at,part.p).multiplyScalar(unit).applyQuaternion(this.r.copy(part.q).invert()).sub(o);
      const b=this.closest.copy(a);
      if(s.type==='cuboid')b.set(clamp(a.x,s.hx),clamp(a.y,s.hy),clamp(a.z,s.hz));
      else {
        const y=clamp(a.y,s.halfHeight);
        b.y-=y;b.clampLength(0,s.radius);b.y+=y;
      }
      const d=a.distanceToSquared(b);
      if(d<distance) {distance=d;chosen=part;this.minPoint.copy(b).add(o);}
    }
    if(!chosen||!Number.isFinite(distance))return;
    const {x,y,z}=this.minPoint;
    return {bone:chosen.bone,localPoint:{x,y,z}};
  }

  receive(hit:BodyImpact) {
    const contact=this.contact(hit.point);
    if(!contact)return;
    const {x,y,z}=hit.impulse;
    if(!Number.isFinite(x+y+z))return;
    const gain=unit*HAIMAO_IMPACT_GAIN[hit.kind];
    const impulse={x:x*gain,y:y*gain,z:z*gain};
    // 防止大批重叠弹、持续帧阻塞一次性堆出无界动量。
    if(this.pending.length<MAX_IMPACTS)this.pending.push({...contact,kind:hit.kind,impulse});
  }
  take():BodyImpulse[]|undefined {
    if(!this.pending.length)return;
    const hits=this.pending;
    this.pending=[];
    return hits;
  }
}
