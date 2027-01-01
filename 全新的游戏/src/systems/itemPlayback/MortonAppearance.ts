import type * as THREE from 'three';
import {EquipmentLayer,getEquipVisual} from './EquipmentLayer';
import {RABBIT_MASK_ID} from '../../services/render/FtxRegion';

/** One face anchor and rotation speed for both battlefield and physical warehouse replicas. */
export const MORTON_SPIN_RAD_PER_SECOND=2.8;
export const MORTON_SWAY_RAD=8*Math.PI/180;
/** Local vertical axis is the primary motion; roll is only a small periodic tilt. */
export function applyMortonSpin(host:THREE.Object3D,phase:number):void {
  host.rotation.set(0,phase,Math.sin(phase*2)*MORTON_SWAY_RAD,'YXZ');
}
export function createMortonMaskLayer(scene:THREE.Scene,host:THREE.Object3D,width=1,height=1,centerY=0,back=false):EquipmentLayer {
  return new EquipmentLayer(scene,host,()=> '前',()=>'',id=>{
    if(id!==RABBIT_MASK_ID)return null;
    const v=getEquipVisual(id);
    return v?{...v,offsetX:(back?-1:1)*.018*width,offsetY:centerY+.025*height,offsetZ:.045,scale:.47*width}:null;
  });
}
