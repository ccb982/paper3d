/**
 * 临时探针：同 World 连续弧线转向（默认 CCW360 → stand → CW360）。
 * 用法：node tools/run.mjs _probe-arc-seq [seq=ccw,cw] [seed=3009] [targetDeg=360] [limit=150] [radius=0.55] [speed=0.16]
 */
import './_boot';
import './_env-web';
import { ControlModule } from '../src/core/control';
import { World } from '../src/core/world';
import { worldAngles } from '../src/core/singleLegServo/singleLegFootPath';

const g = globalThis as typeof globalThis & {
  __PROBE_ARGS?: string[];
  __SQC_WEB_SEED?: number;
  __SQC_WALK_RESULT?: { status?: string; reason?: string; steps?: number };
  __PRED_OFF_RT?: boolean;
};
const [seqArg = 'ccw,cw', seedArg = '3009', degArg = '360', limitArg = '150', radiusArg = '0.55', speedArg = '0.16'] = g.__PROBE_ARGS ?? [];
const seq = seqArg.split(',').filter((s) => s === 'ccw' || s === 'cw') as Array<'ccw' | 'cw'>;
const arcRadius = Number(radiusArg) || 0.55;
const arcSpeed = Number(speedArg) || 0.16;
const seed = Number(seedArg) || 3009;
const targetDeg = Number(degArg) || 360;
const limit = Number(limitArg) || 150;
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
const footL = body.bodies[body.indexByKey.get('foot_l')!]!;
const footR = body.bodies[body.indexByKey.get('foot_r')!]!;
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const yawOf = (rb: { rotation(): { x: number; y: number; z: number; w: number } }): number => worldAngles(rb.rotation())[1];
const v3 = (x: number, y: number, z: number) => [+x.toFixed(3), +y.toFixed(3), +z.toFixed(3)];
const out: Array<Record<string, unknown>> = [];
const steps: Array<Record<string, unknown>> = [];
const operations: Array<Record<string, unknown>> = [];
let idx = 0;
let phase: 'settle' | 'turn' | 'hold' = 'settle';
let turnStart = 0;
let turnDir: 'ccw' | 'cw' = 'ccw';
let totalTurn = 0;
let prevYaw = 0;
let resultSeen: { status?: string; reason?: string; steps?: number } | null = null;
let maxStepsSeen = 0;
let lastTrailAt = -1;
let fell = false;
const startedAt = w.clock;

