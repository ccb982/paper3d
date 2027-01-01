import {
  ATTACK_SPECS, CombatArena, type AttackKind, type AttackPlan, type AttackSpec, type BallTarget,
  type CombatEvent, type CombatWeapon, type RangedKind,
} from './combatArena';

export type CombatActionType = 'idle' | 'move' | 'attack';

export interface CombatHost {
  getPose(): { x: number; z: number; yaw: number };
  getHand(kind: 'knife' | 'bomb' | 'none'): { x: number; y: number; z: number };
  getWeapon(): CombatWeapon;
  consumeBomb(projectileId: number): void;
  canAct(): boolean;
  canFireWalking?(): boolean;
  isTurning(): boolean;
  turnTo(deltaYaw: number): void;
  isApproaching(): boolean;
  startApproach(): void;
  stopApproach(): void;
  onAttackStart(kind: AttackKind, spec: AttackSpec, aim: { x: number; z: number }): void;
  onAttackRelease(kind: AttackKind, spec: AttackSpec, aim: { x: number; z: number }, origin: { x: number; y: number; z: number }): void;
  onAttackEnd(kind: AttackKind): void;
  onCombatEvent?(ev: CombatEvent): void;
  /** 在前摇内由招式本身跟踪当前主目标，出手后不再更改弹道。 */
  trackWindup?(attack:ActiveAttack):void;
}

export interface ActiveAttack {
  kind: AttackKind;
  spec: AttackSpec;
  t: number;
  released: boolean;
  aim: { x: number; z: number };
  origin: { x: number; z: number; yaw: number };
  targetId: number;
  predictedT: number;
  locked?: boolean;
}

export interface CombatDirectorState {
  auto: boolean;
  actionType: CombatActionType;
  plan: AttackPlan | 'turn' | 'idle';
  active: ActiveAttack | null;
  cooldown: number;
  targetId: number | null;
  lastEvent: string;
  lastHit: string;
  facingErr: number;
  weapon: CombatWeapon;
  originX: number; originZ: number; yaw: number;
  balls: Array<{ id: number; x: number; z: number; vx: number; vz: number; hp: number; maxHp: number; alive: boolean; dist: number }>;
}

const FACE_TOL = 0.65;
const wrapPi = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

export class CombatDirector {
  readonly arena: CombatArena;
  auto = false;
  actionType: CombatActionType = 'idle';
  plan: AttackPlan | 'turn' | 'idle' = 'idle';
  active: ActiveAttack | null = null;
  cooldown = 0;
  lastEvent = '';
  lastHit = '';
  facingErr = 0;
  targetId: number | null = null;
  private queuedAttack = false;
  private approachStopping = false;
  private lastDecisionAt = 0;

  constructor(private readonly host: CombatHost, arena: CombatArena) {
    this.arena = arena;
  }

  setAuto(on: boolean): void {
    this.auto = on;
    if (!on) { this.queuedAttack = false; }
    else this.actionType = this.actionType === 'attack' && this.active ? 'attack' : 'move';
  }

  requestAttack(): void {
    this.queuedAttack = true;
  }

  /** 追击只有一个队列。同步接受或拒绝这一招，战斗层不再二次排队、追踪瞄点或自行转身。 */
  tryStartAttackOn(targetId: number, aim: { x: number; z: number }, lead: number, ranged?: RangedKind): boolean {
    if (this.active || this.cooldown > 0) return false;
    const walkingShot = ranged === 'swordWave' && this.host.canFireWalking?.();
    if (!walkingShot && (!this.host.canAct() || this.host.isTurning())) return false;
    const target = this.arena.targets.find(t => t.id === targetId && t.alive);
    if (!target) return false;
    const origin = this.host.getPose();
    const d = Math.hypot(target.x - origin.x, target.z - origin.z);
    const kind = ranged ?? this.arena.selectAttack(this.host.getWeapon(), d);
    if (kind === 'approach' || kind === 'dashImpact') return false;
    const spec = ATTACK_SPECS[kind];
    if (ranged && spec.weapon !== this.host.getWeapon()) return false;
    const limit = this.arena.rangeOf(kind) + 1e-6;
    if (d < spec.minRange || d > limit
      || (ranged && Math.hypot(aim.x - origin.x, aim.z - origin.z) > limit)) return false;
    const yaw = Math.atan2(origin.z - aim.z, aim.x - origin.x);
    if (kind !== 'bombThrow' && d >= 0.25 && Math.abs(wrapPi(yaw - origin.yaw)) > FACE_TOL) return false;
    this.startAttack(ATTACK_SPECS[kind], origin, target, { ...aim, t: lead }, true);
    return true;
  }

