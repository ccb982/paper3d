import { hash2, vnoise } from './TerrainNoise';
import { field325Corner, seedHas325 } from './TerrainPresets';
import { pickLandform, riverColumn } from './LandformDistribution';
import { caveCell } from './LandformCave';
import { EXTRA_LANDFORM_NAMES, extraLandformCell, isExtraLandform } from './ExtraLandforms';

/** 一格为一个 4m 地块。区块只负责切片，噪声、山脊和通路都用世界格坐标。 */
export const REGION_CHUNKS = 4;
export const LANDFORM_NAMES = {
  gorge: '裂谷长廊', massif: '雪线群峰', mesa: '双隘台地', ruins: '断垣旧城', river: '蜿蜒河谷',
  ...EXTRA_LANDFORM_NAMES, cave: '深岩洞窟',
} as const;
export type Landform = keyof typeof LANDFORM_NAMES;
export type Surface = 'lowland' | 'gravel' | 'sand' | 'shale' | 'strata' | 'rock' | 'ice' |
  'trail' | 'frost' | 'moss' | 'wall' | 'paving' | 'timber' | 'turf' | 'water' | 'mudbank' | 'caveFloor' | 'caveRock';
export interface Cell { height: number; surface: Surface; cap?:number; ceiling?:number; chest?:number }

const clamp = (t: number) => Math.max(0, Math.min(1, t));
function smooth(t: number): number {
  t = clamp(t);
  return t * t * (3 - 2 * t);
}
const step = (h: number) => Math.round(h * 2) / 2;
const stone = (height: number, surface: Surface): Cell => ({ height: step(height), surface });
const signed = (x: number, z: number, scale: number, seed: number) =>
  2 * vnoise(x / scale, z / scale, seed) - 1;

/** 每条纵向水系走廊由世界区域列决定，不随 chunk/RZ 重抽。
 * 相邻同带区域共享世界坐标河道；325 特殊区优先，水系在其外自然收束。 */
function riverAxis(seed: number, rx: number, span: number, z: number): number {
  return rx * span + (span - 1) * .5
    + 8 * signed(z, rx, 26, seed + 31602) + 2 * signed(z, rx, 12, seed + 31603);
}
// A connected river belt uses one surveyed water datum, including dry/wet gorge transitions.
export const RIVER_DATUM = -8;
interface RiverProfile { d: number; width: number; bankWidth: number; ford: boolean }
function riverProfile(seed: number, rx: number, span: number, x: number, z: number,
  v: number, edgeDistance: number, secondFord: number): RiverProfile {
  const d = x - riverAxis(seed, rx, span, z);
  // 连续变宽的河床；中心每相邻行移动 < 2 格，最窄处仍保持水格相邻。
  const width = 2.9 + .85 * signed(z, rx, 18, seed + 31604);
  const open = smooth((edgeDistance - 1) / 5);
  return { d, width: width * open, bankWidth: width + 3.5,
    ford: Math.abs(v) <= 2 || Math.abs(v - secondFord) <= 1 };
}
function riverBed(r: RiverProfile, shallow: boolean): Cell | undefined {
  const d = Math.abs(r.d);
  if (r.width < .75 || d > r.width) return undefined;
  // 浅滩仍是真水域，水面不被道路截断；河岸 0.5m，深槽约 2m。
  const depth = shallow ? .5 : .5 + 1.5 * smooth((r.width - d) / Math.max(.5, r.width - .65));
  return stone(RIVER_DATUM-Math.max(.5, step(depth)), 'water');
}
function floodplain(r: RiverProfile, warp: number, erosion: number, detail: number, floor:number): Cell {
  const d = Math.abs(r.d);
  if (r.ford) return stone(floor, 'gravel');
  if (d <= r.bankWidth) return stone(floor, d <= r.width + 1.4 ? 'sand' : detail > .1 ? 'turf' : 'mudbank');
  // 河漫滩向外过渡为低台地、草坡和局部冲积岩丘。
  const t = smooth((d - r.bankWidth) / 7);
  const h = step(t * Math.max(0, 1.2 + warp * 2.2 + erosion * 1.9 + detail * .8));
  return stone(floor+h, h >= 2 ? (erosion < -.2 ? 'rock' : 'moss') : detail > -.1 ? 'turf' : 'mudbank');
}

