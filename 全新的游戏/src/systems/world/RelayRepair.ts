import type { GameSession } from '../../core/Session';
import { connectRelay, dailyWeaponLimit } from '../../core/Production';
import config from '../../config/weaponQuota.json';

export const RELAY = config.relay;
export type RelayNode = { id: string; x: number; y: number; z: number; online: boolean };
type Position = { x: number; y: number; z: number };

export interface RepairPorts {
  wave(center: Position, index: number): boolean;
  clearEnemies(): void;
  save(next: GameSession): boolean;
  notify(message: string): void;
}

/** 一次连续作业。只有完成的节点进入存档，失败、离开、死亡一律销毁整次作业。 */
export class RelayRepair {
  private attempt?: { node: RelayNode; origin: Position; elapsed: number; waves: number; deaths: number };
  constructor(private session: GameSession, private ports: RepairPorts) {}
  get busy() { return !!this.attempt; }
  get current() { return this.attempt?.node; }
  get elapsed() { return this.attempt?.elapsed ?? 0; }
  get waves() { return this.attempt?.waves ?? 0; }

  static inRange(node: RelayNode, p: Position): boolean {
    return (p.x - node.x) ** 2 + (p.z - node.z) ** 2 <= RELAY.interaction ** 2 &&
      Math.abs(p.y - node.y) < 2.4;
  }

  start(node: RelayNode, p: Position): boolean {
    if (this.busy || node.online || this.session.production.relays.includes(node.id) ||
        !RelayRepair.inRange(node, p)) return false;
    this.attempt = {
      node, origin: { x: p.x, y: p.y, z: p.z }, elapsed: 0, waves: 0, deaths: this.session.meta.deaths,
    };
    this.advance(0, p, true);
    return this.busy;
  }

  /** 在战斗和死亡判定后提交，首死同帧复活也不能通过最后一帧的校验。 */
  advance(dt: number, p: Position, operational: boolean): void {
    const a = this.attempt;
    if (!a) return;
    if (!operational || this.session.meta.deaths !== a.deaths || !RelayRepair.inRange(a.node, p)) {
      this.abort();
      return;
    }
    a.elapsed += Math.min(.25, Math.max(0, dt));
    const waves = RELAY.waves;
    while (a.waves < waves.length && a.elapsed >= waves[a.waves].at) {
      if (!this.ports.wave(a.origin, a.waves)) {
        this.abort('节点周围无法部署袭击，维修已中止');
        return;
      }
      a.waves++;
    }
    if (a.elapsed + 1e-6 < RELAY.seconds || a.waves < waves.length) return;
    if (!connectRelay(this.session, a.node.id, this.ports.save, a.node)) {
      this.abort('维修结果未保存，请检查存储空间后重新维修');
      return;
    }
    a.node.online = true;
    this.finish();
    this.ports.notify('节点已接入 · 友军支援立即启用　明日起武器配额 +' + config.perRelay +
      ' / 日　每日上限 ' + dailyWeaponLimit(this.session.production));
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
