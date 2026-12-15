/**
 * P0 continuity probe for the rise handoff.
 *
 * Records every physical step from 100 ms before B (squat servo -> RiseCommand)
 * with the executor ledger, actual foot force/CoP/anchor and Stage0/Stage1/Stage2
 * readback. Acceptance is based on physics, not on Stage1 valid or HUD text.
 *
 * Usage (from project root):
 *   SEEDS=102 CASE=baseline node tools/run.mjs _probe-rise-continuity
 *   SEEDS=102 CASE=squat-only ALIGN_B_STEP=<step> node tools/run.mjs _probe-rise-continuity
 *   SEEDS=102 CASE=live node tools/run.mjs _probe-rise-continuity
 *
 * Output: .tmp/rise-probe/<case>-seed<seed>.jsonl + .summary.json
 */
import fs from 'node:fs';
import path from 'node:path';
import './_env-web';
import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SquatRuntime } from '../src/core/squatRuntime';
import { baseState, resetBaseTable } from '../src/core/servo/baseTable';
import { supportCleanReset } from '../src/core/servo/supportClean';
import { resetRescueState } from '../src/core/servo/rescue';

const CASE = String(process.env.CASE ?? 'baseline').trim() || 'baseline';
const SEEDS = (process.env.SEEDS ?? '102')
  .split(',')
  .map((s) => Number(s.trim()))
  .filter((s) => Number.isFinite(s));
const DESCENT = Number(process.env.RISE_DESCENT ?? 5.0);
const AUTO = Number(process.env.SQC_AUTO_RISE_T ?? 0.2);
const AFTER = Math.max(1, Number(process.env.RISE_PROBE_AFTER ?? 6));
const PRE_S = Math.max(0, Number(process.env.RISE_PROBE_PRE ?? 0.1));
const ALIGN_B_STEP = Number(process.env.ALIGN_B_STEP ?? NaN);
const OUT_DIR = path.resolve(process.cwd(), process.env.RISE_PROBE_DIR ?? '.tmp/rise-probe');
fs.mkdirSync(OUT_DIR, { recursive: true });

