import type { Resolved } from './presets'
import { formArea, isForm, isParticle } from './runtime/forms.ts'
import { beamEnvelope, isBeamKind } from './runtime/beam.ts'
import { magicEnvelope, isMagicKind } from './runtime/magic.ts'
import { FIRE_STEPS, fireEnvelope } from './runtime/volumeFire.ts'
import { PALETTE_BYTES, paletteKey, textureKey } from './ftxStyle.ts'

/** 单次释放的固定规格。配置和工程导入都不能改写上限。 */
export const MOBILE = Object.freeze({
  rows: 16, active: 8, calls: 4, instances: 48, triangles: 512,
  coverage: 2, warped: 1, reads: 4, volume: 6, bytes: 2 * 1024 ** 2,
})
export type Metric = keyof typeof MOBILE
export type Cost = Record<Metric,number>
export const FULL = Object.freeze({
  rows: 24, active: 12, calls: 6, instances: 96, triangles: 1024,
  coverage: 3, warped: 1.5, reads: 9, volume: 12, bytes: 4 * 1024 ** 2,
})
export const METRICS = Object.keys(MOBILE) as Metric[]
export const NAMES: Record<Metric,string> = {
  rows:'启用轨道', active:'活跃轨道', calls:'绘制次数', instances:'提交实例', triangles:'三角形',
  coverage:'覆盖估算', warped:'扭曲覆盖', reads:'采样估算', volume:'体积积分估算', bytes:'纹理驻留',
}
export const SPAN = 1.24
// 与顶点着色器共用 float32 的起止边界。先计算终点再量化，避免 0.1 + 0.6 在 GPU 上多画一帧。
export function activeAt(row:Pick<Resolved,'start'|'life'>, time:number) {
  const t=Math.fround(time)
  return t>=Math.fround(row.start) && t<Math.fround(row.start+row.life)
}
export function pixelRatio(width:number, height:number, zoom:number, deviceRatio:number, lite:boolean) {
  // 限制总像素和单位投影尺寸，放大镜不改变创作预算。
  const side = lite ? 720 : 1080
  return Math.min(deviceRatio, lite ? 1 : 1.6, Math.sqrt(side * side * 16/9 / (width * height)),
    side / (Math.min(width,height) * zoom))
}
export function particleCount(r:Resolved, lite:boolean) {
  if (!isParticle(r.kind)) return 1
  return lite ? Math.ceil(r.look.count * (r.kind === 'smoke' ? .4 : .55)) : r.look.count
}
export function segments(kind: Resolved['kind'],lite:boolean) {
  return kind==='ribbon' ? (lite?36:72) : kind==='ring' ? (lite?64:112) : 1
}
/** Same connected annulus + vertical curtain topology on all renderers. */
export function ringRadialSegments(row:Resolved):number {
  return row.kind==='ring'?(row.look.ringMotion==='field-volume'?4:row.look.ringMotion==='field'?3:1):1
}
function compatible(a:Entry,b:Entry) {
  return a.row.kind!=='outline' && b.row.kind!=='outline'
    && !a.row.look.stencil && !b.row.look.stencil
    && (a.row.kind===b.row.kind || (isBeamKind(a.row.kind) && isBeamKind(b.row.kind)) || (isMagicKind(a.row.kind) && isMagicKind(b.row.kind)))
    && ringRadialSegments(a.row)===ringRadialSegments(b.row)
    && a.imageKey===b.imageKey && a.row.look.blend===b.row.look.blend && a.instances===b.instances
}
/** 反选只改变模板测试值，模板写入的轮廓由图层和变换决定。 */
export function sameStencil(a:Resolved,b:Resolved) {
  return !!a.look.stencil && a.look.stencil===b.look.stencil && a.x===b.x && a.y===b.y
    && a.scale===b.scale && a.angle===b.angle
}
export type Resources = {
  textureBytes(id:string):number|null
  canIndex?(id:string):boolean
  stencilCost(id:string):{triangles:number;area:number}|null
}
export type Exclusion = {row:Resolved; at:number; reason:Metric|'texture'|'stencil'; requested:number}
type Entry = {
  row: Resolved
  instances:number
  triangles:number
  area:number
  maskArea:number
  maskTriangles:number
  bytes:number
  imageKey:string
  paletteKey?:string
  reads:number
  volume:number
}
type Report = {peak:Cost; time:Cost}
export type Plan = Report & {
  batches:Resolved[][]
  skipped:Exclusion[]
  textures:Set<string>
  ftx:FtxEstimate
  stencils:Set<string>
  lite:boolean
}
const zero = ():Cost => ({rows:0,active:0,calls:0,instances:0,triangles:0,coverage:0,warped:0,reads:0,volume:0,bytes:0})

