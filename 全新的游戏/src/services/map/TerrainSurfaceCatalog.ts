// 运行时与离线烘焙共用层序。前 14 层的索引也供原材质表使用，末四层只在近景采样。
export const SURFACE_SIZE = 256;
// 稀疏地裂的 RGBA 编码。积尘乘色为 sRGB，线性权重与有符号距离一起过滤。
export const FRACTURE = {
  srgbDrop:23, linearDrop:.194, bias:.34, perMeter:.84,
} as const;
// Visual hierarchy: coherent region base + geometry/light + localized structural detail.
// Shared by baked ground, cliff shader and coarse terrain. Do not amplify color noise in LODs.
export const TERRAIN_QUIET = {
  macroL: .020, midL: .005, lowOffset: .32, jitter: .45, pseudoAo: .20,
} as const;
export const SURFACE_LAYERS = [
  'dirt', 'brick', 'grass', 'wood', 'rock', 'moss', 'water',
  'ice', 'ash', 'mud', 'pit', 'sand', 'cement', 'pebble',
  'chips', 'fibre', 'silt', 'frost',
] as const;

export function materialFnIndex(name: string | undefined): number {
  const index = (SURFACE_LAYERS as readonly string[]).indexOf(name ?? '');
  return index < SURFACE_LAYERS.indexOf('chips') ? index : -1;
}

// 材质表 8..11 = 世界频率、特写层、明度幅度、坡度强度。12..13 = 第二色的色度、色相偏移。
// 0..7 仍为模板参数，14/15 留给地块警示标识和条带。
export function writeSurfaceStyle(table: Float32Array, offset: number, name: string, p: Record<string, number>): void {
  const chips = SURFACE_LAYERS.indexOf('chips'), fibre = SURFACE_LAYERS.indexOf('fibre');
  const silt = SURFACE_LAYERS.indexOf('silt'), frost = SURFACE_LAYERS.indexOf('frost');
  let style: number[];
  switch (name) {
    case 'dirt':   style = [1/8, silt, .067 + p.ruts*.06 + p.pebbles*.04, .35, -.009, -.014]; break;
    case 'brick':  style = [1/8, chips, .101 + p.brickJitter*.20, .39, .010, -.014]; break;
    case 'grass':  style = [1/9.6, fibre, .064 + p.tuft*.05, .34, -.011, -.019]; break;
    case 'wood':   style = [1/(16*p.plankWidth), fibre, .094 + p.plankJitter*.14, .36, .012, -.013]; break;
    case 'rock':   style = [1/(10 - p.streak*3), p.sandy ? silt : chips,
                            .082 + p.cracks*.037 + p.strata*.028, .49 + p.bump*.25, -.009, -.016]; break;
    case 'moss':   style = [1/9, fibre, .052, .27, -.039*p.stone, -.027]; break;
    case 'water':  style = [p.waveFreq/6, frost, .063 + .03*p.wave, .23, -.012, -.022]; break;
    case 'ice':    style = [1/9, frost, .075 + p.crack*.033, .18, -.021, -.019]; break;
    case 'ash':    style = [1/8, silt, .058 + p.clumps*.05, .29, .012, .018]; break;
    case 'mud':    style = [1/8, silt, .065 + p.crack*.037, .26, -.010, -.013]; break;
    case 'pit':    style = [1/4, chips, .09 + p.crack*.03, .36, .043, .043]; break;
    case 'sand':   style = [1/10, silt, .065 + p.meso*.08, .30, -.010*p.chroma, .011]; break;
    case 'cement': style = [1/8, chips, .093 + p.meso*.08, .34, .006, -.018]; break;
    case 'pebble': style = [1/(52*p.radius), chips, .060 + p.tone*.14, .35, .014, -.024]; break;
    default: return;
  }
  table.set(style, offset + 8);
}
