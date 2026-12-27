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
  restore(records:readonly MapPlacementRecord[]):MapPlacementRecord[]{
    const pending:MapPlacementRecord[]=[];
    for(const record of records){const factory=this.factories.get(record.type);if(!factory){pending.push(record);continue;}
      let entity:EntityBase|null=null;
      try{entity=factory(record);if(!entity){pending.push(record);continue;}if(entity.mapPlacementType!==record.type)throw new Error('placement factory type mismatch');entity.restoreMapPlacement(record);this.register(entity);}
      catch(err){entity?.retire('mode_cleanup');console.warn('[map placement] restore deferred',record.type,err);pending.push(record);}
    }return pending;
  }
  clear(){for(const entity of [...this.objects])if(entity.lifeState==='active')entity.retire('mode_cleanup');this.objects.clear();this.factories.clear();}
}
