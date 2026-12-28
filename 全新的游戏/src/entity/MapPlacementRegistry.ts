import type {EntityBase} from './EntityBase';
import {readMapPlacement,type MapPlacementRecord} from '../core/MapPlacementRecord';
export type MapPlacementFactory=(record:MapPlacementRecord)=>EntityBase|null;
/** 世界作用域的常驻物索引。实体生命周期自动登记，存档不扫描全部实体。 */
export class MapPlacementRegistry{
  private readonly objects=new Set<EntityBase>();
  private readonly factories=new Map<string,MapPlacementFactory>();
  register(entity:EntityBase){if(entity.mapPlacementType)this.objects.add(entity);}
  unregister(entity:EntityBase){if(!entity.tierStashed||entity.lifeState!=='active')this.objects.delete(entity);}
  registerFactory(type:string,factory:MapPlacementFactory){this.factories.set(type,factory);}
  /** Read-only traversal for map-side UI; includes retained dormant placements. */
  forEachActive(visit:(entity:EntityBase)=>void):void{for(const entity of this.objects)if(entity.lifeState==='active'&&!entity.dead&&entity.hp>0)visit(entity);}
  snapshot():MapPlacementRecord[]{const out:MapPlacementRecord[]=[];for(const entity of this.objects){const record=readMapPlacement(entity.snapshotMapPlacement());if(record)out.push(record);}return out;}
  /** Restore only eligible records; deferred records retain their original bytes. */
  restore(records:readonly MapPlacementRecord[],eligible:(record:MapPlacementRecord)=>boolean=()=>true,
    activate=false):MapPlacementRecord[]{
    const pending:MapPlacementRecord[]=[];
    for(const record of records){if(!eligible(record)){pending.push(record);continue;}const factory=this.factories.get(record.type);if(!factory){pending.push(record);continue;}
      let entity:EntityBase|null=null;
      try{entity=factory(record);if(!entity){pending.push(record);continue;}if(entity.mapPlacementType!==record.type)throw new Error('placement factory type mismatch');entity.restoreMapPlacement(record);this.register(entity);if(activate)entity.activateMapPlacement();}
      catch(err){entity?.retire('mode_cleanup');console.warn('[map placement] restore deferred',record.type,err);pending.push(record);}
    }return pending;
  }
  /** Walls are always resident. All other saved placements wait for a nearby
   * player or ship before allocating an entity/renderer/AI. */
  restoreNearby(records:MapPlacementRecord[],anchors:readonly {x:number;y:number;z:number}[],radius:number):MapPlacementRecord[]{
    if(!records.length||!anchors.length)return records;
    const r2=radius*radius;
    const near=(r:MapPlacementRecord)=>anchors.some(p=>(r.x-p.x)**2+(r.y-p.y)**2+(r.z-p.z)**2<=r2);
    if(!records.some(near))return records;
    const result=this.restore(records,near,true);
    return result.length===records.length?records:result;
  }
  /** Moving to a new landing site returns non-wall objects to data-only
   * storage, preserving their actual HP/position. Never grant items on sleep. */
  suspendNonWalls(onSuspend:(entity:EntityBase)=>void):MapPlacementRecord[]{
    const out:MapPlacementRecord[]=[];
    for(const entity of [...this.objects]){
      const record=readMapPlacement(entity.snapshotMapPlacement());
      if(!record||record.type==='wall')continue;
      out.push(record);onSuspend(entity);entity.retire('mode_cleanup');
    }
    return out;
  }
  clear(){for(const entity of [...this.objects])if(entity.lifeState==='active')entity.retire('mode_cleanup');this.objects.clear();this.factories.clear();}
}
