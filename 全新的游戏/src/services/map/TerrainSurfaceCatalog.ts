// 运行时与离线烘焙共用层序。前 14 层的索引也供原材质表使用，末四层只在近景采样。
export const SURFACE_SIZE = 256;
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
    case 'dirt':   style = [1/5.6, silt, .115 + p.ruts*.16 + p.pebbles*.08, .37, -.024, -.031]; break;
    case 'brick':  style = [1/4, chips, .112 + p.brickJitter*.65, .46, .026, -.037]; break;
    case 'grass':  style = [1/4.8, fibre, .136 + p.tuft*.16, .29, -.014, -.077]; break;
    case 'wood':   style = [1/(8*p.plankWidth), fibre, .117 + p.plankJitter*.42, .38, .024, -.027]; break;
    case 'rock':   style = [1/(7.85 - p.streak*5), p.sandy ? silt : chips,
                            .12 + p.cracks*.083 + p.strata*.07, .45 + p.bump, -.025, -.042]; break;
    case 'moss':   style = [1/5.5, fibre, .148, .49, -.091*p.stone, -.069]; break;
    case 'water':  style = [p.waveFreq/6, frost, .08 + .06*p.wave, .31, -.028, -.048]; break;
    case 'ice':    style = [1/6.8, frost, .105 + p.crack*.077, .18, -.044, -.042]; break;
    case 'ash':    style = [1/5.5, silt, .12 + p.clumps*.12, .32, .033, .046]; break;
    case 'mud':    style = [1/5.2, silt, .127 + p.crack*.09, .36, -.019, -.027]; break;
    case 'pit':    style = [1/4, chips, .136 + p.crack*.055, .51, .065, .061]; break;
    case 'sand':   style = [1/6.3, silt, .09 + p.meso*.21, .29, -.022*p.chroma, .027]; break;
    case 'cement': style = [1/8, chips, .098 + p.meso*.25, .37, .016, -.057]; break;
    case 'pebble': style = [1/(37*p.radius), chips, .11 + p.tone*.45, .54, .029, -.094]; break;
    default: return;
  }
  table.set(style, offset + 8);
}
