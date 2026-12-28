import * as THREE from 'three';
import { BLOCK_SIZE, BLOCKS_PER_SIDE, CHUNK_SIZE, type ChunkData } from './ChunkGenerator';
import { POS_Y_OFF } from './FaceBuild';
import { chunkKeyOf, type RasterMap } from './RasterMap';
import { tileById } from './Tiles';

/** 可见区的过渡网格。只在粗、细两种网格均未挂入场景时使用。
 * 直接读已生成的区块高度和地块颜色，每个缺块一次实例化绘制。无地形生成、
 * 物理、装饰或存档副作用，正式网格接管的同一帧回收。 */
export class TerrainCoverage {
  private readonly missing = new Map<number, THREE.InstancedMesh>();
  private readonly column = new THREE.BoxGeometry(BLOCK_SIZE, 1, BLOCK_SIZE);
  private readonly material = new THREE.MeshBasicMaterial({ vertexColors: true });
  private readonly transform = new THREE.Matrix4();
  private readonly color = new THREE.Color();
  private readonly needed = new Set<number>();

  constructor() {
    const normals = this.column.getAttribute('normal');
    const shades = new Float32Array(normals.count * 3);
    for (let i = 0; i < normals.count; i++) {
      shades.fill(normals.getY(i) > 0 ? 1 : normals.getX(i) ? .58 : .74, i * 3, i * 3 + 3);
    }
    this.column.setAttribute('color', new THREE.BufferAttribute(shades, 3));
  }

  get size(): number { return this.missing.size; }

  sync(scene: THREE.Scene, raster: RasterMap, cx: number, cz: number, radius: number,
    fine: ReadonlyMap<number, THREE.Object3D>, coarse: ReadonlyMap<number, THREE.Object3D>,
    voidKeys: ReadonlySet<number>): void {
    this.needed.clear();
    for (let j = -radius; j <= radius; j++) for (let i = -radius; i <= radius; i++) {
      const x = cx + i, z = cz + j, key = chunkKeyOf(x, z);
      const a = fine.get(key), b = coarse.get(key);
      if (voidKeys.has(key) || (a?.parent && a.visible) || (b?.parent && b.visible)) continue;
      this.needed.add(key);
      if (this.missing.has(key)) continue;
      const data = raster.getChunkData(x, z);
      if (!data) continue;
      const mesh = this.create(data);
      this.missing.set(key, mesh);
      scene.add(mesh);
    }
    for (const [key, mesh] of this.missing) if (!this.needed.has(key)) {
      mesh.removeFromParent();
      mesh.dispose();
      this.missing.delete(key);
    }
  }

  private create(data: ChunkData): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(this.column, this.material, data.blockTypes.length);
    mesh.position.set(data.chunkX * CHUNK_SIZE, 0, data.chunkZ * CHUNK_SIZE);
    for (let i = 0; i < data.blockTypes.length; i++) {
      const x = i % BLOCKS_PER_SIDE * BLOCK_SIZE;
      const z = Math.floor(i / BLOCKS_PER_SIDE) * BLOCK_SIZE;
      const top = data.heights[z * CHUNK_SIZE + x];
      this.transform.makeScale(1, top - POS_Y_OFF, 1);
      this.transform.setPosition(x + BLOCK_SIZE / 2, (top + POS_Y_OFF) / 2, z + BLOCK_SIZE / 2);
      mesh.setMatrixAt(i, this.transform);
      mesh.setColorAt(i, this.color.setHex(tileById(data.blockTypes[i]).packedRgb));
    }
    mesh.computeBoundingSphere();
    return mesh;
  }

  clear(): void {
    for (const mesh of this.missing.values()) {
      mesh.removeFromParent();
      mesh.dispose();
    }
    this.missing.clear();
    this.needed.clear();
  }

  dispose(): void {
    this.clear();
    this.column.dispose();
    this.material.dispose();
  }
}
