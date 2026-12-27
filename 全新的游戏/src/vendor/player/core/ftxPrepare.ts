import {loadBundle,type BundleLoadResult} from './bundle';
import {buildDisplacementTextureData} from './entity';
import {decodeMultiFrame,buildBaseHslData,buildBaseHslDataU8,buildResidualData,type DecodedMultiFrame} from './ftx';
export type PreparedFrame={base:NonNullable<ReturnType<typeof buildBaseHslData>|ReturnType<typeof buildBaseHslDataU8>>;residual:NonNullable<ReturnType<typeof buildResidualData>>};
export type PreparedFtx=DecodedMultiFrame&{pairs:(PreparedFrame|null)[]};
export function prepareDecoded(buffer:ArrayBuffer,format:'u8'|'f32'):PreparedFtx{
  const decoded=decodeMultiFrame(buffer);
  return {...decoded,pairs:decoded.frames.map(frame=>{const base=format==='u8'?buildBaseHslDataU8(frame,decoded.palette):buildBaseHslData(frame,decoded.palette);const residual=buildResidualData(frame);return base&&residual?{base,residual}:null;})};
}
export function transferFtx(data:PreparedFtx):Transferable[]{
  const buffers=new Set<ArrayBuffer>();const add=(array:ArrayBufferView)=>{if(array.buffer instanceof ArrayBuffer)buffers.add(array.buffer);};
  for(const f of data.frames){add(f.regionIdTex);add(f.deltaPacked);}for(const p of data.pairs){if(p){add(p.base.data);add(p.residual.data);}}
  return [...buffers];
}
/** 自动识别 gzip（1f 8b 魔数）并解压 */
export async function maybeGunzip(buffer: ArrayBuffer): Promise<ArrayBuffer> {
  const bytes = new Uint8Array(buffer);
  const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (!isGzip) return buffer;
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return await new Response(stream).arrayBuffer();
  } catch (err) {
    throw new Error('Gzip 解压失败: ' + (err as Error).message);
  }
}

// Scene packages share the exact same queue and pixel preparation as FTX files.
export type PreparedBundle={raw:BundleLoadResult;decoded:PreparedFtx;displacements:ReturnType<typeof buildDisplacementTextureData>[][]};
export async function prepareBundle(buffer:ArrayBuffer,format:'u8'|'f32',resolution:number,verifyHashes?:boolean):Promise<PreparedBundle>{
  const raw=await loadBundle(buffer,verifyHashes),decoded=prepareDecoded(raw.ftxBinary.buffer as ArrayBuffer,format);
  const displacements=raw.frames.map(frame=>frame.regionEntities.map(e=>buildDisplacementTextureData(e.boundary,e.maskEffect||null,resolution,resolution,e.fixedVertices||[],30)));
  raw.ftxBinary=new Uint8Array(0); // already decoded; don't retain/transfer the redundant packed payload
  return {raw,decoded,displacements};
}
export function transferBundle(value:PreparedBundle):Transferable[]{return [...transferFtx(value.decoded),...value.displacements.flatMap(frame=>frame.flatMap(d=>d?[d.data.buffer as ArrayBuffer]:[]))];}
