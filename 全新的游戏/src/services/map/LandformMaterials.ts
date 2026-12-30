import type { Surface, Landform } from './WorldLandforms';
import { getTestGroup } from './TileGroups';
import { vnoise } from './TerrainNoise';
import {
  TILE_ASH_FIELD, TILE_BRICK, TILE_CEMENT_PLATFORM, TILE_FLAT_SAND, TILE_GRASS,
  TILE_ICE, TILE_ICE_PLATFORM, TILE_MOSSY_PLATFORM, TILE_MUD, TILE_PLATFORM_SAND,
  TILE_ROCK_PLATFORM, TILE_WATER, TILE_WOOD, TILE_CAVE_FLOOR, TILE_CAVE_PLATFORM, TILE_CASTLE_BRICK, type TileDef,
} from './Tiles';

/** 形态与材质分别选取。更换岩层、屋面或山道外观时，保留对应地块的通行语义。 */
const tiles: Record<Exclude<Surface, 'lowland'>, TileDef> = {
  gravel: TILE_ASH_FIELD, sand: TILE_FLAT_SAND, shale: TILE_ROCK_PLATFORM,
  strata: TILE_PLATFORM_SAND, rock: TILE_ROCK_PLATFORM, ice: TILE_ICE_PLATFORM,
  trail: TILE_FLAT_SAND, frost: TILE_ICE, moss: TILE_MOSSY_PLATFORM,
  wall: TILE_CEMENT_PLATFORM, paving: TILE_BRICK, timber: TILE_WOOD, turf: TILE_GRASS, water: TILE_WATER, mudbank: TILE_MUD, caveFloor:TILE_CAVE_FLOOR,caveRock:TILE_CAVE_PLATFORM,castleBrick:TILE_CASTLE_BRICK,
};

/** 同一山脉共用调色板。原先每 60 米随机转色会把积雪切成多种颜色。 */
export function landformGroup(kind: Landform): string {
  return getTestGroup() ?? (kind === 'ruins' || kind === 'impact' ? 'ashen' : kind === 'river' || kind === 'lakeIsles' ? 'overgrown' : 'foundation');
}

export function landformTile(surface: Surface, seed: number, x: number, z: number): TileDef {
  if (surface !== 'lowland') return tiles[surface];
  const wet = .7 * vnoise(x / 29, z / 29, seed + 31501) + .3 * vnoise(x / 6, z / 6, seed + 31502);
  return wet < .31 ? TILE_FLAT_SAND : wet < .42 ? TILE_ASH_FIELD : wet > .74 ? TILE_MUD : TILE_GRASS;
}
