import type { Stage0State } from './pipelineTypes';
import type { Stage2State } from './stage2Detect';

export interface StepPlan {
  request: boolean;
  side: 'l' | 'r' | null;
  targetX: number;
  targetZ: number;
  cpX: number;
  cpZ: number;
  reason: string;
}

/**
 * Capture-point step trigger + foot-placement target (read-only).
 * The actual swing is intentionally not executed here.
 */
export function planStep(st0: Stage0State | undefined, st2: Stage2State | undefined): StepPlan {
  const empty: StepPlan = { request: false, side: null, targetX: 0, targetZ: 0, cpX: 0, cpZ: 0, reason: 'no-state' };
  if (!st0 || !st2) return empty;
  const active = st0.feet.filter((f) => f.contact);
  if (active.length === 0) return { ...empty, cpX: st2.xcomX, cpZ: st2.xcomZ, reason: 'no-contact' };
  const minX = Math.min(...active.map((f) => f.supportMinX));
  const maxX = Math.max(...active.map((f) => f.supportMaxX));
  const minZ = Math.min(...active.map((f) => f.supportMinZ));
  const maxZ = Math.max(...active.map((f) => f.supportMaxZ));
  const margin = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STEP_MARGIN ?? 0.02));
  const cpX = st2.xcomX;
  const cpZ = st2.xcomZ;
  const outX = cpX < minX + margin || cpX > maxX - margin;
  const outZ = cpZ < minZ + margin || cpZ > maxZ - margin;
  const gripTrigger = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STEP_TRIGGER_GRIP ?? 0)) !== 0
    && active.some((f) => f.gripState === 'rocking' || f.gripState === 'slipping' || f.supportAreaTrend < -Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STEP_AREA_TREND ?? 0.02)));
  if (!outX && !outZ && !gripTrigger) return { request: false, side: null, targetX: 0, targetZ: 0, cpX, cpZ, reason: 'cp-inside' };
  const side = (st0.feet[0].fz <= st0.feet[1].fz ? 'l' : 'r') as 'l' | 'r';
  const targetX = cpX;
  const targetZ = cpZ;
  return {
    request: true,
    side,
    targetX,
    targetZ,
    cpX,
    cpZ,
    reason: outX ? 'cp-x-outside' : outZ ? 'cp-z-outside' : 'grip-trigger',
  };
}
