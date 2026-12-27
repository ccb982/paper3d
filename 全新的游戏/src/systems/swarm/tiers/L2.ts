// L1/L2 共用队长核的路点。思考频率、锁敌和开火不改变推进速度或路线游标。
import type { AgentPool } from '../AgentPool';
import type { NavStep } from '../SquadNavigator';
import { SWARM } from '../SwarmConfig';

export function l2ExecuteDirective(pool: AgentPool, i: number, plan: NavStep | null, now: number): number {
  pool.dirX[i] = plan?.dx ?? 0;
  pool.dirZ[i] = plan?.dz ?? 0;
  const base = pool.speed[i] * (pool.rageUntil[i] > now ? SWARM.RAGE_SPEED : 1);
  pool.curSpeed[i] = plan || pool.core[i].climbing ? base : 0;
  if (plan) {
    pool.homeX[i] = plan.goal.x;
    pool.homeZ[i] = plan.goal.z;
  }
  return pool.curSpeed[i] * pool.directiveSpeedMul[i];
}
