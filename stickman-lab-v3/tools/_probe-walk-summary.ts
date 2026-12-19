import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';


const seedVal = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.PROBE_SEED ?? 3009);
if (Number.isFinite(seedVal)) {
  let sa = (seedVal * 100 + 1) >>> 0;
  Math.random = () => {
    sa = (sa + 0x6d2b79f5) >>> 0;
    let t = Math.imul(sa ^ (sa >>> 15), 1 | sa);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ARGS = (globalThis as { __PROBE_ARGS?: string[] }).__PROBE_ARGS ?? [];
const SIDE = (ARGS[0] ?? 'r') === 'l' ? 'l' : 'r';
const SECONDS = Number(ARGS[1] ?? 14);
const CYCLE = ARGS[2] !== 'single';

const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
ctl.actions.idleEnabled = false;
w.controller = ctl;
w.reset();
const pos = (k: string) => {
  const i = w.body.indexByKey.get(k);
  if (i === undefined) return { x: 0, y: 0, z: 0 };
  const t = w.body.bodies[i]!.translation();
  return { x: t.x, y: t.y, z: t.z };
};
const rollOf = (k: string) => {
  const i = w.body.indexByKey.get(k);
  if (i === undefined) return 0;
  const q = w.body.bodies[i]!.rotation();
  const vy = 1 - 2 * (q.x * q.x + q.z * q.z);
  const vz = 2 * (q.y * q.z + q.w * q.x);
  return Math.atan2(vz, vy) * 57.3;
};
let started = false;
let lastKey = '';
const n = Math.round(SECONDS / w.dt);
for (let s = 0; s < n; s++) {
  if (!started && w.clock >= 0.8) { started = ctl.startWalk(SIDE, CYCLE); console.log('START', started, SIDE, CYCLE); }
  w.advance(1);
  const d = (globalThis as any).__SQC_WALK_DBG ?? {};
  const st = (globalThis as any).__SQC_WALK_STATE ?? {};
  if (process.env.TRACE_SWING === '1' && (d.phase === 'swing' || d.phase === 'reach')) {
    if (!(globalThis as any).__swT || w.clock - (globalThis as any).__swT >= 0.2) {
      (globalThis as any).__swT = w.clock;
      const o: any = d.observation ?? {};
      const hr = w.body.dofByName('hip_r', 2); const kr = w.body.dofByName('knee_r', 2);
      const fl = pos('foot_l'); const fr = pos('foot_r');
      const lt: any = (globalThis as any).__SQC_WALK_LANDING?.target ?? null;
      const c = new Float64Array(3); w.body.com(c);
      const st0: any = (globalThis as any).__SQC_STAGE0;
      const flf = st0?.feet?.[0]; const frf = st0?.feet?.[1];
      const g = (f: any) => f ? `${f.state}/${f.gripState}/fz${Math.round(f.fz)}/slip${(f.slipSpeed ?? 0).toFixed(2)}` : '-';
      console.log(`SW t=${w.clock.toFixed(2)} ph=${d.phase} swU=${d.swingU} load=${d.loadShareSwing} rel=${d.swingReleased}/${d.swingReleasedLatch}/${d.swingReleaseHold} FL=(${fl.x.toFixed(2)},${fl.z.toFixed(2)}) FR=(${fr.x.toFixed(2)},${fr.z.toFixed(2)}) tgt=${lt?`(${lt.x.toFixed(2)},${lt.z.toFixed(2)})`:'-'} com=(${c[0]!.toFixed(2)},${c[2]!.toFixed(2)}) footL=${g(flf)} footR=${g(frf)} hipR=${hr>=0?w.body.dofs[hr]!.angle.toFixed(2):'-'} kneeR=${kr>=0?w.body.dofs[kr]!.angle.toFixed(2):'-'} dec=${d.decision}`);
    }
  }
  if (process.env.TRACE_TRANSFER === '1' && d.phase === 'transfer') {
    const o: any = d.observation ?? {}; const b: any = d.balancePlan ?? {}; const s1: any = d.stage1 ?? {};
    if (!(globalThis as any).__trT || w.clock - (globalThis as any).__trT >= 0.25) {
      (globalThis as any).__trT = w.clock;
      console.log(`TR t=${w.clock.toFixed(2)} com=(${o.comX},${o.comZ}) tgt=(${o.targetX},${o.targetZ}) bT=(${b.targetX},${b.targetZ}) sup=(${o.supportMinX},${o.supportMaxX}) copReq=(${s1.requestedCopX},${s1.requestedCopZ}) cop=(${s1.copX},${s1.copZ}) fz=${s1.fzL}/${s1.fzR} ok=${s1.contactOkL}/${s1.contactOkR} load=${s1.loadFeasible} reason=${s1.reason} dec=${d.decision} td=${d.transferDecision}`);
    }
  }
  const land = (globalThis as any).__SQC_WALK_LANDING ?? {};
  const pred = land.prediction;
  const key = `${d.phase}|${st.stepCount}|${land.status}|${land.settled ? 'S' : 'c'}`;
  if (key !== lastKey) {
    lastKey = key;
    const c = new Float64Array(3); w.body.com(c);
    const fl = pos('foot_l'); const fr = pos('foot_r');
    const fzL = (w.body.footNormalForce('l', w.dt) / (w.sk.massTotal * 9.81) * 100).toFixed(0);
    const fzR = (w.body.footNormalForce('r', w.dt) / (w.sk.massTotal * 9.81) * 100).toFixed(0);
    const fmt = (p: any) => p ? `(${p.x?.toFixed?.(3)},${p.z?.toFixed?.(3)})` : '-';
    const ang = (nm: string) => { const i = w.body.dofByName(nm, 2); return i >= 0 ? w.body.dofs[i]!.angle.toFixed(3) : '-'; };
    const o: any = d.observation ?? {};
    console.log(
      `t=${w.clock.toFixed(2)} step=${st.stepCount} ph=${d.phase} land=${land.status}${land.settled ? 'S' : 'c'} ` +
      `com=(${c[0]!.toFixed(2)},${c[2]!.toFixed(2)}) roll=${rollOf('spine4').toFixed(1)} ` +
      `sp=(${ang('spine1')},${ang('spine2')},${ang('spine3')}) sref=${JSON.stringify(o.spineRef)} lean=(${o.leanF},${o.leanL}) ` +
      `fz=${fzL}/${fzR} FL=(${fl.x.toFixed(2)},${fl.z.toFixed(2)}) FR=(${fr.x.toFixed(2)},${fr.z.toFixed(2)}) ` +
      `tgt=${fmt(land.target)} act=${fmt(land.actual)} err=${fmt(land.err)} space=${land.spacing ? `${land.spacing.step?.toFixed(2)}/${land.spacing.width?.toFixed(2)}` : '-'} ` +
      `pred=${pred ? `${pred.x?.toFixed(2)},${pred.z?.toFixed(2)}${pred.clamped ? '!' : ''}` : '-'}`
    );
  }
  if (s === n - 1) {
    const fl = pos('foot_l'); const fr = pos('foot_r');
    const c = new Float64Array(3); w.body.com(c);
    console.log(`END t=${w.clock.toFixed(2)} ph=${d.phase} step=${st.stepCount} com=(${c[0]!.toFixed(2)},${c[2]!.toFixed(2)}) FL=(${fl.x.toFixed(2)},${fl.y.toFixed(2)},${fl.z.toFixed(2)}) FR=(${fr.x.toFixed(2)},${fr.y.toFixed(2)},${fr.z.toFixed(2)})`);
  }
}