const mulberry = (seed: number): (() => number) => {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const AXES = [
  ['hip_l', 2], ['hip_r', 2],
  ['knee_l', 2], ['knee_r', 2],
  ['foot_l', 2], ['foot_r', 2],
  ['hip_l', 0], ['hip_r', 0], ['hip_l', 1], ['hip_r', 1],
  ['knee_l', 0], ['knee_r', 0], ['knee_l', 1], ['knee_r', 1],
  ['foot_l', 0], ['foot_r', 0], ['foot_l', 1], ['foot_r', 1],
  ['spine1', 2], ['spine2', 2], ['spine3', 2], ['neck', 2],
] as const;

const G = globalThis as Record<string, unknown>;
const typed = <T>(v: unknown): T | undefined => (v === undefined || v === null ? undefined : (v as T));

interface LedgerRec {
  cmd: number; pair: number; passive: number; external: number;
  applied: number; limit: number; saturated: number;
}
interface PropRec {
  src: string; kind: string; channel: string; pri: number;
  rad: number | null; tau: number | null; kp: number | null; kd: number | null;
}
interface AxisRec {
  name: string; axis: number; dof: number;
  q: number; qd: number; qRef: number | null;
  ledger: LedgerRec | null;
  frame: Record<string, number> | null;
  props: PropRec[];
  winner: string | null;
  final: { tau: number; src: string; present: number; reasons: string[] } | null;
}
interface HRec {
  t: number; step: number; clock: number;
  q: number[]; qd: number[];
  ledger: Array<LedgerRec | null>;
  applied: number[];
  appliedBy: Record<string, number>;
  feet: Array<Record<string, number | boolean | string | null>>;
  com: number[]; comVel: number[];
  base: string;
}

interface StepRec {
  case: string; seed: number;
  step: number; t: number; dt: number; rel: number | null; relStep: number | null;
  base: string;
  mass: number; mg: number;
  owner: number; mask: number;
  p: number | null; riseT: number | null; exit: string; done: number;
  gate: Record<string, unknown> | null;
  stage1: Record<string, unknown> | null;
  stage1Cmd: Record<string, unknown> | null;
  stage1B: Record<string, unknown> | null;
  copTrace: Record<string, unknown> | null;
  hold: number; fall: number | null;
  com: number[]; comVel: number[]; hipY: number | null; torsoPitch: number | null;
  q: number[]; qd: number[]; qRef: number[] | null; qdRef: null;
  feet: Array<Record<string, unknown> | null>;
  axes: Record<string, AxisRec>;
  exec: Record<string, unknown> | null;
  stage2: Record<string, unknown> | null;
  finals: Record<string, unknown> | null;
  entryReceipt: Record<string, unknown> | null;
  motionAllowed: number;
  ownerPhase: string;
  stage1Fresh: number;
  execOk: number;
  fallReason: string | null;
  pdSplit: Record<string, unknown> | null;
  own: Record<string, unknown> | null;
  upper: Record<string, unknown> | null;
  upperTorque: Record<string, unknown> | null;
  note?: string;
}

function envNum(key: string, def: number): number {
  const v = Number(process.env[key]);
  return Number.isFinite(v) ? v : def;
}

function applyCase(): void {
  if (CASE === 'squat-only') process.env.SQC_AUTO_RISE_ENABLE = '0';
  else delete process.env.SQC_AUTO_RISE_ENABLE;
  if (CASE === 'entry-hold') process.env.SQR_ENTRY_HOLD = '1';
  else delete process.env.SQR_ENTRY_HOLD;
  if (CASE === 'live') process.env.SQR_ENTRY_HOLD = '0';
}

function captureH(w: World, ctl: ControlModule, step: number): HRec {
  const body = w.body;
  const n = body.dofs.length;
  const q = new Array<number>(n);
  const qd = new Array<number>(n);
  const ledger = new Array<LedgerRec | null>(n);
  const applied = new Array<number>(n);
  const appliedBy: Record<string, number> = {};
  for (let i = 0; i < n; i++) {
    q[i] = body.dofs[i]!.angle;
    qd[i] = body.dofs[i]!.vel;
    const l = w.executor.ledger[i];
    ledger[i] = l ? {
      cmd: l.cmd, pair: l.pair ?? 0, passive: l.passive ?? 0, external: l.external ?? 0,
      applied: l.applied, limit: l.limit ?? 0, saturated: l.saturated ? 1 : 0,
    } : null;
    applied[i] = l?.applied ?? 0;
    const d = body.dofs[i]!;
    if (/^(hip|knee|foot|spine|neck)/.test(d.name)) appliedBy[`${d.name}/${d.axis}`] = applied[i]!;
  }
  return {
    t: w.clock, step, clock: w.clock, q, qd, ledger, applied, appliedBy,
    feet: feetRec(w, ctl),
    com: Array.from(ctl.sensors.com), comVel: Array.from(ctl.sensors.comVel),
    base: baseState(),
  };
}

const footCopTmp = new Float64Array(3);
function signedCopMargin(poly: Array<{ x: number; z: number }> | undefined, x: number, z: number): number | null {
  if (!poly || poly.length < 3 || !Number.isFinite(x) || !Number.isFinite(z)) return null;
  let m = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!; const b = poly[(i + 1) % poly.length]!;
    const ex = b.x - a.x, ez = b.z - a.z;
    const len = Math.hypot(ex, ez);
    if (len < 1e-9) continue;
    const cross = (ex * (z - a.z) - ez * (x - a.x)) / len;
    m = Math.min(m, cross);
  }
  return Number.isFinite(m) ? m : null;
}
function feetRec(w: World, ctl: ControlModule): Array<Record<string, unknown> | null> {
  const st0 = typed<{ feet?: Array<Record<string, unknown> & { sensor?: Record<string, unknown> }> }>(G.__SQC_STAGE0);
  const anchors = typed<Record<string, { active?: number; err?: number }>>(G.__SQC_FOOT_ANCHOR);
  const out: Array<Record<string, unknown> | null> = [];
  for (const side of ['l', 'r'] as const) {
    const idx = side === 'l' ? 0 : 1;
    const f = st0?.feet?.[idx];
    const rawFz = w.body.footNormalForce(side, w.dt);
    const copOk = w.body.footCoP(side, w.dt, footCopTmp);
    const bi = w.body.indexByKey.get(`foot_${side}`);
    const rb = bi !== undefined ? w.body.bodies[bi]! : null;
    const p = rb ? rb.translation() : { x: 0, y: 0, z: 0 };
    const v = rb ? rb.linvel() : { x: 0, y: 0, z: 0 };
    const sensor = f?.sensor as Record<string, unknown> | undefined;
    out.push(f ? {
      side,
      fzRaw: rawFz,
      fz: f.fz ?? sensor?.fz ?? null,
      fzFiltered: sensor?.fzFiltered ?? null,
      contact: !!f.contact,
      state: f.state ?? null,
      gripLevel: f.gripLevel ?? null,
      gripState: f.gripState ?? null,
      gripOk: f.gripOk ?? null,
      copValid: copOk ? 1 : 0,
      copX: copOk ? footCopTmp[0]! : null,
      copZ: copOk ? footCopTmp[1]! : null,
      copXf: sensor?.copXFiltered ?? null,
      copZf: sensor?.copZFiltered ?? null,
      rawCopMargin: signedCopMargin(f.supportPolygon as Array<{ x: number; z: number }> | undefined, Number(sensor?.copX ?? NaN), Number(sensor?.copZ ?? NaN)),
      filtCopMargin: signedCopMargin(f.supportPolygon as Array<{ x: number; z: number }> | undefined, Number(sensor?.copXFiltered ?? NaN), Number(sensor?.copZFiltered ?? NaN)),
      anchorErr: anchors?.[side]?.err ?? null,
      footSpeed: Math.hypot(v.x, v.z),
      footX: p.x, footY: p.y, footZ: p.z,
      supportMinX: f.supportMinX ?? null, supportMaxX: f.supportMaxX ?? null,
      supportMinZ: f.supportMinZ ?? null, supportMaxZ: f.supportMaxZ ?? null,
      ankleReserve: f.ankleReserve ?? null,
      cwcOk: f.cwcOk ?? null,
      supportOk: f.supportOk ?? null,
      comX: ctl.sensors.com[0]!, comZ: ctl.sensors.com[2]!,
    } : { side, fzRaw: rawFz, copValid: copOk ? 1 : 0, footX: p.x, footY: p.y, footZ: p.z, note: 'no-stage0' });
  }
  return out;
}

