import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';

const ARGS = (globalThis as { __PROBE_ARGS?: string[] }).__PROBE_ARGS ?? [];
const SIDE = (ARGS[0] ?? 'l') === 'l' ? 'l' : 'r';
const SECONDS = Number(ARGS[1] ?? 8.5);
const SW = SIDE === 'l' ? 'r' : 'l';
const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
ctl.actions.idleEnabled = false;
w.controller = ctl;
w.reset();
const pos = (k: string) => { const i = w.body.indexByKey.get(k); if (i === undefined) return null; const t = w.body.bodies[i]!.translation(); return [t.x, t.y, t.z] as const; };
const rollOf = (k: string) => { const i = w.body.indexByKey.get(k); if (i === undefined) return NaN; const q = w.body.bodies[i]!.rotation(); const vx = 2 * (q.x * q.y + q.w * q.z); const vy = 1 - 2 * (q.x * q.x + q.z * q.z); const vz = 2 * (q.y * q.z - q.w * q.x); return Math.atan2(vz, vy) * 57.3; };
const ang = (n: string, a: number) => { const i = w.body.dofByName(n, a); return i >= 0 ? +(w.body.dofs[i]!.angle * 57.3).toFixed(1) : NaN; };
const fmt = (p: readonly number[] | null) => p ? p.map(v => v.toFixed(3)).join(',') : '-';
let started = false;
const n = Math.round(SECONDS / w.dt);
for (let s = 0; s < n; s++) {
  if (!started && w.clock >= 0.8) { started = ctl.startSingleLeg(SIDE); console.log('START', SIDE); }
  w.advance(1);
  if (Math.abs(w.clock - (SECONDS - 0.1)) < w.dt * 0.6) {
    const st = (globalThis as any).__SQC_SLS_STATE ?? {};
    const dbg = (globalThis as any).__SQC_SLS_DBG ?? {};
    const c = new Float64Array(3); w.body.com(c);
    const pel = pos('torso')!, ch = pos('spine4')!, hd = pos('head')!, sf = pos('foot_' + SIDE)!, wf = pos('foot_' + SW)!;
    const hipS = pos('thigh_' + SIDE), kneeS = pos('shin_' + SIDE), hipW = pos('thigh_' + SW);
    console.log('PH', st.phase, 'legal', dbg.posture?.assessment?.legal, 'issues', (dbg.posture?.assessment?.issues ?? []).join('+'));
    console.log('COM', fmt([c[0], c[1], c[2]]), 'pelvis', fmt(pel), 'chest', fmt(ch), 'head', fmt(hd));
    console.log('stanceFoot', fmt(sf), 'swingFoot', fmt(wf), 'swingRel', fmt([wf[0] - sf[0], wf[1] - sf[1], wf[2] - sf[2]]));
    console.log('lateral offsets from stanceFoot: pelvis', (pel[2] - sf[2]).toFixed(3), 'chest', (ch[2] - sf[2]).toFixed(3), 'head', (hd[2] - sf[2]).toFixed(3), 'com', (c[2] - sf[2]).toFixed(3));
    console.log('sagittal offsets from stanceFoot: pelvis', (pel[0] - sf[0]).toFixed(3), 'chest', (ch[0] - sf[0]).toFixed(3), 'head', (hd[0] - sf[0]).toFixed(3), 'swingFoot', (wf[0] - sf[0]).toFixed(3));
    const footTilt = (k: string) => { const i = w.body.indexByKey.get(k); if (i === undefined) return NaN; const q = w.body.bodies[i]!.rotation(); const yy = 1 - 2 * (q.x * q.x + q.z * q.z); return Math.acos(Math.max(-1, Math.min(1, yy))) * 57.3; };
    const tl = (globalThis as any).__SQC_SLS_TILT ?? {};
    console.log('footTilt world/stage0 stance:', footTilt('foot_' + SIDE).toFixed(1), '/', Number(tl.stanceDeg ?? NaN).toFixed(1), 'swing:', footTilt('foot_' + SW).toFixed(1), '/', Number(tl.swingDeg ?? NaN).toFixed(1));
    console.log('rolls pelvis', rollOf('torso').toFixed(1), 'spine1', rollOf('spine1').toFixed(1), 'spine2', rollOf('spine2').toFixed(1), 'spine3', rollOf('spine3').toFixed(1), 'spine4', rollOf('spine4').toFixed(1), 'head', rollOf('head').toFixed(1));
    console.log('stance hip', [0, 1, 2].map(a => ang('hip_' + SIDE, a)).join(','), 'knee', [0, 1, 2].map(a => ang('knee_' + SIDE, a)).join(','), 'foot', [0, 1, 2].map(a => ang('foot_' + SIDE, a)).join(','));
    console.log('swing  hip', [0, 1, 2].map(a => ang('hip_' + SW, a)).join(','), 'knee', [0, 1, 2].map(a => ang('knee_' + SW, a)).join(','), 'foot', [0, 1, 2].map(a => ang('foot_' + SW, a)).join(','));
    console.log('knee pos stance', fmt(kneeS), 'hip pos stance', fmt(hipS), 'swing knee', fmt(kneeS));
  }
}
