import type { RouteTerrain } from '../src/core/movement/routePlanner';
import type { ChaseConfig, TargetSnapshot } from '../src/core/chase/chaseTypes';
import { DEFAULT_CHASE_CONFIG } from '../src/core/chase/chaseTypes';
import { planChaseRoute } from '../src/core/chase/chasePlanner';
import { ChaseDirector } from '../src/core/chase/chaseDirector';
import { ChunkTerrain } from '../src/core/terrain/terrainChunks';
import { planRoute } from '../src/core/movement/routePlanner';

class FlatTerrain implements RouteTerrain {
  readonly cell = 1.3333; readonly stepHeight = 0.5;
  constructor(private readonly platform: { x0: number; x1: number; h: number } | null = null) {}
  heightAt(x: number, _z: number): number { if (this.platform && x >= this.platform.x0 && x <= this.platform.x1) return this.platform.h; return 0; }
  kindAt(x: number, _z: number) { if (this.platform && x >= this.platform.x0 && x <= this.platform.x1) return 'plateau' as const; return 'flat' as const; }
  lineOfSight(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) {
    for (let i = 1; i < 20; i++) { const u = i / 20; if (this.heightAt(a.x + (b.x - a.x) * u, a.z + (b.z - a.z) * u) + 0.05 > a.y + (b.y - a.y) * u) return { visible: false }; }
    return { visible: true };
  }
  segmentBlocked(a: { x: number; z: number }, b: { x: number; z: number }) {
    const dist = Math.hypot(b.x - a.x, b.z - a.z); const n = Math.max(1, Math.ceil(dist / 0.1));
    let prev = this.heightAt(a.x, a.z); let mr = 0, md = 0;
    for (let i = 1; i <= n; i++) { const u = i / n; const h = this.heightAt(a.x + (b.x - a.x) * u, a.z + (b.z - a.z) * u); const r = h - prev; mr = Math.max(mr, r); md = Math.max(md, -r); if (r > this.stepHeight + 1e-4) return { blocked: true, needJump: true, maxRise: mr, maxDrop: md, at: { x: a.x + (b.x - a.x) * u, z: a.z + (b.z - a.z) * u, h }, blockedDir: 'up' as const }; if (-r > this.stepHeight + 1e-4) return { blocked: true, needJump: true, maxRise: mr, maxDrop: md, at: { x: a.x + (b.x - a.x) * u, z: a.z + (b.z - a.z) * u, h }, blockedDir: 'down' as const }; prev = h; }
    return { blocked: false, needJump: false, maxRise: mr, maxDrop: md };
  }
}
const cfg: ChaseConfig = { ...DEFAULT_CHASE_CONFIG, farJumpDist: 8, dashMin: 2.5, dashMax: 8, attackLead: 0.2 };
let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, data?: unknown) => { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, JSON.stringify(data)); } };
const caps = { canJump: true, canDash: true };
const T = (x: number, z = 0, vx = 0, vz = 0): TargetSnapshot => ({ x, z, groundY: 0, vx, vz, speed: Math.hypot(vx, vz), alive: true });
const flat = new FlatTerrain();

