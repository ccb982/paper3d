import type { World } from '../world';
import { baseAngFor } from '../servo/baseTable';
import { applyStandRighting } from './standRighting';
import { getSquatStanceIntent } from '../squatStance';
import { readStanceFrame } from '../stanceFrame';

export interface StandStage2Output {
  qRef: Float64Array;
  kp: Float64Array;
  kd: Float64Array;
}

const smooth = (u: number): number => {
  const x = Math.max(0, Math.min(1, u));
  return x * x * (3 - 2 * x);
};

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

/**
 * Stage2 for standing: posture targets/PD only. Gravity compensation and
 * contact support live in Stage1; this layer never owns gravity support.
 */
export function buildStandStage2(
  w: World,
  entryQ: Float64Array | null,
  elapsed: number,
  dt: number,
  upperOnly: boolean,
  blendTOverride?: number,
  rightingOpts?: { skipHip?: boolean; skipSym?: boolean },
  stanceAwareStand = false,
): StandStage2Output {
  const body = w.body;
  const n = body.dofs.length;
  const qRef = new Float64Array(n);
  const kp = new Float64Array(n).fill(Number.NaN);
  const kd = new Float64Array(n).fill(Number.NaN);
  const blendT = blendTOverride !== undefined && Number.isFinite(blendTOverride) && blendTOverride > 0
    ? blendTOverride
    : Math.max(0.05, Math.abs(num('SQC_STAND_V2_BLEND_T', 0.45)));
  const u = entryQ ? smooth(elapsed / blendT) : 1;
  const dtSafe = Math.max(1e-5, dt);
  const stanceIntent = getSquatStanceIntent(w);
  const adaptiveStand = !!stanceIntent?.asymmetric && stanceIntent.qStand.length === n;
  const stance = readStanceFrame(w);
  const staggeredHold = stanceAwareStand && stance.staggered && !adaptiveStand;

  for (let i = 0; i < n; i++) {
    const d = body.dofs[i]!;
    qRef[i] = d.angle;
    const ownLower = /^(hip|knee|foot|ankle)_/.test(d.name);
    const ownSpine = /^(spine\d*|neck)$/.test(d.name);
    if (!ownLower && !ownSpine) continue;

    if (ownSpine) {
      if (upperOnly) {
        qRef[i] = d.angle;
        kp[i] = 0;
        kd[i] = 0;
        continue;
      }
      const base = baseAngFor('stand', d.name, d.axis);
      const target = base !== undefined && Number.isFinite(base) ? base : d.angle;
      qRef[i] = entryQ ? entryQ[i]! + (target - entryQ[i]!) * u : target;
      const inertia = Math.max(1e-6, Number((d as unknown as { inertiaLow?: number }).inertiaLow ?? d.inertia ?? 0.05));
      const kpWant = Math.abs(num('SQC_STAND_V2_SPINE_KP', 140));
      const kdWant = Math.abs(num('SQC_STAND_V2_SPINE_KD', 10));
      kp[i] = Math.min(kpWant, Math.max(1e-4, 0.18 * inertia / (dtSafe * dtSafe)));
      kd[i] = Math.min(kdWant, Math.max(1e-4, 0.35 * inertia / dtSafe));
      continue;
    }

    const base = baseAngFor('stand', d.name, d.axis);
    const stanceTarget = adaptiveStand && /^(hip|knee|foot|ankle)_/.test(d.name)
      ? stanceIntent!.qStand[i]
      : (staggeredHold ? (entryQ ? entryQ[i] : d.angle) : undefined);
    const target = stanceTarget !== undefined && Number.isFinite(stanceTarget)
      ? stanceTarget
      : (base !== undefined && Number.isFinite(base) ? base : 0);
    qRef[i] = entryQ ? entryQ[i]! + (target - entryQ[i]!) * u : target;
    const inertia = Math.max(1e-6, Number((d as unknown as { inertiaLow?: number }).inertiaLow ?? d.inertia ?? 0.05));
    const kpStable = Math.max(1e-4, 0.18 * inertia / (dtSafe * dtSafe));
    const kdStable = Math.max(1e-4, 0.9 * inertia / dtSafe);
    let kpWant = 180;
    let kdWant = 18;
    if (/^hip_/.test(d.name)) { kpWant = Math.abs(num('SQC_STAND_V2_HIP_KP', 300)); kdWant = Math.abs(num('SQC_STAND_V2_HIP_KD', 12)); }
    else if (/^knee_/.test(d.name)) { kpWant = Math.abs(num('SQC_STAND_V2_KNEE_KP', 300)); kdWant = Math.abs(num('SQC_STAND_V2_KNEE_KD', 12)); }
    else if (/^foot_/.test(d.name) || /^ankle_/.test(d.name)) {
      // Stage1 contact wrench owns ankle sagittal CoP torque; Stage2 keeps lateral/twist
      // ankle axes softly centered so both feet stay symmetric.
      if (d.axis === 1) { kpWant = Math.abs(num('SQC_STAND_V2_FOOT1_KP', 50)); kdWant = Math.abs(num('SQC_STAND_V2_FOOT1_KD', 6)); }
      else if (d.axis === 0) { kpWant = Math.abs(num('SQC_STAND_V2_FOOT0_KP', 50)); kdWant = Math.abs(num('SQC_STAND_V2_FOOT0_KD', 6)); }
      else { kpWant = 0; kdWant = 0; }
    }
    kp[i] = Math.min(kpWant, kpStable);
    kd[i] = Math.min(kdWant, kdStable);
  }

  if (blendTOverride === undefined) {
    const ro = staggeredHold ? { ...(rightingOpts ?? {}), skipSym: true, skipHip: true } : rightingOpts;
    applyStandRighting(w, qRef, kp, kd, elapsed, dt, upperOnly, true, ro);
  }

  (globalThis as { __SQC_STAND_STAGE2?: unknown }).__SQC_STAND_STAGE2 = {
    t: +w.clock.toFixed(3),
    elapsed: +elapsed.toFixed(3),
    u: +u.toFixed(3),
    upperOnly: upperOnly ? 1 : 0,
    staggered: stance.staggered ? 1 : 0,
    lowerHold: staggeredHold ? 1 : 0,
    base: { spine1: baseAngFor('stand', 'spine1', 2), spine2: baseAngFor('stand', 'spine2', 2), spine3: baseAngFor('stand', 'spine3', 2), neck: baseAngFor('stand', 'neck', 2) },
    qRef: { spine1: +qRef[body.dofByName('spine1', 2)]?.toFixed(3), spine2: +qRef[body.dofByName('spine2', 2)]?.toFixed(3), spine3: +qRef[body.dofByName('spine3', 2)]?.toFixed(3) },
  };
  return { qRef, kp, kd };
}
