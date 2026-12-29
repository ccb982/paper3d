import { initTurnGeometryForWalk, turnYawAtStep } from '../src/core/walkServo/turnPlanner';
import { planArcCycleFootstep } from '../src/core/walkServo/walkTurnPlanner';
import { planMirroredTurnCycle } from '../src/core/walkServo/turnRightTurnExecutor';
import { mirrorTimelineInput } from '../src/core/walkServo/turnCycleMirror';
import { planTurnCycleTimeline } from '../src/core/walkServo/turnCycleTimeline';
import type { Stage0FootState } from '../src/core/servo/pipelineTypes';

function mkFoot(side: 'l' | 'r', x: number, z: number, yaw: number): Stage0FootState {
  return {
    side, footX: x, footZ: z, footY: 0.068, footYaw: yaw,
    contact: true, fz: 400, copX: x, copZ: z, supportMinX: x - 0.1, supportMaxX: x + 0.1,
    supportMinZ: z - 0.06, supportMaxZ: z + 0.06, supportPolygon: [
      { x: x - 0.1, z: z - 0.06 }, { x: x + 0.1, z: z - 0.06 }, { x: x + 0.1, z: z + 0.06 }, { x: x - 0.1, z: z + 0.06 },
    ],
  } as unknown as Stage0FootState;
}
const turnCCW = { mode: 'arc' as const, headingDelta: -2 * Math.PI, radius: 0.55, forwardSpeed: 0.16 };
const turnCW = { mode: 'arc' as const, headingDelta: 2 * Math.PI, radius: 0.55, forwardSpeed: 0.16 };
const footRefL = 0.3, footRefR = -0.3;
const gCCW = initTurnGeometryForWalk({ turn: turnCCW, footL: { x: 0, z: 0.162 }, footR: { x: 0, z: -0.162 }, footYawRef: { l: footRefL, r: footRefR }, pelvisYaw0: 0 });
const gCW = initTurnGeometryForWalk({ turn: turnCW, footL: { x: 0, z: 0.162 }, footR: { x: 0, z: -0.162 }, footYawRef: { l: footRefL, r: footRefR }, pelvisYaw0: 0 });
console.log('geom steps', gCCW.stepCount, gCW.stepCount, 'maxStep', gCCW.opt.maxStepYaw, gCW.opt.maxStepYaw);
const n = gCCW.stepCount;
const stepYaw = Math.abs(turnYawAtStep(gCCW, 1) - turnYawAtStep(gCCW, 0));
let maxDiff = 0;
for (let k = 1; k <= 6; k++) {
  const psi0 = turnYawAtStep(gCCW, k - 1);
  const sCCW = 'r'; // stance for CCW
  const sCW = 'l'; // mirrored stance
  // stance foot pos on the ideal arc, with side offset; use exact arc geometry from start center (0,0)
  const R = 0.55, W = 0.25;
  const lS = { x: Math.sin(psi0), z: Math.cos(psi0) };
  const pS = { x: -sCCW.startsWith('l') ? 0 : 0, z: 0 };
  // derive stance pos from the previous arc cycle (ideal): start center (0,0), CCW circle center (0,+R)
  const c = { x: 0, z: R };
  const dir = -1;
  const p0 = { x: c.x + dir * R * lS.x, z: c.z + dir * R * lS.z };
  const sSign = sCCW === 'l' ? 1 : -1;
  const stanceCCW = { x: p0.x + sSign * (W / 2) * lS.x, z: p0.z + sSign * (W / 2) * lS.z };
  const stanceCW = { x: stanceCCW.x, z: -stanceCCW.z };
  const accCCW = { x: 0.05, z: 0.33 };
  const accCW = { x: accCCW.x, z: -accCCW.z };
  const com = { x: 0.04, z: 0.31 };
  const feetCCW: [Stage0FootState, Stage0FootState] = [mkFoot('l', stanceCCW.x, stanceCCW.z, 0), mkFoot('r', stanceCW.x, stanceCW.z, 0)];
  // For the plan, the stance foot in CCW is r -> feet[1]; mirrored CW stance is l -> feet[0]
  const feetCCW2: [Stage0FootState, Stage0FootState] = [mkFoot('l', accCCW.x, accCCW.z, 0), mkFoot('r', stanceCCW.x, stanceCCW.z, 0)];
  const feetCW2: [Stage0FootState, Stage0FootState] = [mkFoot('l', stanceCW.x, stanceCW.z, 0), mkFoot('r', accCW.x, accCW.z, 0)];
  const swingSideCCW = 'l' as const, swingSideCW = 'r' as const;
  const tgtCCW = planArcCycleFootstep({ geom: gCCW, side: swingSideCCW, completedSteps: k - 1, stance: stanceCCW, width: W });
  const tgtCW = planArcCycleFootstep({ geom: gCW, side: swingSideCW, completedSteps: k - 1, stance: stanceCW, width: W });
  const dTgt = Math.hypot(tgtCCW.x - tgtCW.x, tgtCCW.z + tgtCW.z);
  const bodyYawCCW = turnYawAtStep(gCCW, k - 1);
  const bodyYawCW = -bodyYawCCW;
  const yawTgtCCW = bodyYawCCW + (-1) * stepYaw + (-1) * 0.05; // swing l toeSign -1
  const yawTgtCW = bodyYawCW + (1) * stepYaw + (1) * 0.05; // swing r toeSign +1
  const planCCW = planMirroredTurnCycle({
    direction: -1, bodyYaw: bodyYawCCW, stepYaw, feet: feetCCW2, stance: 'r',
    com: { x: com.x, z: com.z, vx: 0.02, vz: -0.03 }, comY: 0.95,
    transferTime: 0, swingTime: 0.8, loadTime: 1.0, captureMargin: 0.022,
    swingTargetYaw: yawTgtCCW, targetWidth: W, swingTarget: { x: tgtCCW.x, z: tgtCCW.z },
  });
  const planCW = planMirroredTurnCycle({
    direction: 1, bodyYaw: bodyYawCW, stepYaw, feet: feetCW2, stance: 'l',
    com: { x: com.x, z: -com.z, vx: 0.02, vz: 0.03 }, comY: 0.95,
    transferTime: 0, swingTime: 0.8, loadTime: 1.0, captureMargin: 0.022,
    swingTargetYaw: yawTgtCW, targetWidth: W, swingTarget: { x: tgtCW.x, z: tgtCW.z },
  });
  let dMax = 0;
  for (let t = 0; t <= 1.8; t += 0.15) {
    const a = planCCW.timeline.sample(t);
    const b = planCW.timeline.sample(t);
    const ds = Math.abs(a.xcomRef.x - b.xcomRef.x) + Math.abs(a.xcomRef.z + b.xcomRef.z)
      + Math.abs(a.xcomVelRef.x - b.xcomVelRef.x) + Math.abs(a.xcomVelRef.z + b.xcomVelRef.z)
      + Math.abs(a.copRef.x - b.copRef.x) + Math.abs(a.copRef.z + b.copRef.z)
      + Math.abs(a.yawRef + b.yawRef);
    dMax = Math.max(dMax, ds);
  }
  // direct (CCW) vs mirrored CW: check mirror of the CW plan equals CCW plan
  console.log(`k${k} psi0=${psi0.toFixed(3)} dTgt=${dTgt.toExponential(2)} timelineSampleDiff=${dMax.toExponential(2)} swingTgtDiff=${Math.hypot(planCCW.timeline.swingTarget.x - planCW.timeline.swingTarget.x, planCCW.timeline.swingTarget.z + planCW.timeline.swingTarget.z).toExponential(2)} minLoad ${planCCW.timeline.minLoadTime.toFixed(2)}/${planCW.timeline.minLoadTime.toFixed(2)}`);
  maxDiff = Math.max(maxDiff, dTgt, dMax);
}
console.log('MAXDIFF', maxDiff.toExponential(2));
