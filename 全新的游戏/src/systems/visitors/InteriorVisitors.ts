import type { VisitorNpcBase } from '../../entity/VisitorNpc';
import type { BaseScene, BaseStation } from '../../ui/base/BaseScene';

const anchors = [
  { x: -7, z: 3 }, { x: 7, z: 3 }, { x: -7, z: -2 }, { x: 7, z: -2 }, { x: 0, z: 6 },
  // 八名常规访客同日登舰也不共用初始位置，新站位落在驾驶舱前部的空地。
  { x: -3.5, z: 3 }, { x: 3.5, z: 3 }, { x: 0, z: 0.6 },
];

/** 按到舰顺序分配房间站位。只有带身体的访客参与漫步，交谈站和镜头必须跟随同一索引。 */
export function interiorVisitors(
  visitors: readonly VisitorNpcBase[],
  talk: (guest: VisitorNpcBase, x: number, z: number, bodyIndex?: number) => void,
) {
  const bodies: Parameters<BaseScene['setEventBodies']>[0] = [];
  const quads: Parameters<BaseScene['setEventNpcs']>[0] = [];
  const stations: BaseStation[] = visitors.map((guest, i) => {
    const { x, z } = anchors[i % anchors.length];
    const { id, body: style, model, assetUrl } = guest.def;
    const index = style || model ? bodies.length : undefined;
    if (index !== undefined) {
      bodies.push({ id, x, z, asset: guest.anim?.source ?? null, style, model });
    } else {
      quads.push({ x, z, assetUrl });
    }
    return {
      x, z, rx: 2.4, rz: 2, label: '交谈', followBodyIndex: index,
      cb: () => talk(guest, x, z, index),
    };
  });
  return { stations, bodies, quads };
}
