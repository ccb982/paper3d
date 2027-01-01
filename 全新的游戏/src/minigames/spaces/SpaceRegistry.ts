// ============================================================
// SpaceRegistry.ts —— 战场子空间注册表
// ============================================================
import type { SpaceDefinition } from './SpaceTypes';

const registry = new Map<string, SpaceDefinition>();

export function registerSpace(def: SpaceDefinition): void {
  if (registry.has(def.id)) {
    console.warn(`[子空间] 重复注册：${def.id}（已忽略）`);
    return;
  }
  registry.set(def.id, def);
}

export function getSpace(id: string): SpaceDefinition | null {
  return registry.get(id) ?? null;
}

export function listSpaces(): string[] {
  return [...registry.keys()];
}
