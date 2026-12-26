import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { SPAN } from './budget'
import { clamp, type Track } from './presets'
import { GUIDE_RADIUS, pixelsPerUnit, transformPose, type Pose, type TransformMode } from './transformMath'

export type PoseDraft={row:Track;pose:Pose}
type Gesture={row:Track;pose:Pose;mode:TransformMode;pointer:number;target:HTMLButtonElement;x:number;y:number;ppu:number}
const equal=(a:Pose,b:Pose)=>a.x===b.x&&a.y===b.y&&a.scale===b.scale

export function StageTransform({row,pose,zoom,limit,onBegin,onDraft,onCommit,onClose,onDetails}:{
  row:Track;pose:Pose;zoom:number;limit?:number
  onBegin:()=>void;onDraft:(draft:PoseDraft|null)=>void
  onCommit:(row:Track,pose:Pose,key?:string)=>void;onClose:()=>void;onDetails:()=>void
}){
  const layer=useRef<HTMLDivElement>(null)
  const gesture=useRef<Gesture|null>(null)
  const [size,setSize]=useState({width:0,height:0})
  const [dragging,setDragging]=useState<TransformMode|null>(null)
  useLayoutEffect(()=>{
    const el=layer.current!
    const resize=()=>setSize(prev=>prev.width===el.clientWidth&&prev.height===el.clientHeight
      ?prev:{width:el.clientWidth,height:el.clientHeight})
    const ro=new ResizeObserver(resize)
    ro.observe(el)
    resize()
    return ()=>ro.disconnect()
  },[])
  useEffect(()=>{
    const cancel=()=>{
      const d=gesture.current
      if(!d)return
      gesture.current=null
      if(d.target.hasPointerCapture(d.pointer))d.target.releasePointerCapture(d.pointer)
      onDraft(null);setDragging(null)
    }
    const key=(e:globalThis.KeyboardEvent)=>{
      if(!gesture.current)return
      if(e.key==='Escape'||((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z')){
        e.preventDefault();cancel()
      }
    }
    window.addEventListener('keydown',key,true)
    window.addEventListener('blur',cancel)
    return ()=>{
      window.removeEventListener('keydown',key,true)
      window.removeEventListener('blur',cancel)
      if(gesture.current)onDraft(null)
    }
  },[onDraft])
  const {width,height}=size
  const ppu=pixelsPerUnit(width,height,SPAN/zoom)
  const centerX=width/2+pose.x*ppu
  const centerY=height/2-pose.y*ppu
  const radius=Math.max(24,GUIDE_RADIUS*pose.scale*ppu)
  const margin=17
  const safeX=(x:number)=>clamp(x,margin,Math.max(margin,width-margin))
  const safeY=(y:number)=>clamp(y,Math.min(78,height/2),Math.max(height/2,height-49))
  const valueAt=(d:Gesture,e:PointerEvent<HTMLButtonElement>)=>{
    const dx=e.clientX-d.x, dy=e.clientY-d.y
    return Math.hypot(dx,dy)<2?d.row:transformPose(d.row,d.mode,dx,dy,d.ppu,limit)
  }
  function pointerDown(e:PointerEvent<HTMLButtonElement>,mode:TransformMode){
    if(!e.isPrimary||e.button!==0||!ppu||gesture.current)return
    e.preventDefault()
    e.currentTarget.focus({preventScroll:true})
    e.currentTarget.setPointerCapture(e.pointerId)
    gesture.current={row,pose:row,mode,pointer:e.pointerId,target:e.currentTarget,x:e.clientX,y:e.clientY,ppu}
    setDragging(mode);onBegin()
  }
  function pointerMove(e:PointerEvent<HTMLButtonElement>){
    const d=gesture.current
    if(!d||d.pointer!==e.pointerId||d.row!==row)return
    const next=valueAt(d,e)
    if(equal(next,d.pose))return
    d.pose=next
    onDraft({row,pose:next})
  }
  function pointerEnd(e:PointerEvent<HTMLButtonElement>,cancel=false){
    const d=gesture.current
    if(!d||d.pointer!==e.pointerId)return
    gesture.current=null;setDragging(null)
    if(d.target.hasPointerCapture(d.pointer))d.target.releasePointerCapture(d.pointer)
    onDraft(null)
    if(cancel||d.row!==row)return
    const next=valueAt(d,e)
    if(!equal(next,row))onCommit(row,next)
  }
  function keys(e:KeyboardEvent<HTMLButtonElement>,mode:TransformMode){
    const dx=e.key==='ArrowLeft'?-1:e.key==='ArrowRight'?1:0
    const dy=e.key==='ArrowUp'?-1:e.key==='ArrowDown'?1:0
    if((!dx&&!dy)||e.altKey||e.ctrlKey||e.metaKey||gesture.current)return
    e.preventDefault()
    const step=e.shiftKey ? .1 : .02
    const next=mode==='scale'?{x:row.x,y:row.y,scale:clamp(row.scale+(dx-dy)*step,.05,3)}
      :transformPose(row,mode,dx*step,dy*step,1,limit)
    if(!equal(next,row)){onBegin();onCommit(row,next,mode)}
  }
  const handle=(mode:TransformMode)=>({
    onPointerDown:(e:PointerEvent<HTMLButtonElement>)=>pointerDown(e,mode),
    onPointerMove:pointerMove,
    onPointerUp:pointerEnd,
    onPointerCancel:(e:PointerEvent<HTMLButtonElement>)=>pointerEnd(e,true),
    onLostPointerCapture:(e:PointerEvent<HTMLButtonElement>)=>pointerEnd(e,true),
    onKeyDown:(e:KeyboardEvent<HTMLButtonElement>)=>keys(e,mode),
  })
  return <div className="vs-transform-layer" ref={layer} data-dragging={dragging??undefined}>
    <button type="button" className="vs-stage-move" aria-label="在舞台移动特效" {...handle('move')}/>
    {!!ppu&&<>
      <div className="vs-stage-guide" style={{left:centerX-radius,top:centerY-radius,width:radius*2,height:radius*2}} aria-hidden="true">
        <i/>
      </div>
      <button type="button" className="vs-stage-scale" title="拉动把手缩放特效" aria-label="在舞台缩放特效"
        style={{left:safeX(centerX+radius),top:safeY(centerY+radius)}} {...handle('scale')}>↘</button>
    </>}
    <div className="vs-transform-tools">
      <span>拖画面移动 · 拉把手缩放</span>
      <button type="button" className="vs-transform-details" onClick={onDetails}>参数</button>
      <button type="button" onClick={onClose}>完成</button>
    </div>
  </div>
}