// ---- planner priorities ----
{
  const r = planChaseRoute(flat, { x: 0, z: 0 }, { x: 18, z: 0 }, T(18), cfg, caps, 'jump');
  ok('far 18m clear -> first jump JUMP_FAR to stand-off + follow dash', r.actions[0]?.kind === 'jump' && r.actions[0]?.reason === 'JUMP_FAR' && r.actions[0]?.squats === 2 && r.actions[0]?.distance === 12.5 && r.actions[1]?.kind === 'dash' && r.actions[1]?.distance === 5.5, r.actions);
}
{
  const r = planChaseRoute(flat, { x: 0, z: 0 }, { x: 5, z: 0 }, T(5), cfg, caps, 'dash');
  ok('mid 5m clear -> DASH_MID', r.actions.length === 1 && r.actions[0]?.kind === 'dash' && r.actions[0]?.reason === 'DASH_MID', r.actions);
}
{
  const r = planChaseRoute(flat, { x: 0, z: 0 }, { x: 1.5, z: 0 }, T(1.5), cfg, caps, 'walk');
  ok('near 1.5m -> WALK_NEAR', r.actions.length === 1 && r.actions[0]?.kind === 'walk' && r.actions[0]?.reason === 'WALK_NEAR', r.actions);
}
{
  const plat = new FlatTerrain({ x0: 1.5, x1: 4.5, h: 1.5 });
  const r = planChaseRoute(plat, { x: 0, z: 0 }, { x: 3, z: 0 }, T(3), cfg, caps, 'jump');
  ok('3m with +1.5m platform -> JUMP_HEIGHT_UP landing on top', r.actions[0]?.kind === 'jump' && r.actions[0]?.reason === 'JUMP_HEIGHT_UP' && r.actions[0]?.squats === 2 && Math.abs(r.actions[0]!.to.y - 1.5) < 1e-6, r.actions);
}
{
  const plat = new FlatTerrain({ x0: 1.5, x1: 4.5, h: 1.5 });
  const r = planChaseRoute(plat, { x: 0, z: 0 }, { x: 3, z: 0 }, T(3), cfg, { canJump: false, canDash: true }, 'detour');
  ok('blocked + canJump=false -> DETOUR walk or explicit reject', r.rejectReason === 'blocked_no_route' || (r.actions.length > 0 && r.actions.every(a => a.kind === 'walk') && r.actions[0]?.reason === 'DETOUR'), { actions: r.actions, reject: r.rejectReason });
}
{
  const r = planChaseRoute(flat, { x: 0, z: 0 }, { x: 18, z: 0 }, T(18), cfg, { canJump: false, canDash: true }, 'dash');
  ok('far clear + canJump=false -> fallback DASH', r.actions[0]?.kind === 'dash', r.actions);
}
{
  const r = planChaseRoute(flat, { x: 0, z: 0 }, { x: 8.2, z: 0 }, T(8.2), cfg, caps, 'jump');
  ok('just over far threshold 8.2m -> JUMP_FAR', r.actions[0]?.reason === 'JUMP_FAR', r.actions);
}
{
  const r = planChaseRoute(flat, { x: 0, z: 0 }, { x: 0.2, z: 0 }, T(0.2), cfg, caps, 'walk');
  ok('inside stopDist -> no move', r.actions.length === 0, r.actions);
}

