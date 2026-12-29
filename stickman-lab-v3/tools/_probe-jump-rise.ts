import './_env-web';
import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SquatRuntime } from '../src/core/squatRuntime';
import { resetBaseTable } from '../src/core/servo/baseTable';
import { resetRescueState } from '../src/core/servo/rescue';
import { supportCleanReset } from '../src/core/servo/supportClean';
import { DEFAULT_STAGE2_BASELINE, setStage2Baseline } from '../src/core/servo/stage2Baseline';
import {
  DEFAULT_STAGE2_PHASE_VECTOR, stage2PhaseFromVector, setStage2PhaseTable,
} from '../src/core/servo/stage2PhaseTable';
import { freezeUpperStep } from '../src/core/servo/rescue';

const g = globalThis as typeof globalThis & {
  __PROBE_ARGS?: string[];
  __SQC_WEB_SEED?: number;
  __PRED_OFF_RT?: boolean;
  __SQC_STAGE0?: { feet: Array<{ footX: number; footY: number; footZ: number; contact: boolean; fz: number }> };
  __SQC_BOUNCE_ACTIVE?: unknown;
  __SQC_BOUNCE_OUT?: unknown;
  __SQC_RISE_CMD?: { p?: number; done?: number };
  __SQC_JUMP_STATE?: { phase?: string; p?: number; jumpT?: number };
  __SQC_JUMP_ACTIVE?: unknown;
  __SQC_RISE_MODE?: unknown;
  __SQC_COURT_STATE?: unknown;
  __SQC_CMD_PD?: { cmd?: string };
  __SQC_FAST_STAND?: unknown;
};
const [descArg = '1.0', limitArg = '20', seedArg = '3009', autoArg = '1'] = g.__PROBE_ARGS ?? [];
const descentT = Number(descArg) || 1.0;
const limit = Number(limitArg) || 20;
const seed = Number(seedArg) || 3009;
g.__SQC_WEB_SEED = seed;
g.__PRED_OFF_RT = true;
process.env.V3_AR_MODE ??= 'assist';
let rng = (seed * 100 + 1) >>> 0;
Math.random = () => {
  rng = (rng + 0x6d2b79f5) >>> 0;
  let t = Math.imul(rng ^ (rng >>> 15), 1 | rng);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const report = console.log;
console.log = () => {};
setStage2Baseline(DEFAULT_STAGE2_BASELINE);
setStage2PhaseTable(stage2PhaseFromVector(DEFAULT_STAGE2_PHASE_VECTOR));
resetBaseTable();
const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
supportCleanReset();
resetRescueState();
ctl.actions.idleEnabled = false;
process.env.SQD_T = String(descentT);
process.env.SQC_AUTO_RISE_ENABLE = autoArg === '1' ? '1' : '0';
const rt = new SquatRuntime(w, ctl);
rt.start();
const body = w.body;
const ang = (n: string, ax: number) => { const i = body.dofByName(n, ax); return i >= 0 ? body.dofs[i]!.angle : NaN; };
const logs: string[] = [];
let minComY = 9, maxComY = 0, maxVy = -9, maxX = 0;
let prevContact = true;
let ai = 0;
const t0 = w.clock;
let finished = false;
for (let i = 0; i < Math.round(limit / w.dt); i++) {
  freezeUpperStep(w.body as never, ctl.warner.manual as never);
  const r = rt.step();
  const t = w.clock - t0;
  const com = ctl.sensors.com;
  const comV = ctl.sensors.comVel;
  minComY = Math.min(minComY, com[1]!);
  maxComY = Math.max(maxComY, com[1]!);
  maxVy = Math.max(maxVy, comV[1]!);
  maxX = Math.max(maxX, Math.abs(com[0]!));
  const st0 = g.__SQC_STAGE0;
  const feet = st0?.feet ?? [];
  const anyC = feet.some((f) => f.contact);
  if (prevContact && !anyC) logs.push(`LIFTOFF t=${t.toFixed(2)} comY=${com[1]!.toFixed(3)} vy=${comV[1]!.toFixed(2)} feetY=${feet.map((f) => f.footY.toFixed(3))}`);
  if (!prevContact && anyC) logs.push(`TOUCHDOWN t=${t.toFixed(2)} comY=${com[1]!.toFixed(3)} vy=${comV[1]!.toFixed(2)} feetY=${feet.map((f) => f.footY.toFixed(3))}`);
  prevContact = anyC;
  {
    const jp = g.__SQC_JUMP_STATE?.phase ?? null;
    const gPrev = g as unknown as { __prevJp?: string | null };
    if (jp && jp !== gPrev.__prevJp) {
      gPrev.__prevJp = jp;
      const cur = g.__SQC_JUMP_STATE;
      const dbg = body.dofs
        .filter((d) => /^(hip|knee|foot|spine|neck)/.test(d.name))
        .map((d) => `${d.name}.${d.axis}:${d.angle.toFixed(3)}@${d.vel.toFixed(1)}`);
      const seg = (key: string): string => {
        const bi = body.indexByKey.get(key);
        if (bi === undefined) return `${key}:none`;
        const q = body.bodies[bi]!.rotation();
        const n = Math.hypot(q.x, q.y, q.z, q.w) || 1;
        const x = q.x / n, y = q.y / n, z = q.z / n, ww = q.w / n;
        const xx = { x: 1 - 2 * (y * y + z * z), y: 2 * (x * y + ww * z) };
        const yy = { x: 2 * (x * y - ww * z), y: 1 - 2 * (x * x + z * z) };
        return `${key}:x(${xx.x.toFixed(2)},${xx.y.toFixed(2)})y(${yy.x.toFixed(2)},${yy.y.toFixed(2)})`;
      };
      logs.push(`JPHASE ${jp} t=${t.toFixed(3)} p=${cur?.p} segs[${['thigh_l', 'shin_l', 'foot_l', 'torso', 'spine4'].map(seg).join(' ')}] ` + dbg.join(' '));
      const gx = globalThis as unknown as { __SQC_DIRECT_DBG?: unknown; __SQC_FINAL_WRITER?: Record<string, string>; __SQC_CMD_PD?: unknown; __SQC_STAGE1_FINALS?: unknown };
      const led = ['spine1/2', 'spine2/2', 'spine3/2', 'hip_l/2', 'knee_l/2', 'foot_l/2'].map((k) => {
        const [nm, ax] = k.split('/'); const i = body.dofByName(nm!, Number(ax));
        const l = i >= 0 ? w.executor.ledger[i] : null;
        return `${k}:cmd${l?.cmd.toFixed(1)}/app${l?.applied.toFixed(1)}/q${i >= 0 ? body.dofs[i]!.angle.toFixed(3) : '?'}`;
      }).join(' ');
      logs.push(`JDBG ${jp} T=${t.toFixed(3)} direct=${JSON.stringify(gx.__SQC_DIRECT_DBG)} fw=${JSON.stringify(gx.__SQC_FINAL_WRITER)} led[${led}] cmd=${JSON.stringify(gx.__SQC_CMD_PD)} s1=${JSON.stringify(gx.__SQC_STAGE1_FINALS)}`);
    }
  }
  if (ai++ % 6 === 0) {
    logs.push(JSON.stringify({
      t: +t.toFixed(2), comY: +com[1]!.toFixed(3), vy: +comV[1]!.toFixed(2), comX: +com[0]!.toFixed(2), comZ: +com[2]!.toFixed(2),
      fz: feet.map((f) => Math.round(f.fz)), ftY: feet.map((f) => +f.footY.toFixed(3)), ftX: feet.map((f) => +f.footX.toFixed(3)), ftZ: feet.map((f) => +f.footZ.toFixed(3)), c: feet.map((f) => f.contact ? 1 : 0),
      ftTilt: feet.map((f) => +(f.footTilt ?? 0).toFixed(3)),
      ftOrient: feet.map((f) => [+(f.footWorldRoll ?? 0).toFixed(3), +(f.footWorldPitch ?? 0).toFixed(3), +(f.footRelRoll ?? 0).toFixed(3), +(f.footRelPitch ?? 0).toFixed(3)]),
      hip: [+ang('hip_l', 2).toFixed(2), +ang('hip_r', 2).toFixed(2)], knee: [+ang('knee_l', 2).toFixed(2), +ang('knee_r', 2).toFixed(2)],
      ankle: [+ang('foot_l', 2).toFixed(2), +ang('foot_r', 2).toFixed(2)],
      act: ctl.actions.status.id, ph: ctl.actions.status.phase, handoff: r.handoff, court: rt.court ? (rt.court.released ? 'rel' : 'hold') : null,
      rise: g.__SQC_RISE_CMD ? { p: g.__SQC_RISE_CMD.p, done: g.__SQC_RISE_CMD.done } : null,
      bounce: g.__SQC_BOUNCE_ACTIVE ?? 0, bo: g.__SQC_BOUNCE_OUT ?? null,
      js: g.__SQC_JUMP_STATE ? { ph: g.__SQC_JUMP_STATE.phase, p: g.__SQC_JUMP_STATE.p, jt: g.__SQC_JUMP_STATE.jumpT } : null,
      parts: Object.fromEntries(['torso', 'thigh_l', 'shin_l', 'foot_l'].map((k) => {
        const bi = body.indexByKey.get(k);
        const p = bi !== undefined ? body.bodies[bi]!.translation() : { x: 0, y: 0, z: 0 };
        return [k, [+p.x.toFixed(3), +p.y.toFixed(3)]];
      })),
      j01: ['hip_l', 'knee_l', 'foot_l'].flatMap((n) => [0, 1].map((ax) => +ang(n, ax).toFixed(3))),
      cmd: g.__SQC_CMD_PD?.cmd ?? null, fin: rt.finished,
      tilt: [+ctl.sensors.torsoTilt[0]!.toFixed(2), +ctl.sensors.torsoTilt[1]!.toFixed(2)], yaw: +(typeof (globalThis as { __SQC_TORSO_TASK?: { pitch?: number } }).__SQC_TORSO_TASK?.pitch === 'number' ? 0 : 0),
    }));
  }
  if (rt.finished) { finished = true; logs.push(`FINISHED t=${t.toFixed(2)} comY=${com[1]!.toFixed(3)}`); break; }
  if (r.court?.fall != null && r.court.fall >= 0) { logs.push(`COURT_FALL t=${t.toFixed(2)} reason=${r.court.reason} comY=${com[1]!.toFixed(3)}`); break; }
  if (com[1]! < 0.3) { logs.push(`LOW t=${t.toFixed(2)} comY=${com[1]!.toFixed(3)}`); break; }
}
// stand a bit after finish
if (finished) {
  const tF = w.clock - t0;
  for (let i = 0; i < Math.round((Number(process.env.JUMP_PROBE_STAND_S) || 3) / w.dt); i++) {
    w.advance(1);
    const com = ctl.sensors.com;
    if (i % 30 === 0) {
      const feet = g.__SQC_STAGE0?.feet ?? [];
      logs.push(JSON.stringify({
        t: +(w.clock - t0).toFixed(2), comY: +com[1]!.toFixed(3), vy: +ctl.sensors.comVel[1]!.toFixed(2), comX: +com[0]!.toFixed(3), comZ: +com[2]!.toFixed(3),
        ftX: feet.map((f) => +f.footX.toFixed(3)), ftZ: feet.map((f) => +f.footZ.toFixed(3)),
        tilt: [+ctl.sensors.torsoTilt[0]!.toFixed(2), +ctl.sensors.torsoTilt[1]!.toFixed(2)],
        fz: feet.map((f) => Math.round(f.fz)), c: feet.map((f) => f.contact ? 1 : 0),
        hip: [+ang('hip_l', 2).toFixed(2), +ang('hip_r', 2).toFixed(2)], knee: [+ang('knee_l', 2).toFixed(2), +ang('knee_r', 2).toFixed(2)],
        bounce: g.__SQC_BOUNCE_ACTIVE ?? 0, cmd: (globalThis as { __SQC_CMD_PD?: { cmd?: string } }).__SQC_CMD_PD?.cmd ?? null, stand: tF >= 0 ? 1 : 0,
      }));
    }
    if (com[1]! < 0.3) { logs.push(`LOW_AFTER_FINISH t=${(w.clock - t0).toFixed(2)} comY=${com[1]!.toFixed(3)}`); break; }
  }
  const com = ctl.sensors.com;
  logs.push(`AFTER3S comY=${com[1]!.toFixed(3)} comX=${com[0]!.toFixed(2)} comZ=${com[2]!.toFixed(2)}`);
}
report(JSON.stringify({ descentT, autoRise: autoArg, sim: +(w.clock - t0).toFixed(2), finished, minComY: +minComY.toFixed(3), maxComY: +maxComY.toFixed(3), maxVy: +maxVy.toFixed(2), maxX: +maxX.toFixed(2), logs }, null, 1));