function kindAt(seed:number,rx:number,rz:number):Landform|null{
  return seedHas325(seed)?null:pickLandform(seed,rx,rz);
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
  const key = trailKey(u, v);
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

// 先构造贯通骨架，再以其距离生成峡壁。各行中心的横移 < 1 格，
// 所以即使取离散格，宽至少 3.6 格的主谷也在相邻行共享格列。
// 支谷为连通的横向曲线（相邻列偏移 < 2 格、宽 3.2 格），在 (0,0) 与主谷相交。
function gorgeBend(v: number, salt: number): number {
  const phase = (salt & 255) / 40;
  return Math.sin(v * .138 + phase) * 4.6 + signed(v, 0, 10, salt) * 3;
}
function gorgeProfile(u: number, v: number, salt: number, origin: number, stream: RiverProfile | null) {
  const phase = (salt & 255) / 40;
  const bend = .62 * (gorgeBend(v, salt) - origin);
  const d = stream?.d ?? u - bend;
  const width = stream?.bankWidth ?? 1.8 + (1 + Math.cos(v * .25 + phase)) * .85;
  const branch = 10 * Math.tanh(u / 7) + 1.2 * (Math.sin(u * .2 + phase) - Math.sin(phase));
  return { d, throat: Math.abs(d) - width, cut: Math.abs(v - branch) - 1.6 };
}
type GorgeProfile = ReturnType<typeof gorgeProfile>;

/** 地貌骨架是生成输入而非事后修补：命中即返回真实地面/坡道高度，
 * 不经过后续随机高差、城墙、边缘衰减或弧边细分的高度覆盖。
 * 山峰一条盘山路、台地两个隘口、旧城两条入城路、峡谷两条相交谷道。
 * 不指定 NPC 的移动路线；现有地形边裁决与寻路照常消费生成结果。 */
function reservedRoute(kind: Landform, u: number, v: number, snow: number,
  trail: Trail | null, gorge: GorgeProfile | null, floor:number): Cell | undefined {
  if (kind === 'massif') {
    if (u < -25 && Math.abs(v + 11) <= 1) return stone(0, 'trail');
    const h = trail!.path.get(trailKey(u, v));
    if (h !== undefined) return stone(h, h >= snow ? 'frost' : 'trail');
  } else if (kind === 'gorge') {
    if (gorge!.throat <= 0 || gorge!.cut <= 0)
      return stone(floor, Math.abs(gorge!.d) < 1.1 ? 'gravel' : 'sand');
  } else if (kind === 'mesa') {
    const b = Math.abs(v), gate = v > 0 ? -3 : 4;
    // 12m 主门、4m 后门；从区域外沿纵坡一直连到台内。
    if (b >= 6 && Math.abs(u - gate) <= (v > 0 ? 1 : 0))
      return stone(Math.max(0, 7.5 - Math.max(0, b - 8) * .5), 'paving');
  } else if (kind === 'ruins') {
    // 北门大路和西侧入城路贯通到中央广场；门外也不会长出阻路随机丘。
    if ((v >= 0 && Math.abs(u) <= 1) || (u <= 0 && Math.abs(v) <= 1))
      return stone(0, 'paving');
  }
  return undefined;
}

function canyon(u: number, v: number, salt: number, warp: number, erosion: number, detail: number,
  profile: GorgeProfile, wet: boolean, floor:number, edge:number): Cell {
  const phase = (salt & 255) / 40;
  const {d, throat, cut} = profile;
  // 两岸栈道从相反的谷口起步，绕到支谷前的瞭望台。相邻行至少重叠一格。
  const along = u > 0 ? v : -v;
  const ledge = Math.abs(Math.abs(u) - 15 - Math.round(2 * Math.sin(along * .18 + phase)));
  const widthAtEnd = along >= 1 ? 2 : 1;
  const rise = Math.min(14, Math.max(0, (along + 25) * .5));
  if (!wet && along <= 4 && ledge <= widthAtEnd) return stone(rise, 'trail');
  const bank = Math.abs(d) - 2 * warp;
  const rim = smooth((24 - bank + erosion * 4) / 10);
  const shelf = Math.min(throat, cut);
  const wall = shelf < 1 ? .18 : shelf < 2 ? .52 : shelf < 4 ? .82 : 1;
  const relief = (d > 0 ? 25 : 19) + ((salt >>> 9) % 9) + warp * 5 + erosion * 4 + detail * 2;
  const crest = Math.round(Math.max(0, relief * rim) / 2) * 2 * smooth((edge - 1) / 6);
  const raw = floor + (crest-floor)*wall;
  const h = !wet && along <= 4 && ledge === widthAtEnd + 1 ? (raw + rise) * .5 : raw;
  return stone(h, h-floor < 1 ? 'sand' : (h + 3 * erosion) % 10 < 4 ? 'shale' : 'strata');
}

function mesa(u: number, v: number, salt: number, warp: number, detail: number): Cell {
  const a = Math.abs(u), b = Math.abs(v);
  const gate = v > 0 ? -3 : 4;
  const deck = 7.5;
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
  const chosenKind = kindAt(seed, rx, rz);
  if (!chosenKind) return null;
  const kind: Landform = chosenKind;
  const salt = Math.floor(hash2(rx, rz, seed + 31101) * 0x100000000);
  const span = side * REGION_CHUNKS;
  const ox = rx * span, oz = rz * span;
  const hasRiver = riverColumn(seed, rx);
  const centerZ = oz + span / 2 - 2 + ((salt >>> 4) & 3);
  const centerX = hasRiver ? Math.round(riverAxis(seed, rx, span, centerZ))
    : ox + span / 2 - 2 + ((salt >>> 1) & 3);
  const special325=field325Corner(seed,rx,rz);
  const secondFord = salt & 256 ? 16 : -16;
  const peak = 48 + ((salt >>> 8) % 17);
  const snow = peak * (.53 + .14 * hash2(rx, rz, seed + 31102));
  const path = kind === 'massif' ? summitTrail(salt, peak) : null;
  const gorgeOrigin = kind === 'gorge' ? gorgeBend(0, salt) : 0;
  function sampleTerrain(x: number, z: number): Cell {
    const dx = (x - centerX) * (salt & 1 ? 1 : -1);
    const dz = (z - centerZ) * (salt & 8 ? 1 : -1);
    // 同一水系跨区域必须保持同一世界方向；其余地貌仍按原 salt 旋转。
    const u = hasRiver ? x - centerX : salt & 64 ? dz : dx;
    const v = hasRiver ? z - centerZ : salt & 64 ? dx : dz;
    const edge = Math.min(x - ox, z - oz, ox + span - x - 1, oz + span - z - 1);
    // 4m tile steps: reserve a continuous descent with at most 0.5m rise per tile.
    // River elevation stays constant along z, including at region boundaries.
    const edgeX=Math.min(x-ox,ox+span-x-1);
    const floor=hasRiver?Math.max(RIVER_DATUM,-Math.max(0,edgeX)*.5):-Math.min(13+((salt>>>12)%2),Math.max(0,edge)*.5);
    const stream = hasRiver ? riverProfile(seed, rx, span, x, z, v,
      Infinity, secondFord) : null;
    // 两条谷道先构造，湿峡谷沿同一条真实河流，横向支谷交汇处必留浅滩。
    const gorge = kind === 'gorge' ? gorgeProfile(u, v, salt, gorgeOrigin, stream) : null;
    if (stream) {
      const water = riverBed(stream, stream.ford || (gorge !== null && gorge.cut <= 0));
      if (water) return water;
      if (kind === 'river' && (stream.ford || Math.abs(stream.d) <= stream.bankWidth))
        return floodplain(stream, 0, 0, signed(x, z, 3.5, seed + 31203),floor);
    }
    const reserved = reservedRoute(kind, u, v, snow, path, gorge,floor);
    if (reserved) return reserved;
    // 连续的域扭曲与多尺度侵蚀，频率分别约 76、36、14 米。
    const warp = signed(x, z, 19, seed + 31201);
    const erosion = signed(x + 3 * warp, z - 2 * warp, 9, seed + 31202);
    const detail = signed(x + erosion, z, 3.5, seed + 31203);
    if(kind==='cave')return caveCell(u,v,salt,edge,warp,erosion,detail);
    if (isExtraLandform(kind)) return extraLandformCell(kind, u, v, salt, edge, warp, erosion, detail);
    const c = kind === 'gorge' ? canyon(u,v,salt,warp,erosion,detail,gorge!,hasRiver,floor,edge)
      : kind === 'massif' ? mountain(u,v,peak,snow,path!,warp,erosion,detail)
      : kind === 'mesa' ? mesa(u,v,salt,warp,detail)
      : kind === 'river' ? floodplain(stream!,warp,erosion,detail,floor) : city(u,v,salt,detail);
    // 边缘回落，区界可绕行。低地叠加缓丘和风化露岩，避开人工路与主谷。
    if (c.surface === 'lowland') {
      const relief = smooth((Math.hypot(u,v) - 16) / 7) * Math.max(0, 1.5 + 3 * warp + 1.4 * erosion + .5 * detail);
      c.height = Math.max(c.height, relief);
      if (c.height > 2) c.surface = erosion < 0 ? 'moss' : 'rock';
    }
    // 通路由自身的纵坡收口，不能再受边缘衰减影响。
    if (kind==='river') c.height=step(floor+(c.height-floor)*smooth((edgeX-1)/6));
    else if(kind!=='gorge' && c.surface !== 'paving' && c.surface !== 'trail') c.height = step(c.height * smooth((edge - 1) / 6));
    if (c.height === 0 && (c.surface === 'rock' || c.surface === 'moss' || c.surface === 'strata' || c.surface === 'shale'))
      c.surface = kind === 'gorge' ? 'sand' : 'lowland';
    return c;
  }
  function sample(x:number,z:number):Cell{
    // 325只占外围角块，地貌骨架和河道仍按整区域连续生成；边沿自然过渡到平地。
    if(special325){
      const x0=special325.cx*side,z0=special325.cz*side;
      const d=Math.max(x0-x,x-(x0+side-1),z0-z,z-(z0+side-1),0);
      if(d<=1)return stone(0,'lowland');
      if(d<=3){
        const c=sampleTerrain(x,z);
        if(c.surface!=='water'&&c.cap===undefined)return stone(c.height*smooth((d-1)/3),c.surface);
      }
    }
    const c=sampleTerrain(x,z);
    const a=Math.abs(x-centerX),b=Math.abs(z-centerZ);
    // 宝箱候选是生成期地标语义，不由运行时随机把平地当遗迹。
    if(kind==='ruins'&&a<=12&&b<=12&&['paving','turf','timber'].includes(c.surface))c.chest=1;
    if(kind==='gorge'&&c.height<=-6&&a<=18&&b<=20&&['gravel','sand'].includes(c.surface))c.chest=1;
    if(kind==='abyss'&&c.height<=-35&&a<=12&&b<=12)c.chest=1;
    return c;
  }
  return { kind, sample, centerX, centerZ, hasRiver };
}