// 按时间段取几何包络，透明区域也计入。单位为标准取景短边的平方。
// 调整顶点公式时必须同步此处。它不代表 GPU 计时或硬件实际执行的片元数。
function envelope(r:Resolved, count:number) {
  const {shape:s,width:w} = r.look
  if (isForm(r.kind)) return formArea(r.kind,s,w,count)
  switch(r.kind) {
    case 'eclipse': return 4
    case 'sheet': return 4*(.72+.5*s)**2
    case 'flame': return 4*(.39+.47*w)*(.67+.48*s)
    case 'volume-flame': return fireEnvelope(s,w)
    case 'dawn-burst': return 4*(.6+.65*s)**2
    case 'beam-core': case 'beam-flow': case 'beam-emitter': case 'beam-impact':
      return beamEnvelope(r.kind,r.look,r.scale,SPAN)
    // Two independent quads with the same flight trajectory. Only simultaneous coverage is charged.
    case 'magic-core': case 'magic-trail': return magicEnvelope(r.kind,w)
    case 'outline': {
      const e=r.outline?.params.expand
      const sx=Math.max(1,e?.xMin??1,e?.xMax??1), sy=Math.max(1,e?.yMin??1,e?.yMax??1)
      return sx*sy
    }
    case 'decal': return 4*(.24+.76*s)
    case 'ring': return Math.PI*(r.look.ringMotion==='field'||r.look.ringMotion==='field-volume'?1-(1-(.12+.12*w))**2:1.12**2-.53**2)*(.18+.82*s)
      +(r.look.ringMotion==='field-volume'?2*Math.PI*(r.look.fieldHeight??.24):0)
    case 'ribbon': {
      const angle = 1.2+2.45*s, half = .14+.29*w
      // 窄带两个三角形的底边不超过 2h，中心线弧长加两侧法线转动余量。
      return 2*half*(angle/Math.sin(angle/2)+half*2*Math.PI)
    }
    case 'smoke': return count*4*(.42*(.55+w)*1.29)**2
    case 'spark': {
      // Ember quads use the maximum width/length from the seeded vertex path.
      if(r.look.particleMotion==='ember'&&!r.look.texture)
        return 4*count*(.005+.013*w)*1.37*(.018+.050*w)*1.33
      const stars=Math.ceil(count/7), hw=(.004+.017*w)*1.45
      const chip=hw*(.024+.22*w)*1.32*1.18
      const star=(4.8*hw)**2
      if(r.look.texture)return 4*(stars*star+(count-stars)*chip)
      // A seeded role offset bounds main comets to ceil(count/4) and star glints to ceil(count/7).
      // Count both possible maxima conservatively, even when roles overlap.
      const dust=chip*1.05, comet=chip*2.1*2.8
      return 4*(count*dust+stars*Math.max(0,star-dust)+Math.ceil(count/4)*(comet-dust))
    }
  }
}

function measure(e:Entry[][]):Report {
  const peak=zero(), time=zero()
  const starts = new Set<number>(), slots = new Set<string>(), palettes = new Set<string>()
  for (const batch of e) for (const item of batch) {
    const {row,bytes}=item
    peak.rows++
    starts.add(row.start)
    if(bytes && !slots.has(item.imageKey)){
      slots.add(item.imageKey)
      peak.bytes+=bytes
    }
    if(item.paletteKey && !palettes.has(item.paletteKey)){
      palettes.add(item.paletteKey)
      peak.bytes+=PALETTE_BYTES
    }
  }
  // 轨道结束只会移除活跃批次或合并模板区段。扫描起点即可覆盖峰值。
  for (const t of [...starts].sort((a,b)=>a-b)) {
    const now=zero()
    let stencil:Resolved|undefined
    for(const batch of e){
      let active=false
      for(const item of batch){
        const {row,area,reads}=item
        if(!activeAt(row,t))continue
        active=true
        now.active++
        // 批内按原顺序压紧活跃轨道，未到起点或已结束的实例不提交。
        now.instances+=item.instances
        now.triangles+=item.triangles
        now.coverage+=area
        now.warped+=row.look.warp>0 ? area : 0
        now.reads+=area*reads
        now.volume+=area*item.volume
      }
      if(!active)continue
      now.calls++
      const {row,maskArea,maskTriangles}=batch[0]
      // 无模板和未播放的批次都不会改动模板位。
      if(row.look.stencil && (!stencil || !sameStencil(stencil,row))){
        stencil=row
        now.calls+=2
        now.coverage+=maskArea
        now.triangles+=maskTriangles
      }
    }
    for(const k of METRICS)if(now[k]>peak[k]){peak[k]=now[k];time[k]=t}
  }
  return {peak,time}
}

