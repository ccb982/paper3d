import {
  ATTACK_SPECS, CombatArena, type AttackKind, type AttackPlan, type AttackSpec, type BallTarget,
  type CombatEvent, type CombatWeapon,
} from './combatArena';

export type CombatActionType = 'idle' | 'move' | 'attack';

export interface CombatHost {
  getPose(): { x: number; z: number; yaw: number };
  getHand(kind: 'knife' | 'bomb' | 'none'): { x: number; y: number; z: number };
  getWeapon(): CombatWeapon;
  consumeBomb(): void;
  canAct(): boolean;
  isTurning(): boolean;
  turnTo(deltaYaw: number): void;
  isApproaching(): boolean;
  startApproach(): void;
  stopApproach(): void;
  onAttackStart(kind: AttackKind, spec: AttackSpec, aim: { x: number; z: number }): void;
  onAttackRelease(kind: AttackKind, spec: AttackSpec, aim: { x: number; z: number }, origin: { x: number; y: number; z: number }): void;
  onAttackEnd(kind: AttackKind): void;
  onCombatEvent?(ev: CombatEvent): void;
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
  private queuedTargetId: number | null = null;
  private targetedRequest = false;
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
    this.queuedTargetId = null;
    this.targetedRequest = false;
  }

  /** 追击层指定目标请求攻击（橙色巡游玩家）；不触发 host.startApproach 移动。 */
  requestAttackOn(targetId: number): void {
    this.queuedAttack = true;
    this.queuedTargetId = targetId;
    this.targetedRequest = true;
  }

  reset(): void {
    if (this.active) this.host.onAttackEnd(this.active.kind);
    this.active = null;
    this.cooldown = 0;
    this.queuedAttack = false;
    this.queuedTargetId = null;
    this.targetedRequest = false;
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
    const targeted = this.targetedRequest;

    if (this.active) {
      this.actionType = 'attack';
      const a = this.active;
      a.t += step;
      if (a.kind === 'swordWave' && !a.released) {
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
        const origin = this.host.getPose();
        const hand = this.host.getHand(a.kind === 'swordWave' ? 'knife' : a.kind === 'bombThrow' ? 'bomb' : 'none');
        if (a.kind === 'swordWave') {
          this.arena.spawnSwordWave(hand, a.aim);
        } else if (a.kind === 'bombThrow') {
          this.host.consumeBomb();
          this.arena.spawnBomb(hand, a.aim);
        } else {
          const hits = this.arena.resolveArea(a.kind, a.aim.x, a.aim.z, a.spec.areaRadius, a.spec.damage);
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
    const ball = this.queuedTargetId != null
      ? this.arena.targets.find(t => t.id === this.queuedTargetId && t.alive) ?? null
      : this.arena.nearestAlive(origin);
    this.targetId = ball ? ball.id : null;
    if (!ball) {
      if (this.host.isApproaching()) this.host.stopApproach();
      if (targeted) { this.queuedAttack = false; this.queuedTargetId = null; this.targetedRequest = false; }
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
      if (targeted) {
        // 追击层指定目标：距离变化导致出窗时不接管移动，交回 ChaseDirector。
        this.queuedAttack = false; this.queuedTargetId = null; this.targetedRequest = false;
        this.plan = 'approach'; this.actionType = 'move';
        return;
      }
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

    const spec = ATTACK_SPECS[plan as AttackKind];
    this.active = {
      kind: spec.kind, spec, t: 0, released: false,
      aim: { x: aim.x, z: aim.z }, origin: { x: origin.x, z: origin.z, yaw: origin.yaw },
      targetId: ball.id, predictedT: aim.t,
    };
    this.actionType = 'attack';
    this.plan = spec.kind;
    this.queuedAttack = false;
    this.queuedTargetId = null;
    this.targetedRequest = false;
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
