import './_env-web';
import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { resetBaseTable } from '../src/core/servo/baseTable';
import { resetRescueState } from '../src/core/servo/rescue';
import { supportCleanReset } from '../src/core/servo/supportClean';
import { DEFAULT_STAGE2_BASELINE, setStage2Baseline } from '../src/core/servo/stage2Baseline';
import { DEFAULT_STAGE2_PHASE_VECTOR, stage2PhaseFromVector, setStage2PhaseTable } from '../src/core/servo/stage2PhaseTable';
import { createDashWall } from '../src/core/dashWall';
import { DashRuntime } from '../src/core/dashRuntime';
import { createDashBullet } from '../src/core/dashBullet';

const g = globalThis as typeof globalThis & { __PROBE_ARGS?: string[] };
const [distArg = '1.05'] = g.__PROBE_ARGS ?? [];
setStage2Baseline(DEFAULT_STAGE2_BASELINE); setStage2PhaseTable(stage2PhaseFromVector(DEFAULT_STAGE2_PHASE_VECTOR)); resetBaseTable();
const w = new World(); const ctl = new ControlModule(w, { postureTone: 8 }); supportCleanReset(); resetRescueState(); ctl.actions.idleEnabled = false;
w.controller = ctl; w.reset();
for (let i = 0; i < 360; i++) w.advance(1);
const c0 = new Float64Array(3); w.body.com(c0);
const wall = createDashWall(w, c0[0]! + Number(distArg));
const rt = new DashRuntime(w, ctl, { wall });
rt.start();
const log: unknown[] = [];
const p = (k: string) => { const bi = w.body.indexByKey.get(k); if (bi === undefined) return null; const t = w.body.bodies[bi]!.translation(); return [+t.x.toFixed(3), +t.y.toFixed(3), +t.z.toFixed(3)]; };
let t0 = w.clock, lastPhase = '', endT: number | null = null, endReason: string | null = null, bulletFired = false, bullet: ReturnType<typeof createDashBullet> | null = null;
for (let i = 0; i < Math.round(32 / w.dt); i++) {
  if (!rt.finished) {
    rt.step();
    const st = (globalThis as { __SQC_DASH_STATE?: { phase?: string } }).__SQC_DASH_STATE;
    if (st?.phase && st.phase !== lastPhase) { lastPhase = st.phase!; log.push({ t: +(w.clock - t0).toFixed(2), phase: st.phase, com: (() => { const c = new Float64Array(3); w.body.com(c); return [+c[0].toFixed(3), +c[1].toFixed(3), +c[2].toFixed(3)]; })(), hands: [p('hand_l'), p('hand_r')] }); }
    if (rt.finished) { endT = +(w.clock - t0).toFixed(2); endReason = rt.end; const c = new Float64Array(3); w.body.com(c); log.push({ endT, reason: endReason, com: [+c[0].toFixed(3), +c[1].toFixed(3), +c[2].toFixed(3)], state: (globalThis as { __SQC_DASH_STATE?: unknown }).__SQC_DASH_STATE }); }
    if (process.env.KILL_SERVO === '1' && !bulletFired && st?.phase === 'dash' && (st as { dashT?: number }).dashT! > 0.35) {
      bulletFired = true;
      w.controller = null;
      log.push({ killedServo: true });
    }
    if (process.env.FIRE_IMPULSE === '1' && !bulletFired && st?.phase === 'dash' && (st as { dashT?: number }).dashT! > 0.35) {
      bulletFired = true;
      const ti = w.body.indexByKey.get('torso')!;
      w.body.bodies[ti]!.applyImpulse({ x: -80, y: 50, z: 0 }, true);
      log.push({ firedImpulse: true });
    }
    if (process.env.FIRE_BULLET === '1' && !bulletFired && st?.phase === 'dash' && (st as { dashT?: number }).dashT! > 0.35) {
      bulletFired = true;
      const bi = w.body.indexByKey.get('spine3') ?? w.body.indexByKey.get('torso')!;
      const tp = w.body.bodies[bi]!.translation();
      bullet = createDashBullet(w, { x: tp.x + 0.9, y: tp.y + 0.15, z: 0.85 }, { x: tp.x + 0.12, y: tp.y, z: 0 }, 26, 0.07);
      rt.setBullet(bullet.collider, bullet.dir);
      log.push({ firedBullet: true, atCom: [+tp.x.toFixed(3), +tp.y.toFixed(3), +tp.z.toFixed(3)], dir: bullet.dir });
      (globalThis as { __PROBE_BULLET?: unknown }).__PROBE_BULLET = bullet;
    }
    if (i % 120 === 0) {
      const c = new Float64Array(3); w.body.com(c);
      log.push({ t: +(w.clock - t0).toFixed(2), sample: true, com: [+c[0].toFixed(3), +c[1].toFixed(3), +c[2].toFixed(3)], v: [+ctl.sensors.comVel[0].toFixed(2), +ctl.sensors.comVel[1].toFixed(2), +ctl.sensors.comVel[2].toFixed(2)], hands: [p('hand_l'), p('hand_r')], fz: [Math.round(w.body.footNormalForce('l', w.dt)), Math.round(w.body.footNormalForce('r', w.dt))] });
    }
  } else {
    // let ragdoll fall naturally
    w.advance(1);
    if ((w.clock - t0) > (endT ?? 0) + 1.6) break;
  }
}
const cEnd = new Float64Array(3); w.body.com(cEnd);
log.push({ after: 1.6, com: [+cEnd[0].toFixed(3), +cEnd[1].toFixed(3), +cEnd[2].toFixed(3)], controller: !!w.controller, endT, endReason, wallX: wall.faceX });
console.log(JSON.stringify({ dist: Number(distArg), log }, null, 1));
