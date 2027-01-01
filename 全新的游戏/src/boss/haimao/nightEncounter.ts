import type { Scene, Camera } from 'three';
import type { EntityBase } from '../../entity/EntityBase';
import type { EntityManager } from '../../entity/EntityManager';
import type { ShipEntity } from '../../entity/ShipEntity';
import type { Player } from '../../entity/player/Player';
import type { DifficultyProfile } from '../../systems/difficulty';
import type { RasterMap } from '../../services/map/RasterMap';
import type { WorldSpawner } from '../../systems/spawn/WorldSpawner';
import type { SwarmSystem } from '../../systems/swarm/SwarmSystem';
import type { BulletManager } from '../../services/combat/BulletManager';
import type { WorldUIManager } from '../../ui/world/WorldUIManager';
import { METRES_PER_GAME_UNIT as unit, type Frame, type Point, type Target } from '@haimao/contract';
import type { HaimaoView } from './presentation';
import { renderManager } from '../../services/render/RenderManager';
import { resolveDockSpawn } from '../../services/ship/DockResolver';
import { applyDamage } from '../../services/combat/DamagePipeline';
import { forEachCover } from '../../entity/CoverEntity';
import { HaimaoEntity } from './haimaoEntity';
import { HaimaoWorker } from './workerClient';
import { SceneAdapter } from './sceneAdapter';
import { NightRules, speedFactor } from './nightRules';

interface WorldPorts {
  scene: Scene;
  camera: Camera;
  player: Player;
  ship: ShipEntity;
  raster: RasterMap;
  entities: EntityManager;
  swarm: SwarmSystem;
  spawner: WorldSpawner;
  ui: WorldUIManager;
  enemyShots: BulletManager[];
  difficulty(): DifficultyProfile|null;
  frameEntrance(at:Point,height:number):()=>void;
  clearPending(): void;
  resumeDay(): void;
}

type XZ = Pick<Point,'x'|'z'>;

/** 只由普通探索地图持有，昼夜、出击规则、伤害结算和资源生命周期均归主游戏。 */
export class NightEncounter {
  private rules = new NightRules();
  private worker?: HaimaoWorker;
  private adapter?: SceneAdapter;
  private view?: HaimaoView;
  private releaseClock?: () => void;
  private releaseFraming?: () => void;
  private lastFrame?: Frame;
  private retries = 0;
  private pendingError?: unknown;
  private targets:HaimaoEntity[] = [];
  private hidden=false;
  setHidden(hidden:boolean) {
    this.hidden=hidden;
    this.view?.setVisible(!hidden);
  }

  constructor(private readonly ports:WorldPorts) {}
  get active() { return this.rules.active; }
  get exclusive() { return this.rules.exclusive; }
  get actor() { return this.targets[0]; }
  private get priorityTarget(): Target {
    const p=this.ports.player;
    return !p.dead && p.hp>0 ? 'player' : 'ship';
  }
  get clockLabel() { return this.active ? 'battle' : this.exclusive ? 'cleared' : undefined; }

  combatants<T extends EntityBase>(regular:readonly T[]):readonly EntityBase[] {
    return this.exclusive ? this.targets : regular;
  }

  private clearField() {
    const {swarm,spawner,enemyShots,ui} = this.ports;
    swarm.deploymentPaused = true;
    spawner.recallAllEnemies();
    spawner.disposeStash();
    for (const pool of enemyShots) pool.recallAll();
    this.ports.clearPending();
    forEachCover(c => { if (c.owner==='enemy') c.retire('recycled'); });
    ui.clearEnemyGroupWarning();
    ui.setAssaultBanner(null);
    ui.setThreatLabel('');
  }

  private enter(forward:XZ) {
    this.releaseClock = renderManager.holdClock();
    this.clearField();
    const {raster,player,entities,ui} = this.ports;
    const p = player.position, len = Math.hypot(forward.x,forward.z);
    const dx = len>.01 ? forward.x/len : 1, dz = len>.01 ? forward.z/len : 0;
    const spawn = resolveDockSpawn(raster,p.x+dx*18,p.z+dz*18);
    this.releaseFraming=this.ports.frameEntrance(spawn,1.8/unit);
    const actor = new HaimaoEntity(entities,spawn,this.ports.difficulty(),player);
    actor.onWound=(bone,point)=>this.view?.wound(bone,point);
    this.targets.push(actor);
    this.retries = 0;
    ui.showNotice('海猫降临 · 时间静止，击败海猫后可起飞或返航',6);
    this.connect(actor);
  }

