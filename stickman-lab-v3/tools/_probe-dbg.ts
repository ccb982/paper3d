import { ChunkTerrain } from '../src/core/terrain/terrainChunks';
import { TILES_BY_KEY } from '../src/core/terrain/tileDefs';
const t = new ChunkTerrain({ seed: 3009 });
for (const k of ['0,-1', '-1,0', '-1,-1', '0,0']) {
  const [cx, cz] = k.split(',').map(Number); const ch = t.chunkAt(cx!, cz!);
  let low = 0, walk = 0, ex: any[] = [];
  for (let lz = 1; lz <= 13; lz++) for (let lx = 1; lx <= 13; lx++) {
    const i = lz * 15 + lx; const h = ch.heights[i]!;
    if (h >= -0.5 && h <= 0.5) { low++; const def = TILES_BY_KEY[ch.blockTypes[i]!]; if (def?.walkable) walk++; if (ex.length < 2) ex.push({ lx, lz, h, id: ch.blockTypes[i], key: def?.key, walk: def?.walkable }); }
  }
  console.log(k, ch.presetKey, 'low', low, 'walk', walk, ex);
}
