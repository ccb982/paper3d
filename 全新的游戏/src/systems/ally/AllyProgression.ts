/** Fictional game balance: fixed damage by equipment type, ship/relay-local support,
 * and an explicitly unlocked single late-game scaling profile. */
import shipConfig from '../../config/shipTech.json';
import config from '../../config/allyProgression.json';
import type {FinalStats} from '../../services/combat/FinalStats';
import type {EffectStatKey} from '../../services/combat/EffectSystem';
import type {GameSession} from '../../core/Session';

export interface AllyDamageProfile { damage:number; scaling?:{requires:string;ratio:number} }
/** bonus is the inherited fraction of player attack, not a multiplier of ally base damage. */
export interface AllySupport {radius:number;bonus:number;coreFraction:number;health:number;defense:number;tempo:number;recovery:number;critical:number;avoidance:number}
export type AllySupportRates=Omit<AllySupport,'radius'|'coreFraction'>;
export interface AllySupportProgression { support:AllySupport;perRelay:AllySupportRates;repairedRelays:number }
export type AllyAuraFlat=Partial<Record<EffectStatKey,number>>;
type Point={x:number;z:number};
export const RELAY_SUPPORT_RADIUS=shipConfig.relaySupportRadius;
const damageProfiles:Readonly<Record<string,AllyDamageProfile>>=config.profiles;
const nodes=new Map(shipConfig.nodes.map(n=>[n.id,n]));
const growth:Readonly<Record<string,Partial<AllySupportRates>>>=shipConfig.allySupportTechPerRelayGrowth;
const radiusGrowth:Readonly<Record<string,number>>=shipConfig.allySupportRadiusGrowth;
export function allyDamageProfile(id:string):AllyDamageProfile {
  return Object.prototype.hasOwnProperty.call(damageProfiles,id)?damageProfiles[id]:config.default;
}
/** Permanent network size is the only attribute-growth axis. Technology changes the
 * per-connected-node coefficient (not the base 10%); ship radius remains hardware. */
export function shipAllySupportProgression(installed:readonly string[],repairedRelays:number):AllySupportProgression {
  const count=Number.isFinite(repairedRelays)?Math.max(0,Math.floor(repairedRelays)):0;
  const result={...shipConfig.allySupportBase};
  const perRelay:AllySupportRates={...shipConfig.allySupportPerRelay};
  const apply=(branch:string,n=1)=>{
    result.radius+=(radiusGrowth[branch]??0)*n;
    const step=growth[branch]; if(step)for(const key of Object.keys(step) as (keyof AllySupportRates)[])perRelay[key]+=(step[key]??0)*n;
  };
  let legacy=0,active=0,hull=0,legacyBio=0;
  for(const id of new Set(installed)){
    const node=nodes.get(id);if(!node)continue;
    if(node.branch===shipConfig.researchBranch){if('retired' in node&&node.retired)legacy++;else active++;continue;}
    if(node.branch==='舰体防护'||node.branch==='舰体结构')hull++;
    if(node.branch==='生物培养')legacyBio++;
    apply(node.branch);
  }
  apply(shipConfig.researchBranch,Math.max(legacy,active));
  // Recovery progression moves to hull. Grandfather old paid recovery, but do not double it.
  perRelay.recovery-=Math.min(hull*(growth['舰体防护']?.recovery??0),legacyBio*(growth['生物培养']?.recovery??0));
  for(const key of Object.keys(perRelay) as (keyof AllySupportRates)[])result[key]+=perRelay[key]*count;
  return {support:result,perRelay,repairedRelays:count};
}
export function shipAllySupport(installed:readonly string[],repairedRelays:number):AllySupport{
  return shipAllySupportProgression(installed,repairedRelays).support;
}
/** Session ledger is the authority. Cached per session, updated on every successful
 * repair or technology purchase; no map-local count and no additional save field. */
