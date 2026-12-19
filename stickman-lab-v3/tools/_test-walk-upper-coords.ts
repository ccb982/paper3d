import assert from 'node:assert/strict';
import { decideWalkPhase, type TransferDecisionConfig, type WalkDecisionConfig, type WalkObservation, type WalkStepProfile } from '../src/core/walkServo/walkDecision';

const p: WalkStepProfile = {
  prepareTime: 0.35, shiftTime: 0.8, shiftTol: 0.04, shiftTimeout: 1.2,
  swingTime: 1.0, swingTimeout: 1.5, reachTime: 0.65, landGate: 0.55,
  acceptTime: 0.16, acceptLoadFrac: 0.5, heelTime: 0.55, holdTime: 1.0, endHoldTime: 0.2,
  comTargetFrac: 0.9, cycleComFrac: 0.7, hipFlex: 0.9, kneeFlex: 0.95, hike: 0.27, swingTuck: 0,
  hipDelay: 0, kneeLead: 0.95, kneeBoost: 0.2, stanceKneeFlex: 0.22, stanceKneeExtra: 0.08,
  heelPitch: 0.3, heelKp: 180, heelKd: 12, leanForward: 0.12, leanLateral: 0, leanFollowK: 2,
  leanMax: 0.35, hipShareBase: 0.85, hipShareRollK: 1, latKff: 0.8, latKp: 1, latKd: 0.8,
  swingPlaceK: 0.8, swingPlaceMax: 0.65,
};
const cfg: WalkDecisionConfig = {
  requireLat: true,
  transfer: {} as TransferDecisionConfig,
  profiles: { warmup: p, steady: p },
};

function hipShare(relativeLateral: number, relativeSagittal: number): number {
  const obs = {
    phase: 'prepare', stepKind: 'steady', phaseT: 0, reachU: 0, stepCount: 1, maxSteps: 2, cycleMode: true,
    stanceSide: 'r', swingSide: 'l',
    stanceFoot: { x: 0, y: 0.07, z: -0.16, vx: 0, vy: 0, vz: 0, contact: true, flat: true, grip: 'stable', fz: 350,
      slipSpeed: 0, footTilt: 0, rotationRate: 0, contactConfidence: 1, cwcMargin: 1,
      supportMinX: -0.08, supportMaxX: 0.08, supportMinZ: -0.2, supportMaxZ: -0.12 },
    swingFoot: { x: 0, y: 0.07, z: 0.16, vx: 0, vy: 0, vz: 0, contact: true, flat: true, grip: 'stable', fz: 350,
      slipSpeed: 0, footTilt: 0, rotationRate: 0, contactConfidence: 1, cwcMargin: 1,
      supportMinX: -0.08, supportMaxX: 0.08, supportMinZ: 0.12, supportMaxZ: 0.2 },
    comX: 0, comY: 1, comZ: 0, comVX: 0, comVZ: 0, dcmX: 0, dcmZ: 0,
    supportMinX: -0.08, supportMaxX: 0.08, supportMinZ: -0.2, supportMaxZ: 0.2,
    supportMarginX: 0.03, supportMarginZ: 0.1, xcomInside: true, frameRollError: 0,
    stanceZ0: -0.16, transferStage: 'fwd', transferElapsed: 0, transferStartZ: 0, originX: 0, originZ: 0,
    landFound: false, landingX: 0.2, landingZ: 0.16, stableTime: 0, loadShareSwing: 0.5,
    trunkRoll: 0, trunkPitch: 0, trunkLateral: 0, trunkSagittal: 0,
    trunkAngVelX: 0, trunkAngVelY: 0, trunkAngVelZ: 0,
    supportLateral: 0, supportSagittal: 0,
    relativeLateral, relativeSagittal,
    sensorHealth: 1, slipStance: false, slipSwing: false,
    upperTrackX: 0, upperTrackZ: 0, upperLeanPredX: NaN, upperLeanPredZ: NaN,
  } as unknown as WalkObservation;
  const d = decideWalkPhase(obs, cfg);
  return Number(d.targets.hipShare);
}

const neutral = hipShare(0, 0);
const pureLat = hipShare(0.2, 0);
const mirrorLat = hipShare(-0.2, 0);
const pureSag = hipShare(0, 0.2);
const near = (a: number, b: number): void => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
near(neutral, 0.85);
near(pureLat, 0.65);
near(mirrorLat, pureLat);
near(pureSag, neutral);
console.log('walk upper coordinates: lateral/sagittal split and left/right mirror passed');
