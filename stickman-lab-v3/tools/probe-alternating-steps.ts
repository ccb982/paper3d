import './_boot';
import './_env-web';
import { ControlModule } from '../src/core/control';
import { World } from '../src/core/world';
import type { SingleLegState, StepRequestStatus } from '../src/core/singleLegServo/singleLegReducedCommand';
import { worldAngles } from '../src/core/singleLegServo/singleLegFootPath';

type Side = 'l' | 'r';
const g = globalThis as typeof globalThis & {
  __PROBE_ARGS?: string[];
  __SQC_WEB_SEED?: number;
  __SQC_SLS_STATE?: SingleLegState;
  __SQC_WALK_RESULT?: { status: string; steps: number };
  __PRED_OFF_RT?: boolean;
};
const [startArg = 'l', stepsArg = '6', modeArg = 'early', entryArg = '0.8', seedArg = '3009', limitArg = '80'] = g.__PROBE_ARGS ?? [];
const startSide: Side = startArg === 'r' ? 'r' : 'l';
const steps = Math.max(1, Number(stepsArg));
const phaseClick = ['lift', 'single', 'land', 'settle', 'prepare', 'shift'].includes(modeArg) ? modeArg : null;
const clickMode = modeArg === 'cycle' ? 'cycle' : modeArg === 'hold' ? 'hold' : phaseClick ? 'phase' : 'early';
const entry = Number(entryArg);
const seed = Number(seedArg);
const limit = Number(limitArg);
g.__SQC_WEB_SEED = seed;
g.__PRED_OFF_RT = true;
process.env.V3_AR_MODE ??= 'assist';
let rng = (seed * 100 + 1) >>> 0;
Math.random = () => {
  rng = (rng + 0x6d2b79f5) >>> 0;
  let x = Math.imul(rng ^ (rng >>> 15), 1 | rng);
  x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
};
const report = console.log;
console.log = () => {};
const other = (s: Side): Side => s === 'l' ? 'r' : 'l';
const sequence: Side[] = Array.from({ length: steps }, (_, i) => i % 2 === 0 ? startSide : other(startSide));

