// Whole-hall shallow flood solver: conservative adaptive water parcels per cell.
// Pressure accelerates face velocity, upwind volume packets move between cells,
// and incoming packets merge without dropping water when the hall fills.
// It is a height-field/shallow-layer approximation rather than full 3-D CFD.
import * as THREE from 'three';
import type { RoomLooseContact, SolidBox } from './RoomPhysics';

export interface HallFloodSnapshot {version:1;nx:number;nz:number;depth:string;faceX:string;faceZ:string;spray?:string}
export interface HallFloodOptions {
  halfWidth:number;halfDepth:number;dividers:readonly number[];doorHalf:number;
  cellSize?:number;snapshot?:HallFloodSnapshot;obstacles?:readonly SolidBox[];
}
export type HallAirflow=(x:number,y:number,z:number,out:THREE.Vector3)=>number;
export interface HallFloodPlayer {x:number;y:number;z:number}
const clamp=(v:number,a:number,b:number)=>Math.max(a,Math.min(b,v));
const DT=1/30,GRAVITY=9.81;
export const HALL_SPRAY_CAP=192;
export const HALL_SPRAY_STRIDE=7; // x,y,z,vx,vy,vz,volume
function toBase64(bytes:Uint8Array):string{
  let s='';for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(s);
}
function pack(a:Float32Array):string{
  let n=0;for(const x of a)if(x!==0)n++;
  if(n*2>=a.length)return 'r:'+toBase64(new Uint8Array(a.buffer,a.byteOffset,a.byteLength));
  const buffer=new ArrayBuffer(n*8),d=new DataView(buffer);let p=0;
  for(let i=0;i<a.length;i++)if(a[i]!==0){d.setUint32(p,i,true);d.setFloat32(p+4,a[i],true);p+=8;}
  return 's:'+toBase64(new Uint8Array(buffer));
}
function unpack(s:unknown,n:number):Float32Array|null{
  try{
    if(typeof s!=='string'||s.length>n*11+20)return null;
    const raw=atob(s.slice(2)),a=new Uint8Array(raw.length);
    for(let i=0;i<raw.length;i++)a[i]=raw.charCodeAt(i);
    if(s.startsWith('r:')){
      if(a.length!==n*4)return null;
      const f=new Float32Array(a.buffer);return f.every(Number.isFinite)?f:null;
    }
    if(s.startsWith('s:')&&a.length%8===0){
      const v=new Float32Array(n),d=new DataView(a.buffer);
      let last=-1;
      for(let i=0;i<a.length;i+=8){
        const k=d.getUint32(i,true),f=d.getFloat32(i+4,true);
        if(k<=last||k>=n||!Number.isFinite(f))return null;
        v[k]=f;last=k;
      }
      return v;
    }
  }catch{}
  return null;
}

