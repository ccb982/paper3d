// 橙色巡游玩家（追击目标）：在已加载 chunk 上随机选点，按 planRoute 走/冲/跳。
// 世界坐标已是 worldScale 缩放后的米制；速度/跳跃高度随 worldScale 等比缩放以保持相对观感。
import { planRoute, type MoveAction, type RoutePlan } from './routePlanner';
import type { ChunkTerrain } from '../terrain/terrainChunks';

export interface RoamerBounds { minX: number; maxX: number; minZ: number; maxZ: number; }
export type RoamerKind = 'idle' | 'squat' | 'walk' | 'dash' | 'jump';

export interface RoamerSnapshot {
  x: number; z: number; groundY: number; lift: number; y: number;
  facing: number; kind: RoamerKind; actionKind: string; actionIndex: number; actionCount: number;
  squatT: number; squatNeed: number; squatAmount: number; flightU: number;
  waitT: number; enabled: boolean; completedRoutes: number;
  walkDist: number; dashDist: number; jumpDist: number; routeActions: string[];
  speedFactor: number;
  vx: number; vz: number; speed: number; targetX: number; targetZ: number;
}

export class RoamingPlayer {
  x: number; z: number; groundY: number; lift = 0; facing = 0;
  kind: RoamerKind = 'idle'; enabled = true; completedRoutes = 0;
  walkDist = 0; dashDist = 0; jumpDist = 0;
  private terrain: ChunkTerrain;
  private readonly boundsProvider: () => RoamerBounds;
  private readonly rng: () => number;
  private readonly speedScale: number;
  private readonly speedFactor: number;
  private route: RoutePlan | null = null;
  private actionIndex = 0;
  private actionPhase: 'move' | 'squat' | 'flight' = 'move';
  private actionU = 0;
  private squatT = 0; private squatNeed = 2;
  private flightT = 0; private flightDur = 0.6; private jumpArc = 1.5;
  private jumpFromX = 0; private jumpFromZ = 0; private jumpFromY = 0; private jumpToY = 0;
  private waitT = 0.2; private vx = 0; private vz = 0;

  constructor(terrain: ChunkTerrain, boundsProvider: () => RoamerBounds, opts: { rng?: () => number; x?: number; z?: number; speedFactor?: number } = {}) {
    this.terrain = terrain;
    this.boundsProvider = boundsProvider;
    this.rng = opts.rng ?? Math.random;
    // Boss 战限速只影响位移耗时，不改变地形尺寸、跳跃高度、可选路线和技能时钟。
    const factor = opts.speedFactor ?? 0.5;
    this.speedFactor = Number.isFinite(factor) && factor > 0 ? factor : 0.5;
    this.speedScale = Math.max(0.1, terrain.worldScale);
    this.x = opts.x ?? terrain.cell * 1.5;
    this.z = opts.z ?? terrain.cell * 1.5;
    this.groundY = this.surfaceY(this.x, this.z);
  }

  setTerrain(terrain: ChunkTerrain): void {
    this.terrain = terrain;
    this.route = null; this.actionIndex = 0; this.kind = 'idle'; this.lift = 0;
    this.waitT = 0.25; this.vx = 0; this.vz = 0;
    this.groundY = this.surfaceY(this.x, this.z);
  }

  setEnabled(on: boolean): boolean {
    this.enabled = on;
    if (!on) { this.kind = 'idle'; this.lift = 0; this.vx = 0; this.vz = 0; }
    else if (!this.route) this.waitT = Math.min(this.waitT, 0.15);
    return this.enabled;
  }

  teleport(x: number, z: number): void {
    this.x = x; this.z = z; this.route = null; this.actionIndex = 0;
    this.kind = 'idle'; this.lift = 0; this.vx = 0; this.vz = 0; this.waitT = 0.2;
    this.groundY = this.surfaceY(x, z);
  }

  goTo(x: number, z: number): RoutePlan | null {
    const r = planRoute(this.terrain, { x: this.x, z: this.z }, { x, z }, { jumpAllowed: true });
    if (r.actions.length === 0) return null;
    this.waitT = 0;
    this.route = r; this.actionIndex = 0; this.beginAction(r.actions[0]!);
    return r;
  }

