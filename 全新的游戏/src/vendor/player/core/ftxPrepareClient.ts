import type {PreparedFtx,PreparedBundle} from './ftxPrepare';
type Pending={resolve:(value:unknown)=>void;kind:'ftx'|'bundle';reject:(err:unknown)=>void;timer:ReturnType<typeof setTimeout>};
let worker:Worker|null=null, next=1;const jobs=new Map<number,Pending>();
export const ftxPrepareStats={workerJobs:0,ftxJobs:0,bundleJobs:0,fallbackJobs:0};
function stopIfIdle(){if(!jobs.size){worker?.terminate();worker=null;}}
function failAll(err:unknown){worker?.terminate();worker=null;for(const p of jobs.values()){clearTimeout(p.timer);p.reject(err);}jobs.clear();}
function run<T>(url:string,format:'u8'|'f32',kind:'ftx'|'bundle',resolution?:number,verifyHashes?:boolean):Promise<T>{
  return new Promise((resolve,reject)=>{
    if(!worker){const w=new Worker(new URL('./ftxPrepare.worker.ts',import.meta.url),{type:'module'});worker=w;
      w.onmessage=({data})=>{const p=jobs.get(data.id);if(!p)return;jobs.delete(data.id);clearTimeout(p.timer);if(data.error)p.reject(new Error(data.error));else{ftxPrepareStats.workerJobs++;if(p.kind==='ftx')ftxPrepareStats.ftxJobs++;else ftxPrepareStats.bundleJobs++;p.resolve(data.value);}stopIfIdle();};
      w.onerror=e=>failAll(new Error(e.message||'FTX worker error'));w.onmessageerror=()=>failAll(new Error('FTX worker message error'));
    }
    const id=next++;const timer=setTimeout(()=>failAll(new Error('FTX worker timeout')),120000);jobs.set(id,{resolve:value=>resolve(value as T),reject,timer,kind});
    try{worker.postMessage({id,url:new URL(url,location.href).href,format,kind,resolution,verifyHashes});}catch(err){clearTimeout(timer);jobs.delete(id);stopIfIdle();reject(err);}
  });
}

export const prepareFtxInWorker=(url:string,format:'u8'|'f32')=>run<PreparedFtx>(url,format,'ftx');
export const prepareBundleInWorker=(url:string,format:'u8'|'f32',resolution:number,verifyHashes?:boolean)=>run<PreparedBundle>(url,format,'bundle',resolution,verifyHashes);
