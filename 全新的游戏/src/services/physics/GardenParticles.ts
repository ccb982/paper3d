// Local 2.5-D particle-in-cell garden. Soil parcels carry plastic compaction and
// position; water parcels carry mass, velocity and a ballistic/surface mode.
// The grid is only an exchange/reconstruction field, not the source of the marks.
// Cohesion, angle-of-repose/friction and shallow free-surface pressure are cheap
// approximations for an interactive planter (not a full 3-D MPM/SPH simulation).
import type { RoomLooseContact } from './RoomPhysics';
import type { Vector3 } from 'three';
export interface GardenBedSpec { id: string; x: number; z: number; width: number; depth: number; baseY: number }
export interface GardenBedSnapshot { id: string; soil: string; water: string; moisture: string }
export type GardenSpill=(x:number,z:number,volume:number,vx:number,vz:number)=>void;
export interface GardenInteractor { x:number; y:number; z:number }
interface Load { x:number; z:number; hx:number; hz:number; power:number; dx:number; dz:number; ellipse:boolean }
const SOIL=5, WATER=7, DEPTH=.20;
const clamp=(v:number,l:number,h:number)=>Math.max(l,Math.min(h,v));
function encode(a:Float32Array):string{
  const bytes=new Uint8Array(a.buffer,a.byteOffset,a.byteLength);let s='';
  for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(s);
}
function decode(s:string,len:number):Float32Array|null{
  try {
    if(typeof s!=='string'||s.length>len*6+20)return null;
    const str=atob(s);if(str.length!==len*4)return null;
    const bytes=new Uint8Array(str.length);for(let i=0;i<str.length;i++)bytes[i]=str.charCodeAt(i);
    const a=new Float32Array(bytes.buffer);
    return a.every(Number.isFinite)?a:null;
  }catch{return null;}
}