  private surfaceY(x: number, z: number): number {
    return Math.max(this.terrain.heightAt(x, z), this.terrain.waterLevel);
  }

  private targetInBounds(): { x: number; z: number } {
    const b = this.boundsProvider();
    const span = Math.min(b.maxX - b.minX, b.maxZ - b.minZ);
    const minD = Math.max(1.5, span * 0.22);
    const maxD = Math.max(minD + 1, span * 0.82);
    for (let i = 0; i < 16; i++) {
      const x = b.minX + this.rng() * Math.max(1e-3, b.maxX - b.minX);
      const z = b.minZ + this.rng() * Math.max(1e-3, b.maxZ - b.minZ);
      const d = Math.hypot(x - this.x, z - this.z);
      if (d >= minD && d <= maxD) return { x, z };
    }
    return { x: (b.minX + b.maxX) * 0.5, z: (b.minZ + b.maxZ) * 0.5 };
  }

  private chooseRoute(): void {
    let pick: RoutePlan | null = null;
    const maxJump = 28 * this.speedScale;
    for (let k = 0; k < 10 && !pick; k++) {
      const t = this.targetInBounds();
      const r = planRoute(this.terrain, { x: this.x, z: this.z }, t, { jumpAllowed: true });
      if (r.actions.length === 0) continue;
      let jumpMax = 0; for (const a of r.actions) if (a.kind === 'jump') jumpMax = Math.max(jumpMax, a.distance);
      if (jumpMax <= maxJump) { pick = r; break; }
      const noJump = planRoute(this.terrain, { x: this.x, z: this.z }, t, { jumpAllowed: false });
      if (noJump.actions.length > 0) { pick = noJump; break; }
    }
    if (!pick) { this.kind = 'idle'; this.waitT = 0.4; return; }
    this.route = pick; this.actionIndex = 0; this.beginAction(pick.actions[0]!);
  }

  private beginAction(a: MoveAction): void {
    this.actionU = 0; this.lift = 0;
    if (a.kind === 'jump') {
      this.actionPhase = 'squat'; this.squatT = 0;
      this.squatNeed = Math.max(0, Math.round(a.squats ?? 2));
      this.kind = this.squatNeed > 0 ? 'squat' : 'jump';
      this.flightT = 0;
      this.jumpFromX = this.x; this.jumpFromZ = this.z;
      this.jumpFromY = this.surfaceY(this.x, this.z);
      this.jumpToY = this.surfaceY(a.to.x, a.to.z);
      this.flightDur = Math.max(0.4, a.distance / (11 * Math.max(0.15, this.speedScale))) / this.speedFactor;
      let arc = 1.5 * this.speedScale;
      for (let i = 1; i < 28; i++) {
        const u = i / 28;
        const sx = this.x + (a.to.x - this.x) * u, sz = this.z + (a.to.z - this.z) * u;
        const baseY = this.jumpFromY + (this.jumpToY - this.jumpFromY) * u;
        const need = (this.surfaceY(sx, sz) + 0.35 * this.speedScale - baseY) / Math.max(0.08, Math.sin(Math.PI * u));
        arc = Math.max(arc, need);
      }
      this.jumpArc = Math.min(18 * this.speedScale, arc);
    } else {
      this.actionPhase = 'move'; this.kind = a.kind;
    }
    const dx = a.to.x - this.x, dz = a.to.z - this.z;
    if (Math.hypot(dx, dz) > 1e-3) this.facing = Math.atan2(dx, dz);
  }

  private finishAction(): void {
    if (!this.route) return;
    this.actionIndex++;
    if (this.actionIndex >= this.route.actions.length) {
      this.completedRoutes++; this.route = null; this.actionIndex = 0;
      this.kind = 'idle'; this.lift = 0; this.actionPhase = 'move';
      this.waitT = 0.45 + this.rng() * 0.75;
      return;
    }
    this.beginAction(this.route.actions[this.actionIndex]!);
  }

