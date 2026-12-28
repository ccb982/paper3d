import type { PatchGeomResult } from './PatchCompute';

/** 一个坐标从提交到挂入场景始终占用一个名额。切换档位时清空表，
 * 迟到的结果凭任务身份失效，不能取消后来同坐标的新任务。 */
export class CoarseDelivery {
  private readonly pending = new Map<number, { tier: boolean; deliver?: () => void }>();
  private tiers = 0;
  get fillCount(): number { return this.pending.size - this.tiers; }
  get tierCount(): number { return this.tiers; }
  get size(): number { return this.pending.size; }
  has(key: number): boolean { return this.pending.has(key); }

  submit(key: number, tier: boolean, compute: () => Promise<PatchGeomResult | null>,
    consume: (geometry: PatchGeomResult) => void): void {
    if (this.pending.has(key)) return;
    const job: { tier: boolean; deliver?: () => void } = { tier };
    this.pending.set(key, job);
    if (tier) this.tiers++;
    const fail = (error: unknown) => {
      if (this.pending.get(key) !== job) return;
      this.remove(key, tier);
      console.warn('[CoarseDelivery] 粗地形构建失败，保留原网格并等待重试', key, error);
    };
    try {
      compute().then(geometry => {
        if (this.pending.get(key) !== job) return;
        if (!geometry) { this.remove(key, tier); return; }
        job.deliver = () => consume(geometry);
      }, fail);
    } catch (error) { fail(error); }
  }

  /** 补缺优先，换档只利用剩余预算。 */
  flushOne(): boolean {
    for (const tier of [false, true]) {
      for (const [key, job] of this.pending) {
        if (job.tier !== tier || !job.deliver) continue;
        this.remove(key, tier);
        job.deliver();
        return true;
      }
    }
    return false;
  }

  private remove(key: number, tier: boolean): void {
    this.pending.delete(key);
    if (tier) this.tiers--;
  }

  clear(): void {
    this.pending.clear();
    this.tiers = 0;
  }
}
