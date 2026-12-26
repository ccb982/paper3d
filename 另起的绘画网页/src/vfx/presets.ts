import { isWarpMode, type WarpMode } from './runtime/warpModes.ts'

/** 单体定义只保存一次，组内轨道只持有引用、时序及局部覆盖。 */
export const KINDS = {
  ribbon: ['弧光刀锋', '弧度', '刃宽', '弧长方向展开，沿刀背抽丝'],
  ring: ['环形冲击', '透视', '环宽', '双环扩散与刻度扫光'],
  spark: ['碎星迸射', '散角', '拖尾', '种子驱动的菱形碎光和针状拖尾'],
  smoke: ['流云烟尘', '上升', '蓬松', '错层烟团与受光边缘'],
  decal: ['星轨刻印', '透视', '刻线', '旋转星芒、刻印与地面余光'],
  sheet: ['手绘贴片', '扩张', '消散', '按原画布比例显示 FTX'],
  outline: ['轮廓击中', '扩张', '扭曲', '按区域轮廓旋转、扩张、扭曲的击中特效'],
  flame: ['火焰', '焰高', '焰宽', '外焰断裂成焰片，裹着余烬升腾'],
  laser: ['激光', '束长', '束宽', '蓄力后光束瞬间贯穿，沿发射方向收束'],
  magicBullet: ['魔法子弹', '射程', '尾长', '菱形弹芯拖出不对称尾迹，射程为零时原地蓄力'],
} as const
export type PresetId = keyof typeof KINDS
export const isEnergyKind = (kind: PresetId) => kind==='flame' || kind==='laser' || kind==='magicBullet'
/** 只在显示和渲染时回退，避免旧工程写入多余字段或阻断轨道继承。 */
export const ENERGY_DEFAULTS = { glow: .65, shards: .72 } as const
export interface Look {
  color: string
  power: number
  opacity: number
  warp: number
  /** 旧工程省略此字段时使用双波。 */
  warpMode?: WarpMode
  cloud: number
  shape: number
  width: number
  glow?: number
  shards?: number
  count: number
  texture: string
  /** 绑定 FTX 后默认实时合成。轨道可单独切换到缓存播放。 */
  liveFtx: boolean
  residualGain?: number
  palette?: { texture: string; colors: Record<string,string> }
  stencil: string
  invert: boolean
  tint: number
  blend: 'add' | 'normal'
}
/** 轮廓击中单体的随机变形参数，与 effectShape/variantGenerator 同一口径（弧度、倍率、秒）。 */
export interface OutlineParams {
  distortion: { amplitude: number; frequency: number; randomRange: number }
  rotation: { min: number; max: number }
  expand: { xMin: number; xMax: number; yMin: number; yMax: number; duration: number; easing: 'linear' | 'easeOut' }
  spinWhileExpand: boolean
  spinSpeed: number
}
export interface OutlineSpec {
  sourceLayerId: string
  outline: { x: number; y: number }[]
  params: OutlineParams
}
/** 图层 ID 与轮廓点成对覆盖，其余参数逐项继承。 */
export interface OutlineOverrides {
  geometry?: Pick<OutlineSpec,'sourceLayerId'|'outline'>
  distortion?: Partial<OutlineParams['distortion']>
  rotation?: Partial<OutlineParams['rotation']>
  expand?: Partial<OutlineParams['expand']>
  spinWhileExpand?: boolean
  spinSpeed?: number
}
export function mergeOutlineOverrides(current: OutlineOverrides | undefined, patch: OutlineOverrides): OutlineOverrides {
  const next = { ...current, ...patch }
  if (patch.distortion) next.distortion = { ...current?.distortion, ...patch.distortion }
  if (patch.rotation) next.rotation = { ...current?.rotation, ...patch.rotation }
  if (patch.expand) next.expand = { ...current?.expand, ...patch.expand }
  return next
}
export function resolveOutline(base: OutlineSpec, patch?: OutlineOverrides): OutlineSpec {
  if (!patch) return base
  const { geometry, distortion, rotation, expand, spinSpeed, spinWhileExpand } = patch
  const p = base.params
  return { ...(geometry ?? base), params: {
    distortion: { ...p.distortion, ...distortion },
    rotation: { ...p.rotation, ...rotation },
    expand: { ...p.expand, ...expand },
    spinWhileExpand: spinWhileExpand ?? p.spinWhileExpand,
    spinSpeed: spinSpeed ?? p.spinSpeed,
  } }
}
export function defaultOutlineParams(): OutlineParams {
  return {
    distortion: { amplitude: 0.03, frequency: 8, randomRange: 0.6 },
    rotation: { min: 0, max: Math.PI * 2 },
    expand: { xMin: 1.3, xMax: 2.5, yMin: 1.3, yMax: 2.5, duration: 0.5, easing: 'easeOut' },
    spinWhileExpand: true,
    spinSpeed: 2,
  }
}
export function starOutline(): { x: number; y: number }[] {
  const pts: { x: number; y: number }[] = []
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + i * Math.PI / 5
    const r = i % 2 === 0 ? .5 : .22
    pts.push({ x: Math.cos(a) * r, y: Math.sin(a) * r })
  }
  return pts
}
/** 单体库分组（文件夹）。parent 指向父分组，省略表示根目录；kind 为组内新建单体的默认类型。 */
export interface UnitGroup { id: string; name: string; parent?: string; kind?: PresetId }
export interface Unit { id: string; name: string; kind: PresetId; look: Look; outline?: OutlineSpec; group?: string }
export interface Track {
  id: string
  unit: string
  start: number
  life: number
  x: number
  y: number
  scale: number
  angle: number
  muted: boolean
  overrides: Partial<Look>
  outlineOverrides?: OutlineOverrides
}
export interface Group { id: string; name: string; tracks: Track[] }
export interface Project { version: 1; units: Unit[]; groups: Group[]; unitGroups?: UnitGroup[] }
export const STORAGE = 'ftx-studio-project-v1'
export const uid = () => crypto.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2)
export const duration = (g: Group) => g.tracks.length ? Math.max(...g.tracks.map(r => r.start + r.life)) : 1
export const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x))
export const findUnit = (p: Project, ref: Track) => p.units.find(u => u.id === ref.unit)!
export function resolve(p: Project, ref: Track) {
  const u = findUnit(p, ref)
  return { ...ref, kind: u.kind, look: { ...u.look, ...ref.overrides },
    outline: u.kind === 'outline' ? resolveOutline(u.outline!,ref.outlineOverrides) : undefined }
}
export type Resolved = ReturnType<typeof resolve>
export function newUnit(kind: PresetId, id: string = uid()): Unit {
  const partial: Record<PresetId, Partial<Look>> = {
    ribbon: { color: '#28e7ff', shape: .72, width: .56, warp: .11 },
    ring: { color: '#648aff', shape: .48, width: .38 },
    smoke: { color: '#929ffe', shape: .55, width: .52, count: 10, blend: 'normal', opacity: .78, cloud: .85 },
    spark: { color: '#ffd78a', count: 46, width: .6, shape: .95, cloud: 0 },
    decal: { color: '#a776ff', width: .49, shape: .45, cloud: .22 },
    sheet: { color: '#ffffff', tint: 0, shape: .14, width: .32, blend: 'normal' },
    outline: { color: '#53f6ff', shape: .55, width: .42, cloud: 0, blend: 'add' },
    flame: { color: '#ff5210', shape: .78, width: .65, cloud: .78 },
    laser: { color: '#18caff', shape: .88, width: .47, cloud: 0 },
    magicBullet: { color: '#a259ff', shape: .84, width: .8, cloud: .24 },
  }
  const look: Look = {
    color: '#ffffff', power: 1, opacity: 1, warp: 0, cloud: .48, shape: .5, width: .5, count: 12,
    texture: '', stencil: '', invert: false, tint: .5, blend: 'add', liveFtx:true, ...partial[kind],
  }
  if (kind === 'outline') return { id, name: KINDS[kind][0], kind, look,
    outline: { sourceLayerId: '', outline: starOutline(), params: defaultOutlineParams() } }
  return { id, name: KINDS[kind][0], kind, look }
}
export function track(unit: string, start = 0, life = 1, patch: Partial<Track> = {}): Track {
  return { id: uid(), unit, start, life, scale: 1, angle: 0, x: 0, y: 0, muted: false, overrides: {}, ...patch }
}
function builtinLibrary(kinds: PresetId[]) {
  // 单体库按类型预置分组，用户可自行改名、增删分组并移动单体。
  const unitGroups: UnitGroup[] = kinds.map(kind => ({
    id: 'unitgroup-' + kind, name: KINDS[kind][0], kind,
  }))
  const units = kinds.map((kind,i) => ({ ...newUnit(kind, kind), group: unitGroups[i].id }))
  return { unitGroups, units }
}
export function factory(): Project {
  return { version: 1, ...builtinLibrary(Object.keys(KINDS) as PresetId[]), groups: [
    { id: 'lunar', name: '苍月 · 破空', tracks: [
      track('ribbon', .04, 1.15, {angle: 18, scale: 1.02}),
      track('ribbon', .18, .93, {angle: 26, scale: .84, y: -.1, overrides: {color: '#9874ff', width: .28, power: .9}}),
      track('ring', .1, 1.04, {y: -.12, scale: .82, angle: -14}),
      track('spark', .15, 1.31, {x: .14, y: .04, scale: 1.06}),
      track('decal', 0, 1.56, {y: -.29, scale: .88, angle: -8, overrides: {color:'#467fff', shape:.17, opacity:.76}}),
    ] },
    { id: 'solar', name: '赤焰 · 星陨', tracks: [
      track('smoke', .12, 1.58, {y:-.18, scale:.84, overrides:{color:'#ff8648',count:10}}),
      track('ring', .06, 1.05, {y:-.14, overrides:{shape:.24, color:'#ff491f', width:.9}}),
      track('spark', .15, 1.25, {y:-.08, overrides:{count:36, color:'#ff7134', shape:.64}}),
      track('spark', .02, .85, {scale:.8, overrides:{count:36, color:'#fff789',width:.38}}),
      track('ribbon', 0, .94, {angle:63, scale:.85, overrides:{color:'#ff5621',shape:.22}}),
    ] },
    { id: 'bloom', name: '紫罗 · 星阵', tracks: [
      track('decal', 0, 2, {scale:1.06, overrides:{shape:1, color:'#c05fff'}}),
      track('ring', .1, 1.75, {scale:.91, overrides:{shape:1, color:'#ff85ea'}}),
      track('spark', .23, 1.67, {scale:.73, overrides:{color:'#7ff7ff', width:.22}}),
      track('decal', .12, 1.78, {scale:.52, angle:22.5, overrides:{shape:1, color:'#9abaff'}}),
    ] },
    // 三发汇聚于 (0.85,-0.33)。把同类相邻摆放，先送出弹体，再用光束接引爆。
    { id: 'starfall', name: '熔星 · 贯穿', tracks: [
      track('decal', 0, .65, {x:-1.24,y:.31,scale:.52,angle:65,overrides:{shape:.48,color:'#7f69ff'}}),
      track('magicBullet', .11,.63, {x:-.21,y:.01,scale:1.12,angle:-17,overrides:{shape:1}}),
      track('magicBullet', .19,.54, {x:.24,y:.21,scale:.76,angle:-42,overrides:{shape:1,color:'#fa6bff',width:.98}}),
      track('magicBullet', .23,.49, {x:.11,y:-.44,scale:.71,angle:9,overrides:{shape:1,color:'#5ecfff',width:.92}}),
      track('laser', .54,.66, {x:-.25,y:.01,scale:1.19,angle:-17,overrides:{width:.46}}),
      track('ring', .75,.73, {x:.85,y:-.36,scale:.87,angle:-4,overrides:{shape:.16,width:.4,color:'#ff467b',power:.75}}),
      track('flame', .665,1.07, {x:.79,y:.305,scale:.82,angle:5}),
      track('flame', .698,.75, {x:1.19,y:-.12,scale:.48,angle:-53,overrides:{color:'#ff2449',width:.36,glow:.23,power:.78}}),
      track('flame', .72,.64, {x:.56,y:-.14,scale:.39,angle:48,overrides:{color:'#ff4073',width:.27,glow:.22,power:.75}}),
      track('spark', .66,1.12, {x:.85,y:-.33,scale:.94,angle:-14,overrides:{count:58,shape:.61,width:.58,color:'#ffa538',power:.78}}),
    ] },
  ] }
}