const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
w.controller = ctl;
w.reset();
const part = (key: string) => w.body.bodies[w.body.indexByKey.get(key)!]!;
const weight = w.sk.massTotal * 9.81;
const comY = (): number => ctl.sensors.com[1]!;
let startedAt: number | null = null, clicks = 0, completedSeen = 0, fell = false;
let holdStart: number | null = null, holdCom: [number, number] | null = null, holdDrift = 0, holdGap = 0, maxHoldGap = 0;
const requests: Array<{ t: number; side: Side; status: StepRequestStatus; phase: string }> = [];
const stepsDone: Array<Record<string, unknown>> = [];
const phaseLog: Array<Record<string, unknown>> = [];
const trace: Array<Record<string, unknown>> = [];
let lastPhase = '', lastMode = '', minComY = Infinity;
let maxCopJump = 0, prevCop: { x: number; z: number } | undefined;
let lifted = false, observedSingle = false, orderOK = true, maxLandingDrift = 0;
let descent: { x: number; z: number } | undefined;
while (w.clock - entry < limit) {
  const before = g.__SQC_SLS_STATE;
  if (!startedAt && w.clock >= entry) {
    startedAt = w.clock;
    const status = clickMode === 'cycle' ? (ctl.startWalk(startSide, true) ? 'started' : 'rejected')
      : ctl.requestSingleLegStep(sequence[0]!);
    if (status === 'started' || status === 'queued') clicks = 1;
    requests.push({ t: w.clock, side: startSide, status, phase: before?.phase ?? '-' });
  } else if (clickMode !== 'cycle' && startedAt && clicks < steps && ctl.singleLegActive && before) {
    const side = sequence[clicks]!;
    const canClick = clickMode === 'early'
      || (clickMode === 'hold' && before.phase === 'hold' && before.completedSteps === clicks && before.phaseT >= 0.25)
      || (clickMode === 'phase' && before.phase === phaseClick && before.completedSteps === clicks - 1);
    if (canClick) {
      const status = ctl.requestSingleLegStep(side);
      if (status === 'started' || status === 'queued') {
        clicks++;
        requests.push({ t: w.clock, side, status, phase: before.phase });
      }
    }
  }
  w.advance(1);
  const st = g.__SQC_SLS_STATE;
  if (!st) {
    if (!startedAt) continue;
    break;
  }
  if (st.phase !== lastPhase || st.stepMode !== lastMode) {
    lastPhase = st.phase; lastMode = st.stepMode ?? '';
    if (phaseLog.length < 120) phaseLog.push({ t: +(w.clock - entry).toFixed(2), phase: st.phase, mode: st.stepMode, sup: st.stanceSide, result: st.result, step: st.completedSteps, legal: st.legal, issues: st.issues });
  }
  if (st.copRef) {
    if (prevCop) maxCopJump = Math.max(maxCopJump, Math.hypot(st.copRef.x - prevCop.x, st.copRef.z - prevCop.z));
    prevCop = st.copRef;
  }
  if (trace.length < 260 && Math.floor((w.clock - entry) * 4) !== Math.floor((w.clock - w.dt - entry) * 4)) {
    const fl = part('foot_l').translation(), fr = part('foot_r').translation();
    const pel = part('torso'), chest = part('spine4');
    const st0 = (globalThis as any).__SQC_STAGE0;
    const ft = st0?.feet ?? [];
    trace.push({
      t: +(w.clock - entry).toFixed(2), ph: st.phase, mode: st.stepMode, sup: st.stanceSide,
      com: [ctl.sensors.com[0]!, ctl.sensors.com[1]!, ctl.sensors.com[2]!].map(v => +v.toFixed(3)),
      pelPitch: +(worldAngles(pel.rotation())[2] * 57.3).toFixed(1), pelRoll: +(worldAngles(pel.rotation())[0] * 57.3).toFixed(1), chestPitch: +(worldAngles(chest.rotation())[2] * 57.3).toFixed(1),
      fz: [+(w.body.footNormalForce('l', w.dt) / weight).toFixed(2), +(w.body.footNormalForce('r', w.dt) / weight).toFixed(2)],
      hip0: [+(w.body.dofs[w.body.dofByName('hip_l', 0)]!.angle * 57.3).toFixed(1), +(w.body.dofs[w.body.dofByName('hip_r', 0)]!.angle * 57.3).toFixed(1)],
      pelZ: +pel.translation().z.toFixed(3), tilts: ft.map((f: any) => +(Number(f?.footTilt ?? 0) * 57.3).toFixed(1)), contacts: ft.map((f: any) => f?.contact ? 1 : 0),
      froll: ft.map((f: any) => +(Number(f?.footWorldRoll ?? 0) * 57.3).toFixed(1)), fpitch: ft.map((f: any) => +(Number(f?.footWorldPitch ?? 0) * 57.3).toFixed(1)), ankle0: [+(w.body.dofs[w.body.dofByName('foot_l', 0)]!.angle * 57.3).toFixed(1), +(w.body.dofs[w.body.dofByName('foot_r', 0)]!.angle * 57.3).toFixed(1)],
      ankle2: [+(w.body.dofs[w.body.dofByName('foot_l', 2)]!.angle * 57.3).toFixed(1), +(w.body.dofs[w.body.dofByName('foot_r', 2)]!.angle * 57.3).toFixed(1)], hip2: [+(w.body.dofs[w.body.dofByName('hip_l', 2)]!.angle * 57.3).toFixed(1), +(w.body.dofs[w.body.dofByName('hip_r', 2)]!.angle * 57.3).toFixed(1)], knee2: [+(w.body.dofs[w.body.dofByName('knee_l', 2)]!.angle * 57.3).toFixed(1), +(w.body.dofs[w.body.dofByName('knee_r', 2)]!.angle * 57.3).toFixed(1)],
      fl: [fl.x, fl.y, fl.z].map(v => +v.toFixed(3)), fr: [fr.x, fr.y, fr.z].map(v => +v.toFixed(3)),
      clr: st.swingClearance, herr: st.horizontalError, sc: st.swingContact, legal: st.legal, issues: st.issues,
      shiftU: st.shiftU, liftU: st.liftU, share: st.swingSupportShare,
      landTgt: st.landingTarget ? [st.landingTarget.x, st.landingTarget.y, st.landingTarget.z].map((v: number) => +v.toFixed(3)) : null,
      landErr: st.landingError, tgt: st.target ? [st.target.x, st.target.y, st.target.z].map((v: number) => +v.toFixed(3)) : null,
    });
  }
  const expected = sequence[completedSeen];
  if (expected && st.swingSide === other(expected)) {
    const moving = part('foot_' + st.swingSide).translation();
    const sensor = w.perception.feet[st.swingSide === 'l' ? 0 : 1]!;
    if (st.phase === 'lift' && !sensor.contact && moving.y > (st.target?.y ?? Infinity) + 0.01) lifted = true;
    if (st.phase === 'single' && st.legal && !sensor.contact) observedSingle = true;
    if (st.phase === 'land') {
      descent ??= { x: moving.x, z: moving.z };
      maxLandingDrift = Math.max(maxLandingDrift, Math.hypot(moving.x - descent.x, moving.z - descent.z));
    }
  }
  if (st.completedSteps !== undefined && st.completedSteps > completedSeen) {
    orderOK &&= !!expected && st.completedSteps === completedSeen + 1 && st.phase === 'hold'
      && st.stepMode === (completedSeen === 0 ? 'first' : 'repeat') && st.stanceSide === expected
      && st.frontFootSide === other(expected) && st.swingSide === st.frontFootSide
      && lifted && observedSingle && !!descent && st.swingContact && st.support === 'both'
      && st.stanceLoad >= 0.25 && st.swingLoad >= 0.25 && st.result === 'held-step';
    completedSeen = st.completedSteps;
    if (clickMode === 'cycle' && completedSeen === steps) ctl.stopWalk();
    const front = st.frontFootSide ?? 'r';
    const rear = other(front);
    const f = part('foot_' + front).translation(), r = part('foot_' + rear).translation();
    stepsDone.push({
      index: completedSeen, t: +(w.clock - entry).toFixed(2), kind: st.stepMode,
      support: st.stanceSide, front, rear, lead: +(f.x - r.x).toFixed(4),
      width: +((f.z - r.z) * (front === 'l' ? 1 : -1)).toFixed(4), lifted, observedSingle,
      centerZ: +((f.z + r.z) * 0.5).toFixed(4), swingLoad: st.swingLoad, stanceLoad: st.stanceLoad,
      stepWidthTarget: st.stepWidth,
    });
    lifted = observedSingle = false;
    descent = undefined;
  }
  if (st.phase === 'done' || (st.phase === 'hold' && st.result !== 'held-step')) break;
  if (startedAt && completedSeen >= steps && st.phase === 'hold' && st.completedSteps === steps) {
    if (holdStart === null) {
      holdStart = w.clock; holdCom = [ctl.sensors.com[0]!, ctl.sensors.com[2]!];
    }
    const c = ctl.sensors.com;
    holdDrift = Math.max(holdDrift, Math.hypot(c[0]! - holdCom![0], c[2]! - holdCom![1]));
    const both = w.perception.feet[0]!.contact && w.perception.feet[1]!.contact;
    holdGap = both ? 0 : holdGap + w.dt;
    maxHoldGap = Math.max(maxHoldGap, holdGap);
    if (w.clock - holdStart >= 2.0) break;
  }
  minComY = Math.min(minComY, comY());
  if (comY() < 0.55) { fell = true; break; }
}
const st = g.__SQC_SLS_STATE;
const allLeadsPositive = stepsDone.length >= steps && stepsDone.every(s => Number(s.lead) > 0.06);
const widths = stepsDone.map(s => Number(s.width));
const widthStable = widths.length === steps && Math.max(...widths) - Math.min(...widths) <= 0.08
  && stepsDone.every(s => Number(s.width) > 0.12 && Math.abs(Number(s.width) - Number(s.stepWidthTarget)) <= 0.02
    && s.stepWidthTarget === stepsDone[0]!.stepWidthTarget);
