import * as THREE from 'three';
import { useAppStore } from '../stores/useAppStore';
import { fnv1a32 } from '../assetBundle/zipStore';
import { getAdaptiveBlockIndex, getRangeForBlock, unpackRGB565 } from '../core/ftxCore';
import { decompressFromGzip, unpackMultiFrameFromBinary, type MultiFrameData } from '../utils/binaryCompression';
import { baseTexture, cropToBbox, hslFloatToU8 } from './texturePool';
import { PALETTE_BYTES, replacements, textureKey } from './ftxStyle';
import { rgbToHsl, hslToRgb } from '../utils/colorCompressor';
import { getRegionGeometryData } from '../core/regionGeometry';
import { fetchSharedFtx, saveSharedFtx } from './sharedStore';
import type { Look } from './presets';
import type { FrameData } from '../types';

export interface StudioTextures {
  image: THREE.DataTexture;
  source: Imported | FrameData;
  /** 全帧中以左上角为原点的 x, y, width, height，均为归一化值。 */
  box: [number, number, number, number];
  width: number;
  height: number;
}

type Slot = { id: string; name: string };
type Imported = Slot & {
  frame: MultiFrameData['frames'][number];
  palette: MultiFrameData['palette'];
};
const imported = new Map<string, Imported>();
const resident = new Map<string, StudioTextures>();

/** 两种模式的大图都是一张 RGBA8。实时模式的调色板另计。 */
export function studioTextureBytes(id: string): number | null {
  const box = imported.get(id)?.frame.bbox;
  if (box) return box.w * box.h * 4;
  const fd = useAppStore.getState().frameDataMap[id];
  const base = fd?.baseHslData;
  if (!base || !fd.boundResidualTexture || !(base.width > 0 && base.height > 0)) return null;
  return base.width * base.height * 4;
}

function importedResidual({ frame }: Imported) {
  const { bbox: { w, h }, regionIdTex, deltaPacked, blockFlags } = frame;
  const residual = new Uint8Array(w * h * 4);
  const ranges = Array.from({ length: 64 }, (_, i) => getRangeForBlock(blockFlags, i));
  for (let i = 0; i < regionIdTex.length; i++) {
    const dst = i * 4;
    if (!regionIdTex[i]) continue;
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
  }
  return residual;
}

function sourceFor(id:string): Imported | FrameData | undefined {
  return imported.get(id) ?? useAppStore.getState().frameDataMap[id];
}

// FTX3 文件的色号为 8 位，无需为了预算枚举所有像素。绘画页可能是旧的无色号图层。
export function canIndex(id:string) {
  return imported.has(id) || !!studioPalette(id)?.length;
}

type Swatch = { id:number; slot:number; count:number; hex:string; h:number; s:number; l:number };
const swatches = new WeakMap<Imported | FrameData, Swatch[] | null>();

// 按原始颜色 ID 统计，不能用 RGB 比较，否则两个同色的区域无法独立编辑。
export function studioPalette(id:string): Swatch[] | null {
  const src=sourceFor(id);
  if (!src) return null;
  const hit=swatches.get(src);
  if (hit!==undefined) return hit;
  const ids='frame' in src ? src.frame.regionIdTex : src.rawRegionIdTex;
  if (!ids?.length) return null;
  const colors=new Map<number,Swatch>();
  for(let i=0;i<ids.length;i++) {
    const key=ids[i];
    if(!key) continue;
    const old=colors.get(key);
    if(old){ old.count++; continue; }
    const data='frame' in src ? null : src.baseHslData?.data;
    const color='frame' in src ? src.palette[key-1] : data && {h:data[i*4],s:data[i*4+1],l:data[i*4+2]};
    if(!color || colors.size===255){ swatches.set(src,null); return null; }
    const {h,s,l}=color;
    const {r,g,b}=hslToRgb(h,s,l);
    const hex='#'+((r<<16)|(g<<8)|b).toString(16).padStart(6,'0');
    colors.set(key,{id:key,slot:colors.size+1,count:1,hex,h,s,l});
  }
  const list=[...colors.values()].sort((a,b)=>b.count-a.count);
  swatches.set(src,list);
  return list;
}

