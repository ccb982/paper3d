/** 和页面、物理探针相同的 mulberry32。每次创建独立的序列。 */
export function seededRandom(seed: number): () => number {
  let state = (seed * 100 + 1) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
