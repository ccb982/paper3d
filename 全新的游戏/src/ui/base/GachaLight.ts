// 奖励归属决定开包和结果卡的颜色。白光只留给空预览，没有对应的奖池条目。
export const rewardLight = { care: 'white', inRun: 'purple', outRun: 'gold', boss: 'rainbow' } as const;
export type GachaResultKind = keyof typeof rewardLight;
export type OpeningLight = typeof rewardLight[GachaResultKind] | 'white';

export const lightColors = {
  purple: ['#a34fff'],
  gold: ['#ffad26'],
  rainbow: ['#ff386c', '#ff9d21', '#ffe34c', '#37f69c', '#25d9ff', '#526aff', '#bd49ff', '#ff47c6'],
  white: ['#ffffff'],
} as const satisfies Record<OpeningLight, readonly string[]>;

/** 混合十连按最高档开包，不依赖抽中顺序或星级数值。 */
export function openingLight(kinds: readonly GachaResultKind[]): OpeningLight {
  if (kinds.includes('boss')) return rewardLight.boss;
  if (kinds.includes('outRun')) return rewardLight.outRun;
  if (kinds.includes('inRun')) return rewardLight.inRun;
  if (kinds.includes('care')) return rewardLight.care;
  return 'white';
}
