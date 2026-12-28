// Garden particle surface reconstruction. No one-mesh-per-particle allocation:
 // each bed has a continuous soil mesh, a continuous wet-surface mesh and a pooled drop mesh.
import * as THREE from 'three';
import { GardenParticleBed, type GardenBedSpec, type GardenSnapshot, type GardenInteractor } from '../physics/GardenParticles';
import type { RoomLooseContact } from '../physics/RoomPhysics';

export const GARDEN_BEDS: readonly GardenBedSpec[]=[
  {id:'rear-a',x:0,z:-6.6,width:20,depth:3.0,baseY:.78},
  {id:'rear-b',x:0,z:-3.35,width:20,depth:3.0,baseY:.78},
  {id:'front',x:-5.8,z:5.7,width:11,depth:3.8,baseY:.78},
];
type AddMesh=(geo:THREE.BufferGeometry,material:THREE.Material)=>THREE.Mesh;
let sharedSoil:THREE.MeshStandardMaterial|null=null,sharedWater:THREE.MeshPhysicalMaterial|null=null,sharedDrops:THREE.MeshStandardMaterial|null=null;
function soilMaterial():THREE.MeshStandardMaterial {
  if(sharedSoil)return sharedSoil;
  const size=128,data=new Uint8Array(size*size*4);
  let seed=3453;
  for(let i=0;i<size*size;i++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const grain=145+((seed>>>24)&63)+((seed>>>17)&15);
    data[i*4]=grain;data[i*4+1]=grain;data[i*4+2]=grain;data[i*4+3]=255;
  }
  const tex=new THREE.DataTexture(data,size,size,THREE.RGBAFormat);
  tex.colorSpace=THREE.SRGBColorSpace;tex.wrapS=tex.wrapT=THREE.RepeatWrapping;
  tex.magFilter=THREE.LinearFilter;tex.minFilter=THREE.LinearMipmapLinearFilter;tex.generateMipmaps=true;
  tex.needsUpdate=true;tex.userData.keep=true;
  sharedSoil=new THREE.MeshStandardMaterial({map:tex,vertexColors:true,roughness:.97,metalness:0});
  sharedSoil.userData.shared=true;sharedSoil.name='GardenGranularSoil';
  return sharedSoil;
}
function waterMaterial():THREE.MeshPhysicalMaterial{
  if(sharedWater)return sharedWater;
  sharedWater=new THREE.MeshPhysicalMaterial({color:0x8ca7a0,roughness:.19,metalness:.11,clearcoat:.45,clearcoatRoughness:.12,
    transparent:true,opacity:.82,depthWrite:false,side:THREE.DoubleSide});
  sharedWater.userData.shared=true;sharedWater.name='GardenShallowParticleWater';
  sharedWater.onBeforeCompile=shader=>{
    shader.vertexShader=shader.vertexShader.replace('#include <common>','#include <common>\nattribute float aWaterDepth; varying float vWaterDepth;')
      .replace('#include <begin_vertex>','#include <begin_vertex>\nvWaterDepth=aWaterDepth;');
    shader.fragmentShader=shader.fragmentShader.replace('#include <common>','#include <common>\nvarying float vWaterDepth;')
      .replace('#include <color_fragment>','#include <color_fragment>\nfloat wetAlpha=smoothstep(0.006,0.036,vWaterDepth); if(wetAlpha<0.025) discard; diffuseColor.a*=wetAlpha;');
  };
  sharedWater.customProgramCacheKey=()=> 'garden-shallow-water-v1';
  return sharedWater;
}
function dropsMaterial():THREE.MeshStandardMaterial {
  if(!sharedDrops){
    sharedDrops=new THREE.MeshStandardMaterial({color:0xa4c4c6,roughness:.22,metalness:.15,transparent:true,opacity:.85,depthWrite:false});
    sharedDrops.userData.shared=true;
  }
  return sharedDrops;
}
function surfaceGeometry(b:GardenParticleBed,wet:boolean):THREE.BufferGeometry{
  const n=b.nx*b.nz,geo=new THREE.BufferGeometry(),pos=new Float32Array(n*3),uv=new Float32Array(n*2);
  for(let j=0;j<b.nz;j++)for(let i=0;i<b.nx;i++){
    const k=j*b.nx+i,x=b.minX+i*b.dx,z=b.minZ+j*b.dz;
    pos[k*3]=x;pos[k*3+1]=b.spec.baseY+.2;pos[k*3+2]=z;
    uv[k*2]=x*4;uv[k*2+1]=z*4;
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
  else geo.setAttribute('color',new THREE.BufferAttribute(new Float32Array(n*3),3).setUsage(THREE.DynamicDrawUsage));
  geo.computeVertexNormals();geo.computeBoundingSphere();if(geo.boundingSphere)geo.boundingSphere.radius+=2;
  return geo;
}
const DROP_MAX=160;
class GardenBedView {
  readonly soilMesh:THREE.Mesh;readonly waterMesh:THREE.Mesh;readonly dropsMesh:THREE.Mesh;
  private readonly soilPos:THREE.BufferAttribute;private readonly waterPos:THREE.BufferAttribute;
  private readonly colors:THREE.BufferAttribute;private readonly depths:THREE.BufferAttribute;
  private readonly dropPos:THREE.BufferAttribute;
  constructor(readonly bed:GardenParticleBed,add:AddMesh){
    this.soilMesh=add(surfaceGeometry(bed,false),soilMaterial());this.soilMesh.name='garden-soil-'+bed.spec.id;
    this.waterMesh=add(surfaceGeometry(bed,true),waterMaterial());this.waterMesh.name='garden-water-'+bed.spec.id;this.waterMesh.renderOrder=3;
    this.soilPos=this.soilMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    this.waterPos=this.waterMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    this.colors=this.soilMesh.geometry.getAttribute('color') as THREE.BufferAttribute;
    this.depths=this.waterMesh.geometry.getAttribute('aWaterDepth') as THREE.BufferAttribute;
    const g=new THREE.BufferGeometry(),idx=new Uint16Array(DROP_MAX*24);
    for(let i=0;i<DROP_MAX;i++){
      const p=i*6;idx.set([p,p+2,p+4,p,p+4,p+3,p,p+3,p+5,p,p+5,p+2,p+1,p+4,p+2,p+1,p+3,p+4,p+1,p+5,p+3,p+1,p+2,p+5],i*24);
    }
    this.dropPos=new THREE.BufferAttribute(new Float32Array(DROP_MAX*6*3),3).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position',this.dropPos);g.setIndex(new THREE.BufferAttribute(idx,1));g.setDrawRange(0,0);
    g.boundingSphere=new THREE.Sphere(new THREE.Vector3(bed.spec.x,1.8,bed.spec.z),Math.hypot(bed.spec.width,bed.spec.depth)*.6+3);
    this.dropsMesh=add(g,dropsMaterial());this.dropsMesh.name='garden-water-drops-'+bed.spec.id;this.dropsMesh.renderOrder=4;
    this.refresh();
  }
  refresh():void{
    const b=this.bed,base=b.spec.baseY;
    for(let k=0;k<b.soilDepth.length;k++){
      const soil=b.soilDepth[k],wet=b.moisture[k],depth=b.waterDepth[k];
      const grain=.91+.09*Math.sin(k*2.399963);
      const shade=(1-.42*wet)*(1-.13*Math.max(0,(.2-soil)/.2))*grain;
      this.soilPos.setY(k,base+soil);
      this.colors.setXYZ(k,.37*shade,.235*shade,.15*shade);
      this.waterPos.setY(k,base+soil+Math.max(.012,depth)+.008);
      this.depths.setX(k,depth);
    }
    this.soilPos.needsUpdate=this.colors.needsUpdate=true;
    this.waterPos.needsUpdate=this.depths.needsUpdate=true;
    this.soilMesh.geometry.computeVertexNormals();this.waterMesh.geometry.computeVertexNormals();
    let count=0;const w=b.water;
    for(let p=0;p<w.length&&count<DROP_MAX;p+=7){
      if(w[p+6]<=.015||w[p+2]<=0)continue;
      const x=w[p],y=w[p+2],z=w[p+1],r=.035+.018*w[p+6],i=count*6;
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
  constructor(readonly day:number,add:AddMesh,snapshot?:GardenSnapshot){
    this.beds=GARDEN_BEDS.map(spec=>new GardenParticleBed(spec,snapshot?.day===day&&snapshot.version===1&&Array.isArray(snapshot.beds)?snapshot.beds.find(b=>b.id===spec.id):undefined));
    this.views=this.beds.map(b=>new GardenBedView(b,add));
  }
  height(x:number,z:number):number|undefined{
    for(const b of this.beds)if(b.contains(x,z))return b.sampleHeight(x,z);
    return undefined;
  }
  update(dt:number,player:GardenInteractor,footVy:number,contacts:readonly RoomLooseContact[],irrigationX:number):void{
    this.acc=Math.min(this.acc+dt,.10);let changed=false;
    while(this.acc>=1/30){
      this.acc-=1/30;changed=true;
      for(const b of this.beds)b.step(1/30,player,footVy,contacts,irrigationX,b.spec.id==='front'?[]:[b.spec.z-.55,b.spec.z+.55]);
    }
    if(changed)for(const v of this.views)v.refresh();
  }
  snapshot():GardenSnapshot|undefined{
    if(!this.beds.some(b=>b.dirty))return undefined;
    const result:GardenSnapshot={day:this.day,version:1,beds:this.beds.map(b=>b.snapshot())};
    for(const b of this.beds)b.dirty=false;
    return result;
  }
}
