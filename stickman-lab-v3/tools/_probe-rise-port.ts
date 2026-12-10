import './_env-web';
import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { SquatRuntime } from '../src/core/squatRuntime';
import { baseState } from '../src/core/servo/baseTable';

const DESCENT = Number(process.env.SQD_T ?? 5.0);
const AUTO = Number(process.env.SQC_AUTO_RISE_T ?? 0.2);
const WINDOW = Number(process.env.RISE_WINDOW ?? 1.6);
const PRINT_DT = Number(process.env.RISE_PRINT_DT ?? 0.06);

const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
ctl.actions.idleEnabled = false;
const rt = new SquatRuntime(w, ctl);
const oldD = process.env.SQD_T;
process.env.SQD_T = String(DESCENT);
process.env.SQC_AUTO_RISE_T = String(AUTO);
rt.start();
process.env.SQD_T = oldD;

const applied = (name: string, ax: number): number => {
  const i = w.body.dofByName(name, ax);
  return i >= 0 ? (w.body.executor.ledger[i]?.applied ?? 0) : 0;
};
const hipY = (): number => {
  const i = w.body.dofByName('hip_l', 0);
  return i >= 0 ? (w.body.dofs[i]!.anchorWorld[1] ?? 0) : 0;
};
const ang = (n: string, ax: number): number => {
  const i = w.body.dofByName(n, ax);
  return i >= 0 ? w.body.dofs[i]!.angle : 0;
};

let handoff = -1;
let next = -1e9;
const steps = Math.max(1, Math.round((2 + DESCENT + AUTO + WINDOW + 1.0) / w.dt));
for (let i = 0; i < steps; i++) {
  rt.step();
  const hg = (globalThis as { __SQC_RISE_HANDOFF?: { t?: number } }).__SQC_RISE_HANDOFF;
  if (handoff < 0 && hg && Number.isFinite(hg.t)) handoff = hg.t!;
  if (handoff < 0) continue;
  const rel = w.clock - handoff;
  if (rel < 0) continue;
  if (rel < next) continue;
  next = rel + PRINT_DT;
  const cmd = (globalThis as { __SQC_RISE_CMD?: { p?: number; done?: number; exit?: string } }).__SQC_RISE_CMD;
  const dyn = (globalThis as { __SQC_STAGE1_DYNAMIC?: { phase?: string; gate?: number; aY?: number; fzTotal?: number; loadRatio?: number } }).__SQC_STAGE1_DYNAMIC;
  const fzL = w.body.footNormalForce('l', w.dt);
  const fzR = w.body.footNormalForce('r', w.dt);
  const st1 = (globalThis as { __SQC_STAGE1?: { fzL?: number; fzR?: number; copL?: number; copR?: number; feasible?: boolean } }).__SQC_STAGE1;
  const bud = (globalThis as { __SQC_SUPPORT_BUDGET?: { supportScale?: number; footScaleL?: number; footScaleR?: number } }).__SQC_SUPPORT_BUDGET;
  const ct = (globalThis as { __SQC_CONTACT_STATE?: { l?: { phase?: string; supportActive?: boolean }; r?: { phase?: string; supportActive?: boolean } } }).__SQC_CONTACT_STATE;
  const tr = (globalThis as { __SQC_SUPPORT_TRANSFER?: { trigger?: boolean; transfer?: number } }).__SQC_SUPPORT_TRANSFER;
  const plan = (globalThis as { __SQC_STEP_PLAN?: { request?: boolean; side?: string; reason?: string } }).__SQC_STEP_PLAN;
  const com = ctl.sensors.com;
  const comV = ctl.sensors.comVel;
  console.log('PORT ' + JSON.stringify({
    rel: +rel.toFixed(3), t: +w.clock.toFixed(3),
    p: +(cmd?.p ?? 0).toFixed(3), done: cmd?.done ?? 0, exit: cmd?.exit ?? '',
    base: baseState(),
    fzL: Math.round(fzL), fzR: Math.round(fzR), load: +((fzL + fzR) / (w.sk.massTotal * 9.81)).toFixed(3),
    hipY: +hipY().toFixed(3),
    hip: +applied('hip_l', 2).toFixed(1), knee: +applied('knee_l', 2).toFixed(1),
    ha: +ang('hip_l', 2).toFixed(2), ka: +ang('knee_l', 2).toFixed(2), fa: +ang('foot_l', 2).toFixed(2),
    ph: dyn?.phase ?? '', gate: +(dyn?.gate ?? 0).toFixed(2), aY: +(dyn?.aY ?? 0).toFixed(2), fzT: +(dyn?.fzTotal ?? 0).toFixed(0),
    s1L: +(st1?.fzL ?? 0).toFixed(0), s1R: +(st1?.fzR ?? 0).toFixed(0), s1ok: st1?.feasible ? 1 : 0,
    cpL: +(st1?.copL ?? 0).toFixed(3), cpR: +(st1?.copR ?? 0).toFixed(3),
    sc: +(bud?.supportScale ?? 0).toFixed(2), fscL: +(bud?.footScaleL ?? 0).toFixed(2), fscR: +(bud?.footScaleR ?? 0).toFixed(2),
    ctL: ct?.l?.phase ?? '', ctR: ct?.r?.phase ?? '', saL: ct?.l?.supportActive ? 1 : 0, saR: ct?.r?.supportActive ? 1 : 0,
    trg: tr?.trigger ? 1 : 0, trf: +(tr?.transfer ?? 0).toFixed(0),
    req: plan?.request ? 1 : 0, rside: plan?.side ?? '', rwhy: plan?.reason ?? '',
    comX: +(com[0] ?? 0).toFixed(3), comZ: +(com[2] ?? 0).toFixed(3), vX: +(comV[0] ?? 0).toFixed(2), vZ: +(comV[2] ?? 0).toFixed(2),
  }));
  if (rel >= WINDOW) break;
}