function stepRec(w: World, ctl: ControlModule, seed: number, bStep: number | null): StepRec {
  const body = w.body;
  const n = body.dofs.length;
  const cmdAudit = typed<{ t: number; items: Record<string, PropRec[]> }>(G.__SQC_CMD_AUDIT);
  const finalWriter = typed<Record<string, string>>(G.__SQC_FINAL_WRITER);
  const frame = typed<{ joints: Array<Record<string, number | boolean>> }>(G.__SQC_FRAME_COMMAND);
  const riseRef = typed<{ qRef?: Float64Array; p?: number; active?: number; t?: number }>(G.__SQR_RISE_REF);
  const st0 = typed<{ q?: Float64Array; qd?: Float64Array }>(G.__SQC_STAGE0);
  const axes: Record<string, AxisRec> = {};
  for (const [name, axis] of AXES) {
    const i = body.dofByName(name, axis);
    if (i < 0) continue;
    const key = `${name}/${axis}`;
    const l = w.executor.ledger[i];
    const fj = frame?.joints?.[i] as Record<string, number | boolean> | undefined;
    const props = cmdAudit?.items?.[key] ?? [];
    axes[key] = {
      name, axis, dof: i,
      q: body.dofs[i]!.angle,
      qd: body.dofs[i]!.vel,
      qRef: riseRef?.qRef && Number.isFinite(riseRef.qRef[i]) ? riseRef.qRef[i]! : (st0?.q && Number.isFinite(st0.q[i]) ? st0.q[i]! : null),
      ledger: l ? {
        cmd: l.cmd, pair: l.pair ?? 0, passive: l.passive ?? 0, external: l.external ?? 0,
        applied: l.applied, limit: l.limit ?? 0, saturated: l.saturated ? 1 : 0,
      } : null,
      frame: fj ? {
        tau: Number(fj.tau ?? 0), driveTau: Number(fj.driveTau ?? 0), muscleTau: Number(fj.muscleTau ?? 0),
        passive: Number(fj.passive ?? 0), external: Number(fj.external ?? 0), gravityTau: Number(fj.gravityTau ?? 0),
        hasAngle: fj.hasAngle ? 1 : 0,
      } : null,
      props: props.map((p) => ({
        src: p.src, kind: p.kind, channel: p.channel ?? 'default', pri: p.pri,
        rad: p.rad, tau: p.tau, kp: p.kp, kd: p.kd,
      })),
      winner: finalWriter?.[key] ?? null,
    };
  }
  const finalsEarly = typed<{ valid?: number; phase?: string; finals?: Array<{ dof: number; tau: number; src: string; present: number; reasons: string[] }>; failed?: string | null }>(G.__SQC_STAGE1_FINALS);
  if (finalsEarly?.finals) {
    for (const f of finalsEarly.finals) {
      const d = body.dofs[f.dof];
      if (!d) continue;
      const key = `${d.name}/${d.axis}`;
      const a = axes[key];
      if (a) a.final = { tau: f.tau, src: f.src, present: f.present, reasons: f.reasons ?? [] };
    }
  }
  const riseCmd = typed<{ p?: number; done?: number; exit?: string; elapsed?: number }>(G.__SQC_RISE_CMD);
  const gate = typed<Record<string, unknown>>(G.__SQC_RISE_GATE);
  const stage1 = typed<Record<string, unknown>>(G.__SQC_USE_STAGE1);
  const stage1Cmd = typed<Record<string, unknown>>(G.__SQC_STAGE1_CMD);
  const stage1B = typed<Record<string, unknown>>(G.__SQC_STAGE1B_FORCE);
  const copTrace = typed<Record<string, unknown>>(G.__SQC_STAGE1_COP_TRACE);
  const hold = typed<{ t?: number }>(G.__SQC_STAGE1_HOLD);
  const stage2 = typed<Record<string, unknown>>(G.__SQC_STAGE2_STATE);
  const finals = typed<Record<string, unknown>>(G.__SQC_STAGE1_FINALS);
  const pdSplit = typed<Record<string, unknown>>(G.__PD_SPLIT);
  const own = typed<Record<string, unknown>>(G.__SQC_STAGE1_OWN);
  const upper = typed<Record<string, unknown>>(G.__SQC_UPPER_REF_CONSUMED);
  const upperTorque = typed<Record<string, unknown>>(G.__SQC_UPPER_TORQUE);
  const anklePosture = typed<Record<string, unknown>>(G.__SQC_ANKLE_POSTURE);
  const worldIk = typed<Record<string, unknown>>(G.__SQC_WORLD_IK);
  const footIkDbg = typed<Record<string, unknown>>(G.__SQC_FOOT_IK_DBG);
  const supportSolve = typed<Record<string, unknown>>(G.__SQC_SUPPORT_SOLVE);
  const stage1Out = typed<Record<string, unknown>>(G.__SQC_STAGE1_OUT);
  const standHandoff = typed<Record<string, unknown>>(G.__SQC_STAND_HANDOFF);
  const directDbg = typed<Record<string, unknown>>(G.__SQC_DIRECT_DBG);
  const entryReceipt = typed<Record<string, unknown>>(G.__SQC_RISE_ENTRY_RECEIPT);
  const execDetail = typed<Record<string, unknown>>(G.__SQC_EXEC_DETAIL);
  const hipAnchorL = body.dofByName('hip_l', 2) >= 0 ? body.dofs[body.dofByName('hip_l', 2)]!.anchorWorld[1]! : null;
  const hipAnchorR = body.dofByName('hip_r', 2) >= 0 ? body.dofs[body.dofByName('hip_r', 2)]!.anchorWorld[1]! : null;
  const q = new Array<number>(n);
  const qd = new Array<number>(n);
  for (let i = 0; i < n; i++) { q[i] = body.dofs[i]!.angle; qd[i] = body.dofs[i]!.vel; }
  const owner = typed<{ session?: number; active?: number; mask?: number[] }>(G.__SQC_RISE_OWNER);
  return {
    case: CASE, seed,
    step: w.steps, t: w.clock, dt: w.dt,
    rel: bStep !== null ? w.clock : null,
    relStep: bStep !== null ? w.steps - bStep : null,
    base: baseState(),
    mass: w.sk.massTotal, mg: w.sk.massTotal * 9.81,
    owner: owner?.session ?? 0,
    mask: Array.isArray(owner?.mask) ? owner!.mask!.length : 0,
    p: riseCmd?.p ?? null,
    riseT: Number.isFinite(riseCmd?.elapsed) ? riseCmd!.elapsed! : null,
    exit: riseCmd?.exit ?? '',
    done: riseCmd?.done === 1 ? 1 : 0,
    gate: gate ?? null,
    stage1: stage1 ?? null,
    stage1Cmd: stage1Cmd ?? null,
    stage1B: stage1B ?? null,
    copTrace: copTrace ?? null,
    hold: hold?.t !== undefined ? 1 : 0,
    fall: null,
    com: Array.from(ctl.sensors.com), comVel: Array.from(ctl.sensors.comVel),
    hipY: hipAnchorL !== null && hipAnchorR !== null ? 0.5 * (hipAnchorL + hipAnchorR) : null,
    torsoPitch: Number.isFinite(ctl.sensors.torsoTilt?.[0]) ? ctl.sensors.torsoTilt[0]! : null,
    q, qd, qRef: riseRef?.qRef ? Array.from(riseRef.qRef) : null, qdRef: null,
    feet: feetRec(w, ctl),
    axes,
    exec: execDetail ?? null,
    stage2: stage2 ?? null,
    finals: finals ?? null,
    entryReceipt: entryReceipt ?? null,
    motionAllowed: Number((gate as { motionAllowed?: number } | undefined)?.motionAllowed ?? 0),
    ownerPhase: String((typed<{ phase?: string }>(G.__SQC_RISE_OWNER)?.phase) ?? ''),
    stage1Fresh: Number((gate as { stage1Fresh?: number } | undefined)?.stage1Fresh ?? 0),
    execOk: Number((gate as { execOk?: number } | undefined)?.execOk ?? 1),
    fallReason: null,
    pdSplit: pdSplit ?? null,
    own: own ?? null,
    upper: upper ?? null,
    upperTorque: upperTorque ?? null,
    anklePosture: anklePosture ?? null,
    worldIk: worldIk ?? null,
    footIkDbg: footIkDbg ?? null,
    supportSolve: supportSolve ?? null,
    stage1Out: stage1Out ?? null,
    standHandoff: standHandoff ?? null,
    directDbg: directDbg ?? null,
  };
}

