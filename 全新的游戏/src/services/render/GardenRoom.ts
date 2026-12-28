// Garden particle surface reconstruction. No one-mesh-per-particle allocation:
 // each bed has a continuous soil mesh, a continuous wet-surface mesh and a pooled drop mesh.
import * as THREE from 'three';
import { GardenParticleBed, type GardenBedSpec, type GardenInteractor, type GardenSpill } from '../physics/GardenParticles';
import type { RoomLooseContact } from '../physics/RoomPhysics';
import { gardenSoilMaterial, gardenWaterMaterial, gardenDropsMaterial } from './GardenMaterial';

export const GARDEN_BEDS: readonly GardenBedSpec[]=[
  {id:'rear-a',x:0,z:-6.6,width:20,depth:3.0,baseY:.78},
  {id:'rear-b',x:0,z:-3.35,width:20,depth:3.0,baseY:.78},
  {id:'front',x:-5.8,z:5.7,width:11,depth:3.8,baseY:.78},
];
type AddMesh=(geo:THREE.BufferGeometry,material:THREE.Material)=>THREE.Mesh;
function surfaceGeometry(b:GardenParticleBed,wet:boolean):THREE.BufferGeometry{
  const n=b.nx*b.nz,geo=new THREE.BufferGeometry(),pos=new Float32Array(n*3),uv=new Float32Array(n*2);
  for(let j=0;j<b.nz;j++)for(let i=0;i<b.nx;i++){
    const k=j*b.nx+i,x=b.minX+i*b.dx,z=b.minZ+j*b.dz;
    pos[k*3]=x;pos[k*3+1]=b.spec.baseY+.2;pos[k*3+2]=z;
    uv[k*2]=x*.67;uv[k*2+1]=z*.67;
  }
  const indices=new Uint32Array((b.nx-1)*(b.nz-1)*6);let c=0;
  for(let j=0;j<b.nz-1;j++)for(let i=0;i<b.nx-1;i++){
    const k=j*b.nx+i;
    indices.set([k,k+b.nx,k+1,k+1,k+b.nx,k+b.nx+1],c);c+=6;
  }
  geo.setIndex(new THREE.BufferAttribute(indices,1));
  geo.setAttribute('position',new THREE.BufferAttribute(pos,3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('uv',new THREE.BufferAttribute(uv,2));
  if(wet) geo.setAttribute('aWaterDepth',new THREE.BufferAttribute(new Float32Array(n),1).setUsage(THREE.DynamicDrawUsage));
  else geo.setAttribute('aSoilInfo',new THREE.BufferAttribute(new Float32Array(n*3),3).setUsage(THREE.DynamicDrawUsage));
  geo.computeVertexNormals();geo.computeBoundingSphere();if(geo.boundingSphere)geo.boundingSphere.radius+=2;
  return geo;
}
const DROP_MAX=160;
class GardenBedView {
  readonly soilMesh:THREE.Mesh;readonly waterMesh:THREE.Mesh;readonly dropsMesh:THREE.Mesh;
  private readonly soilPos:THREE.BufferAttribute;private readonly waterPos:THREE.BufferAttribute;
  private readonly soilInfo:THREE.BufferAttribute;
  private readonly rootAO:Float32Array;private readonly depths:THREE.BufferAttribute;
  private readonly dropPos:THREE.BufferAttribute;
  constructor(readonly bed:GardenParticleBed,add:AddMesh,roots:readonly {x:number;z:number}[]){
    this.soilMesh=add(surfaceGeometry(bed,false),gardenSoilMaterial());this.soilMesh.name='garden-soil-'+bed.spec.id;
    this.waterMesh=add(surfaceGeometry(bed,true),gardenWaterMaterial());this.waterMesh.name='garden-water-'+bed.spec.id;this.waterMesh.renderOrder=10;
    this.soilPos=this.soilMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    this.waterPos=this.waterMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    this.soilInfo=this.soilMesh.geometry.getAttribute('aSoilInfo') as THREE.BufferAttribute;
    this.rootAO=new Float32Array(this.soilPos.count);
    // A small baked contact-occlusion term under the canopy. It is local to
    // the actual root positions, not a decal or unrelated painted shadow.
    for(let k=0;k<this.rootAO.length;k++){
      const x=this.soilPos.getX(k),z=this.soilPos.getZ(k);let nearest=1e6;
      for(const r of roots)nearest=Math.min(nearest,(x-r.x)**2+(z-r.z)**2);
      this.rootAO[k]=.34*Math.exp(-nearest*7.5);
    }
    this.depths=this.waterMesh.geometry.getAttribute('aWaterDepth') as THREE.BufferAttribute;
    const g=new THREE.BufferGeometry(),idx=new Uint16Array(DROP_MAX*24);
    for(let i=0;i<DROP_MAX;i++){
      const p=i*6;idx.set([p,p+2,p+4,p,p+4,p+3,p,p+3,p+5,p,p+5,p+2,p+1,p+4,p+2,p+1,p+3,p+4,p+1,p+5,p+3,p+1,p+2,p+5],i*24);
    }
    this.dropPos=new THREE.BufferAttribute(new Float32Array(DROP_MAX*6*3),3).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position',this.dropPos);g.setIndex(new THREE.BufferAttribute(idx,1));g.setDrawRange(0,0);
    g.boundingSphere=new THREE.Sphere(new THREE.Vector3(bed.spec.x,1.8,bed.spec.z),Math.hypot(bed.spec.width,bed.spec.depth)*.6+3);
    this.dropsMesh=add(g,gardenDropsMaterial());this.dropsMesh.name='garden-water-drops-'+bed.spec.id;this.dropsMesh.renderOrder=11;
    this.refresh();
  }
  refresh(contacts:readonly RoomLooseContact[]=[],player?:GardenInteractor):void{
    const b=this.bed,base=b.spec.baseY;
    for(let k=0;k<b.soilDepth.length;k++){
      const soil=b.soilDepth[k],wet=b.moisture[k],depth=b.waterDepth[k];
      const x=this.soilPos.getX(k),z=this.soilPos.getZ(k),i=k%b.nx,j=Math.floor(k/b.nx);
      const left=b.soilDepth[i>0?k-1:k],right=b.soilDepth[i+1<b.nx?k+1:k];
      const back=b.soilDepth[j>0?k-b.nx:k],front=b.soilDepth[j+1<b.nz?k+b.nx:k];
      // Real concavity highlights the heel and rim. Flat wet soil must not be as dark as a crater.
      const concavity=Math.max(0,(left+right+back+front)*.25-soil);
      const compaction=THREE.MathUtils.clamp((.198-soil)/.15,0,1);
      let ao=Math.min(.74,this.rootAO[k]+concavity*5.4+compaction*.16);
      for(const c of contacts){
        const dx=x-Math.max(c.minX,Math.min(c.maxX,x)),dz=z-Math.max(c.minZ,Math.min(c.maxZ,z));
        const lift=Math.max(0,c.minY-(base+soil));
        ao=Math.max(ao,.65*Math.exp(-(dx*dx+dz*dz)*9-lift*3.6));
      }
      if(player){
        const lift=Math.max(0,player.y-(base+soil));
        ao=Math.max(ao,.44*Math.exp(-((x-player.x)**2+(z-player.z)**2)*6-lift*3));
      }
      this.soilPos.setY(k,base+soil);
      this.soilInfo.setXYZ(k,Math.max(wet,Math.min(1,depth*10)),compaction,ao);
      // Surface follows the actual reconstructed liquid column, with only a 2mm
      // numerical separation from soil; no artificial floating minimum depth.
      this.waterPos.setY(k,base+soil+depth+.002);
      this.depths.setX(k,depth);
    }
    this.soilPos.needsUpdate=this.soilInfo.needsUpdate=true;
    this.waterPos.needsUpdate=this.depths.needsUpdate=true;
    this.soilMesh.geometry.computeVertexNormals();this.waterMesh.geometry.computeVertexNormals();
    let count=0;const w=b.water;
    for(let p=0;p<w.length&&count<DROP_MAX;p+=7){
      if(w[p+6]<=.015||w[p+2]<=0)continue;
      const x=w[p],y=w[p+2],z=w[p+1],r=.035+.018*Math.min(2,Math.sqrt(w[p+6])),i=count*6;
      this.dropPos.setXYZ(i,x,y+r*1.7,z);this.dropPos.setXYZ(i+1,x,y-r*1.7,z);
      this.dropPos.setXYZ(i+2,x+r,y,z);this.dropPos.setXYZ(i+3,x-r,y,z);this.dropPos.setXYZ(i+4,x,y,z+r);this.dropPos.setXYZ(i+5,x,y,z-r);count++;
    }
    this.dropPos.needsUpdate=true;this.dropsMesh.geometry.setDrawRange(0,count*24);
    this.dropsMesh.visible=count>0;if(count)this.dropsMesh.geometry.computeVertexNormals();
  }
}
export class GardenRoom {
  readonly beds:GardenParticleBed[];
  private readonly views:GardenBedView[];
  private acc=0;
  private renderDirty=true;
  private spillSink?:GardenSpill;
  irrigating=false;
  private residualTime=0;
  get needsBackgroundStep():boolean{return this.irrigating||this.residualTime>0||this.beds.some(b=>b.spilling);}
  setIrrigating(on:boolean):void{if(this.irrigating!==on){this.irrigating=on;this.residualTime=8;}}
  setSpillSink(sink:GardenSpill):void{this.spillSink=sink;}
  constructor(readonly day:number,add:AddMesh,roots:readonly {x:number;z:number}[]=[]){
    this.beds=GARDEN_BEDS.map(spec=>new GardenParticleBed(spec));
    this.views=this.beds.map(b=>new GardenBedView(b,add,roots));
  }
  sampleFluid(x:number,y:number,z:number,out:THREE.Vector3):number{
    for(const b of this.beds)if(b.contains(x,z,.18)){const w=b.sampleFluid(x,y,z,out);if(w>0)return w;}
    out.set(0,0,0);return 0;
  }
  height(x:number,z:number):number|undefined{
    for(const b of this.beds)if(b.contains(x,z))return b.sampleHeight(x,z);
    return undefined;
  }
  update(dt:number,player:GardenInteractor,footVy:number,contacts:readonly RoomLooseContact[],irrigationX:number,visible=true):void{
    this.residualTime=this.irrigating?8:Math.max(0,this.residualTime-dt);
    this.acc=Math.min(this.acc+dt,.10);let changed=false;
    while(this.acc>=1/30){
      this.acc-=1/30;changed=true;
      for(const b of this.beds)b.step(1/30,player,footVy,contacts,irrigationX,b.spec.id==='front'?[]:[b.spec.z-.55,b.spec.z+.55],this.irrigating?100:0,this.spillSink);
    }
    if(changed)this.renderDirty=true;
    if(visible&&this.renderDirty){for(const v of this.views)v.refresh(contacts,player);this.renderDirty=false;}
  }
}
