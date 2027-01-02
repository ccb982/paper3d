import * as THREE from 'three';
import type { EntityBase } from '../../entity/EntityBase';
import type { ShipEntity } from '../../entity/ShipEntity';
import { SHIP_HULL_SEGMENTS } from '../../entity/ship/hullShape';
import { MOBILE_RUNTIME } from '../../platform/RuntimeBudget';
import type { SwarmSystem } from '../../systems/swarm/SwarmSystem';
import type { blizzardAt, ColdState } from '../../systems/world/Blizzard';
import {BlowingSnow,iceRim} from './BlowingSnow';
import type {FxRuntime} from '../../fx';
import {hash2} from '../map/TerrainNoise';
import type {RasterMap} from '../map/RasterMap';
import type {PlantEnvironment} from '../map/decor/PlantEnvironment';
import { winter, winterRange, winterSky, squall } from '../render/BlizzardWeather';
import type { Visibility } from '../visibility';

/** Two world-space volumes re-centred in the vertex shader. No per-flake CPU updates. */
export function createBlizzardSnow(){
  const count=MOBILE_RUNTIME?2700:8500;
  const g=new THREE.BufferGeometry(),pos=new Float32Array(count*3);
  for(let i=0;i<pos.length;i++)pos[i]=hash2(i,5,317);
  g.setAttribute('position',new THREE.BufferAttribute(pos,3));
  const material=new THREE.ShaderMaterial({
    transparent:true,depthWrite:false,uniforms:{uSquall:squall},
    vertexShader:`
      uniform vec4 uSquall;
      varying vec2 axis;
      varying float alpha;
      varying float width;
      void main(){
        float t=uSquall.x, k=fract(position.x*39.8+position.y*87.3);
        float r=mix(9.,24.,step(.48,k));
        float phase=position.z*61.;
        float fine=step(.32,position.z);
        vec3 wind=vec3(10.+10.*position.z,-(2.4+3.*position.y),4.1+4.1*position.z);
        vec3 p=position*2.*r+wind*t;
        p+=vec3(2.8*sin(t*1.6+phase),1.3*cos(phase+t*2.),2.*sin(t*.86+phase));
        p=mod(p-cameraPosition+r,2.*r)-r;
        vec3 eye=mat3(viewMatrix)*p;
        float dist=length(eye);
        float wave=.5+.5*cos(dot(p.xz+cameraPosition.xz,vec2(.37,.16))-t*5.);
        alpha=uSquall.z*(.45+.51*k)*(.56+.58*wave+.28*uSquall.w);
        alpha*=smoothstep(.55,2.1,dist)*(1.-smoothstep(.75*r,r,dist));
        vec2 flow=(mat3(viewMatrix)*wind).xy;
        axis=normalize(flow+vec2(.001,0.));
        float speed=clamp(length(flow)/16.,0.,1.);
        width=mix(.71,.13,sqrt(speed))+.055*position.x-.06*fine;
        gl_Position=projectionMatrix*vec4(eye,1.);
        gl_PointSize=clamp((45.+185.*position.y)*mix(1.,.79,fine)*(.48+1.04*speed+.29*uSquall.w)/max(1.,-eye.z),1.5,43.);
      }`,
    fragmentShader:`
      varying vec2 axis;
      varying float alpha;
      varying float width;
      void main(){
        vec2 uv=(gl_PointCoord-vec2(.5))*vec2(2.,-2.);
        float a=dot(axis,uv);
        float b=dot(vec2(-axis.y,axis.x),uv)/max(.08,width);
        float opacity=alpha*(1.-smoothstep(.04,1.,a*a+b*b));
        gl_FragColor=vec4(.88,.96,1.,opacity);
      }`,
  });
  const points=new THREE.Points(g,material);
  points.frustumCulled=false;
  points.renderOrder=9;
  return points;
}

