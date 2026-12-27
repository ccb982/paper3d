// CPU-only effect preparation. The worker never owns a second WebGL context.
import {prepareBuiltinStudio} from '../channels/studio/catalog';
import {HitAtlasBaker} from '../channels/HitAtlasBaker';
import type {HitEffectShapeExport} from '../../vendor/player/core/types';
type Request={id:number;kind:'catalog'}|{id:number;kind:'hitAtlas';shapes:HitEffectShapeExport[];size:number};
const ctx=self as unknown as {onmessage:((e:MessageEvent<Request>)=>void)|null;postMessage(message:unknown,transfer?:Transferable[]):void};
ctx.onmessage=({data:r})=>{
  try{
    if(r.kind==='catalog')ctx.postMessage({id:r.id,value:prepareBuiltinStudio()});
    else{
      const value=new HitAtlasBaker(r.shapes,r.size,()=>new OffscreenCanvas(1,1)).prepare();
      ctx.postMessage({id:r.id,value},[value.pixels]);
    }
  }catch(err){ctx.postMessage({id:r.id,error:String(err)});}
};
