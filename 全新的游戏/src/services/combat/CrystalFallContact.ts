// Fictional scene hazard: a descending player contacts a real crystal tip.
// Uses gameplay motion before/after the existing character clamp; no new body,
// duplicate physics simulation, camera dependency or generic fall damage.
import type {CharacterBase} from '../../entity/CharacterBase';
import type {ChunkManager} from '../map/ChunkManager';
import {shapeExtents} from '../physics/Collision';
import {applyDamage} from './DamagePipeline';
export const CRYSTAL_FALL=Object.freeze({minimumDrop:1,baseDamage:8,damagePerExtraMeter:4,maxDamage:35});
export class CrystalFallContact{
  private readonly from={x:0,y:0,z:0};
  private valid=false;
  private peak=-Infinity;
  private hit=false;
  reset(){this.valid=false;this.peak=-Infinity;this.hit=false;}
  beginFrame(p:CharacterBase){
    if(p.dead||p.hp<=0||p.isClimbing){this.reset();return;}
    const v=p.position;
    this.from.x=v.x;this.from.y=v.y;this.from.z=v.z;
    this.peak=Math.max(this.peak,v.y);this.valid=true;
  }
  finishFrame(p:CharacterBase,dt:number,chunks:Pick<ChunkManager,'queryCrystalFallTip'>):number{
    if(!this.valid||p.dead||p.hp<=0||p.isClimbing||!Number.isFinite(dt)||dt<=0){this.reset();return 0;}
    this.valid=false;const to=p.position,from=this.from,dy=from.y-to.y;
    // Skip respawns/teleports rather than interpreting them as impacts.
    if(Math.hypot(to.x-from.x,to.z-from.z)>Math.max(8,90*dt)||dy>Math.max(2,30*dt+.9)){this.reset();return 0;}
    if(dy<=.001){this.peak=to.y;this.hit=false;return 0;}
    if(this.hit||this.peak-to.y<CRYSTAL_FALL.minimumDrop)return 0;
    const vol=p.collisionVolume,ext=vol?shapeExtents(vol.shape):null;
    const radius=Math.max(.2,ext?.hx??.28,ext?.hz??.15)+.06;
    const tip=chunks.queryCrystalFallTip(from,to,radius,this.peak,CRYSTAL_FALL.minimumDrop);
    if(!tip)return 0;
    this.hit=true;
    const amount=Math.min(CRYSTAL_FALL.maxDamage,Math.round(CRYSTAL_FALL.baseDamage+(this.peak-tip.y-CRYSTAL_FALL.minimumDrop)*CRYSTAL_FALL.damagePerExtraMeter));
    return applyDamage(amount,null,p,{type:'crystal_fall',ignoreDefense:true,hitPoint:tip}).final;
  }
}
