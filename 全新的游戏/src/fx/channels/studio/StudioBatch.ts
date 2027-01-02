// Native game-Three adaptation of the frozen editor shader and batch buffer ABI.
import * as THREE from 'three';
import { BatchBuffers } from '../../studio-v7/preview/BatchBuffers';
import { runtimeVertexShader } from './studioRuntimeShader';
import {prepareWorldTransparentMaterial} from '../../../services/render/WorldWaterClip';
import { fragmentShader } from '../../studio-v7/preview/studioShader';
import { particleCount,segments,ringRadialSegments,activeAt } from '../../studio-v7/budget';
import { isEnergyKind,ENERGY_DEFAULTS,type PresetId,type Resolved } from '../../studio-v7/presets';
import { beamFrame,isBeamKind,BEAM_ID } from '../../studio-v7/runtime/beam';
import { isMagicKind,MAGIC_ID } from '../../studio-v7/runtime/magic';
import { particleVariant } from '../../studio-v7/runtime/particleRandom';
import { FORM_ID,isParticle } from '../../studio-v7/runtime/forms';
import { FRACTAL_SCALE } from '../../studio-v7/runtime/fractal';
import { WARP_MODES,DEFAULT_WARP } from '../../studio-v7/runtime/warpModes';
import type {StudioBeamLayout} from './StudioBeamLayout';

const KIND:Record<PresetId,number>={...FORM_ID,ribbon:0,ring:1,spark:2,smoke:3,decal:4,sheet:5,outline:6,flame:7,
  'beam-emitter':8,'beam-core':8,'beam-flow':8,'beam-impact':8,'magic-core':9,'magic-trail':9,'volume-flame':10,'dawn-burst':11,eclipse:22};
