// 兔头 · 实战检测场：对话/支线 action='rabbit_dps' 或 'space:rabbit_field' 进入。
import { registerSpace } from '../SpaceRegistry';
import { createRabbitFieldSpace, RABBIT_FIELD_REWARD } from '../rabbit/RabbitFieldSpace';

registerSpace({
  id: 'rabbit_field',
  title: '兔头 · 实战检测场',
  hint: 'WASD 自由移动 · 鼠标瞄准 · 左键射击 · Shift 冲刺',
  // 限时内对兔头造成足够伤害（通过 DPS 检测）获得道具。
  reward: { ...RABBIT_FIELD_REWARD },
  bonusReward:{itemId:'rabbit_mask',count:1},
  factory: createRabbitFieldSpace,
});
