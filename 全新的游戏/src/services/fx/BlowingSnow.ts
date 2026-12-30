import * as THREE from 'three';
import {MOBILE_RUNTIME} from '../../platform/RuntimeBudget';
import {hash2} from '../map/TerrainNoise';
import type {RasterMap} from '../map/RasterMap';
import {squall} from '../render/BlizzardWeather';
import type {Visibility} from '../visibility';
import type {FxRuntime,FxStudioHandle} from '../../fx';

const COUNT=MOBILE_RUNTIME?3:6;
const smooth=THREE.MathUtils.smoothstep;
/** Camera-local weather is just a handful of world emission anchors. Studio
 * owns the actual snow-mist single-body animation, cloud density and LOD. */
export class BlowingSnow{
  private readonly leases=new Map<number,FxStudioHandle>();
  private stamp=-1;
  get visible(){return [...this.leases.values()].some(h=>h.active);}
  constructor(private fx:FxRuntime|null){}
  update(age:number,wind:number,vis:Visibility|null,map:RasterMap,covered:boolean){
    const lead=smooth(age,0,12)*(1-smooth(age,12,32));
    const pulse=wind*smooth(.5+.33*Math.sin(age*.86-1.2)+.17*Math.sin(age*1.91),.39,.94);
    const pressure=Math.min(1,wind*(.82+.34*pulse)+.38*lead);
    squall.value.set(age,Math.min(1,.72*lead+1.14*wind),pressure,pulse);
    if(covered||!vis||squall.value.y<=.002){this.clearLeases();return;}
    if(age-this.stamp<.13){for(const [i,h] of this.leases)h.setStrength(i%2?Math.min(1,wind+.35*lead):pressure);return;}
    this.stamp=age;
    for(let i=0;i<COUNT;i++){
      const high=i%2===1,k=(.618034*i+.123)%1,side=high?64:44;
      const travel=age*(7+3*k),wrap=(n:number,c:number)=>n-side*Math.floor((n-c)/side+.5);
      const x=wrap(hash2(i,12,7)*side+travel*.925,vis.camX);
      const z=wrap(hash2(i,7,45)*side+travel*.38,vis.camZ);
      const y=high?vis.camY+hash2(i,9,4)*5+1.5:map.surfaceHeightAtFor(x,z,Infinity)+.7+k*.5;
      let h=this.leases.get(i);
      if(!Number.isFinite(y)||map.underRoof(x,y,z)){h?.dispose();this.leases.delete(i);continue;}
      if(!h?.active){h=this.fx?.spawn({kind:'studio',groupId:'disaster-blizzard-drift',x,y,z,scale:high?10:7.5,sustain:true,space:'upright',seed:i+417,elapsed:age,quality:MOBILE_RUNTIME?'mobile':undefined});if(h?.active)this.leases.set(i,h);}
      if(h?.active){h.setPosition(x,y,z);h.setStrength(high?Math.min(1,wind+.35*lead):pressure);}
    }
  }
  private clearLeases(){for(const h of this.leases.values())h.dispose();this.leases.clear();this.stamp=-1;}
  hide(){this.clearLeases();squall.value.set(0,0,0,0);}
  dispose(){this.hide();}
}

/** A deterministic branching frost mask drawn once, exposed only by accumulated
 * cold. The transparent centre leaves aim and warnings unobstructed. */
export function iceRim(){
  const canvas=document.createElement('canvas');
  const w=canvas.width=MOBILE_RUNTIME?768:1440,h=canvas.height=w*.625;
  const c=canvas.getContext('2d');
  if(!c)return canvas;
  c.scale(w/1440,h/900);
  let seed=0;
  const rand=()=>hash2(seed++,7,149);
  const branch=(x:number,y:number,a:number,length:number,depth:number):void=>{
    const dx=Math.cos(a)*length,dy=Math.sin(a)*length;
    c.beginPath();c.moveTo(x,y);
    c.lineTo(x+dx*.35+dy*.024,y+dy*.35-dx*.024);c.lineTo(x+dx,y+dy);
    c.lineTo(x+dx*.35-dy*.012,y+dy*.35+dx*.012);
    c.closePath();
    c.fillStyle='rgba(221,248,255,'+(.16+.46*rand())+')';c.fill();
    if(!depth)return;
    for(let i=1;i<=6;i++){
      const u=.1+i*.11;
      for(const sign of [-1,1])branch(x+dx*u,y+dy*u,a+sign*(.84+.25*rand()),length*(.58-.4*u)*(.62+.46*rand()),depth-1);
    }
  }
  const count=MOBILE_RUNTIME?40:76;
  for(let i=0;i<count;i++){
    const side=i%4,u=rand();
    const len=(42+108*rand())*(.65+Math.pow(Math.abs(2*u-1),3));
    branch(side<2?1440*side:1440*u,side<2?900*u:(side-2)*900,[0,Math.PI,1.57,-1.57][side]+rand()-.5,len,2);
  }
  canvas.style.cssText='position:absolute;inset:0;width:100%;height:100%;opacity:.86';
  return canvas;
}
