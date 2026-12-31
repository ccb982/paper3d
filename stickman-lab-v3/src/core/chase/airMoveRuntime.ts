// 追击位移执行器：对真实海猫刚体做“腾空平移”（与现有 DashRuntime 的虚空飞行同源），
// 控制器保持运行（零重力+零速度锁姿态），落地恢复重力并 captureStandHome 重新建立站立基准。
import type { World } from '../world';
import { captureStandHome, resetStandRighting } from '../standServo/standRighting';
import { supportCleanReset } from '../servo/supportClean';
import { resetRescueState } from '../servo/rescue';
import type { ControlModule } from '../control';

export interface AirMoveOptions { kind: 'jump' | 'dash'; dx: number; dz: number; duration: number; arcHeight: number; }
const smooth = (u: number): number => { const x = Math.max(0, Math.min(1, u)); return x * x * (3 - 2 * x); };

export class AirMoveRuntime {
  active = false;
  private world: World | null = null;
  private opts: AirMoveOptions = { kind: 'jump', dx: 0, dz: 0, duration: 1, arcHeight: 0.6 };
  private t = 0; private px = 0; private py = 0; private pz = 0;
  private gravity: number[] = [];
  private prevHook: World['externalStepHook'] = null;
  private tick = (w: World, dt: number): void => {
    this.prevHook?.(w, dt);
    if (!this.active) return;
    this.t += dt;
    const u = Math.min(1, this.t / Math.max(0.05, this.opts.duration));
    const e = smooth(u);
    const x = this.opts.dx * e, z = this.opts.dz * e, y = Math.sin(Math.PI * u) * this.opts.arcHeight;
    const ddx = x - this.px, ddy = y - this.py, ddz = z - this.pz;
    this.px = x; this.py = y; this.pz = z;
    for (const b of w.body.allBodies) {
      const p = b.translation();
      b.setTranslation({ x: p.x + ddx, y: p.y + ddy, z: p.z + ddz }, true);
      b.setLinvel({ x: 0, y: 0, z: 0 }, true);
      b.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
    if (u >= 1) this.finish();
  };

  start(world: World, opts: AirMoveOptions): boolean {
    if (this.active) return false;
    this.world = world; this.opts = opts; this.t = 0; this.px = 0; this.py = 0; this.pz = 0;
    const bodies = world.body.allBodies;
    this.gravity = bodies.map(b => b.gravityScale());
    for (const b of bodies) { b.setGravityScale(0, true); b.setLinvel({ x: 0, y: 0, z: 0 }, true); b.setAngvel({ x: 0, y: 0, z: 0 }, true); }
    this.prevHook = world.externalStepHook;
    world.externalStepHook = this.tick;
    this.active = true;
    return true;
  }

  private finish(): void {
    const w = this.world;
    if (!w) return;
    const bodies = w.body.allBodies;
    for (let i = 0; i < bodies.length; i++) {
      bodies[i]!.setGravityScale(this.gravity[i] ?? 1, true);
      bodies[i]!.setLinvel({ x: 0, y: 0, z: 0 }, true);
      bodies[i]!.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
    w.externalStepHook = this.prevHook ?? null;
    this.active = false;
    // 落地即“重置站姿到落点”（用户允许重置时自由决定朝向）：
    // 单纯 captureStandHome 仍会保留腾空期间失效的站立内部状态 → 1~2s 后前倾。
    // 复用 ReassembleRuntime 的干净站姿重锚：reset 到标准站姿 → 只平移到落点 → 重新捕获 home/抓地与控制器。
    const g = globalThis as unknown as { __SQC_HIDE_CHARACTER__?: unknown };
    void g;
    const land = new Float64Array(3); w.body.com(land);
    const lx = land[0]!, lz = land[2]!;
    w.reset();
    const c0 = new Float64Array(3); w.body.com(c0);
    const dx = lx - c0[0]!, dz = lz - c0[2]!;
    for (const rb of w.body.allBodies) { const p = rb.translation(); rb.setTranslation({ x: p.x + dx, y: p.y, z: p.z + dz }, true); rb.setLinvel({ x: 0, y: 0, z: 0 }, true); rb.setAngvel({ x: 0, y: 0, z: 0 }, true); }
    const ctl = w.controller as ControlModule | null;
    if (ctl && typeof (ctl as unknown as { resetToDefaultStand?: () => void }).resetToDefaultStand === 'function') ctl.resetToDefaultStand();
    else { w.switchPoseState('stand'); resetStandRighting(w); }
    supportCleanReset();
    resetRescueState();
    w.drive.captureRest();
    captureStandHome(w);
    w.drive.captureRest();
    for (const rb of w.body.allBodies) { rb.setLinvel({ x: 0, y: 0, z: 0 }, true); rb.setAngvel({ x: 0, y: 0, z: 0 }, true); }
    w.body.updateDofState();
  }

  cancel(): void {
    if (this.active) this.finish();
  }
}
