import * as THREE from 'three';
import {MOBILE_RUNTIME} from '../../platform/RuntimeBudget';
import {simNow} from '../SimClock';
import {hash2} from '../map/TerrainNoise';
import {plantMotionProfile} from './PlantMotion';

const CAP=MOBILE_RUNTIME?72:180;
export const PLANT_FRAGMENT_LIFETIME=2.55;
export type PlantFractureSource={key:string;id:string;x:number;y:number;z:number;rotation:number;scale:number;frame:number;ice:number;light?:readonly[number,number];groundSink:number;direction:number;force:number;seed:number};
type Fragment={source:PlantFractureSource;rect:readonly[number,number,number,number];seed:number;start:number};

/** Deterministic non-overlapping, irregular bands. Columns in each band have
 * different offsets; their texture slices together cover the original card.
 * Trunk bands use fewer, larger sections than the leafy crown. */
export function plantFractureSlices(key:string,seed:number):readonly (readonly[number,number,number,number])[]{
  const profile=plantMotionProfile(key),rows=profile.rows+(hash2(seed,0,101)>.55?1:0),columns=profile.columns;
  const result:Array<readonly[number,number,number,number]>=[];
  let bottom=0;
  for(let r=0;r<rows;r++){
    const top=r===rows-1?1:(r+1+(hash2(seed,r,91)-.5)*.43)/rows;
    const n=(key==='young_tree'&&r<2?3:columns)+(hash2(seed,r,188)>.67?1:0);
    let left=0;
    for(let c=0;c<n;c++){
      const right=c===n-1?1:(c+1+(hash2(seed,r*17+c,31)-.5)*.64)/n;
      result.push([left,bottom,right-left,top-bottom]);left=right;
    }
    bottom=top;
  }
  return result;
}

/** Pixel-level fracture boundaries. The same boundary coordinate and root
 * seed are evaluated by neighbouring pieces, so no new alpha texture,
 * pre-cut mesh or extra fragments are necessary. Both axes have irregular
 * long splinters plus small teeth. Padded cards contain the entire cut.
 */
export const PLANT_FRACTURE_MASK_GLSL=/* glsl */`
  varying vec4 vCutRect;
  varying float vCutSeed;
  float cutTriangle(float x){return 1.-4.*abs(fract(x)-.5);}
  float cutBoundary(float boundary,float along,float seed,float amp){
    // Exact outer borders; interior cracks match across adjacent tiles.
    if(boundary<=.00001||boundary>=.99999)return boundary;
    float phase=seed*7.31+boundary*17.23;
    float teeth=.62*cutTriangle(along*15.7+phase)+.25*cutTriangle(along*31.3-phase*.73)
                +.13*cutTriangle(along*5.1+phase*.41);
    return boundary+amp*teeth;
  }
  bool plantFractureInside(vec2 st){
    vec2 lo=vCutRect.xy,hi=lo+vCutRect.zw;
    float bottom=cutBoundary(lo.y,st.x,vCutSeed,.038);
    float top=cutBoundary(hi.y,st.x,vCutSeed,.038);
    float left=cutBoundary(lo.x,st.y,vCutSeed+.31,.022);
    float right=cutBoundary(hi.x,st.y,vCutSeed+.31,.022);
    return st.y>=bottom&&st.y<top&&st.x>=left&&st.x<right;
  }
`;

/** The standing card has 8 vertical wind subdivisions. Rigid fragments only
 * need two crossed quads; pixel-level clipping shapes each edge. */
function pieceGeometry(){
  const geo=new THREE.BufferGeometry(),pos=[],uv=[],quad=[],indices=[];
  for(let q=0;q<2;q++){
    const b=pos.length/3;
    for(const y of [0,1])for(const u of [0,1]){
      const x=u-.5;pos.push(q?-x:0,y,q?0:x);uv.push(u,y);quad.push(q);
    }
    indices.push(b,b+1,b+3,b,b+3,b+2);
  }
  geo.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  geo.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  geo.setAttribute('aQuad',new THREE.Float32BufferAttribute(quad,1));geo.setIndex(indices);
  return geo;
}

