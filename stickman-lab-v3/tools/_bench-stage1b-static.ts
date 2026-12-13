import './_boot';
import RAPIER from '@dimforge/rapier3d';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { getStage0, updateStage0 } from '../src/core/riseServo/stage0Frame';
import { updateFootAnchor } from '../src/core/riseServo/footGrip';
import { buildStage1B } from '../src/core/riseServo/stage1B';
import type { PdSupportFeedforward } from '../src/core/riseServo/pdSupportFeedforward';
import type { SupportTarget } from '../src/core/riseServo/pipelineTypes';

const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
ctl.actions.idleEnabled = false;
w.controller = ctl;
w.reset();
for (let i = 0; i < Math.round(2.0 / w.dt); i++) w.advance(1);

const mg = w.sk.massTotal * 9.81;
const st0 = getStage0(w, ctl);
const cop = new Float64Array(3);
w.body.footCoP('l', w.dt, cop); const copL = cop[0]!; const copZL = cop[1]!;
w.body.footCoP('r', w.dt, cop); const copR = cop[0]!; const copZR = cop[1]!;
// User-specified static hold: freeze the actual root, let Stage1B support the legs.
console.log('ROOT key=', [...w.body.indexByKey.entries()].find(([, v]) => w.body.bodies[v] === w.body.root())?.[0] ?? '?');
console.log('BODIES=', [...w.body.indexByKey.entries()].map(([k, v]) => `${k}:${w.body.bodies[v]!.translation().y.toFixed(2)}`).join(','));
w.body.root().setBodyType(RAPIER.RigidBodyType.Fixed, true);
const target: SupportTarget = {
  fzL: mg / 2, fzR: mg / 2,
  copL, copR, copZL, copZR,
  wrenches: [[0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0]],
  feasible: true,
};
const f = (v: number): string => (Number.isFinite(v) ? v.toFixed(2) : '-');
const before = { l: w.body.footNormalForce('l', w.dt), r: w.body.footNormalForce('r', w.dt), com: [...ctl.sensors.com] as number[] };
let last = 0;
let holdCmd: PdSupportFeedforward | null = null;
const qRef = Float64Array.from(w.body.dofs.map((d) => d.angle));

w.driveEnabled = false;
w.controller = {
  step(): void {
    ctl.sensors.update(w.dt);
    const st = updateStage0(w, ctl);
    updateFootAnchor(w, 'l', st.feet[0].contact, true, st.feet[0].flat);
    updateFootAnchor(w, 'r', st.feet[1].contact, true, st.feet[1].flat);
    const cmd = buildStage1B({ w, st, target, qRef });
    holdCmd = cmd;
    (globalThis as { __BENCH_STAGE1?: unknown }).__BENCH_STAGE1 = {
      t: +w.clock.toFixed(3), valid: cmd.valid ? 1 : 0,
      feet: st.feet.map((f) => ({ c: f.contact ? 1 : 0, state: f.state, fz: +f.fz.toFixed(1), grip: f.gripLevel, active: f.active ? 1 : 0 })),
      targetFeasible: target.feasible ? 1 : 0,
      gate: (globalThis as { __SQC_STAGE1_GATE?: unknown }).__SQC_STAGE1_GATE ?? null,
      use: (globalThis as { __SQC_USE_STAGE1?: unknown }).__SQC_USE_STAGE1 ?? null,
      cmd: { hipL: +cmd.hipL.toFixed(1), kneeL: +cmd.kneeL.toFixed(1), footL: +cmd.footL[2].toFixed(1) },
      id: (globalThis as { __SQC_STAGE1B_ID?: unknown }).__SQC_STAGE1B_ID ?? null,
    };
    if (!cmd.valid) return;
    const put = (name: string, axis: number, tau: number): void => {
      const i = w.body.dofByName(name, axis);
      if (i >= 0 && Number.isFinite(tau) && Math.abs(tau) > 1e-9) w.executor.addTorque(i, tau);
    };
    put('hip_l', 2, cmd.hipL); put('hip_r', 2, cmd.hipR);
    put('knee_l', 2, cmd.kneeL); put('knee_r', 2, cmd.kneeR);
    const applyFoot = (side: 'l' | 'r'): void => {
      const pd = side === 'l' ? cmd.footPdL : cmd.footPdR;
      const ff = side === 'l' ? cmd.footL : cmd.footR;
      for (const ax of [0, 1, 2] as const) {
        if (ax === 1) { put(`foot_${side}`, 1, ff[1]); continue; }
        const i = w.body.dofByName(`foot_${side}`, ax);
        if (i < 0) continue;
        const q = w.body.dofs[i]!.angle;
        const qd = w.body.dofs[i]!.vel;
        const ref = pd ? (ax === 0 ? pd.ref0 : pd.ref2) : q;
        const kp = pd ? pd.kp : 0;
        const kd = pd ? pd.kd : 0;
        const tau = kp * (ref - q) - kd * qd + ff[ax];
        put(`foot_${side}`, ax, tau);
      }
    };
    applyFoot('l'); applyFoot('r');
    put('spine1', 2, cmd.trunkFf[0]); put('spine2', 2, cmd.trunkFf[1]); put('spine3', 2, cmd.trunkFf[2]);
    last = w.clock;
  },
};
for (let i = 0; i < Math.round(1.0 / w.dt); i++) w.advance(1);
const after = { l: w.body.footNormalForce('l', w.dt), r: w.body.footNormalForce('r', w.dt), com: [...ctl.sensors.com] as number[] };
console.log(`BEFORE fz=${f(before.l)}/${f(before.r)} com=(${f(before.com[0]!)},${f(before.com[1]!)},${f(before.com[2]!)})`);
console.log(`AFTER  fz=${f(after.l)}/${f(after.r)} com=(${f(after.com[0]!)},${f(after.com[1]!)},${f(after.com[2]!)})`);
console.log(`DCOM   (${f(after.com[0]! - before.com[0]!)},${f(after.com[1]! - before.com[1]!)},${f(after.com[2]! - before.com[2]!)}) last=${f(last)}`);
console.log(`CMD valid=${holdCmd?.valid} hip=${f(holdCmd?.hipL ?? NaN)}/${f(holdCmd?.hipR ?? NaN)} knee=${f(holdCmd?.kneeL ?? NaN)}/${f(holdCmd?.kneeR ?? NaN)} foot=${f(holdCmd?.footL[2] ?? NaN)}/${f(holdCmd?.footR[2] ?? NaN)} trunk=${holdCmd?.trunkFf.map(f).join(',') ?? '-'}`);
console.log(`DBG ${JSON.stringify((globalThis as { __BENCH_STAGE1?: unknown }).__BENCH_STAGE1)}`);
