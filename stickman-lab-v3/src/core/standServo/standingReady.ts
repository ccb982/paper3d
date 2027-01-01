import type { World } from '../world';
import type { ControlModule } from '../control';
import { baseState } from '../servo/baseTable';

/** 交招必须已交回站立伺服，双脚实际接重。轻微的重心摆动不影响接招。 */
export function standingReady(world: World, control: ControlModule): boolean {
  const g = globalThis as { __SQC_CMD_PD?: { cmd?: string }; __SQC_STAND_V2_ACTIVE?: number };
  if (baseState() !== 'stand' || g.__SQC_CMD_PD?.cmd !== 'stand' || g.__SQC_STAND_V2_ACTIVE !== 1) return false;
  const { com, comVel } = control.sensors;
  return com[1]! > 0.89 && Math.hypot(comVel[0]!, comVel[1]!, comVel[2]!) < 0.22
    && world.body.footNormalForce('l', world.dt) > 10 && world.body.footNormalForce('r', world.dt) > 10;
}
