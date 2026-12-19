// node tools/run.mjs _test-walk-prediction
import assert from 'node:assert/strict';
import type { FootObservation, WalkObservation } from '../src/core/walkServo/walkDecision';
import {
  buildBalancePlan, predictLandingTrajectory, predictTransferTrajectory, sampleTrajectoryAt,
  type LandingPredictOptions, type SupportRect,
} from '../src/core/walkServo/walkPredict';

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, a + ' != ' + b);
const omega = Math.sqrt(9.81);
function foot(z: number): FootObservation {
  return {
    x: 0, y: 0.07, z, vx: 0, vy: 0, vz: 0, contact: true, flat: true,
    grip: 'stable', fz: 350, copX: 0, copZ: z, copValid: true, slipSpeed: 0, footTilt: 0, rotationRate: 0, contactConfidence: 1, cwcMargin: 1,
    supportMinX: -0.08, supportMaxX: 0.08, supportMinZ: z - 0.04, supportMaxZ: z + 0.04,
  };
}
const obs: WalkObservation = {
  phase: 'transfer', stepKind: 'steady', phaseT: 4, reachU: 0, stepCount: 1, maxSteps: 2, cycleMode: true,
  stanceSide: 'r', swingSide: 'l', stanceFoot: foot(-0.15), swingFoot: foot(0.15),
  comX: 0.05, comY: 1, comZ: -0.03, comVX: 0, comVZ: 0.02, dcmX: 0.05, dcmZ: -0.03 + 0.02 / omega,
  supportMinX: -0.08, supportMaxX: 0.08, supportMinZ: -0.19, supportMaxZ: 0.19,
  supportMarginX: 0.03, supportMarginZ: 0.16, xcomInside: true, frameRollError: 0,
  stanceZ0: -0.15, transferStage: 'lat', transferElapsed: 4, transferStartZ: 0,
  landFound: false, landingX: 0.2, landingZ: 0.15, landTimeoutLogged: false, loadShareSwing: 0.5,
  trunkRoll: 0, trunkPitch: 0, trunkLateral: 0, trunkSagittal: 0, trunkAngVelX: 0, trunkAngVelY: 0, trunkAngVelZ: 0, supportLateral: 0, supportSagittal: 0, relativeLateral: 0, relativeSagittal: 0, sensorHealth: 1, slipStance: false, slipSwing: false,
  upperTrackX: 0, upperTrackZ: 0, upperLeanPredX: 0, upperLeanPredZ: 0,
};

const tr = predictTransferTrajectory(obs, 0.35);
tr.stampedAt = obs.phaseT;
const next = sampleTrajectoryAt(tr, obs.phaseT + 1 / 480 - tr.stampedAt)!;
near(next.t, 1 / 480);
near(sampleTrajectoryAt(tr, -0.1)!.t, 0);
near(sampleTrajectoryAt(tr, 9)!.t, tr.tEnd);
for (const s of tr.samples) {
  near(s.comVX, omega * obs.comX * Math.sinh(omega * s.t));
  near(s.comVZ, omega * obs.comZ * Math.sinh(omega * s.t) + obs.comVZ * Math.cosh(omega * s.t));
  near(s.dcmX, s.comX + s.comVX / omega);
  near(s.dcmZ, s.comZ + s.comVZ / omega);
}

const balance = (o: WalkObservation) => buildBalancePlan(o, {}, null, null, 'hold', false);
const reversed = balance({ ...obs, stanceSide: 'l', swingSide: 'r', stanceFoot: obs.swingFoot, swingFoot: obs.stanceFoot });
const normal = balance(obs);
assert.ok(normal.fzShareR > normal.fzShareL);
near(normal.fzShareR, reversed.fzShareR);
near(normal.fzShareL, reversed.fzShareL);
const rightOnly = { ...obs, swingFoot: { ...obs.swingFoot, contact: false } };
near(balance(rightOnly).fzShareR, 1);
near(balance({ ...obs, stanceFoot: { ...obs.stanceFoot, contact: false } }).fzShareL, 1);
const airborne = balance({ ...rightOnly, stanceFoot: { ...obs.stanceFoot, contact: false } });
near(airborne.fzShareR + airborne.fzShareL, 0);
assert.equal(airborne.feasible, false);

const input: LandingPredictOptions = {
  stanceX: 0, stanceZ: -0.15, swingKey: 'l', phaseT: 0.1, reachU: 0.4, nominalX: 0.2, nominalZ: 0.15,
};
const elevated = { ...obs, swingFoot: { ...obs.swingFoot, y: 0.16 } };
const reach = (landingRange: SupportRect) =>
  predictLandingTrajectory(elevated, 'reach', { ...input, committed: { landingRange } });
const narrow = reach({ minX: 0.125, maxX: 0.126, minZ: 0.16, maxZ: 0.165 });
const pred = narrow.landingPrediction!, bound = narrow.committed.landingRange!;
assert.ok(0.125 <= bound.minX && bound.minX <= pred.x && pred.x <= bound.maxX && bound.maxX <= 0.126);
assert.ok(0.16 <= bound.minZ && bound.minZ <= pred.z && pred.z <= bound.maxZ && bound.maxZ <= 0.165);
near(pred.stepGap, pred.x - input.stanceX);
near(pred.widthGap, pred.z - input.stanceZ);
const mid = sampleTrajectoryAt(narrow, narrow.tEnd / 8)!;
near(mid.swingX!, (narrow.samples[0]!.swingX! + narrow.samples[1]!.swingX!) / 2);
near(mid.leanZ!, (narrow.samples[0]!.leanZ! + narrow.samples[1]!.leanZ!) / 2);
near(sampleTrajectoryAt(narrow, narrow.tEnd)!.swingY!, obs.stanceFoot.y);
const obsolete = reach({ minX: 0.9, maxX: 1, minZ: 0, maxZ: 0.3 });
assert.equal(obsolete.feasible, false);
assert.equal(obsolete.reason, 'landing-window-conflict');
assert.ok(obsolete.landingTarget!.x <= obs.comX + 0.12);
console.log('Walk prediction checks passed.');
