import type { World } from '../core/world';
import type { ReassembleRuntime } from '../core/reassembleRuntime';
import type { SummonRuntime, SummonKind } from '../core/summonRuntime';
import type { DashAttack } from '../core/chase/dashAttack';
import type { Point, Pose } from './contract';

/** 取物时物理求解临时回到局部系。先还原坐标再发送，避免交接时闪回原点。 */
export function readPose(sim: World, center: Point, yaw: number, baseY: number,
  held: {kind:SummonKind;hand:'l'|'r'} | null, summon: SummonRuntime | null,
  dash: DashAttack | null, recovery: ReassembleRuntime | null): Pose {
  const f = summon?.frame, angle = f?.yaw ?? 0;
  const c = Math.cos(angle), s = Math.sin(angle), h = Math.sin(angle/2), w = Math.cos(angle/2);
  const bones = new Float32Array(sim.bodies.length * 7);
  for (let i=0; i<sim.bodies.length; i++) {
    const rb = sim.bodies[i]!, p = rb.translation(), q = rb.rotation(), j = i*7;
    bones[j] = (f?.x ?? 0) + c*p.x + s*p.z;
    bones[j+1] = p.y + baseY;
    bones[j+2] = (f?.z ?? 0) - s*p.x + c*p.z;
    bones[j+3] = w*q.x + h*q.z;
    bones[j+4] = w*q.y + h*q.w;
    bones[j+5] = w*q.z - h*q.x;
    bones[j+6] = w*q.w - h*q.y;
  }
  const reveal = summon?.phase === 'brace' || summon?.phase === 'crouch' ? 0
    : summon?.phase === 'conjure' ? Math.min(1,summon.phaseT/summon.conjureT) : 1;
  const grip = dash ? Math.min(1.38,dash.motion.load*1.75) : summon?.phase === 'crouch' ? 1
    : held?.kind !== 'knife' || reveal < 1 ? 0 : summon?.phase === 'grab' ? Math.min(1,summon.phaseT/summon.grabT) : 1;
  const scatter = !recovery ? 0 : recovery.phase === 'scatter' ? Math.min(1,recovery.phaseT/recovery.scatterDur)
    : Math.max(0,1-recovery.phaseT/recovery.convergeDur);
  return {bones,center:{...center,y:center.y + baseY},baseY,yaw,grip,scatter,
    prop:held && reveal > 0 ? {...held,reveal} : null};
}