const FRAGMENT_VERTEX=/* glsl */`
  attribute float aQuad;
  attribute vec4 aSlice; // source UV rectangle
  attribute vec2 aPlantLight;
  varying vec2 vPlantLight;
  attribute vec4 aFlight; // start, outward direction, random seed, ground sink
  uniform float uTime;
  varying vec2 vUv;
  varying float vFrame,vCamDist,vFragmentFade;
  varying vec3 vPlantWorld;
  varying vec4 vStress,vCutRect;
  varying float vCutSeed;
  const float LIFE=${PLANT_FRAGMENT_LIFETIME.toFixed(2)};
  vec3 spin(vec3 p,vec3 axis,float a){
    float c=cos(a),s=sin(a);return p*c+cross(axis,p)*s+axis*dot(axis,p)*(1.-c);
  }
  void main(){
    vec3 root=(modelMatrix*instanceMatrix*vec4(0.,0.,0.,1.)).xyz;
    mat3 basis=mat3(modelMatrix*instanceMatrix);
    float d=length(root.xz-cameraPosition.xz),t=max(0.,uTime-aFlight.x);
    vCamDist=d;
    if(t>=LIFE||d>85.){gl_Position=vec4(2.,2.,2.,1.);return;}
    float seed=aFlight.z,worldSeed=fract(dot(root.xz,vec2(.419,.317)));
    // The fragment shader carves this padded card into the exact irregular
    // source-space polygon. UV and physical positions stay in correspondence.
    vec2 pad=vec2(.024,.040);
    vec2 lo=max(vec2(0.),aSlice.xy-pad),hi=min(vec2(1.),aSlice.xy+aSlice.zw+pad);
    vUv=mix(lo,hi,uv);
    float u=vUv.x,v=vUv.y;
    vCutRect=aSlice;vCutSeed=worldSeed;
    vFrame=instanceColor.r;vPlantLight=aPlantLight;
    vStress=vec4(instanceColor.g,0.,1.,worldSeed);
    vFragmentFade=1.-smoothstep(LIFE-.48,LIFE,t);
    vec3 tangent=aQuad>.5?vec3(-1.,0.,0.):vec3(0.,0.,1.);
    vec2 mid=aSlice.xy+aSlice.zw*.5;
    vec3 centerLocal=tangent*(mid.x-.5)+vec3(0.,mid.y,0.);
    vec3 restLocal=tangent*(u-.5)+vec3(0.,v,0.);
    vec3 center=root+basis*centerLocal;
    vec3 delta=basis*(restLocal-centerLocal);
    float force=instanceColor.b;
    float angleDir=aFlight.y+(seed-.5)*1.7;
    vec2 dir=vec2(cos(angleDir),sin(angleDir));
    vec3 axis=normalize(vec3(dir.y,(seed-.5)*.55,-dir.x));
    float turn=(1.40+seed*1.08)*smoothstep(0.,.72+seed*.50,t);
    // Ballistic descent with a fixed local ground plane; horizontal flight
    // saturates smoothly, then pieces rest and fade. No rigid-body proliferation.
    float travel=(.34+1.26*seed)*force*(1.-exp(-2.0*t));
    float kick=(.55+seed*1.15)*force;
    float rise=kick*t-4.9*t*t;
    vec3 right=spin(basis*tangent*aSlice.z*.5,axis,turn),up=spin(basis*vec3(0.,aSlice.w*.5,0.),axis,turn);
    float reach=abs(right.y)+abs(up.y);
    float ground=root.y+length(basis[1])*aFlight.w;
    // Root frames contain intentional underground padding. Respect the
    // starting geometry instead of snapping it upward at t=0.
    ground=min(ground,center.y-abs((basis*vec3(0.,aSlice.w*.5,0.)).y));
    center.xz+=dir*travel;
    center.y=max(ground+reach,center.y+rise);
    vec3 wp=center+spin(delta,axis,turn);
    vPlantWorld=wp;
    gl_Position=projectionMatrix*viewMatrix*vec4(wp,1.);
  }
`;