// ---- director: attack / align / hysteresis ----
const robot = (x: number, z: number, yaw = 0, notReadyReason: string | null = null) => ({ x, z, y: 0, yaw, notReadyReason });
const allCaps = (reach = 1.05) => ({ canAttack: true, canJump: true, canDash: true, canTurn: true, weaponReach: reach });
{
  const d = new ChaseDirector(flat, cfg);
  const dec = d.update(0.016, { dt: 0.016, robot: robot(0, 0, 0), target: T(1.0, 0), caps: allCaps(1.05) });
  ok('in reach + facing -> ATTACK', dec.type === 'attack' && dec.reason === 'ATTACK' && dec.aim !== undefined && dec.committed, dec);
  // committed attack must not be replaced while target moves
  const dec2 = d.update(0.3, { dt: 0.3, robot: robot(0, 0, 0), target: T(4, 1), caps: allCaps(1.05) });
  ok('attack commit protected', dec2.type === 'attack' && dec2.actionId === dec.actionId, { a: dec.actionId, b: dec2.actionId });
  d.completeAction();
  const dec3 = d.update(0.016, { dt: 0.016, robot: robot(0, 0, 0), target: T(4, 1), caps: allCaps(1.05) });
  ok('after attack complete -> move replan (dash/walk/jump)', dec3.type !== 'attack', dec3);
}
{
  const d = new ChaseDirector(flat, cfg);
  const dec = d.update(0.016, { dt: 0.016, robot: robot(0, 0, Math.PI), target: T(1.0, 0), caps: allCaps(1.05) });
  ok('in reach but wrong yaw -> TURN ATTACK_ALIGN with negative delta', dec.type === 'turn' && dec.reason === 'ATTACK_ALIGN' && dec.action?.kind === 'turn' && (dec.action.turnDelta ?? 0) < 0, dec);
  d.completeAction();
  const d2 = new ChaseDirector(flat, cfg);
  const turnOnly = d2.update(0.016, { dt: 0.016, robot: robot(0, 0, Math.PI), target: T(1.0, 0), caps: allCaps(1.05) });
  d2.completeAction();
  const dec2 = d2.update(0.016, { dt: 0.016, robot: robot(0, 0, 0), target: T(1.0, 0), caps: allCaps(1.05) });
  ok('aligned next tick -> ATTACK', turnOnly.type === 'turn' && dec2.type === 'attack', { turnOnly, dec2 });
}
{
  const d = new ChaseDirector(flat, cfg);
  const a = d.update(0.016, { dt: 0.016, robot: robot(0, 0, 0), target: T(1.0, 0), caps: allCaps(1.0) });
  d.completeAction();
  const b = d.update(0.016, { dt: 0.016, robot: robot(0, 0, 0), target: T(1.3, 0), caps: allCaps(1.0) }); // reach+hyst 1.35
  ok('attack hysteresis keeps ATTACK at reach+0.3', a.type === 'attack' && b.type === 'attack', { a: a.type, b: b.type });
  d.completeAction();
  const c = d.update(0.016, { dt: 0.016, robot: robot(0, 0, 0), target: T(1.5, 0), caps: allCaps(1.0) });
  ok('leaves attack beyond hysteresis', c.type !== 'attack', c);
}

