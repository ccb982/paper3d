import type {ImpactReport} from '../map/ChunkManager';
/** 游戏资源采集的已确认显示位置，和掉落事件使用同一份报告。 */
export function miningPresentationPoint(report:ImpactReport):{x:number;y:number;z:number}|null{
  const prop=report.prop;
  if(prop?.key==='depleted_crystal')return {x:prop.x,y:prop.y+prop.h*.5,z:prop.z};
  // 未加载区域没有权威地块；不显示虚假的采集特效。
  if(report.capHit||!['ground','platform','liquid'].includes(report.tile.role))return null;
  return {x:report.x,y:report.y,z:report.z};
}
