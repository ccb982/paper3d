import type { Scene } from 'three';
import type {FxRuntime} from '../../fx';
import type {EntityManager} from '../../entity/EntityManager';
import type { GameSession } from '../../core/Session';
import { SaveSystem } from '../../core/SaveSystem';
import { RelayBeacons } from '../../entity/RelayBeacons';
import type { Player } from '../../entity/player/Player';
import {DroneAlly} from '../../entity/ally/DroneAlly';
import type {AllyBase} from '../../entity/ally/AllyBase';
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
  private worker?:DroneAlly;

  constructor(scene: Scene, session: GameSession, map: RasterMap, spawner: WorldSpawner, em:EntityManager,
    private player: Player, notify: (message: string) => void,
    private allies:()=>readonly AllyBase[]=()=>[],fx?:FxRuntime) {
    this.beacons = new RelayBeacons(scene,em,fx);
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
  get locksPlayer() { return this.job.locksPlayer; }
  private nearestDrone(node:RelayNode):DroneAlly|undefined {
    let best:DroneAlly|undefined,dist=RELAY.droneRange;
    for(const a of this.allies()){
      if(!(a instanceof DroneAlly)||!a.canRepairRelay)continue;
      const d=Math.hypot(a.position.x-node.x,a.position.y-node.y,a.position.z-node.z);
      if(d<=dist){best=a;dist=d;}
    }
    return best;
  }
  private releaseWorker(){this.worker?.endRelayRepair();this.worker=undefined;}
  supportCenters(from:{x:number;z:number},radius:number){return this.field.supportCenters(from,radius);}
  get nodes() { return this.enabled ? this.field.nodes : undefined; }
  get prompt() {
    if(!this.nearby||this.busy)return '';
    const drone=!!this.nearestDrone(this.nearby);
    return (drone?'派遣无人机维修':'维修中继节点')+' · 明日起 +'+this.job.nextYield+' 配额/日 · '+
      (drone?RELAY.droneSeconds+' 秒，可战斗':RELAY.seconds+' 秒停火')+' · 预计 '+this.job.nextEnemyCount+' 敌军';
  }
  get manualPrompt(){return this.nearby&&!this.busy&&this.nearestDrone(this.nearby)?'亲自维修 · '+RELAY.seconds+' 秒停火':'';}
  scan(dt: number, ship: {x: number; z: number}, interactive: boolean) {
    this.enabled = true;
    const p = this.player.position;
    this.field.scan(dt,p,ship);
    this.nearby = interactive && !this.player.controlLocked && !this.player.dead
      ? this.field.nodes.find(n=>!n.online && RelayRepair.inRange(n,p)) : undefined;
    this.updateBeacons(dt);
  }
  private updateBeacons(dt:number){
    const node=this.job.current;
    this.beacons.update(this.field.nodes,node,dt,node?{node,ready:this.job.working,progress:this.job.elapsed/this.job.duration}:undefined);
  }
  interact(manual=false): boolean {
    if (this.busy) { this.job.abort();this.releaseWorker();this.progress.hide();this.updateBeacons(0);return true; }
    if (!this.nearby) return false;
    const drone=manual?undefined:this.nearestDrone(this.nearby);
    if(drone?.beginRelayRepair(this.nearby)){
      this.worker=drone;
      if(!this.job.start(this.nearby,this.player.position,'drone'))this.releaseWorker();
    }else this.job.start(this.nearby,this.player.position);
    this.progress.update(this.job);
    return true;
  }
  finishFrame(dt: number, available: boolean) {
    if (!this.busy) return;
    const node=this.job.current!;
    const droneJob=this.job.worker==='drone';
    if(droneJob&&(!this.worker||!this.allies().includes(this.worker)||!this.worker.assignedRelay(node))){
      this.job.abort('维修无人机已失效，进度已清零');
    }else this.job.advance(dt,this.player.position,available&&!this.player.dead&&
      (droneJob||!this.player.controlLocked)&&this.field.nodes.includes(node),!droneJob||!!this.worker?.readyAtRelay(node));
    if(!this.job.busy)this.releaseWorker();
    this.updateBeacons(0);
    this.progress.update(this.job);
  }
  leave() {
    this.job.abort('');this.releaseWorker();
    this.enabled = false;
    this.nearby = undefined;
    this.beacons.update([],undefined,0);
    this.progress.hide();
  }
  dispose() { this.leave(); this.beacons.dispose(); }
}
