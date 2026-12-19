import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';

const env = (globalThis as any).process?.env ?? {};

interface TrialResult {
  name: string;
  hip: number;
  spine: number;
  preZ: number;
  preVz: number;
  postZ: number;
  postVz: number;
  hipApplied: number;
  spineApplied: number;
  reached: boolean;
}

function runTrial(name: string, hip: number, spine: number): TrialResult {
  env.SQC_SLS_CAL = '1';
  env.SQC_SLS_CAL_T0 = '0.05';
  env.SQC_SLS_CAL_T1 = '0.17';
  env.SQC_SLS_CAL_HIP = String(hip);
  env.SQC_SLS_CAL_SPINE = String(spine);

  const w = new World();
  const ctl = new ControlModule(w, { postureTone: 8 });
  ctl.actions.idleEnabled = false;
  w.controller = ctl;
  w.reset();

  let started = false;
  let preZ = 0;
  let preVz = 0;
  let postZ = 0;
  let postVz = 0;
  let hipApplied = 0;
  let spineApplied = 0;
  let havePre = false;
  let havePost = false;
  let reached = false;

  const maxSteps = Math.round(6.0 / w.dt);
  for (let s = 0; s < maxSteps; s++) {
    if (!started && w.clock >= 0.8) {
      started = ctl.startSingleLeg('l');
      if (!started) console.log('START_FAILED', name, w.clock);
    }
    w.advance(1);
    const st = (globalThis as any).__SQC_SLS_STATE as { phase?: string; phaseT?: number } | undefined;
    const dbg = (globalThis as any).__SQC_SLS_DBG as { phase?: string; comVZ?: number; calHip?: number; calSpine?: number } | undefined;
    if (!started || st?.phase !== 'single') continue;
    reached = true;
    const pt = Number(st.phaseT ?? 0);
    const c = new Float64Array(3);
    w.body.com(c);
    if (!havePre && pt >= 0.02) {
      preZ = c[2]!;
      preVz = Number(dbg.comVZ ?? 0);
      havePre = true;
    }
    if (!havePost && pt >= 0.32) {
      postZ = c[2]!;
      postVz = Number(dbg.comVZ ?? 0);
      const hi = w.body.dofByName('hip_l', 0);
      const sp1 = w.body.dofByName('spine1', 0);
      hipApplied = hi >= 0 ? Number(w.executor.ledger[hi]?.applied ?? 0) : 0;
      spineApplied = sp1 >= 0 ? Number(w.executor.ledger[sp1]?.applied ?? 0) : 0;
      havePost = true;
      break;
    }
  }
  w.controller = null;
  return { name, hip, spine, preZ, preVz, postZ, postVz, hipApplied, spineApplied, reached: reached && havePre && havePost };
}

const trials = [
  runTrial('base', 0, 0),
  runTrial('hip+', 60, 0),
  runTrial('hip-', -60, 0),
  runTrial('spine+', 0, 120),
  runTrial('spine-', 0, -120),
];
const base = trials.find((t) => t.name === 'base')!;
for (const t of trials) {
  const dz = t.postZ - t.preZ;
  const dv = t.postVz - t.preVz;
  const bdz = base.postZ - base.preZ;
  const bdv = base.postVz - base.preVz;
  console.log(
    `${t.name.padEnd(7)} reached=${t.reached ? 1 : 0} ` +
    `pulse hip=${t.hip} spine=${t.spine} ` +
    `preZ=${t.preZ.toFixed(4)} postZ=${t.postZ.toFixed(4)} dz=${dz.toFixed(4)} dvz=${dv.toFixed(3)} ` +
    `dHz=${(dz - bdz).toFixed(4)} dHvz=${(dv - bdv).toFixed(3)} ` +
    `applied hip=${t.hipApplied.toFixed(1)} spine1=${t.spineApplied.toFixed(1)}`,
  );
}
