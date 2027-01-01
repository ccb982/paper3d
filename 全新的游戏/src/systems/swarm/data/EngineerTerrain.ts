// 施工可行性在数据层验收，工兵只看候选、收益和预约。墙与驻守共用真实射孔和地面高度。
import { RasterMap } from '../../../services/map/RasterMap';
import { COVER_W, COVER_SLIT_W } from '../../../services/render/CoverRenderer';
import { PATCH_DEPTH } from '../../../services/map/FaceBuild';
import type { CoverSite } from '../../../entity/CoverEntity';
import { coveredSlots, HOLD_COVER } from '../squad/HoldCover';
import type { Pt } from '../CoverGeom';
import type { EngineerPiece, EngineerPost } from '../engine/EngineerManager';
import type { PortHost } from './Ports';

const FLOOR_MIN = -1.2;
const POST = (COVER_W + COVER_SLIT_W) / 4;
const dist = (a: Pt, b: Pt) => Math.hypot(a.x-b.x, a.z-b.z);

/** 将玩家到射手的射线穿过一根实心立柱，法线独立于偏移后的墙心。 */
export function wardPieces(slot: Pt, threat: Pt): EngineerPiece[] {
  const len = dist(slot, threat);
  if (len < 3) return [];
  const ux = (threat.x-slot.x) / len, uz = (threat.z-slot.z) / len;
  const out: EngineerPiece[] = [];
  for (const d of [HOLD_COVER.HIDE, HOLD_COVER.HIDE + 0.8]) {
    for (const side of [POST, -POST]) {
      const x = slot.x + ux*d + uz*side, z = slot.z + uz*d - ux*side;
      out.push({ x, z, face: { x: x + ux*10, z: z + uz*10 }, tactic: 'cover' });
    }
  }
  return out;
}

// 把玩家眼睛到地形轮廓的切线外推至站位，得到此处被地形挡住的身体高度。
// 预测时忽略将被挖低的 7×7m 窗内地面，验收时读取整条射线。遇到高山提前终止。
function silhouette(r: RasterMap, p: Pt, threat: Pt, proposed: boolean): number {
  const len = dist(p,threat);
  if (len < 6) return -Infinity;
  const eye = r.surfaceHeightAt(threat.x,threat.z)+1.6, y = r.surfaceHeightAt(p.x,p.z);
  let height = -Infinity;
  const steps = Math.ceil(len/0.5);
  for (let i=1; i<steps; i++) {
    const t = i/steps, dx = (threat.x-p.x)*t, dz = (threat.z-p.z)*t;
    if (proposed && Math.max(Math.abs(dx),Math.abs(dz)) < 3.51) continue;
    const ground = r.surfaceHeightAt(p.x+dx,p.z+dz);
    height = Math.max(height, (ground - eye*t)/(1-t) - y);
    if (height >= 1.6) break;
  }
  return height;
}

/** 只向驻守评分提供有深度、遮住下身且仍留有观察视线的壕位。 */
export function trenchSeat(r: RasterMap, p: Pt, threat: Pt): boolean {
  if (r.levelDepthAt(p.x,p.z) < 0.4) return false;
  const lip = silhouette(r,p,threat,false);
  return lip >= 0.8 && lip < 1.6;
}

