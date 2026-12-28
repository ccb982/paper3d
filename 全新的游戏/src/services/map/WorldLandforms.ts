import { hash2, vnoise } from './TerrainNoise';
import { reserved325Region } from './TerrainPresets';

/** 一格为一个 4m 地块。区块只负责切片，噪声、山脊和通路都用世界格坐标。 */
export const REGION_CHUNKS = 4;
export const LANDFORM_NAMES = {
  gorge: '裂谷长廊', massif: '雪线群峰', mesa: '双隘台地', ruins: '断垣旧城',
} as const;
export type Landform = keyof typeof LANDFORM_NAMES;
const kinds = Object.keys(LANDFORM_NAMES) as Landform[];
export type Surface = 'lowland' | 'gravel' | 'sand' | 'shale' | 'strata' | 'rock' | 'ice' |
  'trail' | 'frost' | 'moss' | 'wall' | 'paving' | 'timber' | 'turf';
export interface Cell { height: number; surface: Surface }

const clamp = (t: number) => Math.max(0, Math.min(1, t));
function smooth(t: number): number {
  t = clamp(t);
  return t * t * (3 - 2 * t);
}
const step = (h: number) => Math.round(h * 2) / 2;
const stone = (height: number, surface: Surface): Cell => ({ height: step(height), surface });
const signed = (x: number, z: number, scale: number, seed: number) =>
  2 * vnoise(x / scale, z / scale, seed) - 1;