function summarize(rows: StepRec[], h: HRec | null, bStep: number | null, seed: number): Record<string, unknown> {
  const after = rows.filter((r) => r.relStep !== null && r.relStep >= 1);
  const firstUnload: Record<string, number | null> = { l: null, r: null };
  let firstLowTotal: number | null = null;
  let lowRun = 0;
  let lowRunMax = 0;
  let minFzL = Infinity;
  let minFzR = Infinity;
  const window = (ms: number): { fz: number | null; comDy: number | null } => {
    const s = after.filter((r) => (r.relStep ?? 0) * r.dt <= ms / 1000 + 1e-9);
    if (s.length === 0) return { fz: null, comDy: null };
    let sum = 0;
    let n = 0;
    for (const r of s) {
      const l = Number((r.feet[0] as Record<string, unknown> | null)?.fzRaw ?? NaN);
      const rr = Number((r.feet[1] as Record<string, unknown> | null)?.fzRaw ?? NaN);
      if (Number.isFinite(l) && Number.isFinite(rr)) { sum += l + rr; n++; }
    }
    const comH = h?.com[1] ?? (bStep !== null ? rows.find((r) => r.step === bStep)?.com[1] : undefined);
    const comNow = s[s.length - 1]!.com[1];
    return { fz: n ? sum / n : null, comDy: Number.isFinite(comH) && Number.isFinite(comNow) ? comNow - comH! : null };
  };
  const firstBreak: Record<string, number | null> = {};
  const firstSaturation: Record<string, number | null> = {};
  const finalMissing: Record<string, number> = {};
  const execMismatch: Record<string, number> = {};
  const legalZero: Record<string, number> = {};
  const nonfiniteFinal: Record<string, number> = {};
  const staleCommitted: Record<string, number> = {};
  let duplicateFinal = 0;
  let finalVsAppliedMaxErr = 0;
  let motionDisallowedAdvance = 0;
  let prevRiseT: number | null = null;
  const prevApplied = new Map<string, number>();
  let prevFzL = NaN, prevFzR = NaN;
  let prevContactL: boolean | null = null, prevContactR: boolean | null = null;
  let maxTauJump = 0, maxTauJumpAxis = '';
  let maxTauJumpRel = -1;
  let maxFzStep = 0, maxFzSingle = 0, maxFzTotal = 0;
  let maxQd = 0, maxQdAxis = '';
  let contactFlips = 0;
  let tauJumpCount = 0, qdBounceCount = 0, fzStepCount = 0;
  for (const r of after) {
    for (const [key, a] of Object.entries(r.axes)) {
      const ap = a.ledger?.applied ?? 0;
      const prev = prevApplied.get(key);
      if (prev !== undefined) {
        const d = Math.abs(ap - prev);
        if (d > maxTauJump) { maxTauJump = d; maxTauJumpAxis = key; maxTauJumpRel = r.relStep ?? -1; }
        if (d > 30) tauJumpCount++;
      }
      prevApplied.set(key, ap);
      const qd = Math.abs(a.qd);
      if (qd > maxQd) { maxQd = qd; maxQdAxis = key; }
      if (qd > 15 && /^(hip|knee|foot)/.test(key)) qdBounceCount++;
    }
    const fzLStep = Number((r.feet[0] as Record<string, unknown> | null)?.fzRaw ?? NaN);
    const fzRStep = Number((r.feet[1] as Record<string, unknown> | null)?.fzRaw ?? NaN);
    if (Number.isFinite(fzLStep) && Number.isFinite(fzRStep)) {
      maxFzSingle = Math.max(maxFzSingle, fzLStep, fzRStep);
      maxFzTotal = Math.max(maxFzTotal, fzLStep + fzRStep);
      if (Number.isFinite(prevFzL)) { const d = Math.abs(fzLStep - prevFzL); maxFzStep = Math.max(maxFzStep, d); if (d > 400) fzStepCount++; }
      if (Number.isFinite(prevFzR)) { const d = Math.abs(fzRStep - prevFzR); maxFzStep = Math.max(maxFzStep, d); if (d > 400) fzStepCount++; }
      prevFzL = fzLStep; prevFzR = fzRStep;
    }
    const cL = !!(r.feet[0] as Record<string, unknown> | null)?.contact;
    const cR = !!(r.feet[1] as Record<string, unknown> | null)?.contact;
    if (prevContactL !== null && prevContactL !== cL) contactFlips++;
    if (prevContactR !== null && prevContactR !== cR) contactFlips++;
    prevContactL = cL; prevContactR = cR;
    if (r.motionAllowed === 0 && prevRiseT !== null && r.riseT !== null && r.riseT > prevRiseT + 1e-9) motionDisallowedAdvance++;
    if (r.riseT !== null) prevRiseT = r.riseT;
    const finList = (r.finals?.finals as Array<{ dof: number; tau: number; src: string; present: number; reasons: string[] }> | undefined) ?? null;
    if (finList) {
      const dofs = finList.map((f) => f.dof);
      if (dofs.length !== new Set(dofs).size) duplicateFinal++;
    }
    const cmdT = Number(r.stage1Cmd?.t ?? NaN);
    for (const [key, a] of Object.entries(r.axes)) {
      const applied = a.ledger?.applied ?? 0;
      if (a.ledger?.saturated && firstSaturation[key] === undefined) firstSaturation[key] = r.relStep;
      const fin = a.final;
      if (!fin) {
        if (r.finals) finalMissing[key] = (finalMissing[key] ?? 0) + 1;
        continue;
      }
      if (fin.src === 'stage1.zero') legalZero[key] = (legalZero[key] ?? 0) + 1;
      if (fin.reasons.some((x) => x.startsWith('nonfinite'))) nonfiniteFinal[key] = (nonfiniteFinal[key] ?? 0) + 1;
      if (fin.present) {
        const err = Math.abs(applied - fin.tau);
        if (!a.ledger?.saturated) finalVsAppliedMaxErr = Math.max(finalVsAppliedMaxErr, err);
        if (err > 1e-6 && !a.ledger?.saturated) execMismatch[key] = (execMismatch[key] ?? 0) + 1;
        if (Math.abs(fin.tau) > 1 && Math.abs(applied) < 0.01 && firstBreak[key] === undefined) firstBreak[key] = r.relStep;
        if (fin.src === 'stage1.final' && Number.isFinite(cmdT) && Math.abs(cmdT - (r.t - r.dt)) > 1e-6) {
          staleCommitted[key] = (staleCommitted[key] ?? 0) + 1;
        }
      }
    }
    const fL = Number((r.feet[0] as Record<string, unknown> | null)?.fzRaw ?? NaN);
    const fR = Number((r.feet[1] as Record<string, unknown> | null)?.fzRaw ?? NaN);
    const total = fL + fR;
    if (Number.isFinite(fL)) { minFzL = Math.min(minFzL, fL); if (fL < 1 && firstUnload.l === null) firstUnload.l = r.relStep; }
    if (Number.isFinite(fR)) { minFzR = Math.min(minFzR, fR); if (fR < 1 && firstUnload.r === null) firstUnload.r = r.relStep; }
    if (Number.isFinite(total) && total < 0.6 * r.mg) {
      if (firstLowTotal === null) firstLowTotal = r.relStep;
      lowRun++;
      lowRunMax = Math.max(lowRunMax, lowRun);
    } else lowRun = 0;
  }
  const doneRow = rows.find((r) => r.done === 1);
  const standRow = rows.find((r) => r.base === 'stand' && r.relStep !== null && r.relStep > 0 && r.step > 0);
  const fallRow = rows.find((r) => r.fall !== null);
  const hbStat = {
    rows: 0, hold: 0, ankle: 0, hip: 0, fail: 0,
    firstHip: null as number | null, firstFail: null as number | null,
    maxDemand: 0, maxRollDev: 0, maxRollVel: 0, maxLoadAsym: 0, maxXcomErr: 0, minCopMargin: 1, maxHipBias: 0,
  };
  for (const r of after) {
    const hb = (r.stage2 as { hipBalance?: Record<string, unknown> } | null)?.hipBalance;
    if (!hb) continue;
    hbStat.rows++;
    const s = String(hb.strategy ?? '');
    if (s === 'hold') hbStat.hold++;
    else if (s === 'ankle') hbStat.ankle++;
    else if (s === 'hip') { hbStat.hip++; if (hbStat.firstHip === null) hbStat.firstHip = r.relStep; }
    else if (s === 'fail') { hbStat.fail++; if (hbStat.firstFail === null) hbStat.firstFail = r.relStep; }
    hbStat.maxDemand = Math.max(hbStat.maxDemand, Number(hb.demandVsReserveL) || 0, Number(hb.demandVsReserveR) || 0);
    hbStat.maxRollDev = Math.max(hbStat.maxRollDev, Math.abs(Number(hb.rollDeviation) || 0));
    hbStat.maxRollVel = Math.max(hbStat.maxRollVel, Math.abs(Number(hb.pelvisRollVel) || 0));
    hbStat.maxLoadAsym = Math.max(hbStat.maxLoadAsym, Math.abs(Number(hb.loadAsym) || 0));
    hbStat.maxXcomErr = Math.max(hbStat.maxXcomErr, Math.abs(Number(hb.xcomZErr) || 0));
    hbStat.minCopMargin = Math.min(hbStat.minCopMargin, Number(hb.copMarginNorm ?? 1));
    hbStat.maxHipBias = Math.max(hbStat.maxHipBias, Math.abs(Number(hb.hipBias) || 0));
  }
  const w1 = window(100), w2 = window(200), w5 = window(500);
  const holdSteps = after.filter((r) => r.hold === 1).length;
  const last = rows[rows.length - 1];
  return {
    case: CASE, seed,
    bStep, hT: h?.t ?? null, hStep: h?.step ?? null,
    endT: last?.t ?? null, endStep: last?.step ?? null,
    fell: fallRow ? 1 : 0, fallStep: fallRow?.relStep ?? null, fallReason: fallRow?.fallReason ?? null,
    doneStep: doneRow?.relStep ?? null, standStep: standRow?.relStep ?? null,
    holdSteps,
    hipBalance: hbStat,
    firstBreakStep: firstBreak,
    firstSaturationStep: firstSaturation,
    firstUnloadStep: firstUnload,
    firstLowTotalStep: firstLowTotal,
    lowTotalRunMaxSteps: lowRunMax,
    minFzL: Number.isFinite(minFzL) ? minFzL : null,
    minFzR: Number.isFinite(minFzR) ? minFzR : null,
    meanFz100: w1.fz, meanFz200: w2.fz, meanFz500: w5.fz,
    comDy100mm: w1.comDy !== null ? w1.comDy! * 1000 : null,
    comDy200mm: w2.comDy !== null ? w2.comDy! * 1000 : null,
    comDy500mm: w5.comDy !== null ? w5.comDy! * 1000 : null,
    finalMissing, execMismatch, legalZero, nonfiniteFinal, staleCommitted, duplicateFinal,
    finalVsAppliedMaxErr, motionDisallowedAdvance,
    maxTauJumpNm: +maxTauJump.toFixed(1), maxTauJumpAxis, maxTauJumpRel,
    tauJump30Count: tauJumpCount, maxFzStep: +maxFzStep.toFixed(0), maxFzSingle: +maxFzSingle.toFixed(0),
    maxFzTotal: +maxFzTotal.toFixed(0), fzStep400Count: fzStepCount,
    maxQd: +maxQd.toFixed(2), maxQdAxis, qdBounce15Count: qdBounceCount, contactFlips,
    hApplied: h ? {
      hipL: h.appliedBy['hip_l/2'] ?? null,
      hipR: h.appliedBy['hip_r/2'] ?? null,
      kneeL: h.appliedBy['knee_l/2'] ?? null,
      kneeR: h.appliedBy['knee_r/2'] ?? null,
      footL: h.appliedBy['foot_l/2'] ?? null,
      footR: h.appliedBy['foot_r/2'] ?? null,
      spine1: h.appliedBy['spine1/2'] ?? null,
      neck: h.appliedBy['neck/2'] ?? null,
    } : null,
  };
}

