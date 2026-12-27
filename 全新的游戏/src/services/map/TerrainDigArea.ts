/** World-space dirty window for a terrain edit. Separates local height invalidation
 * from the larger, unrelated region between distant edits. */
export interface TerrainDigArea { x: number; z: number; r: number }
