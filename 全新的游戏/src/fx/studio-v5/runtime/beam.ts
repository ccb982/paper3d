/** 只依赖二维投影坐标。整束、束芯及流线以中点定位，独立端点以自身中心定位。 */
export const BEAM_ID = {
  'beam-emitter':1, 'beam-core':2, 'beam-flow':3, 'beam-impact':4,
} as const
export type BeamPart = keyof typeof BEAM_ID
export const BEAM_PARTS = Object.keys(BEAM_ID) as BeamPart[]
export function isBeamKind(kind:string):kind is BeamPart {
  return Object.prototype.hasOwnProperty.call(BEAM_ID,kind)
}
export function spansBeam(part:string) { return part==='beam-core'||part==='beam-flow' }

type Point={x:number;y:number}
type BeamLook={beamLength?:number;shape:number;width:number}
type BeamRow=Point & {kind:string;angle:number;scale:number;look:BeamLook}

/** 旧工程以归一化 shape 控制长宽。保留原喷口到命中点之间的间距。 */
export function beamLength(look:Pick<BeamLook,'beamLength'|'shape'>) {
  return look.beamLength ?? 1.574*(.52+.8*look.shape)
}

/** 每次追踪只更新引用的位姿和局部束长。重合时无射线，不构造零长度方向。 */
export function aimBeam(from:Point,to:Point,scale=1,part:BeamPart='beam-core') {
  const dx=to.x-from.x, dy=to.y-from.y
  const length=Math.hypot(dx,dy)/scale
  if(!Number.isFinite(length)||length<=0)return null
  const t=part==='beam-emitter'?0:part==='beam-impact'?1:.5
  return {x:from.x+dx*t,y:from.y+dy*t,angle:Math.atan2(dy,dx)*180/Math.PI,scale,
    overrides:spansBeam(part)?{beamLength:length}:{}}
}

function dimensions(kind:string,look:BeamLook) {
  if(spansBeam(kind)){
    const half=beamLength(look)*.5
    return {half,height:.082+.084*look.width,extent:half}
  }
  const radius=.30+.16*look.width
  return {half:0,height:radius,extent:radius}
}

/** 计算正交相机在束轴上的投影，CPU 以双精度做裁剪，避免远端顶点精度影响近处细线。
 * 保留到两个真实端点的距离，裁剪边缘不会出现假的喷口或命中光斑。 */
export function beamFrame(row:BeamRow,right:number,top:number) {
  const {scale,angle,x,y}=row
  const radians=angle*Math.PI/180
  const c=Math.cos(radians), s=Math.sin(radians)
  const {half,height,extent}=dimensions(row.kind,row.look)
  const mid=-(x*c+y*s)/scale
  const view=(Math.abs(c)*right+Math.abs(s)*top)/scale
  const left=Math.max(-extent,mid-view), end=Math.min(extent,mid+view)
  if(left>=end) return {x:0,y:0,source:0,target:0,halfWidth:0,height}
  const offset=(left+end)*.5
  return {x:x+offset*scale*c,y:y+offset*scale*s,source:half+offset,target:half-offset,
    halfWidth:(end-left)*.5,height}
}

/** 沿用预算的标准取景，16:9 与 9:16 都取保守的对角线投影。
 * 区域外的射程不产生额外屏幕覆盖。 */
export function beamEnvelope(kind:string,look:BeamLook,scale:number,span:number) {
  const {height,extent}=dimensions(kind,look)
  return 4*height*Math.min(extent,span*Math.hypot(16/9,1)/scale)
}
