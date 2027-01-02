import * as THREE from 'three';
import {prepareMaterialFtxInWorker} from '../vendor/player/core/ftxPrepareClient';
import {maybeGunzip} from '../vendor/player/core/ftxPrepare';
import {prepareFtxMaterialAtlas,type PreparedFtxMaterialAtlas} from '../fx/tex/ftxMaterialBake';
import {MOBILE_RUNTIME} from '../platform/RuntimeBudget';
import {vramAdd} from '../services/debug/VramMeter';

type Atlas={color:THREE.DataTexture;normal:THREE.DataTexture;relief:PreparedFtxMaterialAtlas['relief']};
let loading:Promise<Atlas>|undefined;
/** Both platforms and all towers share one small FTX file. No duplicate
 * mobile/albedo/height/roughness files. The worker derives two GPU maps. */
export function loadRelayMaterialAtlas():Promise<Atlas>{
  if(!loading){
    const url='/materials/relay-surfaces.ftx3.gz';
    const prepare=async()=>{
      if(typeof Worker!=='undefined')try{return await prepareMaterialFtxInWorker(url);}catch(err){console.warn('[relay material] worker fallback',err);}
      const response=await fetch(url);if(!response.ok)throw Error('FTX material '+response.status);
      return prepareFtxMaterialAtlas(await maybeGunzip(await response.arrayBuffer()));
    };
    loading=prepare().then(data=>{
      const create=(bytes:Uint8Array,format:THREE.PixelFormat,color:boolean)=>{
        const texture=new THREE.DataTexture(bytes,data.width,data.height,format,THREE.UnsignedByteType);
        texture.flipY=false;texture.colorSpace=color?THREE.SRGBColorSpace:THREE.NoColorSpace;
        texture.minFilter=THREE.LinearMipmapLinearFilter;texture.magFilter=THREE.LinearFilter;
        texture.generateMipmaps=true;texture.anisotropy=MOBILE_RUNTIME?4:8;texture.needsUpdate=true;
        return texture;
      };
      const result={color:create(data.color,THREE.RGBAFormat,true),normal:create(data.normal,THREE.RGFormat,false),relief:data.relief};
      vramAdd('assets',result,Math.round(data.width*data.height*6*4/3));
      return result;
    });
    loading.catch(()=>{loading=undefined;});
  }
  return loading;
}

