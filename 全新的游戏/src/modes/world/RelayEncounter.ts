import type { Scene } from 'three';
import type { GameSession } from '../../core/Session';
import { SaveSystem } from '../../core/SaveSystem';
import { RelayBeacons } from '../../entity/RelayBeacons';
import type { Player } from '../../entity/player/Player';
import type { RasterMap } from '../../services/map/RasterMap';
import type { WorldSpawner } from '../../systems/spawn/WorldSpawner';
import { RelayField } from '../../systems/world/RelayField';
import { RELAY, RelayRepair, type RelayNode } from '../../systems/world/RelayRepair';
import { RelayProgress } from '../../ui/world/RelayProgress';
import { createInputActions } from '../../platform/input/InputActions';

/** 世界接线。按 F 启动或彻底放弃；维修只锁主角输入，不冻结物理、友军或敌军。 */
export class RelayEncounter {
  private field: RelayField;
  private job: RelayRepair;
  private beacons: RelayBeacons;
  private progress = new RelayProgress(()=>{if(this.busy)this.interact();});
  readonly idle = createInputActions();
  private nearby?: RelayNode;
  private enabled = false;

  constructor(scene: Scene, session: GameSession, map: RasterMap, spawner: WorldSpawner,
    private player: Player, notify: (message: string) => void) {
    this.beacons = new RelayBeacons(scene);
    this.field = new RelayField(session,map);
    this.job = new RelayRepair(session, {
      wave: (p,i,plan) => this.field.raid(p,i,(id,x,z,target) => spawner.spawnRaider(id,x,z,target),plan),
      repaired:()=>spawner.refreshDifficulty(),
      clearEnemies: () => spawner.clearRaid(),
      save: next => SaveSystem.save(next),
      notify,
    });
  }
  get busy() { return this.job.busy; }
  supportCenters(from:{x:number;z:number},radius:number){return this.field.supportCenters(from,radius);}
  get nodes() { return this.enabled ? this.field.nodes : undefined; }
  get prompt() {
    return this.nearby && !this.busy ? '维修中继节点 · 明日起 +' + this.job.nextYield + ' 配额/日 · ' + RELAY.seconds + ' 秒停火 · 预计 ' + this.job.nextEnemyCount + ' 敌军' : '';
  }
  scan(dt: number, ship: {x: number; z: number}, interactive: boolean) {
    this.enabled = true;
    const p = this.player.position;
    this.field.scan(dt,p,ship);
    this.nearby = interactive && !this.player.controlLocked && !this.player.dead
      ? this.field.nodes.find(n=>!n.online && RelayRepair.inRange(n,p)) : undefined;
    this.beacons.update(this.field.nodes,this.job.current,dt);
  }
  interact(): boolean {
    if (this.busy) { this.job.abort(); this.progress.hide(); return true; }
    if (!this.nearby) return false;
    this.job.start(this.nearby,this.player.position);
    this.progress.update(this.job);
    return true;
  }
  finishFrame(dt: number, available: boolean) {
    if (!this.busy) return;
    this.job.advance(dt,this.player.position,available && !this.player.dead && !this.player.controlLocked &&
      this.field.nodes.includes(this.job.current!));
    this.progress.update(this.job);
  }
  leave() {
    this.job.abort('');
    this.enabled = false;
    this.nearby = undefined;
    this.beacons.update([],undefined,0);
    this.progress.hide();
  }
  dispose() { this.leave(); this.beacons.dispose(); }
}
