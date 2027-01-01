// ============================================================
// index.ts —— 战场子空间入口（自动发现 definitions/*.ts）
// ============================================================
import type * as THREE from 'three';
import type { SpaceDefinition, SpaceOpenOptions } from './SpaceTypes';
import { getSpace, listSpaces } from './SpaceRegistry';
import { openBattlefieldSpace, type BattlefieldSpaceSessionHandle } from './BattlefieldSpaceSession';

export type {
  SpaceDefinition, SpaceOpenOptions, SpaceResult, SpaceOutcome, SpaceHost, BattlefieldSpace,
  SpacePlayerSystems, SpaceQuickSlotView, SpaceEnemyDef,
} from './SpaceTypes';
export { registerSpace, getSpace, listSpaces } from './SpaceRegistry';
export type { BattlefieldSpaceSessionHandle } from './BattlefieldSpaceSession';

// 每个空间文件在底部调用 registerSpace(...)，新增支线空间不需要改这里。
const definitions = import.meta.glob('./definitions/*.ts', { eager: true });
void definitions;

/** 进入指定 id 的战场子空间；返回逐帧驱动句柄，失败返回 null。 */
export function startBattlefieldSpace(
  spaceId: string,
  opts: SpaceOpenOptions,
  renderer: THREE.WebGLRenderer,
): BattlefieldSpaceSessionHandle | null {
  const def: SpaceDefinition | null = getSpace(spaceId);
  if (!def) {
    console.warn('[子空间] 未注册：', spaceId, '（已注册：', listSpaces(), '）');
    return null;
  }
  return openBattlefieldSpace(def, opts, renderer.domElement);
}
