import RAPIER from '@dimforge/rapier3d';
import type { World } from './world';

// 子弹与墙/地面同组：能撞角色（角色过滤 GROUND），不撞墙/地面。
const MEM_GROUND = 0x0001;
const MEM_SELF = 0x0002;
const GROUPS_BULLET = ((MEM_GROUND << 16) | MEM_SELF) >>> 0;

export interface DashBullet {
  readonly body: RAPIER.RigidBody;
  readonly collider: RAPIER.Collider;
  readonly dir: { x: number; y: number; z: number };
  remove(): void;
}

export function createDashBullet(
  world: World,
  from: { x: number; y: number; z: number },
  to: { x: number; y: number; z: number },
  speed = 26,
  radius = 0.07,
): DashBullet {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
  const len = Math.hypot(dx, dy, dz) || 1;
  const dir = { x: dx / len, y: dy / len, z: dz / len };
  const body = world.world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(from.x, from.y, from.z)
      .setLinvel(dir.x * speed, dir.y * speed, dir.z * speed)
      .setGravityScale(0)
      .setCcdEnabled(true),
  );
  const collider = world.world.createCollider(
    RAPIER.ColliderDesc.ball(radius)
      .setFriction(0.1)
      .setRestitution(0.15)
      .setCollisionGroups(GROUPS_BULLET),
    body,
  );
  let removed = false;
  return {
    body,
    collider,
    dir,
    remove(): void {
      if (removed) return;
      removed = true;
      try { world.world.removeRigidBody(body); } catch { /* world disposed */ }
    },
  };
}
