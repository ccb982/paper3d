import type * as THREE from 'three';
import type {GameSession} from '../../core/Session';
import {EquipmentLayer} from '../../systems/itemPlayback/EquipmentLayer';
import {RABBIT_MASK_ID} from '../../services/render/FtxRegion';
/** 子空间立绘也使用同一个面具装备层。 */
export class SpaceFaceMask{
  private readonly layer:EquipmentLayer;
  private equipped=false;
  constructor(scene:THREE.Scene,host:THREE.Object3D,private session?:GameSession|null){
    this.layer=new EquipmentLayer(scene,host,()=> '前');
    this.update(0);
  }
  update(dt:number,camera?:THREE.Camera):void{
    const next=this.session?.player.slots?.includes(RABBIT_MASK_ID)??false;
    if(next!==this.equipped){this.equipped=next;void this.layer.apply(next?[RABBIT_MASK_ID]:[]);}
    this.layer.update(dt,camera);
  }
  dispose():void{this.layer.dispose();}
}
