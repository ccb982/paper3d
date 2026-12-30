import * as THREE from 'three';
import { winter,squall } from './BlizzardWeather';
import type { SkyGradient,SunSample } from './SunCycle';

/** Temporary atmospheric optics. Never change solar time, battle progress or moon phase. */
export class ImpactHaze {
  strength=0;
  private readonly light={} as SunSample;
  private readonly gradient={} as SkyGradient;
  private readonly a=new THREE.Color();
  private readonly b=new THREE.Color();
  private blend(color:number,to:number,t:number){
    return this.a.setHex(color).lerp(this.b.setHex(to),t).getHex();
  }

  sun(raw:SunSample):SunSample {
    const a=this.strength,wind=Math.max(winter.value.x,squall.value.y*.83);
    if(!a&&!wind)return raw;
    const s=this.light;
    s.dir=raw.dir;
    s.hour=raw.hour;
    if(wind){
      s.color=this.blend(raw.color,0xb6d9ff,wind);
      s.intensityScale=raw.intensityScale*(1-.67*wind);
      s.daylight=raw.daylight*(1-.20*wind);
      return s;
    }
    s.color=this.blend(raw.color,0xff9863,a*.72);
    s.intensityScale=raw.intensityScale*(1-.87*a);
    s.daylight=raw.daylight*(1-.76*a);
    return s;
  }

  sky(raw:SkyGradient,daylight:number):SkyGradient {
    const wind=Math.max(winter.value.x,squall.value.y*.83);
    if(!this.strength&&!wind)return raw;
    const s=this.gradient;
    if(wind){
      s.horizon=this.blend(raw.horizon,this.blend(0x283a55,0x93b2ca,daylight),wind);
      s.zenith=this.blend(raw.zenith,this.blend(0x172438,0x354b65,daylight),wind);
      s.ground=this.blend(raw.ground,s.horizon,wind);
      return s;
    }
    s.horizon=this.blend(raw.horizon,this.blend(0x221e23,0x99644b,daylight),this.strength);
    s.zenith=this.blend(raw.zenith,0x1c1b21,this.strength);
    s.ground=this.blend(raw.ground,0x2e2523,this.strength);
    return s;
  }
}