  private connect(actor:HaimaoEntity) {
    const {raster,scene} = this.ports;
    this.worker?.dispose();
    this.view?.dispose();
    this.view = undefined;
    this.lastFrame = undefined;
    if (actor.visible) actor.setReady(false);
    this.adapter = new SceneAdapter({...actor.position},(x,z,y)=>raster.surfaceHeightAtFor(x,z,y));
    const adapter = this.adapter;
    this.worker = new HaimaoWorker();
    void import('./presentation').then(m=>m.HaimaoView.create(scene,adapter)).then(view=>{
      if (this.adapter!==adapter) view.dispose();
      else { this.view = view; view.setVisible(!this.hidden); }
    }).catch(error=>{ if (this.adapter===adapter) this.pendingError = error; });
  }

  // 击败后可在空中飞过黎明。下次落地时要按新的一夜计算。
  sailing() {
    if (this.rules.updateDaylight(renderManager.clock.hour)) this.ports.swarm.deploymentPaused=false;
  }

  update(dt:number,forward:XZ) {
    const {player,ship,swarm,ui,camera} = this.ports;
    const edge = this.rules.update(renderManager.clock.hour);
    if (edge==='leave') {
      this.stop();
      swarm.deploymentPaused=false;
      this.ports.resumeDay();
      return;
    }
    try {
      if (edge==='enter') this.enter(forward);
      const actor = this.actor;
      if (!actor) return;
      if (this.pendingError) throw this.pendingError;
      const adapter = this.adapter!;
      // 画面未就绪前不允许隐形攻击。舱内、子空间暂停时不推进也不补帧。
      if (this.worker && this.view && dt>0) {
        const f = this.worker.update(dt,t=>{
          const request=adapter.read(t,actor.position,player.position,ship.position,forward,this.priorityTarget==='player',ship.hp>0);
          // 仅在线程真正接单时取出，忙碌期间的击打不会因覆盖世界快照而丢失。
          request.impulses=actor.takeImpulses();
          return request;
        });
        if (f) this.consume(f,actor,adapter);
      }
      const d = Math.hypot(actor.position.x-player.position.x,actor.position.z-player.position.z);
      const speed = speedFactor(d);
      player.controller.fieldSpeedFactor = speed;
      // 主游戏立即显示复活后的锁定对象，旧线程帧不能把血条文字切回舰船。
      const focus=this.priorityTarget;
      const range=focus==='player'?d:Math.hypot(actor.position.x-ship.position.x,actor.position.z-ship.position.z);
      this.view?.update(dt,camera,this.lastFrame,actor,focus,range,speed);
    } catch (error) {
      this.pendingError = undefined;
      console.error('[海猫] 战斗模块异常',error);
      if (this.actor && this.retries++ < 1) {
        try { this.connect(this.actor); return; } catch (retry) { console.error('[海猫] 重连失败',retry); }
      }
      // 资源/线程不可用时绝不能把玩家永远锁在空场，也不能发放击杀。
      this.rules.defeat();
      this.stop();
      ui.showNotice('海猫加载失败，航行终端已解锁',6);
    }
  }

  private consume(f:Frame,actor:HaimaoEntity,adapter:SceneAdapter) {
    const p=adapter.world(f.pose.center);
    if (!Number.isFinite(p.x+p.y+p.z) || !f.pose.bones.every(Number.isFinite)) throw Error('骨架坐标无效');
    this.lastFrame=f;
    actor.syncPose(f,adapter);
    for (const s of f.signals) {
      if (s.type==='hit') {
        const target = this.ports[s.target];
        // 即便上一个物理包滞后到复活之后，也不能结算已失去资格的舰船命中。
        if (s.target!==this.priorityTarget) continue;
        if (!target.dead && target.hp>0) {
          applyDamage(s.damage*actor.attackMultiplier,actor,target,
            {type:'haimao_'+s.kind,hitPoint:{...target.position,y:target.hitAnchorY()}});
        }
      }
      this.view?.event(s);
    }
  }

  killed(target:EntityBase) {
    if (target!==this.actor) return false;
    this.rules.defeat();
    this.stop();
    this.ports.ui.showNotice('海猫已击败 · 时间恢复，航行终端已解锁',6);
    return true;
  }

  private stop() {
    this.releaseClock?.();
    this.releaseClock=undefined;
    this.releaseFraming?.();
    this.releaseFraming=undefined;
    this.ports.player.controller.fieldSpeedFactor=1;
    this.worker?.dispose();
    this.worker=undefined;
    this.adapter=undefined;
    this.pendingError=undefined;
    this.lastFrame=undefined;
    this.view?.dispose();
    this.view=undefined;
    const actor=this.targets.pop();
    // 真击杀由 EntityBase.onDeath 在事件返回后完成。
    if(actor)actor.onWound=undefined;
    if (actor && actor.hp>0) actor.retire('recycled');
  }

  dispose() {
    this.stop();
    this.ports.swarm.deploymentPaused=false;
  }
}