export class GardenParticleBed {
  readonly nx:number; readonly nz:number; readonly dx:number; readonly dz:number;
  readonly minX:number; readonly minZ:number; readonly maxX:number; readonly maxZ:number;
  readonly soil:Float32Array; readonly water:Float32Array;
  readonly soilDepth:Float32Array; readonly waterDepth:Float32Array; readonly moisture:Float32Array;
  private readonly soilRaw:Float32Array; private readonly waterRaw:Float32Array;
  private readonly surface:Float32Array;
  private readonly waterMomentumX:Float32Array; private readonly waterMomentumZ:Float32Array;
  private readonly sprayHead:Int32Array; private readonly sprayNext:Int32Array;
  private readonly loads:Load[]=[];
  private previousX=Infinity; private previousZ=Infinity; private footX=0; private footZ=0;
  private walkX=0;private walkZ=1;private stride=0;private side=1; private emission=0;
  private emitCursor=0;private serial=0;
  private forceX=0;private forceZ=0;private pressure=0;
  dirty=false;
  spilling=false;
  private readonly spillBins=new Float64Array(20);
  constructor(readonly spec:GardenBedSpec, snapshot?:GardenBedSnapshot){
    this.nx=Math.ceil(spec.width/.24)+1;this.nz=Math.ceil(spec.depth/.24)+1;
    this.dx=spec.width/(this.nx-1);this.dz=spec.depth/(this.nz-1);
    this.minX=spec.x-spec.width/2;this.maxX=spec.x+spec.width/2;
    this.minZ=spec.z-spec.depth/2;this.maxZ=spec.z+spec.depth/2;
    const n=this.nx*this.nz;
    this.soil=new Float32Array(n*SOIL);this.water=new Float32Array(Math.ceil(n*.95)*WATER);
    this.soilDepth=new Float32Array(n);this.waterDepth=new Float32Array(n);this.moisture=new Float32Array(n);
    this.soilRaw=new Float32Array(n);this.waterRaw=new Float32Array(n);this.surface=new Float32Array(n);
    this.waterMomentumX=new Float32Array(n);this.waterMomentumZ=new Float32Array(n);
    this.sprayHead=new Int32Array(n);this.sprayNext=new Int32Array(this.water.length/WATER);
    let w=0;
    for(let j=0;j<this.nz;j++)for(let i=0;i<this.nx;i++){
      const k=j*this.nx+i,o=k*SOIL,x=this.minX+i*this.dx,z=this.minZ+j*this.dz;
      this.soil[o]=x;this.soil[o+1]=z;this.soil[o+4]=.03*(.5+.5*Math.sin(x*2.7+z*4.1));
      this.moisture[k]=.16;
      // Initial irregular shallow puddles. The pressure solver moves them afterwards.
      if(Math.sin(x*.64+z*.33)*Math.cos(z*1.17+x*.16)>.36 && w<this.water.length){
        this.water[w]=x;this.water[w+1]=z;this.water[w+6]=.60;w+=WATER;
      }
    }
    if(snapshot?.id===spec.id){
      const s=decode(snapshot.soil,this.soil.length),v=decode(snapshot.water,this.water.length),m=decode(snapshot.moisture,n);
      if(s&&v&&m){
        this.soil.set(s);this.water.set(v);this.moisture.set(m);
        for(let i=0;i<this.soil.length;i+=SOIL){this.soil[i]=clamp(this.soil[i],this.minX,this.maxX);this.soil[i+1]=clamp(this.soil[i+1],this.minZ,this.maxZ);this.soil[i+4]=clamp(this.soil[i+4],0,1);}
        for(let i=0;i<this.water.length;i+=WATER){this.water[i]=clamp(this.water[i],this.minX,this.maxX);this.water[i+1]=clamp(this.water[i+1],this.minZ,this.maxZ);this.water[i+6]=clamp(this.water[i+6],0,256);}
      }
    }
    this.rebuildSoil();this.rebuildWater();
  }
  contains(x:number,z:number,margin=0):boolean{return x>=this.minX-margin&&x<=this.maxX+margin&&z>=this.minZ-margin&&z<=this.maxZ+margin;}
  private sample(grid:Float32Array,x:number,z:number):number{
    const u=clamp((x-this.minX)/this.dx,0,this.nx-1),v=clamp((z-this.minZ)/this.dz,0,this.nz-1);
    const i=Math.min(this.nx-2,Math.floor(u)),j=Math.min(this.nz-2,Math.floor(v)),a=u-i,b=v-j,k=j*this.nx+i;
    return (grid[k]*(1-a)+grid[k+1]*a)*(1-b)+(grid[k+this.nx]*(1-a)+grid[k+this.nx+1]*a)*b;
  }
  sampleHeight(x:number,z:number):number{return this.spec.baseY+this.sample(this.soilDepth,x,z);}
  private scatter(grid:Float32Array,x:number,z:number,m:number):void{
    const u=clamp((x-this.minX)/this.dx,0,this.nx-1),v=clamp((z-this.minZ)/this.dz,0,this.nz-1);
    const i=Math.min(this.nx-2,Math.floor(u)),j=Math.min(this.nz-2,Math.floor(v)),a=u-i,b=v-j,k=j*this.nx+i;
    grid[k]+=m*(1-a)*(1-b);grid[k+1]+=m*a*(1-b);grid[k+this.nx]+=m*(1-a)*b;grid[k+this.nx+1]+=m*a*b;
  }
  private rebuildSoil():void{
    this.soilRaw.fill(0);
    for(let p=0;p<this.soil.length;p+=SOIL)this.scatter(this.soilRaw,this.soil[p],this.soil[p+1],DEPTH*(1-.65*this.soil[p+4]));
    // A mild reconstruction kernel smooths the particle splats while retaining heel/edge ridges.
    for(let j=0;j<this.nz;j++)for(let i=0;i<this.nx;i++){
      const k=j*this.nx+i,l=i>0?k-1:k,r=i+1<this.nx?k+1:k,b=j>0?k-this.nx:k,t=j+1<this.nz?k+this.nx:k;
      this.soilDepth[k]=Math.max(.015,this.soilRaw[k]*.64+.09*(this.soilRaw[l]+this.soilRaw[r]+this.soilRaw[b]+this.soilRaw[t]));
    }
  }
  /** Sample the real reconstructed local water column or a nearby ballistic irrigation particle. */
  sampleFluid(x:number,y:number,z:number,out:Vector3):number{
    out.set(0,0,0);if(!this.contains(x,z,.18))return 0;
    const h=this.sampleHeight(x,z),depth=this.sample(this.waterDepth,x,z);
    if(depth>.001&&y>=h-.04&&y<=h+depth+.018){
      const mass=this.sample(this.waterRaw,x,z);
      if(mass>.00001)out.set(this.sample(this.waterMomentumX,x,z)/mass,0,this.sample(this.waterMomentumZ,x,z)/mass);
      return clamp((h+depth+.02-y)/.045,.18,1);
    }
    const i=clamp(Math.round((x-this.minX)/this.dx),0,this.nx-1),j=clamp(Math.round((z-this.minZ)/this.dz),0,this.nz-1);
    for(let v=Math.max(0,j-1);v<=Math.min(this.nz-1,j+1);v++)for(let u=Math.max(0,i-1);u<=Math.min(this.nx-1,i+1);u++){
      for(let k=this.sprayHead[v*this.nx+u];k>=0;k=this.sprayNext[k]){
        const p=k*WATER,w=this.water,r=.05+.025*Math.min(3,Math.sqrt(w[p+6]));
        if((x-w[p])**2+(y-w[p+2])**2+(z-w[p+1])**2<r*r){out.set(w[p+3],w[p+5],w[p+4]);return .8;}
      }
    }
    return 0;
  }
  private rebuildWater():void{
    this.waterRaw.fill(0);this.waterMomentumX.fill(0);this.waterMomentumZ.fill(0);this.sprayHead.fill(-1);
    for(let p=0;p<this.water.length;p+=WATER){
      const w=this.water;if(w[p+6]<=.015)continue;
      if(w[p+2]<=0){
        const m=.075*w[p+6];this.scatter(this.waterRaw,w[p],w[p+1],m);
        this.scatter(this.waterMomentumX,w[p],w[p+1],m*w[p+3]);this.scatter(this.waterMomentumZ,w[p],w[p+1],m*w[p+4]);
      }else{
        const i=clamp(Math.round((w[p]-this.minX)/this.dx),0,this.nx-1),j=clamp(Math.round((w[p+1]-this.minZ)/this.dz),0,this.nz-1),k=p/WATER,cell=j*this.nx+i;
        this.sprayNext[k]=this.sprayHead[cell];this.sprayHead[cell]=k;
      }
    }
    for(let j=0;j<this.nz;j++)for(let i=0;i<this.nx;i++){
      const k=j*this.nx+i,l=i>0?k-1:k,r=i+1<this.nx?k+1:k,b=j>0?k-this.nx:k,t=j+1<this.nz?k+this.nx:k;
      this.waterDepth[k]=this.waterRaw[k]*.64+.09*(this.waterRaw[l]+this.waterRaw[r]+this.waterRaw[b]+this.waterRaw[t]);
      this.surface[k]=this.soilDepth[k]+this.waterDepth[k];
    }
  }
  private collectLoads(player:GardenInteractor,footVy:number,contacts:readonly RoomLooseContact[]):void{
    this.loads.length=0;
    // Track two alternating footprints from actual character displacement, not a decal.
    if(this.contains(player.x,player.z,.3)&&player.y>=this.spec.baseY-.10&&player.y<=this.spec.baseY+.42){
      const dx=player.x-this.previousX,dz=player.z-this.previousZ,d=Math.hypot(dx,dz);
      if(Number.isFinite(d)&&d>.008&&d<1.2){this.walkX=dx/d;this.walkZ=dz/d;this.stride+=d;}
      if(!Number.isFinite(d)||d>1.2||this.stride>=.42||Math.hypot(player.x-this.footX,player.z-this.footZ)>.55){
        this.side=-this.side;this.stride=0;
        this.footX=player.x+this.walkZ*this.side*.19;this.footZ=player.z-this.walkX*this.side*.19;
      }
      const power=1.05+clamp(-footVy*.11,0,.85);
      this.loads.push({x:this.footX,z:this.footZ,hx:.24,hz:.37,power,dx:this.walkX,dz:this.walkZ,ellipse:true});
      if(d<.009){
        this.loads.push({x:player.x-this.walkZ*this.side*.19,z:player.z+this.walkX*this.side*.19,hx:.23,hz:.33,power:.75,dx:this.walkX,dz:this.walkZ,ellipse:true});
      }
      this.previousX=player.x;this.previousZ=player.z;
    }else{this.previousX=Infinity;this.previousZ=Infinity;}
    for(const b of contacts){
      if(b.maxX<this.minX||b.minX>this.maxX||b.maxZ<this.minZ||b.minZ>this.maxZ||b.minY>this.spec.baseY+.28||b.maxY<this.spec.baseY)continue;
      const power=(1.25+clamp(-b.vy*.14,0,1.5))*clamp((this.spec.baseY+.28-b.minY)/.2,.12,1);
      this.loads.push({x:(b.minX+b.maxX)*.5,z:(b.minZ+b.maxZ)*.5,hx:(b.maxX-b.minX)*.5+.06,hz:(b.maxZ-b.minZ)*.5+.06,power,dx:0,dz:1,ellipse:false});
    }
    if(this.loads.length)this.dirty=true;
  }
  private forces(x:number,z:number):void{
    this.forceX=this.forceZ=this.pressure=0;
    for(const b of this.loads){
      const dx=x-b.x,dz=z-b.z;
      const u=(dx*b.dz-dz*b.dx)/b.hx,v=(dx*b.dx+dz*b.dz)/b.hz;
      const q=b.ellipse?Math.hypot(u,v):Math.max(Math.abs(u),Math.abs(v));
      if(q>=1)continue;
      const amount=b.power*(1-.46*q*q);
      const d=Math.max(.08,Math.hypot(dx,dz));
      this.forceX+=amount*dx/d;this.forceZ+=amount*dz/d;this.pressure=Math.max(this.pressure,amount);
    }
  }
  private emit(x:number,z:number,mass:number):void{
    if(!this.contains(x,z,.01))return;
    const n=this.water.length/WATER;
    for(let j=0;j<n;j++){
      const i=(this.emitCursor+j)%n,p=i*WATER;
      if(this.water[p+6]>.015)continue;
      const phase=++this.serial*2.399963;
      this.water[p]=clamp(x+.09*Math.sin(phase),this.minX,this.maxX);
      this.water[p+1]=clamp(z+.07*Math.cos(phase),this.minZ,this.maxZ);
      this.water[p+2]=2.55;this.water[p+3]=.1*Math.sin(phase);this.water[p+4]=.1*Math.cos(phase);
      this.water[p+5]=-1.2;this.water[p+6]=mass;this.emitCursor=(i+1)%n;return;
    }
    // Saturated particle pool: coalesce water into a nearby parcel. No source
    // volume is lost just because every render/simulation slot is occupied.
    let best=0,dist=Infinity;
    for(let p=0;p<this.water.length;p+=WATER){
      const d=(this.water[p]-x)**2+(this.water[p+1]-z)**2+(this.water[p+2]>0?4:0);
      if(d<dist){dist=d;best=p;}
    }
    this.water[best+6]+=mass;
  }
  /** A shallow tray pressurizes up to the actual .22m planter lip. Excess
   * surface volume flows over its aisle-facing edge into the hall. Every
   * emitted m³ is removed from the same water parcels; the pool itself is bounded. */
  private spillOverflow(dt:number,spill?:GardenSpill):void{
    this.spilling=false;
    if(!spill)return;
    let capacity=0,total=0;
    for(let k=0;k<this.soilDepth.length;k++)capacity+=Math.max(0,.22-this.soilDepth[k])/.075;
    for(let p=0;p<this.water.length;p+=WATER)if(this.water[p+2]<=0&&this.water[p+6]>.015)total+=this.water[p+6];
    const excess=Math.max(0,total-capacity);
    if(excess<.025||total<=0)return;
    const amount=excess*(1-Math.exp(-12*dt)),fraction=amount/total,units=.075*this.dx*this.dz;
    this.spillBins.fill(0);
    for(let p=0;p<this.water.length;p+=WATER){
      if(this.water[p+2]>0||this.water[p+6]<=.015)continue;
      let take=this.water[p+6]*fraction;
      if(this.water[p+6]-take<=.015)take=this.water[p+6];
      this.water[p+6]-=take;
      const bin=clamp(Math.floor((this.water[p]-this.minX)/this.spec.width*this.spillBins.length),0,this.spillBins.length-1);
      this.spillBins[bin]+=take*units;
    }
    const sign=this.spec.id==='front'?-1:1,z=sign>0?this.maxZ+.2:this.minZ-.2;
    const speed=Math.min(3.4,.65+Math.sqrt(excess*units/Math.max(this.spec.width*this.spec.depth,.1)*19.62));
    for(let i=0;i<this.spillBins.length;i++)if(this.spillBins[i]>0){
      spill(this.minX+(i+.5)*this.spec.width/this.spillBins.length,z,this.spillBins[i],0,sign*speed);
    }
    this.spilling=true;this.dirty=true;this.rebuildWater();
  }
  step(dt:number,player:GardenInteractor,footVy:number,contacts:readonly RoomLooseContact[],irrigationX:number,nozzles:readonly number[],irrigationRate=8,spill?:GardenSpill):void{
    this.collectLoads(player,footVy,contacts);
    const s=this.soil, h=this.soilDepth, dX=this.dx,dZ=this.dz;
    for(let p=0;p<s.length;p+=SOIL){
      const x=s[p],z=s[p+1];this.forces(x,z);
      const wet=this.sample(this.moisture,x,z), comp=s[p+4];
      const sx=(this.sample(h,x+dX,z)-this.sample(h,x-dX,z))/(2*dX);
      const sz=(this.sample(h,x,z+dZ)-this.sample(h,x,z-dZ))/(2*dZ);
      const slope=Math.hypot(sx,sz),repose=.61-wet*.18;
      const slide=slope>repose?(slope-repose)*8/Math.max(slope,.01):0;
      // Permanent plastic compression; displaced mass is carried by the same parcels.
      s[p+4]=clamp(comp+this.pressure*(1-comp)*(2.4+wet*1.8)*dt,0,1);
      const push=(1-comp)*(3.8+wet*1.5);
      const damping=Math.exp(-(7.8-wet*2.5)*dt);
      s[p+2]=clamp((s[p+2]+(this.forceX*push-sx*slide)*dt)*damping,-1.4,1.4);
      s[p+3]=clamp((s[p+3]+(this.forceZ*push-sz*slide)*dt)*damping,-1.4,1.4);
      s[p]=clamp(x+s[p+2]*dt,this.minX,this.maxX);s[p+1]=clamp(z+s[p+3]*dt,this.minZ,this.maxZ);
    }
    this.rebuildSoil();
    // Free-surface pressure from soil + water depth, with true parcel advection.
    const w=this.water;
    for(let p=0;p<w.length;p+=WATER){
      let mass=w[p+6];if(mass<=.015)continue;
      const x=w[p],z=w[p+1];this.forces(x,z);
      if(w[p+2]>0){
        w[p+5]-=9.81*dt;w[p+2]+=w[p+5]*dt;
        if(w[p+2]<=this.sampleHeight(x,z)+this.sample(this.waterDepth,x,z)){w[p+2]=0;w[p+5]=0;}
      }else{
        const sx=(this.sample(this.surface,x+dX,z)-this.sample(this.surface,x-dX,z))/(2*dX);
        const sz=(this.sample(this.surface,x,z+dZ)-this.sample(this.surface,x,z-dZ))/(2*dZ);
        const drag=Math.exp(-1.65*dt);
        w[p+3]=clamp((w[p+3]+(-sx*9.81+this.forceX*6)*dt)*drag,-2.7,2.7);
        w[p+4]=clamp((w[p+4]+(-sz*9.81+this.forceZ*6)*dt)*drag,-2.7,2.7);
        const wet=this.sample(this.moisture,x,z);
        mass-=dt*(.005+.014*(1-wet));w[p+6]=Math.max(0,mass);
        // A strong moving load ejects a small subset of contacted water parcels.
        if(this.pressure>1.5&&((p/WATER+this.serial)%13===0)&&Math.abs(w[p+3])+Math.abs(w[p+4])>.4){
          w[p+2]=this.sampleHeight(x,z)+.04;w[p+5]=.75+this.pressure*.4;
        }
      }
      const nx=x+w[p+3]*dt,nz=z+w[p+4]*dt;
      w[p]=clamp(nx,this.minX,this.maxX);w[p+1]=clamp(nz,this.minZ,this.maxZ);
      if(nx!==w[p])w[p+3]*=-.15;if(nz!==w[p+1])w[p+4]*=-.15;
    }
    this.rebuildWater();
    for(let k=0;k<this.moisture.length;k++)this.moisture[k]=clamp(this.moisture[k]+(Math.min(1,this.waterDepth[k]*11)*.6-this.moisture[k]*.006)*dt,0,1);
    this.spillOverflow(dt,spill);
    if(irrigationRate>0&&nozzles.length){
      this.emission+=dt*irrigationRate;
      while(this.emission>=1){this.emission-=1;this.emit(irrigationX,nozzles[this.serial%nozzles.length],irrigationRate>20?16:.7);}
      this.dirty=true;
    }else this.emission=0;
  }
  snapshot():GardenBedSnapshot{return{id:this.spec.id,soil:encode(this.soil),water:encode(this.water),moisture:encode(this.moisture)};}
  get waterCount():number{let n=0;for(let i=6;i<this.water.length;i+=WATER)if(this.water[i]>.015)n++;return n;}
}
