// Cosmetic slabs: static chunk instances until activated, real Rapier bodies only near
// the player or the next game projectile step. Session-only; no world save participation.
import * as THREE from 'three';
import type {EntityManager} from '../../../entity/EntityManager';
import type {BulletManager} from '../../combat/BulletManager';
import type {ChunkManager} from '../ChunkManager';
import {scenerySlabPieces} from './SceneryGeometry';
import {scenerySlabMaterial} from './MapEntityDecorBase';
import {MOBILE_RUNTIME} from '../../../platform/RuntimeBudget';

type Point={x:number;y:number;z:number};
type Span={a:Point;b:Point;r:number};
type Slab=ReturnType<ChunkManager['queryScenerySlabs']>[number];
type Frag={mesh:THREE.Mesh;half:THREE.Vector3;hull:Float32Array;entityId?:number;body?:number};
type Cluster={plan:Slab;pieces:Frag[];near:boolean};
const Y_AXIS=new THREE.Vector3(0,1,0);
const distSq=(p:Point,a:Point,b:Point)=>{
  const dx=b.x-a.x,dy=b.y-a.y,dz=b.z-a.z,den=dx*dx+dy*dy+dz*dz;
  const t=den>1e-8?Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy+(p.z-a.z)*dz)/den)):0;
  return (p.x-a.x-dx*t)**2+(p.y-a.y-dy*t)**2+(p.z-a.z-dz*t)**2;
};
export class SceneryPhysics{
  private clusters=new Map<string,Cluster>();
  private meshPool:THREE.Mesh[]=[];
  private readonly bodyLimit=MOBILE_RUNTIME?24:48;
  private readonly recordLimit=MOBILE_RUNTIME?10:18;
  private active=0;
  constructor(private scene:THREE.Scene,private em:EntityManager,private chunks:ChunkManager){}
  get stats(){return {clusters:this.clusters.size,bodies:this.active,pieces:[...this.clusters.values()].reduce((n,c)=>n+c.pieces.length,0)};}
  private id(p:Slab){return p.key+':'+p.local;}
  /** Use actual bevelled hull support points, not imaginary box corners. */
  private supportY(f:Frag):number{
    const p=f.mesh.position,q=f.mesh.quaternion,pts=f.hull,tmp=new THREE.Vector3();
    let required=-Infinity;
    for(let i=0;i<pts.length;i+=3){
      tmp.set(pts[i],pts[i+1],pts[i+2]).applyQuaternion(q);
      const h=this.em.supportHeightAt(p.x+tmp.x,p.z+tmp.z,p.y+.3,f.entityId);
      if(Number.isFinite(h))required=Math.max(required,h-tmp.y);
    }
    return required;
  }
  private restOnGround(f:Frag):void{
    const required=this.supportY(f);
    if(Number.isFinite(required))f.mesh.position.y=required+.008;
  }
  private awaken(f:Frag):void{
    if(f.body!==undefined||!this.em.physics)return;
    this.restOnGround(f);
    const p=f.mesh.position;
    const e=this.em.create({kind:'structure',x:p.x,y:p.y,z:p.z,physics:{type:'dynamic',options:{
      shape:{type:'convexHull',points:f.hull,hx:f.half.x,hy:f.half.y,hz:f.half.z},
      characterSurface:'settled',density:.065,restitution:.06,friction:.28,linearDamping:.72,angularDamping:1.15,canSleep:true,ccd:true
    }}});
    if(!e.rigidBody){this.em.destroy(e.id);return;}
    f.entityId=e.id;f.body=e.rigidBody.handle;this.em.physics.setRotation(f.body,f.mesh.quaternion);
    this.em.physics.sleep(f.body);this.active++;
  }
  private park(f:Frag):void{
    if(f.body===undefined)return;
    this.sync(f);
    // An airborne fragment going out of the active radius should never hang in midair.
    // Settle its frozen cosmetic pose against real terrain when no longer simulated.
    const p=f.mesh.position,h=this.em.groundHeightAt(p.x,p.z,p.y+.5);
    if(Number.isFinite(h)&&p.y-h>f.half.y+.35){
      const yaw=new THREE.Euler().setFromQuaternion(f.mesh.quaternion,'YXZ').y;
      f.mesh.quaternion.setFromAxisAngle(Y_AXIS,yaw);this.restOnGround(f);
    }
    if(f.entityId!==undefined)this.em.destroy(f.entityId);
    f.body=undefined;f.entityId=undefined;this.active--;
  }
  private sync(f:Frag):void{
    const phys=this.em.physics;if(f.body===undefined||!phys||phys.isSleeping(f.body))return;
    const p=phys.getPosition(f.body),q=phys.getRotation(f.body);
    f.mesh.position.set(p.x,p.y,p.z);
    f.mesh.quaternion.set(q.x,q.y,q.z,q.w);
    // A remote/missing ground patch can let a fragment sink past the actual surface.
    // Do not pin ordinary contacts to a heightfield: recover only a buried center.
    const h=this.em.groundHeightAt(p.x,p.z,p.y+.5);
    if(Number.isFinite(h)&&p.y<h-.025){
      const y=this.supportY(f)+.012;
      if(Number.isFinite(y)&&y>p.y+.035){
        phys.setPosition(f.body,p.x,y,p.z);
        const v=phys.getLinearVelocity(f.body);
        phys.setLinearVelocity(f.body,v.x,Math.max(0,v.y),v.z);
        f.mesh.position.y=y;
      }
    }
  }

