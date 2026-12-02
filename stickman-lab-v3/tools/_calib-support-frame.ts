import './_env-main';
import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { squatCourtSetup, squatFrame, squatResetLimits } from '../src/core/servo/squat';
import { supportClean } from '../src/core/servo/supportClean';

const rollOf = (w: World): number => {
  const bi = w.body.indexByKey.get('spine4') ?? w.body.indexByKey.get('torso');
  if (bi === undefined) return 0;
  const q = w.body.bodies[bi]!.rotation();
  const ux = 2 * (q.x * q.y - q.w * q.z);
  const uy = 1 - 2 * (q.x * q.x + q.z * q.z);
  const uz = 2 * (q.w * q.x + q.y * q.z);
  return Math.atan2(uz, Math.hypot(ux, uy)) * 57.2958;
};

function trial(name: string, tl: number, tr: number): number {
  const w = new World();
  const ctl = new ControlModule(w, { postureTone: 8 });
  const ctx = { sensors: ctl.sensors, bal: ctl.warner, body: w.body };
  w.controller = ctl;
  ctl.actions.idleEnabled = false;
  w.reset(); ctl.manual.clear(); squatResetLimits(w);
  const court = squatCourtSetup(w, ctl, 2.0);
  const il = w.body.dofByName('hip_l', 0);
  const ir = w.body.dofByName('hip_r', 0);
  let before = 0;
  for (let s = 0; s < Math.round(2.45 / w.dt); s++) {
    const t = s * w.dt;
    w.advance(1, () => {
      if (t >= 2.15 && t < 2.30) {
        if (il >= 0 && tl) w.executor.addTorque(il, tl);
        if (ir >= 0 && tr) w.executor.addTorque(ir, tr);
      }
    });
    supportClean(ctx, 'r'); supportClean(ctx, 'l'); squatFrame(w, ctl, court);
    if (Math.abs(t - 2.10) < w.dt / 2) before = rollOf(w);
  }
  const after = rollOf(w);
  const d = after - before;
  console.log(`CAL ${name} tl=${tl} tr=${tr} before=${before.toFixed(3)} after=${after.toFixed(3)} dRoll=${d.toFixed(3)}`);
  return d;
}

const z = trial('zero', 0, 0);
const a = trial('same+', 20, 20);
const b = trial('same-', -20, -20);
const c = trial('opp+', 20, -20);
const d = trial('opp-', -20, 20);
console.log(`CAL_SUMMARY sameSlope=${((a - b) / 40).toFixed(4)} deg/Nm oppSlope=${((c - d) / 40).toFixed(4)} deg/Nm zero=${z.toFixed(3)}`);
