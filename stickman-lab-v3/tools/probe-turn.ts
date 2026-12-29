/**
 * 转向探针（Node/Rapier）：原地 360° / 行走圆弧 360°（CCW/CW）。
 * 用法：node tools/run.mjs probe-turn <in-place|arc> <ccw|cw> [maxStepYaw] [radius] [forwardSpeed] [seed=3009] [limit=120]
 */
import './_boot';
import './_env-web';
import { ControlModule } from '../src/core/control';
import { World } from '../src/core/world';
import { worldAngles } from '../src/core/singleLegServo/singleLegFootPath';
import { turnPlanSteps } from '../src/core/walkServo/turnPlanner';

const g = globalThis as typeof globalThis & {
  __PROBE_ARGS?: string[];
  __SQC_WEB_SEED?: number;
  __SQC_SLS_STATE?: { phase?: string; completedSteps?: number; result?: string | null; swingSide?: string | null; stanceSide?: string | null };
  __SQC_WALK_RESULT?: { status?: string; reason?: string; steps?: number };
  __SQC_STAGE0?: { feet?: Array<{ footX: number; footZ: number; contact: boolean; fz: number; footY: number }> };
  __PRED_OFF_RT?: boolean;
};
const [modeArg = 'in-place', dirArg = 'ccw', maxYawArg = '', radiusArg = '', speedArg = '', seedArg = '3009', limitArg = '120'] = g.__PROBE_ARGS ?? [];
const mode = modeArg === 'arc' ? 'arc' as const : 'in-place' as const;
const dir = dirArg === 'cw' ? 'cw' as const : 'ccw' as const;
const seed = Number(seedArg) || 3009;
const limit = Number(limitArg) || 120;
const entry = 0.8;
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
w.controller = ctl;
w.reset();
const body = w.body;
const torso = body.bodies[body.indexByKey.get('torso')!]!;
const footL = body.bodies[body.indexByKey.get('foot_l')!]!;
const footR = body.bodies[body.indexByKey.get('foot_r')!]!;
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const yawOf = (rb: { rotation(): { x: number; y: number; z: number; w: number } }): number => worldAngles(rb.rotation())[1];
const startYaw = yawOf(torso);
const startCom = ctl.sensors.com.slice() as Float64Array;
const targetDegEnv = Number(process.env.SQC_PROBE_TARGET_DEG);
const turn = {
  mode,
  headingDelta: Number.isFinite(targetDegEnv) && targetDegEnv !== 0
    ? targetDegEnv * Math.PI / 180
    : (dir === 'ccw' ? -2 * Math.PI : 2 * Math.PI),
  radius: radiusArg ? Number(radiusArg) : undefined,
  forwardSpeed: speedArg ? Number(speedArg) : undefined,
  maxStepYaw: maxYawArg ? Number(maxYawArg) : undefined,
};
const stepCount = turnPlanSteps(turn);
const stanceArg = process.env.SQC_PROBE_STANCE;
const stance = stanceArg === 'l' || stanceArg === 'r'
  ? stanceArg
  : (dir === 'ccw' ? 'r' as const : 'l' as const);
