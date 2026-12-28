// Same-day mud transfer marks on the hard floor. The soil's own plastic deformation
// is still the footprint when standing on a planter. One bounded instanced draw;
// no per-step mesh, texture, collider or shader compilation.
import * as THREE from 'three';

export interface MudFootprintMark {
  x:number; y:number; z:number;
  angle:number; opacity:number; side:number; wetness:number;
}
export interface MudFootprintSnapshot {
  version:1; mud:number; nextSide:number; marks:MudFootprintMark[];
}
const MAX_MARKS=1024;
const STRIDE=.62;
const SATURATION_RATE=.30; // M(t)=1-(1-M0) exp(-k*t)
const TRANSFER=.0042;      // per physical floor step; a saturated shoe reaches the engine room
const WATER_WASH=.007;
const FLOOR_OFFSET=.008;
const clamp=(n:number,a=0,b=1)=>Math.max(a,Math.min(b,n));

function material():THREE.ShaderMaterial {
  const m=new THREE.ShaderMaterial({
    transparent:true,depthTest:true,depthWrite:false,side:THREE.FrontSide,toneMapped:false,
    polygonOffset:false,
    vertexShader:`
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec3 aMudPrint;
varying vec2 vPrintUv;
varying vec3 vMudPrint;
void main(){
  vPrintUv=uv;
  vMudPrint=aMudPrint;
  gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.0);
  #include <logdepthbuf_vertex>
}`,
    fragmentShader:`
#include <logdepthbuf_pars_fragment>
varying vec2 vPrintUv;
varying vec3 vMudPrint;
// Slightly ragged boot impression: heel, arch and forefoot with uneven tread transfer.
float hash(vec2 x){return fract(sin(dot(x,vec2(127.1,311.7)))*43758.5453);}
float noise(vec2 p){
  vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1)),f.x),f.y);
}
float ell(vec2 p,vec2 c,vec2 s){return length((p-c)/s)-1.;}
void main(){
  #include <logdepthbuf_fragment>
  vec2 p=(vPrintUv-.5)*2.;
  p.x*=vMudPrint.y;
  float heel=ell(p,vec2(.055,-.56),vec2(.51,.35));
  float arch=ell(p,vec2(.10,-.14),vec2(.42,.42));
  float toe=ell(p,vec2(-.07,.40),vec2(.65,.51));
  float edge=min(min(heel,arch),toe);
  float n=noise(p*15.+vec2(vMudPrint.z*27.,0.));
  edge+=(n-.5)*.14+(noise(p*37.)-.5)*.045;
  float sole=1.-smoothstep(-.045,.025,edge);
  float groove=1.-.40*smoothstep(.78,.98,cos(p.y*33.+abs(p.x)*6.));
  float transferPatch=.66+.34*noise(p*7.+vec2(2.7,3.1));
  float alpha=sole*groove*transferPatch*vMudPrint.x;
  if(alpha<.018)discard;
  vec3 earthy=mix(vec3(.118,.057,.023),vec3(.073,.032,.011),clamp(vMudPrint.z,0.,1.));
  earthy*=.84+.28*n;
  gl_FragColor=vec4(earthy,alpha);
  #include <colorspace_fragment>
}`
  });
  m.name='BaseMudFootprint';
  return m;
}

export class MudFootprints {
  readonly mesh:THREE.InstancedMesh;
  private readonly attr:THREE.InstancedBufferAttribute;
  private readonly values=new Float32Array(MAX_MARKS*3);
  private readonly marks:Array<MudFootprintMark|undefined>=new Array(MAX_MARKS);
  private readonly scratch=new THREE.Object3D();
  private cursor=0;
  private _count=0;
  private load=0;
  private side=-1;
  private lastX=NaN;
  private lastZ=NaN;
  private lastGrounded=false;
  private lastMud=false;
  private stride=0;
  private heading=0;
  private _dirty=false;
  constructor(parent:THREE.Group,snapshot?:MudFootprintSnapshot){
    const geometry=new THREE.PlaneGeometry(.39,.57);
    geometry.rotateX(-Math.PI*.5);
    this.attr=new THREE.InstancedBufferAttribute(this.values,3).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aMudPrint',this.attr);
    this.mesh=new THREE.InstancedMesh(geometry,material(),MAX_MARKS);
    this.mesh.name='base-mud-footprints';
    this.mesh.userData.noSolid=true;
    this.mesh.count=0;
    this.mesh.frustumCulled=false;
    this.mesh.renderOrder=8; // after depth-writing cutouts, before the actual shallow-water surface
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    parent.add(this.mesh);
    if(snapshot?.version===1){
      this.load=Number.isFinite(snapshot.mud)?clamp(snapshot.mud):0;
      this.side=snapshot.nextSide===1?1:-1;
      if(Array.isArray(snapshot.marks))for(const m of snapshot.marks.slice(-MAX_MARKS)){
        if(!m||![m.x,m.y,m.z,m.angle,m.opacity,m.wetness].every(Number.isFinite))continue;
        this.add({x:m.x,y:m.y,z:m.z,angle:m.angle,opacity:clamp(m.opacity),side:m.side===1?1:-1,wetness:clamp(m.wetness)});
      }
    }
    this._dirty=false;
  }
  get mudLoad():number{return this.load;}
  get count():number{return this._count;}
  get dirty():boolean{return this._dirty;}

