// Per-playback deterministic particle variation shared by smoke and sparks.
export type PlaybackChannel = 'stage' | 'detail'
export function nextPlaybackSeed(seed:number):number {
  return (seed + 0x9e3779b9) >>> 0
}
function hash32(n:number):number {
  n = Math.imul(n ^ (n >>> 16),0x7feb352d)
  n = Math.imul(n ^ (n >>> 15),0x846ca68b)
  return (n ^ (n >>> 16)) >>> 0
}
export function particleVariant(id:string, playback:number, budget:number, minimum=.80) {
  let h=playback>>>0
  for(let i=0;i<id.length;i++)h=Math.imul(h ^ id.charCodeAt(i),16777619)
  const key=hash32(h)
  const max=Math.max(1,Math.floor(budget))
  // Stay near the artist's requested count, but keep at least two possible counts if budget allows.
  const min=Math.max(1,Math.min(max-1,Math.ceil(max*minimum)))
  return {seed:(key>>>8)/16777216,count:min+(hash32(key^0xa341316c)%(max-min+1))}
}
