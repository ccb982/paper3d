import type { Cell } from './WorldLandforms';
import { hash2 } from './TerrainNoise';

/** 先定通路，再从沿途休息台长出山体。坐标为 4 米地块，旋转由区域统一处理。
 * 路外的岩台只取相隔至少 3 米的标高，每片从同高的路格生长。
 * 这样陡壁间不能连续抄近道，每个副峰又都有来路。 */
const R = 26, N = 2 * R + 1;
export const SUMMIT_FOOT = { u: -R, v: -5 };
const key = (u: number, v: number) => u + R + (v + R) * N;
const cache = new Map<number, Int16Array>();
const neighbours = [1, -1, N, -N];

export function summitPattern(salt: number) {
  return salt & 512 ? 'switchback' : 'spiral';
}

function waypoints(salt: number): number[][] {
  const start = [SUMMIT_FOOT.u, SUMMIT_FOOT.v];
  const w = 19 + (salt >>> 12) % 3, e = 17 + (salt >>> 15) % 3;
  // 最外圈削去四角。325 可以替换任意角块，山路始终离开它的占地。
  if (summitPattern(salt) === 'switchback') {
    return [
      start, [-w,SUMMIT_FOOT.v], [-w,5], [-7,18], [8,18], [8,15], [-6,15],
      [-6,12], [12,12], [12,9], [-11,9], [-11,6], [e-2,6],
      [e-2,-7], [7,-16], [-8,-16], [-8,-12], [9,-12], [9,-7],
      [-10,-7], [-10,2], [-6,2], [-6,-1], [-3,-1],
    ];
  }
  return [
    start, [-w,SUMMIT_FOOT.v], [-w,5], [-6,19], [6,19], [e,6], [e,-6],
    [7,-18], [-6,-18], [-14,-10], [-14,5], [-6,13], [5,13],
    [12,6], [12,-5], [6,-11], [-5,-11], [-9,-7], [-9,4], [-5,8],
    [4,8], [7,5], [7,-4], [4,-7], [-3,-7], [-5,-5], [-5,0], [-3,0],
  ];
}

function build(salt: number, peak: number): Int16Array {
  // 半米定点，正值为路，负值为岩台，0 为山脚。沿斜线也只生成四向相邻步。
  const field = new Int16Array(N*N);
  const points = waypoints(salt), path: number[] = [];
  let [u, v] = points[0];
  for (const [x, z] of points.slice(1)) {
    const du = Math.abs(x-u), dv = Math.abs(z-v);
    let i = 0, j = 0;
    while (u !== x || v !== z) {
      path.push(key(u, v));
      if ((2*i+1)*dv < (2*j+1)*du) { u += Math.sign(x-u); i++; }
      else { v += Math.sign(z-v); j++; }
    }
  }
  path.push(key(u, v));
  // 山顶连续 7×7 格可停船、布防。终点前一段只有一个入口。
  const summit = 2 * peak;
  for (let z=-3; z<=3; z++) for (let x=-3; x<=3; x++) field[key(x,z)] = -summit;
  const queue: number[] = [];
  for (let i=0; i<path.length; i++) {
    const k = path[i], h = Math.round(summit * i / (path.length-1));
    field[k] = h + 1;
    if (h >= 6 && h <= summit-6 && h % 6 === 0) queue.push(k);
  }
  // 直段加宽，拐弯留出会车位置。山口与登顶段保留单一关隘。
  for (let i=6; i<path.length-7; i++) {
    const k=path[i], dir=path[i+1]-k;
    const side = Math.abs(dir) === 1 ? dir*N : -Math.sign(dir);
    const shoulder = k + side;
    if (!field[shoulder] && Math.abs(shoulder%N-R)+Math.abs(Math.floor(shoulder/N)-R)<=27
      && (i % 19 > 3 || path[i]-path[i-1] !== dir))
      field[shoulder] = field[k];
  }
  // 多源扩张使每片岩脊都有同标高的路口。噪声只改变外缘，不能切断已有连接。
  for (let head=0; head<queue.length; head++) {
    const k=queue[head], h=field[k]>0 ? field[k]-1 : -field[k];
    for (const d of neighbours) {
      const j=k+d;
      if (field[j]) continue;
      const x=Math.abs(j%N-R), z=Math.abs(Math.floor(j/N)-R);
      if (Math.max(x,z)>23 || x+z>27 || Math.hypot(x,z)>20+hash2(x,z,salt)*4) continue;
      field[j]=-h;
      queue.push(j);
    }
  }
  // 回头弯和加宽的路肩可能围住一两格。只填被包围的空格，避免路中出现直落山脚的井。
  const outside = new Uint8Array(field.length);
  queue.length=0;
  const visit = (k: number) => {
    if (!outside[k] && !field[k]) { outside[k]=1; queue.push(k); }
  };
  for (let i=0; i<N; i++) {
    visit(i); visit(field.length-1-i); visit(i*N); visit(i*N+N-1);
  }
  for (const i of queue) for (const d of neighbours) {
    if (i+d>=0 && i+d<field.length) visit(i+d);
  }
  queue.length=0;
  for (let i=0; i<field.length; i++) if (field[i]) queue.push(i);
  for (const i of queue) for (const d of neighbours) {
    const j=i+d;
    if (j<0 || j>=field.length || outside[j] || field[j]) continue;
    field[j] = field[i]>0 ? 1-field[i] : field[i];
    if (field[j]) queue.push(j);
  }
  return field;
}

export function summitCell(u: number, v: number, salt: number, peak: number, snow: number): Cell {
  if (u < SUMMIT_FOOT.u && v === SUMMIT_FOOT.v) return {height:0, surface:'trail'};
  if (Math.max(Math.abs(u),Math.abs(v))>R) return {height:0, surface:'lowland'};
  let field=cache.get(salt);
  if (!field) {
    if (cache.size >= 64) cache.delete(cache.keys().next().value!);
    field=build(salt,peak);
    cache.set(salt,field);
  }
  const q=field[key(u,v)], height=(q>0?q-1:-q)/2;
  if (q>0) return {height, surface:height>=snow?'frost':'trail'};
  if (!q) return {height:0, surface:hash2(u,v,salt)>.73?'gravel':'lowland'};
  const ice=height>=snow+3*(hash2(u,v,salt)-.5);
  return {height, surface:ice?'ice':height>9?'rock':'shale'};
}