  reset(): void {
    if (this.active) this.host.onAttackEnd(this.active.kind);
    this.active = null;
    this.cooldown = 0;
    this.queuedAttack = false;
    this.actionType = 'idle';
    this.plan = 'idle';
    this.facingErr = 0;
    this.targetId = null;
    this.lastEvent = '';
    this.lastHit = '';
  }

  private consumeEvents(): void {
    while (this.arena.events.length) {
      const ev = this.arena.events.shift()!;
      this.onEvent(ev);
    }
  }

  private onEvent(ev: CombatEvent): void {
    this.host.onCombatEvent?.(ev);
    if (ev.type === 'hit') {
      const label = ATTACK_SPECS[ev.hit.kind as AttackKind]?.label ?? (ev.hit.kind === 'swordWave' ? '剑气斩击' : '投掷炸弹');
      this.lastEvent = `命中 ${label} -${ev.hit.damage} → 靶${ev.hit.targetId} HP ${ev.hit.hp}/${ev.hit.maxHp}`;
      this.lastHit = this.lastEvent;
    } else if (ev.type === 'kill') {
      this.lastEvent = `击倒靶${ev.targetId}（${ev.by}）`;
    } else if (ev.type === 'respawn') {
      this.lastEvent = `靶${ev.targetId} 重生`;
    }
  }

  private pickAttack(weapon: CombatWeapon, ball: BallTarget, origin: { x: number; z: number }): { plan: AttackPlan; aim: { x: number; z: number; t: number } } {
    const distNow = Math.hypot(ball.x - origin.x, ball.z - origin.z);
    let plan = this.arena.selectAttack(weapon, distNow);
    if (plan === 'approach') return { plan, aim: { ...this.arena.predict(ball, 0.25), t: 0.25 } };
    let aim = this.arena.aimFor(plan, origin, ball);
    const aimDist = Math.hypot(aim.x - origin.x, aim.z - origin.z);
    const re = this.arena.selectAttack(weapon, aimDist);
    if (re !== plan) {
      plan = re;
      if (plan === 'approach') return { plan, aim: { ...this.arena.predict(ball, 0.25), t: 0.25 } };
      aim = this.arena.aimFor(plan, origin, ball);
    }
    return { plan, aim };
  }