function runSeed(seed: number): void {
  // 与网页 main.ts 的 ?seed=N 完全同源：mulberry(N*100+1)，否则同 seed 不是同一条随机序列。
  Math.random = mulberry(seed * 100 + 1);
  applyCase();
  if (CASE === 'live') process.env.SQC_AUTO_RISE_ENABLE = '1';
  resetBaseTable();
  const w = new World();
  const ctl = new ControlModule(w, { postureTone: 8 });
  ctl.actions.idleEnabled = true;
  w.controller = ctl;
  w.reset();
  supportCleanReset();
  resetRescueState();
  const rt = new SquatRuntime(w, ctl);
  const oldT = process.env.SQD_T;
  process.env.SQD_T = String(DESCENT);
  process.env.SQC_AUTO_RISE_T = String(AUTO);
  rt.start();
  if (oldT === undefined) delete process.env.SQD_T; else process.env.SQD_T = oldT;

  const jsonl = path.join(OUT_DIR, `${CASE}-seed${seed}.jsonl`);
  const stream = fs.createWriteStream(jsonl, { flags: 'w' });
  const rows: StepRec[] = [];
  let h: HRec | null = null;
  let bStep: number | null = Number.isFinite(ALIGN_B_STEP) ? ALIGN_B_STEP : null;
  let sawB = false;
  let standSince: number | null = null;
  let fallSince: number | null = null;
  const maxSteps = Math.max(1, Math.round((2 + DESCENT + AUTO + AFTER) / w.dt));
  for (let k = 0; k < maxSteps; k++) {
    rt.step();
    const hg = typed<{ t?: number }>(G.__SQC_RISE_HANDOFF);
    if (!sawB && hg) {
      sawB = true;
      if (bStep === null) bStep = w.steps;
      h = captureH(w, ctl, w.steps);
    }
    if (CASE === 'squat-only' && hg) sawB = true;
    const relStep = bStep !== null ? w.steps - bStep : -1;
    const preSteps = Math.ceil(PRE_S / w.dt);
    if (relStep < -preSteps) continue;
    const fallNum = rt.court && rt.court.fall >= 0 ? rt.court.fall : -1;
    if (relStep > 0) {
      if (fallNum >= 0) {
        if (fallSince === null) fallSince = w.clock;
        if (w.clock - fallSince > 0.3) { stream.end(); break; }
      }
      if (baseState() === 'stand') {
        if (standSince === null) standSince = w.clock;
        if (w.clock - standSince >= 2.0) { stream.end(); break; }
      }
    }
    const rec = stepRec(w, ctl, seed, bStep);
    rec.rel = bStep !== null ? w.clock - (h?.t ?? bStep * w.dt) : null;
    rec.fall = fallNum >= 0 ? fallNum : null;
    rec.fallReason = fallNum >= 0 && rt.court ? rt.court.reason : null;
    rows.push(rec);
    stream.write(JSON.stringify(rec) + '\n');
  }
  stream.end();
  if (bStep === null) {
    console.log(`SUMMARY ${JSON.stringify({ case: CASE, seed, error: 'no-B' })}`);
    return;
  }
  let summary: Record<string, unknown>;
  try {
    summary = summarize(rows, h, bStep, seed);
  } catch (e) {
    summary = { case: CASE, seed, error: String(e) };
  }
  const summaryPath = path.join(OUT_DIR, `${CASE}-seed${seed}.summary.json`);
  const hAppliedRaw: Array<{ i: number; name: string; axis: number; v: number }> = [];
  if (h) {
    for (let i = 0; i < h.applied.length; i++) {
      const d = w.body.dofs[i];
      if (!d) continue;
      if (!/^(hip|knee|foot|spine|neck)/.test(d.name)) continue;
      if (Math.abs(h.applied[i] ?? 0) <= 1e-9) continue;
      hAppliedRaw.push({ i, name: d.name, axis: d.axis, v: h.applied[i]! });
    }
  }
  fs.writeFileSync(summaryPath, JSON.stringify({ ...summary, hAppliedRaw }, null, 2));
  console.log(`SUMMARY ${JSON.stringify(summary)}`);
  console.log(`TRACE ${jsonl}`);
}

for (const seed of SEEDS) runSeed(seed);
