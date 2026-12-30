// 代理档积分。小队导航决定方向，CharacterCore 负责碰撞、贴地与已开始的攀爬。
import type { AgentPool } from './AgentPool';
import type { CrowdGrid } from './CrowdGrid';
import type { SquadTable } from './SquadTable';
import type { SquadNavigator } from './SquadNavigator';
import type { SquadOrderState } from './squad/State';
import { l2ExecuteDirective } from './tiers/L2';
import { entityPerf } from '../../entity/EntityPerf';

export interface DriveHost {
  readonly pool: AgentPool;
  readonly squads: SquadTable;
  readonly nav: SquadNavigator;
  readonly grid: CrowdGrid;
  areaMovementScale?: (x:number,y:number,z:number)=>number;
  squadStateOf(id: number): SquadOrderState | null;
}

/** 人群分离 scratch（本模块独占；零分配） */
const _sep = { x: 0, z: 0 };

/** 按本拍导航结果推进，再做被动分离。 */
export function driveAgent(host: DriveHost, i: number, dt: number, now: number): void {
  const p = host.pool;
  const uid = p.swarmUid[i], air = p.isAir[i] === 1;
  const squad = host.squads.squadOf(uid);
  const state = squad && host.squadStateOf(squad.id);
  const nav = host.nav.forOrder(state);
  // 驻守末段保留径向分离。此时队员正朝同一站位靠拢，持续向右让路会绕着队长旋转。
  const station = state?.execState === 'hold' && state.order.mission === 'garrison' && state.order.target;
  const near = station && (p.x[i]-station.x)**2+(p.z[i]-station.z)**2 <= 9;
  const t0 = entityPerf.enabled ? performance.now() : 0;
  host.grid.separation(p, i, _sep, !near);
  entityPerf.swarmSep += (entityPerf.enabled ? performance.now() : 0) - t0;
  const plan = squad && state ? nav.movement(uid, air, p.x[i], p.z[i], squad, state, now,p.y[i]) : null;
  const speed = l2ExecuteDirective(p, i, plan ?? null, now);
  if (plan || p.core[i].climbing) {
    const scale = host.areaMovementScale?.(p.x[i], p.y[i], p.z[i]) ?? 1;
    const v = speed * scale;
    // 远档一拍可跨过多个格边。限制单次物理步长，走到路点即停，下一拍重新取向。
    const parts = air ? 1 : Math.max(1, Math.ceil(v * dt / 0.8));
    const subDt = dt / parts;
    for (let j = 0; j < parts; j++) {
      const x = p.x[i], y = p.y[i], z = p.z[i];
      const dx = (plan?.goal.x ?? x) - x, dz = (plan?.goal.z ?? z) - z;
      const d = Math.hypot(dx, dz);
      if (d < 0.05 && !p.core[i].climbing) break;
      const step = p.stepAgent(i, dx / (d || 1), dz / (d || 1),
        p.core[i].climbing ? v : Math.min(v, d / subDt), subDt, now, plan?.goal.climb, plan?.goal.climbPt);
      const tx = Math.fround(x + step.dx), tz = Math.fround(z + step.dz);
      if (!air && !nav.validLanding(x, z, tx, tz, plan?.goal,false,y)) {
        p.y[i] = y;
        break;
      }
      p.x[i] = tx; p.z[i] = tz;
      if (step.dx || step.dz) p.yaw[i] = Math.atan2(step.dx, step.dz);
      if (step.landed) {
        nav.dropMemberRoute(uid);
        if (squad?.leaderUid === uid) nav.forceRepath(squad.id);
        break;
      }
      if (!step.dx && !step.dz && !step.climbing) break;
    }
  }
  // 攀爬承诺期间由坡道控制法向推进与横向回中，邻兵分离不能把单位挤出已认领的坡带。
  if (!p.core[i].climbing && (_sep.x || _sep.z) && (air || nav.validLanding(p.x[i], p.z[i],
    Math.fround(p.x[i] + _sep.x), Math.fround(p.z[i] + _sep.z), undefined, !!near,p.y[i]))) {
    p.shiftAgent(i, _sep.x, _sep.z);
  }
}
