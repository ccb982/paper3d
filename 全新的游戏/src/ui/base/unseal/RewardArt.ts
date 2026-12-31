import { compositeFrameToCanvas } from '../../../fx/tex/ftxComposite';
import { loadAssetCached, loadFtxCached } from '../../../services/fx/AssetCache';
import { loadStaticItemIconCanvas } from '../../../services/item/ItemIconRegistry';
import type { FtxAsset } from '../../../vendor/player/FtxAsset';
import type { GachaResultEntry } from '../GachaLight';

export type SingleReward = Readonly<GachaResultEntry & { iconFrame?: number }>;

export function sheet(w:number, h:number) {
  const canvas=document.createElement('canvas');
  canvas.width=w;canvas.height=h;
  return canvas.getContext('2d')!;
}

/** 原图为一整排 812×198 的星，右尖与下一颗相接。沿两处接缝留出斜边。 */
export async function loadStar() {
  const strip=compositeFrameToCanvas(await loadFtxCached('/ui/六颗星星.ftx3.gz'),0,{alpha:'continuous'});
  const c=sheet(166,164);
  c.translate(-16,-19);
  c.clip(new Path2D('M16 19H128V82L181 96V99L128 118V183H16Z'));
  c.drawImage(strip,0,0,812,198);
  return c.canvas;
}

export async function loadRewardArt(r:SingleReward) {
  if(r.kind==='boss'){
    // 同抽卡主页的正面帧。scene.zip 和 FTX 均提供 getFtxFrame 与 palette。
    const asset=await loadAssetCached('/characters/enemies/普瑞赛斯.scene.zip');
    return compositeFrameToCanvas(asset as unknown as FtxAsset,0,{alpha:'continuous'});
  }
  if(r.id==='kaltsit_drone'){
    const asset=await loadAssetCached('/fx/可露希尔的无人机.scene.zip',{baseFormat:'u8'});
    const layers=[1,2,0].map(i=>({
      image:compositeFrameToCanvas(asset as unknown as FtxAsset,i,{alpha:'continuous'}),
      box:asset.getFtxFrame(i)!.bbox,
    }));
    const c=sheet(Math.max(...layers.map(({box:b})=>b.x+b.w)),Math.max(...layers.map(({box:b})=>b.y+b.h)));
    for(const {image,box} of layers)c.drawImage(image,box.x,box.y);
    return c.canvas;
  }
  if(r.id==='yusheng_mengmengxiang'){
    return compositeFrameToCanvas(await loadFtxCached('/fx/鱼生萌萌香.ftx3.gz',{baseFormat:'u8'}),0,{alpha:'continuous'});
  }
  return loadStaticItemIconCanvas(r.id,r.iconFrame);
}
