import { isWarpMode, type WarpMode } from './runtime/warpModes.ts'
import { aimBeam, BEAM_PARTS, beamLength, isBeamKind, spansBeam, type BeamPart } from './runtime/beam.ts'
import { MAGIC_PARTS, isMagicKind } from './runtime/magic.ts'
import { forms, isForm } from './runtime/forms.ts'
import { grainDefaults } from './runtime/fractal.ts'

/** 单体定义只保存一次，组内轨道只持有引用、时序及局部覆盖。 */
export const KINDS = {
  // 通用斩击、剑气的基础单体。复用几何/材质，轨迹及外观通过实例数据驱动。
  ribbon: ['弧光刀锋', '弧度', '刃宽', '弧长方向展开，沿刀背抽丝'],
  ring: ['环形冲击', '透视', '环宽', '双环扩散与刻度扫光'],
  // 通用粒子系统的第一种材质，未来可复用发射、运动、寿命和拖尾模块。
  spark: ['碎星迸射', '散角', '拖尾', '随机碎晶、渐变光核与云纹尾迹'],
  smoke: ['流云烟尘', '上升', '蓬松', '错层烟团与受光边缘'],
  decal: ['星轨刻印', '透视', '刻线', '旋转星芒、刻印与地面余光'],
  sheet: ['手绘贴片', '扩张', '消散', '按原画布比例显示 FTX'],
  outline: ['轮廓击中', '扩张', '扭曲', '按区域轮廓旋转、扩张、扭曲的击中特效'],
  flame: ['火焰（旧二维）', '焰高', '焰宽', '旧版二维剪影，保留旧工程兼容'],
  'volume-flame': ['体积火焰', '焰高', '焰宽', '实时三维燃烧密度与温度积分，乱流火舌与内部燃烧层；共享动态云纹'],
  'beam-emitter': ['聚能喷口', '聚焦', '口径', '收拢的瞄准环与发射瞬间的聚光，可用于武器、蓄能与传送'],
  'beam-core': ['光束芯', '束长', '束宽', '白芯与半透明辉光，独立延伸至目标'],
  'beam-flow': ['脉冲流线', '束长', '束宽', '沿射线匀速前进的导轨、刻线与碎光'],
  'beam-impact': ['命中碎光', '闪光', '半径', '倾斜闪光、冲击刻环和沿射击方向溅射的切片'],
  'magic-core': ['魔法弹芯', '射程', '晶核大小', '独立飞行的菱形晶核，可单独用于能量球、弹体与原地聚能'],
  'magic-trail': ['魔法尾迹', '射程', '尾长', '独立的云纹尾羽与逸散碎光，和弹芯同步移动，也可单独使用'],
  'dawn-burst': ['爆裂黎明', '扩散范围', '气浪厚度', '白红闪爆撕出黑棘，冷色气浪推开，逆向红弧与余烬消散'],
  eclipse: ['黑日冕焰', '暗核半径', '冕焰长度', '背光暗核、偏心日弧与逆行棱片，辉光和碎片密度独立可调'],
  arc: ['枝状闪电', '偏折', '电流', '先导电弧劈向前方，侧枝分流后主干回闪'],
  'shock-jet': ['激波喷流', '射程', '扩口', '喷口沿轴向推开，菱形激波节逐个亮起、截断'],
  frost: ['霜花结晶', '分枝', '晶棱', '六向主晶脊长出羽枝，亮缘从根部向尖端解体'],
  splash: ['水冠飞溅', '溅高', '张幅', '液膜翻起形成冠沿，甩出水滴后回落'],
  helix: ['螺旋风道', '缠绕', '风带', '前后两股流线绕轴推进，带头追逐、尾端收束'],
  'hex-shell': ['蜂巢壁垒', '网格密度', '棱边', '六边形依次铺满弧面，折射高光扫过后逐格熄灭'],
  fault: ['地脉断裂', '纵深', '裂宽', '地表从落点向外崩开，暗缝、错位断面与亮边依次冷却'],
  chips: ['棱面崩片', '抛散', '块径', '有明暗切面的碎块沿抛物线翻滚，落地后二次弹起'],
  petals: ['落英回旋', '风幅', '瓣长', '带叶脉的弯曲花瓣随气流旋升、侧翻和飘落'],
  bubbles: ['浮光液珠', '漂移', '珠径', '不同尺度的透光液珠摆动上浮，拉伸后破裂'],
} as const
export type PresetId = keyof typeof KINDS
export const isEnergyKind = (kind: PresetId) => kind==='flame' || kind==='volume-flame' || kind==='dawn-burst' || kind==='eclipse' || isBeamKind(kind) || isMagicKind(kind)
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
  /** 共享动态云场的材质细节强度。沿用原字段以保持工程数据兼容，缺省为 0。 */
  fractal?: number
  fractalScale?: number
  shape: number
  width: number
  glow?: number
  shards?: number
  beamLength?: number
  count: number
  /** 粒子发射模式：默认迸射，ember 为持续上升的余烬。 */
  particleMotion?: 'burst' | 'ember'
  /** 同一环形单体：冲击扩散或固定半径的云雾能量场。 */
  ringMotion?: 'burst' | 'field' | 'field-volume'
  /** 立体领域沿平面法向的高度，单位为领域半径。 */
  fieldHeight?: number
  /** 烟雾光学密度倍率，旧单体默认 1。 */
  smokeDensity?: number
  /** 可选烟羽升程（单体局部坐标），省略为原有烟团运动。 */
  smokeRise?: number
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
  const beam:Partial<Look> = { color:'#38dcff',shape:.88,width:.42,cloud:.48,opacity:.68 }
  const partial: Record<PresetId, Partial<Look>> = {
    ribbon: { color: '#28e7ff', shape: .72, width: .56, warp: .11, cloud:.65 },
    ring: { color: '#648aff', shape: .48, width: .38, cloud:.58 },
    smoke: { color: '#929ffe', shape: .55, width: .52, count: 10, blend: 'normal', opacity: .78, cloud: .85 },
    spark: { color: '#ffd78a', count: 34, width: .6, shape: .95, cloud: .35 },
    decal: { color: '#a776ff', width: .49, shape: .45, cloud: .42 },
    sheet: { color: '#ffffff', tint: 0, shape: .14, width: .32, blend: 'normal' },
    outline: { color: '#53f6ff', shape: .55, width: .42, cloud: .42, blend: 'add' },
    flame: { color: '#ff5210', shape: .78, width: .65, cloud: .78 },
    'volume-flame': { color:'#ff681c',shape:.78,width:.62,cloud:.45,opacity:.95 },
    'beam-emitter': {...beam,cloud:.45}, 'beam-core': {...beam,cloud:.28}, 'beam-flow': {...beam,cloud:.68}, 'beam-impact': {...beam,cloud:.50},
    'magic-core': { color: '#a259ff', shape: .84, width: .8, cloud: .42 },
    'magic-trail': { color: '#a259ff', shape: .84, width: .8, cloud: .72, opacity:.83 },
    'dawn-burst': { color:'#ed1425', shape:.92, width:.56, glow:.82, shards:.84, cloud:.38, blend:'normal' },
    eclipse: { color:'#ff481c',shape:.72,width:.74,glow:.83,shards:.74,cloud:.66,fractal:.46,fractalScale:.38,blend:'normal' },
    arc: { color:'#996aff', shape:.73, width:.53, cloud:.2 },
    'shock-jet': { color:'#ff922d', shape:.9, width:.62, cloud:.42 },
    frost: { color:'#53ccff', shape:.85, width:.57, cloud:.16 },
    splash: { color:'#29baff', shape:.83, width:.86, cloud:.28, blend:'normal' },
    helix: { color:'#57ebff', shape:.63, width:.54, cloud:.28 },
    'hex-shell': { color:'#2eeac6', shape:.47, width:.54, cloud:.14, blend:'normal' },
    fault: { color:'#ff8e33', shape:.42, width:.56, cloud:.38, blend:'normal' },
    chips: { color:'#ffb66a', shape:.84, width:.64, count:15, cloud:.26, blend:'normal' },
    petals: { color:'#ff759e', shape:.72, width:.63, count:14, cloud:.18, blend:'normal' },
    bubbles: { color:'#6af2ed', shape:.64, width:.61, count:12, cloud:.09, blend:'normal' },
  }
  const look: Look = {
    color: '#ffffff', power: 1, opacity: 1, warp: 0, cloud: .48, shape: .5, width: .5, count: 12,
    texture: '', stencil: '', invert: false, tint: .5, blend: 'add', liveFtx:true, ...partial[kind],
  }
  if(isForm(kind)) [look.fractal,look.fractalScale]=grainDefaults[kind]
  if (kind === 'outline') return { id, name: KINDS[kind][0], kind, look,
    outline: { sourceLayerId: '', outline: starOutline(), params: defaultOutlineParams() } }
  return { id, name: KINDS[kind][0], kind, look }
}
export function track(unit: string, start = 0, life = 1, patch: Partial<Track> = {}): Track {
  return { id: uid(), unit, start, life, scale: 1, angle: 0, x: 0, y: 0, muted: false, overrides: {}, ...patch }
}
// 特效组保存四条引用。只按起止点计算布局，不复制单体外观。
function beamTracks(from:{x:number;y:number},to:{x:number;y:number},scale:number,start:number,life:number,overrides:Partial<Look>={}){
  return BEAM_PARTS.map(part=>{
    const pose=aimBeam(from,to,scale,part)!
    return track(part,start,life,{...pose,overrides:{...overrides,...pose.overrides}})
  })
}
export function droneBeamDemo():Group {
  const angle=14*Math.PI/180
  const from={x:-Math.cos(angle),y:Math.sin(angle)}, to={x:-from.x,y:-from.y}
  return {id:'drone-beam',name:'无人机 · 远距脉冲',tracks:beamTracks(from,to,.84,0,.84)}
}
const BEAM_FOLDER={id:'unitgroup-laser',name:'光束部件'}
const MAGIC_FOLDER={id:'unitgroup-magicBullet',name:'魔法子弹部件'}
function builtinLibrary(kinds: PresetId[]) {
  const unitGroups:UnitGroup[] = kinds.filter(k=>!isBeamKind(k)&&!isMagicKind(k)).map(kind => ({ id:'unitgroup-'+kind, name:KINDS[kind][0], kind }))
  if(kinds.some(isBeamKind))unitGroups.push(BEAM_FOLDER)
  if(kinds.some(isMagicKind))unitGroups.push(MAGIC_FOLDER)
  const units = kinds.map(kind => ({ ...newUnit(kind,kind), group:isBeamKind(kind)?BEAM_FOLDER.id:isMagicKind(kind)?MAGIC_FOLDER.id:'unitgroup-'+kind }))
  return { unitGroups, units }
}

