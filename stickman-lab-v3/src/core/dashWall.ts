import RAPIER from '@dimforge/rapier3d';
import type { World } from './world';

// 角色碰撞体属于 SELF(0x2)/只碰 GROUND(0x1)；墙属于 GROUND 且与 SELF 碰撞。
const MEM_GROUND = 0x0001;
const MEM_SELF = 0x0002;
const GROUPS_WALL = ((MEM_GROUND << 16) | MEM_SELF) >>> 0;

export interface DashWall {
  readonly faceX: number;
  readonly centerX: number;
  readonly collider: RAPIER.Collider;
  readonly body: RAPIER.RigidBody;
  remove(): void;
}

/** 固定障碍墙：正面在 faceX，沿 +X 加厚；高 2m、横向宽 2.6m。 */
export function createDashWall(world: World, faceX: number): DashWall {
  const halfThick = 0.12;
  const centerX = faceX + halfThick;
  const body = world.world.createRigidBody(
    RAPIER.RigidBodyDesc.fixed().setTranslation(centerX, 1.0, 0),
  );
  const collider = world.world.createCollider(
    RAPIER.ColliderDesc.cuboid(halfThick, 1.0, 1.3)
      .setFriction(0.7)
      .setRestitution(0.0)
      .setCollisionGroups(GROUPS_WALL),
    body,
  );
  let removed = false;
  return {
    faceX,
    centerX,
    collider,
    body,
    remove(): void {
      if (removed) return;
      removed = true;
      try { world.world.removeRigidBody(body); } catch { /* world may already be disposed */ }
    },
  };
}
