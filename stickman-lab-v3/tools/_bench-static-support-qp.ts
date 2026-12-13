import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { getStage0 } from '../src/core/riseServo/stage0Frame';
import { allocateContactWrench, type ContactFootDomain } from '../src/core/riseServo/contactWrenchAllocator';
import { solveSupportWrenchQp } from '../src/core/riseServo/supportWrenchQp';
import { solveFloatingBaseId, type FloatingContact } from '../src/core/riseServo/floatingBaseId';
import { computeWholeBodySupportID } from '../src/core/riseServo/wholeBodySupportID';
import { support6dTau } from '../src/core/riseServo/support6dTau';

const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
ctl.actions.idleEnabled = false;
w.controller = ctl;
w.reset();
for (let i = 0; i < Math.round(2.0 / w.dt); i++) w.advance(1);

const mg = w.sk.massTotal * 9.81;
const st0 = getStage0(w, ctl);
const copTmp = new Float64Array(3);
const feet = (['l', 'r'] as const).map((side) => {
  const body = w.body.indexByKey.get(`foot_${side}`)!;
  const p = w.body.bodies[body]!.translation();
  const f = st0.feet.find((x) => x.side === side)!;
  return { side, body, p, f };
});
const copX = feet.reduce((s, x) => s + x.p.x, 0) / feet.length;
const copZ = feet.reduce((s, x) => s + x.p.z, 0) / feet.length;
const fzEach = mg / 2;
const fzTotal = mg;

const domains: ContactFootDomain[] = feet.map(({ side, body, p, f }) => {
  const hx = f.halfX > 1e-4 ? f.halfX : 0.06;
  const hz = f.halfZ > 1e-4 ? f.halfZ : 0.04;
  return { side, body, footX: p.x, footZ: p.z, footY: p.y, minX: p.x - hx, maxX: p.x + hx, minZ: p.z - hz, maxZ: p.z + hz, mu: 0.7, fzMax: mg, active: true };
});

const qpFeet = feet.map(({ p, f }) => ({
  x: p.x, y: p.y, z: p.z, fx: 0, fy: 0, fz: 0, tx: 0, ty: 0, tz: 0,
  halfX: f.halfX > 1e-4 ? f.halfX : 0.06, halfZ: f.halfZ > 1e-4 ? f.halfZ : 0.04, mu: 0.7, fzMin: 0,
}));
const baseA = Array.from({ length: 6 }, () => new Array<number>(12).fill(0));
for (let fi = 0; fi < qpFeet.length; fi++) {
  const f = qpFeet[fi]!;
  const b = fi * 6;
  baseA[0]![b] = 1; baseA[1]![b + 1] = 1; baseA[2]![b + 2] = 1;
  baseA[3]![b + 1] = -f.z; baseA[3]![b + 2] = f.y; baseA[3]![b + 3] = 1;
  baseA[4]![b] = f.z; baseA[4]![b + 2] = -f.x; baseA[4]![b + 4] = 1;
  baseA[5]![b] = -f.y; baseA[5]![b + 1] = f.x; baseA[5]![b + 5] = 1;
}
const baseB = [0, fzTotal, 0, -copZ * fzTotal, 0, copX * fzTotal];
const qpW = solveSupportWrenchQp({ feet: qpFeet, baseA, baseB, baseWeight: 1000, ankleWeight: 0.2, pressureWeight: 2, pressureRatio: 0.5 });
let qpResidual = 0;
for (let r = 0; r < 6; r++) {
  let v = baseB[r]!;
  for (let c = 0; c < qpW.length; c++) v -= baseA[r]![c]! * qpW[c]!;
  qpResidual = Math.max(qpResidual, Math.abs(v));
}
const qpContacts: FloatingContact[] = feet.map(({ body, p }, i) => ({
  body, x: p.x, y: p.y, z: p.z,
  fx: qpW[i * 6] ?? 0, fy: qpW[i * 6 + 1] ?? 0, fz: qpW[i * 6 + 2] ?? 0,
  tx: qpW[i * 6 + 3] ?? 0, ty: qpW[i * 6 + 4] ?? 0, tz: qpW[i * 6 + 5] ?? 0,
  halfX: 0.08, halfZ: 0.04, mu: 0.7, fzMin: 0,
}));
const qdd0 = new Array<number>(6 + w.body.dofs.length).fill(0);
const fbQp = solveFloatingBaseId({ w, qdd: qdd0, contacts: qpContacts, baseCorrect: false });
const fbFull = solveFloatingBaseId({ w, qdd: qdd0, contacts: qpContacts, baseCorrect: false, fullQp: true });

