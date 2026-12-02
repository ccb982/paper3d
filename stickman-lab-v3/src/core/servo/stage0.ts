import type { World } from '../world';
import { sampleFootContact } from './footContact';
import type { Stage0FootState, Stage0State } from './pipelineTypes';

export interface Stage0Ctl {
  sensors: { com: Float64Array; comVel: Float64Array };
}

export function buildStage0(w: World, ctl: Stage0Ctl): Stage0State {
  const q = new Float64Array(w.body.dofs.length);
  const qd = new Float64Array(w.body.dofs.length);
  for (let i = 0; i < q.length; i++) { q[i] = w.body.dofs[i]!.angle; qd[i] = w.body.dofs[i]!.vel; }
  const anchors = (globalThis as { __SQC_FOOT_ANCHOR?: Record<string, { active?: number; err?: number }> }).__SQC_FOOT_ANCHOR;
  const foot = (side: 'l' | 'r'): Stage0FootState => {
    const fc = sampleFootContact(w, side);
    const a = anchors?.[side];
    return {
      side,
      contact: fc.contact,
      state: fc.state,
      sensor: fc,
      footX: fc.footX,
      footY: fc.footY,
      footZ: fc.footZ,
      copX: fc.copXFiltered,
      copZ: fc.copZFiltered,
      copValid: fc.copValid,
      halfX: fc.copHalfX,
      halfZ: fc.copHalfZ,
      fz: fc.fzFiltered,
      load: fc.fzFiltered,
      anchorActive: (a?.active ?? 0) === 1,
      active: fc.contact || (a?.active ?? 0) === 1 || (Number.isFinite(fc.footY) && fc.footY < 0.15),
      anchorError: a?.err ?? 0,
    };
  };
  return {
    q, qd,
    comX: ctl.sensors.com[0]!, comY: ctl.sensors.com[1]!, comZ: ctl.sensors.com[2]!,
    comVX: ctl.sensors.comVel[0]!, comVY: ctl.sensors.comVel[1]!, comVZ: ctl.sensors.comVel[2]!,
    feet: [foot('l'), foot('r')],
  };
}
