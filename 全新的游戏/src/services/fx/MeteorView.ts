import * as THREE from 'three';
import { MOBILE_RUNTIME } from '../../platform/RuntimeBudget';
import { METEOR, meteorPosition, ashDensity, type MeteorStrike, type DisasterDirector } from '../../systems/world/DisasterDirector';
import type {Visibility} from '../visibility';
import { MeteorPlume } from './MeteorPlume';
import {MeteorShock} from './MeteorShock';
import {ashFall} from './AshFall';
import {bolideLight,updateImpactLights} from '../render/MeteorLighting';

/** One low-detail core and its tapered streak packed into a single unlit mesh. */
function distantRock(){
  const source=new THREE.IcosahedronGeometry(1,0);
  const pos=Array.from(source.attributes.position.array), colors:number[]=[];
  source.dispose();
  for(let i=0;i<pos.length;i+=3)colors.push(1,.66+.2*pos[i+1],.14);
  for(let i=0;i<5;i++){
    const a=i*Math.PI*.4,b=(i+1)*Math.PI*.4;
    pos.push(Math.sin(a)*.87,.1,Math.cos(a)*.87,Math.sin(b)*.87,.1,Math.cos(b)*.87,0,9,0);
    colors.push(1,.38,.025,1,.44,.04,.29,.033,.003);
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  geo.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
  return new THREE.Mesh(geo,new THREE.MeshBasicMaterial({vertexColors:true,side:THREE.DoubleSide,fog:false}));
}

function nearbyRock(noise:THREE.Texture){
  const geo=new THREE.IcosahedronGeometry(1,MOBILE_RUNTIME?2:5);
  const p=geo.attributes.position;
  for(let i=0;i<p.count;i++){
    const x=p.getX(i),y=p.getY(i),z=p.getZ(i);
    const r=1+.13*Math.sin(6*x+3*y)*Math.sin(7*z-2*x)+.065*Math.sin(15*(y+z));
    p.setXYZ(i,x*r,y*r*.9,z*r);
  }
  geo.computeVertexNormals();
  return new THREE.Mesh(geo,new THREE.ShaderMaterial({
    uniforms:{uNoise:{value:noise}},
    vertexShader:`
      varying vec3 vPos;
      varying vec3 vNormalWorld;
      varying vec3 vEye;
      void main(){
        vec4 p=modelViewMatrix*vec4(position,1.);
        vNormalWorld=normalMatrix*normal;
        vPos=position;
        vEye=-p.xyz;
        gl_Position=projectionMatrix*p;
      }`,
    fragmentShader:`
      uniform sampler2D uNoise;
      varying vec3 vPos;
      varying vec3 vNormalWorld;
      varying vec3 vEye;
      void main(){
        vec3 n=normalize(vNormalWorld);
        vec3 t=texture2D(uNoise,vPos.xy*.44+vPos.z*.21).rgb;
        float crack=1.-smoothstep(.015,.073,abs(dot(t,vec3(.57,.3,.13))-.49));
        float rim=pow(1.-clamp(dot(n,normalize(vEye)),0.,1.),2.);
        vec3 stone=vec3(.085,.039,.031)*(.35+t.b+.6*max(n.y,0.));
        vec3 lava=vec3(1.6,.16,.006)*crack+vec3(2.4,.73,.09)*rim;
        gl_FragColor=vec4(stone+lava,1.);
        #include <colorspace_fragment>
      }`
  }));
}

/** Project the warning onto the actual landing surface. Built at most once per nearby strike. */
function warningRing(s:MeteorStrike,ground:(x:number,z:number)=>number){
  const v:number[]=[];
  for(let i=0;i<80;i++){
    if(i%10===9)continue;
    for(const [j,d] of [[0,0],[1,0],[1,1],[0,0],[1,1],[0,1]]){
      const angle=(i+j)*Math.PI/40;
      const r=s.radius-d*.48,x=s.x+Math.cos(angle)*r,z=s.z+Math.sin(angle)*r;
      v.push(x,ground(x,z)+.21,z);
    }
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(v,3));
  return new THREE.Mesh(geo,new THREE.MeshBasicMaterial({
    color:0xff5428,transparent:true,depthWrite:false,side:THREE.DoubleSide,fog:false,
  }));
}

const UP=new THREE.Vector3(0,1,0);
export const METEOR_NEAR=MOBILE_RUNTIME?48:METEOR.near;
export class MeteorView {
  readonly plume=new MeteorPlume();
  private root=new THREE.Group();
  private readonly ash=ashFall();
  // Flight plus 3.2s of falling ejecta can span three of the director's slots.
  private readonly shocks=Array.from({length:3},()=>new MeteorShock(this.root,this.plume.noise));
  // A three-second cadence and 4.2 s of flight require at most two simultaneous bodies.
  private slots=Array.from({length:2},()=>({low:distantRock(),high:nearbyRock(this.plume.noise)}));
  private rings=new Map<number,ReturnType<typeof warningRing>>();
  private point=new THREE.Vector3();
  private dir=new THREE.Vector3();
  constructor(scene:THREE.Scene,private ground:(x:number,z:number)=>number){
    this.root.name='disaster:meteor';
    for(const {low,high} of this.slots){
      low.name='meteor:far';
      high.name='meteor:near';
      low.visible=high.visible=false;
      this.root.add(low,high);
    }
    this.root.add(this.plume.mesh,this.ash);
    this.plume.mesh.visible=false;
    scene.add(this.root);
  }
  update(d:DisasterDirector,vis:Visibility,covered=false){
    this.root.visible=true;
    updateImpactLights(d,vis);
    for(const shock of this.shocks)shock.hide();
    const ash=ashDensity(d.smokeAge);
    this.ash.visible=!covered&&ash>.005;
    this.ash.material.uniforms.uAsh.value.set(ash,d.smokeAge);
    const puff=this.plume;
    puff.begin(d.age);
    for(const slot of this.slots)slot.low.visible=slot.high.visible=false;
    for(let i=0;i<d.strikes.length;i++){
      const s=d.strikes[i],left=s.at-d.age;
      const dist=vis.distance(s.x,s.z);
      const near=dist<METEOR_NEAR;
      const shock=this.shocks[i%this.shocks.length];
      let ring=this.rings.get(i);
      if(left>0&&left<=METEOR.warning&&near&&vis.intersectsSphere(s.x,s.y,s.z,s.radius+5)){
        if(!ring){
          ring=warningRing(s,this.ground);this.root.add(ring);this.rings.set(i,ring);
        }
        ring.visible=true;
        ring.material.opacity=.69+.26*Math.cos(left*(left<2?11:6));
      }else if(ring)ring.visible=false;
      if(left<=0){
        if(left>-118&&dist<192&&vis.intersectsSphere(s.x+8,s.y+46,s.z,85)){
          const detail=1-THREE.MathUtils.smoothstep(dist,METEOR_NEAR*.82,METEOR_NEAR);
          const weight=1-THREE.MathUtils.smoothstep(dist,115,192);
          puff.impact(s,-left,weight,detail);
          if(left> -3.2&&detail>.001)shock.impact(s,-left,detail);
        }
        continue;
      }
      if(left>METEOR.flight)continue;
      meteorPosition(s,left,this.point);
      const {x,y,z}=this.point;
      const u=left/METEOR.flight;
      const light=(1-u)*.79*(1-THREE.MathUtils.smoothstep(dist,42,140));
      if(light>bolideLight.value.w)bolideLight.value.set(x,y,z,light);
      if(!vis.intersectsSphere(x,y,z,48))continue;
      this.dir.set(s.dx,s.rise*(1.22-.44*u),s.dz).normalize();
      const radius=s.radius*.24;
      const close=near&&vis.distance(x,z)<METEOR_NEAR;
      shock.fly(this.point,this.dir,radius,left,close);
      const slot=this.slots[i%this.slots.length];
      const body=close?slot.high:slot.low;
      body.visible=true;
      body.scale.setScalar(radius);
      body.position.copy(this.point);
      if(close){
        body.rotation.set(d.age*1.76,i+d.age*1.2,d.age*.48);
        puff.trail(this.point,this.dir,radius);
      }else body.quaternion.setFromUnitVectors(UP,this.dir);
    }
    puff.end();
  }
  hide(){this.root.visible=false;updateImpactLights();}
  dispose(){
    this.hide();
    this.root.removeFromParent();
    for(const shock of this.shocks)shock.dispose();
    this.ash.geometry.dispose();this.ash.material.dispose();
    for(const {low,high} of this.slots){
      low.geometry.dispose();high.geometry.dispose();
      low.material.dispose();high.material.dispose();
    }
    for(const ring of this.rings.values()){ring.geometry.dispose();ring.material.dispose();}
    this.rings.clear();
    this.plume.dispose();
  }
}
