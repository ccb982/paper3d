import { KINDS, clamp, defaultOutlineParams, newUnit, parseProject, uid,
  type OutlineParams, type PresetId, type Unit } from './presets.ts'

const hex2 = (n: number) => Math.round(clamp(n, 0, 1) * 255).toString(16).padStart(2, '0')
function hslHex(h: number, s: number, l: number) {
  const a = s * Math.min(l, 1 - l)
  const f = (n: number) => { const k = (n + h * 12) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)) }
  return '#' + hex2(f(0)) + hex2(f(8)) + hex2(f(4))
}
function outlineParamsFrom(raw: unknown): OutlineParams {
  const d = defaultOutlineParams()
  if (!raw || typeof raw !== 'object') return d
  const r = raw as Record<string, any>
  const num = (v: unknown, a: number, b: number, f: number) => typeof v === 'number' && Number.isFinite(v) ? clamp(v, a, b) : f
  const dist = r.distortion ?? {}, rot = r.rotation ?? {}, exp = r.expand ?? {}
  return {
    distortion: {
      amplitude: num(dist.amplitude, 0, 1, d.distortion.amplitude),
      frequency: num(dist.frequency, 0, 100, d.distortion.frequency),
      randomRange: num(dist.randomRange, 0, 1, d.distortion.randomRange),
    },
    rotation: { min: num(rot.min, -10, 10, d.rotation.min), max: num(rot.max, -10, 10, d.rotation.max) },
    expand: {
      xMin: num(exp.xMin, .01, 10, d.expand.xMin), xMax: num(exp.xMax, .01, 10, d.expand.xMax),
      yMin: num(exp.yMin, .01, 10, d.expand.yMin), yMax: num(exp.yMax, .01, 10, d.expand.yMax),
      duration: num(exp.duration, .01, 10, d.expand.duration),
      easing: exp.easing === 'linear' ? 'linear' : 'easeOut',
    },
    spinWhileExpand: r.spinWhileExpand !== false,
    spinSpeed: num(r.spinSpeed, -20, 20, d.spinSpeed),
  }
}
function outlineUnit(name: string, outline: { x: number; y: number }[], params: OutlineParams,
  sourceLayerId = '', color?: string): Unit {
  const base = newUnit('outline')
  return {
    id: uid(), name: name.slice(0, 60) || KINDS.outline[0], kind: 'outline',
    look: { ...base.look, ...(color && /^#[0-9a-f]{6}$/i.test(color) ? { color } : {}) },
    outline: { sourceLayerId, outline: outline.map(p => ({ x: p.x, y: p.y })), params },
  }
}

/** 解析已保存的 JSON：工作台工程/单体、击中特效、或绘画页区域注释导出。 */
export function parseImportUnits(raw: string, filterKind: PresetId | null): Unit[] {
  const data: any = JSON.parse(raw)
  if (!data || typeof data !== 'object') throw new Error('JSON 内容无效')
  const looksLikeUnit = (v: any) => v && typeof v === 'object' && typeof v.kind === 'string' && v.look && typeof v.look === 'object'
  let units: Unit[] | null = null
  if (data.version === 1 && Array.isArray(data.units)) {
    units = parseProject(raw).units
  } else if (Array.isArray(data) && data.every(looksLikeUnit)) {
    const clean = data.map((u: any) => { const { group, ...rest } = u; void group; return rest })
    units = parseProject(JSON.stringify({ version: 1, units: clean, groups: [{ id: '__import_group__', name: 'import', tracks: [] }] })).units
  } else if (looksLikeUnit(data)) {
    const { group, ...rest } = data; void group
    units = parseProject(JSON.stringify({ version: 1, units: [rest], groups: [{ id: '__import_group__', name: 'import', tracks: [] }] })).units
  }
  if (units) {
    const picked = filterKind ? units.filter(u => u.kind === filterKind) : units
    if (!picked.length) throw new Error(filterKind ? `该 JSON 中没有「${KINDS[filterKind][0]}」单体` : '该 JSON 中没有可用单体')
    return picked
  }
  if (data.type === 'hit-effect' && Array.isArray(data.shapes)) {
    if (filterKind && filterKind !== 'outline') throw new Error('击中特效 JSON 只能导入轮廓击中文件夹')
    return data.shapes.map((s: any, i: number) => {
      if (!Array.isArray(s.outline) || s.outline.length < 3) throw new Error('第 ' + (i + 1) + ' 个击中特效缺少有效轮廓')
      const pts: { x: number; y: number }[] = s.outline.map((p: any) => ({ x: p?.x, y: p?.y }))
      if (pts.some(p => typeof p.x !== 'number' || typeof p.y !== 'number' || !Number.isFinite(p.x) || !Number.isFinite(p.y)))
        throw new Error('击中特效轮廓包含无效坐标')
      const solid = s.solid
      const color = solid && [solid.h, solid.s, solid.l].every((v: unknown) => typeof v === 'number')
        ? hslHex(solid.h, solid.s, solid.l) : undefined
      return outlineUnit(typeof s.name === 'string' && s.name ? s.name : KINDS.outline[0] + ' ' + (i + 1),
        pts, outlineParamsFrom(s.params), '', color)
    })
  }
  if (Array.isArray(data.layers) || Array.isArray(data.regionAnnotations)) {
    if (filterKind && filterKind !== 'outline') throw new Error('区域注释 JSON 只能导入轮廓击中文件夹')
    const out: Unit[] = []
    const layerNames = new Map<string, string>()
    if (Array.isArray(data.layers)) for (const l of data.layers) {
      if (l && typeof l.id === 'string' && typeof l.name === 'string') layerNames.set(l.id, l.name)
    }
    const add = (ann: any, fallbackName: string) => {
      const ring = Array.isArray(ann?.polygon) ? ann.polygon[0] : undefined
      if (!Array.isArray(ring) || ring.length < 3) return
      const pts: { x: number; y: number }[] = ring.map((p: any) => ({ x: p?.x, y: p?.y }))
      if (pts.some(p => typeof p.x !== 'number' || typeof p.y !== 'number' || !Number.isFinite(p.x) || !Number.isFinite(p.y))) return
      const layerName = typeof ann.layerId === 'string' ? (layerNames.get(ann.layerId) ?? '') : ''
      const name = (typeof ann.text === 'string' && ann.text.trim()) || layerName || fallbackName || ('轮廓 ' + (out.length + 1))
      out.push(outlineUnit(name, pts, defaultOutlineParams(),
        typeof ann.layerId === 'string' ? ann.layerId : '',
        typeof ann.color === 'string' ? ann.color : undefined))
    }
    if (Array.isArray(data.layers)) for (const group of data.layers) {
      const layerName = typeof group?.layerName === 'string' ? group.layerName : ''
      for (const ann of Array.isArray(group?.annotations) ? group.annotations : []) add(ann, layerName)
    }
    if (Array.isArray(data.regionAnnotations)) for (const ann of data.regionAnnotations) add(ann, '')
    if (!out.length) throw new Error('该 JSON 中没有可用的区域轮廓')
    return out
  }
  throw new Error('无法识别该 JSON：支持工作台工程、单体、击中特效或区域标注文件')
}
