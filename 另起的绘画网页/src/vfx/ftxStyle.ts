import type { Look } from './presets'

// 0 留给透明区。其余位置是当前帧内的紧凑索引，工程始终记录原调色板 ID。
export const PALETTE_SIZE = 256
export const PALETTE_BYTES = PALETTE_SIZE * 4

export function replacements(look: Look): Record<string,string> {
  return look.palette?.texture === look.texture ? look.palette.colors : {}
}

// 数字 ID 在 JSON 中按整数升序排列。整体染色、UV、变换都不改变素材缓存。
export function paletteKey(look: Look) {
  const colors=Object.entries(replacements(look)).map(([id,c])=>[id,c.toLowerCase()])
  return JSON.stringify([look.texture,colors])
}
export function textureKey(look: Look, live = !!look.liveFtx) {
  return live ? 'live:'+look.texture : 'cache:'+(look.residualGain ?? 1)+':'+paletteKey(look)
}
