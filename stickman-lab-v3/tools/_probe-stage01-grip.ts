import fs from 'node:fs';
import './_env-web';
import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SquatRuntime } from '../src/core/squatRuntime';
import { DEFAULT_STAGE2_BASELINE, setStage2Baseline } from '../src/core/servo/stage2Baseline';
import { DEFAULT_STAGE2_PHASE_VECTOR, STAGE2_PHASE_TABLE_LEN, setStage2PhaseTable, stage2PhaseFromVector, stage2PhaseVector, type Stage2PhaseTable } from '../src/core/servo/stage2PhaseTable';

const SEED = Number(process.env.TRACE_SEED ?? 101);
const DESCENT = Number(process.env.GRIP_DESCENT ?? 5.0);
const T = Number(process.env.GRIP_T ?? 2.2);
const PUSH = Number(process.env.GRIP_PUSH ?? 0);
const PUSH_T = Number(process.env.GRIP_PUSH_T ?? 0.6);
const PUSH_AXIS = (process.env.GRIP_PUSH_AXIS ?? 'z').trim();
const DELAY = Number(process.env.GRIP_DELAY ?? 0.6);
const FILE = process.env.TRACE_BEST ?? 'data/stage2/best.json';

const mulberry = (seed: number): (() => number) => {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

type Best = { score?: number; phaseVector?: number[]; phaseParams?: Stage2PhaseTable };
let raw: Best = {};
try { raw = JSON.parse(fs.readFileSync(FILE, 'utf8')) as Best; } catch {}
const phase = raw.phaseVector && raw.phaseVector.length === STAGE2_PHASE_TABLE_LEN ? raw.phaseVector : raw.phaseParams ? stage2PhaseVector(raw.phaseParams) : DEFAULT_STAGE2_PHASE_VECTOR.slice();

type Stage0Foot = {
  fz: number; copX: number; copZ: number; copValid: boolean; contact: boolean; state: string;
  flat: boolean; footTilt: number; copPermit: boolean; copPermitReason: string;
  footRollError: number; footPitchError: number; footWorldRoll: number; footWorldPitch: number;
  sensor: { copMarginX: number; copMarginZ: number; copInside: boolean; footSpeed: number; fzFiltered: number };
  supportAreaRatio?: number; supportAreaTrend?: number; supportPolygonArea?: number; gripState?: string; gripStateReason?: string; footPoseError?: number[]; footRotationRate?: number;
};
type Stage0 = { feet: [Stage0Foot, Stage0Foot] };
type Stage1 = { fzL: number; fzR: number; copL: number; copR: number; feasible: boolean };
type Ext = { l?: { id: { hip: number; knee: number; ankle: number; feasible?: boolean }; ankle: number; sideOk?: boolean }; r?: { id: { hip: number; knee: number; ankle: number; feasible?: boolean }; ankle: number; sideOk?: boolean } };
type Gate = Record<string, { sideOk?: boolean; idFeasible?: boolean; contact?: boolean; baseSideOk?: boolean }>;
type Grip = { gripL?: number; gripR?: number; copInsideL?: number; copInsideR?: number; fzL?: number; fzR?: number; speedL?: number; speedR?: number };
type SupportCmd = Record<string, { smallGrip?: boolean; footStable?: boolean; directScale?: number; copErr?: number; fzErr?: number; rotErr?: number; angVelErr?: number; ankleFeasible?: boolean }>;
type AnkleCmd = Record<string, { tau?: number; need?: number; sat?: boolean; feasible?: boolean; min?: number; max?: number; fzDes?: number; fzAct?: number; copDes?: number; copAct?: number; copVel?: number }>;
type FootTask = Record<string, { gripOk?: boolean; posErr?: number; rotErr?: number; linVelErr?: number; angVelErr?: number }>;

const g = globalThis as {
  __SQC_STAGE0?: Stage0;
  __SQC_STAGE1?: Stage1;
  __SQC_STAGE1_EXT?: Ext;
  __SQC_STAGE1_GATE?: Gate;
  __SQC_GRIP?: Grip;
  __SQC_SUPPORT_CMD?: SupportCmd;
  __SQC_ANKLE_CMD?: AnkleCmd;
  __SQC_FOOT_CONTACT?: FootTask;
};

const f = (v: number | undefined, d = 1): string => (Number.isFinite(v as number) ? (v as number).toFixed(d) : '-');
const tau = (w: World, n: string, ax: number): number => { const i = w.body.dofByName(n, ax); return i >= 0 ? (w.body.executor.ledger[i]?.applied ?? 0) : NaN; };
const footSpeed = (w: World, s: 'l' | 'r'): number => { const i = w.body.indexByKey.get(`foot_${s}`); if (i === undefined) return NaN; const v = w.body.bodies[i]!.linvel(); return Math.hypot(v.x, v.z); };

const run = (): void => {
  Math.random = mulberry(SEED);
  setStage2Baseline(DEFAULT_STAGE2_BASELINE);
  setStage2PhaseTable(stage2PhaseFromVector(phase));
  const w = new World();
  const ctl = new ControlModule(w, { postureTone: 8 });
  ctl.actions.idleEnabled = false;
  const rt = new SquatRuntime(w, ctl);
  const old = process.env.SQD_T;
  process.env.SQD_T = String(DESCENT);
  rt.start();
  process.env.SQD_T = old;
  let handoff = -1;
  let lastRel = -1;
  let pushed = false;
  const steps = Math.max(1, Math.round((2 + DESCENT + 1 + T) / w.dt));
  console.log(`GRIP_BEGIN seed=${SEED} push=${PUSH} axis=${PUSH_AXIS} pushT=${PUSH_T}`);
  console.log('rel | fzL/fzR fzT_L/T | copL/copR copT_L/T | marginX_L/R insideL/R | flatL/R permitL/R | gripL/R smallL/R | muL/R slipL/R vL/R | ankP_L/R ankR_L/R | rollErr/PitchErr_L | gateL/R idF_L/R | fzTot');
  for (let s = 0; s < steps; s++) {
    const r = rt.step();
    if (r.handoff) handoff = r.handoffT;
    if (handoff < 0) continue;
    const rel = w.clock - handoff;
    if (PUSH > 0 && !pushed && rel >= PUSH_T) {
      pushed = true;
      const ti = w.body.indexByKey.get('torso');
      if (ti !== undefined) {
        const imp = { x: PUSH_AXIS === 'x' ? PUSH : 0, y: PUSH_AXIS === 'y' ? PUSH : 0, z: PUSH_AXIS === 'z' ? PUSH : 0 };
        w.body.bodies[ti]!.applyImpulse(imp, true);
        console.log(`PUSH rel=${rel.toFixed(3)} imp=(${imp.x},${imp.y},${imp.z})`);
      }
    }
    if (rel - lastRel < DELAY - 1e-9) continue;
    lastRel = rel;
    const st0 = g.__SQC_STAGE0;
    const st1 = g.__SQC_STAGE1;
    const ext = g.__SQC_STAGE1_EXT;
    const gate = g.__SQC_STAGE1_GATE;
    const grip = g.__SQC_GRIP;
    const sup = g.__SQC_SUPPORT_CMD;
    const ac = g.__SQC_ANKLE_CMD;
    const ft = g.__SQC_FOOT_CONTACT;
    const q = [0, 1] as const;
    const feet = w.perception.feet;
    const fzTot = (st0?.feet[0].fz ?? 0) + (st0?.feet[1].fz ?? 0);
    console.log([
      `rel=${f(rel, 2)}`,
      `fz=${f(st0?.feet[0].fz, 0)}/${f(st0?.feet[1].fz, 0)}`,
      `fzT=${f(st1?.fzL, 0)}/${f(st1?.fzR, 0)}`,
      `cop=${f(st0?.feet[0].copX, 3)}/${f(st0?.feet[1].copX, 3)}`,
      `copT=${f(st1?.copL, 3)}/${f(st1?.copR, 3)}`,
      `mg=${f(st0?.feet[0].sensor.copMarginX, 3)}/${f(st0?.feet[1].sensor.copMarginX, 3)}`,
      `in=${st0?.feet[0].sensor.copInside ? 1 : 0}${st0?.feet[1].sensor.copInside ? 1 : 0}`,
      `flat=${st0?.feet[0].flat ? 1 : 0}${st0?.feet[1].flat ? 1 : 0}`,
      `permit=${st0?.feet[0].copPermit ? 1 : 0}${st0?.feet[1].copPermit ? 1 : 0}`,
      `grip=${grip?.gripL ?? '-'}/${grip?.gripR ?? '-'}`,
      `lv=${st0?.feet[0].gripLevel ?? '-'}/${st0?.feet[1].gripLevel ?? '-'}`,
      `small=${sup?.l?.smallGrip ? 1 : 0}${sup?.r?.smallGrip ? 1 : 0}`,
      `mu=${f(feet[0]!.frictionUse, 2)}/${f(feet[1]!.frictionUse, 2)}`,
      `slip=${feet[0]!.slip ? 1 : 0}${feet[1]!.slip ? 1 : 0}`,
      `v=${f(footSpeed(w, 'l'), 2)}/${f(footSpeed(w, 'r'), 2)}`,
      `ankP=${f(tau(w, 'foot_l', 2), 0)}/${f(tau(w, 'foot_r', 2), 0)}`,
      `ankR=${f(tau(w, 'foot_l', 0), 0)}/${f(tau(w, 'foot_r', 0), 0)}`,
      `ankCmd=${f(ac?.l?.tau, 0)}(${f(ac?.l?.need, 0)}${ac?.l?.sat ? 'S' : ''},${ac?.l?.feasible ? 1 : 0})/${f(ac?.r?.tau, 0)}(${f(ac?.r?.need, 0)}${ac?.r?.sat ? 'S' : ''},${ac?.r?.feasible ? 1 : 0})`,
      `ackIn=fzd${f(ac?.l?.fzDes, 0)}/${f(ac?.r?.fzDes, 0)} fza${f(ac?.l?.fzAct, 0)}/${f(ac?.r?.fzAct, 0)} cd${f(ac?.l?.copDes, 3)}/${f(ac?.r?.copDes, 3)} ca${f(ac?.l?.copAct, 3)}/${f(ac?.r?.copAct, 3)}`,
      `dem=${JSON.stringify((globalThis as { __SQC_STAGE1_DEMAND?: unknown }).__SQC_STAGE1_DEMAND)}`,
      `footX=${f(st0?.feet[0].sensor.footX, 3)}/${f(st0?.feet[1].sensor.footX, 3)}`,
      `footZ=${f(st0?.feet[0].sensor.footZ, 3)}/${f(st0?.feet[1].sensor.footZ, 3)}`,
      `area=${f(st0?.feet[0].supportAreaRatio, 3)}/${f(st0?.feet[1].supportAreaRatio, 3)}`,
      `trend=${f(st0?.feet[0].supportAreaTrend, 3)}/${f(st0?.feet[1].supportAreaTrend, 3)}`,
      `gst=${st0?.feet[0].gripState}/${st0?.feet[1].gripState}`,
      `gwhy=${st0?.feet[0].gripStateReason}/${st0?.feet[1].gripStateReason}`,
      `rotR=${f(st0?.feet[0].footRotationRate, 2)}/${f(st0?.feet[1].footRotationRate, 2)}`,
      `idA=${f(ext?.l?.id.ankle, 0)}/${f(ext?.r?.id.ankle, 0)} supA=${f(ext?.l?.ankle, 0)}/${f(ext?.r?.ankle, 0)}`,
      `rollE=${f(st0?.feet[0].footRollError, 2)}/${f(st0?.feet[1].footRollError, 2)}`,
      `pitE=${f(st0?.feet[0].footPitchError, 2)}/${f(st0?.feet[1].footPitchError, 2)}`,
      `gate=${gate?.l?.sideOk ? 1 : 0}${gate?.r?.sideOk ? 1 : 0}:${gate?.l?.idFeasible ? 1 : 0}${gate?.r?.idFeasible ? 1 : 0}`,
      `fzTot=${f(fzTot, 0)}`,
      `task=${ft?.l?.gripOk ? 1 : 0}${ft?.r?.gripOk ? 1 : 0} pe=${f(ft?.l?.posErr, 3)}/${f(ft?.r?.posErr, 3)} re=${f(ft?.l?.rotErr, 2)}/${f(ft?.r?.rotErr, 2)} ae=${f(ft?.l?.angVelErr, 2)}/${f(ft?.r?.angVelErr, 2)}`,
      `tilt=${f(st0?.feet[0].footTilt, 3)}/${f(st0?.feet[1].footTilt, 3)}`,
      `ftg=${JSON.stringify((globalThis as { __SQC_STAGE0_FOOT_TARGET?: unknown }).__SQC_STAGE0_FOOT_TARGET ?? null)}`,
      `rgt=${JSON.stringify((globalThis as { __SQC_RIGHTING?: unknown }).__SQC_RIGHTING ?? null)}`,
      `ankpd=${JSON.stringify((globalThis as { __SQC_ANKLE_PD?: unknown }).__SQC_ANKLE_PD ?? null)}`,
      `bud=${JSON.stringify((globalThis as { __SQC_ANKLE_BUDGET?: unknown }).__SQC_ANKLE_BUDGET ?? null)}`,
      `wf=${JSON.stringify((globalThis as { __SQC_WRENCH_FOOT?: unknown }).__SQC_WRENCH_FOOT ?? null)}`,
      `flatq=${JSON.stringify((globalThis as { __SQC_FOOT_FLAT_QREF?: unknown }).__SQC_FOOT_FLAT_QREF ?? null)}`,
      `cmd=${JSON.stringify((globalThis as { __SQC_STAGE1_CMD?: unknown }).__SQC_STAGE1_CMD ?? null)}`,
      `fw=${JSON.stringify((globalThis as { __SQC_FINAL_WRITER?: unknown }).__SQC_FINAL_WRITER ?? null)}`,
      `aw=${JSON.stringify((()=>{const a=(globalThis as {__SQC_ALL_WRITERS?:Record<string,string[]>}).__SQC_ALL_WRITERS??{};return {f0:a['foot_l/0'],f2:a['foot_l/2'],h2:a['hip_l/2']};})())}`,
      `reason=${st0?.feet[0].copPermitReason}/${st0?.feet[1].copPermitReason}`,
    ].join(' '));
    void q; void ext;
    if (rel > T || (rt.court && rt.court.fall >= 0)) break;
  }
  console.log(`GRIP_END handoff=${handoff.toFixed(3)} fall=${rt.court && rt.court.fall >= 0 ? (rt.court.fall - rt.court.settle).toFixed(3) + ' ' + rt.court.reason : 'none'}`);
};

run();
