/** 公共地图常驻物存档协议：不引用实体、渲染对象或当日运行状态。 */
export interface MapPlacementRecord {
  type:string;
  x:number;y:number;z:number;
  hp:number;maxHp?:number;
  data:Record<string,unknown>;
}
export function readMapPlacement(value:unknown):MapPlacementRecord|null{
  const r=value as Partial<MapPlacementRecord>|null;
  if(!r||typeof r.type!=='string'||!r.type||![r.x,r.y,r.z,r.hp].every(Number.isFinite)||!(r.hp!>0)||!r.data||typeof r.data!=='object'||Array.isArray(r.data))return null;
  return {type:r.type,x:r.x!,y:r.y!,z:r.z!,hp:r.hp!,maxHp:typeof r.maxHp==='number'&&Number.isFinite(r.maxHp)&&r.maxHp>0?r.maxHp:undefined,data:r.data};
}