  update(dt: number): void {
    this.arena.update(dt);
    const step = Math.max(0, dt);
    if (this.cooldown > 0) this.cooldown = Math.max(0, this.cooldown - step);


    if (this.active) {
      this.actionType = 'attack';
      const a = this.active;
      a.t += step;
      if (!a.released) this.host.trackWindup?.(a);
      if (a.kind === 'swordWave' && !a.released && !a.locked) {
        const ball = this.arena.targets.find(t => t.id === a.targetId && t.alive);
        if (ball) {
          const origin = this.host.getPose();
          const remaining = Math.max(0, a.spec.windup - a.t);
          const aim = this.arena.aimSwordWave(origin, ball, remaining, a.spec.projectileSpeed ?? 30);
          a.aim = { x: aim.x, z: aim.z };
          a.predictedT = aim.t;
        }
      }
      if (!a.released && a.t >= a.spec.windup) {
        a.released = true;
        const target = a.locked ? { id: a.targetId, origin: a.origin } : undefined;
        const hand = this.host.getHand(a.kind === 'swordWave' ? 'knife' : a.kind === 'bombThrow' ? 'bomb' : 'none');
        if (a.kind === 'swordWave') {
          this.arena.spawnSwordWave(hand, a.aim, target);
        } else if (a.kind === 'bombThrow') {
          const projectile = this.arena.spawnBomb(hand, a.aim, target);
          this.host.consumeBomb(projectile.id);
        } else {
          const hits = this.arena.resolveArea(a.kind, a.aim.x, a.aim.z, a.spec.areaRadius, a.spec.damage, target);
          this.arena.events.push({ type: 'explode', kind: a.kind, x: a.aim.x, z: a.aim.z, radius: a.spec.areaRadius });
          if (!hits.length) this.lastEvent = `${a.spec.label} 未命中（范围 ${a.spec.areaRadius.toFixed(2)}m）`;
        }
        this.host.onAttackRelease(a.kind, a.spec, a.aim, hand);
      }
      if (a.t >= a.spec.duration) {
        const kind = a.kind;
        this.host.onAttackEnd(kind);
        this.active = null;
        this.cooldown = a.spec.cooldown;
        this.actionType = 'idle';
        this.plan = 'idle';
      }
      this.consumeEvents();
      return;
    }

    this.consumeEvents();
    if (!this.auto && !this.queuedAttack) {
      this.actionType = 'idle';
      return;
    }
    if (!this.host.canAct()) {
      this.actionType = 'move';
      return;
    }
    const origin = this.host.getPose();
    const ball = this.arena.nearestAlive(origin);
    this.targetId = ball ? ball.id : null;
    if (!ball) {
      if (this.host.isApproaching()) this.host.stopApproach();
      this.actionType = 'idle';
      return;
    }
    const weapon = this.host.getWeapon();
    const { plan, aim } = this.pickAttack(weapon, ball, origin);
    const desiredYaw = Math.atan2(-(aim.z - origin.z), aim.x - origin.x);
    const yawErr = wrapPi(desiredYaw - origin.yaw);
    this.facingErr = yawErr;

    if (plan === 'approach') {
      // 空手超出近战范围：战斗层只负责面向目标，贴近交给移动层。
      this.plan = 'approach';
      this.actionType = 'move';
      this.queuedAttack = false;
      if (Math.abs(yawErr) > FACE_TOL) {
        this.plan = 'turn';
        if (!this.host.isTurning()) this.host.turnTo(Math.max(-0.55, Math.min(0.55, yawErr)));
      }
      return;
    }

    if (Math.abs(yawErr) > FACE_TOL) {
      this.plan = 'turn';
      this.actionType = 'move';
      // 手动/自动攻击意图保留：完成转向后再出手
      if (!this.host.isTurning()) this.host.turnTo(Math.max(-0.55, Math.min(0.55, yawErr)));
      return;
    }
    if (this.cooldown > 0) { this.actionType = 'idle'; return; }
    if (this.host.isTurning()) return;

    this.startAttack(ATTACK_SPECS[plan], origin, ball, aim, false);
  }

  private startAttack(spec: AttackSpec, origin: { x: number; z: number; yaw: number }, ball: BallTarget,
                      aim: { x: number; z: number; t: number }, locked: boolean): void {
    this.targetId = ball.id;
    this.active = {
      kind: spec.kind, spec, t: 0, released: false,
      aim: { x: aim.x, z: aim.z }, origin: { x: origin.x, z: origin.z, yaw: origin.yaw },
      targetId: ball.id, predictedT: aim.t, locked,
    };
    this.actionType = 'attack';
    this.plan = spec.kind;
    this.queuedAttack = false;
    this.host.onAttackStart(spec.kind, spec, aim);
    this.lastEvent = `发动 ${spec.label}（预瞄 ${aim.x.toFixed(2)}, ${aim.z.toFixed(2)}，提前 ${aim.t.toFixed(2)}s）`;
  }

  snapshot(): CombatDirectorState {
    const origin = this.host.getPose();
    const weapon = this.host.getWeapon();
    const a = this.active;
    return {
      auto: this.auto,
      actionType: this.actionType,
      plan: this.plan,
      active: a ? { ...a } : null,
      cooldown: +this.cooldown.toFixed(2),
      targetId: this.targetId,
      lastEvent: this.lastEvent,
      lastHit: this.lastHit,
      facingErr: +this.facingErr.toFixed(3),
      weapon,
      originX: +origin.x.toFixed(3), originZ: +origin.z.toFixed(3), yaw: +origin.yaw.toFixed(3),
      balls: this.arena.targets.map(t => ({
        id: t.id, x: +t.x.toFixed(3), z: +t.z.toFixed(3), vx: +t.vx.toFixed(2), vz: +t.vz.toFixed(2),
        hp: t.hp, maxHp: t.maxHp, alive: t.alive, dist: +Math.hypot(t.x - origin.x, t.z - origin.z).toFixed(2),
      })),
    };
  }
}