  private moveAlong(a: MoveAction, dt: number, speed: number): void {
    const dx = a.to.x - a.from.x, dz = a.to.z - a.from.z;
    const dist = Math.max(1e-4, Math.hypot(dx, dz));
    const step = Math.min(dist * (1 - this.actionU), speed * dt);
    this.actionU = Math.min(1, this.actionU + step / dist);
    this.x = a.from.x + dx * this.actionU;
    this.z = a.from.z + dz * this.actionU;
    this.groundY = this.surfaceY(this.x, this.z);
    this.lift = 0;
    if (a.kind === 'dash') this.dashDist += step; else this.walkDist += step;
    this.facing = Math.atan2(dx, dz);
    if (this.actionU >= 1) this.finishAction();
  }

  private stepJump(a: MoveAction, dt: number): void {
    if (this.actionPhase === 'squat') {
      this.squatT += dt; this.kind = 'squat'; this.lift = 0;
      this.groundY = this.surfaceY(this.x, this.z);
      if (this.squatT >= Math.max(0.001, this.squatNeed * 0.42)) {
        this.actionPhase = 'flight'; this.flightT = 0; this.kind = 'jump'; this.actionU = 0;
      }
      return;
    }
    this.kind = 'jump';
    this.flightT += dt;
    const prevU = this.actionU;
    const u = Math.min(1, this.flightT / this.flightDur);
    this.actionU = u;
    const sx = this.jumpFromX + (a.to.x - this.jumpFromX) * u;
    const sz = this.jumpFromZ + (a.to.z - this.jumpFromZ) * u;
    const by = this.jumpFromY + (this.jumpToY - this.jumpFromY) * u + Math.sin(Math.PI * u) * this.jumpArc;
    this.x = sx; this.z = sz;
    this.groundY = this.surfaceY(sx, sz);
    this.lift = Math.max(0, by - this.groundY);
    this.jumpDist += Math.hypot(a.to.x - a.from.x, a.to.z - a.from.z) * Math.max(0, u - prevU);
    if (u >= 1) {
      this.x = a.to.x; this.z = a.to.z; this.groundY = this.surfaceY(this.x, this.z); this.lift = 0;
      this.finishAction();
    }
  }

  update(dt: number): void {
    const px = this.x, pz = this.z;
    if (!this.enabled) { this.kind = 'idle'; this.lift = 0; this.vx = 0; this.vz = 0; return; }
    if (this.waitT > 0) {
      this.waitT -= dt; this.kind = 'idle'; this.lift = 0;
      this.groundY = this.surfaceY(this.x, this.z);
      if (this.waitT <= 0) this.chooseRoute();
    } else if (!this.route) {
      this.chooseRoute();
    } else {
      const a = this.route.actions[this.actionIndex];
      if (!a) this.route = null;
      else if (a.kind === 'walk') this.moveAlong(a, dt, 3.0 * this.speedScale * this.speedFactor);
      else if (a.kind === 'dash') this.moveAlong(a, dt, 14.5 * this.speedScale * this.speedFactor);
      else this.stepJump(a, dt);
    }
    if (dt > 1e-4) { this.vx = (this.x - px) / dt; this.vz = (this.z - pz) / dt; }
  }

  getState(): RoamerSnapshot {
    const a = this.route?.actions[this.actionIndex] ?? null;
    const squatAmount = this.kind === 'squat' ? Math.abs(Math.sin(Math.PI * (this.squatT / 0.42))) : 0;
    return {
      x: this.x, z: this.z, groundY: this.groundY, lift: this.lift, y: this.groundY + this.lift,
      facing: this.facing, kind: this.kind, speedFactor: this.speedFactor, actionKind: a?.kind ?? 'idle',
      actionIndex: this.actionIndex, actionCount: this.route?.actions.length ?? 0,
      squatT: this.squatT, squatNeed: this.squatNeed, squatAmount,
      flightU: this.actionPhase === 'flight' ? this.actionU : 0,
      waitT: this.waitT, enabled: this.enabled, completedRoutes: this.completedRoutes,
      walkDist: this.walkDist, dashDist: this.dashDist, jumpDist: this.jumpDist,
      routeActions: this.route?.actions.map(x => x.kind === 'jump' ? `jump(${x.squats ?? 2}蹲)` : x.kind) ?? [],
      vx: this.vx, vz: this.vz, speed: Math.hypot(this.vx, this.vz),
      targetX: this.route?.goal.x ?? this.x, targetZ: this.route?.goal.z ?? this.z,
    };
  }
}
