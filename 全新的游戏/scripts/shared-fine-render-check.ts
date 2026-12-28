import * as THREE from 'three';
import {TerrainMaterial,WallMaterial} from '../src/services/map/TerrainMaterial';
import {makeSharedFineMesh} from '../src/services/map/SharedFineMesh';
import {computeTableGeometry} from '../src/services/map/PatchCompute';
import type {FaceGeometry} from '../src/services/map/FaceBuild';
import type {RasterMap} from '../src/services/map/RasterMap';
/** Render identical unshared/instanced data with the production vertex shaders.
 * Depth/position visualization makes missing, displaced, or duplicated triangles apparent. */
export function verifyFineRendering(r:RasterMap,cx:number,cz:number){
 const read=(x:number,z:number)=>r.getChunkData(x,z);
 for(let dz=-1;dz<=1;dz++)for(let dx=-1;dx<=1;dx++)r.ensureData(cx+dx,cz+dz);
 const g=computeTableGeometry(read,r.worldSeed,cx,cz,r.levelsOf(cx,cz),null,null,undefined,false,undefined,8,'none');
 if(!g.top.sharedFine&&!g.wall.sharedFine)throw Error('No shared geometry to render');
 const renderer=new THREE.WebGLRenderer({antialias:false,preserveDrawingBuffer:true});
 const rt=new THREE.WebGLRenderTarget(512,512);
 const cam=new THREE.OrthographicCamera(-47,47,47,-47,.1,400);
 const middle=(g.topBounds.minY+g.topBounds.maxY)*.5;
 cam.position.set(85,middle+110,85);cam.lookAt(0,middle,0);cam.updateMatrixWorld();
 const white=new THREE.DataTexture(new Uint8Array([255,255,255,255]),1,1);white.needsUpdate=true;
 const t=new TerrainMaterial(white,white,white,undefined,true),w=new WallMaterial(white,white,undefined,true);
 const top=new THREE.ShaderMaterial({vertexShader:t.vertexShader,fragmentShader:'varying vec3 vWp; void main(){ gl_FragColor=vec4(clamp((vWp+vec3(64.0))/128.0,0.1,1.0),1.0); }'});
 const wall=new THREE.ShaderMaterial({vertexShader:w.vertexShader,fragmentShader:'varying vec3 vWpos; void main(){ gl_FragColor=vec4(clamp((vWpos+vec3(64.0))/128.0,0.1,1.0)*vec3(0.65,0.8,1.0),1.0); }'});
 const scene=new THREE.Scene();
 function ordinary(a:FaceGeometry,mat:THREE.Material){
   const b=new THREE.BufferGeometry();b.setAttribute('position',new THREE.BufferAttribute(a.vertices16!,3,true));
   b.setAttribute('uv',new THREE.BufferAttribute(a.uvs!,2,true));b.setAttribute('color',new THREE.BufferAttribute(a.colors!,4,true));b.setIndex(new THREE.BufferAttribute(a.indices,1));
   const m=new THREE.Mesh(b,mat);m.frustumCulled=false;return m;
 }
 const draw=(shared:boolean)=>{
   for(const [a,mat] of [[g.top,top],[g.wall,wall]] as const){
     const d=shared?a.sharedFine:undefined;
     scene.add(ordinary(d?.regular??a,mat));
     if(d){const m=makeSharedFineMesh(d,mat,a===g.top?g.topBounds:g.wallBounds);m.frustumCulled=false;scene.add(m);}
   }
   renderer.setRenderTarget(rt);renderer.setClearColor(0,1);renderer.clear();
   renderer.render(scene,cam);
   const pixels=new Uint8Array(512*512*4);renderer.readRenderTargetPixels(rt,0,0,512,512,pixels);
   for(const child of [...scene.children]){
     scene.remove(child);
     if(child instanceof THREE.InstancedMesh)child.dispose();else if(child instanceof THREE.Mesh)child.geometry.dispose();
   }
   return pixels;
 };
 try{
   const a=draw(false),b=draw(true);let occupied=0,coverage=0,different=0,maxError=0;
   for(let i=0;i<a.length;i+=4){
     const aa=!!(a[i]||a[i+1]||a[i+2]),bb=!!(b[i]||b[i+1]||b[i+2]);
     if(aa||bb)occupied++;
     if(aa!==bb)coverage++;
     const e=Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]));
     if(e>5)different++;maxError=Math.max(maxError,e);
   }
   return {occupied,coverage,different,maxError};
 }finally{
   top.dispose();wall.dispose();t.dispose();w.dispose();white.dispose();rt.dispose();renderer.dispose();
 }
}
