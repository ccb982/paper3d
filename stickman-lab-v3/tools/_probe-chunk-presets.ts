import { ChunkTerrain, CHUNK_PRESETS, presetForChunk } from '../src/core/terrain/terrainChunks';
const fp = (n: number) => +n.toFixed(2);
for (const seed of [3009, 1, 42, 12345, 2026]) {
  const t = new ChunkTerrain({ seed });
  const list = t.chunksAround(0, 0, 2).map(c => t.chunkAt(c.cx, c.cz));
  const near = t.chunksAround(0, 0, 1).map(c => t.chunkAt(c.cx, c.cz));
  const counts: Record<string, number> = {};
  for (const ch of list) counts[ch.presetLabel] = (counts[ch.presetLabel] ?? 0) + 1;
  let borderBad = 0, high = 0, low = 0, minH = 1e9, maxH = -1e9;
  for (const ch of list) for (let lz = 0; lz < 15; lz++) for (let lx = 0; lx < 15; lx++) {
    const h = ch.heights[lz * 15 + lx]!;
    if ((lx === 0 || lx === 14 || lz === 0 || lz === 14) && Math.abs(h) > 1e-6) borderBad++;
    if (lx > 0 && lx < 14 && lz > 0 && lz < 14) { if (h > 0.5) high++; if (h < -0.5) low++; minH = Math.min(minH, h); maxH = Math.max(maxH, h); }
  }
  console.log('SEED', seed, 'near', near.map(c => `${c.cx},${c.cz}:${c.presetKey}`).join(' '), '| 5x5 types', Object.keys(counts).length, JSON.stringify(counts), 'borderBad', borderBad, 'highTiles', high, 'lowTiles', low, `range[${fp(minH)},${fp(maxH)}]`);
  // preset variety and definition check
  const defs = CHUNK_PRESETS.length;
  const ok = Object.keys(counts).length >= 6 && borderBad === 0 && high > 0;
  console.log(seed === 3009 ? 'DETAIL3009' : '', seed === 3009 ? list.map(c => `${c.cx},${c.cz} ${c.presetKey}/${c.groupKey} h[${fp(Math.min(...c.heights))},${fp(Math.max(...c.heights))}]`).join(' | ') : '');
  if (!ok) console.log('WARN variety insufficient', { seed, types: Object.keys(counts).length, defs });
}
// determinism + adjacency dedup check
const a = new ChunkTerrain({ seed: 777 }), b = new ChunkTerrain({ seed: 777 });
const same = a.chunksAround(0, 0, 2).every(c => { const x = a.chunkAt(c.cx, c.cz), y = b.chunkAt(c.cx, c.cz); return x.presetKey === y.presetKey && x.heights.every((v, i) => v === y.heights[i]); });
let sameAdj = 0, totalAdj = 0;
for (let cz = -3; cz <= 3; cz++) for (let cx = -3; cx <= 3; cx++) {
  const p = presetForChunk(777, cx, cz);
  if (cx < 3) { totalAdj++; if (p.key === presetForChunk(777, cx + 1, cz).key) sameAdj++; }
  if (cz < 3) { totalAdj++; if (p.key === presetForChunk(777, cx, cz + 1).key) sameAdj++; }
}
console.log('DETERMINISTIC', same, 'ADJ_SAME', `${sameAdj}/${totalAdj}`);
