import { useRef, useState } from 'react'
import type { PreviewRenderer } from './preview/PreviewRenderer'
import { MOBILE, FULL, METRICS, NAMES, type Plan, type Metric, type Exclusion } from './budget'
import { findUnit, type Project } from './presets'
import { STUDIO_CLOUD_BASELINE } from './cloud/StudioCloud'

function value(k:Metric,n:number) {
  if(k==='bytes')return n>0&&n<1024**2 ? (n/1024).toFixed(1)+' KiB' : (n/1024**2).toFixed(2)+' MiB'
  if(k==='coverage'||k==='reads'||k==='warped'||k==='volume')return n.toFixed(2)+'×'
  return String(n)
}
const tips:Record<Metric,string>={
  rows:'关闭闲置轨道或拆组',active:'错开轨道起点或缩短寿命',calls:'错峰，或相邻排列可合批或共享模板的轨道',
  triangles:'简化模板轮廓或减少几何层数',instances:'减少同时活跃的粒子数量，或错开轨道时间',
  coverage:'缩小大面积烟团、贴片或模板',warped:'降低扭曲区域的缩放，或把扭曲设为 0',
  reads:'缩小覆盖、缓存配色或减少云调制',volume:'减少同时出现的体积火焰或缩小覆盖区域',bytes:'多配色可共享实时索引图，或缩小 FTX 有效区域',
}
export function describe(x:Exclusion,lite:boolean) {
  const k=x.reason
  if(k==='texture')return '缺少 FTX，请绑定纹理或重新导入原文件'
  if(k==='stencil')return '缺少模板，请在绘画页刷新区域'
  return NAMES[k]+' '+value(k,x.requested)+' > '+value(k,(lite?MOBILE:FULL)[k])+' · '+tips[k]
}
export function BudgetPanel({phone,full,p,lite,jump,compare}:{
  phone:Plan;full:Plan;p:Project;lite:boolean;jump:(time:number,lite:boolean,id?:string)=>void
  compare:()=>ReturnType<PreviewRenderer['compareFtx']>
}){
  const dialog=useRef<HTMLDialogElement>(null)
  const [testing,setTesting]=useState(false)
  const [result,setResult]=useState('')
  async function measure(){
    setTesting(true)
    setResult('')
    try{
      const {cached,live,calls,size,time,samples}=await compare()
      setResult(`${time.toFixed(2)} s · ${size} · ${samples} 次中位数\n缓存 ${cached.toFixed(3)} ms（${calls[0]} 次绘制）\n实时 ${live.toFixed(3)} ms（${calls[1]} 次绘制）`)
    }catch(e){ setResult(e instanceof Error?e.message:String(e)) }
    finally{setTesting(false)}
  }
  const current=lite?phone:full
  const ftx=current.ftx
  const saved=ftx.cachedBytes-ftx.liveBytes
  const side=lite?720:1080
  const warning=phone.skipped.length||full.skipped.length
  const go=(time:number,profile:boolean,id?:string)=>{
    dialog.current?.close()
    jump(time,profile,id)
  }
  return <>
    <button className={'vs-limit'+(warning?' over':'')} onClick={()=>{setResult('');dialog.current?.showModal()}}
      title="查看两档整组预算及峰值时刻">
      {warning?(phone.skipped.length?'手机档跳过 '+phone.skipped.length+' 条':'完整档跳过 '+full.skipped.length+' 条'):
        '预算 '+current.peak.calls+'/'+(lite?MOBILE:FULL).calls+' 绘制'}
    </button>
    <dialog ref={dialog} className="vs-budget" aria-labelledby="budget-title">
      <h3 id="budget-title">整组性能预算<span className="vs-spacer"/><button onClick={()=>dialog.current?.close()} aria-label="关闭预算">×</button></h3>
      <p>从上到下为轨道分配额度。超限轨道保留在工程里，整段跳过。点击数值可跳到该档峰值。</p>
      <div className="vs-metrics">
        <div><b>峰值 / 上限</b><b>手机档</b><b>完整档</b></div>
        {METRICS.map(k=><div key={k}>
          <span>{NAMES[k]}</span>
          {[phone,full].map(plan=>{
            const n=plan.peak[k], cap=(plan.lite?MOBILE:FULL)[k], global=k==='rows'||k==='bytes'
            return <button key={String(plan.lite)} disabled={global||!n}
              title={global?'整组常驻':plan.time[k].toFixed(3)+' s'}
              onClick={()=>go(plan.time[k],plan.lite)}>
              <i style={{width:100*n/cap+'%'}} className={n===cap?'at-cap':''}/>
              <span>{value(k,n)} / {value(k,cap)}</span>
            </button>
          })}
        </div>)}
      </div>
      {!!ftx.palettes&&<div className="vs-budget-baseline">
        <b>FTX 配色对比 · {lite?'手机档':'完整档'}</b>
        <span>全缓存　{value('bytes',ftx.cachedBytes)} · {ftx.variants} 份成图 · 读 1 次</span>
        <span>全实时　{value('bytes',ftx.liveBytes)} · {ftx.palettes} 行调色板 · 读 2 次</span>
        <span>{saved>0?'全实时省 '+value('bytes',saved):'缓存更省，适合固定配色'}</span>
        <small>按短边 {side} px 估算，从 {ftx.peakTime.toFixed(2)} s 起的重叠区间最多覆盖约
          {' '+Math.ceil(ftx.livePeak*side*side).toLocaleString()+' '}个片元。实时模式下，有效片元多查一次表并计算 HSL 转 RGB。</small>
        <small>估算包括被跳过的有效素材和透明区。上表按已接纳的轨道计算。</small>
        <div className="vs-line">
          <button disabled={testing} onClick={measure}>{testing?'测量中…':'测当前帧 GPU 耗时'}</button>
        </div>
        <small>仅测本机已接纳轨道的整组绘制，固定时间和云场，不计首次加载。建议暂停在特效最密集的一帧。</small>
        <output style={{whiteSpace:'pre-line'}} aria-live="polite">{result}</output>
      </div>}
      <div className="vs-budget-baseline">
        <b>场景固定成本</b>
        <span>共享天空云场 · {STUDIO_CLOUD_BASELINE.width}×{STUDIO_CLOUD_BASELINE.height} · 双缓冲过渡</span>
        <small>云场持续运行一次。上方采样估算只计算特效读取的素材和云纹理。</small>
      </div>
      {[phone,full].map(plan=>plan.skipped.length>0&&<section key={String(plan.lite)}>
        <h4>{plan.lite?'手机档':'完整档'}跳过 {plan.skipped.length} 条 · 点击定位</h4>
        {plan.skipped.map(x=><button key={x.row.id} onClick={()=>go(x.at,plan.lite,x.row.id)}>
          <b>{x.at.toFixed(3)} s　{findUnit(p,x.row).name}</b>
          <span>{describe(x,plan.lite)}</span>
        </button>)}
      </section>)}
      <p>覆盖与采样按标准视图短边平方估算，包含透明区。每段共享模板只计一次写入和一次恢复。缓存按帧和配色去重，实时按帧和调色板去重，两种模式混用会各占一份大图。</p>
    </dialog>
  </>
}
