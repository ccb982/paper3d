/** 只导出纸片显示用的数据和数学，不引用实验场 Viewer、物理实例或场景。 */
export { buildSkeleton, restVisualQuatOf, invQuatOf, type Skeleton } from '../core/skeleton';
export { buildFootBinding, buildSkinBinding, groupPlates, skinPositions, type SkinBinding } from '../render/paperSkin';
export { ArmFrames, ArmSurface } from '../render/armSurface';
export { BOMB_RADIUS } from '../core/combat/handPoses';
export { makePropMesh } from '../render/propMesh';
