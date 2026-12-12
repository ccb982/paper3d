// ============================================================
// VramMeter —— 显存占用手动记账（调试 HUD 用）
// ============================================================
// 浏览器没有 VRAM 查询 API，只能在各 GPU 资源创建/释放处登记字节数。
// 只统计"大头"：纹理资产、流体网格、云、死亡预烘、帧缓冲；
// 未登记的零碎纹理用 three 的 texture 计数兜底显示。
// ★ 几何体（VBO/IBO）不走记账而是**按对象树扫描**（见 walkGeometryBytes）：
//   几何体在 chunk/水体里大量创建销毁，逐个登记 dispose 极容易漏，
//   扫描当前挂载的树反而是"真实驻留量"，且只每秒一次，开销可忽略。

import * as THREE from 'three';

type Owner = object;

const categories = new Map<string, Map<Owner, number>>();

export function vramAdd(category: string, owner: Owner, bytes: number): void {
  if (!(bytes > 0)) return;
  let m = categories.get(category);
  if (!m) {
    m = new Map();
    categories.set(category, m);
  }
  m.set(owner, bytes);
}

export function vramRemove(category: string, owner: Owner): void {
  categories.get(category)?.delete(owner);
}

export function vramTotals(): { byCategory: Record<string, number>; total: number } {
  const byCategory: Record<string, number> = {};
  let total = 0;
  for (const [cat, m] of categories) {
    let sum = 0;
    for (const b of m.values()) sum += b;
    byCategory[cat] = sum;
    total += sum;
  }
  return { byCategory, total };
}

/** DataTexture 的显存字节数（RGBA） */
export function textureBytes(tex: { image?: { width?: number; height?: number } } | null, float = false): number {
  const w = tex?.image?.width ?? 0;
  const h = tex?.image?.height ?? 0;
  return w * h * 4 * (float ? 4 : 1);
}

/** 渲染目标字节（颜色 4B/px；depth=true 再加一份 4B/px 深度模板） */
export function rtBytes(width: number, height: number, depth = false): number {
  return width * height * 4 * (depth ? 2 : 1);
}

/** 单个几何体上传字节 = 所有顶点属性数组 + 索引数组 */
export function geometryBytes(geo: THREE.BufferGeometry | null | undefined): number {
  if (!geo) return 0;
  let b = 0;
  for (const key in geo.attributes) {
    const arr = geo.attributes[key]?.array as ArrayLike<number> | undefined;
    b += (arr as unknown as { byteLength?: number } | undefined)?.byteLength ?? 0;
  }
  const idx = geo.index?.array as ArrayLike<number> | null | undefined;
  b += (idx as unknown as { byteLength?: number } | null | undefined)?.byteLength ?? 0;
  return b;
}

/**
 * 递归统计一棵对象树下**当前挂载**的几何体字节（含 InstancedMesh 的实例矩阵）。
 * ★ 同一几何体被多个 mesh 复用时只算一次（uuid 去重），避免虚高。
 */
export function walkGeometryBytes(root: THREE.Object3D | null | undefined): number {
  return walkGeometryStats(root).total;
}

/** 几何体统计：总量 + 按属性名拆分（找"谁在吃显存"用） */
export interface GeoStats {
  total: number;
  /** 去重后的几何体个数（与 renderer.info.memory.geometries 对照） */
  count: number;
  /** 顶点数（按 position.count 累加） */
  verts: number;
  /** 三角数（按索引数 / 3） */
  tris: number;
  /** 属性名 → 字节（index 单列） */
  byAttr: Record<string, number>;
}

/** 递归统计几何体：总量 + 每顶点属性/索引的拆分（去重、含实例矩阵） */
export function walkGeometryStats(root: THREE.Object3D | null | undefined): GeoStats {
  const st: GeoStats = { total: 0, count: 0, verts: 0, tris: 0, byAttr: {} };
  if (!root) return st;
  const seen = new Set<string>();
  const add = (key: string, bytes: number): void => {
    st.byAttr[key] = (st.byAttr[key] ?? 0) + bytes;
    st.total += bytes;
  };
  root.traverse((o) => {
    const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    if (g && !seen.has(g.uuid)) {
      seen.add(g.uuid);
      st.count++;
      for (const key in g.attributes) {
        const attr = g.attributes[key];
        const bl = (attr?.array as unknown as { byteLength?: number } | undefined)?.byteLength ?? 0;
        add(key, bl);
        if (key === 'position') st.verts += attr?.count ?? 0;
      }
      const idx = g.index;
      if (idx) {
        add('index', (idx.array as unknown as { byteLength?: number }).byteLength ?? 0);
        st.tris += Math.round(idx.count / 3);
      } else if (g.attributes.position) {
        st.tris += Math.round(g.attributes.position.count / 3);
      }
    }
    const im = (o as THREE.InstancedMesh).instanceMatrix;
    if (im?.array) add('instMatrix', im.array.byteLength);
    const ic = (o as THREE.InstancedMesh).instanceColor;
    if (ic?.array) add('instColor', ic.array.byteLength);
  });
  return st;
}
