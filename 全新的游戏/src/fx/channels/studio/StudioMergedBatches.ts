// Merge compatible additive batches from distinct releases into a world-space draw.
// Normal-alpha groups retain their own depth ordering; opaque/custom state is never merged.
import * as THREE from 'three';
import {worldVertexShader,worldFragmentShader} from './studioWorldShader';
import type {CloudUniforms,StudioBatch} from './StudioBatch';
const CAP=256;
const attrs=['aPose','aColor','aStyle','aTime','aPowerWarp','aRig','aRig2'] as const;
type Source={batch:StudioBatch;group:THREE.Group;clock:number;seed:number};
const right=new THREE.Vector3(),up=new THREE.Vector3();
class Merged {
  readonly mesh:THREE.Mesh<THREE.InstancedBufferGeometry,THREE.ShaderMaterial>;
  private count=0;
  constructor(scene:THREE.Scene,source:Source,cloud:CloudUniforms){
    const src=source.batch.mesh;const g=new THREE.InstancedBufferGeometry();
    g.setAttribute('position',src.geometry.getAttribute('position').clone());
    g.setAttribute('uv',src.geometry.getAttribute('uv').clone());
    g.setIndex(src.geometry.index!.clone());g.setDrawRange(0,src.geometry.drawRange.count);
    for(const name of attrs)g.setAttribute(name,new THREE.InstancedBufferAttribute(new Float32Array(CAP*4),4).setUsage(THREE.DynamicDrawUsage));
    for(const name of ['aWorldOrigin','aWorldRight','aWorldUp'])g.setAttribute(name,new THREE.InstancedBufferAttribute(new Float32Array(CAP*3),3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aReleaseSeed',new THREE.InstancedBufferAttribute(new Float32Array(CAP),1).setUsage(THREE.DynamicDrawUsage));
    const u=src.material.uniforms;
    const mat=new THREE.ShaderMaterial({vertexShader:worldVertexShader,fragmentShader:worldFragmentShader,
      transparent:true,depthWrite:false,depthTest:true,side:THREE.DoubleSide,toneMapped:false,blending:THREE.AdditiveBlending,
      uniforms:{...Object.fromEntries(Object.entries(u).map(([key,v])=>[key,{value:v.value}])),...cloud,uClock:{value:0}}});
    mat.forceSinglePass=true;
    this.mesh=new THREE.Mesh(g,mat);this.mesh.name='StudioMergedAdditive';this.mesh.renderOrder=src.renderOrder;
    this.mesh.frustumCulled=false;this.mesh.visible=false;g.instanceCount=0;scene.add(this.mesh);
  }
  hide(){this.count=0;this.mesh.visible=false;this.mesh.geometry.instanceCount=0;}
  submit(sources:Source[]){
    this.count=0;const dst=this.mesh.geometry;
    const attr=(name:string)=>dst.getAttribute(name) as THREE.InstancedBufferAttribute;
    for(const {batch,group,clock,seed} of sources){
      const src=batch.mesh.geometry,n=src.instanceCount;
      if(this.count+n>CAP)throw new Error('[fx] merged instance budget overflow');
      const p=group.position;
      right.set(group.scale.x,0,0).applyQuaternion(group.quaternion);
      up.set(0,group.scale.y,0).applyQuaternion(group.quaternion);
      for(const name of attrs){
        const values=src.getAttribute(name).array;
        (attr(name).array as Float32Array).set(values.subarray(0,n*4),this.count*4);
      }
      for(let i=this.count;i<this.count+n;i++){
        const time=attr('aTime');time.setX(i,time.getX(i)-clock);time.setY(i,time.getY(i)-clock);
        attr('aWorldOrigin').setXYZ(i,p.x,p.y,p.z);attr('aWorldRight').setXYZ(i,right.x,right.y,right.z);
        attr('aWorldUp').setXYZ(i,up.x,up.y,up.z);attr('aReleaseSeed').setX(i,seed);
      }
      this.count+=n;batch.mesh.visible=false;
    }
    for(const name of [...attrs,'aWorldOrigin','aWorldRight','aWorldUp','aReleaseSeed']){
      const a=attr(name);a.clearUpdateRanges();a.addUpdateRange(0,this.count*a.itemSize);a.needsUpdate=true;
    }
    dst.instanceCount=this.count;this.mesh.visible=!!this.count;
  }
  dispose(){this.mesh.removeFromParent();this.mesh.geometry.dispose();this.mesh.material.dispose();}
}
export class StudioMergedBatches {
  private readonly batches=new Map<string,Merged>();
  constructor(private scene:THREE.Scene,private cloud:CloudUniforms){}
  update(sources:Source[]){
    this.clear();
    const bins=new Map<string,Source[]>(),normalOrders=new Set<number>();
    for(const s of sources){
      const m=s.batch.mesh;
      if(!m.visible||!m.geometry.instanceCount)continue;
      if(m.material.blending!==THREE.AdditiveBlending){normalOrders.add(m.renderOrder);continue;}
      const u=m.material.uniforms;
      const key=[u.uKind.value,u.uParticles.value,u.uLite.value,m.renderOrder,m.geometry.drawRange.count].join(':');
      const bin=bins.get(key);if(bin)bin.push(s);else bins.set(key,[s]);
    }
    for(const [key,bin] of bins){
      // Never change ordering relative to normal-alpha draws in the same layer.
      if(bin.length<2||normalOrders.has(bin[0].batch.mesh.renderOrder))continue;
      let batch=this.batches.get(key);
      if(!batch){
        // Bound GPU resources even with data upgrades; unmerged playback is always valid.
        if(this.batches.size>=24)continue;
        batch=new Merged(this.scene,bin[0],this.cloud);this.batches.set(key,batch);
      }
      batch.submit(bin);
    }
  }
  clear(){for(const b of this.batches.values())b.hide();}
  dispose(){for(const b of this.batches.values())b.dispose();this.batches.clear();}
}