/** 区域四格袋内洗牌，兼顾多样性与局部不重复。325 投放区保留旧湖盆、洞穴等预设。 */
function kindAt(seed: number, rx: number, rz: number): Landform | null {
  if (reserved325Region(seed, rx, rz)) return null;
  const ax = Math.floor(rx / 2), az = Math.floor(rz / 2);
  const order = kinds.slice();
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(hash2(ax, az, seed + 31010 + i) * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order[(rx & 1) + (rz & 1) * 2];
}

/** 盘山步道先在区域坐标中连成四邻接的折线。每前进一格最多升半米，
 * 在尖峰上也能沿路登顶。仅缓存最近的山路，不持有区块或世界对象。 */
type Trail = { path: Map<number, number>; shoulder: Map<number, number> };
const trails = new Map<number, Trail>();
const trailKey = (u: number, v: number) => u + 128 * v;
function summitTrail(salt: number, peak: number): Trail {
  const cached = trails.get(salt);
  if (cached) return cached;
  const path = new Map<number, number>();
  const rand = (n: number) => Math.floor(hash2(n, 22, salt) * 4);
  const out = 17 + rand(1), east = 13 + rand(2), back = 10 + rand(3);
  const points = [
    [-25, -11], [-out, -7], [-out + 2, 10], [-9, 16 + rand(4)], [9, 15],
    [east, 8], [east - 1, -8], [7, -back], [-6, -back], [-9, -4],
    [-8, 5], [3, 7], [6, 0], [3, -3], [0, -3], [0, 0],
  ];
  const cells: number[] = [];
  let [u, v] = points[0];
  for (const [x, z] of points.slice(1)) {
    const du = Math.abs(x - u), dv = Math.abs(z - v);
    let i = 0, j = 0;
    while (u !== x || v !== z) {
      cells.push(trailKey(u, v));
      if ((2 * i + 1) * dv < (2 * j + 1) * du) { u += Math.sign(x - u); i++; }
      else { v += Math.sign(z - v); j++; }
    }
  }
  cells.push(trailKey(0, 0));
  const shoulder = new Map<number, number>();
  cells.forEach((key, i) => {
    const h = step(peak * i / (cells.length - 1));
    path.set(key, h);
    // 以山道为上界向外扩散逐渐变陡的碎石坡，避免道路架成一圈独立直墙。
    for (let dz = -6; dz <= 6; dz++) for (let dx = -6; dx <= 6; dx++) {
      const r2 = dx * dx + dz * dz;
      if (r2 > 36) continue;
      const k = key + trailKey(dx, dz), bank = h - 2.3 * Math.sqrt(r2) - .75 * r2;
      if (bank > (shoulder.get(k) ?? 0)) shoulder.set(k, bank);
    }
  });
  if (trails.size >= 64) trails.delete(trails.keys().next().value!);
  const trail = {path, shoulder};
  trails.set(salt, trail);
  return trail;
}

function mountain(u: number, v: number, peak: number, snow: number, trail: Trail,
  warp: number, erosion: number, detail: number): Cell {
  if (u < -25 && Math.abs(v + 11) <= 1) return stone(0, 'trail');
  const key = trailKey(u, v);
  const level = trail.path.get(key);
  if (level !== undefined) return stone(level, level >= snow ? 'frost' : 'trail');
  // 主脊、背坡副峰和冰蚀刃脊。以峰顶为锚，越往山脚扭曲越强。
  const radius = Math.hypot(u, v);
  const x = u + warp * Math.min(4, radius * .28);
  const z = v + erosion * Math.min(4, radius * .25);
  const spur = Math.abs(z + .43 * x + 1.5 * detail);
  const ridge = 1 - Math.hypot(x * .84, z) / 25 - .13 * clamp(spur / 6);
  const second = .96 - Math.hypot(x + 10, (z + 15) * 1.2) / 13;
  const tooth = .85 - Math.hypot((x - 10) * 1.32, z + 5) / 11;
  const outcrop = .68 - Math.hypot((x + 14) * 1.3, z - 2) / 10;
  let h = peak * clamp(Math.max(ridge, second, tooth, outcrop) + .09 * detail + .07 * erosion);
  const bank = trail.shoulder.get(key);
  if (bank !== undefined) h = Math.max(h, bank + detail * 2.5);
  if (radius <= 1.5) h = peak;
  return stone(h, h > snow + 3 * detail ? 'ice' : h > 3 ? 'rock' : 'lowland');
}

function canyon(u: number, v: number, salt: number, warp: number, erosion: number, detail: number): Cell {
  const phase = (salt & 255) / 40;
  const bend = Math.sin(v * .138 + phase) * 4.6 + signed(v, 0, 10, salt) * 3;
  const d = u - bend;
  const width = 1.8 + (1 + Math.cos(v * .25 + phase)) * .85;
  // 主谷贯通，两侧交错的支谷分别穿过不同岩壁，最窄处仍可并排通行。
  const throat = Math.abs(d) - width;
  const cut = Math.abs(v - (d > 0 ? 10 : -11) + 3 * Math.sin(d * .2 + phase)) - 1.6;
  if (throat <= 0 || cut <= 0) return stone(0, Math.abs(d) < 1.1 ? 'gravel' : 'sand');
  // 两岸栈道从相反的谷口起步，绕到支谷前的瞭望台。相邻行至少重叠一格。
  const along = u > 0 ? v : -v;
  const ledge = Math.abs(Math.abs(u) - 15 - Math.round(2 * Math.sin(along * .18 + phase)));
  const widthAtEnd = along >= 1 ? 2 : 1;
  const rise = Math.min(14, Math.max(0, (along + 25) * .5));
  if (along <= 4 && ledge <= widthAtEnd) return stone(rise, 'trail');
  const bank = Math.abs(d) - 2 * warp;
  const rim = smooth((24 - bank + erosion * 4) / 10);
  const shelf = Math.min(throat, cut);
  const wall = shelf < 1 ? .18 : shelf < 2 ? .52 : shelf < 4 ? .82 : 1;
  const relief = (d > 0 ? 25 : 19) + ((salt >>> 9) % 9) + warp * 5 + erosion * 4 + detail * 2;
  const raw = Math.round(Math.max(0, relief * rim * wall) / 2) * 2;
  const h = along <= 4 && ledge === widthAtEnd + 1 ? (raw + rise) * .5 : raw;
  return stone(h, h < 1 ? 'sand' : (h + 3 * erosion) % 10 < 4 ? 'shale' : 'strata');
}

function mesa(u: number, v: number, salt: number, warp: number, detail: number): Cell {
  const a = Math.abs(u), b = Math.abs(v);
  const gate = v > 0 ? -3 : 4;
  const deck = 7.5;
  // 12m 正门、4m 后门，两个隘口不在同一直线上。台外保留完整绕行带。
  if (b >= 7 && Math.abs(u - gate) <= (v > 0 ? 1 : 0))
    return stone(Math.max(0, deck - Math.max(0, b - 8) * .5), 'paving');
  const radius = (salt & 128) ? Math.hypot(u * .84, v) : Math.max(a * .88, b, (a + b) * .64);
  const r = radius + warp * 1.45 + .65 * detail;
  if (r > 12.5) {
    const talus = smooth((20 - r) / 7) * (1.8 + detail + .8 * warp);
    return stone(talus, talus > 1 ? 'rock' : 'lowland');
  }
  // 交错哨台、胸墙、带缺口的内掩体。中央留空供玩家布置防线。
  const flank = Math.abs(u - gate);
  if (b >= 8 && b <= 10 && flank >= 2 && flank <= 3)
    return stone(deck + (b === 9 ? 6 : 8), 'wall');
  if (r > 10.7 && (a + b + salt) % 5 !== 0) return stone(deck + 1.5, 'rock');
  if ((a === 6 && b <= 3 && v !== 1) || (b === 5 && a < 2)) return stone(deck + 1, 'wall');
  return stone(deck, r > 10 ? 'moss' : 'turf');
}

function city(u: number, v: number, salt: number, detail: number): Cell {
  const a = Math.abs(u), b = Math.abs(v);
  const w = 15 + salt % 4, l = 14 + ((salt >>> 4) % 4);
  const ruin = hash2(u, v, salt);
  const gate = a <= 1 || (b <= 1 && u < 0);
  // 主门的双塔仍完整，两侧以不同残高连接外墙。正中三格通行。
  if (v >= l - 1 && v <= l + 1 && a >= 2 && a <= 4)
    return stone(10 + (u < 0 ? 5 : 1) + (a === 3 || v === l ? 0 : 2), 'wall');
  // 四角塔、破损城垣、东侧炮击缺口。
  if (Math.abs(a - w) <= 1 && Math.abs(b - l) <= 1) {
    const intact = hash2(Math.sign(u), Math.sign(v), salt) > .28;
    return stone((intact ? 17 : 6) + (a === w || b === l ? 0 : 3) + ruin, intact ? 'wall' : 'moss');
  }
  if ((a === w && b < l || b === l && a < w) && !gate) {
    const breach = u > 0 && Math.abs(v - 4) <= 2;
    if (!breach && ruin > .13) return stone(4 + 2 * detail + (a + b) % 2, 'moss');
  }
  if (a > w || b > l) {
    if (a <= 1 && v > l) return stone(0, 'paving');
    return stone(0, 'lowland');
  }
  // 高殿正阶与侧廊，朝中央广场的一对断柱列。
  if (a <= 6 && v < -3) {
    const h = Math.min(3, (-3 - v) * .5);
    if ((a === 6 || v === -l + 2) && a > 1 && ruin > .16) return stone(h + 9 + 4 * detail, 'wall');
    return stone(h, a <= 2 ? 'paving' : 'timber');
  }
  if (a === 3 && v >= 1 && v < l - 1 && v % 3 === 1 && ruin > .1)
    return stone(ruin < .36 ? 1 : 6 + 3 * detail, 'wall');
  // 东西厢房独立抽取毁坏程度。门朝中轴，直行路线和侧路都可进院。
  const x = a - (w - 5), y = (v + 24) % 8 - 4;
  if (Math.abs(x) <= 3 && Math.abs(y) <= 3 && b < l - 2 && a > 6) {
    const decay = hash2(Math.sign(u), Math.floor((v + 24) / 8), salt);
    if ((Math.abs(x) === 3 || Math.abs(y) === 3) && !(x === -3 && y === 0) && ruin > decay * .7)
      return stone(1 + (1 - decay) * 5 + ruin, decay > .55 ? 'moss' : 'wall');
    return stone(0, decay < .5 ? 'timber' : 'turf');
  }
  return stone(0, a < 3 || b < 2 || detail < .15 ? 'paving' : 'turf');
}

/** 不依赖加载顺序、渲染器或角色。无地标区返回 null，交回原预设管线。 */
export function landformForChunk(seed: number, cx: number, cz: number, side: number) {
  const rx = Math.floor(cx / REGION_CHUNKS), rz = Math.floor(cz / REGION_CHUNKS);
  const kind = kindAt(seed, rx, rz);
  if (!kind) return null;
  const salt = Math.floor(hash2(rx, rz, seed + 31101) * 0x100000000);
  const span = side * REGION_CHUNKS;
  const ox = rx * span, oz = rz * span;
  const centerX = ox + span / 2 - 2 + ((salt >>> 1) & 3);
  const centerZ = oz + span / 2 - 2 + ((salt >>> 4) & 3);
  const peak = 48 + ((salt >>> 8) % 17);
  const snow = peak * (.53 + .14 * hash2(rx, rz, seed + 31102));
  const path = kind === 'massif' ? summitTrail(salt, peak) : null;
  function sample(x: number, z: number): Cell {
    const dx = (x - centerX) * (salt & 1 ? 1 : -1);
    const dz = (z - centerZ) * (salt & 8 ? 1 : -1);
    const u = salt & 64 ? dz : dx, v = salt & 64 ? dx : dz;
    const edge = Math.min(x - ox, z - oz, ox + span - x - 1, oz + span - z - 1);
    // 连续的域扭曲与多尺度侵蚀，频率分别约 76、36、14 米。
    const warp = signed(x, z, 19, seed + 31201);
    const erosion = signed(x + 3 * warp, z - 2 * warp, 9, seed + 31202);
    const detail = signed(x + erosion, z, 3.5, seed + 31203);
    const c = kind === 'gorge' ? canyon(u,v,salt,warp,erosion,detail)
      : kind === 'massif' ? mountain(u,v,peak,snow,path!,warp,erosion,detail)
      : kind === 'mesa' ? mesa(u,v,salt,warp,detail) : city(u,v,salt,detail);
    // 边缘回落，区界可绕行。低地叠加缓丘和风化露岩，避开人工路与主谷。
    if (c.surface === 'lowland') {
      const relief = smooth((Math.hypot(u,v) - 16) / 7) * Math.max(0, 1.5 + 3 * warp + 1.4 * erosion + .5 * detail);
      c.height = Math.max(c.height, relief);
      if (c.height > 2) c.surface = erosion < 0 ? 'moss' : 'rock';
    }
    // 通路由自身的纵坡收口，不能再受边缘衰减影响。
    if (c.surface !== 'paving' && c.surface !== 'trail') c.height = step(c.height * smooth((edge - 1) / 6));
    if (c.height === 0 && (c.surface === 'rock' || c.surface === 'moss' || c.surface === 'strata' || c.surface === 'shale'))
      c.surface = kind === 'gorge' ? 'sand' : 'lowland';
    return c;
  }
  return { kind, sample, centerX, centerZ };
}
