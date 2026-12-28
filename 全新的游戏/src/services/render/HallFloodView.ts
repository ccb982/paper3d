// Render the actual reconstructed free surface in per-room chunks, so existing
// camera frustum culling continues to apply. Geometry/material are never rebuilt.
import * as THREE from 'three';
import { HALL_SPRAY_CAP, HALL_SPRAY_STRIDE, type HallFlood } from '../physics/HallFlood';
import { gardenWaterMaterial, gardenDropsMaterial } from './GardenMaterial';

interface Chunk{
  start:number;end:number;offsetX:number;
  mesh:THREE.Mesh;pos:THREE.BufferAttribute;wet:THREE.BufferAttribute;
}
export class HallFloodView {
  readonly root=new THREE.Group();
  private readonly chunks:Chunk[]=[];
  private lastRevision=-1;
  private readonly dropMesh:THREE.Mesh;private readonly dropPos:THREE.BufferAttribute;
  constructor(readonly flood:HallFlood,parent:THREE.Group){
    this.root.name='hall-flood';
    parent.add(this.root);
    const boundaries=[0,...flood.dividerFaces,flood.nx];
    for(let b=0;b<boundaries.length-1;b++){
      const start=boundaries[b],end=boundaries[b+1],width=end-start,nz=flood.nz;
      const n=(width+1)*(nz+1),geo=new THREE.BufferGeometry(),pos=new Float32Array(n*3),depths=new Float32Array(n);
      const offsetX=flood.minX+(start+end)*.5*flood.dx;
      for(let j=0;j<=nz;j++)for(let i=0;i<=width;i++){
        const k=j*(width+1)+i;
        pos[k*3]=flood.minX+(start+i)*flood.dx-offsetX;
        pos[k*3+1]=.002;
        pos[k*3+2]=flood.minZ+j*flood.dz;
      }
      const idx=new Uint32Array(width*nz*6);let c=0;
      for(let j=0;j<nz;j++)for(let i=0;i<width;i++){
        const k=j*(width+1)+i;
        idx.set([k,k+width+1,k+1,k+1,k+width+1,k+width+2],c);c+=6;
      }
      const posAttr=new THREE.BufferAttribute(pos,3).setUsage(THREE.DynamicDrawUsage);
      const wet=new THREE.BufferAttribute(depths,1).setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('position',posAttr);geo.setAttribute('aWaterDepth',wet);geo.setIndex(new THREE.BufferAttribute(idx,1));
      geo.computeVertexNormals();
      // Fixed large vertical bound keeps the same mesh valid even during an extreme flood.
      // Use a conservative sphere only when the flood surface changes.
      geo.computeBoundingSphere();if(geo.boundingSphere)geo.boundingSphere.radius+=8;
      const mesh=new THREE.Mesh(geo,gardenWaterMaterial());
      mesh.name='hall-flood-water-'+b;mesh.position.x=offsetX;mesh.renderOrder=10;
      mesh.userData.noSolid=true;mesh.visible=false;this.root.add(mesh);
      this.chunks.push({start,end,offsetX,mesh,pos:posAttr,wet});
    }
    this.dropPos=new THREE.BufferAttribute(new Float32Array(HALL_SPRAY_CAP*18),3).setUsage(THREE.DynamicDrawUsage);
    const dropGeo=new THREE.BufferGeometry(),indices=new Uint16Array(HALL_SPRAY_CAP*24);
    for(let i=0;i<HALL_SPRAY_CAP;i++){
      const p=i*6;indices.set([p,p+2,p+4,p,p+4,p+3,p,p+3,p+5,p,p+5,p+2,p+1,p+4,p+2,p+1,p+3,p+4,p+1,p+5,p+3,p+1,p+2,p+5],i*24);
    }
    dropGeo.setAttribute('position',this.dropPos);dropGeo.setIndex(new THREE.BufferAttribute(indices,1));dropGeo.setDrawRange(0,0);
    dropGeo.boundingSphere=new THREE.Sphere(new THREE.Vector3(0,5,0),Math.hypot(flood.maxX,flood.maxZ,12));
    this.dropMesh=new THREE.Mesh(dropGeo,gardenDropsMaterial());this.dropMesh.name='hall-flood-spray';
    this.dropMesh.renderOrder=11;this.dropMesh.userData.noSolid=true;this.dropMesh.visible=false;
    this.root.add(this.dropMesh);
    this.update();
  }
  update():void{
    const f=this.flood;
    if(this.lastRevision===f.revision.value)return;
    this.lastRevision=f.revision.value;
    const nx=f.nx,nz=f.nz;
    for(const c of this.chunks){
      const w=c.end-c.start;let max=0,hasWet=false;
      for(let j=0;j<=nz;j++)for(let i=0;i<=w;i++){
        const gi=c.start+i,z=f.minZ+j*f.dz,k=j*(w+1)+i;
        // Average the adjacent water parcel heights onto the corner nodes.
        // At a divider we only average across it in an open door, otherwise no
        // interpolation can invent water on the dry side of the wall.
        let lo=Math.max(0,gi-1),hi=Math.min(nx-1,gi);
        if(Math.abs(z)>f.doorHalf){
          lo=Math.max(c.start,lo);hi=Math.min(c.end-1,hi);
        }
        const j0=Math.max(0,j-1),j1=Math.min(nz-1,j);
        let m=0,n=0,weightedSurface=0;
        for(let cj=j0;cj<=j1;cj++)for(let ci=lo;ci<=hi;ci++){
          const idx=cj*nx+ci,d=f.depth[idx];
          m+=d;weightedSurface+=d*(d+f.floorHeight[idx]);n++;
        }
        const h=n?m/n:0,surface=m>1e-8?weightedSurface/m:0;
        c.pos.setY(k,surface+.002);c.wet.setX(k,h);hasWet=hasWet||h>.004;max=Math.max(max,surface);
      }
      c.mesh.visible=hasWet;
      if(!c.mesh.visible)continue;
      c.pos.needsUpdate=true;c.wet.needsUpdate=true;c.mesh.geometry.computeVertexNormals();
      // The floor has no artificial depth cap. Expand conservative cull bounds if needed.
      const sphere=c.mesh.geometry.boundingSphere;
      const radius=Math.hypot(w*f.dx*.5,nz*f.dz*.5,max);
      if(sphere&&sphere.radius<radius)sphere.radius=radius+.5;
    }
    let count=0;const a=f.spray;
    for(let p=0;p<a.length;p+=HALL_SPRAY_STRIDE){
      if(a[p+6]<=0)continue;
      const i=count*6,x=a[p],y=a[p+1],z=a[p+2],r=.023+Math.min(.025,Math.cbrt(a[p+6])*.20);
      this.dropPos.setXYZ(i,x,y+r*1.35,z);this.dropPos.setXYZ(i+1,x,y-r*1.35,z);
      this.dropPos.setXYZ(i+2,x+r,y,z);this.dropPos.setXYZ(i+3,x-r,y,z);
      this.dropPos.setXYZ(i+4,x,y,z+r);this.dropPos.setXYZ(i+5,x,y,z-r);count++;
    }
    this.dropMesh.geometry.setDrawRange(0,count*24);this.dropMesh.visible=count>0;
    if(count){this.dropPos.needsUpdate=true;this.dropMesh.geometry.computeVertexNormals();}
  }
  dispose():void{
    for(const c of this.chunks)c.mesh.geometry.dispose();
    this.dropMesh.geometry.dispose();
    this.root.removeFromParent();this.root.clear();this.chunks.length=0;
  }
}