export function writePalette(look:Look, bytes:Uint8Array, offset=0) {
  const colors=replacements(look);
  for(const c of studioPalette(look.texture) ?? []){
    const hex=colors[c.id];
    const v=hex ? parseInt(hex.slice(1),16) : 0;
    const {h,s,l}=hex ? rgbToHsl(v>>16,(v>>8)&255,v&255) : c;
    const j=offset+c.slot*4;
    bytes[j]=Math.round(h*255);
    bytes[j+1]=Math.round(s*255);
    bytes[j+2]=Math.round(l*255);
    bytes[j+3]=255;
  }
}

// 与 ftxCompositeRgb 的 0.5 范围一致。缓存只在配色首次使用或源图改变时生成。
function cacheRgb(pixels:Uint8Array, base:Uint8Array, gain:number, indexed:boolean) {
  const sat=(x:number)=>Math.min(1,Math.max(0,x));
  for(let i=0;i<pixels.length;i+=4){
    const j=indexed ? pixels[i+3]*4 : i;
    pixels[i+3]=base[j+3];
    if(!pixels[i+3]) continue;
    const h=(base[j]+(pixels[i]-127.5)*gain)/255;
    const s=sat((base[j+1]+(pixels[i+1]-127.5)*gain)/255);
    const l=sat((base[j+2]+(pixels[i+2]-127.5)*gain)/255);
    const a=s*(1-Math.abs(2*l-1));
    const hue=(h-Math.floor(h))*6;
    for(let k=0;k<3;k++){
      const rgb=sat(Math.abs((hue+6-2*k)%6-3)-1);
      pixels[i+k]=Math.round(255*(l+a*(rgb-.5)));
    }
  }
}

export function getStudioTextures(look:Look): StudioTextures | null {
  const src=sourceFor(look.texture);
  if (!src) return null;
  const key=textureKey(look);
  const cached=resident.get(key);
  if(cached?.source===src) return cached;
  cached?.image.dispose();
  const isFile='frame' in src;
  const width=isFile?src.frame.width:src.sourceResolution||src.boundResidualTexture!.width;
  const height=isFile?src.frame.height:src.sourceHeight||src.boundResidualTexture!.height;
  const {x,y,w,h}=isFile ? src.frame.bbox : {
    x:src.rawBbox?.x??0,y:src.rawBbox?.y??0,w:src.baseHslData!.width,h:src.baseHslData!.height
  };
  const pixels=isFile ? importedResidual(src) : cropToBbox(src.boundResidualTexture!,x,y,w,h).data;
  const ids=isFile ? src.frame.regionIdTex : src.rawRegionIdTex;
  const palette=studioPalette(look.texture);
  if (palette && ids) {
    const slots=new Map(palette.map(c=>[c.id,c.slot]));
    for(let i=0;i<w*h;i++) pixels[4*i+3]=slots.get(ids[i])??0;
    if(!look.liveFtx){
      const base=new Uint8Array(PALETTE_BYTES);
      writePalette(look,base);
      cacheRgb(pixels,base,look.residualGain??1,true);
    }
  } else if(!isFile) {
    // 没有原始色号的旧绘画图层仍按原底色显示。
    cacheRgb(pixels,hslFloatToU8(src.baseHslData!.data),look.residualGain??1,false);
  }
  const result:StudioTextures={source:src,width,height,box:[x/width,y/height,w/width,h/height],
    image:baseTexture(pixels,w,h,THREE.UnsignedByteType)};
  resident.set(key,result);
  return result;
}

type Entities = ReturnType<typeof useAppStore.getState>['regionEntities'][string];
type StencilLayout = {
  x0: number; y0: number; width: number; height: number;
  cost: { triangles: number; area: number };
  positions: number[];
  indices: number[];
};
const layouts = new WeakMap<Entities, StencilLayout | null>();
const masks = new Map<string, { entities: Entities; geo: THREE.BufferGeometry }>();

