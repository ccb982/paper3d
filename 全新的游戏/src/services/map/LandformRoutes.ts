import type { Cell } from './WorldLandforms';

/**
 * 世界格通路规划。主路由各地貌预留，这里只接上仍然孤立的岩台、山脊和塔楼。
 * 先合并所有双向可走的地面，再按高差从小到大选连接边。每条坡只能接入一个
 * 尚未连通的分区，不能在两段本已相通的盘山路之间抄近道。
 * 每格四位按 Refinements 的 E/W/S/N 排列，两侧同时记录，跨 chunk 不依赖加载顺序。
 */
function connectLandings(cells: Cell[], side: number, reserveOnly: boolean) {
  const n = side * side, parent = new Int32Array(n), links = new Uint8Array(n);
  const buckets: number[][] = [];
  for (let i=0; i<n; i++) parent[i]=i;
  function root(i: number): number {
    while (parent[i] !== i) { parent[i]=parent[parent[i]]; i=parent[i]; }
    return i;
  }
  function merge(i: number, j: number): boolean {
    const a=root(i), b=root(j);
    if (a===b) return false;
    parent[Math.max(a,b)] = Math.min(a,b);
    return true;
  }
  function edge(i: number, j: number, dir: 0|2) {
    const a=cells[i], b=cells[j], rise=Math.abs(a.height-b.height);
    // Authored internal stairs connect consecutive landings even below a roof.
    // Their source heights drive the same render mesh, physics and navigation.
    if(a.stair&&b.stair&&Math.abs(a.stair-b.stair)===1){
      merge(i,j);links[i]|=1<<dir;links[j]|=1<<(dir^1);return;
    }
    if (rise<=.5) {
      merge(i,j);
      return;
    }
    if (a.surface==='water' || b.surface==='water') {
      (buckets[0] ??= []).push(i*4+dir);
      return;
    }
    if(a.stair||b.stair)return; // no secondary ramp through the hall walls
    // 洞内岩柱直通岩顶。不能在洞室内焊一条从洞底贯穿天花板的坡。
    if (a.cap!==undefined || b.cap!==undefined) return;
    // 城墙、塔楼从内院登上。城外缓丘不能在城垣上额外开门。
    if (!!a.exterior !== !!b.exterior) return;
    if (reserveOnly) return;
    const cost = Math.round(rise*2);
    (buckets[cost] ??= []).push(i*4+dir);
  }
  for (let i=0; i<n; i++) {
    if (i%side<side-1) edge(i,i+1,0);
    if (i+side<n) edge(i,i+side,2);
  }
  // 中继维修只在普通步道上选址，防止落在需翻越陡坡、附近放不下来袭小队的孤台。
  const access=new Uint8Array(n);
  for (let i=0; i<n; i++) if (root(i)===root(0)) access[i]=2;
  for (let cost=0; cost<buckets.length; cost++) {
    const bucket=buckets[cost];
    if (!bucket) continue;
    for (const code of bucket) {
      const i=code>>2, dir=code&3, j=i+(dir===0?1:side);
      if (!merge(i,j) || cost===0) continue; // 水岸沿用涉水规则，不架坡道
      links[i] |= 1<<dir;
      links[j] |= 1<<(dir^1);
    }
  }
  const start=root(0);
  for (let i=0; i<n; i++) if (!access[i] && root(i)===start) access[i]=1;
  return {links,access};
}

interface RegionPlan {
  cells: Cell[];
  links: Uint8Array;
  access: Uint8Array;
}

/** 区域采样一次，供通路、分块生成、选址复用。缓存不持有运行时世界或网格。 */
const cache = new Map<string, RegionPlan>();
export function routePlan(seed: number, rx: number, rz: number, side: number,
  region: {kind:string; sample:(x:number,z:number)=>Cell}): RegionPlan {
  const key=[seed,rx,rz,side].join('/');
  const previous=cache.get(key);
  if (previous) return previous;
  const cells: Cell[]=[];
  for (let z=0; z<side; z++) for (let x=0; x<side; x++)
    cells.push(region.sample(rx*side+x,rz*side+z));
  // 山道由高度场本身保证连通，不允许额外焊接山壁。
  const plan={cells,...connectLandings(cells,side,region.kind==='massif')};
  if (cache.size>=24) cache.delete(cache.keys().next().value!);
  cache.set(key,plan);
  return plan;
}
