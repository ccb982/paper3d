// Visibility and LOD are evaluated for each release, against the actual camera.
// Bounds conservatively cover the shader-generated motion; CPU lifecycle is independent.
import * as THREE from 'three';
import type {Resolved} from '../../studio-v7/presets';
import {beamLength,isBeamKind,spansBeam} from '../../studio-v7/runtime/beam';
/** Conservative local enclosing sphere; positions/rotations are already in group space. */
export function groupRadius(rows:readonly Resolved[]):number{
  let radius=.01;
  for(const r of rows){
    let extent:number;
    switch(r.kind){
      case 'ring': extent=1.3;break;
      case 'eclipse':extent=Math.SQRT2;break;
      case 'arc':case 'shock-jet':case 'frost':case 'splash':case 'helix':case 'hex-shell':case 'fault':extent=1.55;break;
      case 'chips':case 'petals':case 'bubbles':extent=1.85;break;
      case 'dawn-burst': extent=Math.SQRT2*(.6+.65*r.look.shape);break;
      case 'decal': extent=1.6;break;
      case 'ribbon':extent=2.0;break;
      case 'spark':extent=r.look.particleMotion==='ember'?2.6:2.1;break;
      case 'smoke':extent=Math.max(3.2,(r.look.smokeRise??0)+1.8);break;
      case 'volume-flame':case 'flame':extent=1.7;break;
      case 'magic-core':case 'magic-trail':extent=2.8;break;
      default:extent=isBeamKind(r.kind)?spansBeam(r.kind)?Math.hypot(beamLength(r.look)*.5,.3):.7:3.2;
    }
    radius=Math.max(radius,Math.hypot(r.x,r.y)+r.scale*extent);
  }
  return radius;
}
// Distant-only projected-size hysteresis. The FxFrame near zone bypasses this.
export function wantsFull(pixels:number,wasFull:boolean){
  return pixels>=(wasFull?100:144);
}
