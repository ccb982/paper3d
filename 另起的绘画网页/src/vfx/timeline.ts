import type { Track } from './presets'

export type TimingMode='move'|'trim-start'|'trim-end'
export type Timing=Pick<Track,'start'|'life'>

const round=(x:number)=>Math.round(x*100)/100
const clamp=(x:number,min:number,max:number)=>Math.max(min,Math.min(max,x))

export function shiftTiming({start,life}:Timing,mode:TimingMode,delta:number):Timing {
  const step=round(delta)
  if(step===0)return {start,life}
  if(mode==='move')return {start:clamp(round(start+step),0,10),life}
  if(mode==='trim-end')return {start,life:clamp(round(life+step),.05,10)}
  const end=start+life
  const next=clamp(round(start+step),Math.max(0,end-10),Math.min(10,end-.05))
  return next===start?{start,life}:{start:next,life:clamp(end-next,.05,10)}
}
