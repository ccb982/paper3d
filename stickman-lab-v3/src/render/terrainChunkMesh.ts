import * as THREE from 'three';
import type { ChunkTerrain, CoarseChunk } from '../core/terrain/terrainChunks';
import { BLOCK_SIZE, BLOCKS_PER_SIDE } from '../core/terrain/tileDefs';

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
      const def = terrain.tileAt(tx * BLOCK_SIZE + 1, tz * BLOCK_SIZE + 1).def;
      const h = chunk.heights[idx]!;
      const x0 = tx * BLOCK_SIZE, x1 = x0 + BLOCK_SIZE;
      const z0 = tz * BLOCK_SIZE, z1 = z0 + BLOCK_SIZE;
      const rgb = terrain.tileColor(def, chunk.group, tx, tz);
      const [tr, tg, tb] = lin(rgb[0], rgb[1], rgb[2]);
      // 顶面（法线 +Y）
      put(x0, h, z0, tr, tg, tb); put(x0, h, z1, tr, tg, tb); put(x1, h, z1, tr, tg, tb);
      put(x0, h, z0, tr, tg, tb); put(x1, h, z1, tr, tg, tb); put(x1, h, z0, tr, tg, tb);

      // 四邻地块（跨 chunk 也从同一地形数据取，保证侧壁无缝）
      const nX0 = terrain.tileAt(x0 - 1, z0 + 1).height;
      const nX1 = terrain.tileAt(x1 + 1, z0 + 1).height;
      const nZ0 = terrain.tileAt(x0 + 1, z0 - 1).height;
      const nZ1 = terrain.tileAt(x0 + 1, z1 + 1).height;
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