// 比较时对同一组有素材的轨道估算，不因某个方案超限而悄悄少算被跳过的轨道。
export function estimateFtx(rows:Resolved[],lite:boolean,resources:Resources) {
  const frames=new Set<string>(), caches=new Set<string>(), palettes=new Set<string>()
  const spans:{row:Resolved;area:number}[]=[]
  let cachedBytes=0, liveBytes=0, livePeak=0, peakTime=0
  for(const row of rows){
    const l=row.look
    if(row.muted || !l.texture)continue
    const bytes=resources.textureBytes(l.texture)
    if(!bytes)continue
    const cache=textureKey(l,false)
    const supported=resources.canIndex?.(l.texture)!==false
    if(!caches.has(cache)){
      caches.add(cache)
      cachedBytes+=bytes
      if(!supported)liveBytes+=bytes
    }
    if(!supported) continue
    if(!frames.has(l.texture)){frames.add(l.texture);liveBytes+=bytes}
    palettes.add(paletteKey(l))
    spans.push({row,area:envelope(row,particleCount(row,lite))*(row.scale/(2*SPAN))**2})
  }
  for(const {row} of spans){
    let area=0
    for(const span of spans)if(activeAt(span.row,row.start))area+=span.area
    if(area>livePeak){livePeak=area;peakTime=row.start}
  }
  return {cachedBytes,liveBytes:liveBytes+palettes.size*PALETTE_BYTES, variants:caches.size,
    palettes:palettes.size,livePeak,peakTime}
}
type FtxEstimate=ReturnType<typeof estimateFtx>

/** 每次编辑时先预留预算，再生成 GPU 批次。轨道从上到下竞争剩余额度，整段接纳或整段排除。 */
export function planBudget(rows:Resolved[],lite:boolean,resources:Resources):Plan {
  const cap=lite?MOBILE:FULL
  const batches:Entry[][]=[], skipped:Exclusion[]=[]
  const textures=new Set<string>(), stencils=new Set<string>()
  let report:Report={peak:zero(),time:zero()}
  for(const input of rows) {
    if(input.muted)continue
    const row=input.look.liveFtx && input.look.texture && resources.canIndex?.(input.look.texture)===false
      ? {...input,look:{...input.look,liveFtx:false}} : input
    const {look:l}=row
    if(report.peak.rows>=cap.rows){
      skipped.push({row,at:row.start,reason:'rows',requested:cap.rows+1})
      continue
    }
    const bytes=l.texture?resources.textureBytes(l.texture):row.kind==='sheet'?null:0
    if(bytes===null) {
      skipped.push({row,at:row.start,reason:'texture',requested:0})
      continue
    }
    const stencil=l.stencil?resources.stencilCost(l.stencil):null
    if(l.stencil && !stencil){
      skipped.push({row,at:row.start,reason:'stencil',requested:0})
      continue
    }
    const instances=particleCount(row,lite)
    const scale=(row.scale/(2*SPAN))**2
    const entry:Entry={
      row,instances,bytes,
      imageKey:l.texture?textureKey(l):'',
      paletteKey:l.texture&&l.liveFtx?paletteKey(l):undefined,
      area:envelope(row,instances)*scale,maskArea:2*(stencil?.area??0)*scale,
      triangles:row.kind==='outline'?Math.max(1,(row.outline?.outline.length??3)-2):2*instances*segments(row.kind,lite)*ringRadialSegments(row),
      maskTriangles:2*(stencil?.triangles??0),
      reads:(l.texture?(l.liveFtx?2:1):0)+((l.cloud>0||(!l.texture&&(l.fractal??0)>0))?(lite?1:2)*(row.kind==='smoke'&&!l.texture&&l.cloud>0?2:1):0),
      volume:row.kind==='volume-flame'?(lite?FIRE_STEPS.lite:FIRE_STEPS.full):0,
    }
    const last=batches[batches.length-1]
    const merge=last && compatible(last[0],entry)
    if(merge)last.push(entry)
    else batches.push([entry])
    const next=measure(batches)
    const reason=METRICS.find(k=>next.peak[k]>cap[k])
    if(reason){
      const at=reason==='bytes'?row.start:next.time[reason]
      skipped.push({row,reason,requested:next.peak[reason],at})
      if(merge)last.pop()
      else batches.pop()
      continue
    }
    report=next
    if(l.texture)textures.add(entry.imageKey)
    if(l.stencil)stencils.add(l.stencil)
  }
  return {...report,lite,skipped,textures,stencils,ftx:estimateFtx(rows,lite,resources),
    batches:batches.map(b=>b.map(item=>item.row))}
}