export class HallFlood {
  readonly nx:number;readonly nz:number;readonly dx:number;readonly dz:number;
  readonly minX:number;readonly minZ:number;readonly maxX:number;readonly maxZ:number;
  readonly depth:Float32Array;readonly velocityX:Float32Array;readonly velocityZ:Float32Array;
  /** Elevation of floor-standing solid geometry (same units as depth). */
  readonly floorHeight:Float32Array;
  readonly spray=new Float32Array(HALL_SPRAY_CAP*HALL_SPRAY_STRIDE);
  private sprayCursor=0;private serial=0;
  /** Divider face index i separates cells i-1 and i. Renderer uses these same boundaries. */
  readonly dividerFaces:readonly number[];
  readonly doorHalf:number;
  readonly revision={value:0};
  private readonly xFaces:Float32Array;private readonly zFaces:Float32Array;
  private readonly xFlux:Float32Array;private readonly zFlux:Float32Array;
  private readonly outgoing:Float32Array;private readonly delta:Float64Array;
  private readonly forceX:Float32Array;private readonly forceZ:Float32Array;
  private readonly blockedX:Uint8Array;
  private readonly air=new THREE.Vector3();
  private acc=0;private active=false;private changed=false;
  private lastPlayerX=Infinity;private lastPlayerZ=Infinity;
  /** Approximate injected volume counter, while totalVolume reads the conservative field. */
  injectedVolume=0;
  constructor(opts:HallFloodOptions){
    if(!(opts.halfWidth>0&&opts.halfDepth>0))throw new Error('Invalid hall dimensions');
    this.minX=-opts.halfWidth;this.maxX=opts.halfWidth;this.minZ=-opts.halfDepth;this.maxZ=opts.halfDepth;
    const size=clamp(opts.cellSize??.45,.24,1);
    this.nx=Math.ceil(opts.halfWidth*2/size);this.nz=Math.ceil(opts.halfDepth*2/size);
    this.dx=opts.halfWidth*2/this.nx;this.dz=opts.halfDepth*2/this.nz;
    this.doorHalf=opts.doorHalf;
    this.dividerFaces=[...new Set(opts.dividers.map(x=>clamp(Math.round((x-this.minX)/this.dx),1,this.nx-1)))].sort((a,b)=>a-b);
    const n=this.nx*this.nz,xf=(this.nx-1)*this.nz,zf=this.nx*(this.nz-1);
    this.depth=new Float32Array(n);this.floorHeight=new Float32Array(n);this.velocityX=new Float32Array(n);this.velocityZ=new Float32Array(n);
    this.xFaces=new Float32Array(xf);this.zFaces=new Float32Array(zf);
    this.xFlux=new Float32Array(xf);this.zFlux=new Float32Array(zf);
    this.outgoing=new Float32Array(n);this.delta=new Float64Array(n);
    this.forceX=new Float32Array(n);this.forceZ=new Float32Array(n);
    this.blockedX=new Uint8Array(xf);
    for(const divider of this.dividerFaces)for(let j=0;j<this.nz;j++){
      const z=this.minZ+(j+.5)*this.dz;
      if(Math.abs(z)>this.doorHalf)this.blockedX[j*(this.nx-1)+divider-1]=1;
    }
    if(opts.obstacles)this.setSolidBoxes(opts.obstacles);
    const s=opts.snapshot;
    if(s?.version===1&&s.nx===this.nx&&s.nz===this.nz){
      const d=unpack(s.depth,n),fx=unpack(s.faceX,xf),fz=unpack(s.faceZ,zf);
      if(d&&fx&&fz&&d.every(v=>v>=0)){
        this.depth.set(d);this.xFaces.set(fx);this.zFaces.set(fz);
        for(let k=0;k<xf;k++)if(this.blockedX[k])this.xFaces[k]=0;
        const spray=unpack(s.spray,this.spray.length);
        if(spray)for(let p=0;p<spray.length;p+=HALL_SPRAY_STRIDE){
          if(spray[p+6]>0&&spray[p]>=this.minX&&spray[p]<=this.maxX&&spray[p+2]>=this.minZ&&spray[p+2]<=this.maxZ&&spray[p+1]>=0&&spray[p+1]<=12)this.spray.set(spray.subarray(p,p+HALL_SPRAY_STRIDE),p);
        }
        this.active=d.some(v=>v>0)||this.spray.some(v=>v!==0);this.computeCellVelocities();
      }
    }
  }
  /** Approximate installed furniture and planter footprints as raised floor.
   *  The hydrostatic reconstruction at each edge requires the fluid to
   *  actually reach the obstacle's top before flowing over it. */
  setSolidBoxes(boxes:readonly SolidBox[]):void{
    this.floorHeight.fill(0);
    for(const b of boxes){
      if(b.minY>.12||b.maxY<=.04||!Number.isFinite(b.maxY))continue;
      const i0=clamp(Math.ceil((b.minX-this.minX)/this.dx-.5),0,this.nx-1),i1=clamp(Math.floor((b.maxX-this.minX)/this.dx-.5),0,this.nx-1);
      const j0=clamp(Math.ceil((b.minZ-this.minZ)/this.dz-.5),0,this.nz-1),j1=clamp(Math.floor((b.maxZ-this.minZ)/this.dz-.5),0,this.nz-1);
      if(b.maxX<this.minX||b.minX>this.maxX||b.maxZ<this.minZ||b.minZ>this.maxZ)continue;
      for(let j=j0;j<=j1;j++)for(let i=i0;i<=i1;i++){
        const x=this.minX+(i+.5)*this.dx,z=this.minZ+(j+.5)*this.dz;
        if(x>=b.minX&&x<=b.maxX&&z>=b.minZ&&z<=b.maxZ){
          const k=j*this.nx+i;this.floorHeight[k]=Math.max(this.floorHeight[k],b.maxY);
        }
      }
    }
    this.revision.value++;
  }
  /** m³ water source. Inject at containing cell; face motion mixes into the existing parcel. */
  inject(x:number,z:number,volume:number,vx=0,vz=0):void{
    if(!Number.isFinite(volume)||volume<=0||!Number.isFinite(x)||!Number.isFinite(z))return;
    const i=clamp(Math.floor((x-this.minX)/this.dx),0,this.nx-1),j=clamp(Math.floor((z-this.minZ)/this.dz),0,this.nz-1),k=j*this.nx+i;
    const added=volume/(this.dx*this.dz),ratio=added/(this.depth[k]+added);
    this.depth[k]+=added;
    const blend=(old:number,val:number)=>old+(clamp(Number.isFinite(val)?val:0,-7,7)-old)*ratio;
    if(i>0){const f=j*(this.nx-1)+i-1;if(!this.blockedX[f])this.xFaces[f]=blend(this.xFaces[f],vx);}
    if(i+1<this.nx){const f=j*(this.nx-1)+i;if(!this.blockedX[f])this.xFaces[f]=blend(this.xFaces[f],vx);}
    if(j>0){const f=(j-1)*this.nx+i;this.zFaces[f]=blend(this.zFaces[f],vz);}
    if(j+1<this.nz){const f=j*this.nx+i;this.zFaces[f]=blend(this.zFaces[f],vz);}
    this.injectedVolume+=volume;this.active=true;this.changed=true;this.revision.value++;
  }
  /** Surface flow velocity and real airborne water parcels for lightweight flexible objects. */
  sampleFluid(x:number,y:number,z:number,out:THREE.Vector3):number{
    out.set(0,0,0);
    if(!this.active||x<this.minX||x>this.maxX||z<this.minZ||z>this.maxZ)return 0;
    const i=clamp(Math.floor((x-this.minX)/this.dx),0,this.nx-1),j=clamp(Math.floor((z-this.minZ)/this.dz),0,this.nz-1),k=j*this.nx+i;
    const h=this.sampleDepth(x,z),floor=this.floorHeight[k];
    if(h>.001&&y>=floor-.03&&y<=floor+h+.018){
      out.set(this.velocityX[k],0,this.velocityZ[k]);return clamp((floor+h+.02-y)/.045,.18,1);
    }
    for(let p=0;p<this.spray.length;p+=HALL_SPRAY_STRIDE){
      const a=this.spray;if(a[p+6]<=0)continue;
      if(Math.abs(a[p]-x)>.15||Math.abs(a[p+2]-z)>.15||Math.abs(a[p+1]-y)>.15)continue;
      if((a[p]-x)**2+(a[p+1]-y)**2+(a[p+2]-z)**2<.0225){out.set(a[p+3],a[p+4],a[p+5]);return .85;}
    }
    return 0;
  }
  sampleDepth(x:number,z:number):number{
    if(!Number.isFinite(x)||!Number.isFinite(z)||x<this.minX||x>this.maxX||z<this.minZ||z>this.maxZ)return 0;
    const u=clamp((x-this.minX)/this.dx-.5,0,this.nx-1),v=clamp((z-this.minZ)/this.dz-.5,0,this.nz-1);
    const i=Math.min(this.nx-2,Math.floor(u)),j=Math.min(this.nz-2,Math.floor(v)),a=u-i,b=v-j,k=j*this.nx+i;
    // Don't interpolate through impermeable divider walls outside the door.
    if(this.dividerFaces.includes(i+1)&&Math.abs(z)>this.doorHalf){
      const m=a<.5?k:k+1;return this.depth[m]*(1-b)+this.depth[m+this.nx]*b;
    }
    return(this.depth[k]*(1-a)+this.depth[k+1]*a)*(1-b)+(this.depth[k+this.nx]*(1-a)+this.depth[k+this.nx+1]*a)*b;
  }
  get totalVolume():number{
    let sum=0;for(const h of this.depth)sum+=h;let airborne=0;for(let p=6;p<this.spray.length;p+=HALL_SPRAY_STRIDE)airborne+=this.spray[p];return sum*this.dx*this.dz+airborne;
  }
  get dirty():boolean{return this.changed;}
  /** Snapshot is lossless Float32, sparse when the floor is mostly dry. */
  snapshot():HallFloodSnapshot{
    this.changed=false;
    return{version:1,nx:this.nx,nz:this.nz,depth:pack(this.depth),faceX:pack(this.xFaces),faceZ:pack(this.zFaces),spray:pack(this.spray)};
  }
  update(dt:number,airflow?:HallAirflow,player?:HallFloodPlayer,contacts:readonly RoomLooseContact[]=[]):void{
    if(!(dt>0)||!Number.isFinite(dt))return;
    if(!this.active){if(player){this.lastPlayerX=player.x;this.lastPlayerZ=player.z;}return;}
    this.acc=Math.min(this.acc+dt,.12);
    let steps=0;
    while(this.acc>=DT-1e-9){this.acc-=DT;this.step(DT,airflow,player,contacts);steps++;}
    if(steps){this.computeCellVelocities();this.revision.value++;this.changed=true;}
    if(player){this.lastPlayerX=player.x;this.lastPlayerZ=player.z;}
  }
  private computeCellVelocities():void{
    const nx=this.nx,nz=this.nz;
    for(let j=0;j<nz;j++)for(let i=0;i<nx;i++){
      const k=j*nx+i,xf=j*(nx-1)+i,zf=j*nx+i;
      this.velocityX[k]=.5*((i>0?this.xFaces[xf-1]:0)+(i<nx-1?this.xFaces[xf]:0));
      this.velocityZ[k]=.5*((j>0?this.zFaces[zf-nx]:0)+(j<nz-1?this.zFaces[zf]:0));
    }
  }
  private cell(x:number,z:number):number{return clamp(Math.floor((z-this.minZ)/this.dz),0,this.nz-1)*this.nx+clamp(Math.floor((x-this.minX)/this.dx),0,this.nx-1);}
  /** A bounded physical airborne parcel; unavailable slots keep all mass on the floor. */
  private spawnSpray(k:number,x:number,z:number,vx:number,vy:number,vz:number):void{
    const a=this.spray,area=this.dx*this.dz,volume=Math.min(this.depth[k]*area*.06,.0014);
    if(volume<.00007)return;
    for(let q=0;q<HALL_SPRAY_CAP;q++){
      const p=((this.sprayCursor+q)%HALL_SPRAY_CAP)*HALL_SPRAY_STRIDE;
      if(a[p+6]>0)continue;
      const phase=(k+this.serial)*2.399963;
      const y=this.floorHeight[k]+this.depth[k]+.04;
      this.depth[k]-=volume/area;
      a[p]=clamp(x+.08*Math.sin(phase),this.minX+.001,this.maxX-.001);
      a[p+1]=Math.min(11.8,y);a[p+2]=clamp(z+.08*Math.cos(phase),this.minZ+.001,this.maxZ-.001);
      a[p+3]=vx+Math.sin(phase)*.9;a[p+4]=vy;a[p+5]=vz+Math.cos(phase)*.9;a[p+6]=volume;
      this.sprayCursor=(p/HALL_SPRAY_STRIDE+1)%HALL_SPRAY_CAP;return;
    }
  }
  private advanceSpray(dt:number,airflow?:HallAirflow):void{
    const a=this.spray;
    for(let p=0;p<a.length;p+=HALL_SPRAY_STRIDE){
      const volume=a[p+6];if(volume<=0)continue;
      const x=a[p],y=a[p+1],z=a[p+2];
      let vx=a[p+3],vy=a[p+4]-GRAVITY*dt,vz=a[p+5];
      if(airflow){
        this.air.set(0,0,0);const w=airflow(x,y,z,this.air);
        if(w>0){
          const drag=clamp(w*1.2,0,2.2);
          vx+=dt*drag*(this.air.x-vx);vy+=dt*drag*(this.air.y-vy);vz+=dt*drag*(this.air.z-vz);
        }
      }
      vx=clamp(vx,-12,12);vy=clamp(vy,-15,12);vz=clamp(vz,-12,12);
      let xx=x+vx*dt,yy=y+vy*dt,zz=z+vz*dt;
      if(xx<this.minX+.001||xx>this.maxX-.001){xx=clamp(xx,this.minX+.001,this.maxX-.001);vx*=-.22;}
      if(zz<this.minZ+.001||zz>this.maxZ-.001){zz=clamp(zz,this.minZ+.001,this.maxZ-.001);vz*=-.22;}
      if(yy>11.8){yy=11.8;vy=-Math.abs(vy)*.3;}
      for(const divider of this.dividerFaces){
        const wall=this.minX+divider*this.dx;
        if((x<wall&&xx>=wall||x>wall&&xx<=wall)&&Math.abs(z+(zz-z)*((wall-x)/(xx-x)))>this.doorHalf){
          xx=wall+(x<wall?-.002:.002);vx*=-.28;break;
        }
      }
      const k=this.cell(xx,zz),surface=this.floorHeight[k]+this.depth[k];
      if(yy<=surface){
        // Rejoin at the new location. Volume is not lost to spray or pool cap.
        this.depth[k]+=volume/(this.dx*this.dz);a.fill(0,p,p+HALL_SPRAY_STRIDE);
      }else{a[p]=xx;a[p+1]=yy;a[p+2]=zz;a[p+3]=vx;a[p+4]=vy;a[p+5]=vz;}
    }
  }
  private step(dt:number,airflow?:HallAirflow,player?:HallFloodPlayer,contacts:readonly RoomLooseContact[]=[]):void{
    this.serial++;this.advanceSpray(dt,airflow);
    const nx=this.nx,nz=this.nz,dx=this.dx,dz=this.dz,h=this.depth;
    const fx=this.forceX,fz=this.forceZ;
    const px=player?.x??Infinity,pz=player?.z??Infinity,py=player?.y??Infinity;
    const playerV=clamp(Math.hypot(px-this.lastPlayerX,pz-this.lastPlayerZ)/dt,0,9);
    fx.fill(0);fz.fill(0);
    // Wind momentum and object-induced ripples act on the live shallow water parcels.
    for(let j=0;j<nz;j++)for(let i=0;i<nx;i++){
      const k=j*nx+i,depth=h[k];
      if(depth<.001)continue;
      const x=this.minX+(i+.5)*dx,z=this.minZ+(j+.5)*dz;
      if(airflow){
        this.air.set(0,0,0);
        const w=airflow(x,depth+this.floorHeight[k],z,this.air);
        if(w>0){
          const drag=clamp(.11*w/Math.max(.07,depth),0,1.6);
          fx[k]=clamp((this.air.x-this.velocityX[k])*drag,-13,13);
          fz[k]=clamp((this.air.z-this.velocityZ[k])*drag,-13,13);
          // Strong fan updraft tears small physical parcels from a wetted surface.
          if(depth>.008&&w>.08&&this.air.y>2&&Math.hypot(this.air.x,this.air.z)>4&&(k+this.serial*13)%83===0){
            this.spawnSpray(k,x,z,this.air.x*.22,Math.min(5,.9+w*this.air.y*.45),this.air.z*.22);
          }
        }
      }
      const vx=x-px,vz=z-pz,r2=vx*vx+vz*vz;
      if(r2<1.05&&py<depth+this.floorHeight[k]+.12&&py>=this.floorHeight[k]-.12){
        const r=Math.max(.15,Math.sqrt(r2)),push=(1-r2/1.05)*(1.4+playerV*.65);
        fx[k]+=push*vx/r;fz[k]+=push*vz/r;
        if(depth>.015&&playerV>1&&(k+this.serial*7)%17===0)this.spawnSpray(k,x,z,vx/r*1.8,1.2+playerV*.22,vz/r*1.8);
      }
      for(const c of contacts){
        if(c.minY>depth+this.floorHeight[k]+.08||c.maxY<this.floorHeight[k])continue;
        const ex=x-clamp(x,c.minX,c.maxX),ez=z-clamp(z,c.minZ,c.maxZ),r2=ex*ex+ez*ez;
        if(r2>.45)continue;
        const rx=x-(c.minX+c.maxX)*.5,rz=z-(c.minZ+c.maxZ)*.5,r=Math.max(.1,Math.hypot(rx,rz));
        const strength=(1-r2/.45)*(2.2+clamp(-c.vy,0,8)*.75);
        fx[k]+=strength*rx/r;fz[k]+=strength*rz/r;
        if(depth>.015&&c.vy<-.8&&(k+this.serial*11)%19===0)this.spawnSpray(k,x,z,rx/r*2,1.5-c.vy*.27,rz/r*2);
      }
    }
    // Limited upwind volume flux. The local outgoing sum gives a positivity
    // limiter, so even an extreme fountain cannot send more mass than a cell owns.
    this.outgoing.fill(0);this.delta.fill(0);
    const xCap=Math.min(9.5,dx/dt*.34),zCap=Math.min(9.5,dz/dt*.34);
    const fX=this.xFaces,fZ=this.zFaces,qX=this.xFlux,qZ=this.zFlux,out=this.outgoing;
    for(let j=0;j<nz;j++)for(let i=0;i<nx-1;i++){
      const f=j*(nx-1)+i,k=j*nx+i,a=h[k],b=h[k+1];
      if(this.blockedX[f]||a+b<1e-9){fX[f]=qX[f]=0;continue;}
      const floor=Math.max(this.floorHeight[k],this.floorHeight[k+1]);
      const ha=Math.max(0,a+this.floorHeight[k]-floor),hb=Math.max(0,b+this.floorHeight[k+1]-floor);
      if(ha+hb<1e-9){fX[f]=qX[f]=0;continue;}
      const damp=Math.exp(-dt*(.055+.006/Math.max(.025,(ha+hb)*.5)));
      let u=clamp((fX[f]+dt*(GRAVITY*(ha-hb)/dx+(fx[k]+fx[k+1])*.5))*damp,-xCap,xCap);
      if(u>0&&ha<1e-9||u<0&&hb<1e-9)u=0;
      fX[f]=u;
      const q=u*dt/dx*(u>=0?ha:hb);qX[f]=q;
      out[u>=0?k:k+1]+=Math.abs(q);
    }
    for(let j=0;j<nz-1;j++)for(let i=0;i<nx;i++){
      const f=j*nx+i,k=f,a=h[k],b=h[k+nx];
      if(a+b<1e-9){fZ[f]=qZ[f]=0;continue;}
      const floor=Math.max(this.floorHeight[k],this.floorHeight[k+nx]);
      const ha=Math.max(0,a+this.floorHeight[k]-floor),hb=Math.max(0,b+this.floorHeight[k+nx]-floor);
      if(ha+hb<1e-9){fZ[f]=qZ[f]=0;continue;}
      const damp=Math.exp(-dt*(.055+.006/Math.max(.025,(ha+hb)*.5)));
      let u=clamp((fZ[f]+dt*(GRAVITY*(ha-hb)/dz+(fz[k]+fz[k+nx])*.5))*damp,-zCap,zCap);
      if(u>0&&ha<1e-9||u<0&&hb<1e-9)u=0;
      fZ[f]=u;
      const q=u*dt/dz*(u>=0?ha:hb);qZ[f]=q;
      out[u>=0?k:k+nx]+=Math.abs(q);
    }
    const d=this.delta;
    for(let j=0;j<nz;j++)for(let i=0;i<nx-1;i++){
      const f=j*(nx-1)+i,k=j*nx+i,q=qX[f],donor=q>=0?k:k+1;
      const v=q*(out[donor]>h[donor]?h[donor]/out[donor]:1);
      d[k]-=v;d[k+1]+=v;
    }
    for(let j=0;j<nz-1;j++)for(let i=0;i<nx;i++){
      const f=j*nx+i,k=f,q=qZ[f],donor=q>=0?k:k+nx;
      const v=q*(out[donor]>h[donor]?h[donor]/out[donor]:1);
      d[k]-=v;d[k+nx]+=v;
    }
    for(let k=0;k<h.length;k++)h[k]=Math.max(0,h[k]+d[k]);
  }
  dispose():void{this.active=false;this.acc=0;}
}
