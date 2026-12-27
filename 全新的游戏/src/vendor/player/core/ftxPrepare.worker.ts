import {maybeGunzip,prepareDecoded,transferFtx,prepareBundle,transferBundle} from './ftxPrepare';
type Request={id:number;url:string;format:'u8'|'f32';kind:'ftx'|'bundle';resolution?:number;verifyHashes?:boolean};
const ctx=self as unknown as {onmessage:((e:MessageEvent<Request>)=>void)|null;postMessage(message:unknown,transfer?:Transferable[]):void};
// Serial queue bounds decompression plus pixel scratch memory to a single asset.
let queue=Promise.resolve();
ctx.onmessage=({data:r})=>{queue=queue.then(async()=>{try{const response=await fetch(r.url);if(!response.ok)throw new Error('FTX HTTP '+response.status);const buffer=await response.arrayBuffer();if(r.kind==='bundle'){const value=await prepareBundle(buffer,r.format,r.resolution??512,r.verifyHashes);ctx.postMessage({id:r.id,value},transferBundle(value));}else{const value=prepareDecoded(await maybeGunzip(buffer),r.format);ctx.postMessage({id:r.id,value},transferFtx(value));}}catch(err){ctx.postMessage({id:r.id,error:String(err)});}});};
