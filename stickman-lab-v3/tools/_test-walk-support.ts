// node tools/run.mjs _test-walk-support
// Synthetic Stage0 snapshots. No Rapier integration or time stepping.
import { strict as assert } from 'node:assert';
import type { World } from '../src/core/world';
import type { Stage0FootState, Stage0State } from '../src/core/servo/pipelineTypes';
import { solveWalkStage1, type WalkStage1Options } from '../src/core/walkServo/walkStage1';

const mg = 70 * 9.81;
const world = {
  sk: { massTotal: 70, joints: [] },
  body: { dofs: [], gravityComp() {}, dofByName: () => -1 },
} as unknown as World;

function foot(side: 'l' | 'r', x: number, z: number, share: number): Stage0FootState {
  return {
    side, footX: x, footZ: z, fz: share * mg,
    contact: true, state: 'loaded', gripState: 'stable', supportOk: true, cwcOk: true,
    sensor: { footY: 0, contact: true, copInside: true },
    supportMinX: x - 0.1, supportMaxX: x + 0.1, supportMinZ: z - 0.04, supportMaxZ: z + 0.04,
    cwc: { feasible: true, fzMin: 0.02 * mg, fzMax: mg, copMinX: x - 0.095, copMaxX: x + 0.095,
      copMinZ: z - 0.035, copMaxZ: z + 0.035 },
  } as Stage0FootState;
}

const close = (a: number, b: number, eps = 1e-8) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
function solve(l: Stage0FootState, r: Stage0FootState, copX: number, copZ: number, opt: WalkStage1Options = {}) {
  const st = { comX: 0, comZ: 0.06, comY: 1, feet: [l, r] } as Stage0State;
  const s = solveWalkStage1(world, st, 1 / 480, { copX, copZ, ...opt });
  close(s.fzTotal, s.fzL + s.fzR);
  if (s.fzTotal > 0) {
    close(s.copX, (s.fzL * s.footCopX[0] + s.fzR * s.footCopX[1]) / s.fzTotal);
    close(s.copZ, (s.fzL * s.footCopZ[0] + s.fzR * s.footCopZ[1]) / s.fzTotal);
  }
  close(s.copResidualX, copX - s.copX);
  close(s.copResidualZ, copZ - s.copZ);
  close(s.copResidual, Math.hypot(s.copResidualX, s.copResidualZ));
  return s;
}

const l = foot('l', 0, 0, 0.8);
const r = foot('r', 0, 0.3, 0.2);
// Regression: clamping the same global target into each foot used to give 0.075.
const stable = solve(l, r, 0, 0.06);
assert.ok(stable.feasible);
close(stable.fzR / mg, 0.2);
close(stable.copZ, 0.06);
close(stable.copResidual, 0);

// Grip loss is not liftoff. Never ask for additional load from a slipping foot.
const slipped = { ...r, state: 'slipping', gripState: 'slipping', cwcOk: false, supportOk: false } as const;
const bad = solve(l, slipped, 0, 0.20);
assert.equal(bad.support, 'both');
assert.equal(bad.contactOkR, false);
assert.equal(bad.feasible, false);
assert.equal(bad.reason, 'contact-r');
close(bad.fzTotal, mg);
close(bad.fzR, 0.2 * mg);
assert.ok(bad.copResidualZ > 0.1);
const single = solve(l, slipped, 0, 0.3, { releaseSwing: 'l' });
assert.equal(single.support, 'r');
assert.equal(single.feasible, false);
close(single.fzR, mg);

// A limited footprint still carries load. Never make it wider than Stage0 says.
const toe = { ...r, supportOk: false, gripState: 'partial', supportMinZ: 0.294, supportMaxZ: 0.306 } as const;
const narrow = solve(l, toe, 0, 0.26, { releaseSwing: 'l' });
assert.ok(narrow.copZ >= toe.supportMinZ && narrow.copZ <= toe.supportMaxZ);
assert.equal(narrow.reason, 'cop-limit');
const capped = { ...l, cwc: { ...l.cwc, fzMax: 0.5 * mg } };
const overload = solve(capped, slipped, 0, 0.06);
assert.equal(overload.loadFeasible, false);
assert.equal(overload.reason, 'load-limit');
close(overload.fzL, 0.5 * mg);
close(overload.fzR, 0.2 * mg);

// A diagonal double support is not its bounding rectangle.
const diag = foot('r', 0.30, 0.30, 0.5);
const offAxis = solve(l, diag, 0, 0.30);
assert.equal(offAxis.reason, 'cop-limit');
assert.ok(offAxis.copResidual > 0.1);
const bothAirborne = solve({ ...l, contact: false }, { ...r, contact: false }, 0, 0.06);
assert.equal(bothAirborne.reason, 'no-contact');
close(bothAirborne.fzTotal, 0);

// Symmetry, translation invariance and continuous transfer along the foot line.
let prev = 0;
for (let i = 0; i <= 100; i++) {
  const z = 0.003 * i;
  const s = solve(l, r, 0, z);
  const mirrored = solve(foot('l', 1, 2.7, 0.2), foot('r', 1, 3, 0.8), 1, 3 - z);
  close(s.copZ, z);
  close(s.copZ, 3 - mirrored.copZ);
  close(s.fzL, mirrored.fzR);
  const next = s.fzR / mg;
  assert.ok(next >= prev - 1e-8 && (i === 0 || next - prev < 0.011));
  prev = next;
}
console.log('walk support: allocation, grip, limits, release, symmetry and continuity passed');