/** Shared flight pose and timing, independent material overrides. Impact and charge reuse existing units. */
export function magicBulletDemo():Group {
  const angle=-12, scale=1.10, shape=1, y=.03
  const r=angle*Math.PI/180, d=.84*shape*scale
  const from={x:-d*Math.cos(r),y:y-d*Math.sin(r)}
  const to={x:d*Math.cos(r),y:y+d*Math.sin(r)}
  const pose={x:0,y,scale,angle}
  return {id:'starfall',name:'紫晶 · 魔法子弹',tracks:[
    track('decal',0,.42,{...from,scale:.47,angle,overrides:{shape:.72,color:'#9d92ff',power:.75,opacity:.73}}),
    track('magic-trail',.26,.72,{...pose,overrides:{shape,width:.90,color:'#8da6ff',cloud:.74}}),
    track('magic-core',.26,.72,{...pose,overrides:{shape,color:'#b98bff'}}),
    track('ring',.94,.57,{...to,scale:.53,angle,overrides:{shape:.72,width:.26,color:'#ae8dff',opacity:.68}}),
    track('spark',.96,.82,{...to,scale:.73,angle,overrides:{count:20,shape:.94,width:.43,color:'#d5c0ff',power:.85}}),
  ]}
}
/** 火焰仅保存火本身；烟尘与余烬复用现有烟雾/粒子材质，不复制单体。 */
export function volumeFireDemo():Group {
  return {id:'volume-fire-demo',name:'余烬 · 体积火焰',tracks:[
    track('smoke',.08,2.12,{x:0,y:-.73,scale:.82,overrides:{color:'#b0a69e',count:8,width:.63,shape:.68,opacity:.88,power:1.25,smokeDensity:2.4,smokeRise:2.6}}),
    track('volume-flame',0,1.75,{scale:1.04}),
    track('spark',.08,1.82,{x:0,y:-.31,scale:.86,overrides:{particleMotion:'ember',color:'#ffbd69',shape:.43,width:.42,count:25,opacity:.9,power:1.15,cloud:.12}}),
  ]}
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
    magicBulletDemo(),
    droneBeamDemo(),
    volumeFireDemo(),
    { id:'dawn-burst-demo', name:'爆裂黎明 · 扩散', tracks:[
      track('dawn-burst',0,.72,{id:'dawn-burst-main',scale:1.08}),
    ] },
  ] }
}