const alloc = allocateContactWrench(w, domains, { fx: 0, fy: fzTotal, fz: 0, copX, copZ });
const old = computeWholeBodySupportID(w, alloc.contacts);
const actualFz = ['l', 'r'].map((s) => w.body.footNormalForce(s as 'l' | 'r', w.dt));
for (const s of ['l', 'r'] as const) {
  const ok = w.body.footCoP(s, w.dt, copTmp);
  console.log(`ACTUAL ${s} fz=${actualFz[s === 'l' ? 0 : 1]!.toFixed(1)} cop=${ok ? copTmp[0]!.toFixed(3) : '-'}/${ok ? copTmp[1]!.toFixed(3) : '-'}`);
}

const f = (v: number): string => (Number.isFinite(v) ? v.toFixed(2) : '-');
const t = (arr: number[], n: string): string => { const i = w.body.dofByName(n, 2); return f(i >= 0 ? arr[i] ?? 0 : 0); };
console.log(`TARGET fz=${fzEach}/${fzEach} cop=(${f(copX)},${f(copZ)}) mg=${f(mg)}`);
console.log(`QP residual=${f(qpResidual)} w=${qpW.map(f).join(',')}`);
for (let i = 0; i < qpW.length; i += 6) console.log(`QP foot${i / 6} f=(${f(qpW[i]!)},${f(qpW[i + 1]!)},${f(qpW[i + 2]!)}) m=(${f(qpW[i + 3]!)},${f(qpW[i + 4]!)},${f(qpW[i + 5]!)})`);
console.log(`FB_QP feasible=${fbQp.feasible} baseResidual=(${fbQp.baseResidual.map(f).join(',')})`);
console.log(`FB_FULL feasible=${fbFull.feasible} baseResidual=(${fbFull.baseResidual.map(f).join(',')})`);
const oldTau = new Map(old.joints.map((j) => [j.name, j.torque]));
const oldAt = (n: string): number => oldTau.get(n) ?? 0;
for (const n of ['hip_l', 'hip_r', 'knee_l', 'knee_r', 'foot_l', 'foot_r', 'spine1', 'spine2', 'spine3']) {
  console.log(`${n.padEnd(8)} qp=${t(fbQp.tau, n).padStart(8)} full=${t(fbFull.tau, n).padStart(8)} old=${oldAt(n).toFixed(2).padStart(8)}`);
}
const leg = (side: 'l' | 'r', i: number): string => {
  const p = feet[i]!.p;
  const ww = qpW.slice(i * 6, i * 6 + 6) as [number, number, number, number, number, number];
  const out = support6dTau({ w, side, x: p.x, y: p.y, z: p.z, wrench: ww });
  const at = (n: string): number => { const di = w.body.dofByName(n, 2); const k = out.dofs.indexOf(di); return k >= 0 ? out.tau[k] ?? 0 : 0; };
  return `${side} hip=${f(at(`hip_${side}`))} knee=${f(at(`knee_${side}`))} ankle=${f(at(`foot_${side}`))}`;
};
console.log(`SUPPORT6D ${leg('l', 0)} | ${leg('r', 1)}`);
console.log(`OLD_ALLOC feasible=${alloc.feasible} fz=${f(alloc.fzTotal)} residF=(${alloc.residualForce.x.toFixed(2)},${alloc.residualForce.y.toFixed(2)},${alloc.residualForce.z.toFixed(2)})`);
console.log(`OLD_ID fz=${f(old.fzTotal)} residF=(${old.residualForce.x.toFixed(2)},${old.residualForce.y.toFixed(2)},${old.residualForce.z.toFixed(2)}) residM=(${old.residualMoment.x.toFixed(2)},${old.residualMoment.y.toFixed(2)},${old.residualMoment.z.toFixed(2)})`);
