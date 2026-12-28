// A free, tapered elastic rod. Fixed-step position-based stretch/bend and contact
// constraints, per-particle aerodynamic/hydrodynamic drag and wetting. All values
// are in base hall coordinates, exaggerated game scale for one visible hair.
import * as THREE from 'three';
import type { SolidBox } from './RoomPhysics';

export interface HairEnvironment {
  halfWidth:number; halfDepth:number; ceiling:number;
  boxes:readonly SolidBox[];
  player:{x:number;y:number;z:number};
  air(x:number,y:number,z:number,out:THREE.Vector3):number;
  fluid(x:number,y:number,z:number,out:THREE.Vector3):number;
  soil(x:number,z:number):number|undefined;
}
const clamp=THREE.MathUtils.clamp;
const STEP=1/120, ITER=10;
type Link={a:number;b:number;rest:number;compliance:number;lambda:number};
export class HairStrand {
  readonly points:THREE.Vector3[]=[];
  readonly previous:THREE.Vector3[]=[];
  readonly velocities:THREE.Vector3[]=[];
  readonly radii:Float32Array;
  readonly wet:Float32Array;
  readonly dirt:Float32Array;
  readonly restLength:number;
  readonly rootRadius:number;
  private readonly links:Link[]=[];
  private readonly bend:Link[]=[];
  private readonly pinTarget=new THREE.Vector3();
  private readonly sample=new THREE.Vector3();
  private readonly delta=new THREE.Vector3();
  private readonly candidates:SolidBox[]=[];
  private readonly grounded:Uint8Array;
  private readonly floor:Float32Array;
  private readonly contact:Uint8Array;
  private readonly min=new THREE.Vector3();
  private readonly max=new THREE.Vector3();
  private readonly center=new THREE.Vector3();
  private accumulator=0;
  private pin=-1;
  constructor(origin:THREE.Vector3, random:()=>number=Math.random) {
    const length=.68+random()*1.30, rootRadius=.010+random()*.017;
    const count=Math.max(16,Math.min(29,Math.ceil(length/.065)+1));
    this.restLength=length;this.rootRadius=rootRadius;
    this.radii=new Float32Array(count);this.wet=new Float32Array(count);this.dirt=new Float32Array(count);
    this.grounded=new Uint8Array(count);this.floor=new Float32Array(count);this.contact=new Uint8Array(count);
    const yaw=random()*Math.PI*2, twist=(random()-.5)*4.6, curl=(random()-.5)*2.2, wave=.15+random()*1.05;
    const cycles=.6+random()*1.9, phase=random()*Math.PI*2, tip=.08+random()*.27, taper=.6+random()*1.35;
    const ds=length/(count-1), direction=new THREE.Vector3();
    const p=origin.clone();
    for(let i=0;i<count;i++){
      const u=i/(count-1);
      if(i){
        const heading=yaw+curl*u+wave*Math.sin(u*Math.PI*cycles+phase)+twist*u*.22;
        direction.set(Math.cos(heading), .13*Math.sin(u*Math.PI*2+phase)+.23*Math.sin(u*twist), Math.sin(heading)).normalize();
        p.addScaledVector(direction,ds);
      }
      this.points.push(p.clone());this.previous.push(p.clone());this.velocities.push(new THREE.Vector3());
      this.radii[i]=rootRadius*(tip+(1-tip)*Math.pow(1-u,taper));
      if(i)this.links.push({a:i-1,b:i,rest:ds,compliance:0,lambda:0});
      if(i>1)this.bend.push({a:i-2,b:i,rest:this.points[i-2].distanceTo(p),compliance:.000085+rootRadius*.0018,lambda:0});
    }
    // Center its randomized natural shape at the spawn point.
    this.centroid(this.center);this.delta.subVectors(origin,this.center);
    for(let i=0;i<count;i++){this.points[i].add(this.delta);this.previous[i].copy(this.points[i]);}
  }
  get pinned(){return this.pin>=0;}
  get wetness(){let sum=0;for(const w of this.wet)sum+=w;return sum/this.wet.length;}
  centroid(out:THREE.Vector3):THREE.Vector3{
    out.set(0,0,0);for(const p of this.points)out.add(p);return out.multiplyScalar(1/this.points.length);
  }
  nearest(target:THREE.Vector3,out:THREE.Vector3):number {
    let best=Infinity,index=0;
    for(let i=0;i<this.points.length;i++){const d=this.points[i].distanceToSquared(target);if(d<best){best=d;index=i;}}
    out.copy(this.points[index]);return index;
  }
  grasp(target:THREE.Vector3){if(this.pin>=0)return false;this.pin=this.nearest(target,this.pinTarget);return true;}
  follow(x:number,y:number,z:number){
    if(this.pin<0)return;
    this.delta.set(x,y,z).sub(this.pinTarget);
    if(this.delta.lengthSq()>9){ // discontinuous relocation (scene/debug travel), not a huge spring impulse
      for(let i=0;i<this.points.length;i++){this.points[i].add(this.delta);this.previous[i].add(this.delta);this.velocities[i].set(0,0,0);}
    }
    this.pinTarget.set(x,y,z);
  }
  release(){if(this.pin<0)return false;this.pin=-1;return true;}
  /** Weighted XPBD distance constraint. Stretch is inextensible; second-neighbour
   * chord length encodes randomized natural curvature, with compliant wet bending. */
  private constrain(c:Link,dt:number){
    const a=this.points[c.a],b=this.points[c.b],d=this.delta.subVectors(b,a),l=d.length();
    if(l<1e-8)return;
    const w1=c.a===this.pin?0:1,w2=c.b===this.pin?0:1;
    const wet=(this.wet[c.a]+this.wet[c.b])*.5;
    const alpha=c.compliance*(1+wet*2.2)/(dt*dt);
    const dl=(-(l-c.rest)-alpha*c.lambda)/(w1+w2+alpha);
    c.lambda+=dl;d.multiplyScalar(dl/l);
    a.addScaledVector(d,-w1);b.addScaledVector(d,w2);
  }
  /** Swept sphere against thin fixtures at the predicted step, then iterative contacts. */
  private sweep(i:number){
    if(i===this.pin)return;
    const p=this.points[i],a=this.previous[i],r=this.radii[i];
    const dx=p.x-a.x,dy=p.y-a.y,dz=p.z-a.z;
    let best=1,bestAxis=0,bestDir=0;
    for(const b of this.candidates){
      const x0=b.minX-r,x1=b.maxX+r,y0=b.minY-r,y1=b.maxY+r,z0=b.minZ-r,z1=b.maxZ+r;
      if(a.x>x0&&a.x<x1&&a.y>y0&&a.y<y1&&a.z>z0&&a.z<z1)continue;
      let lo=0,hi=best,axis=0,dir=0;
      if(Math.abs(dx)<1e-8){if(a.x<=x0||a.x>=x1)continue;}
      else {const t=(dx>0?x0-a.x:x1-a.x)/dx,e=(dx>0?x1-a.x:x0-a.x)/dx;if(t>lo){lo=t;axis=0;dir=dx>0?-1:1;}hi=Math.min(hi,e);}
      if(Math.abs(dy)<1e-8){if(a.y<=y0||a.y>=y1)continue;}
      else {const t=(dy>0?y0-a.y:y1-a.y)/dy,e=(dy>0?y1-a.y:y0-a.y)/dy;if(t>lo){lo=t;axis=1;dir=dy>0?-1:1;}hi=Math.min(hi,e);}
      if(Math.abs(dz)<1e-8){if(a.z<=z0||a.z>=z1)continue;}
      else {const t=(dz>0?z0-a.z:z1-a.z)/dz,e=(dz>0?z1-a.z:z0-a.z)/dz;if(t>lo){lo=t;axis=2;dir=dz>0?-1:1;}hi=Math.min(hi,e);}
      if(hi>=lo&&lo>=0&&lo<best&&dir){best=lo;bestAxis=axis;bestDir=dir;}
    }
    if(best<1){
      p.set(a.x+dx*best,a.y+dy*best,a.z+dz*best);
      if(bestAxis===0)p.x+=bestDir*.0001;else if(bestAxis===1)p.y+=bestDir*.0001;else p.z+=bestDir*.0001;
      this.contact[i]=1;
    }
  }
  private projectContact(i:number,env:HairEnvironment){
    if(i===this.pin)return;
    const p=this.points[i],old=this.previous[i],r=this.radii[i];
    const loX=-env.halfWidth+r,hiX=env.halfWidth-r,loZ=-env.halfDepth+r,hiZ=env.halfDepth-r;
    p.x=clamp(p.x,loX,hiX);p.z=clamp(p.z,loZ,hiZ);p.y=Math.min(p.y,env.ceiling-r);
    const soil=env.soil(p.x,p.z),floor=soil??0;
    this.floor[i]=floor;
    if(p.y<floor+r){p.y=floor+r;this.grounded[i]=1;this.contact[i]=1;}
    for(const b of this.candidates){
      const lx=b.minX-r,hx=b.maxX+r,ly=b.minY-r,hy=b.maxY+r,lz=b.minZ-r,hz=b.maxZ+r;
      if(p.x<=lx||p.x>=hx||p.y<=ly||p.y>=hy||p.z<=lz||p.z>=hz)continue;
      // Entered from a known face: preserve the contact side instead of allowing
      // a wind-driven node or fast thrown prop to squeeze through the entire box.
      if(old.y>=hy)p.y=hy;
      else if(old.y<=ly&&ly>=floor+r)p.y=ly;
      else if(old.x<=lx)p.x=lx;
      else if(old.x>=hx)p.x=hx;
      else if(old.z<=lz)p.z=lz;
      else if(old.z>=hz)p.z=hz;
      else {
        const bottom=ly>=floor+r?p.y-ly:Infinity;
        const m=Math.min(p.x-lx,hx-p.x,bottom,hy-p.y,p.z-lz,hz-p.z);
        if(m===p.x-lx)p.x=lx;else if(m===hx-p.x)p.x=hx;
        else if(m===bottom)p.y=ly;else if(m===hy-p.y)p.y=hy;
        else if(m===p.z-lz)p.z=lz;else p.z=hz;
      }
      this.contact[i]=1;
    }
    const px=p.x-env.player.x,pz=p.z-env.player.z,dist=Math.hypot(px,pz);
    if(dist<.40+r&&p.y>=env.player.y-.05&&p.y<env.player.y+1.55){
      if(p.y<env.player.y+.12){ // sole presses it against the actual floor
        p.y=Math.max(floor+r,Math.min(p.y,env.player.y+r));this.grounded[i]=1;
      }else if(dist>1e-6){ const s=(.40+r)/dist;p.x=env.player.x+px*s;p.z=env.player.z+pz*s; }
      this.contact[i]=1;
    }
    if(p.y<floor+r){p.y=floor+r;this.grounded[i]=1;}
  }
  private broadphase(env:HairEnvironment){
    this.min.set(Infinity,Infinity,Infinity);this.max.set(-Infinity,-Infinity,-Infinity);
    for(const p of this.points){this.min.min(p);this.max.max(p);}
    if(this.pin>=0){this.min.min(this.pinTarget);this.max.max(this.pinTarget);}
    this.min.addScalar(-.45);this.max.addScalar(.45);this.candidates.length=0;
    for(const b of env.boxes)if(b.minX<=this.max.x&&b.maxX>=this.min.x&&b.minY<=this.max.y&&b.maxY>=this.min.y&&b.minZ<=this.max.z&&b.maxZ>=this.min.z)this.candidates.push(b);
  }
  step(dt:number,env:HairEnvironment){
    this.accumulator=Math.min(.085,this.accumulator+Math.max(0,dt));
    this.broadphase(env);
    while(this.accumulator>=STEP){this.accumulator-=STEP;this.substep(STEP,env);}
  }
  private substep(dt:number,env:HairEnvironment){
    let maxPredicted=0;
    for(let i=0;i<this.points.length;i++){
      const p=this.points[i],v=this.velocities[i];this.previous[i].copy(p);this.grounded[i]=this.contact[i]=0;
      const air=env.air(p.x,p.y,p.z,this.sample);
      const wet=this.wet[i],radius=this.radii[i];
      // Thin dry hairs have high area-to-mass ratio; thicker/wetter hair accelerates less.
      const airDrag=(.25+11*Math.min(1,air))*(.016/Math.max(.004,radius))/(1+wet*1.7);
      v.lerp(this.sample,1-Math.exp(-airDrag*dt));
      const liquid=clamp(env.fluid(p.x,p.y,p.z,this.sample),0,1);
      if(liquid>0){v.lerp(this.sample,1-Math.exp(-18*liquid*dt));this.wet[i]+=(1-wet)*(1-Math.exp(-liquid*9*dt));}
      else this.wet[i]=Math.max(0,wet-dt*(.015+.085*Math.min(1,air)));
      v.y-=9.81*(1-liquid*.78)*(1+wet*.22)*dt;
      v.clampLength(0,24);
      maxPredicted=Math.max(maxPredicted,v.length());
      if(i===this.pin){maxPredicted=Math.max(maxPredicted,p.distanceTo(this.pinTarget)/dt);p.copy(this.pinTarget);}
      else {p.addScaledVector(v,dt);this.sweep(i);}
      this.projectContact(i,env);
    }
    for(const c of this.links)c.lambda=0;for(const c of this.bend)c.lambda=0;
    for(let pass=0;pass<ITER;pass++){
      if(pass%2===0){for(const c of this.links)this.constrain(c,dt);}
      else {for(let i=this.links.length-1;i>=0;i--)this.constrain(this.links[i],dt);}
      for(const c of this.bend)this.constrain(c,dt);
      // Adjacent particles intentionally overlap; non-neighbours repel at actual strand radii.
      if(pass%2===1)for(let i=0;i<this.points.length;i++)for(let j=i+3;j<this.points.length;j++){
        const a=this.points[i],b=this.points[j],d=this.delta.subVectors(b,a),l=d.length(),r=this.radii[i]+this.radii[j];
        if(l>=r||l<1e-7)continue;
        const wi=i===this.pin?0:1,wj=j===this.pin?0:1;
        d.multiplyScalar((r-l)/(l*(wi+wj)));
        a.addScaledVector(d,-wi);b.addScaledVector(d,wj);
      }
      for(let i=0;i<this.points.length;i++)this.projectContact(i,env);
      if(this.pin>=0)this.points[this.pin].copy(this.pinTarget);
    }
    const hadContact=this.contact.some(v=>v!==0);
    for(let i=0;i<this.points.length;i++){
      const p=this.points[i],v=this.velocities[i],predicted=v.length();v.subVectors(p,this.previous[i]).multiplyScalar(1/dt);
      // Projection repairs penetration; it must not be interpreted as an explosion
      // impulse. Cap reconstructed velocities by actual incoming energy and damp
      // the coupled rod when any node hit an obstacle.
      v.clampLength(0,Math.min(24,maxPredicted+.06));
      if(hadContact&&i!==this.pin)v.multiplyScalar(.95);
      if(this.contact[i])v.clampLength(0,predicted*.75+.04);
      if(this.contact[i]){
        const friction=this.grounded[i]?(1-.46*this.wet[i])*.72:.38;
        v.multiplyScalar(1-friction);
        if(this.grounded[i]){v.y=Math.max(0,v.y*.10);const soil=env.soil(p.x,p.z);
          if(soil!==undefined&&p.y<soil+.08)this.dirt[i]=Math.min(1,this.dirt[i]+dt*(.45+this.wet[i]));
        }
      }
      // Wet fibers are washed by moving liquid; dry soil stays attached until wet.
      if(this.wet[i]>.5)this.dirt[i]=Math.max(0,this.dirt[i]-dt*.07);
      v.clampLength(0,24);
    }
  }
}
