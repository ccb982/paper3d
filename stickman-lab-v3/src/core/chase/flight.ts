import type { World } from '../world';
import type { ControlModule } from '../control';
import { worldAngles } from '../singleLegServo/singleLegFootPath';
import { standingReady } from '../standServo/standingReady';
import { distance, wrapYaw, type GroundSupport } from './groundSupport';
import type { ChasePoint, JumpAction, TurnAction } from './chaseTypes';
import { jumpPoint } from './chasePlanner';
import { jumpTiming } from './skills';
import { HoverPose } from './hoverPose';

const sat = (x: number) => Math.min(1, Math.max(0, x));
const ease = (x: number) => sat(x) ** 2 * (3 - 2 * sat(x));
type Phase = 'crouch' | 'charge' | 'launch' | 'air' | 'land' | 'settle' | 'done';

/** 追击用的大小跳和原地转身。起跳前确定落点、朝向和弧高，空中只读这一招。
 * 双脚离地后整副骨架一起移动。落地屈膝缓冲后交回站立控制，由双脚实测承重确认收招。
 */
export class Flight {
  readonly from: ChasePoint;
  readonly to: ChasePoint;
  readonly arc: number;
  readonly timing: ReturnType<typeof jumpTiming>;
  private readonly startYaw: number;
  private readonly delta: number;
  private readonly pose: HoverPose;
  private stable = 0;
  elapsed = 0;
  phase: Phase = 'crouch';
  finished = false;

  constructor(private readonly w: World, private readonly control: ControlModule,
    readonly action: JumpAction | TurnAction, private readonly ground: GroundSupport) {
    const com = new Float64Array(3);
    w.body.com(com);
    this.startYaw = worldAngles(w.torso().rotation())[1];
    this.delta = wrapYaw(action.endYaw - this.startYaw);
    this.from = { x: com[0]!, y: ground.standingY, z: com[2]! };
    this.to = action.kind === 'turn' ? this.from : action.to;
    this.arc = action.kind === 'turn' ? 0.055 : action.arcHeight;
    this.timing = action.kind === 'turn'
      ? { crouch: 0.07, hold: 0, push: 0.05, windup: 0.12, air: action.duration - 0.22,
        recover: 0.10, depth: 0.16, total: action.duration }
      : jumpTiming(action.kind, distance(this.from, this.to), this.arc);
    this.pose = new HoverPose(w, control, this.startYaw);
  }

  step(): void {
    if (this.finished) return;
    const { w, timing, from, to, arc, action } = this;
    const t = this.elapsed += w.dt;
    const { windup, air, recover, depth, crouch, hold, push } = timing;
    const pivot = action.kind === 'turn';
    if (this.phase === 'settle') {
      w.advance(1);
      this.stable = standingReady(w, this.control) ? this.stable + w.dt : 0;
      if (this.stable >= 0.10 || this.control.sensors.com[1]! < 0.38) {
        this.phase = 'done';
        this.finished = true;
      }
    } else {
      const u = sat((t - windup) / air);
      const p = jumpPoint(from, to, arc, u);
      const yaw = this.startYaw + this.delta * ease(pivot ? u : t / (windup - push));
      let load: number, swing: number;
      if (t < windup) {
        const down = ease(t / crouch), drive = ease((t - crouch - hold) / push);
        this.phase = t < crouch ? 'crouch' : t < crouch + hold ? 'charge' : 'launch';
        load = depth * (down - 0.9 * drive);
        swing = depth * (2.65 * drive - 0.92 * down);
      } else if (u < 1) {
        this.phase = 'air';
        this.ground.flight(to.y, u);
        load = depth * (0.1 + 0.45 * Math.sin(Math.PI * u) ** 2);
        swing = depth * (1.73 - 1.38 * ease(u));
      } else {
        if (this.phase === 'air') {
          this.ground.flight(to.y, 1);
          this.ground.land();
        }
        this.phase = 'land';
        const v = sat((t - windup - air) / recover);
        const absorb = ease(v / 0.31), rise = ease((v - 0.31) / 0.69);
        load = depth * (0.10 + 0.58 * absorb - 0.68 * rise);
        swing = depth * (0.35 + 0.53 * absorb - 0.88 * rise);
      }
      this.pose.step({ x: p.x, z: p.z, lift: 4 * arc * u * (1 - u), elapsed: t,
        load, swing, thrust: 0, yaw });
      if (t >= timing.total) {
        this.pose.land(to.x, to.z, action.endYaw);
        this.phase = 'settle';
      }
    }
    if (!pivot) {
      (globalThis as { __SQC_JUMP_STATE?: unknown }).__SQC_JUMP_STATE = {
        directed: true, kind: action.kind, phase: this.phase, elapsed: t, windup, air, arc, to,
      };
    }
  }

  dispose(): void {
    this.pose.dispose();
    if (this.action.kind !== 'turn') delete (globalThis as { __SQC_JUMP_STATE?: unknown }).__SQC_JUMP_STATE;
  }
}
