/** 脚体世界目标：只保存世界位姿，不写关节。 */
import type { World } from '../world';

export interface WorldPose {
  p: { x: number; y: number; z: number };
  q: { x: number; y: number; z: number; w: number };
}

const qMul = (a: { x: number; y: number; z: number; w: number }, b: { x: number; y: number; z: number; w: number }): { x: number; y: number; z: number; w: number } => ({
  x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
  y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
  z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
});

export class FootWorldTarget {
  readonly pose = new Map<'l' | 'r', WorldPose>();
  private captured = false;

  reset(): void {
    this.pose.clear();
    this.captured = false;
  }

  capture(w: World): void {
    if (this.captured) return;
    const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
    const biasL = Number(env.V3_FOOT_ROLL_BIAS_L ?? 0);
    for (const side of ['l', 'r'] as const) {
      const bi = w.body.indexByKey.get(`foot_${side}`);
      if (bi === undefined) continue;
      const rb = w.body.bodies[bi]!;
      const p = rb.translation();
      let q = rb.rotation() as { x: number; y: number; z: number; w: number };
      if (side === 'l' && biasL !== 0) {
        const s = Math.sin(biasL / 2);
        const c = Math.cos(biasL / 2);
        q = qMul(q, { x: s, y: 0, z: 0, w: c });
      }
      this.pose.set(side, { p: { x: p.x, y: p.y, z: p.z }, q: { x: q.x, y: q.y, z: q.z, w: q.w } });
    }
    this.captured = true;
  }
}
