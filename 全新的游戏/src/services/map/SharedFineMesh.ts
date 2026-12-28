import * as THREE from 'three';
import { POS_Y_OFF, POS_Y_SPAN, type SharedFineGeometry } from './FaceBuild';
import { CHUNK_SIZE } from './ChunkGenerator';
import type { GeomBounds } from './PatchCompute';

/** Exactly four immutable geometry objects (top/wall × near/far). Each chunk
 *  borrows the appropriate geometry and owns only its instance data/material. */
const templates=new Map<string,THREE.BufferGeometry>();
export function sharedFineTemplate(kind:'top'|'wall',fs:number):THREE.BufferGeometry{
  const key=kind+'/'+fs;
  const hit=templates.get(key);if(hit)return hit;
  const pos:number[]=[],idx:number[]=[];
  if(kind==='top'){
    for(let z=0;z<=fs;z++)for(let x=0;x<=fs;x++)pos.push(x/fs,0,z/fs);
    for(let z=0;z<fs;z++)for(let x=0;x<fs;x++){
      const a=z*(fs+1)+x,b=a+fs+1;
      idx.push(a,b,a+1,b,b+1,a+1);
    }
  }else{
    for(let x=0;x<=fs;x++)pos.push(x/fs,0,0,x/fs,1,0);
    for(let x=0;x<fs;x++){const a=x*2;idx.push(a,a+3,a+1,a,a+2,a+3);}
  }
  const g=new THREE.BufferGeometry();
  const n=pos.length/3,colors=new Uint8Array(n*4);
  for(let i=0;i<n;i++){colors[i*4]=colors[i*4+1]=colors[i*4+2]=255;}
  g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  g.setAttribute('uv',new THREE.Float32BufferAttribute(new Float32Array(n*2),2));
  g.setAttribute('color',new THREE.BufferAttribute(colors,4,true));
  g.setIndex(new THREE.Uint16BufferAttribute(idx,1));
  g.userData.decorShared=true;
  g.userData.sharedFineTemplate=key;
  templates.set(key,g);return g;
}

export function equalFineMembership(a:Uint32Array|undefined,b:Uint32Array|undefined):boolean{
  if(a===b)return true;if(!a||!b||a.length!==b.length)return false;
  for(let i=0;i<a.length;i++)if(a[i]!==b[i])return false;return true;
}
export type SharedFineMesh=THREE.InstancedMesh<THREE.BufferGeometry,THREE.Material>;
export function makeSharedFineMesh(data:SharedFineGeometry,material:THREE.Material,b?:GeomBounds):SharedFineMesh{
  const mesh=new THREE.InstancedMesh(sharedFineTemplate(data.kind,data.fineS),material,data.ids.length);
  mesh.name='terrain-shared-fine-'+data.kind;
  mesh.userData.borrowedMaterial=true;mesh.userData.sharedFine=true;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  // GPU profile params occupy matrix columns, not an affine transform. Bounds
  // come from the authoritative chunk, never Three's matrix-based auto bounds.
  mesh.raycast=()=>{};
  updateSharedFineMesh(mesh,data,b);
  return mesh;
}
export function updateSharedFineMesh(mesh:SharedFineMesh,data:SharedFineGeometry,b?:GeomBounds):void{
  const dst=mesh.instanceMatrix.array as Float32Array;
  const p=data.params;
  let changed=mesh.count!==data.ids.length;
  for(let i=0;!changed&&i<p.length;i++)if(dst[i]!==p[i])changed=true;
  if(changed){dst.set(p);mesh.instanceMatrix.needsUpdate=true;}
  mesh.count=data.ids.length;
  mesh.userData.sharedFineIds=data.ids;
  mesh.userData.fineS=data.fineS;
  const lo=b?.minY??POS_Y_OFF,hi=b?.maxY??(POS_Y_OFF+POS_Y_SPAN),half=CHUNK_SIZE/2;
  mesh.boundingSphere=new THREE.Sphere(new THREE.Vector3(0,(lo+hi)/2,0),Math.hypot(half,half,(hi-lo)/2)+6);
  mesh.boundingBox=new THREE.Box3(new THREE.Vector3(-half,lo-6,-half),new THREE.Vector3(half,hi+6,half));
}