export function engineerTerrain(h: PortHost, guardSlot?: (id: number, anchor: Pt, q: Pt) => boolean) {
  const data = h.system.data;
  const protectedGround=(x:number,z:number)=>h.engineerProtectedGround?.(x,z)??h.onShipPlateau(x,z);
  const dry = (x: number, z: number) => !data.isWaterAt(x,z) && data.passTable.canStand(x,z);
  const useful = (c: CoverSite, threat: Pt, post?: EngineerPost) => {
    const slots = coveredSlots(c, threat, {
      guard: !!post, anchor: post, shelter: (wall, ref, q) => data.shelters(wall,ref,q),
    });
    return slots.some(q => {
      if (!dry(q.x,q.z) || !data.canAdvanceFrom(q.x,q.z)) return false;
      if (post && (guardSlot?.(post.id, post, q) === false || !h.system.reachFrom(post.id,q.x,q.z))) return false;
      if (h.battlePosture === 'assault') return true;
      const p = data.clampToRing(q.x,q.z);
      return dist(p,q) <= 0.6;
    });
  };
  return {
    wardPieces,
    canWork: (from: Pt, site: Pt) => data.canTraverse(from.x,from.z,site.x,site.z),
    canStage: (p: Pt) => dry(p.x,p.z) && data.canAdvanceFrom(p.x,p.z),
    postCovered: (post: EngineerPost, threat: Pt) => data.coverSitesNear(post.x, post.z, HOLD_COVER.ANCHOR_R)
      .some(c => useful(c, threat, post)),
    canCover: (p: EngineerPiece, threat: Pt, post?: EngineerPost) => {
      const r = RasterMap.current;
      if (!r || !p.face || !dry(p.x,p.z) || dist(p,h.ship()) < 10) return false;
      // 连通高原不算筑防区。总攻时保留原有随队掩护特例，只能服务已接到驻守令的射手。
      if ((!post || h.battlePosture !== 'assault') && protectedGround(p.x,p.z)) return false;
      const heading = Math.atan2(p.face.x-p.x, p.face.z-p.z);
      const y = r.surfaceHeightAtFor(p.x,p.z,0);
      // 墙两端必须有地基，避免跨水、悬空以及立在已挖开的壕沟上。
      for (const offset of [-POST, 0, POST]) {
        const x = p.x + Math.cos(heading)*offset, z = p.z - Math.sin(heading)*offset;
        if (!dry(x,z) || r.isLevelPatched(x,z) || Math.abs(r.surfaceHeightAtFor(x,z,0)-y) > 0.6) return false;
      }
      const wall = { x:p.x, z:p.z, heading, y, variant:'cover' };
      return (!post || data.shelters(wall,threat,post)) && useful(wall,threat,post);
    },
    canDig: (x: number, z: number, layers = 0) => {
      const r = RasterMap.current;
      if (!r || !dry(x,z) || protectedGround(x,z) || r.surfaceHeightAt(x,z)-PATCH_DEPTH < FLOOR_MIN) return false;
      // 与 CommanderWiring 的 7×7 栅格对齐。开工时检查整片，续挖时不把自己的上一层误判为冲突。
      const cx = Math.floor(x)+0.5, cz = Math.floor(z)+0.5;
      for (let dx=-3; dx<=3; dx++) for (let dz=-3; dz<=3; dz++) {
        const px=cx+dx, pz=cz+dz;
        if (data.isWaterAt(px,pz) || (!layers && r.isLevelPatched(px,pz)) ||
            r.surfaceHeightAt(px,pz)-PATCH_DEPTH < FLOOR_MIN) return false;
      }
      return true;
    },
    trenchPlan: (p: Pt, threat: Pt, limit: number) => {
      const r = RasterMap.current;
      if (!r || dist(p,threat)<6 || !data.canAdvanceFrom(p.x,p.z)) return null;
      // 至少留一条能双向走通、远离进攻方向的出入通道。
      const exits = [[5,0],[-5,0],[0,5],[0,-5]];
      if (!exits.some(([dx,dz]) => {
        const x = p.x+dx, z = p.z+dz;
        return (x-p.x)*(threat.x-p.x)+(z-p.z)*(threat.z-p.z) <= 0 && dry(x,z) &&
          data.canTraverse(p.x,p.z,x,z) && data.canTraverse(x,z,p.x,p.z);
      })) return null;
      // 已被山体挡住时不再挖。优先保护躯干，次选下身，保证能从壕内向外观察。
      const before = silhouette(r,p,threat,false);
      if (before >= 1.5) return null;
      const lip = silhouette(r,p,threat,true);
      let max = limit;
      for (let dx=-3;dx<=3;dx++) for (let dz=-3;dz<=3;dz++) {
        const margin = r.surfaceHeightAt(p.x+dx,p.z+dz) - FLOOR_MIN;
        max = Math.min(max,Math.floor((margin+1e-6)/PATCH_DEPTH));
      }
      for (let layers=max;layers>=2;layers--) {
        const after = lip + layers*PATCH_DEPTH;
        if (after >= 1.6) continue;
        if (after >= 1.5) return { layers, gain:3 };
        if (before < 0.8 && after >= 0.8) return { layers, gain:1 };
      }
      return null;
    },
  };
}
