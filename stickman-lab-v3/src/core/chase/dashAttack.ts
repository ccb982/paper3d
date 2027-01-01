import type { World } from '../world';
import type { ControlModule } from '../control';
import { worldAngles } from '../singleLegServo/singleLegFootPath';
import { standingReady } from '../standServo/standingReady';
import { DASH, DashMotion, type DashPlayer } from './dashMotion';
import { HoverPose } from './hoverPose';

type XZ = { x: number; z: number };

export interface DashHost {
  player(): DashPlayer | null;
  clear(from: XZ, next: XZ): boolean;
  floor(p: XZ): number;
  baseY(): number;
  canSee(boss: XZ, player: XZ): boolean;
  travel(position: XZ, attacking: boolean): boolean;
}

/** 独立的冲撞技能。没有路线和落点参数。撞击终止与重建分开，避免在推进物理世界时释放它。 */
export class DashAttack {
  readonly motion: DashMotion;
  private pose: HoverPose | null = null;
  private stableTime = 0;
  end: 'impact' | 'miss' | 'fall' | null = null;

  constructor(private readonly world: World, private readonly control: ControlModule, private readonly host: DashHost, gameTracking=false) {
    const com = new Float64Array(3);
    world.body.com(com);
    this.motion = new DashMotion({ x: com[0]!, z: com[2]! }, worldAngles(world.torso().rotation())[1],gameTracking);
  }

  get finished(): boolean { return this.end !== null; }

  start(): void {
    this.pose = new HoverPose(this.world, this.control, this.motion.yaw);
    this.publish();
  }

  step(): void {
    if (this.finished) return;
    const m = this.motion, w = this.world;
    if (this.pose) {
      const attacking = m.attacking;
      m.step(w.dt, this.host.player(), this.host.clear, this.host.canSee, this.host.floor, this.host.baseY());
      this.pose.step(m);
      if (this.host.travel(m, attacking)) {
        this.end = 'impact';
      } else if (m.phase === 'settle') {
        this.pose.land(m.x, m.z, m.yaw);
        this.pose = null;
      }
    } else {
      w.advance(1);
      this.stableTime = standingReady(w, this.control) ? this.stableTime + w.dt : 0;
      if (this.stableTime >= 0.10) this.end = 'miss';
      else if (this.control.sensors.com[1]! < 0.38) this.end = 'fall';
    }
    if (this.finished) m.phase = 'ended';
    this.publish();
  }

  dispose(): void {
    this.pose?.dispose();
    this.pose = null;
  }

  private publish(): void {
    const m = this.motion;
    (globalThis as { __SQC_DASH_STATE?: unknown }).__SQC_DASH_STATE = {
      directed: true, phase: m.phase, t: m.elapsed, phaseT: m.time, windup: DASH.windup,
      x: m.x, z: m.z, yaw: m.yaw, dashV: m.speed, hover: m.lift, load: m.load, visibleTime: m.visibleTime, attacking: m.attacking,
      stage: m.stage, roll: m.roll, pitch: m.pitch, travelled: m.travelled,
      finished: this.finished ? 1 : 0, endReason: this.end, warning: m.warning,
    };
  }
}