// ★ 统一几何编译器（2026-12-21）：与主绘画页同一份清洗 + earcut 剖分 + 成本统计。
//   旧实现用三角扇（first, i-1, i），凹轮廓 / 带孔轮廓会剖错，预算也和真实三角形不符。
function stencilLayout(entities: Entities): StencilLayout | null {
  if (!Array.isArray(entities) || !entities.length) return null;
  const cached = layouts.get(entities);
  if (cached !== undefined) return cached;
  const data = getRegionGeometryData(entities);
  const layout = data
    ? {
        x0: data.bounds.x0, y0: data.bounds.y0,
        width: data.bounds.width, height: data.bounds.height,
        cost: { triangles: data.triangles, area: data.area },
        positions: data.positions, indices: data.indices,
      }
    : null;
  layouts.set(entities, layout);
  return layout;
}

/** 一次模板翻转、轨道缩放为 1 的成本。前后两次翻转由预算器计入。 */
export function studioStencilCost(id: string): { triangles: number; area: number } | null {
  return stencilLayout(useAppStore.getState().regionEntities[id])?.cost ?? null;
}

/** 与画布一致的奇偶填充：所有外环、内孔一起翻转模板位，保留环之间的相对位置。 */
export function getStencilGeometry(layerId: string): THREE.BufferGeometry | null {
  const entities = useAppStore.getState().regionEntities[layerId];
  const cached = masks.get(layerId);
  if (cached && cached.entities === entities) return cached.geo;
  cached?.geo?.dispose();
  masks.delete(layerId);
  const layout = stencilLayout(entities);
  if (!layout) return null;
  const { x0, y0, width, height, positions, indices } = layout;

  // 几何两轴各归一至 [-0.5, 0.5]，绘制时 mesh.scale = 2 * track.scale。
  const points = new Float32Array((positions.length / 2) * 3);
  for (let i = 0; i < positions.length; i += 2) {
    const j = (i / 2) * 3;
    points[j] = (positions[i] - x0) / width - 0.5;
    points[j + 1] = (positions[i + 1] - y0) / height - 0.5;
    points[j + 2] = 0;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(points, 3));
  geo.setIndex(indices);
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
  if (persist) {
    try {
      await saveSharedFtx(hash + '-' + file.name, new Uint8Array(await file.arrayBuffer()));
    } catch (err) {
      console.warn('共享 FTX 写入失败', err);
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
  restoring ??= (async () => {
    const sharedFiles = await fetchSharedFtx().catch(() => null);
    if (sharedFiles) {
      for (const item of sharedFiles) {
        try { await readFile(new File([item.data as BlobPart], item.name), false); }
        catch (err) { console.warn('共享 FTX 恢复失败', item.name, err); }
      }
    }
    if (typeof indexedDB !== 'undefined') {
      let files: File[] = [];
      try { files = await fileStore('readonly', store => store.getAll()); }
      catch (err) { console.warn('本地 FTX 读取失败', err); }
      for (const file of files) {
        try { await readFile(file, sharedFiles !== null); }
        catch (err) { console.warn('FTX 恢复失败', file.name, err); }
      }
    }
  })().catch(err => { restoring = undefined; throw err; });
  await restoring;
  return listImportedFtx();
}

/** 先释放不再入选的 GPU 缓存，再为新组构建资源，避免切换时两组同时驻留。 */
export function retainStudioResources(textures: ReadonlySet<string>, stencils: ReadonlySet<string>): void {
  for (const [id, pair] of resident) {
    if (textures.has(id)) continue;
    pair.image.dispose();
    resident.delete(id);
  }
  for (const [id, mask] of masks) {
    if (stencils.has(id)) continue;
    mask.geo.dispose();
    masks.delete(id);
  }
}

export function disposeStudioTextures(): void {
  retainStudioResources(new Set(), new Set());
}
