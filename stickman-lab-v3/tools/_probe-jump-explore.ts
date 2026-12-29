import './_boot';
import './_env-web';
import { ControlModule } from '../src/core/control';
import { World } from '../src/core/world';
import { worldAngles } from '../src/core/singleLegServo/singleLegFootPath';

const g = globalThis as typeof globalThis & {
  __PROBE_ARGS?: string[];
  __SQC_WEB_SEED?: number;
  __PRED_OFF_RT?: boolean;
  __SQC_STAGE0?: { feet?: Array<{ footX: number; footY: number; footZ: number; contact: boolean; fz: number }> };
  __SQC_BOUNCE_ACTIVE?: unknown;
  __SQC_BOUNCE_OUT?: unknown;
  __SQC_FAST_PREP?: unknown;
};
const [modeArg = 'actionsquat', seedArg = '3009', limitArg = '8'] = g.__PROBE_ARGS ?? [];
const seed = Number(seedArg) || 3009;
const limit = Number(limitArg) || 8;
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
const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
ctl.actions.idleEnabled = false;
w.controller = ctl;
w.reset();
const body = w.body;
const torso = body.bodies[body.indexByKey.get('torso')!]!;
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const yawOf = (rb: { rotation(): { x: number; y: number; z: number; w: number } }): number => worldAngles(rb.rotation())[1];
const ang = (n: string, ax: number) => { const i = body.dofByName(n, ax); return i >= 0 ? body.dofs[i]!.angle : NaN; };
const start = w.clock;
let played = false;
let minComY = 9;
let maxComY = 0;
let maxVy = -9;
let ai = 0;
const logs: string[] = [];
let peakAir = 0;
let airStart = -1;
let airEnd = -1;
let landT = -1;
let prevContact = true;
while (w.clock - start < limit) {
  if (!played && w.clock - start >= 2.0) {
    played = true;
    if (modeArg === 'actionsquat') ctl.actions.play('squatRise');
    else if (modeArg === 'push') ctl.actions.play('pushRise');
    else if (modeArg === 'jump') {
      const anyG = globalThis as unknown as { __SQC_PLAY_JUMP?: () => void };
      if (typeof anyG.__SQC_PLAY_JUMP === 'function') anyG.__SQC_PLAY_JUMP();
      else ctl.actions.play('jump' as never);
    }
  }
  w.advance(1);
  if (!played) continue;
  const com = ctl.sensors.com;
  const comV = ctl.sensors.comVel;
  minComY = Math.min(minComY, com[1]!);
  maxComY = Math.max(maxComY, com[1]!);
  maxVy = Math.max(maxVy, comV[1]!);
  const st0 = g.__SQC_STAGE0;
  const feet = st0?.feet ?? [];
  const anyContact = feet.some((f) => f.contact);
  const bothContact = feet.length >= 2 && feet.every((f) => f.contact);
  const clear = feet.length >= 2 ? Math.min(feet[0]!.footY, feet[1]!.footY) : 0;
  if (!bothContact && airStart < 0) airStart = w.clock - start;
  if (!bothContact) {
    if (landT < 0) landT = w.clock - start;
    peakAir = Math.max(peakAir, com[1]!);
  }
  if (bothContact && airStart >= 0 && airEnd < 0) airEnd = w.clock - start;
  if (prevContact && !anyContact) logs.push(`LIFTOFF t=${(w.clock - start).toFixed(2)} comY=${com[1]!.toFixed(3)} vy=${comV[1]!.toFixed(2)} footY=${clear.toFixed(3)}`);
  if (!prevContact && anyContact) logs.push(`TOUCHDOWN t=${(w.clock - start).toFixed(2)} comY=${com[1]!.toFixed(3)} vy=${comV[1]!.toFixed(2)} footY=${clear.toFixed(3)}`);
  prevContact = anyContact;
  if (ai++ % 6 === 0) {
    logs.push(JSON.stringify({
      t: +(w.clock - start).toFixed(2),
      act: ctl.actions.status.id, ph: ctl.actions.status.phase, active: ctl.actions.status.active ? 1 : 0,
      comY: +com[1]!.toFixed(3), comVy: +comV[1]!.toFixed(2), comX: +com[0]!.toFixed(2), comZ: +com[2]!.toFixed(2),
      fz: feet.map((f) => Math.round(f.fz)), ftY: feet.map((f) => +f.footY.toFixed(3)), contact: feet.map((f) => f.contact ? 1 : 0),
      bounce: g.__SQC_BOUNCE_ACTIVE ?? 0, bounceOut: g.__SQC_BOUNCE_OUT ?? null,
      bouncePhase: (ctl as unknown as { bounce?: { phase?: string } }).bounce?.phase ?? null,
      hip: [+ang('hip_l', 2).toFixed(2), +ang('hip_r', 2).toFixed(2)],
      knee: [+ang('knee_l', 2).toFixed(2), +ang('knee_r', 2).toFixed(2)],
      ankle: [+ang('foot_l', 2).toFixed(2), +ang('foot_r', 2).toFixed(2)],
      tilt: [+ctl.sensors.torsoTilt[0]!.toFixed(2), +ctl.sensors.torsoTilt[1]!.toFixed(2)],
      yaw: + (yawOf(torso) * 57.2958).toFixed(1),
      cmd: (globalThis as { __SQC_CMD_PD?: { cmd?: string } }).__SQC_CMD_PD?.cmd ?? null,
    }));
  }
  if (com[1]! < 0.25) { logs.push(`FALL t=${(w.clock - start).toFixed(2)} comY=${com[1]!.toFixed(3)}`); break; }
}
report(JSON.stringify({ mode: modeArg, seed, simSeconds: +(w.clock - start).toFixed(2), minComY: +minComY.toFixed(3), maxComY: +maxComY.toFixed(3), maxVy: +maxVy.toFixed(2), airStart, airEnd, peakAir: +peakAir.toFixed(3), logs }, null, 1));
