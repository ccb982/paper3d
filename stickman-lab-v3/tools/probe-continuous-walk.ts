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
  __SQC_FAST_WALK?: Record<string, unknown>;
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
const appMaxSteps = Math.max(0, Number(process.env.PROBE_MAX_STEPS ?? 0) || 0);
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
let completedStepsObserved = 0;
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
const observeStop = (comX: number, comZ: number, feet: Array<Record<string, unknown>>): boolean => {
  if (!stopped) return false;
  if (ctl.walkActive) {
    if (w.clock - stopRequestedAt > 5) { failReason = 'stop-not-consumed'; return true; }
    return false;
  }
  if (!stopCom) { stopCom = [comX, comZ]; stoppedAt = w.clock; holdStartedAt = w.clock; }
  stopHoldDrift = Math.max(stopHoldDrift, Math.hypot(comX - stopCom[0], comZ - stopCom[1]));
  const both = !!feet[0]?.contact && !!feet[1]?.contact;
  stopHoldGap = both ? 0 : stopHoldGap + w.dt;
  stopMaxGap = Math.max(stopMaxGap, stopHoldGap);
  return w.clock - stoppedAt >= 2.0;
};
let prevSubstate = '';
const handoffEvents: Array<Record<string, unknown>> = [];
const fastTrail: Array<Record<string, unknown>> = [];
const fastTraceOn = String(process.env.PROBE_FAST ?? '0') === '1';
const stepBodies: Array<Record<string, unknown>> = [];
const standSamples: Array<Record<string, unknown>> = [];
let standOrigin: [number, number] | null = null;
let lastStandSampleT = -99;
let prevFwMode = '';
type BodySnap = {
  tag: string; t: number; completedSteps: number | null; phase: string | null;
  side: Side | null; com: [number, number, number]; vel: [number, number, number]; xcom: [number, number, number];
  body: Record<string, { p: [number, number, number]; angDeg: [number, number, number]; v: [number, number, number]; w: [number, number, number] }>;
  upper: { p: [number, number, number]; rel: [number, number, number]; v: [number, number, number]; relV: [number, number, number]; mass: number } | null;
  feet: Record<string, unknown>;
  joints: Record<string, { qDeg: number; applied: number; cmd: number }[]>;
  st: Record<string, unknown>;
};
const keyPose = (key: string) => {
  const i = body.indexByKey.get(key); if (i === undefined) return null;
  const b = body.bodies[i]!; const p = b.translation(); const a = worldAngles(b.rotation()); const v = b.linvel(); const om = b.angvel();
  return { p: [+p.x.toFixed(4), +p.y.toFixed(4), +p.z.toFixed(4)] as [number, number, number],
    angDeg: [+(a[0] * 57.2958).toFixed(2), +(a[1] * 57.2958).toFixed(2), +(a[2] * 57.2958).toFixed(2)] as [number, number, number],
    v: [+v.x.toFixed(3), +v.y.toFixed(3), +v.z.toFixed(3)] as [number, number, number],
    w: [+om.x.toFixed(2), +om.y.toFixed(2), +om.z.toFixed(2)] as [number, number, number] };
};
const snapBody = (tag: string): void => {
  const stNow = g.__SQC_SLS_STATE; const st0Now = g.__SQC_STAGE0; const c = ctl.sensors.com; const cv = ctl.sensors.comVel;
  if (!stNow) return;
  const com: [number, number, number] = [+c[0]!.toFixed(4), +c[1]!.toFixed(4), +c[2]!.toFixed(4)];
  const vel: [number, number, number] = [+cv[0]!.toFixed(3), +cv[1]!.toFixed(3), +cv[2]!.toFixed(3)];
  const wh = Math.sqrt(9.81 / Math.max(0.55, c[1]!));
  const xcom: [number, number, number] = [+(c[0]! + cv[0]! / wh).toFixed(4), +(c[1]!).toFixed(4), +(c[2]! + cv[2]! / wh).toFixed(4)];
  const bodyMap: BodySnap['body'] = {};
  for (const key of ['pelvis','torso','spine1','spine2','spine3','spine4','neck','head','hip_l','hip_r','knee_l','knee_r','foot_l','foot_r','shoulder_l','shoulder_r','elbow_l','elbow_r','hand_l','hand_r']) {
    const p = keyPose(key); if (p) bodyMap[key] = p;
  }
  let um = 0; const uc = [0,0,0], uv = [0,0,0];
  for (let i = 0; i < body.bodies.length; i++) {
    const part = w.sk.bodies[i]; if (!part || !/^(head|spine\d+|arm_[lr]|hand_[lr])$/.test(part.key)) continue;
    const bd = body.bodies[i]!; const m = bd.mass(); const bc = bd.worldCom(); const bv = bd.linvel();
    um += m; uc[0] += m * bc.x; uc[1] += m * bc.y; uc[2] += m * bc.z; uv[0] += m * bv.x; uv[1] += m * bv.y; uv[2] += m * bv.z;
  }
  const torsoI = body.indexByKey.get('torso')!; const tb = body.bodies[torsoI]!; const tp = tb.translation(); const tvel = tb.linvel();
  const upper = um > 1e-9 ? {
    p: [+(uc[0] / um).toFixed(4), +(uc[1] / um).toFixed(4), +(uc[2] / um).toFixed(4)] as [number, number, number],
    rel: [+(uc[0] / um - tp.x).toFixed(4), +(uc[1] / um - tp.y).toFixed(4), +(uc[2] / um - tp.z).toFixed(4)] as [number, number, number],
    v: [+(uv[0] / um).toFixed(3), +(uv[1] / um).toFixed(3), +(uv[2] / um).toFixed(3)] as [number, number, number],
    relV: [+(uv[0] / um - tvel.x).toFixed(3), +(uv[1] / um - tvel.y).toFixed(3), +(uv[2] / um - tvel.z).toFixed(3)] as [number, number, number],
    mass: +um.toFixed(2),
  } : null;
  const feetSnap: Record<string, unknown> = {};
  for (let i = 0; i < 2; i++) {
    const fs = st0Now?.feet?.[i] ?? {};
    const row: Record<string, unknown> = {};
    for (const k of ['contact','fz','footX','footY','footZ','footTilt','gripLevel','gripReason','slipSpeed','frictionUse','copMarginNorm','copX','copZ','supportMinX','supportMaxX','supportMinZ','supportMaxZ']) {
      const v = fs[k]; row[k] = typeof v === 'number' ? +v.toFixed(typeof v === 'number' && Math.abs(v) > 0.001 && Math.abs(v) < 10 ? 4 : 2) : v;
    }
    feetSnap[i === 0 ? 'l' : 'r'] = row;
  }
  const joints: BodySnap['joints'] = {};
  for (const key of ['neck','spine1','spine2','spine3','spine4','hip_l','knee_l','foot_l','hip_r','knee_r','foot_r','shoulder_l','shoulder_r']) {
    const rows: Array<{ qDeg: number; applied: number; cmd: number }> = [];
    for (let ax = 0; ax < 3; ax++) {
      const di = dofIdx(key, ax); if (di < 0) { rows.push({ qDeg: NaN, applied: NaN, cmd: NaN }); continue; }
      const d = body.dofs[di]!; const led = w.executor.ledger[di];
      rows.push({ qDeg: +(d.angle * 57.2958).toFixed(2), applied: +(led?.applied ?? 0).toFixed(2), cmd: +(led?.cmd ?? 0).toFixed(2) });
    }
    joints[key] = rows;
  }
  const fw = (globalThis as { __SQC_FAST_WALK?: Record<string, unknown> }).__SQC_FAST_WALK;
  const stSnap: Record<string, unknown> = {
    completedSteps: stNow.completedSteps ?? null, phase: stNow.phase ?? null, stance: stNow.stanceSide ?? null,
    result: stNow.result ?? null, issues: stNow.issues ?? null, blockers: stNow.nextBlockers ?? null,
    fastMode: fw?.mode ?? null, fastSubstate: fw?.substate ?? null, correctedStepId: fw?.correctedStepId ?? null,
    swingTarget: fw?.swingTarget ?? null, landingError: fw?.landingError ?? null, swingReach: fw?.swingReach ?? null,
    unloadContactLost: fw?.unloadContactLost ?? null, stage2: fw?.stage2 ?? null, gate: fw?.gate ?? null,
    fz: fw?.fz ?? null, contacts: fw?.contacts ?? null,
  };
  stepBodies.push({ tag, t: +w.clock.toFixed(3), completedSteps: stNow.completedSteps ?? null, phase: stNow.phase ?? null,
    side: startSide, com, vel, xcom, body: bodyMap, upper, feet: feetSnap, joints, st: stSnap } as BodySnap);
  if (stepBodies.length > 1200) stepBodies.shift();
};
const slidePrev: Record<'l'|'r', {x:number;z:number;t:number} | null> = { l: null, r: null };
const slideTop: Array<Record<string, unknown>> = [];
let slideMaxContact = 0, slideMaxAir = 0, slideMaxContactGait = 0;
while (w.clock - entry < limit) {
  if (!started && w.clock >= entry) {
    if (!ctl.startWalk(startSide, true, { targetSpeed: appTargetSpeed, stage2: appStage2, app: appTargetSpeed > 0, maxSteps: appMaxSteps })) throw new Error('start rejected');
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
    const f0 = g.__SQC_STAGE0?.feet ?? [];
    const fw0 = g.__SQC_FAST_WALK as Record<string, unknown> | undefined;
    for (const side of ['l','r'] as const) {
      const idx = side === 'l' ? 0 : 1;
      const q = f0[idx]; if (!q) continue;
      const px = Number(q.footX), pz = Number(q.footZ);
      const prev = slidePrev[side];
      if (prev && Number.isFinite(px) && Number.isFinite(pz)) {
        const dt0 = w.clock - prev.t;
        if (dt0 > 1e-5) {
          const sp = Math.hypot(px - prev.x, pz - prev.z) / dt0;
          const cont = !!q.contact;
          if (cont) slideMaxContact = Math.max(slideMaxContact, sp); else slideMaxAir = Math.max(slideMaxAir, sp);
          if (cont && fw0?.mode !== 'prep') slideMaxContactGait = Math.max(slideMaxContactGait, sp);
          if (sp > 0.12 && fw0?.mode !== 'prep') {
            slideTop.push({ t:+w.clock.toFixed(3), side, sp:+sp.toFixed(2), contact:cont, fz:+Number(q.fz??0).toFixed(2), slip:+Number(q.slipSpeed??0).toFixed(3), grip:q.gripLevel, mode:fw0?.mode, st:fw0?.stance, sw:fw0?.swing, cx:+px.toFixed(3), cz:+pz.toFixed(3), step:fw0?.completed });
          }
        }
      }
      slidePrev[side] = { x:px, z:pz, t:w.clock };
    }
  }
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
  {
    const stateSteps = Number(g.__SQC_SLS_STATE?.completedSteps ?? 0);
    const fastSteps = Number(g.__SQC_FAST_WALK?.completed ?? 0);
    completedStepsObserved = Math.max(
      completedStepsObserved,
      Number.isFinite(stateSteps) ? stateSteps : 0,
      Number.isFinite(fastSteps) ? fastSteps : 0,
    );
    if (appMaxSteps > 0 && started && !stopped && !ctl.walkActive && completedStepsObserved >= appMaxSteps) {
      stopped = true; stoppedAt = 0; stopCom = null; stopRequestedAt = w.clock;
    }
    const cNow = ctl.sensors.com;
    if (observeStop(cNow[0]!, cNow[2]!, (g.__SQC_STAGE0?.feet ?? []) as Array<Record<string, unknown>>)) break;
  }
  {
    const fw = (globalThis as { __SQC_FAST_WALK?: Record<string, unknown> }).__SQC_FAST_WALK;
    const modeTag = String(fw?.mode ?? '');
    if (started && modeTag && modeTag !== prevFwMode) {
      snapBody('mode:' + modeTag + (fw?.substate ? '/' + String(fw.substate) : '') + (fw?.correctedStepId != null ? '#cid' + String(fw.correctedStepId) : ''));
      prevFwMode = modeTag;
    }
  }
  if (started && ctl.lowerCommand?.id === 'stand' && !ctl.walkActive) {
    const cst = ctl.sensors.com;
    if (!standOrigin) standOrigin = [cst[0]!, cst[2]!];
    if (w.clock - lastStandSampleT >= 0.199) {
      lastStandSampleT = w.clock;
      const st0s = g.__SQC_STAGE0; const fs = st0s?.feet ?? [];
      const footRow = (i: number) => {
        const f = fs[i]; if (!f) return null;
        return {
          contact: !!f.contact, fz: +(Number(f.fz ?? 0) / weight).toFixed(3),
          grip: f.gripLevel ?? null, why: f.gripReason ?? null,
          tiltDeg: +(Number(f.footTilt ?? 0) * 57.2958).toFixed(1),
          slip: +Number(f.slipSpeed ?? 0).toFixed(3),
          frictionUse: +Number(f.frictionUse ?? 0).toFixed(3),
          copMargin: +Number(f.copMarginNorm ?? 0).toFixed(3),
          cop: [+Number(f.copX ?? 0).toFixed(3), +Number(f.copZ ?? 0).toFixed(3)],
          x: +Number(f.footX ?? 0).toFixed(3), y: +Number(f.footY ?? 0).toFixed(3), z: +Number(f.footZ ?? 0).toFixed(3),
        };
      };
      const torque = (name: string) => {
        const out: number[] = [];
        for (let ax = 0; ax < 3; ax++) { const di = dofIdx(name, ax); out.push(di >= 0 ? +(w.executor.ledger[di]?.applied ?? 0).toFixed(2) : 0); }
        return out;
      };
      const q = (name: string) => { const di = dofIdx(name, 2); return di >= 0 ? +(w.body.dofs[di]!.angle * 57.2958).toFixed(2) : 0; };
      standSamples.push({
        t: +w.clock.toFixed(3), takeoverT: +(w.clock - stoppedAt).toFixed(3),
        com: [+cst[0]!.toFixed(4), +cst[1]!.toFixed(4), +cst[2]!.toFixed(4)],
        vel: [+ctl.sensors.comVel[0]!.toFixed(3), +ctl.sensors.comVel[1]!.toFixed(3), +ctl.sensors.comVel[2]!.toFixed(3)],
        drift: +Math.hypot(cst[0]! - standOrigin[0], cst[2]! - standOrigin[1]).toFixed(4),
        feet: { l: footRow(0), r: footRow(1) },
        ankleApplied: { l: torque('foot_l'), r: torque('foot_r') },
        ankleQ: { l: q('foot_l'), r: q('foot_r') },
      });
    }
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
    completedStepsObserved = Math.max(completedStepsObserved, st.completedSteps);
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
    snapBody('step:' + String(st.completedSteps) + ':confirm');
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
  if (observeStop(comX, comZ, feet as Array<Record<string, unknown>>)) break;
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
const completed = Math.max(completedStepsObserved, prevCompleted, Number(g.__SQC_SLS_STATE?.completedSteps ?? 0));
const speed: Record<string, number | null> = { meanStepTimeS: null, comXSpeedMmS: null, meanLeadMm: null };
if (speedSamples >= 2) {
  const dtv = speedLastT - speedFirstT;
  const dx = speedLastX - speedFirstX;
  speed.meanStepTimeS = +(dtv / (speedSamples - 1)).toFixed(3);
  speed.comXSpeedMmS = dtv > 0 ? +((dx / dtv) * 1000).toFixed(2) : null;
  speed.meanLeadMm = +(speedLeadSum / speedSamples).toFixed(2);
}
const requiredSteps = targetSteps > 0 ? targetSteps : appMaxSteps;
const stepGoalReached = requiredSteps === 0 || completed >= requiredSteps;
const stableStopObserved = requiredSteps === 0 || (stopped && holdStartedAt > 0 && Math.abs(stopHoldDrift) <= 0.05 && stopMaxGap <= 0.10);
const success = !fell && !nonFinite && !failReason && started && stepGoalReached && stableStopObserved;
report(JSON.stringify({
  side: startSide, targetSteps, completed, success, fell, failReason: failReason || null,
  finalPhase: g.__SQC_SLS_STATE?.phase ?? null, finalResult: g.__SQC_SLS_STATE?.result ?? null,
  finalBlockers: g.__SQC_SLS_STATE?.nextBlockers ?? null, finalWaitT: g.__SQC_SLS_STATE?.pendingWaitT ?? null,
  finalShiftBlockers: g.__SQC_SLS_STATE?.shiftBlockers ?? null,
  simulatedSeconds: +(w.clock - entry).toFixed(3), minComY: +minComY.toFixed(3), groundMargin,
  speed, standSamples, phaseTimes: Object.fromEntries(Object.entries(phaseTimes).map(([k, v]) => [k, +v.toFixed(3)])),
  stopHoldDrift: +stopHoldDrift.toFixed(4), stopMaxGap: +stopMaxGap.toFixed(3), stopConfirmedAt: +holdStartedAt.toFixed(3),
  handoffEvents,
  stepWindowLimit: STEP_WINDOW, stepEvents, lastFrame, topTransitions, transitions,
  stepBodies,
  app: { targetSpeed: appTargetSpeed, stage2: appStage2, pushPct: appPushPct },
  finalWorld: (() => { const st0 = g.__SQC_STAGE0; const c = ctl.sensors.com; const fl = footPart('l').translation(), fr = footPart('r').translation(); return { com: [+c[0]!.toFixed(4), +c[1]!.toFixed(4), +c[2]!.toFixed(4)], feet: { l: [+fl.x.toFixed(3), +fl.y.toFixed(3), +fl.z.toFixed(3)], r: [+fr.x.toFixed(3), +fr.y.toFixed(3), +fr.z.toFixed(3)] }, contacts: st0?.feet?.map(x => x.contact) ?? null, fz: st0?.feet?.map(x => +(Number(x.fz ?? 0) / weight).toFixed(2)) ?? null, walkActive: ctl.walkActive, singleLegActive: ctl.singleLegActive }; })(),
  stage2: (globalThis as { __SQC_WALK_STAGE2?: unknown }).__SQC_WALK_STAGE2 ?? null,
  disturbance: (globalThis as { __SQC_WALK_DISTURBANCE?: unknown }).__SQC_WALK_DISTURBANCE ?? null,
  fastTrail: fastTraceOn ? fastTrail : undefined,
  slideMaxContact: +slideMaxContact.toFixed(3), slideMaxAir: +slideMaxAir.toFixed(3), slideMaxContactGait: +slideMaxContactGait.toFixed(3), slideTop: slideTop.slice(0,80),
}));
if (!success) process.exitCode = 1;
