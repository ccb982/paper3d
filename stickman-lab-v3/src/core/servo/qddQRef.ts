export function qddQRef(q: number, qd: number, qdd: number, dt: number, scale = 1): number {
  return q + scale * qd * dt + 0.5 * scale * qdd * dt * dt;
}