let started = false;
let fell = false;
let failReason = '';
let minComY = Infinity;
let totalTurn = 0;
let prevYaw = startYaw;
let maxYaw = 0;
let maxAbsComErr = 0;
let slipMax = 0;
let lastStepCompleted = 0;
const stepLog: Array<Record<string, unknown>> = [];
const t: Array<Record<string, unknown>> = [];
let finished = false;
let resultSeen: { status?: string; reason?: string; steps?: number } | null = null;
let handoffT = 0;
let handoffCom: [number, number] | null = null;
let holdDrift = 0;
let holdGapMax = 0;
let holdGap = 0;
let holdT = 0;
let maxStepsSeen = 0;
let lastTrailAt = -1;
const startedAt = w.clock;
const simLimit = Number(process.env.SQC_PROBE_SIM_LIMIT) > 0 ? Number(process.env.SQC_PROBE_SIM_LIMIT) : limit + 30;
while (w.clock - startedAt < simLimit) {
  if (!started && w.clock >= entry) {
    if (!ctl.startWalk(stance, true, { targetSpeed: mode === 'arc' ? (turn.forwardSpeed ?? 0.16) : 0, stage2: process.env.SQC_PROBE_STAGE2 !== '0', app: true, turn })) {
      failReason = 'start-rejected';
      break;
    }
    started = true;
  }
  const preState = g.__SQC_SLS_STATE;
  w.advance(1);
  const com = ctl.sensors.com;
  if (com[1]! < minComY) minComY = com[1]!;
  const curYaw = yawOf(torso);
  const dy = wrap(curYaw - prevYaw);
  totalTurn += dy;
  prevYaw = curYaw;
  maxYaw = Math.max(maxYaw, Math.abs(totalTurn));
  const e = Math.hypot(com[0]! - startCom[0]!, com[2]! - startCom[2]!);
  if (e > maxAbsComErr) maxAbsComErr = e;
  const st0 = g.__SQC_STAGE0;
  if (st0?.feet) for (const f of st0.feet) if (f.contact) {
    const sp = Math.hypot((f as unknown as { slipSpeed?: number }).slipSpeed ?? 0, 0);
    if (sp > slipMax) slipMax = sp;
  }
  const fw = (globalThis as { __SQC_FAST_WALK?: Record<string, unknown> }).__SQC_FAST_WALK;
  const completed = Number(fw?.completed ?? preState?.completedSteps ?? 0);
  if (completed > maxStepsSeen) maxStepsSeen = completed;
  if (completed > lastStepCompleted) {
    lastStepCompleted = completed;
    stepLog.push({
      step: completed, t: +w.clock.toFixed(3),
      yaw: +(yawOf(torso) * 57.2958).toFixed(1),
      turnDeg: +(totalTurn * 57.2958).toFixed(1),
      com: [+com[0]!.toFixed(3), +com[1]!.toFixed(3), +com[2]!.toFixed(3)],
      feet: [
        [yawOf(footL) * 57.2958, footL.translation().x, footL.translation().z].map(v => +v.toFixed(2)),
        [yawOf(footR) * 57.2958, footR.translation().x, footR.translation().z].map(v => +v.toFixed(2)),
      ],
    });
  }
  if (w.clock - lastTrailAt >= 0.25 && started) {
    lastTrailAt = w.clock;
    t.push({
      t: +w.clock.toFixed(2), c: completed, mode: fw?.mode ?? null, sub: fw?.substate ?? null,
      com: [+com[0]!.toFixed(3), +com[1]!.toFixed(3), +com[2]!.toFixed(3)],
      turnDeg: +(totalTurn * 57.2958).toFixed(1),
      yaw: +(curYaw * 57.2958).toFixed(1),
      lat: fw?.latDes ?? null, p: fw?.pDes ?? null, cop: fw?.cop ?? null,
      vel: fw?.vel ?? null, actualCop: fw?.actualCop ?? null, stage2: (fw?.stage2 as { applied?: unknown } | undefined)?.applied ?? null,
      turn: (globalThis as { __SQC_FAST_TURN?: unknown }).__SQC_FAST_TURN ?? null,
      feet: st0?.feet?.map(x => [+x.footX.toFixed(2), +x.footZ.toFixed(2), x.contact ? 1 : 0, +x.fz.toFixed(0)]) ?? null,
      half: st0?.feet?.map(x => [+Number((x as unknown as { halfX?: number }).halfX ?? 0).toFixed(3), +Number((x as unknown as { halfZ?: number }).halfZ ?? 0).toFixed(3)]) ?? null,
      yaws: [+(yawOf(footL) * 57.2958).toFixed(1), +(yawOf(footR) * 57.2958).toFixed(1)],
      j: fw?.joints ?? null,
      stance: fw?.stance ?? null,
      swT: fw?.swingTarget ?? null, swU: fw?.swingU ?? null, swReach: fw?.swingReach ?? null, stReach: fw?.stanceReach ?? null,
      mom: (fw?.momentum as { control?: unknown } | undefined)?.control ?? null,
      yawDbg: (globalThis as { __SQC_FAST_TURN_YAW?: unknown }).__SQC_FAST_TURN_YAW ?? null,
      yawBudget: (globalThis as { __SQC_FAST_TURN_YAW_BUDGET?: unknown }).__SQC_FAST_TURN_YAW_BUDGET ?? null,
      gate: fw?.gate ?? null, stop: fw?.stop ?? fw?.stopReq ?? null,
      tauYaw: [body.dofByName('hip_l', 1), body.dofByName('knee_l', 1), body.dofByName('foot_l', 1), body.dofByName('hip_r', 1), body.dofByName('knee_r', 1), body.dofByName('foot_r', 1)].map(i => i >= 0 ? +(w.executor.ledger[i]?.applied ?? 0).toFixed(1) : null),
      ang: (() => {
        const a = (n: string, ax: number) => { const i = body.dofByName(n, ax); return i >= 0 ? +(body.dofs[i]!.angle * 57.2958).toFixed(1) : null; };
        return {
          hipRollL: a('hip_l', 0), hipYawL: a('hip_l', 1), hipPitchL: a('hip_l', 2),
          hipRollR: a('hip_r', 0), hipYawR: a('hip_r', 1), hipPitchR: a('hip_r', 2),
          ankYawL: a('foot_l', 1), ankRollL: a('foot_l', 0), ankPitchL: a('foot_l', 2),
          ankYawR: a('foot_r', 1), ankRollR: a('foot_r', 0), ankPitchR: a('foot_r', 2),
        };
      })(),
      stand: (globalThis as { __SQC_STAND_V2?: unknown }).__SQC_STAND_V2 ?? null,
      standStartDbg: (globalThis as { __SQC_FAST_TURN_STAND_START?: unknown }).__SQC_FAST_TURN_STAND_START ?? null,
      turnCop: (globalThis as { __SQC_FAST_TURN_COP?: unknown }).__SQC_FAST_TURN_COP ?? null,
      turnSettle: (globalThis as { __SQC_FAST_TURN_SETTLE?: unknown }).__SQC_FAST_TURN_SETTLE ?? null,
      turnCycle: (globalThis as { __SQC_TURN_CYCLE?: unknown }).__SQC_TURN_CYCLE ?? null,
      turnBoundary: (globalThis as { __SQC_TURN_BOUNDARY?: unknown }).__SQC_TURN_BOUNDARY ?? null,
      turnClosure: (globalThis as { __SQC_TURN_CLOSURE?: unknown }).__SQC_TURN_CLOSURE ?? null,
      walkStage1: (globalThis as { __SQC_WALK_STAGE1?: unknown }).__SQC_WALK_STAGE1 ?? null,
      s1cmp: (globalThis as { __SQC_S1_CMP?: unknown }).__SQC_S1_CMP ?? null,
      margin: st0?.feet?.map((f) => ({
        c: f.contact ? 1 : 0, fz: +Number(f.fz).toFixed(0),
        x: +Number(f.footX).toFixed(3), z: +Number(f.footZ).toFixed(3),
        cop: [+Number(f.copX).toFixed(3), +Number(f.copZ).toFixed(3)],
        mX: +Math.min(Number(f.copX) - Number(f.supportMinX), Number(f.supportMaxX) - Number(f.copX)).toFixed(3),
        mZ: +Math.min(Number(f.copZ) - Number(f.supportMinZ), Number(f.supportMaxZ) - Number(f.copZ)).toFixed(3),
        tilt: +(Number(f.footTilt) * 57.2958).toFixed(1),
        slip: +Number(f.slipSpeed).toFixed(2),
        grip: String(f.gripLevel ?? ''),
      })) ?? null,
    });
    if (t.length > 500) t.shift();
  }
  const res = g.__SQC_WALK_RESULT;
  if (res && !resultSeen) {
    resultSeen = res;
    if (res.status === 'failed') failReason = res.reason || 'turn-failed';
  }
  if (com[1]! < 0.55) { fell = true; failReason = failReason || 'low-com'; break; }
  if (!ctl.walkActive && (resultSeen || preState?.phase === 'done')) {
    finished = true;
    const both = !!st0?.feet?.[0]?.contact && !!st0?.feet?.[1]?.contact;
    if (!handoffCom) { handoffCom = [com[0]!, com[2]!]; handoffT = w.clock; }
    holdDrift = Math.max(holdDrift, Math.hypot(com[0]! - handoffCom[0], com[2]! - handoffCom[1]));
    holdGap = both ? 0 : holdGap + w.dt;
    holdGapMax = Math.max(holdGapMax, holdGap);
    holdT += w.dt;
    if (holdT >= 2.0) break;
  }
}
if (started && ctl.walkActive) ctl.stopWalk();
const target = turn.headingDelta;
const yawErr = Math.abs(wrap(totalTurn - target));
const holdBoth = !!g.__SQC_STAGE0?.feet?.[0]?.contact && !!g.__SQC_STAGE0?.feet?.[1]?.contact;
const finalCom = [ctl.sensors.com[0]!, ctl.sensors.com[1]!, ctl.sensors.com[2]!];
const success = !fell && !failReason && !!resultSeen && resultSeen.status === 'completed'
  && maxStepsSeen >= stepCount && yawErr <= 0.25 && minComY >= 0.85 && holdDrift <= 0.06 && holdGapMax <= 0.12;