/** 恢复带有旧内置库的工程时只追加缺少的类型。导入单个 JSON 仍由 parseProject 原样解析。 */
function extendLibrary(p:Project):Project {
  const builtins=new Set(p.units.filter(u=>u.id===u.kind).map(u=>u.id))
  if(!['ribbon','ring','spark','smoke','decal','sheet'].every(id=>builtins.has(id)))return p
  const folders=p.unitGroups??[]
  const ids=new Set([...p.units,...folders,...p.groups,...p.groups.flatMap(g=>g.tracks)].map(item=>item.id))
  const added:PresetId[]=['flame','laser','magicBullet']
  const missing=added.filter(kind=>!p.units.some(u=>u.kind===kind) && !ids.has(kind) && !ids.has('unitgroup-'+kind))
  if(!missing.length)return p
  const library=builtinLibrary(missing)
  return {...p,unitGroups:[...folders,...library.unitGroups],units:[...p.units,...library.units]}
}

export function upgradeDemo(p:Project):Project {
  p=upgradeSolar(extendLibrary(p))
  // 旧内置烟雾只在外观未编辑且没有轨道依赖其默认数量时升级。
  const smoke=p.units.find(u=>u.id==='smoke' && u.kind==='smoke')
  if(smoke?.look.count===15){
    const defaults=newUnit('smoke','smoke').look
    if(JSON.stringify({...smoke.look,count:defaults.count})===JSON.stringify(defaults)
      && !p.groups.some(g=>g.tracks.some(t=>t.unit===smoke.id && t.overrides.count===undefined))){
      p={...p,units:p.units.map(u=>u===smoke?{...u,look:defaults}:u)}
    }
  }
  return p
}

