import * as THREE from 'three';
import { useAppStore } from '../stores/useAppStore';
import { fnv1a32 } from '../assetBundle/zipStore';
import { getAdaptiveBlockIndex, getRangeForBlock, unpackRGB565 } from '../core/ftxCore';
import { decompressFromGzip, unpackMultiFrameFromBinary, type MultiFrameData } from '../utils/binaryCompression';
import { baseTexture, disposeTexturePool, getFtxTextures } from './texturePool';

export interface StudioTextures {
  base: THREE.Texture;
  residual: THREE.Texture;
  /** 全帧中以左上角为原点的 x, y, width, height，均为归一化值。 */
  box: [number, number, number, number];
  width: number;
  height: number;
}

type Slot = { id: string; name: string };
type Imported = Slot & {
  frame: MultiFrameData['frames'][number];
  palette: MultiFrameData['palette'];
  textures?: StudioTextures;
};
const imported = new Map<string, Imported>();
const bound = new Map<string, StudioTextures>();

// 导入只解析 FTX3。第一次实际绘制这一帧时，才按 bbox 分配两张 RGBA8。
function buildImportedTextures({ frame, palette }: Imported): StudioTextures {
  const { width, height, bbox: { x, y, w, h }, regionIdTex, deltaPacked, blockFlags } = frame;
  const base = new Uint8Array(w * h * 4);
  const residual = new Uint8Array(base.length);
  const ranges = Array.from({ length: 64 }, (_, i) => getRangeForBlock(blockFlags, i));
  for (let i = 0; i < regionIdTex.length; i++) {
    const dst = i * 4;
    const color = palette[regionIdTex[i] - 1];
    if (!color) {
      residual.fill(128, dst, dst + 3);
      continue;
    }
    base[dst] = Math.round(color.h * 255);
    base[dst + 1] = Math.round(color.s * 255);
    base[dst + 2] = Math.round(color.l * 255);
    base[dst + 3] = 255;
    const q = unpackRGB565(deltaPacked[i]);
    const block = getAdaptiveBlockIndex(i % w, Math.floor(i / w), w, h);
    // 与游戏 buildResidualData 一致，窄范围块先取整再折半，统一到 0.5 范围。
    const narrow = ranges[block] === 0.25;
    const r = Math.round(q.h / 63 * 255);
    const g = Math.round(q.s / 31 * 255);
    const b = Math.round(q.l / 31 * 255);
    residual[dst] = narrow ? Math.round(r * 0.5 + 64) : r;
    residual[dst + 1] = narrow ? Math.round(g * 0.5 + 64) : g;
    residual[dst + 2] = narrow ? Math.round(b * 0.5 + 64) : b;
    residual[dst + 3] = 255;
  }
  return {
    base: baseTexture(base, w, h, THREE.UnsignedByteType),
    residual: baseTexture(residual, w, h, THREE.UnsignedByteType),
    box: [x / width, y / height, w / width, h / height], width, height,
  };
}

export function getStudioTextures(layerId: string): StudioTextures | null {
  const item = imported.get(layerId);
  if (item) return item.textures ??= buildImportedTextures(item);
  const fd = useAppStore.getState().frameDataMap[layerId];
  if (!fd?.baseHslData || !fd.boundResidualTexture) return null;
  const frame = getFtxTextures(layerId, fd, false)?.frame;
  if (!frame) return null;
  const prev = bound.get(layerId);
  if (prev?.base === frame.base && prev.residual === frame.residual) return prev;
  const width = fd.sourceResolution || fd.boundResidualTexture.width;
  const height = fd.sourceHeight || fd.boundResidualTexture.height;
  const pair: StudioTextures = {
    base: frame.base, residual: frame.residual, width, height,
    box: [(fd.rawBbox?.x ?? 0) / width, (fd.rawBbox?.y ?? 0) / height, frame.width / width, frame.height / height],
  };
  bound.set(layerId, pair);
  return pair;
}

type Entities = ReturnType<typeof useAppStore.getState>['regionEntities'][string];
const masks = new Map<string, { entities: Entities; geo: THREE.BufferGeometry | null }>();

