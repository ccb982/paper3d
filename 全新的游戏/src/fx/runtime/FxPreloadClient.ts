// Single shared background preparation queue per player. GPU objects stay on its renderer.
import {prepareBuiltinStudio,type PreparedStudio} from '../channels/studio/catalog';
import {HitAtlasBaker,type PreparedHitAtlas} from '../channels/HitAtlasBaker';
import type {HitEffectShapeExport} from '../../vendor/player/core/types';
type Job={kind:'catalog'}|{kind:'hitAtlas';shapes:HitEffectShapeExport[];size:number};
type Pending={resolve:(v:unknown)=>void;reject:(e:unknown)=>void;timer:ReturnType<typeof setTimeout>};
export class FxPreloadClient{
  private worker:Worker|null=null;
  private pending=new Map<number,Pending>();
  private next=1;
  private closed=false;
  completed=0;
  fallbacks=0;
  private getWorker(){
    if(this.closed)throw new Error('[fx] preload disposed');
    if(!this.worker){
      const w=new Worker(new URL('./fxPreload.worker.ts',import.meta.url),{type:'module'});this.worker=w;
      w.onmessage=({data})=>{const p=this.pending.get(data.id);if(!p)return;this.pending.delete(data.id);clearTimeout(p.timer);if(data.error)p.reject(new Error(data.error));else{this.completed++;p.resolve(data.value);}if(!this.pending.size){w.terminate();if(this.worker===w)this.worker=null;}};
      w.onerror=e=>this.fail(new Error(e.message||'[fx] preload worker error'));
      w.onmessageerror=()=>this.fail(new Error('[fx] preload worker message error'));
    }
    return this.worker;
  }
  private fail(err:Error){this.worker?.terminate();this.worker=null;for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(err);}this.pending.clear();}
  private run<T>(job:Job):Promise<T>{return new Promise((resolve,reject)=>{
    const w=this.getWorker(),id=this.next++;
    const timer=setTimeout(()=>this.fail(new Error('[fx] preload worker timeout')),30000);
    this.pending.set(id,{resolve:v=>resolve(v as T),reject,timer});
    try{w.postMessage({id,...job});}catch(err){clearTimeout(timer);this.pending.delete(id);reject(err);}
  });}
  async catalog():Promise<PreparedStudio>{try{return await this.run<PreparedStudio>({kind:'catalog'});}catch(err){if(this.closed)throw err;this.fallbacks++;return prepareBuiltinStudio();}}
  async hitAtlas(shapes:HitEffectShapeExport[],size:number):Promise<PreparedHitAtlas>{try{return await this.run<PreparedHitAtlas>({kind:'hitAtlas',shapes,size});}catch(err){if(this.closed)throw err;this.fallbacks++;return new HitAtlasBaker(shapes,size,()=>document.createElement('canvas')).prepare();}}
  dispose(){this.closed=true;this.fail(new Error('[fx] preload disposed'));}
}
