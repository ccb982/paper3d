export interface CwcV2Input {
  fz: number;
  fx: number;
  copX: number;
  footX: number;
  halfX: number;
  mu: number;
  yaw: number;
}

export interface CwcV2Output {
  ok: boolean;
  friction: boolean;
  cop: boolean;
  yaw: boolean;
  yawMax: number;
  copOffset: number;
}

export function checkCwcV2(i: CwcV2Input): CwcV2Output {
  const fz = Math.max(0, i.fz);
  const mu = Math.max(0, i.mu);
  const copOffset = i.copX - i.footX;
  const friction = Math.abs(i.fx) <= mu * fz + 1e-9;
  const cop = Math.abs(copOffset) <= Math.abs(i.halfX) + 1e-9;
  const yawMax = Math.max(0, mu * fz * Math.max(0.01, Math.abs(i.halfX)));
  const yaw = Math.abs(i.yaw) <= yawMax + 1e-9;
  return { ok: friction && cop && yaw, friction, cop, yaw, yawMax, copOffset };
}
