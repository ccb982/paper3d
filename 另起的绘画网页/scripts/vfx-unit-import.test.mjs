import test from 'node:test'
import assert from 'node:assert/strict'
import { parseImportUnits } from '../src/vfx/unitImport.ts'
import { factory, newUnit, parseProject } from '../src/vfx/presets.ts'

const outlineUnit = () => {
  const u = newUnit('outline', 'outline-1')
  u.name = '旧轮廓'
  u.outline.outline = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }]
  return u
}

test('导入工作台工程 JSON 时按文件夹类型筛选并保持可解析', () => {
  const p = factory()
  const units = parseImportUnits(JSON.stringify(p), 'outline')
  assert.equal(units.length, 1)
  assert.equal(units[0].kind, 'outline')
  const clean = units.map(u => { const { group, ...rest } = u; void group; return rest })
  assert.equal(parseProject(JSON.stringify({ version: 1, units: clean, groups: [{ id: 'g', name: 'g', tracks: [] }] })).units.length, 1)
  const onlyOutline = { version: 1, units: [clean[0]], groups: [{ id: 'g', name: 'g', tracks: [] }] }
  assert.throws(() => parseImportUnits(JSON.stringify(onlyOutline), 'sheet'), /没有「手绘贴片」/)
  assert.equal(parseImportUnits(JSON.stringify(p), null).length, p.units.length)
})

test('导入单个单体对象或单体数组', () => {
  const u = outlineUnit()
  const single = parseImportUnits(JSON.stringify({ ...u, group: 'missing-group' }), 'outline')
  assert.equal(single.length, 1)
  assert.equal(single[0].outline.outline.length, 3)
  const spark = newUnit('spark', 'spark-1')
  const arr = parseImportUnits(JSON.stringify([spark, newUnit('sheet', 'sheet-1')]), 'sheet')
  assert.equal(arr.length, 1)
  assert.equal(arr[0].kind, 'sheet')
  assert.throws(() => parseImportUnits(JSON.stringify([spark]), 'sheet'), /没有「手绘贴片」/)
})

test('火焰、四个光束部件和魔法子弹的单体 JSON 保留外观，混合数组可按类型筛选', () => {
  const units = ['flame','beam-emitter','beam-core','beam-flow','beam-impact','magic-core','magic-trail'].map(kind => newUnit(kind))
  for (const u of units) {
    Object.assign(u.look, { shape: .86, width: .31, color: '#55ffcc' })
    assert.deepEqual(parseImportUnits(JSON.stringify(u), null), [u])
    assert.deepEqual(parseImportUnits(JSON.stringify(units), u.kind), [u])
  }
})

test('导入击中特效 JSON 生成轮廓单体并转换颜色', () => {
  const payload = {
    version: 1, type: 'hit-effect', shapes: [{
      name: '命中形状', outline: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }],
      fillMode: 'solid', solid: { h: 0, s: 1, l: .5, a: .8 },
      params: {
        distortion: { amplitude: .02, frequency: 10, randomRange: .5 },
        rotation: { min: 0, max: 1 },
        expand: { xMin: 1, xMax: 2, yMin: 1, yMax: 2, duration: .4, easing: 'linear' },
        spinWhileExpand: true, spinSpeed: 3,
      },
    }],
  }
  const units = parseImportUnits(JSON.stringify(payload), 'outline')
  assert.equal(units.length, 1)
  assert.equal(units[0].kind, 'outline')
  assert.equal(units[0].name, '命中形状')
  assert.equal(units[0].look.color, '#ff0000')
  assert.equal(units[0].outline.params.expand.easing, 'linear')
  assert.throws(() => parseImportUnits(JSON.stringify(payload), 'sheet'), /只能导入轮廓击中/)
})

test('导入绘画页区域注释导出 JSON 生成轮廓单体', () => {
  const regionExport = {
    version: 1,
    layers: [{ layerId: 'layer-a', layerName: '刀光层', annotations: [
      { layerId: 'layer-a', text: '斩击', color: '#53f6ff', polygon: [[{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 1 }, { x: 0, y: 1 }]] },
      { layerId: 'layer-a', text: '', polygon: [] },
    ] }],
  }
  const units = parseImportUnits(JSON.stringify(regionExport), 'outline')
  assert.equal(units.length, 1)
  assert.equal(units[0].name, '斩击')
  assert.equal(units[0].outline.sourceLayerId, 'layer-a')
  assert.equal(units[0].outline.outline.length, 4)
  const drawing = { regionAnnotations: [
    { layerId: 'layer-b', text: '', polygon: [[{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }]] },
  ] }
  const fromDrawing = parseImportUnits(JSON.stringify(drawing), 'outline')
  assert.equal(fromDrawing.length, 1)
  assert.equal(fromDrawing[0].outline.outline.length, 3)
  assert.throws(() => parseImportUnits(JSON.stringify(regionExport), 'ring'), /只能导入轮廓击中/)
  assert.throws(() => parseImportUnits(JSON.stringify({ regionAnnotations: [] }), 'outline'), /没有可用的区域轮廓/)
})

test('拒绝未知或损坏的 JSON', () => {
  assert.throws(() => parseImportUnits('{"hello":1}', 'outline'), /无法识别/)
  assert.throws(() => parseImportUnits('not-json', 'outline'), SyntaxError)
  assert.throws(() => parseImportUnits(JSON.stringify({ type: 'hit-effect', shapes: [{ outline: [] }] }), 'outline'), /缺少有效轮廓/)
  assert.throws(() => parseImportUnits(JSON.stringify({ type: 'hit-effect', shapes: [{ outline: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: NaN, y: 1 }] }] }), 'outline'), /无效坐标/)
})
