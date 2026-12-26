import { clamp, type Track } from './presets.ts'

export type Pose=Pick<Track,'x'|'y'|'scale'>
export type TransformMode='move'|'scale'
export const GUIDE_RADIUS=1.15

export function pixelsPerUnit(width:number,height:number,halfSpan:number) {
  return Math.min(width,height)/(2*halfSpan)
}

export function transformPose(pose:Pose,mode:TransformMode,dx:number,dy:number,ppu:number,limit=2):Pose {
  const {x,y,scale}=pose
  if(mode==='scale')return {x,y,scale:clamp(scale+(dx+dy)/(2*GUIDE_RADIUS*ppu),.05,3)}
  return {x:clamp(x+dx/ppu,-limit,limit),y:clamp(y-dy/ppu,-limit,limit),scale}
}
