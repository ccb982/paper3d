import {RELAY_DRONE_SIDE,RELAY_DRONE_HEIGHT} from '../../config/relayGeometry';
// ============================================================
// DroneAlly —— 飞天跟随友军（原 DroneEntity 的无人机段）
// ============================================================
// follow（跟随玩家侧上方）→ 周期锁定此刻距离最近的敌人 →
// approach/attack: maintain player-relative visual formation; never chase the opponent sprite.
// 目标被击倒 或 与玩家距离非常远 → return（返回玩家）→ 重新锁定。
// 复用 AirAlly 的 3D 平滑追踪 + AllyBase 的世界端口/光束。
// ============================================================

import { advanceCooldown } from '../../services/SimClock';
import { AirAlly } from './AirAlly';
import type {EntityBase} from '../EntityBase';
import {DRONE_BEAM_VISUAL} from '../../config/droneVisual';

/** ★ 无人机战斗参数（可调） */
const LOCK_RANGE = 20;      // 锁定最近敌人的搜索半径（米，绕玩家）
const ATTACK_RANGE = 20;    // Fictional game balance: 20 world units.
const RETURN_DIST = 30;     // 与玩家距离非常远 → 强制返回（米）
const RETURN_OK_DIST = 2.5; // 返回至多近算归队（米）
const ATTACK_CD = 1.2;      // 挥击冷却（秒）
/** ★ 攻击瞄准高度：敌人身体（脚部 + 0.9m 躯干）由 AllyBase 统一 */

export class DroneAlly extends AirAlly {
  protected override readonly beamVisualOptions=DRONE_BEAM_VISUAL;
  /** 当前 AI 状态（调试/表现可读） */
  aiState: 'follow' | 'approach' | 'attack' | 'return' | 'repair' = 'follow';
  private repairNode?:{x:number;y:number;z:number};
  private repairFacing=1;
  get repairOperational():boolean {return !this.dead&&this.hp>0&&this.lifeState==='active'&&!this.tierStashed&&!this.cold?.frozen;}
  get canRepairRelay():boolean {return this.itemId==='kaltsit_drone'&&this.repairOperational&&!this.repairNode;}
  beginRelayRepair(node:{x:number;y:number;z:number}):boolean {
    if(!this.canRepairRelay)return false;
    this.repairNode=node;this.repairFacing=this.position.x<node.x?-1:1;
    this.target=null;this.agentIdx=-1;this.aiState='repair';
    return true;
  }
  assignedRelay(node:{x:number;y:number;z:number}):boolean{return this.repairNode===node&&this.repairOperational;}
  readyAtRelay(node:{x:number;y:number;z:number}):boolean {
    return this.assignedRelay(node)&&Math.hypot(this.position.x-node.x-this.repairFacing*RELAY_DRONE_SIDE,this.position.z-node.z)<.8&&Math.abs(this.position.y-node.y-RELAY_DRONE_HEIGHT)<.8;
  }
  endRelayRepair():void {
    if(!this.repairNode)return;
    this.repairNode=undefined;this.target=null;this.agentIdx=-1;this.aiState='return';this.relockTimer=0;
  }

  protected override targetAlive(t:EntityBase|null):boolean {
    return !!t&&t.entity.kind==='enemy'&&t.lifeState==='active'&&!t.dead&&!t.tierStashed&&super.targetAlive(t);
  }

  private inGameRange(t:EntityBase|null):t is EntityBase {
    if(!t||!this.targetAlive(t))return false;
    const p=this.entity.position;
    return Math.hypot(p.x-t.position.x,p.z-t.position.z)<=ATTACK_RANGE;
  }

  protected think(dt: number): void {
    const p=this.entity.position;
    if(this.repairNode){
      const n=this.repairNode;
      this.aiState='repair';
      this.moveTo(dt,n.x+this.repairFacing*RELAY_DRONE_SIDE,n.y+RELAY_DRONE_HEIGHT,n.z,6);
      return; // work assignment is exclusive; no attack or formation override
    }
    const distPlayer=Math.hypot(p.x-this.playerPos.x,p.z-this.playerPos.z);
    // The fictional companion retains its player's formation position in every state.
    this.moveTo(dt,this.followTarget.x,this.followTarget.y,this.followTarget.z,6);
    this.attackCd=advanceCooldown(this.attackCd,this.attackCooldownElapsed(dt));
    this.relockTimer=Math.max(0,this.relockTimer-dt);
    if(distPlayer>RETURN_DIST){this.aiState='return';this.target=null;return;}
    if(this.aiState==='return'){
      const dp=Math.hypot(p.x-this.followTarget.x,p.z-this.followTarget.z);
      if(dp>=RETURN_OK_DIST&&distPlayer>=RETURN_OK_DIST)return;
      this.aiState='follow';
    }
    if(!this.inGameRange(this.target))this.target=null;
    if(this.attackCd>0){this.aiState=this.target?'attack':'follow';return;}
    if(!this.target&&this.relockTimer>0)return;

    // Let the HUD's existing selected game entity override autonomous selection.
    const selected=this.playerFocus?.()??null;
    // This fictional game companion selects hostile character sprites, not scenery.
    // Prefer the player's HUD selection, then a character in the current game view.
    const inView=(e:EntityBase)=>this.gameActorInView?.(e)??true;
    const next=this.inGameRange(selected)&&inView(selected)?selected:
      this.findNearestEnemy(LOCK_RANGE,p.x,p.z,inView);
    if(!this.inGameRange(next)){
      this.target=null;this.aiState='follow';this.relockTimer=.4;return;
    }
    this.target=next;this.aiState='attack';this.relockTimer=0;
    this.attackCd=ATTACK_CD;
    this.swing(next,ATTACK_RANGE);
  }

  /** Shadow shape unchanged. */
  protected override get shadowShape(): { w: number; h?: number; alpha?: number } | null {
    return { w: 1.1, h: 0.7, alpha: 0.32 };
  }
}