class PlantFragmentBatch{
  readonly mesh:THREE.InstancedMesh;
  readonly records:Fragment[]=[];
  private readonly slice:THREE.InstancedBufferAttribute;
  private readonly flight:THREE.InstancedBufferAttribute;
  private readonly light:THREE.InstancedBufferAttribute;
  private readonly dummy=new THREE.Object3D();
  private readonly material:THREE.ShaderMaterial;
  constructor(key:string,base:THREE.ShaderMaterial,root:THREE.Group){
    const geo=pieceGeometry();
    this.slice=new THREE.InstancedBufferAttribute(new Float32Array(CAP*4),4).setUsage(THREE.DynamicDrawUsage);
    this.flight=new THREE.InstancedBufferAttribute(new Float32Array(CAP*4),4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aSlice',this.slice);geo.setAttribute('aFlight',this.flight);
    this.light=new THREE.InstancedBufferAttribute(new Uint8Array(CAP*2).fill(255),2,true);geo.setAttribute('aPlantLight',this.light);
    // Consume the same atlas, residual, alpha, weather and sunlight uniforms.
    // Only the fragment vertex pose and terminal fade differ.
    this.material=new THREE.ShaderMaterial({uniforms:base.uniforms,defines:{PLANT_FRACTURE:1},
      vertexShader:FRAGMENT_VERTEX,fragmentShader:base.fragmentShader,side:THREE.DoubleSide,depthWrite:true,depthTest:true});
    this.mesh=new THREE.InstancedMesh(geo,this.material,CAP);
    this.mesh.name='plantFragments:'+key;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceColor=new THREE.InstancedBufferAttribute(new Float32Array(CAP*3),3).setUsage(THREE.DynamicDrawUsage);
    this.mesh.count=0;this.mesh.visible=false;this.mesh.frustumCulled=false;
    this.mesh.onBeforeRender=()=>{base.uniforms.uTime.value=simNow();};
    root.add(this.mesh);
  }
  spawn(source:PlantFractureSource,now:number){
    if(this.records.some(r=>r.source.id===source.id))return false;
    const rects=plantFractureSlices(source.key,source.seed);
    for(let i=0;i<rects.length;i++)this.records.push({source,rect:rects[i],seed:hash2(source.seed,i,771),start:now});
    if(this.records.length>CAP)this.records.splice(0,this.records.length-CAP);
    this.upload();return true;
  }
  step(now:number){
    if(!this.records.length)return;
    let changed=false;
    for(let i=this.records.length-1;i>=0;i--)if(now-this.records[i].start>=PLANT_FRAGMENT_LIFETIME){this.records.splice(i,1);changed=true;}
    if(changed)this.upload();
  }
  private upload(){
    const d=this.dummy,m=this.mesh,col=m.instanceColor!;
    for(let i=0;i<this.records.length;i++){
      const {source:s,rect,seed,start}=this.records[i];
      d.position.set(s.x,s.y,s.z);d.rotation.set(0,s.rotation,0);d.scale.setScalar(s.scale);d.updateMatrix();
      m.setMatrixAt(i,d.matrix);
      col.setXYZ(i,s.frame,s.ice,s.force);this.light.setXY(i,...(s.light??[1,1]));
      this.slice.setXYZW(i,...rect);this.flight.setXYZW(i,start,s.direction,seed,s.groundSink);
    }
    m.count=this.records.length;m.visible=m.count>0;
    m.instanceMatrix.needsUpdate=true;col.needsUpdate=true;this.slice.needsUpdate=true;this.flight.needsUpdate=true;this.light.needsUpdate=true;
  }
  dispose(){this.mesh.removeFromParent();this.mesh.geometry.dispose();this.material.dispose();this.mesh.dispose();this.records.length=0;}
}
export class PlantFracturePool{
  private batches=new Map<string,PlantFragmentBatch>();
  spawn(source:PlantFractureSource,material:THREE.ShaderMaterial,root:THREE.Group,now=simNow()){
    let b=this.batches.get(source.key);
    if(!b){b=new PlantFragmentBatch(source.key,material,root);this.batches.set(source.key,b);}
    return b.spawn(source,now);
  }
  step(now=simNow()){for(const b of this.batches.values())b.step(now);}
  clear(){for(const b of this.batches.values())b.dispose();this.batches.clear();}
}
