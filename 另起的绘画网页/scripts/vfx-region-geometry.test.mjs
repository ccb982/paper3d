// Node 22.18+，在绘画网页目录运行 node --test scripts/vfx-region-geometry.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  cleanEntityRings, triangulateEntity, triangulateRegion,
  getRegionBounds, getRegionGeometryData, getRegionCost,
} from '../src/core/regionGeometry.ts'

const entity = (...rings) => ({ boundary: rings })
const ring = pts => pts.map(([x, y]) => ({ x, y }))
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`)

/** 几何真实覆盖率：Σ三角形面积 / 包围盒面积（应等于挖掉孔洞后的实际面积） */
function coverage(data) {
  let twice = 0
  const p = data.positions
  for (let i = 0; i < data.indices.length; i += 3) {
    const a = data.indices[i] * 2, b = data.indices[i + 1] * 2, c = data.indices[i + 2] * 2
    twice += Math.abs((p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a]))
  }
  const { width, height } = data.bounds
  return (twice / 2) / (width * height)
}

test('凸多边形（正方形）：earcut 给出 2 个三角形，完整覆盖', () => {
  const e = entity(ring([[0, 0], [10, 0], [10, 10], [0, 10]]))
  const data = getRegionGeometryData([e])
  assert.equal(data.triangles, 2)
  assert.equal(data.triangles, data.indices.length / 3)
  near(coverage(data), 1)
  // 旧预算口径保留：area = 4 × 覆盖率
  near(data.area, 4)
})

test('凹多边形（L 形）：不填满外接矩形，覆盖 = 0.75', () => {
  // L 形：左下 10×10 去掉右上 5×5
  const e = entity(ring([[0, 0], [10, 0], [10, 5], [5, 5], [5, 10], [0, 10]]))
  const data = getRegionGeometryData([e])
  assert.equal(data.triangles, 4) // n - 2
  near(coverage(data), 0.75)
  // 三角扇会错误地把凹角填满 → 检查不存在面积超过实际的情况
  assert.ok(coverage(data) < 1)
})

test('带孔轮廓：孔洞被挖掉（覆盖 0.96），三角形数 = n + 2h - 2', () => {
  const outer = ring([[0, 0], [10, 0], [10, 10], [0, 10]])
  const hole = ring([[4, 4], [6, 4], [6, 6], [4, 6]]) // 2×2 孔 → 面积 4/100
  const data = getRegionGeometryData([entity(outer, hole)])
  assert.equal(data.triangles, 8)
  near(coverage(data), 0.96)
  // 旧实现把所有环各自当外环 → 孔洞会被填满（1.04）；新实现必须更小
  assert.ok(coverage(data) < 1)
  near(data.area, 0.96 * 4)
})

test('清洗：连续重复点、首尾闭合点被去掉；退化环被丢弃', () => {
  const dirty = ring([[0, 0], [0, 0], [10, 0], [10, 10], [0, 10], [0, 0]])
  const degenerate = ring([[1, 1], [1, 1], [2, 2]])
  const rings = cleanEntityRings(entity(dirty, degenerate))
  assert.equal(rings.length, 1)
  assert.equal(rings[0].length, 4)
  const tri = triangulateEntity(entity(dirty, degenerate))
  assert.equal(tri.indices.length / 3, 2)
})

test('多个实体：各自独立剖分并合并，包围盒跨实体', () => {
  const a = entity(ring([[0, 0], [10, 0], [10, 10], [0, 10]]))
  const b = entity(ring([[10, 10], [20, 10], [20, 20], [10, 20]]))
  const merged = triangulateRegion([a, b])
  assert.equal(merged.indices.length / 3, 4)
  const data = getRegionGeometryData([a, b])
  near(data.bounds.width, 20)
  near(data.bounds.height, 20)
  near(coverage(data), 0.5)
  // 合并后索引仍各自指向自己的顶点（第二个实体有偏移）
  const maxIdx = Math.max(...merged.indices)
  assert.ok(maxIdx >= 4 && maxIdx < 8)
})

test('空输入 / 无效轮廓返回 null', () => {
  assert.equal(getRegionBounds([]), null)
  assert.equal(getRegionGeometryData([]), null)
  assert.equal(getRegionCost([entity(ring([[0, 0], [1, 1]]))]), null)
  assert.equal(triangulateEntity(entity(ring([[0, 0], [1, 0]]))), null)
})

test('统一成本 = 实际三角形数 + 覆盖率口径', () => {
  const e = entity(ring([[0, 0], [10, 0], [10, 5], [5, 5], [5, 10], [0, 10]]))
  const cost = getRegionCost([e])
  assert.equal(cost.triangles, 4)
  near(cost.area, 0.75 * 4)
})
