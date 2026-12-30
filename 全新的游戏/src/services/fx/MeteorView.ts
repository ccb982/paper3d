import * as THREE from 'three';
import { MOBILE_RUNTIME } from '../../platform/RuntimeBudget';
import { METEOR, meteorPosition, ashDensity, type MeteorStrike, type DisasterDirector } from '../../systems/world/DisasterDirector';
import type {Visibility} from '../visibility';
import type {FxRuntime,FxStudioHandle} from '../../fx';
import {cloudMaterialUniforms,CLOUD_DENSITY_GLSL} from './cloudNoise';
import {MeteorShock} from './MeteorShock';
import {PoisonFogField} from './PoisonFogField';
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

function nearbyRock(){
  const geo=new THREE.IcosahedronGeometry(1,MOBILE_RUNTIME?2:5);
  const p=geo.attributes.position;
  for(let i=0;i<p.count;i++){
    const x=p.getX(i),y=p.getY(i),z=p.getZ(i);
    const r=1+.13*Math.sin(6*x+3*y)*Math.sin(7*z-2*x)+.065*Math.sin(15*(y+z));
    p.setXYZ(i,x*r,y*r*.9,z*r);
  }
  geo.computeVertexNormals();
  return new THREE.Mesh(geo,new THREE.ShaderMaterial({
    uniforms:{...cloudMaterialUniforms},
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
      uniform sampler2D uCloudCur,uCloudPrev;
      uniform float uCloudMix;
      uniform bool uHasDynamicCloud;
      ${CLOUD_DENSITY_GLSL}
      varying vec3 vPos;
      varying vec3 vNormalWorld;
      varying vec3 vEye;
      void main(){
        vec3 n=normalize(vNormalWorld);
        vec2 uv=vPos.xy*.44+vPos.z*.21;
        float grain=uHasDynamicCloud?sharedCloudDensity(uCloudCur,uCloudPrev,uCloudMix,uv):.5;
        float detail=uHasDynamicCloud?sharedCloudDensity(uCloudCur,uCloudPrev,uCloudMix,uv*2.3+.17):.5;
        float crack=1.-smoothstep(.025,.13,abs(.65*grain+.35*detail-.49));
        float rim=pow(1.-clamp(dot(n,normalize(vEye)),0.,1.),2.);
        vec3 stone=vec3(.085,.039,.031)*(.35+detail+.6*max(n.y,0.));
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
  private readonly entries=new Map<number,FxStudioHandle>();
  private readonly plumes=new Map<number,FxStudioHandle>();
  private readonly impacts=new Map<number,FxStudioHandle>();
  private readonly seenImpacts=new Set<number>();
  private readonly poison:PoisonFogField;
  get studioLeaseCount(){return this.poison.count+[...this.entries.values(),...this.plumes.values(),...this.impacts.values()].filter(h=>h.active).length;}
  private root=new THREE.Group();
  private readonly ash=ashFall();
  // Flight plus 3.2s of falling ejecta can span three of the director's slots.
  private readonly shocks=Array.from({length:3},()=>new MeteorShock(this.root));
  // A three-second cadence and 4.2 s of flight require at most two simultaneous bodies.
  private slots=Array.from({length:2},()=>({low:distantRock(),high:nearbyRock()}));
  private rings=new Map<number,ReturnType<typeof warningRing>>();
  private point=new THREE.Vector3();
  private dir=new THREE.Vector3();
  constructor(scene:THREE.Scene,private ground:(x:number,z:number)=>number,private fx:FxRuntime|null,fogGround=ground){
    this.root.name='disaster:meteor';this.poison=new PoisonFogField(fx,fogGround);
    for(const {low,high} of this.slots){
      low.name='meteor:far';
      high.name='meteor:near';
      low.visible=high.visible=false;
      this.root.add(low,high);
    }
    this.root.add(this.ash);
    scene.add(this.root);
  }
  update(d:DisasterDirector,vis:Visibility,covered=false){
    this.root.visible=true;this.poison.update(d.strikes,d.age,vis,covered);
    updateImpactLights(d,vis);
    for(const shock of this.shocks)shock.hide();
    const ash=ashDensity(d.smokeAge);
    this.ash.visible=!covered&&ash>.005;
    this.ash.material.uniforms.uAsh.value.set(ash,d.smokeAge);
    const entryActive=new Set<number>(),plumeActive=new Set<number>();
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
        const t=-left;
        // Actual world strike time advances independently of rendering. Skip an
        // already expired flash, and retain authored timing after a long frame.
        if(!this.seenImpacts.has(i)){
          this.seenImpacts.add(i);
          if(t<2.73){
            const h=this.fx?.spawn({kind:'studio',groupId:'disaster-meteor-impact',x:s.x,y:s.y+s.radius*.27,z:s.z,scale:s.radius*2.55,seed:i+181,elapsed:t,quality:MOBILE_RUNTIME?'mobile':undefined});
            if(h?.active)this.impacts.set(i,h);
          }
        }
        const flash=this.impacts.get(i);
        if(flash&&t>=2.73){flash.dispose();this.impacts.delete(i);}
        if(t<METEOR.poisonSeconds){
          const fade=(1-THREE.MathUtils.smoothstep(t,84,METEOR.poisonSeconds))*THREE.MathUtils.smoothstep(t,0,3.5);
          // The rising black column is separate from the spatial purple field.
          if(t>=3&&(!MOBILE_RUNTIME||dist<=METEOR_NEAR)&&fade>.002){
            const dt=Math.min(24,t);
            plumeActive.add(i);
            this.sustain(this.plumes,i,'disaster-meteor-plume',s.x+dt*.46,s.y+Math.min(20,dt*1.02),s.z-dt*.15,s.radius*1.6,fade*.68,t,i*9+54);
          }
          if(t<3.2&&dist<192&&vis.intersectsSphere(s.x+8,s.y+46,s.z,85)){
            const detail=1-THREE.MathUtils.smoothstep(dist,METEOR_NEAR*.82,METEOR_NEAR);
            if(detail>.001)shock.impact(s,t,detail);
          }
        }
        continue;
      }
      if(left>METEOR.flight)continue;
      meteorPosition(s,left,this.point);
      const {x,y,z}=this.point;
      const u=left/METEOR.flight;
      const light=(1-u)*.79*(1-THREE.MathUtils.smoothstep(dist,42,140));
      if(light>bolideLight.value.w)bolideLight.value.set(x,y,z,light);
      this.dir.set(s.dx,s.rise*(1.22-.44*u),s.dz).normalize();
      const radius=s.radius*.24;
      const close=near&&vis.distance(x,z)<METEOR_NEAR;
      if(close){
        entryActive.add(i);
        const e=vis.viewMatrix.elements,dx=this.dir.x*e[0]+this.dir.y*e[4]+this.dir.z*e[8],dy=this.dir.x*e[1]+this.dir.y*e[5]+this.dir.z*e[9];
        const angle=Math.atan2(-dx,dy)*180/Math.PI;
        this.sustain(this.entries,i,'disaster-meteor-entry',x,y,z,radius*3.4,.95,METEOR.flight-left,i+223,angle);
      }
      // Only the solid bolide/ballistic geometry needs this local frustum decision.
      // The authored effect lease is left to FxRuntime's visibility and budget.
      if(!vis.intersectsSphere(x,y,z,48))continue;
      shock.fly(this.point,this.dir,radius,left,close);
      const slot=this.slots[i%this.slots.length];
      const body=close?slot.high:slot.low;
      body.visible=true;
      body.scale.setScalar(radius);
      body.position.copy(this.point);
      if(close){
        body.rotation.set(d.age*1.76,i+d.age*1.2,d.age*.48);
      }else body.quaternion.setFromUnitVectors(UP,this.dir);
    }
    for(const [k,h] of this.entries)if(!entryActive.has(k)){h.dispose();this.entries.delete(k);}
    for(const [k,h] of this.plumes)if(!plumeActive.has(k)){h.dispose();this.plumes.delete(k);}
    for(const [k,h] of this.impacts)if(!h.active)this.impacts.delete(k);
  }
  private sustain(map:Map<number,FxStudioHandle>,key:number,groupId:string,x:number,y:number,z:number,scale:number,strength:number,elapsed:number,seed:number,angle=0,verticalRatio=1,worldExtent=0){
    let h=map.get(key);
    if(!h?.active){h=this.fx?.spawn({kind:'studio',groupId,x,y,z,scale,space:groupId==='disaster-meteor-plume'||groupId==='disaster-meteor-poison'?'upright':'billboard',sustain:true,elapsed,seed,angle,quality:MOBILE_RUNTIME?'mobile':undefined});if(h?.active)map.set(key,h);}
    if(h?.active){h.setPosition(x,y,z);h.setScale?.(scale,verticalRatio,worldExtent);h.setAngle?.(angle);h.setStrength(strength);}
  }
  hide(){this.root.visible=false;this.poison.clear();updateImpactLights();for(const m of [this.entries,this.plumes,this.impacts]){for(const h of m.values())h.dispose();m.clear();}}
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
  }
}
