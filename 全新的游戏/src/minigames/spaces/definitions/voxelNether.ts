// 方块下界 · 挖掘空间：大世界地狱传送门进入；内部走进紫色传送门返回。
import { registerSpace } from '../SpaceRegistry';
import { createVoxelNetherSpace, VOXEL_BLOCK_ITEM_IDS } from '../voxel/VoxelNetherSpace';

registerSpace({
  id: 'voxel_nether',
  temporaryItemIds:VOXEL_BLOCK_ITEM_IDS,
  title: '方块下界 · 挖掘空间',
  hint: 'WASD 移动 · 左键挖方块/打敌人 · 右键放置 · 1-9 选方块 · 走进紫色传送门返回',
  factory: createVoxelNetherSpace,
});
