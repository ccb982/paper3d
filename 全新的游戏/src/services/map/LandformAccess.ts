import { landformForChunk, REGION_CHUNKS } from './WorldLandforms';

/** 从区域外环沿双向台阶洪泛。只取静态高度，不加载周围区块，不含战斗期地形改动。
 * 仅在布点、降落时查询，每个活动区域缓存一张 3600 字节的连通表。 */
const masks = new Map<string, Uint8Array>();
export function connectedLandform(seed: number, bx: number, bz: number, side: number): boolean {
  const span = REGION_CHUNKS * side;
  const rx = Math.floor(bx / span), rz = Math.floor(bz / span);
  const x0 = rx * span, z0 = rz * span;
  const key = [seed, side, rx, rz].join('/');
  let seen = masks.get(key);
  if (!seen) {
    const region = landformForChunk(seed, rx * REGION_CHUNKS, rz * REGION_CHUNKS, side);
    if (!region) return true;
    const n = span * span;
    const heights = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      heights[i] = region.sample(x0 + i % span, z0 + Math.floor(i / span)).height;
    }
    seen = new Uint8Array(n);
    const queue = new Uint16Array(n);
    let head = 0, tail = 1;
    seen[0] = 1;
    const visit = (from: number, to: number) => {
      if (seen![to] || Math.abs(heights[from] - heights[to]) > .5) return;
      seen![to] = 1;
      queue[tail++] = to;
    };
    while (head < tail) {
      const i = queue[head++];
      if (i % span > 0) visit(i, i - 1);
      if (i % span < span - 1) visit(i, i + 1);
      if (i >= span) visit(i, i - span);
      if (i + span < n) visit(i, i + span);
    }
    if (masks.size >= 64) masks.delete(masks.keys().next().value!);
    masks.set(key, seen);
  }
  return seen[(bz - z0) * span + bx - x0] !== 0;
}
