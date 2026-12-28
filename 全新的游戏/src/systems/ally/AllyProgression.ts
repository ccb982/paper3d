/** Fictional game balance: fixed damage by equipment type, ship-local support,
 * and an explicitly unlocked single late-game scaling profile. */
import shipConfig from '../../config/shipTech.json';
import config from '../../config/allyProgression.json';

export interface AllyDamageProfile { damage:number; scaling?:{requires:string;ratio:number} }
export interface AllySupport { radius:number;bonus:number;coreFraction:number }
type Point={x:number;z:number};
const damageProfiles:Readonly<Record<string,AllyDamageProfile>>=config.profiles;
const nodes=new Map(shipConfig.nodes.map(n=>[n.id,n.effect]));
export function allyDamageProfile(id:string):AllyDamageProfile {
  return Object.prototype.hasOwnProperty.call(damageProfiles,id)?damageProfiles[id]:config.default;
}
export function shipAllySupport(installed:readonly string[]):AllySupport {
  const result={...shipConfig.allySupportBase};
  for(const id of new Set(installed)){
    const effect=nodes.get(id);
    if(effect){result.radius+=effect.allySupportRadius??0;result.bonus+=effect.allySupportBonus??0;}
  }
  return result;
}
/** Support tests the ALLY position, not the target/player/camera. A destroyed
 * or airborne vessel supplies no support. Smooths the outer 30% of the zone. */
export function allySupportMultiplier(support:AllySupport,from:Point,ship:Point|null):number {
  if(!ship||!(support.radius>0))return 1;
  const d2=(from.x-ship.x)**2+(from.z-ship.z)**2;
  if(d2>=support.radius**2)return 1;
  const core=support.radius*support.coreFraction;
  if(d2<=core**2)return 1+support.bonus;
  const t=(support.radius-Math.sqrt(d2))/(support.radius-core);
  return 1+support.bonus*t*t*(3-2*t);
}
export function resolveAllyDamage(id:string, ownerAttack:number, installed:readonly string[],
  from:Point, ship:Point|null, support=shipAllySupport(installed)):number {
  const p=allyDamageProfile(id);
  const base=p.scaling&&installed.includes(p.scaling.requires)
    ? Math.max(p.damage, Math.max(0,Number.isFinite(ownerAttack)?ownerAttack:0)*p.scaling.ratio)
    : p.damage;
  return Math.max(1,Math.round(base*allySupportMultiplier(support,from,ship)));
}
