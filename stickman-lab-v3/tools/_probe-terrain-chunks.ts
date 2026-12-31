import { ChunkTerrain, CHUNK_SIZE, BLOCK_SIZE, BLOCKS_PER_SIDE } from '../src/core/terrain/terrainChunks';
import { planRoute } from '../src/core/movement/routePlanner';
const t = new ChunkTerrain({ seed: 3009 });
const fp = (n: number) => +n.toFixed(2);
console.log('CONST', { CHUNK_SIZE, BLOCK_SIZE, BLOCKS_PER_SIDE });
for (const [x, z] of [[0.2, 0.2], [3.8, 3.8], [11, 0], [21, 12], [-9, 11], [17, -10]] as const) {
  const q = t.tileAt(x, z);
  console.log('TILE', x, z, `tx=${q.tx} tz=${q.tz} chunk=(${q.chunkX},${q.chunkZ})`, `h=${fp(q.height)}`, q.def.key, q.def.label, q.def.kind, q.group.key);
}
for (const c of t.chunksAround(0, 0, 1)) {
  const ch = t.chunkAt(c.cx, c.cz);
  let mn = 1e9, mx = -1e9; for (const h of ch.heights) { mn = Math.min(mn, h); mx = Math.max(mx, h); }
  console.log('CHUNK', c.cx, c.cz, ch.groupKey, ch.group.label, `h[${fp(mn)},${fp(mx)}]`);
}
const d1 = t.chunkAt(0, 0), d2 = new ChunkTerrain({ seed: 3009 }).chunkAt(0, 0), d3 = new ChunkTerrain({ seed: 7 }).chunkAt(0, 0);
console.log('DETERMINISTIC', d1.heights.every((v, i) => v === d2.heights[i]) && d1.groupKey === d2.groupKey, !d3.heights.every((v, i) => v === d1.heights[i]) || d3.groupKey !== d1.groupKey);
console.log('LOS', t.lineOfSight({ x: 0, y: 1.55, z: 0 }, { x: 24, y: 1.1, z: 0 }));
const fmt = (r: ReturnType<typeof planRoute>) => JSON.stringify({
  db: r.directBlocked, det: r.detour, oj: r.usedJump, od: r.usedDash, occ: r.occluded,
  a: r.actions.map(a => ({ k: a.kind, d: fp(a.distance), sq: a.squats ?? 0, ft: a.followTerrain ?? false, from: [fp(a.from.x), fp(a.from.y), fp(a.from.z)], to: [fp(a.to.x), fp(a.to.y), fp(a.to.z)], blocked: t.segmentBlocked(a.from, a.to).blocked })),
});
for (const [name, sx, sz, gx, gz, opts] of [
  ['0->ridgeTop(11,0)', 0, 0, 11, 0, {}],
  ['0->24,0 jump', 0, 0, 24, 0, {}],
  ['0->24,0 noJump', 0, 0, 24, 0, { jumpAllowed: false }],
  ['0->plateau(21,12)', 0, 0, 21, 12, {}],
  ['0->plateau noJump', 0, 0, 21, 12, { jumpAllowed: false }],
  ['0->-40,0', 0, 0, -40, 0, {}],
  ['0->0,20', 0, 0, 0, 20, {}],
] as const) {
  console.log('ROUTE', name, fmt(planRoute(t, { x: sx, z: sz }, { x: gx, z: gz }, opts as never)));
}
console.log('STATS', { cached: t.cachedChunkCount(), around9: t.chunksAround(0, 0, 1).length, tiles: 9 * 225 });
