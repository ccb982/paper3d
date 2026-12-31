import { ChunkTerrain } from '../src/core/terrain/terrainChunks';
import { planRoute } from '../src/core/movement/routePlanner';
const S = 1 / 3;
const t = new ChunkTerrain({ seed: 3009, worldScale: S });
const fp = (n: number) => +n.toFixed(3);
console.log('DIMS', { scale: t.worldScale, cell: fp(t.cell), chunk: fp(t.chunkSize), water: t.waterLevel, step: t.stepHeight });
for (const [bx, bz, name] of [[0, 0, 'origin'], [11 / 3, 0, 'ridge'], [21 / 3, 12 / 3, 'plateau'], [-9 / 3, 11 / 3, 'rock'], [17 / 3, -10 / 3, 'dip']] as const) {
  const q = t.tileAt(bx, bz); console.log('TILE', name, q.def.key, 'h=' + fp(q.height), 'kind=' + q.def.kind, 'chunk=' + q.chunkX + ',' + q.chunkZ);
}
for (const [sx, sz, gx, gz, name] of [[0, 0, 0, 0, 'flat'], [0, 0, 8, 0, 'ridgeJump'], [0, 0, -6, 0, 'flatDash'], [0, 0, 21 / 3, 12 / 3, 'plateau']] as const) {
  const r = planRoute(t, { x: sx, z: sz }, { x: gx, z: gz });
  console.log('ROUTE', name, r.actions.map(a => `${a.kind}:${fp(a.distance)}m(y${fp(a.to.y)})`).join(' | '), 'db=' + r.directBlocked);
}
console.log('CHUNKS', t.chunksAround(0, 0, 1).map(c => `${c.cx},${c.cz}`).join(' '), 'boundsX', fp(-t.chunkSize), fp(2 * t.chunkSize));