/** 恢复带有旧内置库的工程时只追加缺少的类型。导入单个 JSON 仍由 parseProject 原样解析。 */
function extendLibrary(p:Project):Project {
  const builtins=new Set(p.units.filter(u=>u.id===u.kind).map(u=>u.id))
  if(!['ribbon','ring','spark','smoke','decal','sheet'].every(id=>builtins.has(id)))return p
  const folders=p.unitGroups??[]
  const ids=new Set([...p.units,...folders,...p.groups,...p.groups.flatMap(g=>g.tracks)].map(item=>item.id))
  const added:PresetId[]=['flame','volume-flame',...BEAM_PARTS,...MAGIC_PARTS,'dawn-burst','eclipse',...forms]
  const exists=folders.some(g=>g.id===BEAM_FOLDER.id)
  const magicExists=folders.some(g=>g.id===MAGIC_FOLDER.id)
  const missing=added.filter(kind=>!p.units.some(u=>u.kind===kind) && !ids.has(kind)
    && (isBeamKind(kind)?exists||!ids.has(BEAM_FOLDER.id):isMagicKind(kind)?magicExists||!ids.has(MAGIC_FOLDER.id):!ids.has('unitgroup-'+kind)))
  if(!missing.length)return p
  const library=builtinLibrary(missing)
  const extra=library.unitGroups.filter(g=>!ids.has(g.id))
  return {...p,unitGroups:[...folders,...extra],units:[...p.units,...library.units]}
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
  if(!p.groups.some(g=>g.id==='drone-beam'))defaults.groups=defaults.groups.filter(g=>g.id!=='drone-beam')
  if(!p.groups.some(g=>g.id==='volume-fire-demo'))defaults.groups=defaults.groups.filter(g=>g.id!=='volume-fire-demo')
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

// 仅兼容旧文件。每份旧定义只拆一次，所有旧引用共享拆出的四个部件。
// 新 ID 必须稳定，同一份共享文件多次读取应具有相同版本。
function splitOldBeams(p:Project,ids:Set<string>,old:Unit[]) {
  function allocate(id:string) {
    const prefix=id.slice(0,110)
    let name=prefix
    for(let i=2;ids.has(name);i++)name=prefix+'-'+i
    ids.add(name)
    return name
  }
  const parts=new Map<string,Unit[]>()
  for(const original of old){
    const plain=original.id==='laser' && original.name==='激光'
    const units=BEAM_PARTS.map(kind=>{
      const id=allocate(plain?kind:original.id.slice(0,88)+'-'+kind)
      const name=(plain?'':original.name.slice(0,180)+' · ')+KINDS[kind][0]
      const look={...original.look}
      if(!spansBeam(kind))delete look.beamLength
      return {...original,id,kind,name,look}
    })
    parts.set(original.id,units)
  }
  p.units=p.units.flatMap(u=>parts.get(u.id)??[u])
  for(const group of p.groups){
    group.tracks=group.tracks.flatMap(t=>{
      const units=parts.get(t.unit)
      if(!units)return [t]
      const look={...units[1].look,...t.overrides}
      const d=beamLength(look)*t.scale, a=t.angle*Math.PI/180
      const start=-.71*(.52+.8*look.shape)*t.scale
      const point=(s:number)=>({x:t.x+s*Math.cos(a),y:t.y+s*Math.sin(a)})
      return units.map((u,i)=>{
        const part=BEAM_PARTS[i]
        const pose=aimBeam(point(start),point(start+d),t.scale,part)!
        const overrides={...t.overrides,...pose.overrides}
        if(!spansBeam(part))delete overrides.beamLength
        const id=part==='beam-core'?t.id:allocate(t.id.slice(0,88)+'-'+part)
        return {...t,...pose,id,unit:u.id,overrides}
      })
    })
    if(group.tracks.length>128)throw new Error('旧光束拆分后超过 128 条轨道，已保留原工程')
  }
  return parseProject(JSON.stringify(p))
}

/** Legacy whole projectile is migrated once; every reference uses the same pair of unit definitions. */
function splitOldMagic(p:Project,ids:Set<string>,old:Unit[]) {
  function allocate(id:string){
    const prefix=id.slice(0,110); let name=prefix
    for(let i=2;ids.has(name);i++)name=prefix+'-'+i
    ids.add(name);return name
  }
  const parts=new Map<string,Unit[]>()
  for(const u of old){
    const plain=u.id==='magicBullet' && u.name==='魔法子弹'
    parts.set(u.id,MAGIC_PARTS.map(kind=>({...u,kind,
      id:allocate(plain?kind:u.id.slice(0,88)+'-'+kind),
      name:(plain?'':u.name.slice(0,180)+' · ')+KINDS[kind][0],look:{...u.look}})))
  }
  p.units=p.units.flatMap(u=>parts.get(u.id)??[u])
  for(const g of p.groups){
    g.tracks=g.tracks.flatMap(t=>{
      const pair=parts.get(t.unit)
      if(!pair)return [t]
      // Tail first, then core. Same pose, duration, overrides; preserve original reference ID on core.
      return [pair[1],pair[0]].map(u=>({...t,unit:u.id,
        id:u.kind==='magic-core'?t.id:allocate(t.id.slice(0,88)+'-magic-trail'),
        overrides:{...t.overrides}}))
    })
    if(g.tracks.length>128)throw new Error('旧魔法子弹拆分后超过 128 条轨道，已保留原工程')
  }
  return parseProject(JSON.stringify(p))
}

// 工程导入和浏览器恢复使用同一个校验入口。
const finite = (v: unknown, a: number, b: number) => typeof v === 'number' && Number.isFinite(v) && v >= a && v <= b
export function parseProject(raw: string): Project {
  const p: Project = JSON.parse(raw)
  const valid = (s: unknown) => typeof s === 'string' && s.length > 0 && s.length <= 200
  function check(v: unknown) { if (!v) throw new Error('工作台工程格式、数值或单体引用无效') }
  check(p?.version === 1 && Array.isArray(p.units) && Array.isArray(p.groups) && p.groups.length && p.units.length)
  const ids = new Set<string>()
  const oldBeams:Unit[]=[]
  const oldMagic:Unit[]=[]
  const unique = (id: string) => { check(valid(id) && !ids.has(id)); ids.add(id) }
  if (p.unitGroups !== undefined) check(Array.isArray(p.unitGroups))
  const unitGroupIds = new Set<string>()
  const unitGroupMap = new Map<string, { parent?: unknown }>()
  for (const ug of p.unitGroups ?? []) {
    check(ug && typeof ug === 'object' && !Array.isArray(ug))
    unique(ug.id); check(valid(ug.name))
    if ((ug.kind as string)==='laser'){
      delete ug.kind
      if(ug.name==='激光')ug.name=BEAM_FOLDER.name
    }
    if ((ug.kind as string)==='magicBullet'){
      delete ug.kind
      if(ug.name==='魔法子弹')ug.name=MAGIC_FOLDER.name
    }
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
      if(key==='ringMotion'){check(kind==='ring' && (v==='burst'||v==='field'||v==='field-volume'));continue}
      if(key==='fieldHeight'){check(kind==='ring' && finite(v,0,.6));continue}
      if(key==='particleMotion'){check(kind==='spark' && (v==='burst'||v==='ember'));continue}
      if(key==='smokeDensity'||key==='smokeRise'){check(kind==='smoke' && finite(v,0,3));continue}
      if(key==='glow'||key==='shards'){ check(isEnergyKind(kind) && finite(v,0,1)); continue }
      if(key==='beamLength'){check(spansBeam(kind) && typeof v==='number' && Math.fround(v)>0 && Number.isFinite(Math.fround(v)));continue}
      if(key==='residualGain'){ check(finite(v,0,2)); continue }
      if(key==='fractal'||key==='fractalScale'){check(kind!=='dawn-burst' && finite(v,0,1));continue}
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
    const legacy=(u.kind as string)==='laser', legacyMagic=(u.kind as string)==='magicBullet'
    unique(u.id); check(valid(u.name) && typeof u.kind==='string' && (legacy || legacyMagic || Object.prototype.hasOwnProperty.call(KINDS,u.kind)))
    if(legacy)oldBeams.push(u)
    if(legacyMagic)oldMagic.push(u)
    validateLook(u.look,legacy?'beam-core':legacyMagic?'magic-core':u.kind,true)
    if (u.kind==='outline') validateOutline(u.outline)
    else check(u.outline === undefined)
    if (u.group !== undefined) check(typeof u.group === 'string' && unitGroupIds.has(u.group))
  }
  for (const g of p.groups) {
    unique(g.id); check(valid(g.name) && Array.isArray(g.tracks) && g.tracks.length <= 128)
    for (const t of g.tracks) {
      unique(t.id)
      const u=findUnit(p,t)
      const positionLimit=u && isBeamKind(u.kind)?3.40282346e38:2
      check(u && finite(t.start,0,10) && finite(t.life,.05,10) && finite(t.x,-positionLimit,positionLimit) && finite(t.y,-positionLimit,positionLimit)
        && finite(t.angle,-360,360) && finite(t.scale,.05,3) && typeof t.muted === 'boolean')
      validateLook(t.overrides,(u.kind as string)==='laser'?'beam-core':(u.kind as string)==='magicBullet'?'magic-core':u.kind)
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
  if(oldBeams.length)return splitOldBeams(p,ids,oldBeams)
  return oldMagic.length?splitOldMagic(p,ids,oldMagic):p
}
