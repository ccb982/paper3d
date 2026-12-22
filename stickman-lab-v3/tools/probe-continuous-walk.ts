/**
 * 持续行走观测入口：一次 auto-cycle 请求，按物理事件逐步统计。
 * 用法：node tools/run.mjs probe-continuous-walk <l|r> <steps|0> [entry=0.8] [seed=3009] [limit=120]
 * steps=0 表示持续运行到 limit，不把 0 冒充固定步数。
 */
import './_boot';
import './_env-web';
import { ControlModule } from '../src/core/control';
import { World } from '../src/core/world';
import type { SingleLegState } from '../src/core/singleLegServo/singleLegReducedCommand';
import { worldAngles } from '../src/core/singleLegServo/singleLegFootPath';
import { WalkDisturbanceDirector } from '../src/core/walkServo/walkDisturbance';

type Side = 'l' | 'r';
type Frame = {
  t: number; phase: string; stance: string; contactL: number; contactR: number;
  copX: number; copZ: number; copRefX: number; copRefZ: number;
  fzL: number; fzR: number; singleBlend: number; carry: number; pitchTarget: number;
  hipL: number; hipR: number; kneeL: number; kneeR: number; issues: string;
  fpre: number; auth: number; trU: number; shareCmd: number;
};
const g = globalThis as typeof globalThis & {
  __PROBE_ARGS?: string[];
  __SQC_WEB_SEED?: number;
  __SQC_SLS_STATE?: SingleLegState;
  __SQC_STAGE0?: { feet?: Array<Record<string, number | string | boolean>>; comX?: number; comZ?: number; comVX?: number; comVZ?: number };
  __SQC_WALK_RESULT?: { status: string; reason: string; steps: number };
  __PRED_OFF_RT?: boolean;
};
const [sideArg = 'l', stepsArg = '12', entryArg = '0.8', seedArg = '3009', limitArg = '120'] = g.__PROBE_ARGS ?? [];
const startSide: Side = sideArg === 'r' ? 'r' : 'l';
const targetSteps = Math.max(0, Math.floor(Number(stepsArg)));
const entry = Number(entryArg);
const seed = Number(seedArg);
const limit = Number(limitArg);
const appTargetSpeed = Math.max(0, Number(process.env.PROBE_TARGET_SPEED ?? 0) || 0);
const appStage2 = String(process.env.PROBE_STAGE2 ?? '0') === '1';
const appPushPct = Math.max(0, Number(process.env.PROBE_PUSH_PCT ?? 0) || 0);
if (!Number.isFinite(entry) || !Number.isFinite(limit) || !Number.isSafeInteger(seed)) throw new Error('bad args');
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
const appDisturbance = new WalkDisturbanceDirector();
if (appPushPct > 0) {
  appDisturbance.configure(appPushPct, 0.15);
  appDisturbance.start(appPushPct);
  w.externalStepHook = (world, dt) => appDisturbance.step(world, dt);
}
const body = w.body;
const footPart = (s: Side) => body.bodies[body.indexByKey.get('foot_' + s)!]!;
const torso = body.bodies[body.indexByKey.get('torso')!]!;
const chest = body.bodies[body.indexByKey.get('spine4')!]!;
const weight = w.sk.massTotal * 9.81;
const dofIdx = (n: string, ax: number) => body.dofByName(n, ax);
const applied = (n: string, ax: number): number => {
  const i = dofIdx(n, ax);
  return i >= 0 ? (w.executor.ledger[i]?.applied ?? 0) : 0;
};
const ringSize = 64;
const ring: Frame[] = [];
let ringAt = 0;
const pushFrame = (f: Frame): void => {
  if (ring.length < ringSize) ring.push(f);
  else { ring[ringAt] = f; ringAt = (ringAt + 1) % ringSize; }
};
const orderedFrames = (): Frame[] => ring.length < ringSize ? ring : [...ring.slice(ringAt), ...ring.slice(0, ringAt)];
let started = false, stopped = false, stoppedAt = 0, stopCom: [number, number] | null = null;
let fell = false, failReason = '';
const STEP_WINDOW = 5;
const stepEvents: Array<Record<string, unknown>> = [];
const phaseTimes: Record<string, number> = {};
const transitions: Array<Record<string, unknown>> = [];
const topTransitions: Array<Record<string, unknown>> = [];
let speedSamples = 0, speedFirstT = 0, speedFirstX = 0, speedLastT = 0, speedLastX = 0, speedLeadSum = 0;
let lastStepCompletedAt = 0;
let prevPhase = '';
let prevCompleted = 0;
let phaseEntered = entry;
let stopHoldDrift = 0, stopHoldGap = 0, stopMaxGap = 0;
let stepChestMin = Infinity, stepChestMax = -Infinity;
let settlePeak = 0, settleMinAfter = Infinity, settleMinAt = 0, settleMinFrame = 0, settleLost = 0, settleFrames = 0, settleReached = false;
const settleSample: Array<Record<string, number>> = [];
let liftFrames = 0, liftLegalFrames = 0, liftClearOkFrames = 0, liftMinClear = Infinity, liftLegalStreak = 0, liftMaxLegalStreak = 0, liftIssueCounts: Record<string, number> = {};
let stepCoPMax = 0, lastCop: { x: number; z: number } | null = null;
let lastFrame: Frame | null = null;
let minComY = Infinity;
let groundMargin = Infinity;
let nonFinite = false;
let stopRequestedAt = 0;
let holdStartedAt = 0;
let prevSubstate = '';
const handoffEvents: Array<Record<string, unknown>> = [];
const fastTrail: Array<Record<string, unknown>> = [];
const fastTraceOn = String(process.env.PROBE_FAST ?? '0') === '1';
while (w.clock - entry < limit) {
  if (!started && w.clock >= entry) {
    if (!ctl.startWalk(startSide, true, { targetSpeed: appTargetSpeed, stage2: appStage2, app: appTargetSpeed > 0 })) throw new Error('start rejected');
    started = true;
    phaseEntered = w.clock;
  }
  const before = g.__SQC_SLS_STATE;
  if (started && !stopped && targetSteps > 0 && (before?.completedSteps ?? 0) >= targetSteps
    && before?.phase === 'hold' && !ctl.walkActive) {
    // 控制入口已进入保持；开始停稳观察
  }
  w.advance(1);
  {
    const fw = (globalThis as { __SQC_FAST_WALK?: Record<string, unknown> }).__SQC_FAST_WALK;
    if (fw) {
      const tag = `${fw.mode ?? ''}${fw.substate ? '.' + String(fw.substate) : ''}`;
      if (tag !== prevSubstate) {
        handoffEvents.push({
          t: +w.clock.toFixed(3), from: prevSubstate || null, to: tag,
          step: fw.completed ?? null, correctedStepId: fw.correctedStepId ?? null,
          anomalies: fw.unloadAnomalies ?? null, load: fw.fz ?? null,
          substate: fw.substate ?? null,
        });
        if (handoffEvents.length > 240) handoffEvents.shift();
        prevSubstate = tag;
      }
    }
  }
  if (fastTraceOn) {
    const fw = (globalThis as { __SQC_FAST_WALK?: Record<string, unknown> }).__SQC_FAST_WALK;
    if (fw) { fastTrail.push({ ...fw }); if (fastTrail.length > 2400) fastTrail.shift(); }
  }
  const st = g.__SQC_SLS_STATE;
  if (!st) continue;
  const st0 = g.__SQC_STAGE0;
  const feet = st0?.feet ?? [];
  const fl = feet[0] ?? {}, fr = feet[1] ?? {};
  const com = ctl.sensors.com;
  const comX = com[0]!, comY = com[1]!, comZ = com[2]!;
  minComY = Math.min(minComY, comY);
  if (comY < 0.55) { fell = true; failReason = 'low-com'; break; }
  if (!Number.isFinite(comX + comY + comZ)) { nonFinite = true; failReason = 'nonfinite-sensor'; break; }
  const maxAbsX = Math.max(Math.abs(footPart('l').translation().x), Math.abs(footPart('r').translation().x), Math.abs(comX));
  groundMargin = Math.min(groundMargin, 60 - maxAbsX);
  if (groundMargin < 0.5) { failReason = 'ground-boundary'; break; }
  const copReq = st.copRequested ?? { x: NaN, z: NaN };
  const copRef = st.copRef ?? { x: NaN, z: NaN };
  const chestPitch = worldAngles(chest.rotation())[2];
  stepChestMin = Math.min(stepChestMin, chestPitch);
  stepChestMax = Math.max(stepChestMax, chestPitch);
  if (st.phase === 'lift') {
    liftFrames++;
    if (st.legal) liftLegalFrames++;
    const clr = Number(st.swingClearance ?? 0);
    if (clr < liftMinClear) liftMinClear = clr;
    if (clr >= 0.033) liftClearOkFrames++;
    liftLegalStreak = st.legal ? liftLegalStreak + 1 : 0;
    if (liftLegalStreak > liftMaxLegalStreak) liftMaxLegalStreak = liftLegalStreak;
    for (const issue of st.issues ?? []) liftIssueCounts[issue] = (liftIssueCounts[issue] ?? 0) + 1;
  }
  if (st.phase === 'settle') {
    settleFrames++;
    const swLoad = st.swingContact ? (st.swingLoad ?? 0) : 0;
    if (swLoad > settlePeak) settlePeak = swLoad;
    if (swLoad >= 0.08) settleReached = true;
    if (settleReached && swLoad < settleMinAfter) { settleMinAfter = swLoad; settleMinAt = Number(st.phaseT ?? 0); settleMinFrame = settleFrames; }
    if (!st.swingContact) settleLost++;
    if (settleFrames % 24 === 0 && settleSample.length < 40) settleSample.push({ phT: +(Number(st.phaseT ?? 0)).toFixed(2), sw: +(swLoad * 100).toFixed(1), fz: +(st.swingLoad ?? 0).toFixed(2), fpre: +((st.frontPreload ?? 0) * 1000).toFixed(2), auth: +(st.authority ?? 0).toFixed(2), trU: +(st.transferU ?? 0).toFixed(2), share: +((st.swingSupportShare ?? 0) * 100).toFixed(1), single: +(st.singleBlend ?? 0).toFixed(2) });
  }
  const frame: Frame = {
    t: w.clock, phase: st.phase, stance: st.stanceSide ?? '-',
    contactL: fl.contact ? 1 : 0, contactR: fr.contact ? 1 : 0,
    copX: copReq.x, copZ: copReq.z, copRefX: copRef.x, copRefZ: copRef.z,
    fzL: Number(fl.fz ?? 0) / weight, fzR: Number(fr.fz ?? 0) / weight,
    singleBlend: st.singleBlend ?? 0, carry: st.carryWeight ?? 0,
    pitchTarget: st.pitchTargetRad ?? NaN,
    hipL: applied('hip_l', 0), hipR: applied('hip_r', 0),
    kneeL: applied('knee_l', 2), kneeR: applied('knee_r', 2),
    issues: (st.issues ?? []).join(','),
    fpre: st.frontPreload ?? 0, auth: st.authority ?? 0, trU: st.transferU ?? 0, shareCmd: st.frontShareCmd ?? 0,
  };
  if (lastCop && Number.isFinite(copReq.x + copReq.z)) {
    const d = Math.hypot(copReq.x - lastCop.x, copReq.z - lastCop.z);
    stepCoPMax = Math.max(stepCoPMax, d);
  }
  lastCop = { x: copReq.x, z: copReq.z };
  pushFrame(frame);
  const phaseNow = st.phase;
  if (prevPhase && phaseNow !== prevPhase) {
    phaseTimes[prevPhase] = (phaseTimes[prevPhase] ?? 0) + (w.clock - phaseEntered);
    phaseEntered = w.clock;
  }
  prevPhase = phaseNow;
  // 切相点用前后各 20 拍计算最大相邻压力中心请求位移/实际力矩变化。
  if (phaseNow !== (lastFrame?.phase ?? phaseNow)) {
    const frames = orderedFrames();
    const idxNow = frames.length - 1;
    let maxCop = 0, maxHip = 0, maxKnee = 0, tCop = w.clock;
    let beforeFx = 0, afterFx = 0;
    for (let i = Math.max(1, idxNow - 20); i <= Math.min(frames.length - 1, idxNow + 20); i++) {
      const a = frames[i - 1]!, b = frames[i]!;
      if (!Number.isFinite(a.copX + a.copZ + b.copX + b.copZ)) continue;
      const dc = Math.hypot(b.copX - a.copX, b.copZ - a.copZ);
      if (dc > maxCop) { maxCop = dc; tCop = b.t; beforeFx = a.fzL + a.fzR; afterFx = b.fzL + b.fzR; }
      maxHip = Math.max(maxHip, Math.abs(b.hipL - a.hipL), Math.abs(b.hipR - a.hipR));
      maxKnee = Math.max(maxKnee, Math.abs(b.kneeL - a.kneeL), Math.abs(b.kneeR - a.kneeR));
    }
    // 未来 20 拍尚未齐时以当前窗口估计；后续由下一次切相统计覆盖同类。
    const tr = {
      t: +w.clock.toFixed(3), from: lastFrame?.phase ?? '-', to: phaseNow, stance: st.stanceSide,
      maxCopDeltaMm: +(maxCop * 1000).toFixed(3), tCop: +tCop.toFixed(3),
      maxHipAppliedDelta: +maxHip.toFixed(2), maxKneeAppliedDelta: +maxKnee.toFixed(2),
      fzSumMm: [+beforeFx.toFixed(3), +afterFx.toFixed(3)],
      singleBlend: +(st.singleBlend ?? 0).toFixed(3), carry: +(st.carryWeight ?? 0).toFixed(3),
      issuesAtEntry: (st.issues ?? []).join(','), legal: st.legal ? 1 : 0,
    };
    transitions.push(tr);
    topTransitions.push(tr);
    topTransitions.sort((a, b) => Number(b.maxCopDeltaMm) - Number(a.maxCopDeltaMm));
    if (topTransitions.length > 12) topTransitions.length = 12;
  }
  lastFrame = frame;
  if (st.completedSteps !== undefined && st.completedSteps > prevCompleted) {
    prevCompleted = st.completedSteps;
    const front = st.frontFootSide ?? 'r';
    const rear: Side = front === 'l' ? 'r' : 'l';
    const f = footPart(front).translation(), r = footPart(rear).translation();
    const leadMm = +((f.x - r.x) * 1000).toFixed(2);
    stepEvents.push({
      step: st.completedSteps, t: +w.clock.toFixed(3), durationS: lastStepCompletedAt > 0 ? +(w.clock - lastStepCompletedAt).toFixed(3) : null,
      mode: st.stepMode, stance: st.stanceSide,
      front, rear, leadMm,
      widthMm: +((f.z - r.z) * (front === 'l' ? 1 : -1) * 1000).toFixed(2),
      centerZmm: +(((f.z + r.z) * 0.5) * 1000).toFixed(2),
      frontFzPct: +((Number(feet[front === 'l' ? 0 : 1]?.fz ?? 0) / weight) * 100).toFixed(1),
      rearFzPct: +((Number(feet[rear === 'l' ? 0 : 1]?.fz ?? 0) / weight) * 100).toFixed(1),
      maxCopDeltaInStepMm: +(stepCoPMax * 1000).toFixed(3),
      chestPitchRangeDeg: [+(stepChestMin * 57.3).toFixed(1), +(stepChestMax * 57.3).toFixed(1)],
      settlePeakPct: +(settlePeak * 100).toFixed(1), settleMinAfterPeakPct: +(settleMinAfter * 100).toFixed(1),
      settleMinAtS: +settleMinAt.toFixed(3), settleMinFrame, settleSample: [...settleSample],
      settleLostFrames: settleLost, settleFrames,
      lift: { frames: liftFrames, legalFrames: liftLegalFrames, clearOkFrames: liftClearOkFrames,
        minClearMm: +(liftMinClear * 1000).toFixed(1), maxLegalStreak: liftMaxLegalStreak, issueCounts: liftIssueCounts },
    });
    if (stepEvents.length > STEP_WINDOW) stepEvents.shift();
    if (st.completedSteps >= 3) {
      if (speedSamples === 0) { speedFirstT = w.clock; speedFirstX = comX; }
      speedLastT = w.clock; speedLastX = comX; speedSamples++;
      speedLeadSum += leadMm;
    }
    process.stderr.write(`[walk ${startSide}] step ${st.completedSteps} t=${w.clock.toFixed(1)} front=${front} lead=${leadMm} width=${((f.z - r.z) * (front === 'l' ? 1 : -1) * 1000).toFixed(1)}
`);
    lastStepCompletedAt = w.clock;
    stepChestMin = Infinity; stepChestMax = -Infinity; stepCoPMax = 0;
    settlePeak = 0; settleMinAfter = Infinity; settleMinAt = 0; settleMinFrame = 0; settleLost = 0; settleFrames = 0; settleReached = false; settleSample.length = 0;
    liftFrames = 0; liftLegalFrames = 0; liftClearOkFrames = 0; liftMinClear = Infinity; liftLegalStreak = 0; liftMaxLegalStreak = 0; liftIssueCounts = {};
    if (targetSteps > 0 && st.completedSteps >= targetSteps && !stopped && ctl.walkActive) {
      ctl.stopWalk();
      stopped = true; stoppedAt = 0; stopCom = null;
      stopRequestedAt = w.clock;
    }
  }
  if (stopped) {
    if (ctl.walkActive) {
      if (w.clock - stopRequestedAt > 5) { failReason = 'stop-not-consumed'; break; }
    } else {
      if (!stopCom) { stopCom = [comX, comZ]; stoppedAt = w.clock; holdStartedAt = w.clock; }
      stopHoldDrift = Math.max(stopHoldDrift, Math.hypot(comX - stopCom[0], comZ - stopCom[1]));
      const both = !!fl.contact && !!fr.contact;
      stopHoldGap = both ? 0 : stopHoldGap + w.dt;
      stopMaxGap = Math.max(stopMaxGap, stopHoldGap);
      if (w.clock - stoppedAt >= 2.0) break;
    }
  }
  // 自动结果/失败
  const res = g.__SQC_WALK_RESULT;
  if (res?.status === 'failed') { failReason = res.reason || 'walk-failed'; break; }
  if (st.phase === 'done') { failReason ||= 'phase-done'; break; }
  if (started && targetSteps > 0 && !stopped && st.completedSteps !== undefined && st.completedSteps >= targetSteps
    && !ctl.walkActive && st.phase === 'hold') {
    // 控制入口可能已自动回到 singleLeg hold
    stopped = true; stoppedAt = w.clock; stopCom = [comX, comZ];
  }
}
if (started && !stopped && ctl.walkActive) ctl.stopWalk();
const completed = lastFrame ? (g.__SQC_SLS_STATE?.completedSteps ?? 0) : 0;
const speed: Record<string, number | null> = { meanStepTimeS: null, comXSpeedMmS: null, meanLeadMm: null };
if (speedSamples >= 2) {
  const dtv = speedLastT - speedFirstT;
  const dx = speedLastX - speedFirstX;
  speed.meanStepTimeS = +(dtv / (speedSamples - 1)).toFixed(3);
  speed.comXSpeedMmS = dtv > 0 ? +((dx / dtv) * 1000).toFixed(2) : null;
  speed.meanLeadMm = +(speedLeadSum / speedSamples).toFixed(2);
}
const success = !fell && !nonFinite && !failReason && (targetSteps === 0 ? !!started : completed >= targetSteps && stopped && Math.abs(stopHoldDrift) <= 0.05 && stopMaxGap <= 0.10);
report(JSON.stringify({
  side: startSide, targetSteps, completed, success, fell, failReason: failReason || null,
  finalPhase: g.__SQC_SLS_STATE?.phase ?? null, finalResult: g.__SQC_SLS_STATE?.result ?? null,
  finalBlockers: g.__SQC_SLS_STATE?.nextBlockers ?? null, finalWaitT: g.__SQC_SLS_STATE?.pendingWaitT ?? null,
  finalShiftBlockers: g.__SQC_SLS_STATE?.shiftBlockers ?? null,
  simulatedSeconds: +(w.clock - entry).toFixed(3), minComY: +minComY.toFixed(3), groundMargin,
  speed, phaseTimes: Object.fromEntries(Object.entries(phaseTimes).map(([k, v]) => [k, +v.toFixed(3)])),
  stopHoldDrift: +stopHoldDrift.toFixed(4), stopMaxGap: +stopMaxGap.toFixed(3), stopConfirmedAt: +holdStartedAt.toFixed(3),
  handoffEvents,
  stepWindowLimit: STEP_WINDOW, stepEvents, lastFrame, topTransitions, transitions,
  app: { targetSpeed: appTargetSpeed, stage2: appStage2, pushPct: appPushPct },
  stage2: (globalThis as { __SQC_WALK_STAGE2?: unknown }).__SQC_WALK_STAGE2 ?? null,
  disturbance: (globalThis as { __SQC_WALK_DISTURBANCE?: unknown }).__SQC_WALK_DISTURBANCE ?? null,
  fastTrail: fastTraceOn ? fastTrail : undefined,
}));
if (!success) process.exitCode = 1;
