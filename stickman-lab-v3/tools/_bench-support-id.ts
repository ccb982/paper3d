import './_boot';
import { World } from '../src/core/world';
import { ControlModule } from '../src/core/control';
import { computeWholeBodySupportID, computeWholeBodyContactDemand } from '../src/core/riseServo/wholeBodySupportID';
import { allocateContactWrench, type ContactFootDomain } from '../src/core/riseServo/contactWrenchAllocator';
import { measureJointLoads } from '../src/core/riseServo/fullInverseDynamics';
import { getStage0 } from '../src/core/riseServo/stage0Frame';

const w = new World();
const ctl = new ControlModule(w, { postureTone: 8 });
ctl.actions.idleEnabled = false;
w.controller = ctl;
w.reset();
for (let i = 0; i < Math.round(2.0 / w.dt); i++) w.advance(1);

const mg = w.sk.massTotal * 9.81;
const st0 = getStage0(w, ctl);
const cop = new Float64Array(3);
const domains: ContactFootDomain[] = (['l', 'r'] as const).map((side) => {
  const body = w.body.indexByKey.get(`foot_${side}`)!;
  const p = w.body.bodies[body]!.translation();
  const stF = st0.feet.find((f) => f.side === side);
  const ok = w.body.footCoP(side, w.dt, cop);
  const hx = stF && Number.isFinite(stF.halfX) && stF.halfX > 1e-4 ? stF.halfX : 0.06;
  const hz = stF && Number.isFinite(stF.halfZ) && stF.halfZ > 1e-4 ? stF.halfZ : 0.04;
  return {
    side, body, footX: p.x, footZ: p.z, footY: p.y,
    minX: p.x - hx, maxX: p.x + hx, minZ: p.z - hz, maxZ: p.z + hz,
    mu: 0.7, fzMax: mg, active: ok && (cop[2] ?? 0) > 1,
  };
});
const comX = ctl.sensors.com[0]!, comZ = ctl.sensors.com[2]!;
const alloc = allocateContactWrench(w, domains, { fx: 0, fy: mg, fz: 0, copX: comX, copZ: comZ });
const out = computeWholeBodySupportID(w, alloc.contacts);
const demand = computeWholeBodyContactDemand(w);
const allocDyn = allocateContactWrench(w, domains, {
  fx: demand.fx, fy: demand.fy, fz: demand.fz, copX: demand.copX, copZ: demand.copZ,
});
const outDyn = computeWholeBodySupportID(w, allocDyn.contacts, { dynamic: true });
const load = measureJointLoads(w);
const actual = new Map(load.map((l) => [l.name, l.torque]));
const f = (v: number): string => (Number.isFinite(v) ? v.toFixed(2) : '-');
console.log(`MASS=${f(w.sk.massTotal)}kg WEIGHT=${f(mg)}N FZTOTAL=${f(out.fzTotal)}N`);
console.log(`ALLOC feasible=${alloc.feasible} reason=${alloc.reason} residualF=(${f(alloc.residualForce.x)},${f(alloc.residualForce.y)},${f(alloc.residualForce.z)}) residualM=(${f(alloc.residualMoment.x)},${f(alloc.residualMoment.y)},${f(alloc.residualMoment.z)})`);
console.log(`ID residualF=(${f(out.residualForce.x)},${f(out.residualForce.y)},${f(out.residualForce.z)}) residualM=(${f(out.residualMoment.x)},${f(out.residualMoment.y)},${f(out.residualMoment.z)})`);
console.log(`DYN demand fx=${f(demand.fx)} fy=${f(demand.fy)} fz=${f(demand.fz)} cop=(${f(demand.copX)},${f(demand.copZ)}) mx=${f(demand.mx)} my=${f(demand.my)} mz=${f(demand.mz)}`);
console.log(`DYN alloc feasible=${allocDyn.feasible} reason=${allocDyn.reason} rF=(${f(allocDyn.residualForce.x)},${f(allocDyn.residualForce.y)},${f(allocDyn.residualForce.z)}) rM=(${f(allocDyn.residualMoment.x)},${f(allocDyn.residualMoment.y)},${f(allocDyn.residualMoment.z)})`);
console.log(`DYN ID residualF=(${f(outDyn.residualForce.x)},${f(outDyn.residualForce.y)},${f(outDyn.residualForce.z)}) residualM=(${f(outDyn.residualMoment.x)},${f(outDyn.residualMoment.y)},${f(outDyn.residualMoment.z)})`);
for (const c of alloc.contacts) console.log(`CONTACT ${c.side} body=${c.body} x=${f(c.x)} y=${f(c.y)} z=${f(c.z)} fy=${f(c.fy)} fx=${f(c.fx)} fz=${f(c.fz)}`);
for (const j of out.joints) {
  console.log(`${j.name.padEnd(8)} support=${f(j.torque).padStart(8)} Nm  actualLoad=${f(actual.get(j.name) ?? NaN).padStart(8)} Nm  anchorY=${f(j.anchor.y)}`);
}
