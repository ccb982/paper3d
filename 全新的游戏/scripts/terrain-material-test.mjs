import {build} from 'esbuild';
const code=String.raw`
import assert from 'node:assert/strict';
import {inflateSync} from 'node:zlib';
import {readFileSync} from 'node:fs';
import * as THREE from 'three';
import {SURFACE_LAYERS,SURFACE_SIZE,materialFnIndex} from './src/services/map/TerrainSurfaceCatalog';
import {makeSurfaceTexture,SURFACE_LOD} from './src/services/map/TerrainSurface';
import {allTiles,TILE_FLAT_SAND} from './src/services/map/Tiles';
import {resolveTileLook} from './src/services/map/TileMaterials';
import {groupByKey} from './src/services/map/TileGroups';
import {buildTileRenderConfig} from './src/services/map/TileRenderConfig';
import {configureTerrainMaterialStorage,packTerrainMaterialTable,TerrainMaterial,WallMaterial,
        terrainAmbient,updateTerrainLighting,updateWallMaterialsLighting} from './src/services/map/TerrainMaterial';

function measure(data, layer, n) {
  const offset=layer*n*n*4;
  const r=(x,y)=>data[offset+4*((y & (n-1))*n+(x & (n-1)))]-128;
  let sum=0, squared=0, residual=0;
  for(let y=0;y<n;y++) for(let x=0;x<n;x++){
    const c=r(x,y), neighbors=(r(x-1,y)+r(x+1,y)+r(x,y-1)+r(x,y+1))/4;
    sum+=c;
    squared+=c*c;
    residual+=(c-neighbors)**2;
  }
  const mean=sum/(n*n);
  const sd=Math.sqrt(squared/(n*n)-mean**2);
  return {mean,sd,noise:Math.sqrt(residual/(n*n))/sd};
}

const raw=inflateSync(readFileSync('src/services/map/terrain-surfaces.bin'));
assert.throws(()=>makeSurfaceTexture(raw.subarray(1)),/尺寸/);
const texture=makeSurfaceTexture(raw);
assert.equal(texture.mipmaps.length,Math.log2(SURFACE_SIZE)+1);
assert.equal(texture.generateMipmaps,false);
assert.equal(texture.minFilter,THREE.LinearMipmapLinearFilter);
assert.equal(texture.image.depth,SURFACE_LAYERS.length);
const count=SURFACE_LAYERS.indexOf('chips');
let maxResidual=0,minSD=Infinity,maxSD=0;
for(const [i,{width:n,height,data}] of texture.mipmaps.entries()){
  assert.equal(n,SURFACE_SIZE>>i);
  assert.equal(n,height);
  assert.equal(data.length,4*n*n*SURFACE_LAYERS.length);
  if(n<32) continue;
  // 检查有结构的主图案。R 是相对明度。纯色没有方差，独立白噪声的残差比约为 1.118。
  for(let k=0;k<count;k++){
    const {mean,sd,noise}=measure(data,k,n);
    const name=SURFACE_LAYERS[k]+' '+n;
    assert.ok(Math.abs(mean)<3,name+' luminance drift '+mean);
    assert.ok(sd>13 && sd<75,name+' contrast '+sd);
    assert.ok(noise<1,name+' high frequency residual '+noise);
    minSD=Math.min(minSD,sd);maxSD=Math.max(maxSD,sd);maxResidual=Math.max(maxResidual,noise);
  }
}
assert.deepEqual(SURFACE_LOD.close,[8,14]);
assert.ok(SURFACE_LOD.close[1]<SURFACE_LOD.relief[0] && SURFACE_LOD.relief[1]<SURFACE_LOD.structure[0]);
const tiles=allTiles();
assert.ok(tiles.length>=19);
const cfg=buildTileRenderConfig({blockTypes:new Uint8Array(225)});
const packed=packTerrainMaterialTable(cfg);
for(const tile of tiles){
  const {mat}=resolveTileLook(tile), id=tile.id, p=id*16, t=id*36;
  assert.ok(mat,tile.key);
  assert.ok(cfg.fn[id]>=0,tile.key);
  assert.equal(cfg.fn[id],materialFnIndex(mat.fnId));
  assert.equal(packed[t+32],cfg.fn[id]);
  const slots=cfg.params.slice(p,p+16);
  assert.ok(slots.every(Number.isFinite),tile.key);
  assert.deepEqual(packed.slice(t+16,t+32),slots);
  assert.ok(slots[8]>0 && slots[9]>=count && slots[9]<SURFACE_LAYERS.length && slots[10]>0,tile.key);
}
assert.deepEqual(cfg.params.slice(TILE_FLAT_SAND.id*16+14,TILE_FLAT_SAND.id*16+16),Float32Array.of(.85,.55));
for(const key of ['overgrown','crystal'])assert.ok(Math.abs(groupByKey(key).palette.hueShift)<.035,key);

const day=terrainAmbient(1).clone(),night=terrainAmbient(0).clone();
assert.ok(day.r>night.r && night.b>night.r && night.r>.04);
assert.ok(night.clone().lerp(day,.5).equals(terrainAmbient(.5)));
const map=new THREE.Texture();
for(const [mobile,budget,table] of [[true,1024,true],[false,224,true],[false,1024,false]]){
  configureTerrainMaterialStorage(budget,mobile);
  const top=new TerrainMaterial(map,map,map,cfg,true),wall=new WallMaterial(map,map,cfg,true);
  assert.equal(!!top.uniforms.uMatTable,table);
  if(table)assert.equal(top.uniforms.uMatTable.value,wall.uniforms.uMatTable.value);
  else assert.deepEqual(top.uniforms.uMatParams.value,cfg.params);
  assert.equal(top.uniforms.uSurfaces,wall.uniforms.uSurfaces);
  for(const daylight of [0,.5,1]){
    const sun={dir:{x:0,y:1,z:0},color:0xffffff,daylight,intensityScale:1};
    updateTerrainLighting(sun); updateWallMaterialsLighting(sun);
    for(const m of [top,wall]) assert.ok(m.uniforms.uAmbientColor.value.equals(terrainAmbient(daylight)));
  }
  top.dispose(); wall.dispose();
}
map.dispose();cfg.tileIds.dispose();texture.dispose();
console.log('PASS',tiles.length,'tiles',SURFACE_LAYERS.length,'layers',texture.mipmaps.length,'mips',
            {minSD,maxSD,maxResidual},'mobile + desktop + constrained GPU, daylight');
`;
const result=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));}catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'terrain-material').slice(0,1800));process.exitCode=1;}