while (w.clock - startedAt < limit) {
  if (phase === 'settle' && w.clock - turnStart > (idx === 0 ? 0.8 : 1.2)) {
    if (idx >= seq.length) break;
    if (ctl.walkActive) { w.advance(1); continue; }
    turnDir = seq[idx]!;
    const headingDelta = (turnDir === 'ccw' ? -1 : 1) * targetDeg * Math.PI / 180;
    const stance = turnDir === 'ccw' ? 'r' as const : 'l' as const;
    const ok = ctl.startWalk(stance, true, {
      targetSpeed: arcSpeed, stage2: true, app: true,
      turn: { mode: 'arc', headingDelta, radius: arcRadius, forwardSpeed: arcSpeed },
    });
    if (ok) {
      g.__SQC_WALK_RESULT = undefined;
      phase = 'turn';
      prevYaw = yawOf(torso);
      totalTurn = 0;
      resultSeen = null;
      maxStepsSeen = 0;
      lastTrailAt = -1;
      operations.push({ ev: 'start', idx, dir: turnDir, t: +w.clock.toFixed(2) });
    } else {
      operations.push({ ev: 'reject', idx, dir: turnDir, t: +w.clock.toFixed(2) });
      idx++;
      turnStart = w.clock;
    }
  }
  w.advance(1);
  const com = ctl.sensors.com;
  const curYaw = yawOf(torso);
  totalTurn += wrap(curYaw - prevYaw);
  prevYaw = curYaw;
  const res = g.__SQC_WALK_RESULT;
  if (res && !resultSeen) resultSeen = res;
  const fw = (globalThis as { __SQC_FAST_WALK?: Record<string, unknown> }).__SQC_FAST_WALK;
  const completed = Number(fw?.completed ?? 0);
  if (completed > maxStepsSeen) {
    maxStepsSeen = completed;
    const st0 = (globalThis as { __SQC_STAGE0?: { feet?: Array<Record<string, unknown>> } }).__SQC_STAGE0;
    steps.push({
      seq: idx, dir: turnDir, step: completed, t: +w.clock.toFixed(2),
      turnDeg: +(totalTurn * 57.2958).toFixed(1), yaw: +(curYaw * 57.2958).toFixed(1),
      com: v3(com[0]!, com[1]!, com[2]!),
      feet: st0?.feet?.map((f) => [+Number(f.footX).toFixed(2), +Number(f.footZ).toFixed(2), f.contact ? 1 : 0, Math.round(Number(f.fz) || 0)]) ?? null,
    });
  }
  if (phase === 'turn' && w.clock - lastTrailAt >= 0.1) {
    lastTrailAt = w.clock;
    const st0 = (globalThis as { __SQC_STAGE0?: { feet?: Array<Record<string, unknown>> } }).__SQC_STAGE0;
    const tr = (globalThis as { __SQC_FAST_TURN?: Record<string, unknown> }).__SQC_FAST_TURN;
    const yb = (globalThis as { __SQC_FAST_TURN_YAW?: Record<string, unknown> }).__SQC_FAST_TURN_YAW;
    out.push({
      seq: idx, dir: turnDir, t: +w.clock.toFixed(2), c: completed, mode: fw?.mode ?? null,
      com: v3(com[0]!, com[1]!, com[2]!), vel: fw?.vel, yaw: +(curYaw * 57.2958).toFixed(1),
      psi: tr?.psi != null ? +(Number(tr.psi) * 57.2958).toFixed(1) : null,
      qtgt: tr?.targetYaw != null ? +(Number(tr.targetYaw) * 57.2958).toFixed(1) : null,
      pos: tr?.pos ?? null,
      swT: fw?.swingTarget ?? null, swU: fw?.swingU ?? null, swReach: fw?.swingReach ?? null,
      pDes: fw?.pDes ?? null, cop: fw?.cop ?? null, actualCop: fw?.actualCop ?? null,
      torso: fw?.torso ?? null,
      yawDbg: yb ?? null,
      yaws: [+(yawOf(footL) * 57.2958).toFixed(1), +(yawOf(footR) * 57.2958).toFixed(1)],
      feet: st0?.feet?.map((f) => ({
        x: +Number(f.footX).toFixed(3), y: +Number(f.footY).toFixed(3), z: +Number(f.footZ).toFixed(3),
        c: f.contact ? 1 : 0, fz: +Number(f.fz).toFixed(0),
        tilt: +(Number(f.footTilt) * 57.2958).toFixed(1), slip: +Number(f.slipSpeed).toFixed(2),
        grip: String(f.gripLevel ?? ''),
      })) ?? null,
      stage1: (globalThis as { __SQC_WALK_STAGE1?: unknown }).__SQC_WALK_STAGE1 ?? null,
    });
    if (out.length > 4000) out.splice(0, 1000);
  }
  if (phase === 'turn' && (com[1]! < 0.55 || (res && res.status === 'failed'))) {
    operations.push({ ev: 'fall', idx, dir: turnDir, t: +w.clock.toFixed(2), comY: +com[1]!.toFixed(3), res: resultSeen ?? null });
    fell = true;
    if (idx + 1 >= seq.length) break;
    phase = 'settle';
    idx++;
    turnStart = w.clock;
    maxStepsSeen = 0;
    totalTurn = 0;
    continue;
  }
  if (phase === 'turn' && res && (res.status === 'completed' || res.status === 'failed') && !ctl.walkActive) {
    operations.push({ ev: 'done', idx, dir: turnDir, t: +w.clock.toFixed(2), turnDeg: +(totalTurn * 57.2958).toFixed(1), res });
    phase = 'hold';
    turnStart = w.clock;
    idx++;
    maxStepsSeen = 0;
    totalTurn = 0;
  } else if (phase === 'hold' && !ctl.walkActive && w.clock - turnStart > 1.5) {
    const st0s = (globalThis as { __SQC_STAGE0?: { feet?: Array<Record<string, unknown>> } }).__SQC_STAGE0;
    operations.push({ ev: 'stand', idx, t: +w.clock.toFixed(2), com: v3(com[0]!, com[1]!, com[2]!), yaw: +(curYaw * 57.2958).toFixed(1),
      yaws: [+(yawOf(footL) * 57.2958).toFixed(1), +(yawOf(footR) * 57.2958).toFixed(1)],
      feet: st0s?.feet?.map((f) => [+Number(f.footX).toFixed(2), +Number(f.footZ).toFixed(2), f.contact ? 1 : 0, Math.round(Number(f.fz) || 0)]) ?? null });
    if (idx >= seq.length) break;
    phase = 'settle';
    turnStart = w.clock;
  }
}
report(JSON.stringify({
  seed, seq, arcRadius, arcSpeed, targetDeg, simSeconds: +(w.clock - startedAt).toFixed(2), fell,
  operations, steps, trail: out,
}));
