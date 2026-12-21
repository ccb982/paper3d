// ============================================================
// regionGeometry.ts —— 区域轮廓的统一几何编译器
// ============================================================
// 主绘画页（MainCanvas 填充/模板网格）与特效工作台（studioTextures 模板网格 + 预算）
// 共用同一份清洗、三角剖分、包围盒与成本统计，避免两边对同一区域得出不同几何。
// 纯数学模块：只依赖 earcut，不依赖 three / DOM，可在 Node 测试里直接运行。
// 坐标约定：输入输出都是源坐标（实体 boundary 的 x, y），坐标变换由调用方负责。
// ============================================================

import earcut from 'earcut';

export interface GeoPoint {
  x: number;
  y: number;
}

/** 任何带 boundary 的区域实体（与 RegionEntity 结构兼容，避免反向依赖） */
export interface RegionLike {
  boundary: readonly (readonly GeoPoint[])[];
}

export interface RegionBounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  width: number;
  height: number;
}

export interface TriangulatedEntity {
  /** 清洗后的环（源坐标；[0] 外环，其余内孔） */
  rings: GeoPoint[][];
  /** 扁平顶点 [x0,y0, x1,y1, ...]，顺序与 rings 拼接一致 */
  positions: number[];
  /** 三角形索引（指向 positions / 2） */
  indices: number[];
}

export interface RegionGeometryData {
  /** 合并后的源坐标顶点 [x0,y0, ...] */
  positions: number[];
  indices: number[];
  bounds: RegionBounds;
  triangles: number;
  /** 模板覆盖量（沿用旧预算口径：2 × Σ|叉积| / (width × height)） */
  area: number;
}

/** 把轮廓点整理成可直接三角剖分的环：去非有限值、去连续重复点（含首尾重复）、丢弃退化环 */
export function cleanEntityRings(entity: RegionLike): GeoPoint[][] {
  const rings: GeoPoint[][] = [];
  if (!Array.isArray(entity?.boundary)) return rings;
  for (const raw of entity.boundary) {
    if (!Array.isArray(raw)) continue;
    const pts: GeoPoint[] = [];
    for (const p of raw) {
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      const prev = pts[pts.length - 1];
      if (prev && prev.x === p.x && prev.y === p.y) continue;
      pts.push({ x: p.x, y: p.y });
    }
    // 首尾重复点（闭合顶点）也去掉，避免零面积耳
    while (pts.length > 1) {
      const a = pts[0];
      const b = pts[pts.length - 1];
      if (a.x === b.x && a.y === b.y) pts.pop();
      else break;
    }
    if (pts.length >= 3) rings.push(pts);
  }
  return rings;
}

function tryEarcut(coords: number[], holes: number[] | null): number[] | null {
  if (coords.length < 6) return null;
  try {
    const indices = earcut(coords, holes, 2);
    if (!indices || indices.length === 0 || indices.length % 3 !== 0) return null;
    return indices;
  } catch {
    return null;
  }
}

/**
 * 单个实体三角剖分：外环 + 内孔交给 earcut（等价于主绘画页模板缓冲的奇偶填充）。
 * 剖分失败时回退到仅外环；仍失败返回 null。
 */
export function triangulateEntity(entity: RegionLike): TriangulatedEntity | null {
  const rings = cleanEntityRings(entity);
  if (!rings.length) return null;
  const positions: number[] = [];
  const ringLengths: number[] = [];
  for (const ring of rings) {
    ringLengths.push(ring.length);
    for (const p of ring) positions.push(p.x, p.y);
  }
  let holeIndices: number[] | null = null;
  if (ringLengths.length > 1) {
    holeIndices = [];
    let offset = ringLengths[0];
    for (let i = 1; i < ringLengths.length; i++) {
      holeIndices.push(offset);
      offset += ringLengths[i];
    }
  }
  const indices = tryEarcut(positions, holeIndices);
  if (indices) return { rings, positions, indices };
  // 回退：仅外环剖分（无孔洞）
  const outer = rings[0];
  const outerFlat: number[] = [];
  for (const p of outer) outerFlat.push(p.x, p.y);
  const outerIndices = tryEarcut(outerFlat, null);
  if (!outerIndices) return null;
  return { rings: [outer], positions: outerFlat, indices: outerIndices };
}

/** 区域包围盒（包含所有有效环的清洗后顶点；无有效环返回 null） */
export function getRegionBounds(entities: readonly RegionLike[]): RegionBounds | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const entity of entities ?? []) {
    for (const ring of cleanEntityRings(entity)) {
      for (const p of ring) {
        if (p.x < x0) x0 = p.x;
        if (p.y < y0) y0 = p.y;
        if (p.x > x1) x1 = p.x;
        if (p.y > y1) y1 = p.y;
      }
    }
  }
  if (!(x1 > x0 && y1 > y0)) return null;
  return { x0, y0, x1, y1, width: x1 - x0, height: y1 - y0 };
}

/** 合并多个实体的三角剖分（每个实体独立处理自己的内孔） */
export function triangulateRegion(entities: readonly RegionLike[]): { positions: number[]; indices: number[] } {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const entity of entities ?? []) {
    const tri = triangulateEntity(entity);
    if (!tri) continue;
    const base = positions.length / 2;
    for (const v of tri.positions) positions.push(v);
    for (const i of tri.indices) indices.push(i + base);
  }
  return { positions, indices };
}

/** 统一几何数据：顶点、索引、包围盒、三角形数、覆盖量（预算与网格共用这一份） */
export function getRegionGeometryData(entities: readonly RegionLike[]): RegionGeometryData | null {
  const bounds = getRegionBounds(entities);
  if (!bounds) return null;
  const { positions, indices } = triangulateRegion(entities);
  if (indices.length === 0) return null;
  let twiceArea = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 2, b = indices[i + 1] * 2, c = indices[i + 2] * 2;
    const ax = positions[a], ay = positions[a + 1];
    const bx = positions[b], by = positions[b + 1];
    const cx = positions[c], cy = positions[c + 1];
    twiceArea += Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax));
  }
  const area = 2 * twiceArea / (bounds.width * bounds.height);
  if (!(area > 0) || !Number.isFinite(area)) return null;
  return {
    positions,
    indices,
    bounds,
    triangles: indices.length / 3,
    area,
  };
}

/** 模板成本：三角形数量 = 实际提交的三角形；面积 = 归一化覆盖量 */
export function getRegionCost(entities: readonly RegionLike[]): { triangles: number; area: number } | null {
  const data = getRegionGeometryData(entities);
  return data ? { triangles: data.triangles, area: data.area } : null;
}
