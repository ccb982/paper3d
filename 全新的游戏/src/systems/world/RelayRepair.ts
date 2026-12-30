import type { GameSession } from '../../core/Session';
import { connectRelay, nextRelayQuotaBonus, relayQuotaBonus, relayRepairsOnDay } from '../../core/Production';
import config from '../../config/manufactureQuota.json';
import { dailyManufactureQuota } from '../ship/ShipTech';
import { relayPressure, riskEquivalentPulls, RELAY_PRESSURE } from '../difficulty';
import {sessionAllySupport} from '../ally/AllyProgression';

export const RELAY = config.relay;
export type RelayWorker = 'player' | 'drone';
export type RelayNode = { id: string; x: number; y: number; z: number; online: boolean };
type Position = { x: number; y: number; z: number };
export type RelayWave = { at:number; enemies:readonly string[] };

function relayRiskTier(session:GameSession):number {
  const repaired=relayRepairsOnDay(session.production,session.meta.day);
  const pulls=riskEquivalentPulls(session.gacha?.totalPulls??0,session.gacha?.tenPulls??0);
  return repaired+Math.floor(pulls/RELAY_PRESSURE.pullsPerTier);
}
function relayExtraPerWave(session:GameSession):number {
  return Math.min(RELAY_PRESSURE.maxExtraPerWave,Math.max(0,Math.floor(relayRiskTier(session)/RELAY_PRESSURE.tiersPerExtra)));
}
/** 先用原石虫练习停火防守。高危单位仅替换后两波少量额外名额，不再每档全队换强兵。 */
export function relayRaidPlan(session:GameSession):readonly RelayWave[] {
  const tier=relayRiskTier(session),extra=relayExtraPerWave(session);
  const mix=['sea_monster','crossbow','shield_guard','amp_caster','sarkaz_swordsman'];
  const waves=RELAY.waves.map(w=>({at:w.at,enemies:Array<string>(w.count+extra).fill(w.enemy)}));
  const mixed=Math.min(mix.length,extra*(waves.length-1),Math.max(0,tier-RELAY_PRESSURE.mixedFromTier+1));
  for(let n=0;n<mixed;n++){
    // Start the new type in the last wave; alternate with wave two as difficulty grows.
    const wave=waves[waves.length-1-n%(waves.length-1)];
    wave.enemies[wave.enemies.length-1-Math.floor(n/(waves.length-1))]=mix[n];
  }
  return waves;
}

export interface RepairPorts {
  wave(center: Position, index: number, plan:RelayWave): boolean;
  repaired?():void;
  clearEnemies(): void;
  save(next: GameSession): boolean;
  notify(message: string): void;
}

/** 一次连续作业。只有完成的节点进入存档，失败、离开、死亡一律销毁整次作业。 */
export class RelayRepair {
  private attempt?: { node: RelayNode; origin: Position; elapsed: number; waves: number; deaths: number; plan:readonly RelayWave[]; worker:RelayWorker; ready:boolean };
  constructor(private session: GameSession, private ports: RepairPorts) {}
  get busy() { return !!this.attempt; }
  get current() { return this.attempt?.node; }
  get worker() { return this.attempt?.worker; }
  get duration() { return this.worker==='drone'?RELAY.droneSeconds:RELAY.seconds; }
  get working() { return this.attempt?.ready??false; }
  get locksPlayer() { return this.worker==='player'; }
  get elapsed() { return this.attempt?.elapsed ?? 0; }
  get waves() { return this.attempt?.waves ?? 0; }
  get nextYield() { return nextRelayQuotaBonus(this.session.production,this.session.meta.day); }
  get nextEnemyCount() { return RELAY.waves.reduce((sum,w)=>sum+w.count,0)+RELAY.waves.length*relayExtraPerWave(this.session); }

  static inRange(node: RelayNode, p: Position): boolean {
    return (p.x - node.x) ** 2 + (p.z - node.z) ** 2 <= RELAY.interaction ** 2 &&
      Math.abs(p.y - node.y) < 2.4;
  }

  static droneInRange(node:RelayNode,p:Position):boolean {
    return Math.hypot(p.x-node.x,p.y-node.y,p.z-node.z)<=RELAY.droneRange;
  }

  start(node: RelayNode, p: Position,worker:RelayWorker='player'): boolean {
    if (this.busy || node.online || this.session.production.relays.includes(node.id) ||
        !RelayRepair.inRange(node, p)) return false;
    const center=worker==='drone'?node:p;
    const plan=relayRaidPlan(this.session);
    this.attempt = {
      node, origin: {x:center.x,y:center.y,z:center.z}, elapsed:0, waves:0,deaths:this.session.meta.deaths,
      plan:worker==='drone'?plan.map(w=>({...w,at:w.at*RELAY.droneSeconds/RELAY.seconds})):plan,worker,ready:worker==='player',
    };
    this.advance(0,p,true,worker==='player');
    return this.busy;
  }

  /** 在战斗和死亡判定后提交，首死同帧复活也不能通过最后一帧的校验。 */
  advance(dt: number, p: Position, operational: boolean,workReady=true): void {
    const a = this.attempt;
    if (!a) return;
    if (!operational || this.session.meta.deaths !== a.deaths) {this.abort();return;}
    const inRange=a.worker==='drone'?RelayRepair.droneInRange(a.node,p):RelayRepair.inRange(a.node,p);
    if(!inRange){this.abort(a.worker==='drone'?'已离开无人机维修范围，进度已清零':undefined);return;}
    // Flight and approach do not count toward the actual 40 seconds of repair.
    a.ready=workReady;
    if(!workReady)return;
    a.elapsed += Math.min(.25, Math.max(0, dt));
    const waves = a.plan;
    while (a.waves < waves.length && a.elapsed >= waves[a.waves].at) {
      if (!this.ports.wave(a.origin, a.waves, waves[a.waves])) {
        this.abort('节点周围无法部署袭击，维修已中止');
        return;
      }
      a.waves++;
    }
    if (a.elapsed + 1e-6 < this.duration || a.waves < waves.length) return;
    if (!connectRelay(this.session, a.node.id, this.ports.save, a.node)) {
      this.abort('维修结果未保存，请检查存储空间后重新维修');
      return;
    }
    a.node.online = true;
    this.finish();
    this.ports.repaired?.();
    const prod=this.session.production, pressure=relayPressure(relayRepairsOnDay(prod,this.session.meta.day));
    const inherited=Math.round(sessionAllySupport(this.session).bonus*1000)/10;
    this.ports.notify('节点已接入 · 全网据点攻击继承 '+inherited+'%　明日起制造配额 +' + relayQuotaBonus(prod,a.node.id) +
      ' / 日　每日上限 ' + dailyManufactureQuota(this.session) +
      ' · 今日后续敌军生命 +' + Math.round((pressure.hp-1)*100) + '%，攻击 +' + Math.round((pressure.attack-1)*100) + '%，总兵力 +' + Math.round((pressure.count-1)*100) + '%');
  }

  abort(message = '维修中断，进度已清零'): void {
    if (!this.attempt) return;
    this.finish();
    if (message) this.ports.notify(message);
  }
  private finish() {
    this.attempt = undefined;
    this.ports.clearEnemies();
  }
}
