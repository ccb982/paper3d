// Merge compatible additive batches from distinct releases into a world-space draw.
// Normal-alpha groups retain their own depth ordering; opaque/custom state is never merged.
import * as THREE from 'three';
import {worldVertexShader,worldFragmentShader} from './studioWorldShader';
import {prepareWorldTransparentMaterial} from '../../../services/render/WorldWaterClip';
import type {CloudUniforms,StudioBatch} from './StudioBatch';
import type {StudioBeamLayout} from './StudioBeamLayout';
import {BEAM_ID} from '../../studio-v5/runtime/beam';
const CAP=256;
const attrs=['aPose','aColor','aStyle','aTime','aPowerWarp','aRig','aRig2'] as const;
type Source={batch:StudioBatch;group:THREE.Group;clock:number;seed:number;beam?:StudioBeamLayout};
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
    mat.forceSinglePass=true;prepareWorldTransparentMaterial(mat);
    this.mesh=new THREE.Mesh(g,mat);this.mesh.name='StudioMergedAdditive';this.mesh.renderOrder=src.renderOrder;
    this.mesh.frustumCulled=false;this.mesh.visible=false;g.instanceCount=0;scene.add(this.mesh);
  }
  hide(){this.count=0;this.mesh.visible=false;this.mesh.geometry.instanceCount=0;}
  submit(sources:Source[]){
    this.count=0;const dst=this.mesh.geometry;
    const attr=(name:string)=>dst.getAttribute(name) as THREE.InstancedBufferAttribute;
    if(sources.length===1)this.mesh.position.copy(sources[0].group.position);else this.mesh.position.set(0,0,0);
    for(const {batch,group,clock,seed,beam} of sources){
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
        const part=beam?attr('aRig').getW(i):0;
        const decoration=!!beam&&batch.endpointDecoration;
        const endpoint=beam&&(decoration||part===BEAM_ID['beam-emitter']||part===BEAM_ID['beam-impact']);
        if(endpoint&&beam){
          const origin=!decoration&&part===BEAM_ID['beam-emitter']?beam.from:beam.to;
          attr('aPose').setX(i,0);attr('aPose').setY(i,0);
          attr('aWorldOrigin').setXYZ(i,origin.x,origin.y,origin.z);
          attr('aWorldRight').setXYZ(i,beam.endpointRight.x,beam.endpointRight.y,beam.endpointRight.z);
          attr('aWorldUp').setXYZ(i,beam.endpointUp.x,beam.endpointUp.y,beam.endpointUp.z);
        }else{
          attr('aWorldOrigin').setXYZ(i,p.x,p.y,p.z);attr('aWorldRight').setXYZ(i,right.x,right.y,right.z);
          attr('aWorldUp').setXYZ(i,up.x,up.y,up.z);
        }
        attr('aReleaseSeed').setX(i,seed);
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
      if(s.batch.groundProjected)continue;
      if(m.material.blending!==THREE.AdditiveBlending){normalOrders.add(m.renderOrder);continue;}
      const u=m.material.uniforms;
      const key=[u.uKind.value,u.uParticles.value,u.uLite.value,m.renderOrder,m.geometry.drawRange.count].join(':');
      const bin=bins.get(key);if(bin)bin.push(s);else bins.set(key,[s]);
    }
    for(const [key,bin] of bins){
      // A single dynamic beam also uses world-instance layout: endpoint billboards
      // and the connecting strip share one draw, but have independent bases.
      if(normalOrders.has(bin[0].batch.mesh.renderOrder)){
        // Preserve order relative to normal-alpha layers. Adapt each dynamic beam
        // individually rather than merging those additive instances together.
        let solo=0;for(const source of bin)if(source.beam)this.present(key+':solo:'+solo++,[source]);
      }else if(bin.length>=2||bin.some(s=>s.beam)){
        let used=0,chunk:Source[]=[],page=0;
        for(const source of bin){
          const n=source.batch.mesh.geometry.instanceCount;
          if(used+n>CAP&&chunk.length){this.present(key+':'+page++,chunk);chunk=[];used=0;}
          chunk.push(source);used+=n;
        }
        if(chunk.length)this.present(key+':'+page,chunk);
      }
    }
  }
  private present(key:string,bin:Source[]){
    let batch=this.batches.get(key);
    if(!batch){
      // Evict only idle cached batches, not visible authored effects.
      if(this.batches.size>=24){
        const idle=Array.from(this.batches).find(([,b])=>!b.mesh.visible);
        if(idle){idle[1].dispose();this.batches.delete(idle[0]);}
        else if(!bin.some(s=>s.beam))return;
      }
      batch=new Merged(this.scene,bin[0],this.cloud);this.batches.set(key,batch);
    }
    batch.submit(bin);
  }
  get visibleMeshes(){return [...this.batches.values()].filter(b=>b.mesh.visible).map(b=>b.mesh);}
  clear(){for(const b of this.batches.values())b.hide();}
  dispose(){for(const b of this.batches.values())b.dispose();this.batches.clear();}
}
