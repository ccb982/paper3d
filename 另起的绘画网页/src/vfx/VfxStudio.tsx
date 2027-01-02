import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent as HtmlDragEvent, type KeyboardEvent as KeyEvent, type PointerEvent as DragEvent, type ReactNode } from 'react'
import { useAppStore } from '../stores/useAppStore'
import { ENERGY_DEFAULTS, KINDS, STORAGE, clamp, duration, factory, findUnit, isEnergyKind, newUnit, parseProject, resolve, track, uid, upgradeDemo,
  mergeOutlineOverrides, resolveOutline, starOutline,
  type Group, type Look, type OutlineOverrides, type OutlineParams, type OutlineSpec, type PresetId, type Project, type Track, type Unit, type UnitGroup } from './presets'
import { parseImportUnits } from './unitImport'
import { foldFieldVariants } from './legacyField'
import { openSharedProject, type SharedWriter } from './sharedStore'
import { PreviewRenderer } from './preview/PreviewRenderer'
import { STUDIO_CLOUD_BASELINE } from './cloud/StudioCloud'
import { importStudioFtx, listImportedFtx, restoreStudioFtx, studioTextureBytes, studioStencilCost, studioPalette, canIndex } from './studioTextures'
import { replacements } from './ftxStyle'
import { planBudget, SPAN } from './budget'
import { beamLength, isBeamKind, spansBeam } from './runtime/beam'
import { beamAssembly, retargetBeam } from './beamGroup'
import { BudgetPanel, describe } from './BudgetPanel'
import { listTextureSlots } from './texturePool'
import { shiftTiming, type Timing, type TimingMode } from './timeline'
import { StageTransform, type PoseDraft } from './StageTransform'
import { DEFAULT_WARP, WARP_MODES, type WarpMode } from './runtime/warpModes'
import { isParticle } from './runtime/forms'
import { FRACTAL_SCALE } from './runtime/fractal'
import './studio.css'

const icons: Record<PresetId, string> = {
  eclipse:'M32 19A12 12 0 1 1 8 19A12 12 0 1 1 32 19M11 19A9 9 0 0 1 24 11M20 1V5M20 33V37M2 19H7M33 19H38M6 5L10 9M30 29L34 33M6 33L10 29M30 9L34 5',
  arc:'M30 2L15 16L23 16L8 36L28 18L22 18Z M18 20L8 19L4 12 M15 27L26 26L34 31',
  'shock-jet':'M20 2L25 10L20 16L15 10Z M20 16L27 24L20 34L13 24Z M6 33Q14 25 11 15 M34 33Q26 25 29 15',
  frost:'M20 2V36 M5 10L35 28 M5 28L35 10 M14 5L20 11L26 5 M14 33L20 27L26 33 M5 17L12 14L11 7 M29 31L28 24L35 21 M5 21L12 24L11 31 M29 7L28 14L35 17',
  splash:'M3 12Q11 25 13 7Q18 32 26 8Q28 22 37 12L30 29Q20 35 10 29Z M11 26Q20 30 29 26 M4 6L6 8 M21 4V8 M36 5L34 8',
  helix:'M7 32C38 30 38 21 19 19S2 6 31 4 M29 34C1 33 3 24 17 22S37 8 14 4 M10 29L7 32L11 35',
  'hex-shell':'M20 2L35 10L35 28L20 36L5 28L5 10Z M20 11L27 15V23L20 27L13 23V15Z M20 2V11 M20 27V36 M5 10L13 15 M35 10L27 15 M5 28L13 23 M35 28L27 23',
  fault:'M2 25L14 18L8 14L19 16L25 4L24 15L38 10L28 19L36 25L22 21L19 34L16 23Z M3 31L12 26 M28 29L33 34',
  chips:'M4 21L14 14L24 22L20 34L7 30Z M4 21L16 24L20 34 M16 24L14 14 M21 7L32 3L36 14L26 17Z M21 7L30 10L36 14 M30 10L32 3 M30 26L35 22L38 29Z',
  petals:'M4 33Q16 30 21 20 M10 30Q3 17 19 13L28 13Q31 29 10 30Z M24 7Q32 2 37 8Q29 13 24 7Z M28 31Q31 24 36 25Q36 31 28 31Z',
  bubbles:'M23 22A10 10 0 1 1 3 22A10 10 0 1 1 23 22 M7 21Q8 16 13 16 M34 10A6 6 0 1 1 22 10A6 6 0 1 1 34 10 M36 28A3 3 0 1 1 30 28A3 3 0 1 1 36 28',
  'dawn-burst':'M2 19L14 16L7 7L17 13L21 2L23 15L35 9L27 17L39 20L25 23L31 34L21 27L16 37L15 25L5 29L12 22Z M4 13L9 15M30 25L36 28M27 10L30 4',
  ribbon:'M3 28Q8 5 37 7Q16 10 3 28ZM6 30Q22 29 36 13Q30 26 6 30Z M4 21Q9 7 23 5',
  ring:'M2 24C0 16 28 5 37 13S9 34 2 24Z M6 22C5 18 30 8 33 15S9 29 6 22Z M20 6L20 31',
  spark:'M21 1L23 15L34 19L23 21L19 36L17 21L5 19L17 15Z M10 9L4 4 M32 8L35 5 M30 28L36 33 M9 26L4 30',
  smoke:'M9 29C-2 27 4 15 10 17C7 8 23 3 26 15C39 12 39 29 28 29Z M11 17Q17 16 17 23 M22 25Q25 19 32 21',
  decal:'M20 2L36 19L20 36L4 19Z M8 7L32 7L32 31L8 31Z M20 10L29 19L20 28L11 19Z',
  sheet:'M5 6H35V32H5Z M6 28L16 16L22 22L26 17L34 27 M24 12L26 12',
  outline:'M20 4L26 12L35 13L28 20L30 29L20 25L10 29L12 20L5 13L14 12Z M20 14L24 19L20 24L16 19Z',
  flame:'M20 35C6 35 3 23 12 12Q12 19 16 19C13 11 23 9 20 2Q31 8 27 19L32 14C39 29 28 35 20 35Z M20 35Q10 30 21 19Q21 24 25 26Q28 31 20 35Z',
  'volume-flame':'M20 2Q32 10 28 17Q38 26 28 34Q14 39 8 28Q3 17 14 10Q11 22 20 19Q25 13 20 2Z M19 22Q28 27 22 34Q11 31 19 22Z',
  'beam-emitter':'M13 6L20 18L13 31L6 18Z M18 4Q33 18 18 33 M13 18H39 M25 7L29 12M29 25L25 30',
  'beam-core':'M3 25L33 8L7 29Z M11 30L37 14 M2 20L23 8',
  'beam-flow':'M3 16L14 11 M18 9L30 4 M8 28L19 22 M24 20L37 14 M18 16L25 13L21 20 M9 15L15 18L12 24',
  'beam-impact':'M17 16L22 2L23 16L37 21L23 22L18 36L17 22L3 18Z M6 7L11 12M31 28L35 31M26 11L33 6M10 25L5 30',
  'magic-core':'M18 19A9 9 0 1 0 36 19A9 9 0 1 0 18 19Z M26 12L28 17L33 19L28 21L26 26L24 21L20 19L24 17Z',
  'magic-trail':'M35 8Q21 13 3 15Q23 16 35 19Q18 22 3 23Q19 25 35 30 M29 13L9 19L29 25',
}
function Glyph({kind,color}:{kind:PresetId;color:string}){
  return <svg className="vs-glyph" viewBox="0 0 40 38" fill="none" stroke={color} strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true"><path d={icons[kind]}/></svg>
}
function Slider({label,value,on,min=0,max=1,step=.01,unit=''}:{
  label:string;value:number;on:(n:number)=>void;min?:number;max?:number;step?:number;unit?:string
}){
  return <label className="vs-slider"><span>{label}</span><input type="range" aria-label={label} value={value}
    onChange={e=>on(+e.target.value)} min={min} max={max} step={step}
    style={{'--progress':(value-min)*100/(max-min)+'%'} as CSSProperties}/><output>{value.toFixed(step===1?0:2)}{unit}</output></label>
}
function BeamDistance({label,value,on,fit}:{label:string;value:number;on:(n:number)=>void;fit:()=>void}){
  const [draft,setDraft]=useState<string|null>(null)
  const valid=(n:number)=>Math.fround(n)>0&&Number.isFinite(Math.fround(n))
  return <div className="vs-beam-distance">
    <div className="vs-line"><label>{label}
      <input type="number" aria-label={label} value={draft??Number(value.toPrecision(6))} min={0} step="any"
        aria-invalid={draft!==null&&!valid(Number(draft))}
        onChange={e=>{setDraft(e.target.value);if(valid(e.target.valueAsNumber))on(e.target.valueAsNumber)}}
        onBlur={()=>setDraft(null)} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur()}}/>
    </label><button onClick={fit} title="调整舞台缩放以查看两端">取景</button></div>
    <div className="vs-line">{[2,6.5,12].map(n=><button key={n} className={Math.abs(value-n)<.0001?'on':''}
      onClick={()=>on(n)}>{n}</button>)}<button title="长度翻倍" disabled={!valid(value*2)} onClick={()=>on(value*2)}>×2</button></div>
  </div>
}
function WarpControls({look,onMode,onAmount}:{look:Look;onMode:(mode:WarpMode)=>void;onAmount:(amount:number)=>void}){
  const selected=look.warpMode??DEFAULT_WARP
  return <div className="vs-warp-controls">
    <div className="vs-warp-options" role="group" aria-label="扭曲样式">
      {(Object.keys(WARP_MODES) as WarpMode[]).map(mode=><button key={mode} type="button"
        className={selected===mode?'on':''} aria-pressed={selected===mode}
        onClick={()=>onMode(mode)}>{WARP_MODES[mode].label}</button>)}
    </div>
    <p className="vs-warp-hint">{WARP_MODES[selected].hint}</p>
    <Slider label="UV 扭曲" value={look.warp} on={onAmount}/>
  </div>
}
function FtxControls({look,on}:{look:Look;on:(patch:Partial<Look>,key?:string)=>void}){
  const [selected,select]=useState<number>()
  const texture=look.texture
  const palette=studioPalette(texture)
  const current=palette?.find(c=>c.id===selected)??palette?.[0]
  if(!palette||!current)return <p>没有可编辑的调色板，使用缓存播放。</p>
  const colors=replacements(look)
  const changed=Object.keys(colors).length
  const value=colors[current.id]??current.hex
  const gain=look.residualGain??1
  const update=(hex?:string)=>{
    const next={...colors}
    if(hex && hex!==current.hex)next[current.id]=hex
    else delete next[current.id]
    on({palette:{texture,colors:next}},hex?'palette'+current.id:'')
  }
  return <div className="vs-ftx">
    <button type="button" role="switch" aria-checked={!!look.liveFtx} aria-label="实时合成"
      className={'vs-ftx-toggle'+(look.liveFtx?' on':'')} onClick={()=>on({liveFtx:!look.liveFtx},'')}>
      实时合成<span className="vs-spacer"/><small>{look.liveFtx?'已开启':'已关闭'}</small><i/>
    </button>
    {look.liveFtx?<>
      <p>选色块，再点下方颜色替换。关闭后保留配色。</p>
      <div className="vs-ftx-grid" role="group" aria-label="FTX 基础色">
        {palette.map(c=><button type="button" key={c.id} aria-label={'色区 '+c.id} aria-pressed={current.id===c.id}
          style={{backgroundColor:colors[c.id]??c.hex}} className={colors[c.id]?'edited':''}
          title={'色区 '+c.id+' · '+c.hex.toUpperCase()+' · '+c.count+' 像素'} onClick={()=>select(c.id)}/>)}
      </div>
      <div className="vs-line">
        <small>#{current.id}</small>
        <label className="vs-picker"><input type="color" aria-label="替换基础色" value={value}
          onChange={e=>update(e.target.value)}/>{value.toUpperCase()}</label>
        <button type="button" disabled={!colors[current.id]} onClick={()=>update()}>还原此色</button>
      </div>
      <Slider label="残差强度" max={2} value={gain} on={residualGain=>on({residualGain})}/>
      <p>0 看纯底色，1 保留原细节，2 加强细节。{look.tint>0?'看原配色可将着色比例调为 0。':''}</p>
      <div className="vs-line"><small>已换 {changed} 色</small><span className="vs-spacer"/>
        <button type="button" disabled={!changed&&gain===1}
          onClick={()=>on({palette:{texture,colors:{}},residualGain:1},'')}>恢复原图</button>
      </div>
    </>:<p>缓存播放 · 1 次采样{changed||gain!==1?' · 已保留调色':' · 开启可换色和调残差'}</p>}
  </div>
}
type MaskLayer={id:string;name:string}
type RegionMap=Record<string,readonly { boundary: readonly (readonly { x:number; y:number }[])[] }[]>
function OutlineControls({spec,masks,regions,onChange}:{
  spec:OutlineSpec; masks:MaskLayer[]; regions:RegionMap; onChange:(patch:OutlineOverrides)=>void
}){
  const p=spec.params
  const dist=(distortion:Partial<OutlineParams['distortion']>)=>onChange({distortion})
  const rot=(rotation:Partial<OutlineParams['rotation']>)=>onChange({rotation})
  const exp=(expand:Partial<OutlineParams['expand']>)=>onChange({expand})
  const pick=(layerId:string)=>{
    if(!layerId)return onChange({geometry:{sourceLayerId:'',outline:starOutline()}})
    const ring=regions[layerId]?.[0]?.boundary?.[0]
    if(!ring || ring.length<3)return
    onChange({geometry:{sourceLayerId:layerId,outline:ring.map(q=>({x:q.x,y:q.y}))}})
  }
  const deg=(v:number)=>Math.round(v*180/Math.PI)
  return <>
    <div className="vs-line">
      <select aria-label="轮廓来源图层" value={spec.sourceLayerId} onChange={e=>pick(e.target.value)}>
        <option value="">内置星形轮廓</option>
        {spec.sourceLayerId&&!masks.find(m=>m.id===spec.sourceLayerId)&&<option value={spec.sourceLayerId}>轮廓图层已离线</option>}
        {masks.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}
      </select>
    </div>
    {!masks.length&&<p>绘画页刷新区域后可绑定图层轮廓</p>}
    <h4>初始旋转</h4>
    <Slider label="最小" unit="°" min={-360} max={360} step={1} value={deg(p.rotation.min)} on={v=>rot({min:v*Math.PI/180})}/>
    <Slider label="最大" unit="°" min={-360} max={360} step={1} value={deg(p.rotation.max)} on={v=>rot({max:v*Math.PI/180})}/>
    <h4>扩张倍率</h4>
    <Slider label="X 最小" min={.5} max={4} step={.1} value={p.expand.xMin} on={xMin=>exp({xMin})}/>
    <Slider label="X 最大" min={.5} max={4} step={.1} value={p.expand.xMax} on={xMax=>exp({xMax})}/>
    <Slider label="Y 最小" min={.5} max={4} step={.1} value={p.expand.yMin} on={yMin=>exp({yMin})}/>
    <Slider label="Y 最大" min={.5} max={4} step={.1} value={p.expand.yMax} on={yMax=>exp({yMax})}/>
    <Slider label="时长" unit="s" min={.05} max={3} step={.05} value={p.expand.duration} on={duration=>exp({duration})}/>
    <div className="vs-line"><select aria-label="扩张缓动" value={p.expand.easing} onChange={e=>exp({easing:e.target.value as 'linear'|'easeOut'})}>
      <option value="easeOut">缓动 · 缓出</option><option value="linear">缓动 · 线性</option>
    </select></div>
    <h4>扭曲</h4>
    <Slider label="振幅" min={0} max={.1} step={.001} value={p.distortion.amplitude} on={amplitude=>dist({amplitude})}/>
    <Slider label="频率" min={1} max={30} step={.5} value={p.distortion.frequency} on={frequency=>dist({frequency})}/>
    <Slider label="随机幅度" min={0} max={1} step={.05} value={p.distortion.randomRange} on={randomRange=>dist({randomRange})}/>
    <div className="vs-line"><button className={p.spinWhileExpand?'on':''} onClick={()=>onChange({spinWhileExpand:!p.spinWhileExpand})}>
      外扩时继续旋转 · {p.spinWhileExpand?'开':'关'}</button></div>
    {p.spinWhileExpand&&<Slider label="转速" unit="°/s" min={0} max={360} step={5} value={Math.round(p.spinSpeed*180/Math.PI)} on={v=>onChange({spinSpeed:v*Math.PI/180})}/>}
  </>
}
type LayoutState={left:number;right:number;bottom:number}
const LAYOUT_KEY='ftx-studio-layout-v1'
function defaultLayout():LayoutState{
  const h=typeof window==='undefined'?900:window.innerHeight
  return {left:222,right:272,bottom:Math.round(clamp(h*.31,176,310))}
}
function loadLayout():LayoutState{
  try{
    const raw=localStorage.getItem(LAYOUT_KEY)
    const data=raw?JSON.parse(raw):null
    const def=defaultLayout()
    if(data&&typeof data==='object'){
      return {
        left:Math.round(clamp(Number(data.left)||def.left,170,480)),
        right:Math.round(clamp(Number(data.right)||def.right,220,520)),
        bottom:Math.round(clamp(Number(data.bottom)||def.bottom,130,600)),
      }
    }
  }catch{/* 忽略损坏的布局缓存 */}
  return defaultLayout()
}
function initial(){
  try {
    const data=localStorage.getItem(STORAGE)
    if(data) return {p:upgradeDemo(foldFieldVariants(parseProject(data))),error:''}
  } catch { return {p:factory(),error:'原工程无法读取，已保留本地副本。可导入工程恢复。'} }
  return {p:factory(),error:''}
}
const swatches=['#53f6ff','#5993ff','#bd73ff','#ff538b','#ff762d','#ffdf86','#63ffd1','#ffffff']
const resources={textureBytes:studioTextureBytes,stencilCost:studioStencilCost,canIndex}
const fields:Record<keyof Look,string>={
  color:'主色',power:'亮度',opacity:'透明度',warp:'扭曲强度',warpMode:'扭曲样式',cloud:'云调制',shape:'形态',width:'宽度',
  count:'数量',texture:'FTX',stencil:'模板',invert:'反选',tint:'着色比例',blend:'混合',
  palette:'色区替换',liveFtx:'实时合成',residualGain:'残差强度',glow:'辉光',shards:'碎片密度',
  beamLength:'束长',ringMotion:'环形模式',fieldHeight:'法向升程',particleMotion:'发射模式',smokeDensity:'烟雾浓度',smokeRise:'烟羽升程',
  fractal:'共享云纹细节',fractalScale:'云纹尺度',
}
type TimingDraft={id:string;timing:Timing;axis:number}
type TimingDrag={
  pointer:number;target:HTMLButtonElement;project:Project;group:Group;track:Track
  mode:TimingMode;x:number;y:number;secondsPerPixel:number;axis:number
  playing:boolean;moving:boolean;timing:Timing
}
const timelineSpan=(end:number)=>Math.min(20,Math.max(1,Math.ceil(end*1.25*2)/2))
const sameTiming=(a:Timing,b:Timing)=>a.start===b.start&&a.life===b.life
type TreeDrag={kind:'unit'|'folder';id:string}
type TreeMenu={x:number;y:number;kind:'unit'|'folder'|'root';id?:string}
type TreeRename={type:'unit'|'folder';id:string;value:string}
type HoverPreview={track:Track;left:number;top:number;width:number}
type Surface='stage'|'hover'|'dialog'
type Panel='time'|'pose'|'look'
const panelTitles={
  time:['时间','M12 4a8 8 0 1 0 .01 0 M12 7v5l3 2'],
  pose:['位置与大小','M3 9V4h5 M16 4h5v5 M21 15v5h-5 M8 20H3v-5 M8 12h8 M12 8v8'],
  look:['外观与素材','M12 3a9 9 0 1 0 0 18c3 0 0-5 3-5h2c6 0 5-13-5-13Z M8 9h.2 M12 7h.2 M16 9h.2 M7 13h.2'],
}
function SubTools({items,value,onChange}:{items:string[];value:string;onChange:(next:string)=>void}){
  return <div className="vs-subtools">{items.map(item=><button key={item} type="button"
    aria-pressed={value===item} className={value===item?'on':''} onClick={()=>onChange(item)}>{item}</button>)}</div>
}