/** Six irregular facets, a broad base and a slanted tip. The same mesh makes hanging icicles. */
function iceField(){
  const vertices:number[]=[];
  const point=(i:number,upper:boolean)=>{
    const a=i*Math.PI/3+(upper?.24:0),r=upper?.84:1;
    return [Math.cos(a)*r,upper?.71+.1*Math.sin(a):0,Math.sin(a)*r];
  };
  for(let i=0;i<6;i++){
    const a=point(i,false),b=point(i+1,false),c=point(i,true),d=point(i+1,true);
    vertices.push(...a,...c,...b,...c,...d,...b,...c,.19,1,-.1,...d);
  }
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));
  g.computeVertexNormals();
  const m=new THREE.ShaderMaterial({
    transparent:true,depthWrite:false,
    vertexShader:`
      varying vec4 tint;
      void main(){
        vec4 eye=modelViewMatrix*instanceMatrix*vec4(position,1.);
        vec3 n=normalize(normalMatrix*mat3(instanceMatrix)*normal);
        float rim=pow(1.-abs(dot(n,normalize(eye.xyz))),2.);
        float facet=.5+.5*dot(n,normalize(vec3(-.54,.79,.34)));
        float white=clamp(.32*facet+rim*.58+position.y*.56,0.,1.);
        float opacity=(.23+.43*rim+.28*position.y)*(1.-smoothstep(26.,56.,-eye.z));
        tint=vec4(mix(vec3(.03,.36,.69),vec3(.90,1.,1.),white),opacity);
        gl_Position=projectionMatrix*eye;
      }`,
    fragmentShader:`
      varying vec4 tint;
      void main(){
        gl_FragColor=tint;
        #include <colorspace_fragment>
      }`,
  });
  const mesh=new THREE.InstancedMesh(g,m,MOBILE_RUNTIME?400:1250);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled=false;
  mesh.renderOrder=6;
  mesh.count=0;
  return mesh;
}

