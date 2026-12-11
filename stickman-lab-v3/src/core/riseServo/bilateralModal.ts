export interface Pair {
  l: number;
  r: number;
}

export function flexToCommon(l: number, r: number): { common: number; differential: number } {
  return { common: 0.5 * (l + r), differential: 0.5 * (l - r) };
}

export function flexFromCommon(common: number, differential: number): Pair {
  return { l: common + differential, r: common - differential };
}

export function mirrorToCommon(l: number, r: number): { common: number; differential: number } {
  return { common: 0.5 * (l - r), differential: 0.5 * (l + r) };
}

export function mirrorFromCommon(common: number, differential: number): Pair {
  return { l: common + differential, r: -common + differential };
}

export function projectFlex(l: number, r: number): Pair {
  const c = 0.5 * (l + r);
  return { l: c, r: c };
}

export function projectFlexBlend(l: number, r: number, diffScale: number): Pair {
  const c = 0.5 * (l + r);
  const d = 0.5 * (l - r) * Math.max(0, Math.min(1, diffScale));
  return { l: c + d, r: c - d };
}

export function projectMirror(l: number, r: number): Pair {
  const c = 0.5 * (l - r);
  return { l: c, r: -c };
}
