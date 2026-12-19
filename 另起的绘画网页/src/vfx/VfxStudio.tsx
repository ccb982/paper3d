import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useAppStore } from '../stores/useAppStore'
import { KINDS, STORAGE, clamp, duration, factory, findUnit, parseProject, resolve, track, uid, upgradeDemo,
  type Group, type Look, type PresetId, type Project, type Track, type Unit } from './presets'
import { PreviewRenderer } from './preview/PreviewRenderer'
import { STUDIO_CLOUD_BASELINE } from './cloud/StudioCloud'
import { importStudioFtx, listImportedFtx, restoreStudioFtx, studioTextureBytes, studioStencilCost } from './studioTextures'
import { planBudget } from './budget'
import { BudgetPanel, describe } from './BudgetPanel'
import { listTextureSlots } from './texturePool'
import './studio.css'

const icons: Record<PresetId, string> = {
  ribbon:'M3 28Q8 5 37 7Q16 10 3 28ZM6 30Q22 29 36 13Q30 26 6 30Z M4 21Q9 7 23 5',
  ring:'M2 24C0 16 28 5 37 13S9 34 2 24Z M6 22C5 18 30 8 33 15S9 29 6 22Z M20 6L20 31',
  spark:'M21 1L23 15L34 19L23 21L19 36L17 21L5 19L17 15Z M10 9L4 4 M32 8L35 5 M30 28L36 33 M9 26L4 30',
  smoke:'M9 29C-2 27 4 15 10 17C7 8 23 3 26 15C39 12 39 29 28 29Z M11 17Q17 16 17 23 M22 25Q25 19 32 21',
  decal:'M20 2L36 19L20 36L4 19Z M8 7L32 7L32 31L8 31Z M20 10L29 19L20 28L11 19Z',
  sheet:'M5 6H35V32H5Z M6 28L16 16L22 22L26 17L34 27 M24 12L26 12',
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
function initial(){
  try {
    const data=localStorage.getItem(STORAGE)
    if(data) return {p:upgradeDemo(parseProject(data)),error:''}
  } catch { return {p:factory(),error:'原工程无法读取，已保留本地副本。可导入工程恢复。'} }
  return {p:factory(),error:''}
}
const swatches=['#53f6ff','#5993ff','#bd73ff','#ff538b','#ff762d','#ffdf86','#63ffd1','#ffffff']
const resources={textureBytes:studioTextureBytes,stencilCost:studioStencilCost}
const fields:Record<keyof Look,string>={
  color:'主色',power:'亮度',opacity:'透明度',warp:'UV 扭曲',cloud:'云调制',shape:'形态',width:'宽度',
  count:'数量',texture:'FTX',stencil:'模板',invert:'反选',tint:'着色比例',blend:'混合',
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
  const [error,setError]=useState('')
  const [slots,setSlots]=useState(listImportedFtx)
  const [tab,setTab]=useState('stage')
  const [stats,setStats]=useState({visible:0,calls:0,instances:0,warning:''})
  const [history,setHistory]=useState<{past:Project[],future:Project[]}>({past:[],future:[]})
  const lastEdit=useRef({key:'',time:0})
  const canvas=useRef<HTMLCanvasElement>(null)
  const renderer=useRef<PreviewRenderer|null>(null)
  const file=useRef<HTMLInputElement>(null)
  const resetDialog=useRef<HTMLDialogElement>(null)
  const ftx=useRef<HTMLInputElement>(null)
  const scrub=useRef<HTMLInputElement>(null)
  const needle=useRef<HTMLDivElement>(null)
  const display=useRef<HTMLOutputElement>(null)
  const pos=useRef(.4)
  const dirty=useRef(true)
  const wake=useRef<()=>void>(()=>{})
  const invalidate=()=>{dirty.current=true;wake.current()}
  const current=useRef({p,row,source})
  current.current={p,row,source}
  const total=duration(group)
  const state=useRef({playing,speed,loop,total,fixed})
  state.current={playing,speed,loop,total,fixed}
  const frames=useAppStore(s=>s.frameDataMap)
  const layers=useAppStore(s=>s.layers)
  const regions=useAppStore(s=>s.regionEntities)
  const textures=useMemo(()=>[...listTextureSlots(frames,layers).filter(s=>s.hasFtx),...slots],[frames,layers,slots])
  const plans=useMemo(()=>{
    const rows=group.tracks.map(t=>resolve(p,t))
    return {phone:planBudget(rows,true,resources),full:planBudget(rows,false,resources)}
  },[p,group,textures,regions])
  const groupPlan=lite?plans.phone:plans.full
  const plan=useMemo(()=>{
    if(!single||!row)return groupPlan
    const item=resolve(p,row)
    item.muted=false
    if(source)item.look=findUnit(p,row).look
    return planBudget([item],lite,resources)
  },[groupPlan,single,row,p,lite,source])
  const skipped=useMemo(()=>new Map(groupPlan.skipped.map(x=>[x.row.id,x])),[groupPlan])
  const issue=single?plan.skipped[0]:row&&skipped.get(row.id)
  const masks=layers.filter(l=>regions[l.id]?.some(e=>e.boundary.some(r=>r.length>=3)))
  const look=unit && row ? source?unit.look:resolve(p,row).look : null
  const refCounts=useMemo(()=>{
    const counts=new Map<string,number>()
    for(const g of p.groups)for(const t of g.tracks)counts.set(t.unit,(counts.get(t.unit)??0)+1)
    return counts
  },[p.groups])
  const refs=(id:string)=>refCounts.get(id)??0
  const seek=(t:number)=>{pos.current=clamp(t,0,state.current.total);invalidate()}
  const tell=(msg:string)=>setNotice(msg)

  useEffect(()=>{
    let live=true
    restoreStudioFtx().then(items=>{if(live)setSlots(items)}).catch(()=>{if(live)tell('无法恢复本地 FTX，请重新导入')})
    return ()=>{live=false}
  },[])
  // 浏览器后退会直接卸载工作台，补存尚在防抖窗口中的最后一次修改。
  useEffect(()=>()=> {
    const project=current.current.p
    if(start.error&&project===start.p)return
    try{localStorage.setItem(STORAGE,JSON.stringify(project))}catch{/* 页面关闭后无法展示提示 */}
  },[start])
  useEffect(()=>{
    if(p===start.p && start.error) return
    const store=()=>{
      try{localStorage.setItem(STORAGE,JSON.stringify(p));setSaved(true)}
      catch{setSaved(false)}
    }
    const id=setTimeout(store,220)
    window.addEventListener('pagehide',store)
    return ()=>{ clearTimeout(id); window.removeEventListener('pagehide',store) }
  },[p,start])
  useEffect(()=>{
    let raf=0, last=0, lastStat=-1000
    const el=canvas.current!
    let engine:PreviewRenderer
    try {engine=new PreviewRenderer(el,{alwaysCloud:true})}
    catch {setError('无法初始化 WebGL 2，请检查硬件加速设置。');return}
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
    const tick=(now:number)=>{
      raf=0
      const s=state.current
      const dt=last===0?0:Math.min(.08,(now-last)/1000)
      last=now
      if(!document.hidden && (dirty.current||s.playing)){
        const changed=dirty.current
        dirty.current=false
        if(s.playing)pos.current+=dt*s.speed
        if(pos.current>=s.total && s.playing) {
          if(s.loop)pos.current%=s.total
          else {pos.current=s.total;setPlaying(false)}
        }
        const t=pos.current=Math.min(pos.current,s.total)
        if(scrub.current)scrub.current.value=String(t)
        if(display.current)display.current.value=t.toFixed(2)+' / '+s.total.toFixed(2)+' s'
        if(needle.current)needle.current.style.left=t/s.total*100+'%'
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
      document.removeEventListener('visibilitychange',visibility)
      cancelAnimationFrame(raf);ro.disconnect();engine.dispose();renderer.current=null
    }
  },[])
  useEffect(()=>{
    renderer.current?.configure(plan,zoom,noise)
    invalidate()
  },[plan,zoom,noise])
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
  function style(patch:Partial<Look>){
    if(!unit)return
    const key=Object.keys(patch)[0]
    if(source)patchUnit({...unit,look:{...unit.look,...patch}},key)
    else changeRow({overrides:{...row.overrides,...patch}},row,key)
  }
  const select=(t:Track)=>{
    setRid(t.id);setSource(false);setNoise(false)
    if(!playing || pos.current<t.start || pos.current>=t.start+t.life)seek(t.start+t.life*.34)
  }
  function choose(g:Group){
    setGid(g.id);setRid(g.tracks[0]?.id);setSource(false);setSingle(false);setNoise(false)
    pos.current=duration(g)*.29;invalidate()
  }
  function resetStudio(restoreProject:boolean){
    resetDialog.current?.close()
    if(restoreProject){
      const defaults=factory()
      edit(defaults)
      choose(defaults.groups[0])
      tell('已恢复默认工程，可点击 ↶ 撤销')
    }else{
      setSingle(false);setNoise(false)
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
  function add(u:Unit,duplicate=false) {
    if(group.tracks.length>=128)return tell('当前组已满，请新建特效组')
    const overrides=u.kind==='sheet'&&!u.look.texture&&textures[0]?{texture:textures[0].id}:{}
    const t=duplicate?{...row,id:uid(),start:Math.min(10,row.start+.08)}:track(u.id,0,1,{overrides})
    change({...group,tracks:[...group.tracks,t]})
    setRid(t.id);setSource(false);setNoise(false)
    pos.current=t.start+t.life*.34
    setTab('stage')
  }
  function detach(){
    if(!unit||!look)return
    const u:Unit={...unit,id:uid(),name:unit.name.slice(0,50)+' '+(p.units.length+1),look:{...resolve(p,row).look}}
    const g={...group,tracks:group.tracks.map(t=>t===row?{...row,unit:u.id,overrides:{}}:t)}
    edit({...p,units:[...p.units,u],groups:p.groups.map(x=>x===group?g:x)})
    setSource(true)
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
      const project=parseProject(await file.text())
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
  const toggle=()=>{if(pos.current>=total)seek(0);setPlaying(v=>!v)}
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{
      if(document.querySelector('.vs dialog[open]'))return
      if((e.target as HTMLElement)?.closest('input,select,button,textarea'))return
      if(e.code==='Space'){e.preventDefault();toggle()}
      if(e.ctrlKey && e.key.toLowerCase()==='z'){e.preventDefault();undo(e.shiftKey)}
    }
    window.addEventListener('keydown',key)
    return ()=>window.removeEventListener('keydown',key)
  })
  const activeOverride=row?Object.keys(row.overrides) as (keyof Look)[]:[]
  return <div className="vs" data-tab={tab}>
    <header className="vs-top">
      <button onClick={()=>{try{if(!start.error||p!==start.p)localStorage.setItem(STORAGE,JSON.stringify(p))}catch{if(!confirm('保存失败，仍要离开吗？'))return}onClose()}}>‹ 绘画</button>
      <div className="vs-brand"><b>✧</b> FTX <span>特效工作台</span></div>
      <span className="vs-spacer"/>
      <span className="vs-saved">{saved?'✓ 已保存至本机':'未保存'}</span>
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
    <nav className="vs-nav">{[['library','单体库'],['stage','预览'],['inspect','属性']].map(([id,name])=><button key={id} className={tab===id?'on':''} onClick={()=>setTab(id)}>{name}</button>)}</nav>
    <aside className="vs-library">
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
      <h3>单体库 <small>{p.units.length}</small></h3>
      <p>点击加入当前组，可重复添加</p>
      {p.units.map(u=><div key={u.id} className="vs-unit-row"><button className="vs-unit" title={KINDS[u.kind][3]} onClick={()=>add(u)}>
        <Glyph kind={u.kind} color={u.look.color}/><span>{u.name}<small>{refs(u.id)} 处引用</small></span><b>＋</b></button>
        {refs(u.id)===0&&u.id!==u.kind&&<button title="移除闲置单体" onClick={()=>edit({...p,units:p.units.filter(x=>x!==u)})}>×</button>}</div>)}
    </aside>
    <main className="vs-center">
      <section className={'vs-stage'+(light?' vs-light':'')}>
        <canvas ref={canvas} aria-label="实时特效预览"/>
        <div className="vs-stage-top"><span className="vs-live">●</span><input aria-label="特效组名称" value={group.name} maxLength={56} onChange={e=>change({...group,name:e.target.value},group.id+'groupname')} onBlur={()=>{if(!group.name.trim())change({...group,name:'未命名组'})}}/>
          <span className="vs-spacer"/><button className={light?'on':''} onClick={()=>setLight(!light)}>{light?'浅色':'深色'}</button>
          <button className={lite?'on':''} onClick={()=>setLite(!lite)}>{lite?'手机档':'完整档'}</button>
          <select aria-label="预览缩放" value={zoom} onChange={e=>setZoom(+e.target.value)}>{[.5,.75,1,1.25,1.5,2].map(z=><option value={z} key={z}>{z*100}%</option>)}</select>
        </div>
        <div className="vs-meter">
          <BudgetPanel phone={plans.phone} full={plans.full} p={p} lite={lite} jump={(time,phone,id)=>{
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
          <button title="回到开头" onClick={()=>seek(0)}>⏮</button>
          <button className="vs-primary" title={playing?'暂停':'播放'} onClick={toggle}>{playing?'Ⅱ':'▶'}</button>
          <button className={loop?'on':''} onClick={()=>setLoop(!loop)}>循环</button>
          <select aria-label="播放速度" value={speed} onChange={e=>setSpeed(+e.target.value)}>{[.25,.5,.65,1,1.5].map(z=><option key={z} value={z}>{z}×</option>)}</select>
          <output ref={display}/><span className="vs-spacer"/>
          <button title="上移" onClick={()=>move(-1)} disabled={!row||row===group.tracks[0]}>↑</button>
          <button title="下移" onClick={()=>move(1)} disabled={!row||row===group.tracks[group.tracks.length-1]}>↓</button>
          <button disabled={!unit} onClick={()=>unit&&add(unit,true)}>复制</button>
          <button disabled={!row} onClick={()=>{change({...group,tracks:group.tracks.filter(t=>t!==row)});setSource(false);setSingle(false)}}>移除</button>
        </div>
        <div className="vs-tracks">
          <div className="vs-ruler"><small>轨道　{group.tracks.length}</small><div>
            {[0,.25,.5,.75,1].map(i=><small key={i}>{(i*total).toFixed(2)}</small>)}
            <input ref={scrub} type="range" min="0" step=".001" max={total} aria-label="播放头" onInput={e=>{setPlaying(false);seek(+e.currentTarget.value)}}/>
          </div></div>
          <div className="vs-track-list">
            {group.tracks.map(t=>{
              const data=resolve(p,t)
              const excluded=skipped.get(t.id)
              return <div key={t.id} title={excluded?describe(excluded,lite):undefined} className={'vs-track'+(t===row?' selected':'')+(t.muted?' muted':'')+(excluded?' excluded':'')}>
                <div><button title={t.muted?'显示轨道':'隐藏轨道'} onClick={()=>changeRow({muted:!t.muted},t)}>{t.muted?'○':'◉'}</button>
                <button onClick={()=>select(t)}>{excluded?'⚠ ':''}{findUnit(p,t).name}</button></div>
                <div><button aria-label={'选择 '+findUnit(p,t).name} onClick={()=>select(t)} style={{color:data.look.color,left:t.start/total*100+'%',width:t.life/total*100+'%'}}>{t.life.toFixed(2)}s</button></div>
              </div>
            })}
            <div className="vs-needle"><i ref={needle}/></div>
          </div>
        </div>
      </footer>
    </main>
    <aside className="vs-inspect">
      {row&&look&&unit?<div key={row.id}>
        <h3>属性 <small>{KINDS[unit.kind][0]}</small></h3>
        <div className="vs-switch">
          <button className={!source?'on':''} onClick={()=>setSource(false)}>当前引用</button>
          <button className={source?'on':''} onClick={()=>setSource(true)}>共享单体</button>
        </div>
        {source?<><p className="vs-note">影响 {refs(unit.id)} 处引用，已覆盖的属性除外</p>
          <input className="vs-name" aria-label="单体名称" value={unit.name} maxLength={56} onChange={e=>patchUnit({...unit,name:e.target.value},'name')} onBlur={()=>{if(!unit.name.trim())patchUnit({...unit,name:KINDS[unit.kind][0]})}}/>
        </>:<div className="vs-line">
          <button onClick={()=>changeRow({overrides:{}})} disabled={!activeOverride.length}>清除覆盖 · {activeOverride.length}</button>
          <button onClick={detach} title="用当前效果新建单体，并切换这条引用">另存为单体</button>
        </div>}
        {!!activeOverride.length&&<div className="vs-overrides">
          <small>{source?'本轨道已覆盖':'逐项恢复共享值'}</small>
          {activeOverride.map(k=>{
            const name=k==='shape'?KINDS[unit.kind][1]:k==='width'?KINDS[unit.kind][2]:fields[k]
            return <button key={k} disabled={source} title={'恢复共享'+name} onClick={()=>{
              const overrides={...row.overrides}
              delete overrides[k]
              changeRow({overrides})
            }}>{name}{!source&&' ×'}</button>
          })}
        </div>}
        <h4>颜色与混合</h4>
        <div className="vs-line"><label className="vs-picker"><input type="color" aria-label="主色" value={look.color} onChange={e=>style({color:e.target.value})}/>{look.color.toUpperCase()}</label>
          <select aria-label="混合" value={look.blend} onChange={e=>style({blend:e.target.value as Look['blend']})}><option value="add">加色</option><option value="normal">普通透明</option></select></div>
        <div className="vs-swatches">{swatches.map(c=><button aria-label={c} key={c} style={{background:c}} onClick={()=>style({color:c})}/>)}</div>
        <Slider label="亮度" value={look.power} max={3} on={power=>style({power})}/>
        <Slider label="透明度" value={look.opacity} on={opacity=>style({opacity})}/>
        <h4>形态与纹理</h4>
        <Slider label={KINDS[unit.kind][1]} value={look.shape} on={shape=>style({shape})}/>
        <Slider label={KINDS[unit.kind][2]} value={look.width} on={width=>style({width})}/>
        {(unit.kind==='spark'||unit.kind==='smoke')&&<Slider label="数量" min={1} max={96} step={1} value={look.count} on={count=>style({count})}/>}
        <Slider label="云调制" value={look.cloud} on={cloud=>style({cloud})}/>
        <Slider label="UV 扭曲" value={look.warp} on={warp=>style({warp})}/>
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
        <div className="vs-line">
          <select aria-label="模板缓冲图层" value={look.stencil} onChange={e=>style({stencil:e.target.value})}>
            <option value="">模板裁剪 · 关闭</option>
            {look.stencil&&!masks.find(s=>s.id===look.stencil)&&<option value={look.stencil}>模板缺失</option>}
            {masks.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <button disabled={!look.stencil} className={look.invert?'on':''} onClick={()=>style({invert:!look.invert})}>反选</button>
        </div>
        {!masks.length&&<p>绘画页刷新区域后可用图层裁剪</p>}
        {!source&&<>
          <h4>时序与位置</h4>
          <Slider label="起点" unit="s" max={10} on={start=>changeRow({start},row,'start')} value={row.start}/>
          <Slider label="寿命" unit="s" min={.05} max={Math.max(3,row.life)} value={row.life} on={life=>changeRow({life},row,'life')}/>
          <Slider label="缩放" min={.05} max={3} value={row.scale} on={scale=>changeRow({scale},row,'scale')}/>
          <Slider label="角度" unit="°" min={-360} max={360} step={1} value={row.angle} on={angle=>changeRow({angle},row,'angle')}/>
          <Slider label="横向" min={-2} max={2} value={row.x} on={x=>changeRow({x},row,'x')}/>
          <Slider label="纵向" min={-2} max={2} value={row.y} on={y=>changeRow({y},row,'y')}/>
        </>}
      </div>:<p>选择轨道以调整属性</p>}
    </aside>
    {notice&&<button className="vs-toast" onClick={()=>tell('')}>{notice}　×</button>}
  </div>
}