const stopped = clickMode !== 'cycle' || (!ctl.walkActive && g.__SQC_WALK_RESULT?.status === 'completed'
  && g.__SQC_WALK_RESULT.steps === steps && clicks === 1);
const finished = completedSeen === steps && st?.phase === 'hold' && (holdStart !== null ? w.clock - holdStart >= 1.9 : false);
const success = !fell && finished && stopped && orderOK && allLeadsPositive && widthStable
  && maxLandingDrift <= 0.02 && holdDrift <= 0.05 && maxHoldGap <= 0.10;
report(JSON.stringify({
  startSide, steps, clickMode, clickPhase: phaseClick, seed, entry, success, fell, finished, clicks,
  orderOK, stopped, widthStable, maxLandingDrift,
  completedSteps: completedSeen, phase: st?.phase ?? null, result: st?.result ?? null,
  holdDrift: +holdDrift.toFixed(4), maxHoldGap: +maxHoldGap.toFixed(3), maxCopJump: +maxCopJump.toFixed(4),
  minComY: +minComY.toFixed(3),
  requests, stepsDone, phaseLog, trace, finalFootLeadWidth: widths, requestsCount: requests.length,
}, (_, v) => typeof v === 'number' && Number.isFinite(v) ? v : v));
if (!success) process.exitCode = 1;
