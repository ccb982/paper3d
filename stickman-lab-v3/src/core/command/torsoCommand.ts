import type { World } from '../world';
import { baseAngFor } from '../servo/baseTable';

export interface TorsoTaskResult {
  pitch: number;
  roll: number;
  targets: Map<number, number>;
  kp: number;
  kd: number;
}

export interface TorsoTaskOptions {
  /** 期望胸腔前倾角（rad，正=朝站姿法向前倾）；默认 0=竖直 */
  pitch?: number;
  /** 期望侧倾角（rad） */
  roll?: number;
  fwdX?: number;
  fwdZ?: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/**
 * 上身/躯干任务命令层：只生成脊柱1-3的 PD 目标，不写执行器、不接管手臂/头颈。
 * 目标：让胸腔上方向量回到世界竖直；误差按各脊柱关节世界轴投影分配到关节目标。
 */
export class TorsoCommand {
  step(w: World, opts: TorsoTaskOptions = {}): TorsoTaskResult {
    const body = w.body;
    const chestIdx = body.indexByKey.get('spine4') ?? body.indexByKey.get('spine3');
    let upx = 0, upy = 1, upz = 0;
    if (chestIdx !== undefined) {
      const q = body.bodies[chestIdx]!.rotation();
      const n = Math.hypot(q.x, q.y, q.z, q.w) || 1;
      const qx = q.x / n, qy = q.y / n, qz = q.z / n, qw = q.w / n;
      upx = 2 * (qx * qy - qw * qz);
      upy = 1 - 2 * (qx * qx + qz * qz);
      upz = 2 * (qw * qx + qy * qz);
      const un = Math.hypot(upx, upy, upz) || 1;
      upx /= un; upy /= un; upz /= un;
    }
    const wantPitch = opts.pitch ?? 0;
    const wantRoll = opts.roll ?? 0;
    const fx = opts.fwdX ?? 1, fz = opts.fwdZ ?? 0;
    const lx = -fz, lz = fx;
    const sp = Math.sin(wantPitch), cp = Math.cos(wantPitch);
    const sr = Math.sin(wantRoll), cr = Math.cos(wantRoll);
    // desired up: 竖直 + 站姿法向前倾 pitch + 侧倾 roll
    let dx = fx * sp * cr + lx * sr;
    let dy = cp * cr;
    let dz = fz * sp * cr + lz * sr;
    const dn = Math.hypot(dx, dy, dz) || 1; dx /= dn; dy /= dn; dz /= dn;
    // rotation vector taking current up to desired up: cross(upCur, upDesired)
    const rx = upy * dz - upz * dy;
    const ry = upz * dx - upx * dz;
    const rz = upx * dy - upy * dx;
    // pitch/roll diagnostics relative world axes
    const pitch = Math.atan2(upx, Math.max(1e-6, upy));
    const roll = Math.atan2(upz, Math.max(1e-6, upy));
    const weights = [0.45, 0.25, 0.30] as const;
    const targets = new Map<number, number>();
    const kp = 240, kd = 14;
    for (let j = 0; j < 3; j++) {
      const nm = `spine${j + 1}`;
      for (const ax of [0, 1, 2] as const) {
        const i = body.dofByName(nm, ax);
        if (i < 0) continue;
        const d = body.dofs[i]!;
        const u = d.axisWorld;
        const corr = clamp((rx * u[0]! + ry * u[1]! + rz * u[2]!) * weights[j]!, -0.45, 0.45);
        const base = baseAngFor('stand', nm, ax);
        const target = (base !== undefined && Number.isFinite(base) ? base : d.angle) + corr;
        targets.set(i, target);
      }
    }
    (globalThis as { __SQC_TORSO_TASK?: unknown }).__SQC_TORSO_TASK = {
      t: +w.clock.toFixed(3), pitch: +pitch.toFixed(3), roll: +roll.toFixed(3),
      wantPitch: +wantPitch.toFixed(3), wantRoll: +wantRoll.toFixed(3),
      up: [+upx.toFixed(3), +upy.toFixed(3), +upz.toFixed(3)],
      err: [+rx.toFixed(3), +ry.toFixed(3), +rz.toFixed(3)],
    };
    return { pitch, roll, targets, kp, kd };
  }
}