export type CloudUniforms={uCur:{value:THREE.Texture|null};uPrev:{value:THREE.Texture|null};uBlend:{value:number};uCloud:{value:boolean}};
export class StudioBatch {
  readonly buffers=new BatchBuffers();
  readonly mesh:THREE.Mesh<THREE.InstancedBufferGeometry,THREE.ShaderMaterial>;
  private rows:Resolved[]=[];
  get endpointDecoration(){return this.rows.length>0&&!isBeamKind(this.rows[0].kind);}
  private divisions=0;
  private radialDivisions=0;
  private projected=false;
  get groundProjected(){return this.projected;}
  private sustain=false;
  private strength=1;
  constructor(group:THREE.Group,clock:{value:number},seed:{value:number},cloud:CloudUniforms,world=true){
    const material=new THREE.ShaderMaterial({
      uniforms:{uKind:{value:0},uClock:clock,uParticles:{value:1},uAspect:{value:1},
        uFtx:{value:false},uLiveFtx:{value:false},uImage:{value:null},uPalettes:{value:null},uBox:{value:new THREE.Vector4()},
        ...cloud,uLite:{value:true},uNoiseView:{value:false},uMaterialSeed:seed},
      vertexShader:runtimeVertexShader,fragmentShader,transparent:true,side:THREE.DoubleSide,depthWrite:false,depthTest:true,toneMapped:false
    });
    material.forceSinglePass=true;if(world)prepareWorldTransparentMaterial(material);
    this.mesh=new THREE.Mesh(this.buffers.geometry,material);
    this.mesh.visible=false;this.mesh.frustumCulled=false;
    group.add(this.mesh);
  }
  configure(rows:Resolved[],lite:boolean,seed:number,order:number,clock=0,beam?:StudioBeamLayout,sustain=false,strength=1){
    this.sustain=sustain;this.strength=strength;
    this.rows=rows;
    const first=rows[0],q=first.look,n=particleCount(first,lite),div=segments(first.kind,lite);
    const radial=ringRadialSegments(first);
    if(this.divisions!==div||this.radialDivisions!==radial||this.projected){
      const plane=new THREE.PlaneGeometry(1,1,div,radial);
      this.buffers.setTopology(plane.getAttribute('position').array,plane.index!.array,plane.getAttribute('uv').array);
      plane.dispose();this.divisions=div;this.radialDivisions=radial;this.projected=false;
    }
    this.buffers.begin(n,isParticle(first.kind));
    for(let k=0;k<rows.length;k++){
      const r=rows[k],l=r.look,rgb=parseInt(l.color.slice(1),16),angle=r.angle*Math.PI/180;
      const b=this.buffers;
      const random=particleVariant(r.id,seed,n,r.kind==='spark'?.72:.80);
      const decoration=beam&&!isBeamKind(r.kind),scale=decoration?beam.decorationScale(r):r.scale;
      b.getAttribute('aPose').setXYZW(k,decoration?0:r.x,decoration?0:r.y,Math.cos(angle)*scale,Math.sin(angle)*scale);
      b.getAttribute('aColor').setXYZW(k,(rgb>>16)/255,((rgb>>8)&255)/255,(rgb&255)/255,l.opacity);
      b.getAttribute('aStyle').setXYZW(k,l.shape,l.width,l.warp,l.cloud);
      b.getAttribute('aPowerWarp').setXYZW(k,l.power,WARP_MODES[l.warpMode??DEFAULT_WARP].id,sustain?1+strength:0,l.fractalScale??FRACTAL_SCALE);
      b.getAttribute('aTime').setXYZW(k,r.start,r.start+r.life,l.fractal??0,random.seed);
      b.getAttribute('aRig').setXYZW(k,0,0,0,0);b.getAttribute('aRig2').setXYZW(k,0,0,0,0);
      if(isParticle(first.kind))b.setParticleVariant(k,random.count,random.seed);
      if(r.kind==='ring')b.getAttribute('aRig2').setXYZW(k,l.fieldHeight??.24,0,0,l.ringMotion==='field-volume'?2:l.ringMotion==='field'?1:0);
      else if(r.kind==='spark')b.getAttribute('aRig2').setXYZW(k,0,0,l.blend==='add'?1:0,l.particleMotion==='ember'?1:0);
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
    this.update(clock,beam);
  }
  update(t:number,beam?:StudioBeamLayout,strength=this.strength){
    let mask=0;for(let i=0;i<this.rows.length;i++)
      if((this.sustain||activeAt(this.rows[i],t))&&(!beam||beam.rowVisible(this.rows[i])))mask|=1<<i;
    this.buffers.submit(mask);this.mesh.visible=mask!==0;
    if(this.sustain&&this.strength!==strength){
      this.strength=strength;
      const a=this.mesh.geometry.getAttribute('aPowerWarp') as THREE.InstancedBufferAttribute;
      for(let i=0;i<this.mesh.geometry.instanceCount;i++)a.setZ(i,1+strength);
      a.clearUpdateRanges();a.addUpdateRange(0,this.mesh.geometry.instanceCount*4);a.needsUpdate=true;
    }
    if(!beam||!mask||this.endpointDecoration)return;
    // Only the two varying instance attributes are rewritten; all style data,
    // material program and topology remain pooled and unchanged.
    const pose=this.mesh.geometry.getAttribute('aPose') as THREE.InstancedBufferAttribute;
    const rig=this.mesh.geometry.getAttribute('aRig2') as THREE.InstancedBufferAttribute;
    let n=0,changedPose=false,changedRig=false;
    for(let i=0;i<this.rows.length;i++){
      if(!(mask&(1<<i)))continue;
      const f=beam.layout(this.rows[i]);
      const x=Math.fround(f.x),scale=Math.fround(f.scale);
      if(pose.getX(n)!==x||pose.getY(n)!==0||pose.getZ(n)!==scale||pose.getW(n)!==0){
        pose.setXYZW(n,x,0,scale,0);changedPose=true;
      }
      const a=Math.fround(f.source),b=Math.fround(f.target),c=Math.fround(f.half),d=Math.fround(f.height);
      if(rig.getX(n)!==a||rig.getY(n)!==b||rig.getZ(n)!==c||rig.getW(n)!==d){
        rig.setXYZW(n,a,b,c,d);changedRig=true;
      }
      n++;
    }
    if(changedPose){pose.clearUpdateRanges();pose.addUpdateRange(0,n*4);pose.needsUpdate=true;}
    if(changedRig){rig.clearUpdateRanges();rig.addUpdateRange(0,n*4);rig.needsUpdate=true;}
  }
  /** Sample only the authored annulus vertices, not the whole disc. Update at
   * slow cadence while visible. Unique terrain heights prevent merging this batch. */
  projectGround(group:THREE.Group,surface:(x:number,z:number)=>number){
    const row=this.rows[0];if(this.rows.length!==1||row.kind!=='ring'||!(row.look.ringMotion==='field'||row.look.ringMotion==='field-volume'))return;
    const geometry=this.mesh.geometry,uv=geometry.getAttribute('uv'),positions=geometry.getAttribute('position') as THREE.BufferAttribute;
    const n=(this.divisions+1)*(this.radialDivisions+1),inner=1-(.12+.12*row.look.width);
    const a=row.angle*Math.PI/180,c=Math.cos(a),s=Math.sin(a);
    const p=new THREE.Vector3();
    const volume=row.look.ringMotion==='field-volume';
    // The raised vertices share the outer ground sample; no extra height queries.
    const outer=new Map<number,number>();
    for(let i=0;i<n;i++){
      const col=i%(this.divisions+1),v=uv.getY(i),radial=volume?Math.min(1,2*v):v;
      const angle=uv.getX(i)*Math.PI*2,r=inner+(1-inner)*radial;
      const x=Math.cos(angle)*r*row.scale,y=Math.sin(angle)*r*row.scale*(.18+.82*row.look.shape);
      p.set(c*x-s*y+row.x,s*x+c*y+row.y,0).multiply(group.scale).applyQuaternion(group.quaternion).add(group.position);
      const h=volume&&radial===1&&outer.has(col)?outer.get(col)!:surface(p.x,p.z);
      if(volume&&radial===1)outer.set(col,h);
      positions.setZ(i,Number.isFinite(h)?(h+.16-p.y)/group.scale.z:0);
    }
    positions.clearUpdateRanges();positions.addUpdateRange(0,n*3);positions.needsUpdate=true;
    this.projected=true;
  }
  clear(){this.mesh.visible=false;this.buffers.submit(0);this.rows=[];}
  dispose(){this.clear();this.mesh.removeFromParent();this.buffers.geometry.dispose();this.mesh.material.dispose();}
}
