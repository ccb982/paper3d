import * as THREE from 'three';
import { ChunkTerrain } from '../core/terrain/terrainChunks';
import type { ChunkPresetKey } from '../core/terrain/chunkPresets';
import { BLOCK_SIZE, BLOCKS_PER_SIDE, CHUNK_SIZE, TILES_PER_CHUNK } from '../core/terrain/tileDefs';
import { buildChunkMesh } from './terrainChunkMesh';

export interface ChunkViewInfo {
  cx: number; cz: number; groupKey: string; groupLabel: string; presetKey: ChunkPresetKey; presetLabel: string;
  verts: number; tris: number; minY: number; maxY: number;
}
interface ChunkEntry { cx: number; cz: number; group: THREE.Group; info: ChunkViewInfo; }
export interface ChunkSceneStats {
  center: [number, number];
  radius: number;
  loaded: number;
  cachedData: number;
  totalVerts: number;
  totalTris: number;
  chunks: Array<{ cx: number; cz: number; key: string; groupKey: string; groupLabel: string; presetKey: string; presetLabel: string; verts: number; tris: number; minY: number; maxY: number }>;
}

const PRESET_COLOR: Record<string, string> = {
  plain: '#9ca3af', highland: '#fb923c', ridge: '#f87171', lake: '#38bdf8', ruins: '#c084fc',
  pitfield: '#a3e635', corridor: '#facc15', crags: '#e879f9', terrace: '#34d399',
};

/** 粗地块场景管理器：60m chunk 流式加载/卸载 + 硬边网格 + chunk 类型地标 + 组调色。 */
export class ChunkTerrainView {
  readonly terrain: ChunkTerrain;
  readonly group = new THREE.Group();
  readonly radius: number;
  readonly material: THREE.MeshLambertMaterial;
  readonly chunks = new Map<string, ChunkEntry>();
  readonly landmarks = new THREE.Group();
  private centerCx = NaN;
  private centerCz = NaN;
  private overviewMode = false;
  private readonly outlineMat = new THREE.LineBasicMaterial({ color: 0x1e3a5f, transparent: true, opacity: 0.5, depthWrite: false });

  constructor(terrain: ChunkTerrain, opts: { radius?: number } = {}) {
    this.terrain = terrain;
    this.radius = opts.radius ?? 1;
    this.group.name = 'terrain-chunk-module';
    this.material = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.material.name = 'coarse-tile-lambert';
    const hemi = new THREE.HemisphereLight(0xffffff, 0x667085, 1.3);
    const sun = new THREE.DirectionalLight(0xfff3dc, 1.7); sun.position.set(-24, 36, 16);
    const fill = new THREE.DirectionalLight(0xbfd8ff, 0.55); fill.position.set(22, 14, -18);
    this.landmarks.name = 'chunk-preset-landmarks';
    this.group.add(hemi, sun, fill, this.landmarks);
  }

  /** 跟随角色世界坐标更新流式 chunk（只在跨 chunk 时增删）。 */
  update(x: number, z: number): void {
    const { cx, cz } = this.terrain.chunkCoordAt(x, z);
    this.setCenterChunk(cx, cz);
  }