export function VfxStudio({onClose}:{onClose:()=>void}){
  const [start]=useState(initial)
  const [p,setP]=useState(start.p)
  const [gid,setGid]=useState(p.groups[0].id)
  const group=p.groups.find(g=>g.id===gid)??p.groups[0]
  const [rid,setRid]=useState(group.tracks[0]?.id)
  const row=group.tracks.find(t=>t.id===rid)??group.tracks[0]
  const unit=row?findUnit(p,row):null
  const [source,setSource]=useState(false)
  const [single,setSingle]=useState(false)
  const [lite,setLite]=useState(true)
  const [noise,setNoise]=useState(false)
  const [fixed,setFixed]=useState(false)
  const [playing,setPlaying]=useState(true)
  const [loop,setLoop]=useState(true)
  const [speed,setSpeed]=useState(.65)
  const [zoom,setZoom]=useState(1)
  const [light,setLight]=useState(false)
  const [notice,setNotice]=useState(start.error)
  const [saved,setSaved]=useState(!start.error)
  const sharedWrite=useRef<SharedWriter>()
  const [shared,setShared]=useState(false)
  const [sharedReady,setSharedReady]=useState(false)
  const [layout,setLayout]=useState<LayoutState>(loadLayout)
  const [resizing,setResizing]=useState<keyof LayoutState|null>(null)
  const layoutRef=useRef<HTMLDivElement>(null)
  const layoutDrag=useRef<{mode:keyof LayoutState;pointer:number;startX:number;startY:number;
    base:LayoutState;width:number;height:number;el:HTMLDivElement}|null>(null)
  const [error,setError]=useState('')
  const [slots,setSlots]=useState(listImportedFtx)
  const [tab,setTab]=useState('stage')
  const [stats,setStats]=useState({visible:0,calls:0,instances:0,warning:''})
  const [previewTrack,setPreviewTrack]=useState<Track|null>(null)
  const [hoverPreview,setHoverPreview]=useState<HoverPreview|null>(null)
  const [linkedUnitId,setLinkedUnitId]=useState<string|null>(null)
  const trackHoverRef=useRef<string|null>(null)
  const suppressLibraryScroll=useRef<number|undefined>(undefined)
  const [previewWarning,setPreviewWarning]=useState('')
  const [history,setHistory]=useState<{past:Project[],future:Project[]}>({past:[],future:[]})
  const [timingDraft,setTimingDraft]=useState<TimingDraft|null>(null)
  const [panel,setPanel]=useState<Panel|null>(null)
  const [poseTool,setPoseTool]=useState('移动')
  const [lookTool,setLookTool]=useState('颜色')
  const [collapsedUnitGroups,setCollapsedUnitGroups]=useState<Record<string,boolean>>({})
  const [treeRename,setTreeRename]=useState<TreeRename|null>(null)
  const [treeMenu,setTreeMenu]=useState<TreeMenu|null>(null)
  const [addMenu,setAddMenu]=useState<{x:number;y:number;folderId:string|null;kind:PresetId|null}|null>(null)
  const [dropTarget,setDropTarget]=useState<string|null>(null)
  const dragRef=useRef<TreeDrag|null>(null)
  const [poseDraft,setPoseDraft]=useState<PoseDraft|null>(null)
  const editingPose=panel==='pose'&&!source&&!!row&&!noise
  const draft=editingPose&&poseDraft?.row===row?poseDraft?.pose:undefined
  const timingDrag=useRef<TimingDrag|null>(null)
  const scrubPointer=useRef<number|null>(null)
  const lastEdit=useRef({key:'',time:0})
  const stageSurface=useRef<HTMLDivElement>(null)
  const previewSurface=useRef<HTMLDivElement>(null)
  const hoverSurface=useRef<HTMLDivElement>(null)
  const hoverTimer=useRef<number>()
  const previewDialog=useRef<HTMLDialogElement>(null)
  const cancelPreviewButton=useRef<HTMLButtonElement>(null)
  const moveCanvas=useRef<(surface:Surface)=>void>(()=>{})
  const renderer=useRef<PreviewRenderer|null>(null)
  const file=useRef<HTMLInputElement>(null)
  const resetDialog=useRef<HTMLDialogElement>(null)
  const ftx=useRef<HTMLInputElement>(null)
  const unitJsonInput=useRef<HTMLInputElement>(null)
  const sheetFtxInput=useRef<HTMLInputElement>(null)
  const unitImportTarget=useRef<{folderId:string|null;kind:PresetId|null}|null>(null)
  const sheetImportTarget=useRef<{folderId:string|null}|null>(null)
  const scrub=useRef<HTMLInputElement>(null)
  const timeline=useRef<HTMLDivElement>(null)
  const display=useRef<HTMLOutputElement>(null)
  const pos=useRef(.4)
  const previewPos=useRef(0)
  const previewLife=useRef(0)
  const dirty=useRef(true)
  const wake=useRef<()=>void>(()=>{})
  const invalidate=()=>{dirty.current=true;wake.current()}
  const current=useRef({p,row,source})
  current.current={p,row,source}
  useEffect(()=>{try{localStorage.setItem(LAYOUT_KEY,JSON.stringify(layout))}catch{/* 布局缓存失败不影响使用 */}},[layout])
  useEffect(()=>{
    const fit=()=>setLayout(l=>{
      const nl=Math.round(Math.min(l.left,Math.max(170,Math.min(480,window.innerWidth-220-320))))
      const nr=Math.round(Math.min(l.right,Math.max(220,Math.min(520,window.innerWidth-nl-320))))
      const nb=Math.round(Math.min(l.bottom,Math.max(130,Math.min(600,window.innerHeight-56-150))))
      return nl===l.left&&nr===l.right&&nb===l.bottom?l:{left:nl,right:nr,bottom:nb}
    })
    fit()
    window.addEventListener('resize',fit)
    return ()=>window.removeEventListener('resize',fit)
  },[])
  function startLayoutDrag(e:DragEvent<HTMLDivElement>,mode:keyof LayoutState){
    if(e.button!==0||!e.isPrimary)return
    e.preventDefault()
    try{e.currentTarget.setPointerCapture(e.pointerId)}catch{}
    const root=layoutRef.current?.getBoundingClientRect()
    layoutDrag.current={mode,pointer:e.pointerId,startX:e.clientX,startY:e.clientY,base:layout,
      width:root?.width??window.innerWidth,height:root?.height??window.innerHeight,el:e.currentTarget}
    setResizing(mode)
  }
  function moveLayoutDrag(e:DragEvent<HTMLDivElement>){
    const d=layoutDrag.current
    if(!d||d.pointer!==e.pointerId)return
    const dx=e.clientX-d.startX, dy=e.clientY-d.startY
    if(d.mode==='left'){
      const max=Math.max(170,Math.min(480,d.width-d.base.right-320))
      setLayout({...d.base,left:Math.round(clamp(d.base.left+dx,170,max))})
    }else if(d.mode==='right'){
      const max=Math.max(220,Math.min(520,d.width-d.base.left-320))
      setLayout({...d.base,right:Math.round(clamp(d.base.right-dx,220,max))})
    }else{
      const max=Math.max(130,Math.min(600,d.height-56-150))
      setLayout({...d.base,bottom:Math.round(clamp(d.base.bottom-dy,130,max))})
    }
  }
  function endLayoutDrag(e:DragEvent<HTMLDivElement>){
    const d=layoutDrag.current
    if(!d||d.pointer!==e.pointerId)return
    try{d.el.releasePointerCapture(e.pointerId)}catch{/* 已释放 */}
    layoutDrag.current=null
    setResizing(null)
  }
  function resetLayoutPanel(mode:keyof LayoutState){
    const def=defaultLayout()
    setLayout(l=>{
      const fitW=window.innerWidth, fitH=window.innerHeight
      if(mode==='left')return {...l,left:Math.round(clamp(def.left,170,Math.max(170,Math.min(480,fitW-l.right-320))))}
      if(mode==='right')return {...l,right:Math.round(clamp(def.right,220,Math.max(220,Math.min(520,fitW-l.left-320))))}
      return {...l,bottom:Math.round(clamp(def.bottom,130,Math.max(130,Math.min(600,fitH-56-150))))}
    })
  }
  const resizer=(mode:keyof LayoutState)=><div key={mode} className={'vs-resizer vs-resizer-'+mode+(resizing===mode?' dragging':'')}
    role="separator" aria-orientation={mode==='bottom'?'horizontal':'vertical'}
    aria-label={mode==='left'?'调整左侧单体库宽度':mode==='right'?'调整右侧属性栏宽度':'调整底部时间轴高度'}
    title="拖动调整大小，双击恢复默认"
    onPointerDown={e=>startLayoutDrag(e,mode)} onPointerMove={moveLayoutDrag}
    onPointerUp={endLayoutDrag} onPointerCancel={endLayoutDrag}
    onLostPointerCapture={e=>{if(layoutDrag.current?.pointer===e.pointerId){layoutDrag.current=null;setResizing(null)}}}
    onDoubleClick={()=>resetLayoutPanel(mode)}/>
  const liveGroup=useMemo(()=>{
    if(!timingDraft&&!draft)return group
    return {...group,tracks:group.tracks.map(t=>t.id===timingDraft?.id?{...t,...timingDraft.timing}
      :draft&&t===row?{...t,...draft}:t)}
  },[group,timingDraft,draft,row])
  const liveRow=liveGroup.tracks.find(t=>t.id===row?.id)??row
  const total=duration(liveGroup)
  // 拖轨道时保留原刻度和播放范围，组长的草稿变化不移动播放头。
  const axis=timingDraft?.axis??timelineSpan(total)
  const seekLimit=timingDraft?duration(group):total
  const state=useRef({playing,speed,loop,total,axis,fixed})
  state.current={playing,speed,loop,total,axis,fixed}
  const frames=useAppStore(s=>s.frameDataMap)
  const layers=useAppStore(s=>s.layers)
  const regions=useAppStore(s=>s.regionEntities)
  const textures=useMemo(()=>[...listTextureSlots(frames,layers).filter(s=>s.hasFtx),...slots],[frames,layers,slots])
  const plans=useMemo(()=>{
    const rows=liveGroup.tracks.map(t=>resolve(p,t))
    return {phone:planBudget(rows,true,resources),full:planBudget(rows,false,resources)}
  },[p,liveGroup,textures,regions])
  const groupPlan=lite?plans.phone:plans.full
  async function compareFtx(){
    const engine=renderer.current
    if(!engine || single || noise || activePreview)throw new Error('请回到整组预览再测量。')
    const rows=groupPlan.batches.flat()
    const variant=(liveFtx:boolean)=>planBudget(rows.map(r=>({...r,look:{...r.look,liveFtx}})),lite,resources)
    return engine.compareFtx(pos.current,variant(false),variant(true),groupPlan)
  }
  const plan=useMemo(()=>{
    if(!single||!liveRow)return groupPlan
    const item=resolve(p,liveRow)
    item.muted=false
    if(source){
      const base=findUnit(p,liveRow)
      item.look=base.look
      item.outline=base.outline
    }
    return planBudget([item],lite,resources)
  },[groupPlan,single,liveRow,p,lite,source])
  const skipped=useMemo(()=>new Map(groupPlan.skipped.map(x=>[x.row.id,x])),[groupPlan])
  const issue=single?plan.skipped[0]:row&&skipped.get(row.id)
  const activePreview=previewTrack??hoverPreview?.track
  const previewUnit=activePreview?p.units.find(u=>u.id===activePreview.unit):undefined
  const previewPlan=useMemo(()=>previewUnit&&activePreview
    ?planBudget([resolve(p,activePreview)],lite,resources)
    :null,[p,previewUnit,activePreview,lite,textures,regions])
  const previewIssue=previewPlan?.skipped[0]
  const previewGroupIssue=useMemo(()=>{
    if(!previewTrack||!previewUnit||previewIssue||group.tracks.length>=128)return
    const rows=[...group.tracks,previewTrack].map(t=>resolve(p,t))
    return planBudget(rows,lite,resources).skipped.find(item=>item.row.id===previewTrack.id)
  },[previewTrack,previewUnit,previewIssue,p,group,lite,textures,regions])
  const masks=layers.filter(l=>regions[l.id]?.some(e=>e.boundary.some(r=>r.length>=3)))
  const appearance=unit && row ? source?unit:resolve(p,row) : null
  const look=appearance?.look
  const assembly=useMemo(()=>unit&&isBeamKind(unit.kind)&&!source?beamAssembly(p,group):undefined,[p,group,unit,source])
  function fitBeam(all:boolean){
    if(!look)return
    const {clientWidth:w,clientHeight:h}=stageSurface.current??{clientWidth:1,clientHeight:1}
    const points=all&&assembly?[assembly.parts['beam-emitter'],assembly.parts['beam-impact']]:[row]
    let right=0,top=0
    for(const t of points){
      const half=all?0:beamLength(look)*t.scale*.5, a=t.angle*Math.PI/180
      right=Math.max(right,Math.abs(t.x)+half*Math.abs(Math.cos(a))+.46*t.scale)
      top=Math.max(top,Math.abs(t.y)+half*Math.abs(Math.sin(a))+.46*t.scale)
    }
    const width=w||1,height=h||1
    setZoom(Math.min(2,SPAN*.96*Math.min(width/right,height/top)/Math.min(width,height)))
    setTab('stage');setNoise(false)
    if(all)setSingle(false)
  }
  const refCounts=useMemo(()=>{
    const counts=new Map<string,number>()
    for(const g of p.groups)for(const t of g.tracks)counts.set(t.unit,(counts.get(t.unit)??0)+1)
    return counts
  },[p.groups])
  const refs=(id:string)=>refCounts.get(id)??0
  const syncTimeline=()=>{
    const s=state.current
    const t=pos.current=clamp(pos.current,0,timingDrag.current?.moving?timingDrag.current.axis:s.total)
    if(scrub.current)scrub.current.value=String(t)
    if(display.current)display.current.value=t.toFixed(2)+' / '+s.total.toFixed(2)+' s'
    timeline.current?.style.setProperty('--playhead',t/s.axis*100+'%')
  }
  const seek=(t:number)=>{pos.current=t;syncTimeline();invalidate()}
  const pauseAndSeek=(t:number)=>{state.current.playing=false;setPlaying(false);seek(t)}
  const tell=(msg:string)=>setNotice(msg)

  function closeHover(){
    window.clearTimeout(hoverTimer.current)
    trackHoverRef.current=null
    setLinkedUnitId(null)
    setHoverPreview(null)
  }
  useEffect(()=>{
    window.addEventListener('resize',closeHover)
    window.addEventListener('blur',closeHover)
    return ()=>{
      window.clearTimeout(hoverTimer.current)
      window.clearTimeout(suppressLibraryScroll.current)
      window.removeEventListener('resize',closeHover)
      window.removeEventListener('blur',closeHover)
    }
  },[])
  useEffect(()=>{
    let live=true
    restoreStudioFtx().then(items=>{if(live)setSlots(items)}).catch(()=>{if(live)tell('无法恢复本地 FTX，请重新导入')})
    return ()=>{live=false}
  },[])
  // 自动保存、返回绘画、浏览器后退和 pagehide 都只能使用本次校验后获得的写入器。
  function persist(project:Project,notify=false) {
    if(start.error&&project===start.p)return true
    const raw=JSON.stringify(project)
    // 例如重命名时暂时清空名称，保留最后一份能重新打开的本地与共享工程。
    try{parseProject(raw)}catch{
      if(notify){setSaved(false);tell('工程尚未通过校验，请检查名称与参数，已保留上次保存')}
      return false
    }
    let localOk=true
    try{localStorage.setItem(STORAGE,raw)}catch{localOk=false}
    const write=sharedWrite.current
    if(write){
      void write(raw).then(error=>{
        if(sharedWrite.current!==write)return
        if(error){
          sharedWrite.current=undefined
          setShared(false)
          tell(error+' · 已暂停共享写入，请导出本机修改后重新载入')
        }
        if(notify&&current.current.p===project)setSaved(!error||localOk)
      })
    }else if(notify)setSaved(localOk)
    return localOk
  }
  useEffect(()=>{
    let live=true
    void openSharedProject().then(session=>{
      if(!live)return
      if(session.error){
        tell(session.error+' · 已暂停共享写入，仅保存到本机')
      }else if(session.write){
        if(session.project && current.current.p!==start.p){
          tell('读取期间工程已修改，已暂停共享写入，请导出本机修改后重新载入')
        }else if(session.project || !start.error){
          if(session.project){
            current.current.p=session.project
            setP(session.project)
            choose(session.project.groups[0])
            setHistory({past:[],future:[]})
            setSaved(true)
          }else setSaved(false)
          sharedWrite.current=session.write
          setShared(true)
        }
      }
      setSharedReady(true)
    })
    const flush=()=>{persist(current.current.p)}
    window.addEventListener('pagehide',flush)
    return ()=>{
      live=false
      window.removeEventListener('pagehide',flush)
      flush()
      sharedWrite.current=undefined
    }
  },[])
  useEffect(()=>{
    if(!sharedReady)return
    const id=setTimeout(()=>{persist(p,true)},220)
    return ()=>clearTimeout(id)
  },[p,sharedReady,shared])
  useEffect(()=>{
    let raf=0, last=0, lastStat=-1000, lastPreviewWarning=''
    const el=document.createElement('canvas')
    let engine:PreviewRenderer
    try {engine=new PreviewRenderer(el,{alwaysCloud:true})}
    catch {setError('无法初始化 WebGL 2，请检查硬件加速设置。');return}
    stageSurface.current?.appendChild(el)
    el.setAttribute('aria-label','实时特效预览')
    renderer.current=engine
    let visible=false
    const schedule=()=>{
      if(!raf && visible && !document.hidden)raf=requestAnimationFrame(tick)
    }
    wake.current=schedule
    const visibility=()=>{
      last=0
      if(document.hidden||!visible){cancelAnimationFrame(raf);raf=0}
      else invalidate()
    }
    const resize=()=>{
      visible=el.clientWidth>0&&el.clientHeight>0
      if(visible)engine.resize(el.clientWidth,el.clientHeight)
      visibility()
    }
    let snapshot:HTMLCanvasElement|undefined
    // 悬停时主舞台保留一张静止画面，仍只有一个 WebGL 画布和云场。
    moveCanvas.current=(next)=>{
      const surface=next==='dialog'?previewSurface.current:next==='hover'?hoverSurface.current:stageSurface.current
      if(!surface || el.parentElement===surface)return
      if(next!=='hover'){
        snapshot?.remove()
        snapshot=undefined
      }else if(visible&&el.parentElement===stageSurface.current&&el.width&&el.height){
        try{
          engine.render(pos.current,0)
          const still=document.createElement('canvas')
          const ratio=Math.min(1,640/Math.max(el.width,el.height))
          still.width=Math.max(1,Math.round(el.width*ratio))
          still.height=Math.max(1,Math.round(el.height*ratio))
          const ctx=still.getContext('2d')
          if(ctx){
            ctx.drawImage(el,0,0,still.width,still.height)
            still.setAttribute('aria-hidden','true')
            still.className='vs-stage-still'
            stageSurface.current?.appendChild(still)
            snapshot=still
          }
        }catch{/* 小窗仍能尝试播放，舞台可暂时只显示背景。 */}
      }
      surface.appendChild(el)
      lastPreviewWarning=''
      el.setAttribute('aria-label',next==='stage'?'实时特效预览':'单体动态预览')
      resize()
    }
    const tick=(now:number)=>{
      raf=0
      const s=state.current
      const dt=last===0?0:Math.min(.08,(now-last)/1000)
      last=now
      if(previewLife.current>0){
        dirty.current=false
        previewPos.current+=dt*.8
        if(previewPos.current>=previewLife.current+.2){
          previewPos.current%=previewLife.current+.2
          engine.restartPlayback('detail')
        }
        try {
          const m=engine.render(previewPos.current,s.fixed?0:dt)
          if(m.warning!==lastPreviewWarning){
            lastPreviewWarning=m.warning
            setPreviewWarning(m.warning)
          }
        }catch(err){setError('绘制失败 · '+String(err));return}
        schedule()
        return
      }
      if(!document.hidden && (dirty.current||s.playing)){
        const changed=dirty.current
        dirty.current=false
        if(s.playing)pos.current+=dt*s.speed
        if(pos.current>=s.total && s.playing) {
          if(s.loop){pos.current%=s.total;engine.restartPlayback('stage')}
          else {pos.current=s.total;setPlaying(false)}
        }
        syncTimeline()
        const t=pos.current
        try {
          const m=engine.render(t,s.fixed||!s.playing?0:dt)
          if(changed||now-lastStat>160||t===s.total){
            lastStat=now
            setStats(prev=>prev.calls===m.calls&&prev.visible===m.visible&&prev.instances===m.instances&&prev.warning===m.warning?prev:m)
          }
        }catch(err){setError('绘制失败 · '+String(err));return}
      }
      if(s.playing)schedule()
      else last=0
    }
    const ro=new ResizeObserver(resize)
    ro.observe(el)
    document.addEventListener('visibilitychange',visibility)
    resize()
    return ()=>{
      wake.current=()=>{}
      moveCanvas.current=()=>{}
      document.removeEventListener('visibilitychange',visibility)
      cancelAnimationFrame(raf);ro.disconnect();engine.dispose();el.remove();snapshot?.remove();renderer.current=null
    }
  },[])
  useEffect(()=>{
    previewLife.current=previewPlan&&activePreview?activePreview.life:0
    moveCanvas.current(!previewLife.current?'stage':previewTrack?'dialog':'hover')
    renderer.current?.configure(previewPlan??plan,previewPlan?1:zoom,!previewPlan&&noise,previewPlan?'detail':'stage')
    invalidate()
  },[plan,zoom,noise,previewPlan,previewTrack,activePreview])
  useLayoutEffect(syncTimeline,[total,axis,liveGroup])
  useEffect(()=>{invalidate()},[playing,total,tab])
  function edit(next:Project,key=''){
    const time=performance.now()
    const merge=!!key && lastEdit.current.key===key && time-lastEdit.current.time<400
    setHistory(h=>({past:merge?h.past:[...h.past.slice(-48),p],future:[]}))
    lastEdit.current={key,time}
    setP(next)
    setSaved(false)
    setNotice('')
  }
  function undo(redo=false) {
    const stack=redo?history.future:history.past
    const target=stack[stack.length-1]
    if(!target)return
    setHistory(redo?{past:[...history.past,p],future:stack.slice(0,-1)}:{past:stack.slice(0,-1),future:[...history.future,p]})
    setP(target);lastEdit.current.key=''
    setSource(false);setNotice('');setSaved(false)
  }
  function change(g:Group,key='') {edit({...p,groups:p.groups.map(x=>x===group?g:x)},key)}
  function changeRow(patch:Partial<Track>,ref:Track=row,key=''){
    change({...group,tracks:group.tracks.map(r=>r===ref?{...r,...patch}:r)},key?ref.id+key:'')
  }
  function patchUnit(u:Unit,key=''){
    edit({...p,units:p.units.map(x=>x.id===u.id?u:x)},key?u.id+key:'')
  }
  function style(patch:Partial<Look>,key=Object.keys(patch)[0]){
    if(!unit)return
    if(source)patchUnit({...unit,look:{...unit.look,...patch}},key)
    else changeRow({overrides:{...row.overrides,...patch}},row,key)
  }
  function changeOutline(patch:OutlineOverrides){
    if(!unit?.outline)return
    const key=['outline',Object.keys(patch)[0],Object.keys(patch.expand??patch.distortion??patch.rotation??{})[0]].join('.')
    if(source)patchUnit({...unit,outline:resolveOutline(unit.outline,patch)},key)
    else changeRow({outlineOverrides:mergeOutlineOverrides(row.outlineOverrides,patch)},row,key)
  }
  function chooseWarp(mode:WarpMode){
    if(!look)return
    const unchanged=(look.warpMode??DEFAULT_WARP)===mode
    if(unchanged&&look.warp>0)return
    const patch:Partial<Look>=unchanged?{}:{warpMode:mode}
    if(look.warp===0)patch.warp=.5
    style(patch,'')
  }
  const select=(t:Track)=>{
    setRid(t.id);setSource(false);setNoise(false)
    if(!playing || pos.current<t.start || pos.current>=t.start+t.life)seek(t.start+t.life*.34)
  }
  function togglePanel(id:Panel){
    const open=panel!==id
    setPanel(open?id:null)
    if(open&&id==='pose'&&row){
      setPoseTool('移动')
      enterStageEditing()
    }
  }
  function enterStageEditing(){
    if(!row)return
    setTab('stage');setNoise(false)
    const phase=(pos.current-row.start)/row.life
    pauseAndSeek(phase<.06||phase>.9?row.start+row.life*.34:pos.current)
  }
  function panelButton(id:Panel,summary:string){
    const [name,icon]=panelTitles[id]
    return <button type="button" className="vs-panel-button" aria-expanded={panel===id}
      aria-controls={'vs-panel-'+id} aria-label={name} onClick={()=>togglePanel(id)}>
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icon}/></svg>
      <b>{name}</b><small>{summary}</small>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="m3 6 5 5 5-5"/></svg>
    </button>
  }
  function scrubAt(e:DragEvent<HTMLDivElement>){
    const {left,width}=e.currentTarget.getBoundingClientRect()
    if(width>0)pauseAndSeek((e.clientX-left)/width*axis)
  }
  function beginTiming(e:DragEvent<HTMLButtonElement>,t:Track,mode:TimingMode){
    if(e.button!==0||!e.isPrimary||timingDrag.current||scrubPointer.current!==null)return
    const target=e.currentTarget
    const width=target.closest('.vs-track-lane')?.getBoundingClientRect().width??0
    if(width<=0)return
    target.setPointerCapture(e.pointerId)
    timingDrag.current={pointer:e.pointerId,target,project:p,group,track:t,mode,x:e.clientX,y:e.clientY,
      secondsPerPixel:axis/width,axis,playing,moving:false,timing:t}
  }
  function previewTiming(e:DragEvent<HTMLButtonElement>){
    const d=timingDrag.current
    if(!d||d.pointer!==e.pointerId||d.project!==p||d.group!==group)return
    const dx=e.clientX-d.x
    if(!d.moving){
      if(Math.abs(dx)<4 || Math.abs(dx)<=Math.abs(e.clientY-d.y))return
      d.moving=true
      setRid(d.track.id);setSource(false);setNoise(false)
      state.current.playing=false;setPlaying(false)
    }
    const timing=shiftTiming(d.track,d.mode,dx*d.secondsPerPixel)
    if(!sameTiming(d.timing,timing)||!timingDraft){
      d.timing=timing
      setTimingDraft({id:d.track.id,timing,axis:d.axis})
      invalidate()
    }
  }
  function endTiming(pointer:number,cancel:boolean){
    const d=timingDrag.current
    if(!d||d.pointer!==pointer)return
    timingDrag.current=null
    if(d.target.hasPointerCapture(pointer))d.target.releasePointerCapture(pointer)
    if(d.moving)setTimingDraft(null)
    if(d.project!==p||d.group!==group)return
    if(cancel){
      if(d.moving){
        state.current.playing=d.playing;setPlaying(d.playing);invalidate()
      }
    }else if(!d.moving){
      select(d.track)
    }else if(!sameTiming(d.track,d.timing)){
      changeRow(d.timing,d.track)
    }
  }
  function timingKeys(e:KeyEvent<HTMLButtonElement>,t:Track,mode:TimingMode){
    const dir=e.key==='ArrowLeft'?-1:e.key==='ArrowRight'?1:0
    if(!dir||timingDrag.current||e.altKey||e.ctrlKey||e.metaKey)return
    e.preventDefault()
    const next=shiftTiming(t,mode,dir*(e.shiftKey ? .1 : .01))
    if(sameTiming(next,t))return
    setRid(t.id);setSource(false);setNoise(false)
    state.current.playing=false;setPlaying(false)
    changeRow(next,t,mode)
  }
  function choose(g:Group){
    setPanel(null)
    setGid(g.id);setRid(g.tracks[0]?.id);setSource(false);setSingle(false);setNoise(false)
    renderer.current?.restartPlayback('stage')
    pos.current=duration(g)*.29;invalidate()
  }
  function resetStudio(restoreProject:boolean){
    setPanel(null)
    resetDialog.current?.close()
    if(restoreProject){
      const defaults=factory()
      edit(defaults)
      choose(defaults.groups[0])
      tell('已恢复默认工程，可点击 ↶ 撤销')
    }else{
      setSingle(false);setNoise(false)
      renderer.current?.restartPlayback('stage')
      pos.current=0
      setNotice('')
    }
    setFixed(false);setLight(false);setLite(true)
    setZoom(1);setSpeed(.65);setLoop(true);setPlaying(true)
    setTab('stage');invalidate()
  }
  function makeGroup(copy=false) {
    const g:Group={id:uid(),name:copy?group.name.slice(0,55)+' 副本':'新建特效组 '+(p.groups.length+1),
      tracks:copy?group.tracks.map(t=>({...t,id:uid()})):[]}
    edit({...p,groups:[...p.groups,g]});choose(g)
  }
  function makePreviewTrack(u:Unit){
    const overrides=u.kind==='sheet'&&!u.look.texture&&textures[0]?{texture:textures[0].id}:{}
    const life=u.kind==='outline'?Math.max(.3,u.outline?.params.expand.duration??1):1
    return track(u.id,0,life,{overrides})
  }
  /** folderId: null=根目录，字符串=指定文件夹 */
  function makeUnit(kind:PresetId,folderId:string|null,init?:{name?:string;outline?:OutlineSpec;look?:Partial<Look>}) {
    const base=newUnit(kind)
    let outline=init?.outline
    let layerName=''
    if(kind==='outline'&&!outline){
      const layer=masks[0]
      const ring=layer?regions[layer.id]?.[0]?.boundary?.[0]:undefined
      if(ring&&ring.length>=3){
        layerName=layer!.name
        outline={...base.outline!,sourceLayerId:layer!.id,outline:ring.map(q=>({x:q.x,y:q.y}))}
      }else outline=base.outline!
    }
    const count=p.units.filter(u=>u.kind===kind).length+1
    let unitGroups=p.unitGroups??[]
    if(folderId)unitGroups=unitGroups.map(g=>g.id===folderId&&!g.kind?{...g,kind}:g)
    const name=init?.name?.trim().slice(0,56)||KINDS[kind][0]+' '+count
    const u:Unit={...base,name,look:{...base.look,...init?.look},...(outline?{outline}:{}),...(folderId?{group:folderId}:{})}
    edit({...p,units:[...p.units,u],unitGroups})
    setTreeRename({type:'unit',id:u.id,value:u.name})
    if(folderId)setCollapsedUnitGroups(c=>c[folderId]?{...c,[folderId]:false}:c)
    tell(kind==='outline'&&layerName?`已用「${layerName}」轮廓新建单体，输入名称后回车`:'已新建单体，输入名称后回车')
  }
  function makeOutlineFromLayer(folderId:string|null,layerId:string){
    const ring=regions[layerId]?.[0]?.boundary?.[0]
    if(!ring||ring.length<3){tell('该图层没有可用轮廓，请先在绘画页刷新区域');return}
    const spec=newUnit('outline').outline!
    const layerName=layers.find(l=>l.id===layerId)?.name??''
    makeUnit('outline',folderId,{name:layerName?layerName+' 轮廓':undefined,
      outline:{...spec,sourceLayerId:layerId,outline:ring.map(p=>({x:p.x,y:p.y}))}})
  }
  function makeStarOutline(folderId:string|null){
    makeUnit('outline',folderId,{outline:newUnit('outline').outline!})
  }
  function makeSheetFromTexture(folderId:string|null,textureId:string,name?:string){
    if(!textureId)return
    makeUnit('sheet',folderId,{look:{texture:textureId},name:name?name+' 贴片':undefined})
  }
  function launchUnitImport(folderId:string|null,kind:PresetId|null){
    unitImportTarget.current={folderId,kind}
    setAddMenu(null)
    unitJsonInput.current?.click()
  }
  async function importUnitJsonFile(f:File){
    const target=unitImportTarget.current
    unitImportTarget.current=null
    try{
      const units=parseImportUnits(await f.text(),target?.kind??null)
      addImported(units,target?.folderId??null)
    }catch(err){tell('导入失败 · '+(err instanceof Error?err.message:String(err)))}
  }
  function addImported(list:Unit[],folderId:string|null){
    const ids=new Set<string>([...p.units.map(u=>u.id),...p.groups.map(g=>g.id),
      ...p.groups.flatMap(g=>g.tracks.map(t=>t.id)),...(p.unitGroups??[]).map(g=>g.id)])
    const names=new Set(p.units.map(u=>u.name))
    const added=list.map(src=>{
      let id=uid(); while(ids.has(id))id=uid(); ids.add(id)
      let name=src.name
      if(names.has(name)){
        let n=name+' 导入'; let i=2
        while(names.has(n))n=name+' 导入 '+(i++)
        name=n
      }
      names.add(name)
      const next:Unit={...src,id,name}
      if(folderId)next.group=folderId
      else delete next.group
      return next
    })
    let unitGroups=p.unitGroups??[]
    if(folderId&&added.length&&added.every(u=>u.kind===added[0].kind))
      unitGroups=unitGroups.map(g=>g.id===folderId&&!g.kind?{...g,kind:added[0].kind}:g)
    edit({...p,units:[...p.units,...added],unitGroups})
    if(folderId)setCollapsedUnitGroups(c=>c[folderId]?{...c,[folderId]:false}:c)
    const missing=added.filter(u=>u.kind==='sheet'&&u.look.texture&&!textures.some(t=>t.id===u.look.texture)).length
    const where=folderId?(p.unitGroups??[]).find(g=>g.id===folderId)?.name??'文件夹':'根目录'
    tell(`已导入 ${added.length} 个单体到「${where}」`+(missing?`；${missing} 个贴片引用的 FTX 不在当前工程，可在纹理中重新选择`:''))
  }
  function launchSheetFtxImport(folderId:string|null){
    sheetImportTarget.current={folderId}
    setAddMenu(null)
    sheetFtxInput.current?.click()
  }
  async function importSheetFtx(f:File){
    const target=sheetImportTarget.current
    sheetImportTarget.current=null
    try{
      const loaded=await importStudioFtx(f)
      setSlots(listImportedFtx())
      if(!loaded[0]){tell('FTX 文件中没有可用帧');return}
      makeUnit('sheet',target?.folderId??null,{look:{texture:loaded[0].id},name:(loaded[0].name||'导入')+' 贴片'})
    }catch(err){tell('FTX 导入失败 · '+String(err))}
  }
  function kindForFolder(id:string):PresetId|undefined{
    const list=p.unitGroups??[]
    const g=list.find(x=>x.id===id)
    if(g?.kind)return g.kind
    const byName=(Object.keys(KINDS) as PresetId[]).find(k=>KINDS[k][0]===g?.name)
    if(byName)return byName
    const direct=p.units.find(u=>u.group===id)
    if(direct)return direct.kind
    for(const c of list)if(c.parent===id){
      const k=kindForFolder(c.id)
      if(k)return k
    }
    return undefined
  }
  function addUnitToFolder(g?:UnitGroup,anchor?:{clientX:number;clientY:number}){
    const kind=g&&g.id!=='unitgroup-laser'?kindForFolder(g.id):undefined
    setTreeMenu(null)
    closeHover()
    const x=anchor?.clientX??220, y=anchor?.clientY??140
    const menuHeight=Math.min(window.innerHeight*.7,420)
    setAddMenu({x:clamp(x,8,window.innerWidth-220),y:clamp(y,8,window.innerHeight-menuHeight-8),folderId:g?g.id:null,kind:kind??null})
  }
  function addUnitGroup(parentId?:string){
    const id=uid()
    const name='新建文件夹 '+((p.unitGroups?.length??0)+1)
    const kind=parentId?(p.unitGroups??[]).find(g=>g.id===parentId)?.kind:undefined
    const g={id,name,...(parentId?{parent:parentId}:{}),...(kind?{kind}:{})}
    edit({...p,unitGroups:[...(p.unitGroups??[]),g]})
    setCollapsedUnitGroups(c=>({...c,...(parentId?{[parentId]:false}:{}),[id]:false}))
    setTreeRename({type:'folder',id,value:name})
  }
  function commitTreeRename(){
    const ed=treeRename
    if(!ed)return
    setTreeRename(null)
    const value=ed.value.trim()
    if(ed.type==='folder'){
      if(!value)return
      const g=(p.unitGroups??[]).find(x=>x.id===ed.id)
      if(g&&g.name!==value)edit({...p,unitGroups:(p.unitGroups??[]).map(x=>x.id===ed.id?{...x,name:value}:x)},'unitgroupname'+ed.id)
    }else{
      const u=p.units.find(x=>x.id===ed.id)
      if(!u)return
      const final=value||KINDS[u.kind][0]
      if(u.name!==final)patchUnit({...u,name:final},'rename')
    }
  }
  function removeUnitGroup(id:string){
    const list=p.unitGroups??[]
    const parent=list.find(g=>g.id===id)?.parent
    const up=parent&&list.some(g=>g.id===parent)?parent:undefined
    const unitGroups=list.filter(g=>g.id!==id).map(g=>{
      if(g.parent!==id)return g
      const next={...g}
      if(up)next.parent=up
      else delete next.parent
      return next
    })
    const units=p.units.map(u=>{
      if(u.group!==id)return u
      const next={...u}
      if(up)next.group=up
      else delete next.group
      return next
    })
    edit({...p,units,unitGroups})
  }
  function moveItem(d:TreeDrag,folderId?:string){
    const same=(a?:string)=> (a||undefined)===(folderId||undefined)
    if(d.kind==='unit'){
      const u=p.units.find(x=>x.id===d.id)
      if(!u||same(u.group))return
      const next={...u}
      if(folderId)next.group=folderId
      else delete next.group
      patchUnit(next,'moveunit'+d.id)
    }else{
      const list=p.unitGroups??[]
      const g=list.find(x=>x.id===d.id)
      if(!g||same(g.parent))return
      const next={...g}
      if(folderId)next.parent=folderId
      else delete next.parent
      edit({...p,unitGroups:list.map(x=>x.id===d.id?next:x)},'movefolder'+d.id)
    }
    if(folderId)setCollapsedUnitGroups(c=>c[folderId]?{...c,[folderId]:false}:c)
  }
  function startDrag(e:HtmlDragEvent<HTMLDivElement>,item:TreeDrag){
    closeHover()
    dragRef.current=item
    e.dataTransfer.effectAllowed='move'
    e.dataTransfer.setData('text/plain',item.id)
  }
  function endDrag(){
    dragRef.current=null
    setDropTarget(null)
  }
  function canDropInto(folderId:string){
    const d=dragRef.current
    if(!d)return false
    if(d.kind==='unit')return true
    if(d.id===folderId)return false
    const list=p.unitGroups??[]
    let cursor:string|undefined=folderId
    for(let i=0;cursor&&i<=list.length;i++){
      if(cursor===d.id)return false
      cursor=list.find(g=>g.id===cursor)?.parent
    }
    return true
  }
  function folderDragOver(e:HtmlDragEvent<HTMLDivElement>,id:string){
    if(!canDropInto(id))return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect='move'
    if(dropTarget!==id)setDropTarget(id)
    if(dragRef.current?.kind==='folder'&&collapsedUnitGroups[id])setCollapsedUnitGroups(c=>({...c,[id]:false}))
  }
  function folderDrop(e:HtmlDragEvent<HTMLDivElement>,id:string){
    e.preventDefault()
    e.stopPropagation()
    const d=dragRef.current
    if(d&&canDropInto(id))moveItem(d,id)
    dragRef.current=null
    setDropTarget(null)
  }
  function rootDragOver(e:HtmlDragEvent<HTMLDivElement>){
    if(!dragRef.current)return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect='move'
    if(dropTarget!=='root')setDropTarget('root')
  }
  function rootDrop(e:HtmlDragEvent<HTMLDivElement>){
    e.preventDefault()
    e.stopPropagation()
    const d=dragRef.current
    if(d)moveItem(d,undefined)
    dragRef.current=null
    setDropTarget(null)
  }
  function openTreeMenu(e:{clientX:number;clientY:number;preventDefault:()=>void;stopPropagation:()=>void},
    kind:TreeMenu['kind'],id?:string){
    e.preventDefault()
    e.stopPropagation()
    closeHover()
    setTreeMenu({x:clamp(e.clientX,8,window.innerWidth-190),y:clamp(e.clientY,8,window.innerHeight-270),kind,id})
  }
  function beginRename(type:'unit'|'folder',id:string,value:string){
    closeHover()
    setTreeMenu(null)
    setTreeRename({type,id,value})
  }
  function hoverUnit(e:DragEvent<HTMLButtonElement>,u:Unit){
    if(e.pointerType!=='mouse'||e.buttons||document.querySelector('.vs dialog[open]'))return
    const card=e.currentTarget
    window.clearTimeout(hoverTimer.current)
    hoverTimer.current=window.setTimeout(()=>{
      if(!card.matches(':hover')||document.hidden||document.querySelector('.vs dialog[open]'))return
      const rect=card.getBoundingClientRect()
      const width=Math.min(216,window.innerWidth-16)
      const left=clamp(rect.right+10,8,window.innerWidth-width-8)
      const top=clamp(rect.top,8,Math.max(8,window.innerHeight-176))
      renderer.current?.restartPlayback('detail')
      previewPos.current=0
      setPreviewWarning('')
      setHoverPreview({track:makePreviewTrack(u),left,top,width})
    },160)
  }
  function revealUnitInLibrary(u:Unit){
    if(!u.group)return
    const groups=p.unitGroups??[]
    const chain:string[]=[]
    const seen=new Set<string>()
    let cur:string|undefined=u.group
    while(cur&&!seen.has(cur)){
      seen.add(cur)
      chain.push(cur)
      cur=groups.find(g=>g.id===cur)?.parent
    }
    if(chain.some(id=>collapsedUnitGroups[id]))setCollapsedUnitGroups(c=>{
      const next={...c}
      let changed=false
      for(const id of chain)if(next[id]){next[id]=false;changed=true}
      return changed?next:c
    })
  }
  // 悬停时间轴左侧轨道名时：左侧单体库对应项同步高亮并弹出同一个单体预览。
  function hoverTrackUnit(e:DragEvent<HTMLButtonElement>,t:Track){
    if(e.pointerType!=='mouse'||e.buttons||document.querySelector('.vs dialog[open]'))return
    const u=findUnit(p,t)
    if(!u)return
    trackHoverRef.current=t.id
    setLinkedUnitId(u.id)
    revealUnitInLibrary(u)
    window.clearTimeout(hoverTimer.current)
    const anchor=e.currentTarget.getBoundingClientRect()
    hoverTimer.current=window.setTimeout(()=>{
      if(trackHoverRef.current!==t.id||document.hidden||document.querySelector('.vs dialog[open]'))return
      const card=document.querySelector('.vs-tree-unit[data-unit-id="'+CSS.escape(u.id)+'"]') as HTMLElement|null
      if(card){
        suppressLibraryScroll.current=window.setTimeout(()=>{suppressLibraryScroll.current=undefined},120)
        card.scrollIntoView({block:'nearest',inline:'nearest'})
      }
      const rect=card?.getBoundingClientRect()
      const width=Math.min(216,window.innerWidth-16)
      const libraryRight=document.querySelector('.vs-library')?.getBoundingClientRect().right??anchor.left
      const left=clamp((rect?.right??libraryRight)+10,8,window.innerWidth-width-8)
      const top=clamp(rect?.top??anchor.top,8,Math.max(8,window.innerHeight-176))
      renderer.current?.restartPlayback('detail')
      previewPos.current=0
      setPreviewWarning('')
      setHoverPreview({track:makePreviewTrack(u),left,top,width})
    },160)
  }
  function leaveTrackUnit(t:Track){
    if(trackHoverRef.current!==t.id)return
    trackHoverRef.current=null
    window.clearTimeout(hoverTimer.current)
    setLinkedUnitId(null)
    setHoverPreview(null)
  }
  function openUnitPreview(u:Unit) {
    const dialog=previewDialog.current
    if(!dialog || dialog.open)return
    closeHover()
    setPreviewTrack(makePreviewTrack(u))
    setPreviewWarning('')
    renderer.current?.restartPlayback('detail')
    previewPos.current=0
    dialog.showModal()
    cancelPreviewButton.current?.focus()
  }
  function add(t:Track) {
    if(group.tracks.length>=128)return tell('当前组已满，请新建特效组')
    change({...group,tracks:[...group.tracks,t]})
    setRid(t.id);setSource(false);setNoise(false)
    pos.current=t.start+t.life*.34
    setPanel(null);setTab('stage')
  }
  function detach(){
    if(!unit||!look)return
    const effective=resolve(p,row)
    const u:Unit={...unit,id:uid(),name:unit.name.slice(0,50)+' '+(p.units.length+1),look:effective.look,outline:effective.outline}
    const g={...group,tracks:group.tracks.map(t=>t===row?{...row,unit:u.id,overrides:{},outlineOverrides:undefined}:t)}
    edit({...p,units:[...p.units,u],groups:p.groups.map(x=>x===group?g:x)})
    setPanel('look');setSource(true)
  }
  function move(d:number){
    const i=group.tracks.indexOf(row)
    if(i+d<0||i+d>=group.tracks.length)return
    const tracks=[...group.tracks]
    tracks.splice(i,1);tracks.splice(i+d,0,row)
    change({...group,tracks})
  }
  function download(){
    const a=document.createElement('a')
    a.href=URL.createObjectURL(new Blob([JSON.stringify(p,null,2)],{type:'application/json'}))
    a.download='FTX-Studio.vfx-project.json';a.click()
    setTimeout(()=>URL.revokeObjectURL(a.href),1000)
    tell('已导出单体与组配置。外部 FTX 原文件、绘画图层需另外保留。')
  }
  async function load(file: File){
    try{
      const project=foldFieldVariants(parseProject(await file.text()))
      if(p!==current.current.p)return tell('读取期间工程已修改，保留当前修改，请重新导入')
      edit(project);choose(project.groups[0]);tell('工程已导入，可撤销')
    }
    catch(e){tell(String(e))}
  }
  async function importTex(f:File){
    try {
      const loaded=await importStudioFtx(f)
      setSlots(listImportedFtx())
      const bind=row&&current.current.p===p&&current.current.row===row&&current.current.source===source
      if(bind)style({texture:loaded[0].id})
      tell('已添加 '+loaded.length+' 帧 FTX'+(bind?'，已绑定首帧':'，请在纹理列表中选择'))
    }catch(err){tell('FTX 导入失败 · '+String(err))}
  }
  const toggle=()=>{if(timingDrag.current?.moving)return;if(pos.current>=total){renderer.current?.restartPlayback('stage');seek(0)}setPlaying(v=>!v)}
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{
      if(e.defaultPrevented||document.querySelector('.vs dialog[open]'))return
      const target=e.target as HTMLElement|null
      if(e.key==='Escape'&&addMenu){e.preventDefault();setAddMenu(null);return}
      if(e.key==='Escape'&&treeMenu){e.preventDefault();setTreeMenu(null);return}
      if(e.key==='Escape'&&treeRename){e.preventDefault();setTreeRename(null);return}
      if(e.key==='Escape'&&hoverPreview){e.preventDefault();closeHover();return}
      if(e.key==='Escape'&&timingDrag.current){
        e.preventDefault();endTiming(timingDrag.current.pointer,true);return
      }
      if(e.key==='Escape'&&editingPose){setPanel(null);return}
      const control=target?.closest('input,select,button,textarea')
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'&&(!control||target?.closest('.vs-tracks,.vs-transform-layer,.vs-panels'))){
        e.preventDefault()
        if(timingDrag.current)endTiming(timingDrag.current.pointer,true)
        else undo(e.shiftKey)
        return
      }
      if(control)return
      if(e.code==='Space'){e.preventDefault();toggle()}
    }
    window.addEventListener('keydown',key)
    return ()=>window.removeEventListener('keydown',key)
  })
  useEffect(()=>{
    if(!treeMenu&&!addMenu)return
    const close=()=>{setTreeMenu(null);setAddMenu(null)}
    window.addEventListener('pointerdown',close)
    window.addEventListener('blur',close)
    window.addEventListener('resize',close)
    return ()=>{
      window.removeEventListener('pointerdown',close)
      window.removeEventListener('blur',close)
      window.removeEventListener('resize',close)
    }
  },[treeMenu,addMenu])
  const treeMenuItem=(label:string,fn:()=>void,disabled=false,title?:string)=>
    <button type="button" role="menuitem" key={label} disabled={disabled} title={title}
      onClick={()=>{setTreeMenu(null);fn()}}>{label}</button>
  const activeOverride=row?Object.keys(row.overrides) as (keyof Look)[]:[]
  const overrideCount=activeOverride.length+(row?.outlineOverrides?1:0)
  return <div className="vs" data-tab={tab} ref={layoutRef}
    style={{'--left-w':layout.left+'px','--right-w':layout.right+'px','--bottom-h':layout.bottom+'px'} as CSSProperties}>
    <header className="vs-top">
      <button onClick={()=>{
        if(!persist(current.current.p)&&!confirm('当前修改未能保存到本机，仍要离开吗？'))return
        onClose()
      }}>‹ 绘画</button>
      <div className="vs-brand"><b>✧</b> FTX <span>特效工作台</span></div>
      <span className="vs-spacer"/>
      <span className="vs-saved">{saved?(shared?'✓ 已同步至共享特效文件':'✓ 已保存至本机'):'未保存'}</span>
      {shared&&import.meta.env.DEV&&<button title="逐组查看共享工程中的特效" onClick={()=>window.open('/vfx-forms-check.html','_blank','noopener')}>特效对照</button>}
      <button onClick={()=>undo()} disabled={!history.past.length} title="撤销">↶</button>
      <button onClick={()=>undo(true)} disabled={!history.future.length} title="重做">↷</button>
      <button title="重置预览或恢复默认工程" onClick={()=>resetDialog.current?.showModal()}>重置</button>
      <input hidden ref={file} type="file" accept=".json" onChange={e=>{const f=e.target.files?.[0];if(f)void load(f);e.target.value=''}}/>
      <button onClick={()=>file.current?.click()}>导入工程</button>
      <button className="vs-primary" onClick={download}>导出工程 ↗</button>
    </header>
    <dialog className="vs-reset" ref={resetDialog} aria-labelledby="vs-reset-title">
      <h3 id="vs-reset-title">重置特效工作台</h3>
      <button onClick={()=>resetStudio(false)}>仅重置预览</button>
      <p>保留所有编辑，恢复手机档、缩放和播放设置，从头播放当前组。</p>
      <button className="vs-restore" onClick={()=>resetStudio(true)}>恢复默认工程</button>
      <p>将当前 {p.units.length} 个单体、{p.groups.length} 个特效组替换为内置示例并自动保存。保留 FTX 文件和绘画图层。离开工作台前可撤销。</p>
      <button onClick={()=>resetDialog.current?.close()}>取消</button>
    </dialog>
    <dialog className="vs-unit-preview" ref={previewDialog} aria-labelledby="vs-unit-preview-title"
      onClose={e=>{if(!e.currentTarget.open)setPreviewTrack(null)}}>
      <header className="vs-preview-header">
        <div><p>单体预览 · {lite?'手机档':'完整档'}</p><h3 id="vs-unit-preview-title">{previewUnit?.name}</h3></div>
        <button type="button" aria-label="关闭单体预览" onClick={()=>previewDialog.current?.close()}>×</button>
      </header>
      <div className={'vs-preview-stage vs-stage'+(light?' vs-light':'')}>
        <div className="vs-canvas-surface" ref={previewSurface}/>
        {(error||previewIssue||previewWarning)&&<div className="vs-warning" role="status">
          {error||(previewIssue&&describe(previewIssue,lite))||previewWarning}
        </div>}
      </div>
      {previewUnit&&<p className="vs-preview-target">{KINDS[previewUnit.kind][3]}</p>}
      <p className="vs-preview-target">加入到「{group.name}」</p>
      {group.tracks.length>=128&&<p className="vs-note">当前组的轨道已满。</p>}
      {previewGroupIssue&&<p className="vs-note">加入后，{lite?'手机档':'完整档'}会跳过这条轨道。{describe(previewGroupIssue,lite)}</p>}
      <footer className="vs-preview-actions">
        <button type="button" onClick={()=>{renderer.current?.restartPlayback('detail');previewPos.current=0;invalidate()}} disabled={!previewPlan||!!previewIssue||!!error}>重播</button>
        <span className="vs-spacer"/>
        <button ref={cancelPreviewButton} type="button" onClick={()=>previewDialog.current?.close()}>取消</button>
        <button className="vs-primary" type="button" disabled={!previewUnit||group.tracks.length>=128}
          onClick={()=>{
            if(!previewDialog.current?.open||!previewTrack||!previewUnit)return
            previewDialog.current.close()
            setPreviewTrack(null)
            add(previewTrack)
          }}>加入当前组</button>
      </footer>
    </dialog>
    <nav className="vs-nav">{[['library','单体库'],['stage','预览'],['inspect','属性']].map(([id,name])=><button key={id} className={tab===id?'on':''} onClick={()=>setTab(id)}>{name}</button>)}</nav>
    {resizer('left')}{resizer('right')}{resizer('bottom')}
    <aside className="vs-library" onScroll={()=>{
      if(suppressLibraryScroll.current!==undefined)return
      closeHover();setTreeMenu(null);setAddMenu(null)
    }}>
      <h3>特效组 <small>{p.groups.length}</small><span className="vs-spacer"/><button title="新建特效组" onClick={()=>makeGroup()}>＋</button></h3>
      <div className="vs-groups">
        {p.groups.map(g=><button key={g.id} className={g===group?'on':''} onClick={()=>{choose(g);setTab('stage')}}>
          <i style={{background:g.tracks[0]?resolve(p,g.tracks[0]).look.color:'#647891'}}/><span>{g.name}</span><small>{g.tracks.length}</small>
        </button>)}
      </div>
      <div className="vs-line"><button onClick={()=>makeGroup(true)}>复制组</button>
        <button disabled={p.groups.length===1} onClick={()=>{
          const groups=p.groups.filter(g=>g!==group)
          edit({...p,groups});choose(groups[0])
        }}>删除组</button></div>
      <div className="vs-lib-head">
        <h3>单体库 <small>{p.units.length}</small></h3>
        <span className="vs-spacer"/>
        <button type="button" className="vs-lib-icon vs-lib-new" title="新建特效单体"
          onClick={e=>{
            const r=e.currentTarget.getBoundingClientRect()
            addUnitToFolder(undefined,{clientX:r.left-60,clientY:r.bottom+4})
          }}>＋单体</button>
        <button type="button" className="vs-lib-icon" title="全部折叠 / 展开"
          onClick={()=>{
            const list=p.unitGroups??[]
            const anyOpen=list.some(g=>!collapsedUnitGroups[g.id])
            setCollapsedUnitGroups(Object.fromEntries(list.map(g=>[g.id,anyOpen])))
          }}>{((p.unitGroups??[]).some(g=>!collapsedUnitGroups[g.id]))?'折叠':'展开'}</button>
        <button type="button" className="vs-lib-icon" title="新建文件夹" onClick={()=>addUnitGroup()}>＋组</button>
      </div>
      <p>文件夹的 ＋ 可从主页面导入 FTX / 轮廓或 JSON 新建单体；拖拽整理</p>
      {(()=>{
        const unitGroups=p.unitGroups??[]
        const ugById=new Map(unitGroups.map(g=>[g.id,g]))
        const parentOf=(g:UnitGroup)=>g.parent&&ugById.has(g.parent)?g.parent:undefined
        const childGroups=(parent?:string)=>unitGroups.filter(g=>parentOf(g)===parent)
        const unitsIn=(id?:string)=>p.units.filter(u=>{
          const grp=u.group&&ugById.has(u.group)?u.group:undefined
          return grp===id
        })
        const subtreeCount=(id:string):number=>{
          let n=unitsIn(id).length
          for(const c of childGroups(id))n+=subtreeCount(c.id)
          return n
        }
        const renameBox=(type:'unit'|'folder',id:string)=><input className="vs-tree-rename" aria-label={type==='folder'?'分组名称':'单体名称'}
          autoFocus value={treeRename?.value??''} maxLength={60}
          onFocus={e=>e.currentTarget.select()}
          onChange={e=>setTreeRename(r=>r?{...r,value:e.target.value}:r)}
          onKeyDown={e=>{
            if(e.key==='Enter'){e.preventDefault();commitTreeRename()}
            else if(e.key==='Escape'){e.preventDefault();setTreeRename(null)}
            e.stopPropagation()
          }}
          onBlur={()=>commitTreeRename()}
          onClick={e=>e.stopPropagation()}
          onPointerDown={e=>e.stopPropagation()}
          onDoubleClick={e=>e.stopPropagation()}
        />
        const unitRow=(u:Unit,depth:number)=>{
          const editing=treeRename?.type==='unit'&&treeRename.id===u.id
          return <div key={u.id} className={'vs-tree-node vs-tree-unit'+(linkedUnitId===u.id?' linked':'')}
            data-unit-id={u.id} role="treeitem" aria-level={depth+1}
            style={{paddingLeft:16+depth*14}}
            draggable={!editing}
            onDragStart={e=>startDrag(e,{kind:'unit',id:u.id})}
            onDragEnd={endDrag}
            onContextMenu={e=>openTreeMenu(e,'unit',u.id)}>
            {editing?<>
              <span className="vs-tree-glyph"><Glyph kind={u.kind} color={u.look.color}/></span>
              {renameBox('unit',u.id)}
            </>:<>
              <button type="button" className="vs-tree-main" aria-haspopup="dialog" title="点击预览并加入当前组"
                onPointerEnter={e=>hoverUnit(e,u)} onPointerLeave={closeHover} onClick={()=>openUnitPreview(u)}>
                <span className="vs-tree-glyph"><Glyph kind={u.kind} color={u.look.color}/></span>
                <span className="vs-tree-label">{u.name}<small>{refs(u.id)} 处引用</small></span>
                <b aria-hidden="true">▶</b>
              </button>
              <button type="button" className="vs-tree-more" aria-label={u.name+' 操作'} title="预览、重命名、移动或删除"
                onClick={e=>openTreeMenu(e,'unit',u.id)}>⋯</button>
            </>}
          </div>
        }
        const folderRow=(g:UnitGroup,depth:number)=>{
          const folded=!!collapsedUnitGroups[g.id]
          const editing=treeRename?.type==='folder'&&treeRename.id===g.id
          return <div key={g.id} className={'vs-tree-node vs-tree-folder'+(dropTarget===g.id?' drop':'')}
            role="treeitem" aria-level={depth+1} aria-expanded={!folded}
            style={{paddingLeft:6+depth*14}}
            draggable={!editing}
            onDragStart={e=>startDrag(e,{kind:'folder',id:g.id})}
            onDragEnd={endDrag}
            onDragOver={e=>folderDragOver(e,g.id)}
            onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node))setDropTarget(t=>t===g.id?null:t)}}
            onDrop={e=>folderDrop(e,g.id)}
            onContextMenu={e=>openTreeMenu(e,'folder',g.id)}>
            <button type="button" className="vs-tree-chevron" aria-expanded={!folded} aria-label={folded?'展开分组':'收起分组'}
              onClick={e=>{e.stopPropagation();setCollapsedUnitGroups(c=>({...c,[g.id]:!folded}))}}>{folded?'▸':'▾'}</button>
            <svg className="vs-folder-icon" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="M1.8 4.2h4.3l1.4 1.6h6.7v6.9H1.8Z"/></svg>
            {editing?renameBox('folder',g.id):<span className="vs-tree-folder-name" title="点击折叠/展开，右键重命名"
              onClick={()=>setCollapsedUnitGroups(c=>({...c,[g.id]:!folded}))}>{g.name}</span>}
            <small>{subtreeCount(g.id)}</small>
            <button type="button" className="vs-tree-add" aria-label={'在 '+g.name+' 新建单体'} title="新建同类型单体"
              onClick={e=>{
                e.stopPropagation()
                const r=e.currentTarget.getBoundingClientRect()
                addUnitToFolder(g,{clientX:r.right-170,clientY:r.bottom+2})
              }}>＋</button>
            <button type="button" className="vs-tree-more" aria-label={g.name+' 操作'} title="新建、重命名或删除文件夹"
              onClick={e=>openTreeMenu(e,'folder',g.id)}>⋯</button>
          </div>
        }
        const rows:ReactNode[]=[]
        const walkFolder=(g:UnitGroup,depth:number)=>{
          rows.push(folderRow(g,depth))
          if(collapsedUnitGroups[g.id])return
          for(const c of childGroups(g.id))walkFolder(c,depth+1)
          for(const u of unitsIn(g.id))rows.push(unitRow(u,depth+1))
        }
        for(const g of childGroups(undefined))walkFolder(g,0)
        for(const u of unitsIn(undefined))rows.push(unitRow(u,0))
        return <>
          <div className="vs-tree" role="tree" aria-label="特效单体树">{rows}</div>
          <div className={'vs-tree-root-drop'+(dropTarget==='root'?' drop':'')}
            onDragOver={rootDragOver}
            onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node))setDropTarget(t=>t==='root'?null:t)}}
            onDrop={rootDrop}
            onContextMenu={e=>openTreeMenu(e,'root')}>根目录 · 拖到此处移出分组</div>
        </>
      })()}
    </aside>
    {treeMenu&&<div className="vs-context-menu" role="menu" onPointerDown={e=>e.stopPropagation()}
      onContextMenu={e=>e.preventDefault()} style={{left:treeMenu.x,top:treeMenu.y}}>
      {treeMenu.kind==='folder'&&(()=>{
        const g=(p.unitGroups??[]).find(x=>x.id===treeMenu.id)
        if(!g)return null
        return <>
          {treeMenuItem('新建单体',()=>addUnitToFolder(g,{clientX:treeMenu.x+20,clientY:treeMenu.y+20}))}
          {treeMenuItem('新建子文件夹',()=>addUnitGroup(g.id))}
          <hr/>
          {treeMenuItem('重命名',()=>beginRename('folder',g.id,g.name))}
          {treeMenuItem('移到根目录',()=>moveItem({kind:'folder',id:g.id},undefined),!g.parent)}
          <hr/>
          {treeMenuItem('删除文件夹',()=>removeUnitGroup(g.id),false,'内部单体和子文件夹移到上一级')}
        </>
      })()}
      {treeMenu.kind==='unit'&&(()=>{
        const u=p.units.find(x=>x.id===treeMenu.id)
        if(!u)return null
        const removable=refs(u.id)===0&&u.id!==u.kind
        return <>
          {treeMenuItem('预览',()=>openUnitPreview(u))}
          {treeMenuItem('重命名',()=>beginRename('unit',u.id,u.name))}
          {treeMenuItem('移到根目录',()=>moveItem({kind:'unit',id:u.id},undefined),!u.group)}
          <hr/>
          {treeMenuItem('删除单体',()=>edit({...p,units:p.units.filter(x=>x!==u)}),!removable,
            removable?'':'仍被引用或为内置单体，请先移除引用')}
        </>
      })()}
      {treeMenu.kind==='root'&&<>
        {treeMenuItem('新建单体',()=>addUnitToFolder(undefined,{clientX:treeMenu.x+20,clientY:treeMenu.y+20}))}
        {treeMenuItem('新建文件夹',()=>addUnitGroup())}
      </>}
    </div>}
    {addMenu&&<div className="vs-context-menu vs-add-menu vs-kind-menu" role="menu" aria-label="新建特效单体"
      onPointerDown={e=>e.stopPropagation()} onContextMenu={e=>e.preventDefault()}
      style={{left:addMenu.x,top:addMenu.y}}>
      {addMenu.kind===null?<>
        <p>{addMenu.folderId?'选择文件夹的单体类型':'选择要新建的单体类型'}</p>
        {(Object.keys(KINDS) as PresetId[]).map(k=>
          <button type="button" role="menuitem" key={k} onClick={()=>setAddMenu(m=>m?{...m,kind:k}:null)}>
            <Glyph kind={k} color="#9fd7e6"/><span>{KINDS[k][0]}</span>
          </button>)}
      </>:<>
        <p>{KINDS[addMenu.kind][0]} · 新建特效</p>
        {addMenu.kind==='sheet'&&<>
          <p className="vs-menu-sub">主页面 / 已导入 FTX</p>
          {textures.length?textures.map(t=>
            <button type="button" role="menuitem" key={t.id} title={'用「'+t.name+'」创建手绘贴片'}
              onClick={()=>{setAddMenu(null);makeSheetFromTexture(addMenu.folderId,t.id,t.name)}}>
              <span className="vs-menu-dot"/><span>{t.name}</span></button>)
            :<p className="vs-menu-empty">主页面暂无 FTX，可在绘画页刷新区域或导入 FTX 文件</p>}
        </>}
        {addMenu.kind==='outline'&&<>
          <p className="vs-menu-sub">主页面图层轮廓</p>
          {masks.length?masks.map(l=>
            <button type="button" role="menuitem" key={l.id} title={'用「'+l.name+'」的轮廓创建击中特效'}
              onClick={()=>{setAddMenu(null);makeOutlineFromLayer(addMenu.folderId,l.id)}}>
              <span className="vs-menu-dot"/><span>{l.name}</span></button>)
            :<p className="vs-menu-empty">绘画页暂无区域图层，可导入 JSON 轮廓</p>}
        </>}
        <hr/>
        {addMenu.kind==='sheet'&&<button type="button" role="menuitem" onClick={()=>launchSheetFtxImport(addMenu.folderId)}>导入 FTX 文件…</button>}
        {addMenu.kind==='outline'&&<button type="button" role="menuitem" onClick={()=>{setAddMenu(null);makeStarOutline(addMenu.folderId)}}>内置星形轮廓</button>}
        {addMenu.kind!=='outline'&&addMenu.kind!=='sheet'&&<button type="button" role="menuitem"
          onClick={()=>{const m=addMenu;setAddMenu(null);makeUnit(m.kind!,m.folderId)}}>新建空白单体</button>}
        <button type="button" role="menuitem" onClick={()=>launchUnitImport(addMenu.folderId,addMenu.kind)}>导入 JSON 文件…</button>
        <p className="vs-menu-hint">支持工作台工程 / 单体 JSON{addMenu.kind==='outline'?'、击中特效、绘画页区域注释':''}</p>
      </>}
    </div>}
    <input type="file" hidden accept=".json,application/json" ref={unitJsonInput}
      onChange={e=>{const f=e.target.files?.[0];if(f)void importUnitJsonFile(f);e.target.value=''}}/>
    <input type="file" hidden accept=".gz,.ftx3" ref={sheetFtxInput}
      onChange={e=>{const f=e.target.files?.[0];if(f)void importSheetFtx(f);e.target.value=''}}/>
    <div className={'vs-hover-preview vs-stage'+(light?' vs-light':'')} hidden={!hoverPreview||!!previewTrack||!previewUnit}
      style={hoverPreview?{left:hoverPreview.left,top:hoverPreview.top,width:hoverPreview.width}:undefined} aria-hidden="true">
      <div className="vs-canvas-surface" ref={hoverSurface}/>
      <div className="vs-hover-title">{previewUnit?.name}</div>
      {(error||previewIssue||previewWarning)&&<div className="vs-hover-warning">
        {error||(previewIssue&&describe(previewIssue,lite))||previewWarning}
      </div>}
    </div>
    <main className="vs-center">
      <section className={'vs-stage'+(light?' vs-light':'')}>
        <div className="vs-canvas-surface" ref={stageSurface}/>
        {editingPose&&!activePreview&&<StageTransform key={row.id} row={row} pose={liveRow} zoom={zoom} limit={unit&&isBeamKind(unit.kind)?Infinity:2}
          onBegin={()=>{state.current.playing=false;setPlaying(false)}}
          onDraft={setPoseDraft}
          onCommit={(original,next,key)=>{if(original===row)changeRow(next,original,key)}}
          onDetails={()=>setTab('inspect')} onClose={()=>setPanel(null)}/>}
        <div className="vs-stage-top"><span className="vs-live">●</span><input aria-label="特效组名称" value={group.name} maxLength={56} onChange={e=>change({...group,name:e.target.value},group.id+'groupname')} onBlur={()=>{if(!group.name.trim())change({...group,name:'未命名组'})}}/>
          <span className="vs-spacer"/><button className={light?'on':''} onClick={()=>setLight(!light)}>{light?'浅色':'深色'}</button>
          <button className={lite?'on':''} onClick={()=>setLite(!lite)}>{lite?'手机档':'完整档'}</button>
          <select aria-label="预览缩放" value={zoom} onChange={e=>setZoom(+e.target.value)}>{[...new Set([.5,.75,1,1.25,1.5,2,zoom])].sort((a,b)=>a-b).map(z=><option value={z} key={z}>{Number((z*100).toPrecision(3))}%</option>)}</select>
        </div>
        <div className="vs-meter">
          <BudgetPanel phone={plans.phone} full={plans.full} p={p} lite={lite} compare={compareFtx} jump={(time,phone,id)=>{
            setLite(phone);setSingle(false);setNoise(false);setPlaying(false)
            if(id){setRid(id);setSource(false)}
            seek(time)
          }}/>
          <span>{noise?'云图':single?'独显':'当前'} {stats.calls} 次绘制 · {stats.visible} 条活跃 · {stats.instances} 实例 · 共享云场固定 {STUDIO_CLOUD_BASELINE.width}×{STUDIO_CLOUD_BASELINE.height}</span>
        </div>
        <div className="vs-stage-toggles"><button className={single?'on':''} onClick={()=>setSingle(!single)} disabled={!row}>独显</button>
          <button className={fixed?'on':''} onClick={()=>setFixed(!fixed)}>锁云</button>
          <button className={noise?'on':''} onClick={()=>setNoise(!noise)}>云密度</button></div>
        {(!row&&!noise)&&<div className="vs-empty">从单体库添加第一条轨道</div>}
        {(error||stats.warning)&&<div className="vs-warning">{error||stats.warning}</div>}
        {!error&&!stats.warning&&!noise&&issue&&<div className="vs-warning">本轨道已跳过 · {describe(issue,lite)}</div>}
      </section>
      <footer className="vs-timeline">
        <div className="vs-bar">
          <button title="回到开头" onClick={()=>{renderer.current?.restartPlayback('stage');seek(0)}}>⏮</button>
          <button className="vs-primary" title={playing?'暂停':'播放'} onClick={toggle}>{playing?'Ⅱ':'▶'}</button>
          <button className={loop?'on':''} onClick={()=>setLoop(!loop)}>循环</button>
          <select aria-label="播放速度" value={speed} onChange={e=>setSpeed(+e.target.value)}>{[.25,.5,.65,1,1.5].map(z=><option key={z} value={z}>{z}×</option>)}</select>
          <output ref={display}/><span className="vs-spacer"/>
          <button title="上移" onClick={()=>move(-1)} disabled={!row||row===group.tracks[0]}>↑</button>
          <button title="下移" onClick={()=>move(1)} disabled={!row||row===group.tracks[group.tracks.length-1]}>↓</button>
          <button disabled={!row} onClick={()=>row&&add({...row,id:uid(),start:Math.min(10,row.start+.08)})}>复制</button>
          <button disabled={!row} onClick={()=>{change({...group,tracks:group.tracks.filter(t=>t!==row)});setSource(false);setSingle(false)}}>移除</button>
        </div>
        <div className="vs-tracks" ref={timeline}>
          <div className="vs-ruler"><small>轨道　{group.tracks.length}</small><div className="vs-scrub" title="点击或拖动播放头定位"
            onPointerDown={e=>{
              if(e.button!==0||!e.isPrimary||scrubPointer.current!==null||timingDrag.current)return
              e.preventDefault()
              scrubPointer.current=e.pointerId
              e.currentTarget.setPointerCapture(e.pointerId)
              scrub.current?.focus({preventScroll:true})
              scrubAt(e)
            }}
            onPointerMove={e=>{if(scrubPointer.current===e.pointerId)scrubAt(e)}}
            onPointerUp={e=>{if(scrubPointer.current===e.pointerId)scrubAt(e)}}
            onLostPointerCapture={e=>{if(scrubPointer.current===e.pointerId)scrubPointer.current=null}}>
            <div className="vs-ruler-line"><i style={{width:Math.min(100,total/axis*100)+'%'}}/></div>
            {[0,.25,.5,.75,1].map(i=><small key={i} style={{left:i*100+'%'}}>{(i*axis).toFixed(2)}</small>)}
            <i className="vs-playhead" aria-hidden="true"/>
            <input ref={scrub} type="range" min="0" step=".001" max={seekLimit} aria-label="播放头"
              onInput={e=>{
                if(timingDrag.current?.moving)syncTimeline()
                else pauseAndSeek(+e.currentTarget.value)
              }}
              onKeyDown={e=>{
                const dir=e.key==='ArrowLeft'||e.key==='ArrowDown'?-1:e.key==='ArrowRight'||e.key==='ArrowUp'?1:0
                if(dir&&!e.altKey&&!e.ctrlKey&&!e.metaKey){
                  e.preventDefault()
                  if(!timingDrag.current?.moving)pauseAndSeek(pos.current+dir*(e.shiftKey ? .1 : .01))
                }
              }}/>
          </div></div>
          <div className="vs-track-list">
            {liveGroup.tracks.map((live,i)=>{
              const t=group.tracks[i]
              const name=findUnit(p,t).name
              const color=resolve(p,t).look.color
              const excluded=skipped.get(t.id)
              const grip=(mode:TimingMode)=>({
                onPointerDown:(e:DragEvent<HTMLButtonElement>)=>beginTiming(e,t,mode),
                onPointerMove:previewTiming,
                onPointerUp:(e:DragEvent<HTMLButtonElement>)=>{
                  if(e.pointerId!==timingDrag.current?.pointer)return
                  previewTiming(e);endTiming(e.pointerId,false)
                },
                onPointerCancel:(e:DragEvent<HTMLButtonElement>)=>endTiming(e.pointerId,true),
                onLostPointerCapture:(e:DragEvent<HTMLButtonElement>)=>endTiming(e.pointerId,true),
                onClick:(e:{detail:number})=>{if(e.detail===0)select(t)},
                onKeyDown:(e:KeyEvent<HTMLButtonElement>)=>timingKeys(e,t,mode),
              })
              return <div key={t.id} title={excluded?describe(excluded,lite):undefined} className={'vs-track'+(t===row?' selected':'')+(t.muted?' muted':'')+(excluded?' excluded':'')}>
                <div><button title={t.muted?'显示轨道':'隐藏轨道'} onClick={()=>changeRow({muted:!t.muted},t)}>{t.muted?'○':'◉'}</button>
                <button onClick={()=>select(t)} onPointerEnter={e=>hoverTrackUnit(e,t)}
                  onPointerLeave={()=>leaveTrackUnit(t)}>{excluded?'⚠ ':''}{name}</button></div>
                <div className="vs-track-lane"><div className="vs-clip" style={{color,right:`min(${(1-(live.start+live.life)/axis)*100}%, calc(100% - 36px))`,width:`max(36px, ${live.life/axis*100}%)`}}>
                  <button className="vs-clip-start" aria-label={name+' 起点'} title={`拖动起点，保留结束时间 · ${live.start.toFixed(2)} s`} {...grip('trim-start')}/>
                  <button className="vs-clip-body" aria-label={'移动 '+name} title="拖动整段特效" {...grip('move')}>{live.life.toFixed(2)}s</button>
                  <button className="vs-clip-end" aria-label={name+' 结束时间'} title={`拖动终点，保留开始时间 · ${(live.start+live.life).toFixed(2)} s`} {...grip('trim-end')}/>
                </div></div>
              </div>
            })}
            <div className="vs-needle" aria-hidden="true"><i/></div>
          </div>
        </div>
      </footer>
    </main>
    <aside className="vs-inspect">
      {row&&look&&unit?<div key={row.id}>
        <h3>属性 <small>{KINDS[unit.kind][0]}</small></h3>
        <div className="vs-switch">
          <button className={!source?'on':''} onClick={()=>setSource(false)}>当前引用</button>
          <button className={source?'on':''} onClick={()=>{setSource(true);setPanel('look')}}>共享单体</button>
        </div>
        {source?<><p className="vs-note">影响 {refs(unit.id)} 处引用，{overrideCount} 项覆盖仍保留</p>
          <input className="vs-name" aria-label="单体名称" value={unit.name} maxLength={56} onChange={e=>patchUnit({...unit,name:e.target.value},'name')} onBlur={()=>{if(!unit.name.trim())patchUnit({...unit,name:KINDS[unit.kind][0]})}}/>
        </>:null}
        {assembly&&<div className="vs-beam-group">
          <BeamDistance label="整组射程" value={assembly.distance} fit={()=>fitBeam(true)}
            on={distance=>change(retargetBeam(group,assembly.parts,distance,assembly.angle),'beam-range')}/>
          <Slider label="射击角" unit="°" value={assembly.angle} min={-180} max={180} step={1}
            on={angle=>change(retargetBeam(group,assembly.parts,assembly.distance||2,angle),'beam-angle')}/>
          <small>固定喷口，联动束芯、流线和命中点</small>
        </div>}
        <div className="vs-panels">
          {!source&&<>
            {panelButton('time',liveRow.start.toFixed(2)+' – '+(liveRow.start+liveRow.life).toFixed(2)+' s')}
            <div className="vs-panel-body" id="vs-panel-time" hidden={panel!=='time'}>
              <Slider label="起点" unit="s" max={10} on={start=>changeRow({start},row,'start')} value={liveRow.start}/>
              <Slider label="寿命" unit="s" min={.05} max={10} value={liveRow.life} on={life=>changeRow({life},row,'life')}/>
            </div>
            {panelButton('pose',liveRow.scale.toFixed(2)+'× · '+liveRow.angle.toFixed(0)+'°')}
            <div className="vs-panel-body" id="vs-panel-pose" hidden={panel!=='pose'}>
              <SubTools items={['移动','缩放','旋转','UV 扭曲']} value={poseTool} onChange={setPoseTool}/>
              <div hidden={poseTool!=='移动'}>
                <Slider label="横向" min={Math.min(-2,liveRow.x)} max={Math.max(2,liveRow.x)} value={liveRow.x} on={x=>changeRow({x},row,'x')}/>
                <Slider label="纵向" min={Math.min(-2,liveRow.y)} max={Math.max(2,liveRow.y)} value={liveRow.y} on={y=>changeRow({y},row,'y')}/>
                <button onClick={()=>changeRow({x:0,y:0})}>回到中心</button>
              </div>
              <div hidden={poseTool!=='缩放'}>
                <Slider label="缩放" min={.05} max={3} value={liveRow.scale} on={scale=>changeRow({scale},row,'scale')}/>
                <button onClick={()=>changeRow({scale:1})}>恢复原大小</button>
              </div>
              <div hidden={poseTool!=='旋转'}>
                <Slider label="角度" unit="°" min={-360} max={360} step={1} value={row.angle} on={angle=>changeRow({angle},row,'angle')}/>
                <button onClick={()=>changeRow({angle:0})}>角度归零</button>
              </div>
              <div hidden={poseTool!=='UV 扭曲'}>
                <WarpControls look={look} onMode={chooseWarp} onAmount={warp=>style({warp})}/>
              </div>
              <button className="vs-return-stage" onClick={enterStageEditing}>到舞台拖动</button>
            </div>
          </>}
          {panelButton('look',look.color.toUpperCase())}
          <div className="vs-panel-body" id="vs-panel-look" hidden={panel!=='look'}>
            <SubTools items={['颜色','形态','纹理与模板']} value={lookTool} onChange={setLookTool}/>
            <div hidden={lookTool!=='颜色'}>
              <div className="vs-line"><label className="vs-picker"><input type="color" aria-label="主色" value={look.color} onChange={e=>style({color:e.target.value})}/>{look.color.toUpperCase()}</label>
                <select aria-label="混合" value={look.blend} onChange={e=>style({blend:e.target.value as Look['blend']})}><option value="add">加色</option><option value="normal">普通透明</option></select></div>
              <div className="vs-swatches">{swatches.map(c=><button aria-label={c} key={c} style={{background:c}} onClick={()=>style({color:c})}/>)}</div>
              <Slider label="亮度" value={look.power} max={3} on={power=>style({power})}/>
              <Slider label="透明度" value={look.opacity} on={opacity=>style({opacity})}/>
            </div>
            <div hidden={lookTool!=='形态'}>
              {unit.kind==='outline'?appearance?.outline&&<OutlineControls spec={appearance.outline} masks={masks} regions={regions}
                onChange={changeOutline}/>:<>
                {spansBeam(unit.kind)?<BeamDistance label="单体束长" value={beamLength(look)}
                  on={beamLength=>style({beamLength})} fit={()=>fitBeam(false)}/>
                  :!isBeamKind(unit.kind)&&<Slider label={KINDS[unit.kind][1]} value={look.shape} on={shape=>style({shape})}/>}
                <Slider label={KINDS[unit.kind][2]} value={look.width} on={width=>style({width})}/>
                {isEnergyKind(unit.kind)&&<>
                  <Slider label={fields.glow} value={look.glow??ENERGY_DEFAULTS.glow} on={glow=>style({glow})}/>
                  <Slider label={fields.shards} value={look.shards??ENERGY_DEFAULTS.shards} on={shards=>style({shards})}/>
                </>}
                {unit.kind==='ring'&&!look.texture&&<label className="vs-line">环形模式
                  <select aria-label="环形模式" value={look.ringMotion??'burst'} onChange={e=>style({ringMotion:e.target.value as 'burst'|'field'|'field-volume'})}>
                    <option value="burst">冲击扩散</option><option value="field">持续范围光雾</option><option value="field-volume">立体领域光幕</option>
                  </select></label>}
                {unit.kind==='ring'&&look.ringMotion==='field-volume'&&!look.texture&&<Slider label="法向升程 / 半径" min={0} max={.6} value={look.fieldHeight??.24} on={fieldHeight=>style({fieldHeight})}/>}
                {unit.kind==='spark'&&!look.texture&&<label className="vs-line">发射模式
                  <select aria-label="粒子发射模式" value={look.particleMotion??'burst'} onChange={e=>style({particleMotion:e.target.value as 'burst'|'ember'})}>
                    <option value="burst">碎星迸射</option><option value="ember">上升火星</option>
                  </select></label>}
                {unit.kind==='smoke'&&!look.texture&&<>
                  <Slider label="烟雾浓度" min={0} max={3} value={look.smokeDensity??1} on={smokeDensity=>style({smokeDensity})}/>
                  <Slider label="烟羽升程" min={0} max={3} value={look.smokeRise??(.28+.71*look.shape)} on={smokeRise=>style({smokeRise})}/>
                </>}
                {isParticle(unit.kind)&&<Slider label="数量" min={1} max={96} step={1} value={look.count} on={count=>style({count})}/>}
                <Slider label="云调制" value={look.cloud} on={cloud=>style({cloud})}/>
                {!look.texture&&unit.kind!=='dawn-burst'&&unit.kind!=='sheet'&&<>
                  <Slider label="共享云纹细节" value={look.fractal??0} on={fractal=>style({fractal})}/>
                  <Slider label="云纹尺度" value={look.fractalScale??FRACTAL_SCALE} on={fractalScale=>style({fractalScale})}/>
                </>}
                {source&&<WarpControls look={look} onMode={chooseWarp} onAmount={warp=>style({warp})}/>}
              </>}
            </div>
            <div hidden={lookTool!=='纹理与模板'}>
              {unit.kind!=='outline'&&<>
              <div className="vs-line">
                <select aria-label="FTX 纹理" value={look.texture} onChange={e=>style({texture:e.target.value})}>
                  <option value="">{unit.kind==='sheet'?'请选择 FTX':'无外部纹理'}</option>
                  {look.texture&&!textures.find(s=>s.id===look.texture)&&<option value={look.texture}>缺失的 FTX</option>}
                  {textures.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
                <input type="file" hidden ref={ftx} accept=".gz,.ftx3" onChange={e=>{const f=e.target.files?.[0];if(f)void importTex(f);e.target.value=''}}/>
                <button onClick={()=>ftx.current?.click()}>＋ FTX</button>
              </div>
              {look.texture&&<Slider label="着色比例" value={look.tint} on={tint=>style({tint})}/>}
              {look.texture&&panel==='look'&&lookTool==='纹理与模板'&&<FtxControls key={look.texture} look={look} on={style}/>}
              </>}
              <div className="vs-line">
                <select aria-label="模板缓冲图层" value={look.stencil} onChange={e=>style({stencil:e.target.value})}>
                  <option value="">模板裁剪 · 关闭</option>
                  {look.stencil&&!masks.find(s=>s.id===look.stencil)&&<option value={look.stencil}>模板缺失</option>}
                  {masks.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
                <button disabled={!look.stencil} className={look.invert?'on':''} onClick={()=>style({invert:!look.invert})}>反选</button>
              </div>
              {!masks.length&&<p>绘画页刷新区域后可用图层裁剪</p>}
            </div>
          </div>
        </div>
        {!source&&<>
          <details className="vs-reference-tools"><summary>引用设置</summary>
            <div className="vs-line">
              <button onClick={()=>changeRow({overrides:{},outlineOverrides:undefined})} disabled={!overrideCount}>清除覆盖 · {overrideCount}</button>
              <button onClick={detach} title="用当前效果新建单体，并切换这条引用">另存为单体</button>
            </div>
            {!!overrideCount&&<div className="vs-overrides">
              <small>逐项恢复共享值</small>
              {row.outlineOverrides&&<button title="恢复共享轮廓形态" onClick={()=>changeRow({outlineOverrides:undefined})}>轮廓形态 ×</button>}
              {activeOverride.map(k=>{
                const name=k==='shape'?KINDS[unit.kind][1]:k==='width'?KINDS[unit.kind][2]:fields[k]
                return <button key={k} title={'恢复共享'+name} onClick={()=>{
                  const overrides={...row.overrides}
                  delete overrides[k]
                  changeRow({overrides})
                }}>{name} ×</button>
              })}
            </div>}
          </details>
        </>}
      </div>:<p>选择轨道以调整属性</p>}
    </aside>
    {notice&&<button className="vs-toast" onClick={()=>tell('')}>{notice}　×</button>}
  </div>
}
