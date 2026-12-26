import { findUnit, type Project, type Group, type Track } from './presets.ts'
import { aimBeam, isBeamKind, type BeamPart } from './runtime/beam.ts'

type Assembly = Record<BeamPart,Track>

/** 只在组内四种单体各有且仅有一条引用时提供联动，避免误改多组射线。 */
export function beamAssembly(p:Project,g:Group) {
  const parts:Partial<Assembly>={}
  for(const t of g.tracks){
    const part=findUnit(p,t).kind
    if(!isBeamKind(part))continue
    if(parts[part])return
    parts[part]=t
  }
  const {'beam-emitter':emitter,'beam-impact':impact,'beam-core':core,'beam-flow':flow}=parts
  if(!emitter||!impact||!core||!flow)return
  const dx=impact.x-emitter.x,dy=impact.y-emitter.y
  const distance=Math.hypot(dx,dy)
  const angle=distance>0?Math.atan2(dy,dx)*180/Math.PI:emitter.angle
  return {parts:parts as Assembly,angle,distance}
}

export function retargetBeam(g:Group,parts:Assembly,distance:number,angle:number):Group {
  const from=parts['beam-emitter']
  const rad=angle*Math.PI/180
  const to={x:from.x+distance*Math.cos(rad),y:from.y+distance*Math.sin(rad)}
  const poses=new Map<Track,Track>()
  for(const part of Object.keys(parts) as BeamPart[]){
    const t=parts[part]
    const pose=aimBeam(from,to,t.scale,part)
    if(!pose || !Number.isFinite(Math.fround(pose.overrides.beamLength??1)))return g
    poses.set(t,{...t,...pose,overrides:{...t.overrides,...pose.overrides}})
  }
  return {...g,tracks:g.tracks.map(t=>poses.get(t)??t)}
}