/** 与画布一致的奇偶填充：所有外环、内孔一起翻转模板位，保留环之间的相对位置。 */
export function getStencilGeometry(layerId: string): THREE.BufferGeometry | null {
  const entities = useAppStore.getState().regionEntities[layerId];
  const cached = masks.get(layerId);
  if (cached && cached.entities === entities) return cached.geo;
  cached?.geo?.dispose();
  masks.delete(layerId);
  if (!entities?.length) return null;

  const points: number[] = [];
  const indices: number[] = [];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const entity of entities) {
    for (const ring of entity.boundary) {
      if (ring.length < 3) continue;
      const first = points.length / 3;
      for (const { x, y } of ring) {
        x0 = Math.min(x0, x); x1 = Math.max(x1, x);
        y0 = Math.min(y0, y); y1 = Math.max(y1, y);
        points.push(x, y, 0);
      }
      for (let i = 2; i < ring.length; i++) indices.push(first, first + i - 1, first + i);
    }
  }
  let geo: THREE.BufferGeometry | null = null;
  if (x1 > x0 && y1 > y0) {
    for (let i = 0; i < points.length; i += 3) {
      points[i] = (points[i] - x0) / (x1 - x0) - 0.5;
      points[i + 1] = (points[i + 1] - y0) / (y1 - y0) - 0.5;
    }
    geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    geo.setIndex(indices);
  }
  masks.set(layerId, { entities, geo });
  return geo;
}

export function listImportedFtx(): Slot[] {
  return Array.from(imported.values(), ({ id, name }) => ({ id, name }));
}

// 浏览器只存原始文件，避免将运行时对象或每帧展开后的 RGBA8 写入工程。
const STORE = 'files';
function fileStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('vfx-studio-ftx', 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(STORE, mode);
      tx.onabort = () => reject(tx.error);
      const req = run(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      db.close();
    };
  });
}

async function readFile(file: File, persist: boolean): Promise<Slot[]> {
  const data = await decompressFromGzip(file);
  const hash = fnv1a32(new Uint8Array(data));
  const key = 'ftx:' + data.byteLength + ':' + hash;
  const { frames, palette } = unpackMultiFrameFromBinary(data);
  const slots: Imported[] = [];
  const title = file.name.replace(/\.ftx3(\.gz)?$/i, '');
  for (const [index, frame] of frames.entries()) {
    const { x, y, w, h } = frame.bbox;
    if (!w || !h) continue;
    const name = title + ' · ' + (index + 1) + (frame.name ? ' ' + frame.name : '');
    if (x + w > frame.width || y + h > frame.height ||
        frame.regionIdTex.length !== w * h || frame.deltaPacked.length !== w * h ||
        frame.regionIdTex.some(id => id > palette.length)) {
      throw new Error(name + ' 的 FTX 底色、残差或有效区域不完整');
    }
    slots.push({ id: key + ':' + index, name, frame, palette });
  }
  if (!slots.length) throw new Error('没有可用的 FTX 帧');
  if (persist && typeof indexedDB !== 'undefined') {
    try {
      await fileStore('readwrite', store => store.put(file, key));
    } catch (err) {
      console.warn('工作台 FTX 仅在本次会话中可用', err);
    }
  }
  for (const slot of slots) if (!imported.has(slot.id)) imported.set(slot.id, slot);
  return slots.map(({ id, name }) => ({ id, name }));
}

export function importStudioFtx(file: File): Promise<Slot[]> {
  return readFile(file, true);
}

let restoring: Promise<void> | undefined;
export async function restoreStudioFtx(): Promise<Slot[]> {
  if (typeof indexedDB === 'undefined') return listImportedFtx();
  restoring ??= (async () => {
    const files: File[] = await fileStore('readonly', store => store.getAll());
    for (const file of files) {
      try { await readFile(file, false); }
      catch (err) { console.warn('FTX 恢复失败', file.name, err); }
    }
  })().catch(err => { restoring = undefined; throw err; });
  await restoring;
  return listImportedFtx();
}

export function disposeStudioTextures(): void {
  for (const item of imported.values()) {
    item.textures?.base.dispose();
    item.textures?.residual.dispose();
    item.textures = undefined;
  }
  for (const mask of masks.values()) mask.geo?.dispose();
  masks.clear();
  bound.clear();
  disposeTexturePool();
}
