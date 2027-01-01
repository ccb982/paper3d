import type { World } from './world';
import type { ControlModule } from './control';
import { resetBaseTable } from './servo/baseTable';
import { supportCleanReset } from './servo/supportClean';
import { resetRescueState } from './servo/rescue';
import { resetJumpHome, resetSquatStanceIntent } from './squatStance';
import { captureStandHome } from './standServo/standRighting';
import { standingReady } from './standServo/standingReady';

export interface ReassembleOptions {
  targetX: number;
  targetZ: number;
  yaw?: number;
  /** 碎片开始汇聚时取一次当前玩家位置。汇聚期间固定站位、朝向和双脚。 */
  face?: () => { x: number; z: number };
  cause?: 'manual' | 'fall' | 'impact' | 'stuck';
  scatterT?: number;
  convergeT?: number;
}

/** 清除角色本身的运动历史，保留外部场景及仿真时钟。初始姿势与开局一致。 */
export function resetActor(w: World, ctl: ControlModule, opts: ReassembleOptions): void {
  resetBaseTable();
  resetJumpHome(w);
  resetSquatStanceIntent(w);
  resetRescueState();
  supportCleanReset();
  w.controller = ctl;
  w.driveEnabled = true;
  w.body.setFootMassScale(1);
  w.reset();
  ctl.resetToDefaultStand();
  const center = new Float64Array(3);
  w.body.com(center);
  const yaw = opts.yaw ?? 0;
  const sn = Math.sin(yaw), cs = Math.cos(yaw);
  const s = Math.sin(yaw / 2), c = Math.cos(yaw / 2);
  const zero = { x: 0, y: 0, z: 0 };
  for (const rb of w.body.allBodies) {
    const p = rb.translation(), q = rb.rotation();
    const dx = p.x - center[0]!, dz = p.z - center[2]!;
    rb.setTranslation({ x: opts.targetX + dx * cs + dz * sn, y: p.y, z: opts.targetZ - dx * sn + dz * cs }, true);
    rb.setRotation({ x: c*q.x + s*q.z, y: c*q.y + s*q.w, z: c*q.z - s*q.x, w: c*q.w - s*q.y }, true);
    rb.setGravityScale(1, true);
    rb.setLinvel(zero, true);
    rb.setAngvel(zero, true);
    rb.resetForces(true);
    rb.resetTorques(true);
  }
  w.body.updateDofState();
  captureStandHome(w);
  w.drive.captureRest();
  w.limbs.reset();
}

export type ReassemblePhase = 'scatter' | 'converge' | 'done';

/** 飞散时用原姿势的快照。开始汇聚时让尚未显形的骨架朝向玩家。
 * 始终推进世界，碎片汇聚结束且站稳之后，才把控制权交还给追击。 */
export class ReassembleRuntime {
  phase: ReassemblePhase = 'scatter';
  phaseT = 0;
  elapsed = 0;
  finished = false;
  readonly scatterDur: number;
  readonly convergeDur: number;
  private stableT = 0;
  yaw = 0;
  turn = 0;

  constructor(private readonly world: World, private readonly control: ControlModule, readonly opts: ReassembleOptions) {
    this.scatterDur = Math.max(0.2, opts.scatterT ?? 0.55);
    this.convergeDur = Math.max(0.3, opts.convergeT ?? 0.9);
  }

  start(): void {
    this.yaw = this.opts.yaw ?? 0;
    this.turn = 0;
    resetActor(this.world, this.control, this.opts);
    this.phase = 'scatter';
    this.phaseT = this.elapsed = this.stableT = 0;
    this.finished = false;
    this.publish();
  }

  step(): void {
    if (this.finished) return;
    const w = this.world;
    w.advance(1);
    this.elapsed += w.dt;
    this.phaseT += w.dt;
    this.stableT = standingReady(w, this.control) ? this.stableT + w.dt : 0;
    if (this.phase === 'scatter' && this.phaseT >= this.scatterDur) {
      const target = this.opts.face?.();
      if (target) {
        const dx = target.x - this.opts.targetX, dz = target.z - this.opts.targetZ;
        if (Math.hypot(dx, dz) > 0.05) {
          const delta = Math.atan2(-dz, dx) - this.yaw;
          this.turn = Math.atan2(Math.sin(delta), Math.cos(delta));
          this.yaw += this.turn;
          resetActor(w, this.control, { ...this.opts, yaw: this.yaw });
          this.stableT = 0;
        }
      }
      this.phase = 'converge';
      this.phaseT = 0;
    } else if (this.phase === 'converge' && this.phaseT >= this.convergeDur && this.stableT >= 0.08) {
      this.phase = 'done';
      this.finished = true;
    }
    this.publish();
  }

  dispose(): void {
    delete (globalThis as { __SQC_HIDE_CHARACTER__?: unknown }).__SQC_HIDE_CHARACTER__;
  }

  private publish(): void {
    const g = globalThis as { __SQC_HIDE_CHARACTER__?: number; __SQC_REASSEMBLE_STATE?: unknown };
    g.__SQC_HIDE_CHARACTER__ = this.finished ? 0 : 1;
    g.__SQC_REASSEMBLE_STATE = {
      cause: this.opts.cause, phase: this.phase, t: this.elapsed, phaseT: this.phaseT,
      scatterT: this.scatterDur, convergeT: this.convergeDur,
      targetX: this.opts.targetX, targetZ: this.opts.targetZ, yaw: this.yaw, turn: this.turn,
      com: Array.from(this.control.sensors.com), finished: this.finished ? 1 : 0,
    };
  }
}