export class BlizzardView {
  private readonly snow=createBlizzardSnow();
  private readonly drifts:BlowingSnow;
  private readonly ice=iceField();
  private readonly dummy=new THREE.Object3D();
  private readonly fog?:THREE.Fog;
  private readonly near:number;
  private readonly far:number;
  private readonly meter=document.createElement('div');
  private readonly bar=document.createElement('div');
  private readonly label=document.createElement('span');
  private readonly frost=document.createElement('div');
  constructor(scene:THREE.Scene,private map:RasterMap,private plants:PlantEnvironment,fx:FxRuntime|null){
    this.drifts=new BlowingSnow(fx);
    this.fog=scene.fog instanceof THREE.Fog?scene.fog:undefined;
    this.near=this.fog?.near??80;
    this.far=this.fog?.far??200;
    this.meter.className='blizzard-meter';
    this.meter.style.cssText='position:fixed;top:16%;left:50%;transform:translateX(-50%);pointer-events:none;z-index:28;min-width:130px;padding:6px 14px 8px;border:1px solid #bceaff85;background:linear-gradient(100deg,#0b223ccf,#183b5fc7);color:#e6fbff;text-align:center;font:bold 13px/1.32 system-ui;letter-spacing:1.5px;clip-path:polygon(7px 0,100% 0,100% calc(100% - 7px),calc(100% - 7px) 100%,0 100%,0 7px)';
    this.bar.style.cssText='position:absolute;left:0;right:0;height:3px;bottom:0;background:#80e6ff;transform-origin:left;box-shadow:0 0 8px #74dbff';
    this.frost.className='blizzard-frost';
    this.frost.style.cssText='position:fixed;inset:0;pointer-events:none;z-index:20;background:radial-gradient(ellipse at center,transparent 54%,#80ceff31 78%,#bcf7ffba 100%)';
    this.frost.append(iceRim());
    this.meter.append(this.label,this.bar);
    document.body.append(this.frost,this.meter);
    this.ice.visible=this.snow.visible=false;
    this.frost.hidden=this.meter.hidden=true;
    scene.add(this.ice,this.snow);
  }
  private shard(x:number,y:number,z:number,r:number,h:number,yaw:number,lean:number){
    if(this.ice.count>=this.ice.instanceMatrix.count)return;
    const d=this.dummy;
    d.position.set(x,y,z);
    d.rotation.set(0,yaw,lean,'YXZ');
    d.scale.set(r,h,r);
    d.updateMatrix();
    this.ice.setMatrixAt(this.ice.count++,d.matrix);
  }
  private coat(vis:Visibility|null,c:ColdState,x:number,y:number,z:number,h:number,r:number){
    if(c.exposure<.38||vis&&(vis.distance(x,z)>54||!vis.intersectsSphere(x,y+h,z,h+r)))return;
    const strength=c.frozen?1:Math.min(.74,(c.exposure-.38)*1.15);
    if(c.frozen)this.shard(x,y-.05,z,r*.88,h*2.6,.33,.035);
    for(let j=0;j<4;j++){
      const a=j*1.57+.42;
      this.shard(x+Math.sin(a)*r*.52,y-.04,z+Math.cos(a)*r*.52,
        r*.46*strength,h*(.72+.31*j)*strength,a-1.57,-.32);
    }
  }
  private hull(ship:ShipEntity,snow:number){
    const h=ship.headingValue,cs=Math.cos(h),sn=Math.sin(h),p=ship.position;
    for(const s of SHIP_HULL_SEGMENTS){
      const n=Math.ceil(s.hz*2.4);
      for(let i=0;i<n*2;i++){
        const sign=i%2===0?1:-1,dx=sign*s.hw,dz=s.cz+s.hz*((2*Math.floor(i/2)+1)/n-1);
        const l=.64+.43*Math.cos(i*2.32+dz);
        this.shard(p.x+cs*dx+sn*dz,p.y+s.cy+.46,p.z+cs*dz-sn*dx,
          snow*(.19+.16*l),snow*(1.+1.55*l),h,Math.PI+.10*sign);
      }
    }
  }
  private hud(c:ColdState|undefined,wind:number){
    this.meter.hidden=!c||(!c.exposure&&wind<.25);
    this.frost.hidden=!c||c.exposure<.18;
    if(!c)return;
    const caption=c.frozen?'❄ 冰封 '+c.remaining.toFixed(1)+' 秒 · '+c.freezeCount+' 层':c.sheltered?'❄ 回暖中 · '+c.freezeCount+' 层':'❄ 寒气 '+Math.floor(c.exposure*100)+'% · 减速 '+Math.round((1-c.speed)*100)+'% · '+c.freezeCount+' 层';
    if(this.label.textContent!==caption){
      this.label.textContent=caption;
      this.bar.style.transform='scaleX('+c.exposure+')';
      this.frost.style.opacity=String(c.frozen?1:c.exposure*.63);
    }
  }
  update(age:number,weather:ReturnType<typeof blizzardAt>,underRoof:boolean,vis:Visibility|null,
    player:EntityBase,ship:ShipEntity,actors:Set<EntityBase>,swarm:SwarmSystem){
    const {wind,snow,ice}=weather;
    this.drifts.update(age,wind,vis,this.map,underRoof);
    winter.value.set(wind,snow,ice);
    if(this.fog){
      const cover=1-(1-wind)**1.7;
      this.fog.near=this.near+(7-this.near)*cover;
      this.fog.far=this.far+(48-16*squall.value.w-this.far)*cover;
      winterRange.value.set(this.fog.near,this.fog.far);
      winterSky.value.copy(this.fog.color).convertLinearToSRGB();
    }
    this.snow.visible=squall.value.z>.001&&!underRoof;
    this.ice.count=0;
    if(player.cold)this.coat(vis,player.cold,player.position.x,player.position.y,player.position.z,player.visBodyH,player.visRadius);
    for(const e of actors){
      if(!e.cold||e===player||e.dead||e.tierStashed)continue;
      this.coat(vis,e.cold,e.position.x,e.position.y,e.position.z,e.visBodyH,e.visRadius);
    }
    const p=swarm.pool;
    for(let i=0;i<p.count;i++){
      const c=swarm.coldByUid?.get(p.swarmUid[i]);
      if(c&&p.hp[i]>0)this.coat(vis,c,p.x[i],p.y[i],p.z[i],.89,.84);
    }
    if(snow>.1&&(!vis||vis.distance(ship.position.x,ship.position.z)<60))this.hull(ship,snow);
    if(vis&&ice>.78)this.plants.frozen(vis.camX,vis.camZ,32,p=>{
      if(!vis.intersectsSphere(p.x,p.y+p.h*.5,p.z,p.h))return;
      const growth=THREE.MathUtils.smoothstep(ice,.78,1);
      const tree=p.key==='young_tree';
      for(let i=0;i<(tree?7:3);i++){
        const a=i*2.4+p.x,z=Math.sin(a)*p.h,x=Math.cos(a)*p.h;
        const h=p.h*(.18+.14*hash2(p.index,i,75))*growth;
        if(tree)this.shard(p.x+.09*p.h+x*.14,p.y+.54*p.h,p.z+.04*p.h+z*.14,h*.095,h,a,Math.PI+.045);
        else this.shard(p.x+x*.14,p.y-.04,p.z+z*.14,h*.21,h*1.24,a,-.37);
      }
    });
    this.ice.visible=this.ice.count>0;
    if(this.ice.visible)this.ice.instanceMatrix.needsUpdate=true;
    this.hud(player.cold,wind);
  }
  hide(){
    this.drifts.hide();
    winter.value.set(0,0,0);
    winterRange.value.set(this.near,this.far);
    this.meter.hidden=this.frost.hidden=true;
    this.snow.visible=this.ice.visible=false;
    if(this.fog){this.fog.near=this.near;this.fog.far=this.far;}
  }
  dispose(){
    this.drifts.dispose();
    this.meter.remove();this.frost.remove();
    this.snow.removeFromParent();this.ice.removeFromParent();
    this.snow.geometry.dispose();this.snow.material.dispose();
    this.ice.geometry.dispose();this.ice.material.dispose();this.ice.dispose();
  }
}