  setCenterChunk(cx: number, cz: number): void {
    if (cx === this.centerCx && cz === this.centerCz) return;
    this.centerCx = cx; this.centerCz = cz;
    const want = new Map<string, { cx: number; cz: number }>();
    for (const c of this.terrain.chunksAround(cx * CHUNK_SIZE, cz * CHUNK_SIZE, this.radius)) want.set(`${c.cx},${c.cz}`, c);
    for (const [key, entry] of [...this.chunks.entries()]) {
      if (!want.has(key)) {
        this.group.remove(entry.group);
        entry.group.traverse((o) => {
          if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) o.geometry.dispose();
        });
        this.chunks.delete(key);
      }
    }
    for (const [key, c] of want) if (!this.chunks.has(key)) this.loadChunk(c.cx, c.cz);
    this.rebuildLandmarks();
  }

  private loadChunk(cx: number, cz: number): void {
    const chunk = this.terrain.chunkAt(cx, cz);
    const built = buildChunkMesh(this.terrain, chunk, this.material);
    const g = new THREE.Group();
    g.name = `chunk:${cx},${cz}`;
    g.userData = { cx, cz, groupKey: chunk.groupKey, presetKey: chunk.presetKey, tiles: TILES_PER_CHUNK, blockSize: BLOCK_SIZE, chunkSize: CHUNK_SIZE };
    g.add(built.mesh, this.buildChunkOutline(cx, cz));
    this.group.add(g);
    this.chunks.set(`${cx},${cz}`, {
      cx, cz, group: g,
      info: {
        cx, cz, groupKey: chunk.groupKey, groupLabel: chunk.group.label,
        presetKey: chunk.presetKey, presetLabel: chunk.presetLabel,
        verts: built.verts, tris: built.tris, minY: built.minY, maxY: built.maxY,
      },
    });
  }

  /** 贴地 chunk 边框（沿 15×15 地块外沿采样，标出每 60m 一个粗块）。 */
  private buildChunkOutline(cx: number, cz: number): THREE.LineSegments {
    const pts: number[] = [];
    const x0 = cx * CHUNK_SIZE, z0 = cz * CHUNK_SIZE, x1 = x0 + CHUNK_SIZE, z1 = z0 + CHUNK_SIZE;
    const n = BLOCKS_PER_SIDE;
    const lift = 0.09;
    for (let i = 0; i < n; i++) {
      const s = i * BLOCK_SIZE, e = s + BLOCK_SIZE;
      pts.push(x0 + s, this.terrain.heightAt(x0 + s + 1, z0 + 1) + lift, z0, x0 + e, this.terrain.heightAt(x0 + e + 1, z0 + 1) + lift, z0);
      pts.push(x0 + s, this.terrain.heightAt(x0 + s + 1, z1 - 1) + lift, z1, x0 + e, this.terrain.heightAt(x0 + e + 1, z1 - 1) + lift, z1);
      pts.push(x0, this.terrain.heightAt(x0 + 1, z0 + s + 1) + lift, z0 + s, x0, this.terrain.heightAt(x0 + 1, z0 + e + 1) + lift, z0 + e);
      pts.push(x1, this.terrain.heightAt(x1 - 1, z1 - s - 1) + lift, z1 - s, x1, this.terrain.heightAt(x1 - 1, z1 - e - 1) + lift, z1 - e);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const line = new THREE.LineSegments(geo, this.outlineMat);
    line.name = `chunk-outline:${cx},${cz}`;
    line.renderOrder = 3;
    return line;
  }

  /** 每个非平原 chunk 中心悬浮一个“类型 + 最高点”标签，直接看出各种地形 chunk。 */
  private rebuildLandmarks(): void {
    for (const o of [...this.landmarks.children]) {
      this.landmarks.remove(o);
      if (o instanceof THREE.Sprite) { o.material.map?.dispose(); o.material.dispose(); }
    }
    for (const e of this.chunks.values()) {
      const info = e.info;
      const cv = document.createElement('canvas');
      cv.width = 300; cv.height = 84;
      const g2 = cv.getContext('2d')!;
      g2.fillStyle = 'rgba(15,23,42,0.86)';
      g2.beginPath(); g2.roundRect(5, 8, 290, 68, 16); g2.fill();
      g2.strokeStyle = PRESET_COLOR[info.presetKey] ?? '#ffffff';
      g2.lineWidth = 5; g2.stroke();
      g2.fillStyle = '#f8fafc'; g2.textAlign = 'center'; g2.textBaseline = 'middle';
      g2.font = 'bold 32px system-ui, "Segoe UI", sans-serif';
      const labelH = info.presetKey === 'lake' || info.presetKey === 'pitfield' ? info.minY : info.maxY;
      g2.fillText(`${info.presetLabel} ${labelH.toFixed(1)}m`, 150, 41);
      const tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace;
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }));
      const cxw = info.cx * CHUNK_SIZE + CHUNK_SIZE / 2, czw = info.cz * CHUNK_SIZE + CHUNK_SIZE / 2;
      sp.position.set(cxw, info.maxY + 2.4, czw);
      const sc = this.overviewMode ? 17 : 4.0;
      sp.scale.set(sc, sc * 0.28, 1);
      sp.renderOrder = 995;
      sp.userData.presetKey = info.presetKey;
      this.landmarks.add(sp);
    }
  }

  setOverviewMode(on: boolean): void {
    if (this.overviewMode === on) return;
    this.overviewMode = on;
    for (const o of this.landmarks.children) {
      if (o instanceof THREE.Sprite) {
        const sc = on ? 17 : 4.0;
        o.scale.set(sc, sc * 0.28, 1);
      }
    }
  }

  dispose(): void {
    for (const entry of this.chunks.values()) {
      entry.group.traverse((o) => {
        if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) o.geometry.dispose();
      });
    }
    this.chunks.clear();
    this.landmarks.traverse((o) => {
      if (o instanceof THREE.Sprite) { o.material.map?.dispose(); o.material.dispose(); }
      else if (o instanceof THREE.Line) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
    });
    for (const o of [...this.landmarks.children]) this.landmarks.remove(o);
    this.material.dispose();
    this.outlineMat.dispose();
    this.group.removeFromParent();
    for (const o of [...this.group.children]) this.group.remove(o);
  }

  stats(): ChunkSceneStats {
    const list = [...this.chunks.values()];
    return {
      center: [Number.isFinite(this.centerCx) ? this.centerCx : 0, Number.isFinite(this.centerCz) ? this.centerCz : 0],
      radius: this.radius,
      loaded: list.length,
      cachedData: this.terrain.cachedChunkCount(),
      totalVerts: list.reduce((s, e) => s + e.info.verts, 0),
      totalTris: list.reduce((s, e) => s + e.info.tris, 0),
      chunks: list.map(e => ({ ...e.info, key: `${e.cx},${e.cz}` })).sort((a, b) => a.cx - b.cx || a.cz - b.cz),
    };
  }
}

export function buildChunkTerrainView(terrain: ChunkTerrain, opts: { radius?: number } = {}): ChunkTerrainView {
  return new ChunkTerrainView(terrain, opts);
}
