import type { Cell } from '../WorldLandforms';
import type { MineDetail } from '../MineBranch';
import { hash2 } from '../TerrainNoise';

/** 0..3 = 北、东、南、西。每个房间按世界坐标取同一套配色和家具朝向。 */
export type Furnishing = 'bed' | 'hearth' | 'bookcase' | 'desk' | 'picture' | 'supplies' | 'lamp';
export interface WallBay { face: number; furnishing?: Furnishing }
export interface InteriorTile {
  index: number;
  kind: 'home' | 'entry' | 'hall' | 'gate' | 'stair';
  x: number; z: number; floor: number; height: number;
  col: number; row: number; style: number;
  walls: WallBay[];
  hallAxes?: { back: number; upper: number };
}
export interface Facade {
  index:number; face:number; bottom:number; top:number; opening?:number;
  corner:boolean; middle:boolean;
}
export interface BuildingPlan {
  facades?:Facade[];
  shafts?:Array<MineDetail & {index:number; y:number}>;
  reserved: Uint8Array;
  tiles: InteriorTile[];
}

const sides = [[0,-1],[1,0],[0,1],[-1,0]] as const;
const suite: Furnishing[] = ['hearth','bookcase','bed','desk'];
const roomFloor = (c?: Cell) => c?.roofMaterial === 'brick' && c.surface === 'timber' && !!c.chest;
const door = (c?: Cell) => c?.roofMaterial === 'brick' && c.surface === 'timber' && !c.chest;
const greatHall = (c?: Cell) => c?.roofMaterial === 'brick' && !c.stair && (c.ceiling ?? 0) - c.height > 8;

/**
 * 在完整的地标平面上找墙。跨区块房间也使用原始门窗和楼梯位置，
 * 不能按已加载的邻块、当前屋顶是否击穿或宝箱是否开过重新推断。
 */
export function planBuildingTile(plan: BuildingPlan | undefined, cells: readonly Cell[], span: number,
  i: number, local: number, side: number, bx: number, bz: number, seed: number): BuildingPlan | undefined {
  const c = cells[i];
  const at = (dx: number, dz: number) => {
    const x = i % span + dx;
    return x < 0 || x >= span ? undefined : cells[i + dz*span + dx];
  };
  if(c.mine) {
    plan ??= {reserved:new Uint8Array(side*side),tiles:[]};
    plan.reserved[local]=1;
    (plan.shafts??=[]).push({...c.mine,index:local,y:c.height});
    return plan;
  }
  const brick = c.roofMaterial === 'brick';
  // 留出门外一格，避免大株植物和晶簇从门口穿入；院落和普通岩洞照常散布。
  if (!brick && c.surface !== 'castleBrick' && !c.stair &&
      !sides.some(([dx,dz]) => door(at(dx,dz)))) return plan;
  plan ??= { reserved: new Uint8Array(side*side), tiles: [] };
  plan.reserved[local] = 1;
  if (!c.stair && (brick || c.surface==='castleBrick')) {
    const top=c.cap??c.height;
    for(let face=0;face<4;face++){
      const [dx,dz]=sides[face], n=at(dx,dz);
      if(!n||n.stair||n.surface==='castleBrick'||n.cap!==undefined||top-n.height<3)continue;
      const a=at(-dz,dx),b=at(dz,-dx);
      const end=(cell?:Cell)=>!cell?.roofMaterial&&cell?.surface!=='castleBrick';
      (plan.facades??=[]).push({index:local,face,top,bottom:n.height,opening:c.ceiling,
        corner:end(a)||end(b),middle:!!a?.roofMaterial&&!!b?.roofMaterial});
    }
  }
  if (!brick) return plan;

  const t: InteriorTile = {
    index: local, x: local % side*4+2, z: Math.floor(local/side)*4+2,
    kind: 'gate', floor: c.height, height: c.ceiling! - c.height,
    style: 0, col: 0, row: 0, walls: [],
  };
  if (roomFloor(c)) {
    t.kind = 'home';
    // 真实内径有 1×3、3×1 和 3×3 三种，窄房两侧的家具也不能占据箱子中心。
    const extent = sides.map(([dx,dz]) => {
      let n = 0;
      while (roomFloor(at(dx*(n+1),dz*(n+1)))) n++;
      return n;
    });
    t.col = (extent[3] - extent[1])/2;
    t.row = (extent[0] - extent[2])/2;
    t.style = Math.floor(hash2(bx-t.col,bz-t.row,seed+7851)*4);
    for (let face=0; face<4; face++) {
      if (extent[face]) continue;
      const [dx,dz] = sides[face];
      if (at(dx,dz)?.surface !== 'castleBrick') continue; // 门洞
      const position = t.col * -dz + t.row * dx;
      let furnishing: Furnishing | undefined;
      if (!position) furnishing = suite[(face+t.style)%4];
      else if (position > 0) furnishing = (face+t.style)%2 ? 'picture' : 'supplies';
      // 避免两面相邻墙在同一拐角放两件落地大件。
      else furnishing = 'lamp';
      t.walls.push({face, furnishing});
    }
  } else if (greatHall(c)) {
    t.kind = 'hall';
    // 三格宽中殿，后墙是折返楼梯的立面。入口和楼梯起点始终敞开。
    const x = Number(greatHall(at(-1,0))) - Number(greatHall(at(1,0)));
    const z = Number(greatHall(at(0,-1))) - Number(greatHall(at(0,1)));
    // 地标有八种旋转/镜像。从中殿中心向外两格找折返段和最高平台，
    // 分别确定王座后墙、上层楼梯侧墙。镜像时两轴的手性也一起反转。
    const axis = (step: number) => sides.findIndex(([dx,dz]) => at(2*dx-x,2*dz-z)?.stair===step);
    const back=axis(5), upper=axis(9);
    if (back<0 || upper<0) return plan;
    t.hallAxes={back,upper};
    t.col = x*sides[upper][0] + z*sides[upper][1];
    t.row = 1 - x*sides[back][0] - z*sides[back][1];
  } else {
    t.kind = c.stair ? 'stair' : door(c) ? 'entry' : 'gate';
    for (let face=0; face<4; face++) {
      const [dx,dz] = sides[face], n=at(dx,dz);
      if (n?.surface === 'castleBrick' && !n.stair && n.height >= c.ceiling!)
        t.walls.push({face});
    }
  }
  plan.tiles.push(t);
  return plan;
}
