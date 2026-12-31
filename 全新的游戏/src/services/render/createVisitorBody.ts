import type { Scene } from 'three';
import type { FrameAssetSource } from '../fx/AssetSource';
import { VisitorModelRenderer, type VisitorModelStyle } from './VisitorModelRenderer';
import { VisitorBodyRenderer, type VisitorBodyStyle } from './VisitorBodyRenderer';
import { RabbitBody } from '../../minigames/rabbit/RabbitBody';

/** 舰外实体与舱内漫步使用同一套外观选择。 */
export function createVisitorBody(scene:Scene,asset:FrameAssetSource|null,style?:VisitorBodyStyle,model?:VisitorModelStyle){
  if(model)return new VisitorModelRenderer(scene,model,asset);
  if(style?.shape==='rabbit')return new RabbitBody(scene,asset,(style.height??2.9)*(style.scale??1));
  return new VisitorBodyRenderer(scene,asset,style);
}