/** 只有完全未编辑过的旧示例才调整轨道。保留轨道 ID 和相应的粒子种子。 */
function upgradeSolar(p:Project):Project {
  const old=p.groups.find(g=>g.id==='solar')
  if(!old || old.tracks[2]?.overrides.count!==68 || old.tracks[3]?.overrides.count!==26)return p
  const defaults=factory()
  if(p.units.some(u=>u.id==='smoke' && u.look.count===15))defaults.units.find(u=>u.id==='smoke')!.look.count=15
  if(!p.groups.some(g=>g.id==='starfall'))defaults.groups=defaults.groups.filter(g=>g.id!=='starfall')
  const solar=defaults.groups.find(g=>g.id==='solar')!
  const updated=solar.tracks.map((t,i)=>({...t,id:old.tracks[i]?.id}))
  solar.tracks[0]={...solar.tracks[0],scale:1,overrides:{color:'#ff8648'}}
  solar.tracks[2]={...solar.tracks[2],overrides:{count:68,color:'#ff7134',shape:.64}}
  solar.tracks[3]={...solar.tracks[3],overrides:{count:26,color:'#fff789'}}
  // 首次生成时 ID 随机，其他任何差异都视作作者的编辑。
  defaults.groups.forEach((g,i)=>g.tracks.forEach((t,j)=>{t.id=p.groups[i]?.tracks[j]?.id}))
  if(JSON.stringify(defaults)!==JSON.stringify(p))return p
  return {...p,groups:p.groups.map(g=>g===old?{...g,tracks:updated}:g)}
}

