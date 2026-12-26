// Native game-Three adaptation of the frozen editor shader and batch buffer ABI.
import * as THREE from 'three';
import { BatchBuffers } from '../../studio-v1/preview/BatchBuffers';
import { vertexShader,fragmentShader } from '../../studio-v1/preview/studioShader';
import { particleCount,segments,activeAt } from '../../studio-v1/budget';
import { isEnergyKind,ENERGY_DEFAULTS,type PresetId,type Resolved } from '../../studio-v1/presets';
import { beamFrame,isBeamKind,BEAM_ID } from '../../studio-v1/runtime/beam';
import { isMagicKind,MAGIC_ID } from '../../studio-v1/runtime/magic';
import { particleVariant } from '../../studio-v1/runtime/particleRandom';
import { WARP_MODES,DEFAULT_WARP } from '../../studio-v1/runtime/warpModes';

const KIND:Record<PresetId,number>={ribbon:0,ring:1,spark:2,smoke:3,decal:4,sheet:5,outline:6,flame:7,
  'beam-emitter':8,'beam-core':8,'beam-flow':8,'beam-impact':8,'magic-core':9,'magic-trail':9,'volume-flame':10};
export type CloudUniforms={uCur:{value:THREE.Texture|null};uPrev:{value:THREE.Texture|null};uBlend:{value:number};uCloud:{value:boolean}};
export class StudioBatch {
  readonly buffers=new BatchBuffers();
  readonly mesh:THREE.Mesh<THREE.InstancedBufferGeometry,THREE.ShaderMaterial>;
  private rows:Resolved[]=[];
  private divisions=0;
  constructor(group:THREE.Group,clock:{value:number},seed:{value:number},cloud:CloudUniforms){
    const material=new THREE.ShaderMaterial({
      uniforms:{uKind:{value:0},uClock:clock,uParticles:{value:1},uAspect:{value:1},
        uFtx:{value:false},uLiveFtx:{value:false},uImage:{value:null},uPalettes:{value:null},uBox:{value:new THREE.Vector4()},
        ...cloud,uLite:{value:true},uNoiseView:{value:false},uMaterialSeed:seed},
      vertexShader,fragmentShader,transparent:true,side:THREE.DoubleSide,depthWrite:false,depthTest:true,toneMapped:false
    });
    material.forceSinglePass=true;
    this.mesh=new THREE.Mesh(this.buffers.geometry,material);
    this.mesh.visible=false;this.mesh.frustumCulled=false;
    group.add(this.mesh);
  }
  configure(rows:Resolved[],lite:boolean,seed:number,order:number,clock=0){
    this.rows=rows;
    const first=rows[0],q=first.look,n=particleCount(first,lite),div=segments(first.kind,lite);
    if(this.divisions!==div){
      const plane=new THREE.PlaneGeometry(1,1,div,1);
      this.buffers.setTopology(plane.getAttribute('position').array,plane.index!.array,plane.getAttribute('uv').array);
      plane.dispose();this.divisions=div;
    }
    this.buffers.begin(n,first.kind==='spark'||first.kind==='smoke');
    for(let k=0;k<rows.length;k++){
      const r=rows[k],l=r.look,rgb=parseInt(l.color.slice(1),16),angle=r.angle*Math.PI/180;
      const b=this.buffers;
      const random=particleVariant(r.id,seed,n,r.kind==='spark'?.72:.80);
      b.getAttribute('aPose').setXYZW(k,r.x,r.y,Math.cos(angle)*r.scale,Math.sin(angle)*r.scale);
      b.getAttribute('aColor').setXYZW(k,(rgb>>16)/255,((rgb>>8)&255)/255,(rgb&255)/255,l.opacity);
      b.getAttribute('aStyle').setXYZW(k,l.shape,l.width,l.warp,l.cloud);
      b.getAttribute('aPowerWarp').setXYZW(k,l.power,WARP_MODES[l.warpMode??DEFAULT_WARP].id,0,l.residualGain??1);
      b.getAttribute('aTime').setXYZW(k,r.start,r.start+r.life,l.tint,random.seed);
      b.getAttribute('aRig').setXYZW(k,0,0,0,0);b.getAttribute('aRig2').setXYZW(k,0,0,0,0);
      if(first.kind==='spark'||first.kind==='smoke')b.setParticleVariant(k,random.count,random.seed);
      if(r.kind==='spark')b.getAttribute('aRig2').setXYZW(k,0,0,l.blend==='add'?1:0,l.particleMotion==='ember'?1:0);
      else if(r.kind==='smoke')b.getAttribute('aRig2').setXYZW(k,l.smokeRise??0,l.smokeRise!==undefined?1:0,0,l.smokeDensity??1);
      else if(isEnergyKind(r.kind))b.getAttribute('aRig').setXYZW(k,l.glow??ENERGY_DEFAULTS.glow,l.shards??ENERGY_DEFAULTS.shards,l.blend==='add'?1:0,isMagicKind(r.kind)?MAGIC_ID[r.kind]:0);
      if(isBeamKind(r.kind)){
        // Local camera-independent full length. World renderer clips the resulting
        // quad; no artificial source/impact at the viewport edge.
        const f=beamFrame(r,1e6,1e6);
        b.getAttribute('aPose').setXY(k,f.x,f.y);
        b.getAttribute('aRig').setW(k,BEAM_ID[r.kind]);
        b.getAttribute('aRig2').setXYZW(k,f.source,f.target,f.halfWidth,f.height);
      }
    }
    const m=this.mesh.material,u=m.uniforms;
    u.uKind.value=KIND[first.kind];u.uParticles.value=n;u.uLite.value=lite;
    m.blending=q.blend==='add'?THREE.AdditiveBlending:THREE.NormalBlending;
    this.mesh.renderOrder=order;
    this.update(clock);
  }
  update(t:number){
    let mask=0;for(let i=0;i<this.rows.length;i++)if(activeAt(this.rows[i],t))mask|=1<<i;
    this.buffers.submit(mask);this.mesh.visible=mask!==0;
  }
  clear(){this.mesh.visible=false;this.buffers.submit(0);this.rows=[];}
  dispose(){this.clear();this.mesh.removeFromParent();this.buffers.geometry.dispose();this.mesh.material.dispose();}
}