const finalDebug = {
  mode, dir, stepCount, started, finished, fell, failReason: failReason || null,
  result: resultSeen, completed: maxStepsSeen, targetDeg: +(target * 57.2958).toFixed(1),
  totalTurnDeg: +(totalTurn * 57.2958).toFixed(1), yawErrDeg: +(yawErr * 57.2958).toFixed(1),
  finalYawDeg: +(yawOf(torso) * 57.2958).toFixed(1), startYawDeg: +(startYaw * 57.2958).toFixed(1),
  minComY: +minComY.toFixed(3), maxComErr: +maxAbsComErr.toFixed(3), slipMax: +slipMax.toFixed(3),
  holdDrift: +holdDrift.toFixed(4), holdGapMax: +holdGapMax.toFixed(3), holdBoth,
  finalCom: finalCom.map(v => +v.toFixed(3)), startCom: [+startCom[0]!.toFixed(3), +startCom[2]!.toFixed(3)],
  simSeconds: +(w.clock - startedAt).toFixed(2), success,
};
report(JSON.stringify({
  ...finalDebug, stepLog, trail: t.slice(-160),
  standStart: (globalThis as { __SQC_FAST_TURN_STAND_START?: unknown }).__SQC_FAST_TURN_STAND_START ?? null,
}));
if (!success) process.exitCode = 1;
