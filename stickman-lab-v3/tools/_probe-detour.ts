import { ChunkTerrain } from '../src/core/terrain/terrainChunks';
import { TILES } from '../src/core/terrain/tileDefs';
import { planRoute } from '../src/core/movement/routePlanner';
const t = new ChunkTerrain({ seed: 3009 });
let best: any = null;
for (const cc of t.chunksAround(0, 0, 1)) {
  const ch = t.chunkAt(cc.cx, cc.cz);
  if (ch.presetKey === 'plain') continue;
  for (let lz = 1; lz <= 13; lz++) for (let lx = 1; lx <= 13; lx++) {
    const i = lz * 15 + lx; const h = ch.heights[i]!; const def = TILES[ch.blockTypes[i]!];
    if (!def || !def.walkable || h < -0.5 || h > 0.5) continue;
    const x = cc.cx * 60 + lx * 4 + 2, z = cc.cz * 60 + lz * 4 + 2; const d = Math.hypot(x, z);
    if (d < 12) continue; const score = d + (ch.presetKey === 'corridor' ? -8 : 0);
    if (!best || score < best.score) best = { x, z, score, preset: ch.presetKey, h, key: def.key, lx, lz, cc };
  }
}
console.log('TARGET', best);
const r = planRoute(t, { x: 0, z: 0 }, { x: best.x, z: best.z }, { jumpAllowed: false });
console.log('ROUTE', { det: r.detour, actions: r.actions.map(a => ({ k: a.kind, d: +a.distance.toFixed(1), to: [a.to.x, a.to.y, a.to.z], blocked: t.segmentBlocked(a.from, a.to).blocked })) });
for (const k of ['corridor', 'highland', 'pitfield', 'ridge']) {
  // find ground/low border target in nearest chunk of type k
  let hit: any = null;
  for (const cc of t.chunksAround(0, 0, 1)) {
    const ch = t.chunkAt(cc.cx, cc.cz); if (ch.presetKey !== k) continue;
    // choose interior tile with low abs h near center
    for (let lz = 1; lz <= 13 && !hit; lz++) for (let lx = 1; lx <= 13 && !hit; lx++) {
      const h = ch.heights[lz * 15 + lx]!;
      if (Math.abs(h) <= 0.5) hit = { x: cc.cx * 60 + lx * 4 + 2, z: cc.cz * 60 + lz * 4 + 2, h };
    }
  }
  if (hit) { const rr = planRoute(t, { x: 0, z: 0 }, { x: hit.x, z: hit.z }, { jumpAllowed: false }); console.log('TYPE', k, hit, 'actions', rr.actions.length, 'det', rr.detour, 'blockedSegs', rr.actions.filter(a => t.segmentBlocked(a.from, a.to).blocked).length); }
}
