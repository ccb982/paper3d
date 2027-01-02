import * as THREE from 'three';
import {prepareMaterialFtxInWorker} from '../vendor/player/core/ftxPrepareClient';
import {maybeGunzip} from '../vendor/player/core/ftxPrepare';
import {prepareFtxMaterialAtlas,type PreparedFtxMaterialAtlas} from '../fx/tex/ftxMaterialBake';
import {MOBILE_RUNTIME} from '../platform/RuntimeBudget';
import {vramAdd} from '../services/debug/VramMeter';

type Atlas={color:THREE.DataTexture;surface:THREE.DataTexture;normal:THREE.DataTexture;relief:PreparedFtxMaterialAtlas['relief']};
let loading:Promise<Atlas>|undefined;
/** One immutable material atlas pair + packed RG normal, shared across all
 * node styles / repair / idle states. Shared FTX worker handles decoding and
 * residual-gradient baking once, not on the gameplay thread per frame. */
export function loadRelayMaterialAtlas():Promise<Atlas>{
  if(!loading){
    const url='/materials/relay-surfaces'+(MOBILE_RUNTIME?'-mobile':'')+'.ftx3.gz';
    const prepare=async()=>{
      if(typeof Worker!=='undefined')try{return await prepareMaterialFtxInWorker(url);}catch(err){console.warn('[relay material] worker fallback',err);}
      const response=await fetch(url);if(!response.ok)throw Error('FTX material '+response.status);
      return prepareFtxMaterialAtlas(await maybeGunzip(await response.arrayBuffer()));
    };
    loading=prepare().then(data=>{
      const create=(bytes:Uint8Array,format:THREE.PixelFormat,color:boolean)=>{
        const tex=new THREE.DataTexture(bytes,data.size,data.size,format,THREE.UnsignedByteType);
        // Workers already orient rows for atlas UVs. Albedo is sRGB; all
        // surface/normal values are data channels and must remain linear.
        tex.flipY=false;tex.colorSpace=color?THREE.SRGBColorSpace:THREE.NoColorSpace;
        tex.minFilter=THREE.LinearMipmapLinearFilter;tex.magFilter=THREE.LinearFilter;
        tex.generateMipmaps=true;tex.anisotropy=MOBILE_RUNTIME?4:8;tex.needsUpdate=true;
        return tex;
      };
      const result={color:create(data.color,THREE.RGBAFormat,true),surface:create(data.surface,THREE.RGBAFormat,false),
        normal:create(data.normal,THREE.RGFormat,false),relief:data.relief};
      vramAdd('assets',result,Math.round(data.size*data.size*10*4/3));
      return result;
    });
    loading.catch(()=>{loading=undefined;});
  }
  return loading;
}

