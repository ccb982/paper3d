import './_env-web';
import './_boot';
import { World } from '../src/core/world';
import { getStandHomeFeet, getStandHomeFootYaw } from '../src/core/standServo/standRighting';
import { readSquatStanceFrame } from '../src/core/squatStance';
import { baseAngFor } from '../src/core/servo/baseTable';
const w = new World(); w.reset();
const rows: unknown[] = [];
for (const d of w.body.dofs) {
  if (!/^(hip|knee|foot|ankle|spine|neck)_/.test(d.name)) continue;
  rows.push({ n: d.name, ax: d.axis, q: +d.angle.toFixed(4), base: baseAngFor('stand', d.name, d.axis) });
}
const feet = getStandHomeFeet(w); const yaw = getStandHomeFootYaw(w); const f = readSquatStanceFrame(w);
console.log(JSON.stringify({ feet, yaw, frame: { yaw: f.yaw, footFwdX: f.footFwdX, footFwdZ: f.footFwdZ }, rows }, null, 1));
