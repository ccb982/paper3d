/** Magic projectile primitives. Both follow the same analytic trajectory, but have independent appearance. */
export const MAGIC_ID = { 'magic-core':1, 'magic-trail':2 } as const
export type MagicPart = keyof typeof MAGIC_ID
export const MAGIC_PARTS = Object.keys(MAGIC_ID) as MagicPart[]
export function isMagicKind(kind:string):kind is MagicPart {
  return Object.prototype.hasOwnProperty.call(MAGIC_ID,kind)
}
/** Bound the real geometry, not the whole distance traveled. */
export function magicEnvelope(kind:MagicPart,width:number) {
  return kind==='magic-core' ? 4*(.29+.10*width)**2 : (.40+1.13*width)*.74
}