// ---- director: priorities / far jump / commitments ----
{
  const d = new ChaseDirector(flat, cfg);
  const dec = d.update(0.016, { dt: 0.016, robot: robot(0, 0, 0), target: T(18, 0), caps: allCaps(1.05) });
  ok('director far 18m -> JUMP_FAR committed squats2', dec.type === 'jump' && dec.reason === 'JUMP_FAR' && dec.action?.squats === 2 && dec.committed, dec);
  const id = dec.actionId; const rc = dec.replanCount;
  let protectedOk = true;
  for (let i = 0; i < 5; i++) {
    const hold = d.update(0.1, { dt: 0.1, robot: robot(0, 0, 0), target: T(18, i * 0.5, 0, 5), caps: allCaps(1.05) });
    if (hold.type !== 'jump' || hold.actionId !== id || d.getSnapshot().replanCount !== rc) protectedOk = false;
  }
  ok('commit protected while target moves', protectedOk, { id, rc });
  d.completeAction();
  const after = d.update(0.016, { dt: 0.016, robot: robot(0, 0, 0), target: T(18, 2.5, 0, 5), caps: allCaps(1.05) });
  ok('after jump complete follows planned route next action and predicts moving target (z>0)', after.type !== 'hold' && after.type !== 'recover' && after.predicted.z > 0, { after, snap: d.getSnapshot() });
}
{
  const d = new ChaseDirector(flat, cfg);
  const dec = d.update(0.016, { dt: 0.016, robot: robot(0, 0, 0), target: T(5, 0), caps: allCaps(1.05) });
  ok('director mid 5m -> DASH_MID', dec.type === 'dash' && dec.reason === 'DASH_MID', dec);
}
{
  const d = new ChaseDirector(flat, cfg);
  const dec = d.update(0.016, { dt: 0.016, robot: robot(0, 0, 0), target: T(1.5, 0), caps: allCaps(1.05) });
  ok('director near 1.5m (outside reach, below dashMin) -> WALK_NEAR', dec.type === 'walk' && dec.reason === 'WALK_NEAR' && !dec.committed, dec);
}
{
  const d = new ChaseDirector(flat, cfg);
  const dec = d.update(0.016, { dt: 0.016, robot: robot(0, 0, 0, 'fallen'), target: T(18, 0), caps: allCaps(1.05) });
  ok('safety gate not ready -> RECOVER', dec.type === 'recover' && dec.reason === 'RECOVER', dec);
  const hold = d.update(0.016, { dt: 0.016, robot: robot(0, 0, 0), target: null, caps: allCaps(1.05) });
  ok('no target -> HOLD', hold.type === 'hold' && hold.reason === 'HOLD', hold);
}
// moving target replan cadence (walk, no dash/jump)
{
  const noMoveCaps = { canAttack: true, canJump: false, canDash: false, canTurn: true, weaponReach: 0.4 };
  const d = new ChaseDirector(flat, cfg);
  const r0 = d.update(0.05, { dt: 0.05, robot: robot(0, 0, 0), target: T(3, 0, 0, 1), caps: noMoveCaps });
  const rc0 = d.getSnapshot().replanCount;
  const r1 = d.update(0.05, { dt: 0.05, robot: robot(0, 0, 0), target: T(3, 0.05, 0, 1), caps: noMoveCaps });
  ok('walk stays on current action before replan interval', r0.type === 'walk' && r1.actionId === r0.actionId && d.getSnapshot().replanCount === rc0, { r0, r1, rc0 });
  const r2 = d.update(0.25, { dt: 0.25, robot: robot(0, 0, 0), target: T(3, 0.3, 0, 1), caps: noMoveCaps });
  ok('walk replans after interval with predicted goal', r2.type === 'walk' && d.getSnapshot().replanCount === rc0 + 1 && r2.predicted.z > 0.1, { r2, snap: d.getSnapshot() });
  const r3 = d.update(0.05, { dt: 0.05, robot: robot(0, 0, 0), target: T(3, 2.2, 0, 1), caps: noMoveCaps });
  ok('walk replans on target shift > 1.6m', r3.type === 'walk' && d.getSnapshot().replanCount === rc0 + 2, { r3, snap: d.getSnapshot() });
}
// stuck detection
{
  const noMoveCaps = { canAttack: true, canJump: false, canDash: false, canTurn: true, weaponReach: 0.4 };
  const d = new ChaseDirector(flat, cfg);
  for (let i = 0; i < 12; i++) d.update(0.2, { dt: 0.2, robot: robot(0, 0, 0), target: T(3, 0), caps: noMoveCaps });
  ok('stationary robot triggers stuck count', d.getSnapshot().stuckCount >= 1, d.getSnapshot().stuckCount);
}
// real scaled chunk terrain integration
{
  const t = new ChunkTerrain({ seed: 3009, worldScale: 1 / 3 });
  let best: any = null;
  for (const c of t.chunksAround(0, 0, 1)) {
    const ch = t.chunkAt(c.cx, c.cz);
    for (let lz = 1; lz <= 13; lz++) for (let lx = 1; lx <= 13; lx++) {
      const h = ch.heights[lz * 15 + lx]!;
      if (!best || h > best.h) best = { h, x: (c.cx * 15 + lx + 0.5) * t.cell, z: (c.cz * 15 + lz + 0.5) * t.cell };
    }
  }
  const d = new ChaseDirector(t, { ...cfg, attackHysteresis: 0.35 });
  const dec = d.update(0.016, { dt: 0.016, robot: robot(0, 0, 0), target: { x: best.x, z: best.z, groundY: best.h, vx: 0, vz: 0, speed: 0, alive: true }, caps: allCaps(1.0) });
  ok('scaled ChunkTerrain: high target first faces it (JUMP_ALIGN) or jumps with 2 squats', (dec.type === 'jump' && dec.action?.squats === 2) || (dec.type === 'turn' && dec.reason === 'JUMP_ALIGN'), { best, dec });
  const far = planChaseRoute(t, { x: 0, z: 0 }, { x: 12, z: 0 }, T(12), cfg, caps, 'jump');
  ok('scaled ChunkTerrain: 12m across chunks -> first action jump', far.actions[0]?.kind === 'jump' && far.actions[0]?.squats === 2, far.actions);
}

console.log(`\nSUMMARY pass=${pass} fail=${fail}`);
if (fail) process.exitCode = 1;
