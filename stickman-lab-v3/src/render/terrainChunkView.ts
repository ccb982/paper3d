import * as THREE from 'three';
import { ChunkTerrain } from '../core/terrain/terrainChunks';
import type { ChunkPresetKey } from '../core/terrain/chunkPresets';
import { BLOCKS_PER_SIDE, TILES_PER_CHUNK } from '../core/terrain/tileDefs';
import { buildChunkMesh, buildChunkWater } from './terrainChunkMesh';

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
  plain: '#9ca3af', highland: '#fb923c', peak: '#f97316', canyon: '#22d3ee', ridge: '#f87171',
  lake: '#38bdf8', ruins: '#c084fc', pitfield: '#a3e635', corridor: '#facc15', crags: '#e879f9', terrace: '#34d399',
};

/** 粗地块场景管理器：60m chunk 流式加载/卸载 + 硬边网格 + chunk 类型地标 + 组调色。 */
export class ChunkTerrainView {
  readonly terrain: ChunkTerrain;
  readonly group = new THREE.Group();
  readonly radius: number;
  readonly material: THREE.MeshLambertMaterial;
  readonly waterMat: THREE.MeshBasicMaterial;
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
    this.waterMat = new THREE.MeshBasicMaterial({ color: 0x2b90c8, transparent: true, opacity: 0.56, depthWrite: false, side: THREE.DoubleSide });
    this.waterMat.name = 'coarse-water-y0';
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
    for (const c of this.terrain.chunksAround(cx * this.terrain.chunkSize, cz * this.terrain.chunkSize, this.radius)) want.set(`${c.cx},${c.cz}`, c);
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
    g.userData = { cx, cz, groupKey: chunk.groupKey, presetKey: chunk.presetKey, tiles: TILES_PER_CHUNK, blockSize: this.terrain.cell, chunkSize: this.terrain.chunkSize, worldScale: this.terrain.worldScale };
    g.add(built.mesh, this.buildChunkOutline(cx, cz));
    const waterGeo = buildChunkWater(this.terrain, chunk);
    if (waterGeo) {
      const water = new THREE.Mesh(waterGeo, this.waterMat);
      water.name = `chunk-water:${cx},${cz}`;
      water.renderOrder = 2;
      g.add(water);
    }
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
    const T = this.terrain;
    const cell = T.cell, size = T.chunkSize;
    const x0 = cx * size, z0 = cz * size, x1 = x0 + size, z1 = z0 + size;
    const n = BLOCKS_PER_SIDE;
    const lift = Math.max(0.015, 0.09 * T.worldScale);
    const q = cell * 0.25, h = cell * 0.5;
    for (let i = 0; i < n; i++) {
      const s = i * cell, e = s + cell;
      pts.push(x0 + s, T.heightAt(x0 + s + q, z0 + h) + lift, z0, x0 + e, T.heightAt(x0 + e + q, z0 + h) + lift, z0);
      pts.push(x0 + s, T.heightAt(x0 + s + q, z1 - h) + lift, z1, x0 + e, T.heightAt(x0 + e + q, z1 - h) + lift, z1);
      pts.push(x0, T.heightAt(x0 + q, z0 + s + h) + lift, z0 + s, x0, T.heightAt(x0 + q, z0 + e + h) + lift, z0 + e);
      pts.push(x1, T.heightAt(x1 - q, z1 - s - h) + lift, z1 - s, x1, T.heightAt(x1 - q, z1 - e - h) + lift, z1 - e);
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
      const labelH = info.presetKey === 'lake' || info.presetKey === 'pitfield' || info.presetKey === 'canyon' ? info.minY : info.maxY;
      g2.fillText(`${info.presetLabel} ${labelH.toFixed(1)}m`, 150, 41);
      const tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace;
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }));
      const T = this.terrain, ws = T.worldScale;
      const cxw = info.cx * T.chunkSize + T.chunkSize / 2, czw = info.cz * T.chunkSize + T.chunkSize / 2;
      sp.position.set(cxw, info.maxY + 2.4 * ws, czw);
      const sc = (this.overviewMode ? 17 : 4.0) * ws;
      sp.scale.set(sc, sc * 0.28, 1);
      sp.renderOrder = 995;
      sp.userData.presetKey = info.presetKey;
      this.landmarks.add(sp);
    }
  }

  setOverviewMode(on: boolean): void {
    if (this.overviewMode === on) return;
    this.overviewMode = on;
    const ws = this.terrain.worldScale;
    for (const o of this.landmarks.children) {
      if (o instanceof THREE.Sprite) {
        const sc = (on ? 17 : 4.0) * ws;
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
    this.waterMat.dispose();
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