  private make(p:Slab):Cluster|null{
    const template=scenerySlabPieces(p.variant);
    if(this.active+template.length>this.bodyLimit||!this.chunks.setSlabVisualHidden(p.key,p.local,true))return null;
    const pieces:Frag[]=[];
    for(const part of template){
      const mesh=this.meshPool.pop()??new THREE.Mesh(part.geo,scenerySlabMaterial());
      mesh.geometry=part.geo;mesh.material=scenerySlabMaterial();mesh.scale.setScalar(p.scale);
      const off=part.center.clone().multiplyScalar(p.scale).applyAxisAngle(Y_AXIS,p.rotY);
      mesh.position.set(p.x+off.x,p.y+off.y+.035,p.z+off.z);
      mesh.quaternion.setFromAxisAngle(Y_AXIS,p.rotY+part.yaw);mesh.name='scenery:slab-fragment';
      mesh.visible=true;this.scene.add(mesh);
      const f:Frag={mesh,half:part.half.clone().multiplyScalar(p.scale),hull:part.hull.map(n=>n*p.scale)};pieces.push(f);this.awaken(f);
    }
    return {plan:p,pieces,near:true};
  }
  private release(id:string,c:Cluster):void{
    for(const f of c.pieces){this.park(f);this.scene.remove(f.mesh);this.meshPool.push(f.mesh);}
    this.chunks.setSlabVisualHidden(c.plan.key,c.plan.local,false);
    this.clusters.delete(id);
  }
  /** Before actual fixed physics steps: consider the current and next short projectile path. */
  prepare(player:Point,pools:readonly (BulletManager|null)[],stepWindow:number):void{
    if(!this.em.physics)return;
    const spans:Span[]=[{a:player,b:player,r:4.7}];
    for(const pool of pools)pool?.forEachActive(b=>{
      const rb=b.entity.rigidBody;if(!rb)return;
      const p=this.em.physics!.getPosition(rb.handle),v=this.em.physics!.getLinearVelocity(rb.handle);
      spans.push({a:p,b:{x:p.x+v.x*stepWindow,y:p.y+v.y*stepWindow,z:p.z+v.z*stepWindow},r:2.2});
    });
    const nearby=(point:Point,extra=0)=>spans.some(s=>distSq(point,s.a,s.b)<(s.r+extra)**2);
    // Park genuine bodies once they leave all local activation spheres. Their meshes retain
    // the current transform while the chunk remains loaded, so nothing teleports on return.
    for(const [id,c] of this.clusters){
      if(!this.chunks.hasSceneryLayer(c.plan.key)){this.release(id,c);continue;}
      this.chunks.setSlabVisualHidden(c.plan.key,c.plan.local,true);
      c.near=nearby(c.plan,1)||c.pieces.some(f=>nearby(f.mesh.position,1));
      for(const f of c.pieces)if(!nearby(f.mesh.position,1))this.park(f);
    }
    // Existing displaced fragments take priority for reactivation.
    for(const c of this.clusters.values())if(c.near)for(const f of c.pieces)if(this.active<this.bodyLimit&&nearby(f.mesh.position))this.awaken(f);
    const wanted=new Map<string,{p:Slab;distance:number}>();
    for(const s of spans){
      const x=(s.a.x+s.b.x)*.5,z=(s.a.z+s.b.z)*.5;
      const radius=s.r+Math.hypot(s.a.x-s.b.x,s.a.z-s.b.z)*.5;
      for(const p of this.chunks.queryScenerySlabs(x,z,radius)){
        const id=this.id(p),distance=distSq(p,s.a,s.b);
        if(distance>s.r*s.r||this.clusters.has(id))continue;
        if(!wanted.has(id)||wanted.get(id)!.distance>distance)wanted.set(id,{p,distance});
      }
    }
    for(const [id,{p}] of [...wanted].sort((a,b)=>a[1].distance-b[1].distance)){
      if(this.clusters.size>=this.recordLimit){
        const far=[...this.clusters].filter(([,c])=>!c.near).sort((a,b)=>distSq(b[1].plan,player,player)-distSq(a[1].plan,player,player))[0];
        if(!far||distSq(far[1].plan,player,player)<18*18)continue;
        this.release(far[0],far[1]);
      }
      const c=this.make(p);if(c)this.clusters.set(id,c);
    }
  }
  syncAfterPhysics():void{for(const c of this.clusters.values())for(const f of c.pieces)this.sync(f);}
  clear():void{for(const [id,c] of this.clusters)this.release(id,c);this.meshPool.length=0;}
}
