import { useRef } from 'react'
import { MOBILE, FULL, METRICS, NAMES, type Plan, type Metric, type Exclusion } from './budget'
import { findUnit, type Project } from './presets'
import { STUDIO_CLOUD_BASELINE } from './cloud/StudioCloud'

function value(k:Metric,n:number) {
  if(k==='bytes')return (n/1024**2).toFixed(2)+' MiB'
  if(k==='coverage'||k==='reads'||k==='warped')return n.toFixed(2)+'×'
  return String(n)
}
const tips:Record<Metric,string>={
  rows:'关闭闲置轨道或拆组',active:'错开轨道起点或缩短寿命',calls:'错峰，或相邻排列可合批或共享模板的轨道',
  triangles:'简化模板轮廓或减少几何层数',instances:'减少粒子数量。合批时整个批次都会提交',
  coverage:'缩小大面积烟团、贴片或模板',warped:'降低扭曲区域的缩放，或把扭曲设为 0',
  reads:'缩小覆盖，或关闭次要轨道的云调制',bytes:'复用同一帧或缩小 FTX 有效区域',
}
export function describe(x:Exclusion,lite:boolean) {
  const k=x.reason
  if(k==='texture')return '缺少 FTX，请绑定纹理或重新导入原文件'
  if(k==='stencil')return '缺少模板，请在绘画页刷新区域'
  return NAMES[k]+' '+value(k,x.requested)+' > '+value(k,(lite?MOBILE:FULL)[k])+' · '+tips[k]
}
export function BudgetPanel({phone,full,p,lite,jump}:{
  phone:Plan;full:Plan;p:Project;lite:boolean;jump:(time:number,lite:boolean,id?:string)=>void
}){
  const dialog=useRef<HTMLDialogElement>(null)
  const current=lite?phone:full
  const warning=phone.skipped.length||full.skipped.length
  const go=(time:number,profile:boolean,id?:string)=>{
    dialog.current?.close()
    jump(time,profile,id)
  }
  return <>
    <button className={'vs-limit'+(warning?' over':'')} onClick={()=>dialog.current?.showModal()}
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
      <div className="vs-budget-baseline">
        <b>场景固定成本</b>
        <span>共享天空云场 · {STUDIO_CLOUD_BASELINE.width}×{STUDIO_CLOUD_BASELINE.height} · 双缓冲过渡</span>
        <small>云场持续运行一次。下方采样估算只计算特效对云纹理的增量读取。</small>
      </div>
      {[phone,full].map(plan=>plan.skipped.length>0&&<section key={String(plan.lite)}>
        <h4>{plan.lite?'手机档':'完整档'}跳过 {plan.skipped.length} 条 · 点击定位</h4>
        {plan.skipped.map(x=><button key={x.row.id} onClick={()=>go(x.at,plan.lite,x.row.id)}>
          <b>{x.at.toFixed(3)} s　{findUnit(p,x.row).name}</b>
          <span>{describe(x,plan.lite)}</span>
        </button>)}
      </section>)}
      <p>覆盖与采样按标准视图短边平方估算，包含透明区。每段共享模板只计一次写入和一次恢复。FTX 按唯一帧计费。云场属于场景固定成本，浏览器与游戏其他开销另计。</p>
    </dialog>
  </>
}
