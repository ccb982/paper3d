// 侏罗纪 · 时光机任务：岷叔支线；大世界地狱传送门进入。
import { registerSpace } from '../SpaceRegistry';
import { createJurassicSpace } from '../jurassic/JurassicSpace';

registerSpace({
  id: 'jurassic',
  title: '侏罗纪 · 时光机任务',
  hint: '方块丛林 · 偷取U盘或倒戈击败其他穿越者',
  factory: createJurassicSpace,
});