  private add(mark:MudFootprintMark):void{
    const i=this.cursor;
    this.cursor=(this.cursor+1)%MAX_MARKS;
    this._count=Math.min(MAX_MARKS,this._count+1);
    this.marks[i]=mark;
    this.scratch.position.set(mark.x,mark.y,mark.z);
    this.scratch.rotation.set(0,mark.angle,0);
    this.scratch.updateMatrix();
    this.mesh.setMatrixAt(i,this.scratch.matrix);
    this.attr.setXYZ(i,mark.opacity,mark.side,mark.wetness);
    this.mesh.count=this._count;
    this.mesh.instanceMatrix.needsUpdate=true;
    this.attr.needsUpdate=true;
    this._dirty=true;
  }

  private print(x:number,y:number,z:number,waterDepth:number):void{
    if(this.load<.035)return;
    const sidewaysX=-Math.cos(this.heading),sidewaysZ=Math.sin(this.heading);
    // Left/right placement follows the direction actually walked, not the billboard.
    const s=this.side;
    this.side=-s;
    const wetness=clamp(waterDepth*3+.30);
    this.add({x:x+sidewaysX*s*.15,y:y+FLOOR_OFFSET,z:z+sidewaysZ*s*.15,
      angle:this.heading+s*.09,opacity:clamp(Math.pow(this.load,.72)*.91),side:s,wetness});
    this.load*=Math.exp(-TRANSFER*(1+clamp(waterDepth*1.4)));
  }

  /** inMud must be actual soil contact under the grounded foot. Water depth is
   * the real local deck depth in metres; it dilutes slowly, not instant wash.
   * dt is seconds; the stride is distance-based, independent of FPS or stops. */
  update(dt:number,x:number,feetY:number,z:number,grounded:boolean,inMud:boolean,waterDepth:number):void{
    if(![dt,x,feetY,z,waterDepth].every(Number.isFinite)||dt<0)return;
    const oldLoad=this.load;
    const mud=grounded&&inMud;
    if(mud)this.load=1-(1-this.load)*Math.exp(-SATURATION_RATE*dt);
    else if(grounded&&waterDepth>.08){
      // Wet feet retain enough adhered material for a long track; standing
      // in a flood eventually washes the mud, without a hard reset.
      this.load*=Math.exp(-WATER_WASH*clamp(waterDepth/.35)*dt);
    }
    const dx=x-this.lastX,dz=z-this.lastZ,d=Math.hypot(dx,dz);
    // Ignore discontinuities from teleport/load and never interpolate airborne travel.
    if(Number.isFinite(d)&&d>.0001&&d<=3){
      this.heading=Math.atan2(-dx,-dz);
      if(grounded&&!mud){
        if(!this.lastGrounded||this.lastMud){
          this.print(x,feetY,z,waterDepth);
          this.stride=0;
        }else{
          const total=this.stride+d;
          let along=STRIDE-this.stride;
          while(along<=d+1e-6){
            const f=clamp(along/d);
            this.print(this.lastX+dx*f,feetY,this.lastZ+dz*f,waterDepth);
            along+=STRIDE;
          }
          this.stride=Math.max(0,total-Math.floor((total+1e-6)/STRIDE)*STRIDE);
        }
      }else this.stride=0;
    }else if(!grounded||mud||!Number.isFinite(d)||d>3)this.stride=0;
    else if(grounded&&!this.lastGrounded&&!mud)this.print(x,feetY,z,waterDepth);
    this.lastX=x;this.lastZ=z;this.lastGrounded=grounded;this.lastMud=mud;
    if(Math.abs(this.load-oldLoad)>1e-7)this._dirty=true;
  }
  snapshot():MudFootprintSnapshot{
    const ordered:MudFootprintMark[]=[];
    const start=(this.cursor-this._count+MAX_MARKS)%MAX_MARKS;
    for(let n=0;n<this._count;n++){
      const m=this.marks[(start+n)%MAX_MARKS];
      if(m)ordered.push({...m});
    }
    this._dirty=false;
    return {version:1,mud:this.load,nextSide:this.side,marks:ordered};
  }
  dispose():void{
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
  }
}
