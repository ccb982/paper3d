export const WARP_MODES = {
  wave: {id:0,label:'双波',hint:'原有的柔和双波摆动，适合刀光和能量边缘。'},
  heat: {id:1,label:'热浪',hint:'细波连续抖动，适合火焰、蒸气和热气流。'},
  ripple: {id:2,label:'涟漪',hint:'从中心向外推开一圈圈波纹，适合冲击和水波。'},
  vortex: {id:3,label:'漩涡',hint:'中心附近旋拧，越靠外变形越轻，适合吸入和聚能。'},
  slices: {id:4,label:'分层错位',hint:'横向切片短促错开，适合故障和闪断效果。'},
} as const

export type WarpMode = keyof typeof WARP_MODES
export const DEFAULT_WARP:WarpMode = 'wave'

export function isWarpMode(value:unknown):value is WarpMode {
  return typeof value==='string' && Object.prototype.hasOwnProperty.call(WARP_MODES,value)
}
