const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function landingIK(dx: number, drop: number): { hip: number; knee: number; shin: number } {
  const L1 = 0.416;
  const L2 = 0.383;
  const yd = Math.max(0.1, L1 + L2 - Math.max(0.001, drop));
  const d = Math.min(L1 + L2 - 1e-4, Math.hypot(dx, yd));
  const cosDelta = clamp((d * d - L1 * L1 - L2 * L2) / (2 * L1 * L2), -1, 1);
  const delta = Math.acos(cosDelta);
  const beta = Math.atan2(dx, yd);
  const gamma = Math.atan2(L2 * Math.sin(delta), L1 + L2 * Math.cos(delta));
  const phi1 = beta + gamma;
  const phi2 = phi1 - delta;
  return { hip: phi1, knee: -delta, shin: phi2 };
}

export function swingLegIK(dx: number, hipToFootY: number): { hip: number; knee: number; shin: number } {
  const L1 = 0.416;
  const L2 = 0.383;
  const yd = Math.max(0.18, hipToFootY);
  const d = clamp(Math.hypot(dx, yd), 0.12, L1 + L2 - 0.01);
  const cosDelta = clamp((d * d - L1 * L1 - L2 * L2) / (2 * L1 * L2), -1, 1);
  const delta = Math.acos(cosDelta);
  const beta = Math.atan2(dx, yd);
  const gamma = Math.atan2(L2 * Math.sin(delta), L1 + L2 * Math.cos(delta));
  const hip = clamp(beta + gamma, -0.3, 1.0);
  const knee = -clamp(delta, 0.06, 1.65);
  const shin = hip + knee;
  return { hip, knee, shin };
}


export function validateTerminalKneeExtension(
  hipAdd: number, kneeAdd: number, maxFlex: number,
): { hipAdd: number; kneeAdd: number; footFlat: number } {
  const limit = Math.max(0.02, maxFlex);
  const flex = clamp(-kneeAdd, 0.02, limit);
  const knee = -flex;
  return { hipAdd, kneeAdd: knee, footFlat: -(hipAdd + knee) };
}
