import {build} from 'esbuild';

const source=String.raw`
import assert from 'node:assert/strict';
import {castleCell,landformForChunk} from './src/services/map/WorldLandforms';
import {RasterMap} from './src/services/map/RasterMap';
import {assembleInterior,assembleCeiling} from './src/services/map/decor/InteriorDecor';
import {planChunkProps} from './src/services/map/decor/MapEntityDecorBase';
import './src/services/map/decor/CollectibleProps';
import {DECAL_CELL,planChunkDecals} from './src/services/map/decor/TileDecalBase';

import {planBuildingTile} from './src/services/map/decor/InteriorPlan';

// Exercise all D4 orientations, including mirror images with the upper stair on the left.
for(const swap of [false,true])for(const sx of [-1,1])for(const sz of [-1,1]){
  const cells=[];
  for(let z=-7;z<=7;z++)for(let x=-7;x<=7;x++){
    const u=(swap?z:x)*sx,v=(swap?x:z)*sz;
    cells.push(castleCell(u,v-7,0,0,true));
  }
  let plan;
  for(let i=0;i<225;i++)plan=planBuildingTile(plan,cells,15,i,i,15,i%15,Math.floor(i/15),33);
  const hall=plan.tiles.filter(t=>t.kind==='hall');
  assert.equal(hall.length,9);
  const step=n=>cells.findIndex(t=>t.stair===n);
  const centre=hall.find(t=>!t.col&&t.row===1).index;
  const rear=hall.find(t=>!t.col&&!t.row).index;
  assert.equal(rear*2-centre,step(5));
  assert.equal(hall.find(t=>t.col===1&&t.row===1).index*2-centre,step(9));
  const batch=assembleInterior({building:plan,levels:new Uint8Array(3600)});
  const throne=batch.bodies.find(b=>b.height===2.7);
  const tx=step(5)%15*4+2,tz=Math.floor(step(5)/15)*4+2;
  assert.ok(Math.hypot(tx-throne.x,tz-throne.z)<2.7,'throne must face the entrance');
}

let castles=0,scattered=0,seams=0,boxes=0,outdoor=0,blocked=0,maxTriangles=0;
const sizes=new Set(),furniture=new Set();
for(let rz=-8;rz<16 && (castles<5||scattered<16);rz++)for(let rx=-13;rx<=13;rx++){
  const seed=731+rz*19, region=landformForChunk(seed,rx*4,rz*4,15);
  if(!region)continue;
  const castle=region.kind==='ruins';
  if(castle?castles>=5:scattered>=16||!['mesa','karst','dunes','impact','lakeIsles'].includes(region.kind))continue;
  const map=new RasterMap(seed),homes=new Map(),hall=new Set();
  let entries=0;
  for(let z=0;z<4;z++)for(let x=0;x<4;x++)map.ensureData(rx*4+x,rz*4+z);
  for(let z=0;z<4;z++)for(let x=0;x<4;x++){
    const cx=rx*4+x,cz=rz*4+z,cd=map.getChunkData(cx,cz),plan=cd.building;
    if(!plan)continue;
    const ctx={seed,cx,cz,groupKey:cd.groupKey,blockTypes:cd.blockTypes,
      surfaceHeightAt:(x,z)=>map.surfaceHeightAt(x,z),reserved:plan.reserved};
    const reserved=(x,z)=>plan.reserved[Math.floor(z/4)*15+Math.floor(x/4)];
    const props=planChunkProps(ctx);
    for(const p of props){assert.ok(!reserved(p.x,p.z),p.propKey);outdoor++;}
    for(const p of planChunkDecals(ctx))assert.ok(!reserved((p.cellX+p.ox)*DECAL_CELL,(p.cellY+p.oy)*DECAL_CELL));
    blocked+=planChunkProps({...ctx,reserved:undefined}).filter(p=>reserved(p.x,p.z)).length;
    const batch=assembleInterior(cd),bodies=batch.bodies;
    maxTriangles=Math.max(maxTriangles,(batch.solid.index.length+batch.soft.index.length)/3);
    assert.ok(batch.solid.position.every(Number.isFinite)&&batch.soft.position.every(Number.isFinite));
    assert.deepEqual(assembleInterior(cd).bodies,bodies);
    for(let i=0;i<225;i++){
      if(cd.roofMaterial?.[i]||cd.stairOrder?.[i])assert.ok(plan.reserved[i]);
      if(!cd.roofMaterial?.[i])continue;
      const tile=plan.tiles.find(t=>t.index===i);
      assert.ok(tile);
      const {kind,x,z,col,row,style}=tile;
      if(kind==='entry')entries++;
      if(kind==='hall')hall.add(col+','+row);
      if(kind==='home'){
        const id=[cx*60+x-col*4,cz*60+z-row*4].join(',');
        let home=homes.get(id);
        if(!home)homes.set(id,home={style,chunks:new Set(),tiles:[],walls:0});
        assert.equal(style,home.style);
        home.tiles.push(tile);
        home.chunks.add(cx+','+cz);
        for(const w of tile.walls){home.walls++;furniture.add(w.furnishing);}
      }
      for(const b of bodies){
        // Keep at least 1.6m clear around every possible chest centre.
        const dx=Math.abs(x-b.x)-b.width/2,dz=Math.abs(z-b.z)-b.depth/2;
        assert.ok(dx>.8||dz>.8,'blocked centre '+[kind,cx,cz,x,z,b.x,b.z]);
        if(kind==='entry'||kind==='stair'||kind==='gate')assert.ok(dx>=1.99||dz>=1.99);
      }
    }
    for(const b of bodies){
      assert.ok(b.x-b.width/2>=0&&b.z-b.depth/2>=0&&b.x+b.width/2<=60&&b.z+b.depth/2<=60);
      boxes++;
    }
    if(bodies.length){
      // Physical roof loss never opens the site to organic scatter. Digging out
      // a piece of floor removes its furniture and colliders on the same rebuild.
      const b=bodies[0],i=Math.floor(b.z/4)*15+Math.floor(b.x/4);
      const before=assembleCeiling(cd).solid.index.length;
      cd.caveCap[i]=NaN;
      assert.ok(assembleCeiling(cd).solid.index.length<before);
      assert.ok(plan.reserved[i]);
      assert.deepEqual(planChunkProps(ctx),props);
      const j=Math.floor(b.z)*60+Math.floor(b.x);
      cd.levels[j]=3;
      assert.ok(assembleInterior(cd).bodies.length<bodies.length);
      cd.levels[j]=0;
    }
  }
  assert.equal(entries,homes.size);
  for(const h of homes.values()){
    const width=new Set(h.tiles.map(t=>t.col)).size,depth=new Set(h.tiles.map(t=>t.row)).size;
    assert.equal(h.walls,2*(width+depth)-1);
    sizes.add(width+'x'+depth);
    if(h.chunks.size>1)seams++;
  }
  if(castle){assert.equal(hall.size,9);assert.equal(homes.size,4);castles++;}
  else scattered+=homes.size;
}
assert.ok(castles>=5&&scattered>=16&&outdoor>0&&blocked>0&&seams>0);
assert.equal(furniture.size,7);assert.equal(sizes.size,3);
console.log('PASS interiors',{castles,scattered,boxes,sizes:[...sizes],seams,blocked,outdoor,maxTriangles});
`;
const result=await build({stdin:{contents:source,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},
  define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));}
catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'interior-test').slice(0,1800));process.exitCode=1;}
