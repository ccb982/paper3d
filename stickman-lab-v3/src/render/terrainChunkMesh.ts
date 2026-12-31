import * as THREE from 'three';
import type { ChunkTerrain, CoarseChunk } from '../core/terrain/terrainChunks';
import { BLOCK_SIZE, BLOCKS_PER_SIDE, TILES } from '../core/terrain/tileDefs';
import { WATER_LEVEL } from '../core/terrain/chunkPresets';

export interface ChunkMeshResult {
  mesh: THREE.Mesh;
  verts: number;
  tris: number;
  minY: number;
  maxY: number;
}

/** 粗块几何：纯色顶点色 + 硬边顶面 + 比邻块高时的外露侧壁（不细分、无贴图）。 */
export function buildChunkMesh(terrain: ChunkTerrain, chunk: CoarseChunk, material: THREE.Material): ChunkMeshResult {
  const pos: number[] = [];
  const col: number[] = [];
  const color = new THREE.Color();
  let minY = Infinity, maxY = -Infinity;
  const put = (x: number, y: number, z: number, r: number, g: number, b: number): void => {
    pos.push(x, y, z); col.push(r, g, b);
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  };
  const lin = (r: number, g: number, b: number): [number, number, number] => {
    color.setHex(((Math.max(0, Math.min(255, r)) | 0) << 16) | ((Math.max(0, Math.min(255, g)) | 0) << 8) | (Math.max(0, Math.min(255, b)) | 0));
    return [color.r, color.g, color.b];
  };

  for (let lz = 0; lz < BLOCKS_PER_SIDE; lz++) {
    for (let lx = 0; lx < BLOCKS_PER_SIDE; lx++) {
      const idx = lz * BLOCKS_PER_SIDE + lx;
      const tx = chunk.cx * BLOCKS_PER_SIDE + lx;
      const tz = chunk.cz * BLOCKS_PER_SIDE + lz;
      const cell = terrain.cell;
      const def = terrain.tileAt(tx * cell + cell * 0.5, tz * cell + cell * 0.5).def;
      const h = chunk.heights[idx]!;
      const x0 = tx * cell, x1 = x0 + cell;
      const z0 = tz * cell, z1 = z0 + cell;
      const rgb = terrain.tileColor(def, chunk.group, tx, tz);
      const [tr, tg, tb] = lin(rgb[0], rgb[1], rgb[2]);
      // 顶面（法线 +Y）
      put(x0, h, z0, tr, tg, tb); put(x0, h, z1, tr, tg, tb); put(x1, h, z1, tr, tg, tb);
      put(x0, h, z0, tr, tg, tb); put(x1, h, z1, tr, tg, tb); put(x1, h, z0, tr, tg, tb);

      // 四邻地块（跨 chunk 也从同一地形数据取，保证侧壁无缝）
      const eps = cell * 0.25;
      const nX0 = terrain.tileAt(x0 - eps, z0 + cell * 0.5).height;
      const nX1 = terrain.tileAt(x1 + eps, z0 + cell * 0.5).height;
      const nZ0 = terrain.tileAt(x0 + cell * 0.5, z0 - eps).height;
      const nZ1 = terrain.tileAt(x0 + cell * 0.5, z1 + eps).height;
      // -Z 面（z=z0）：外法线 -Z；顺序 A(x0,nh,z0) B(x0,h,z0) C(x1,h,z0) D(x1,nh,z0)
      if (h > nZ0 + 0.005) {
        const t = lin(rgb[0] * 0.8, rgb[1] * 0.8, rgb[2] * 0.8), b = lin(rgb[0] * 0.5, rgb[1] * 0.5, rgb[2] * 0.5);
        put(x0, nZ0, z0, b[0], b[1], b[2]); put(x0, h, z0, t[0], t[1], t[2]); put(x1, h, z0, t[0], t[1], t[2]);
        put(x0, nZ0, z0, b[0], b[1], b[2]); put(x1, h, z0, t[0], t[1], t[2]); put(x1, nZ0, z0, b[0], b[1], b[2]);
      }
      // +Z 面（z=z1）
      if (h > nZ1 + 0.005) {
        const t = lin(rgb[0] * 0.86, rgb[1] * 0.86, rgb[2] * 0.86), b = lin(rgb[0] * 0.56, rgb[1] * 0.56, rgb[2] * 0.56);
        put(x0, nZ1, z1, b[0], b[1], b[2]); put(x1, nZ1, z1, b[0], b[1], b[2]); put(x1, h, z1, t[0], t[1], t[2]);
        put(x0, nZ1, z1, b[0], b[1], b[2]); put(x1, h, z1, t[0], t[1], t[2]); put(x0, h, z1, t[0], t[1], t[2]);
      }
      // -X 面（x=x0）
      if (h > nX0 + 0.005) {
        const t = lin(rgb[0] * 0.72, rgb[1] * 0.72, rgb[2] * 0.72), b = lin(rgb[0] * 0.45, rgb[1] * 0.45, rgb[2] * 0.45);
        put(x0, nX0, z0, b[0], b[1], b[2]); put(x0, nX0, z1, b[0], b[1], b[2]); put(x0, h, z1, t[0], t[1], t[2]);
        put(x0, nX0, z0, b[0], b[1], b[2]); put(x0, h, z1, t[0], t[1], t[2]); put(x0, h, z0, t[0], t[1], t[2]);
      }
      // +X 面（x=x1）
      if (h > nX1 + 0.005) {
        const t = lin(rgb[0] * 0.78, rgb[1] * 0.78, rgb[2] * 0.78), b = lin(rgb[0] * 0.48, rgb[1] * 0.48, rgb[2] * 0.48);
        put(x1, nX1, z1, b[0], b[1], b[2]); put(x1, nX1, z0, b[0], b[1], b[2]); put(x1, h, z0, t[0], t[1], t[2]);
        put(x1, nX1, z1, b[0], b[1], b[2]); put(x1, h, z0, t[0], t[1], t[2]); put(x1, h, z1, t[0], t[1], t[2]);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, material);
  mesh.name = `chunk-mesh:${chunk.cx},${chunk.cz}`;
  return { mesh, verts: pos.length / 3, tris: pos.length / 9, minY, maxY };
}

/** 全局水平面（y=0）：所有顶面低于水平面的地块（湖盆/坑原/大峡谷）都被同一水面覆盖。 */
export function buildChunkWater(terrain: ChunkTerrain, chunk: CoarseChunk): THREE.BufferGeometry | null {
  const pos: number[] = [];
  for (let lz = 0; lz < BLOCKS_PER_SIDE; lz++) {
    for (let lx = 0; lx < BLOCKS_PER_SIDE; lx++) {
      const idx = lz * BLOCKS_PER_SIDE + lx;
      if (chunk.heights[idx]! >= terrain.waterLevel - 0.02 * terrain.worldScale) continue;
      // 只给液体地块盖水平面（湖盆/峡谷底/水洼）；普通低洼干地不变成满屏浅水。
      if (TILES[chunk.blockTypes[idx]!]?.key !== 'water') continue;
      const tx = chunk.cx * BLOCKS_PER_SIDE + lx, tz = chunk.cz * BLOCKS_PER_SIDE + lz;
      const cell = terrain.cell;
      const x0 = tx * cell, x1 = x0 + cell, z0 = tz * cell, z1 = z0 + cell;
      const y = terrain.waterLevel;
      pos.push(x0, y, z0, x1, y, z1, x0, y, z1, x0, y, z0, x1, y, z0, x1, y, z1);
    }
  }
  if (!pos.length) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  void terrain;
  return geo;
}