// 工程导入和浏览器恢复使用同一个校验入口。
const finite = (v: unknown, a: number, b: number) => typeof v === 'number' && Number.isFinite(v) && v >= a && v <= b
export function parseProject(raw: string): Project {
  const p: Project = JSON.parse(raw)
  const valid = (s: unknown) => typeof s === 'string' && s.length > 0 && s.length <= 200
  function check(v: unknown) { if (!v) throw new Error('工作台工程格式、数值或单体引用无效') }
  check(p?.version === 1 && Array.isArray(p.units) && Array.isArray(p.groups) && p.groups.length && p.units.length)
  const ids = new Set<string>()
  const unique = (id: string) => { check(valid(id) && !ids.has(id)); ids.add(id) }
  if (p.unitGroups !== undefined) check(Array.isArray(p.unitGroups))
  const unitGroupIds = new Set<string>()
  const unitGroupMap = new Map<string, { parent?: unknown }>()
  for (const ug of p.unitGroups ?? []) {
    check(ug && typeof ug === 'object' && !Array.isArray(ug))
    unique(ug.id); check(valid(ug.name))
    if (ug.kind !== undefined) check(typeof ug.kind === 'string' && Object.prototype.hasOwnProperty.call(KINDS, ug.kind))
    unitGroupIds.add(ug.id)
    unitGroupMap.set(ug.id, ug)
  }
  for (const ug of p.unitGroups ?? []) {
    if (ug.parent === undefined) continue
    check(typeof ug.parent === 'string' && ug.parent !== ug.id && unitGroupMap.has(ug.parent))
    let cursor: unknown = ug.parent
    for (let step = 0; cursor !== undefined && step <= unitGroupMap.size; step++) {
      cursor = unitGroupMap.get(cursor as string)?.parent
    }
    check(cursor === undefined)
  }
  function validateLook(look: Partial<Look>, kind: PresetId, full = false) {
    const defaults = newUnit('ring','test').look
    check(look && typeof look === 'object' && !Array.isArray(look))
    // 只补旧单体的默认值，轨道没有该字段时必须继续继承单体。
    if (full && look.liveFtx===undefined) look.liveFtx=defaults.liveFtx
    if (full) check(Object.keys(defaults).every(k => Object.prototype.hasOwnProperty.call(look,k)))
    for (const [key,v] of Object.entries(look)) {
      if(key==='liveFtx'){ check(typeof v==='boolean'); continue }
      if(key==='glow'||key==='shards'){ check(isEnergyKind(kind) && finite(v,0,1)); continue }
      if(key==='residualGain'){ check(finite(v,0,2)); continue }
      if(key==='palette'){
        const map=look.palette
        check(map && typeof map==='object' && !Array.isArray(map) && Object.keys(map).length===2
          && typeof map.texture==='string' && map.texture.length>0 && map.texture.length<1024
          && map.colors && typeof map.colors==='object' && !Array.isArray(map.colors))
        const entries=Object.entries(map!.colors)
        check(entries.length<=255 && entries.every(([id,color])=>/^[1-9]\d{0,4}$/.test(id) && +id<=65535
          && typeof color==='string' && /^#[0-9a-f]{6}$/i.test(color)))
        continue
      }
      if(key==='warpMode'){
        check(isWarpMode(v))
        continue
      }
      check(Object.prototype.hasOwnProperty.call(defaults,key))
      if (key === 'color') check(typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v))
      else if (key === 'texture' || key === 'stencil') check(typeof v === 'string' && v.length < 1024)
      else if (key === 'invert') check(typeof v === 'boolean')
      else if (key === 'blend') check(v === 'add' || v === 'normal')
      else if (key === 'count') check(finite(v,1,96) && Number.isInteger(v))
      else check(finite(v,0,key === 'power' ? 3 : 1))
    }
  }
  function validateOutline(o: OutlineSpec | undefined) {
    check(o && typeof o === 'object' && !Array.isArray(o))
    check(typeof o!.sourceLayerId === 'string' && o!.sourceLayerId.length < 1024)
    check(Array.isArray(o!.outline) && o!.outline.length >= 3 && o!.outline.length <= 4096)
    for (const pt of o!.outline) check(pt && finite(pt.x, -1e6, 1e6) && finite(pt.y, -1e6, 1e6))
    const pr = o!.params
    check(pr && typeof pr === 'object' && !Array.isArray(pr))
    check(typeof pr.spinWhileExpand === 'boolean' && finite(pr.spinSpeed, -20, 20))
    check(pr.rotation && finite(pr.rotation.min, -10, 10) && finite(pr.rotation.max, -10, 10))
    check(pr.distortion && finite(pr.distortion.amplitude, 0, 1)
      && finite(pr.distortion.frequency, 0, 100) && finite(pr.distortion.randomRange, 0, 1))
    const e = pr.expand
    check(e && finite(e.xMin, .01, 10) && finite(e.xMax, .01, 10)
      && finite(e.yMin, .01, 10) && finite(e.yMax, .01, 10) && finite(e.duration, .01, 10)
      && (e.easing === 'linear' || e.easing === 'easeOut'))
  }
  for (const u of p.units) {
    unique(u.id); check(valid(u.name) && typeof u.kind==='string' && Object.prototype.hasOwnProperty.call(KINDS,u.kind))
    validateLook(u.look,u.kind,true)
    if (u.kind==='outline') validateOutline(u.outline)
    else check(u.outline === undefined)
    if (u.group !== undefined) check(typeof u.group === 'string' && unitGroupIds.has(u.group))
  }
  for (const g of p.groups) {
    unique(g.id); check(valid(g.name) && Array.isArray(g.tracks) && g.tracks.length <= 128)
    for (const t of g.tracks) {
      unique(t.id)
      const u=findUnit(p,t)
      check(u && finite(t.start,0,10) && finite(t.life,.05,10) && finite(t.x,-2,2) && finite(t.y,-2,2)
        && finite(t.angle,-360,360) && finite(t.scale,.05,3) && typeof t.muted === 'boolean')
      validateLook(t.overrides,u.kind)
      const patch = t.outlineOverrides
      if (patch !== undefined) {
        check(u.kind==='outline' && patch && typeof patch==='object' && !Array.isArray(patch))
        for (const [key, value] of Object.entries(patch)) {
          if (key==='spinWhileExpand') { check(typeof value==='boolean'); continue }
          if (key==='spinSpeed') { check(finite(value,-20,20)); continue }
          check(value && typeof value==='object' && !Array.isArray(value))
          if (key==='geometry') {
            check(Object.keys(value).length===2 && 'sourceLayerId' in value && 'outline' in value)
          } else if (key==='distortion' || key==='rotation' || key==='expand') {
            check(Object.keys(value).every(k=>Object.prototype.hasOwnProperty.call(u.outline!.params[key],k)))
          } else check(false)
        }
        validateOutline(resolveOutline(u.outline!,patch))
      }
    }
  }
  return p
}