const supportCache=new WeakMap<GameSession,{ids:readonly string[];installed:number;relays:readonly string[];count:number;support:AllySupport}>();
const EMPTY_SUPPORT=Object.freeze(shipAllySupport([],0));
export function sessionAllySupport(session:GameSession|null):AllySupport{
  if(!session)return EMPTY_SUPPORT;
  const ids=session.ship.techTree,relays=session.production.relays,hit=supportCache.get(session);
  if(hit&&hit.ids===ids&&hit.installed===ids.length&&hit.relays===relays&&hit.count===relays.length)return hit.support;
  const support=Object.freeze(shipAllySupport(ids,relays.length));
  supportCache.set(session,{ids,installed:ids.length,relays,count:relays.length,support});return support;
}
/** Support tests the ALLY position, not the target/player/camera. All sources
 * share one attribute profile, but have independent radii. Strongest normalized
 * coverage wins, never additive or multiplicative stacking. */
export function allySupportStrength(support:AllySupport,from:Point,ship:Point|null,relays:readonly Point[]=[]):number {
  let d2=ship&&support.radius>0?((from.x-ship.x)**2+(from.z-ship.z)**2)/support.radius**2:Infinity;
  for(const p of relays)d2=Math.min(d2,((from.x-p.x)**2+(from.z-p.z)**2)/RELAY_SUPPORT_RADIUS**2);
  if(d2>=1)return 0;
  const core=support.coreFraction;
  if(d2<=core**2)return 1;
  const t=(1-Math.sqrt(d2))/(1-core);
  return t*t*(3-2*t);
}
/** Legacy inspection helper, now expresses inherited player-attack coefficient. */
export function allySupportMultiplier(support:AllySupport,from:Point,ship:Point|null,relays:readonly Point[]=[]):number{
  return 1+support.bonus*allySupportStrength(support,from,ship,relays);
}
const nonnegative=(n:number)=>Number.isFinite(n)?Math.max(0,n):0;
/** Temporary source derived from the player's actual final attributes.
 * Attack uses resolveAllyDamage separately so it cannot be applied twice. */
export function resolveAllyAura(s:AllySupport,strength:number,player:FinalStats,teamRegen=0,teamReduction=0):AllyAuraFlat|null{
  const k=Math.max(0,Math.min(1,strength));
  if(!k&&!teamRegen&&!teamReduction)return null;
  const rate=(v:number,f:number)=>Math.min(.9,nonnegative(v)*f*k);
  return {
    maxHp:Math.round(nonnegative(player.maxHp)*s.health*k),
    defense:Math.round(nonnegative(player.defense)*s.defense*k),
    attackSpeed:nonnegative(player.attackSpeed)*s.tempo*k,
    hpRegen:nonnegative(teamRegen)+nonnegative(player.hpRegen)*s.recovery*k,
    damageReduction:Math.max(nonnegative(teamReduction),rate(player.damageReduction,s.defense)),
    critRate:rate(player.critRate,s.critical),
    critMult:Math.max(0,player.critMult-1.5)*s.critical*k,
    dodgeRate:rate(player.dodgeRate,s.avoidance),
    blockRate:rate(player.blockRate,s.defense),
    blockMult:-Math.max(0,.5-player.blockMult)*Math.min(1,s.defense*k),
  };
}
export function resolveAllyDamage(id:string, ownerAttack:number, installed:readonly string[],
  from:Point, ship:Point|null, support=shipAllySupport(installed,0),relays:readonly Point[]=[],baseAttackMultiplier=1):number {
  const p=allyDamageProfile(id);
  const base=p.scaling&&(installed.includes(p.scaling.requires)||(p.scaling.requires==='advanced_sync'&&installed.includes('research_l5')))
    ? Math.max(p.damage*baseAttackMultiplier, Math.max(0,Number.isFinite(ownerAttack)?ownerAttack:0)*p.scaling.ratio)
    : p.damage*baseAttackMultiplier;
  return Math.max(1,Math.round(base+nonnegative(ownerAttack)*support.bonus*allySupportStrength(support,from,ship,relays)));
}
