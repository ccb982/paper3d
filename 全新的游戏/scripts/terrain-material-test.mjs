import {build} from 'esbuild';
const code=String.raw`
import assert from 'node:assert/strict';
import {inflateSync} from 'node:zlib';
import {readFileSync} from 'node:fs';
import * as THREE from 'three';
import {SURFACE_LAYERS,BASE_SURFACES,REGIONAL_SURFACES,regionalLayerIndex,SURFACE_SIZE,materialFnIndex} from './src/services/map/TerrainSurfaceCatalog';
import {makeSurfaceTexture,SURFACE_LOD,TERRAIN_SURFACE_GLSL} from './src/services/map/TerrainSurface';
import {allTiles,TILE_FLAT_SAND} from './src/services/map/Tiles';
import {resolveTileLook} from './src/services/map/TileMaterials';
import {groupByKey} from './src/services/map/TileGroups';
import {buildTileRenderConfig} from './src/services/map/TileRenderConfig';
import {configureTerrainMaterialStorage,packTerrainMaterialTable,TerrainMaterial,WallMaterial,
        terrainAmbient,updateTerrainLighting,updateWallMaterialsLighting} from './src/services/map/TerrainMaterial';

function measure(data, layer, n) {
  const offset=layer*n*n*2;
  const r=(x,y)=>data[offset+2*((y & (n-1))*n+(x & (n-1)))]-128;
  let sum=0, squared=0, residual=0, quiet=0;
  for(let y=0;y<n;y++) for(let x=0;x<n;x++){
    const c=r(x,y), neighbors=(r(x-1,y)+r(x+1,y)+r(x,y-1)+r(x,y+1))/4;
    sum+=c;
    if(Math.abs(c)<=24)quiet++;
    squared+=c*c;
    residual+=(c-neighbors)**2;
  }
  const mean=sum/(n*n);
  const sd=Math.sqrt(squared/(n*n)-mean**2);
  return {mean,sd,quiet:quiet/(n*n),noise:Math.sqrt(residual/(n*n))/sd};
}

const raw=inflateSync(readFileSync('src/services/map/terrain-surfaces.bin'));
assert.throws(()=>makeSurfaceTexture(raw.subarray(1)),/尺寸/);
const texture=makeSurfaceTexture(raw);
assert.equal(texture.format,THREE.RGFormat);
assert.equal(texture.image.data.byteLength,SURFACE_SIZE*SURFACE_SIZE*SURFACE_LAYERS.length*2);
assert.equal(texture.generateMipmaps,true);
assert.equal((TERRAIN_SURFACE_GLSL.match(/textureGrad\(uSurfaces/g)||[]).length,1);
assert.ok(TERRAIN_SURFACE_GLSL.includes('analyticHeightGradient'));
assert.ok(!TERRAIN_SURFACE_GLSL.includes('a.ba'));
assert.equal(texture.minFilter,THREE.LinearMipmapLinearFilter);
assert.equal(texture.image.depth,SURFACE_LAYERS.length);
const count=SURFACE_LAYERS.length;
assert.equal(BASE_SURFACES.length,14);
assert.equal(REGIONAL_SURFACES.length,13);
assert.equal(count,27);
for(const name of REGIONAL_SURFACES){
  assert.equal(materialFnIndex(name),-1);
  assert.equal(SURFACE_LAYERS[regionalLayerIndex(name)],name);
}
// Independent area-average reference verifies the RG data remain well behaved at every mip.
const mips=[{width:SURFACE_SIZE,height:SURFACE_SIZE,data:raw}];
for(let n=SURFACE_SIZE/2;n>=1;n/=2){const last=mips.at(-1).data, data=new Uint8Array(n*n*count*2);for(let l=0;l<count;l++)for(let y=0;y<n;y++)for(let x=0;x<n;x++)for(let c=0;c<2;c++){const j=l*4*n*n*2+(y*4*n+x*2)*2+c;data[(l*n*n+y*n+x)*2+c]=Math.round((last[j]+last[j+2]+last[j+4*n]+last[j+4*n+2])/4);}mips.push({width:n,height:n,data});}
let maxResidual=0,minSD=Infinity,maxSD=0,minQuiet=1;
for(const [i,{width:n,height,data}] of mips.entries()){
  assert.equal(n,SURFACE_SIZE>>i);
  assert.equal(n,height);
  assert.equal(data.length,2*n*n*SURFACE_LAYERS.length);
  if(n<32) continue;
  // 平静底色必须占绝大多数，局部结构不能被抹平。R 是相对明度。
  for(let k=0;k<count;k++){
    const {mean,sd,noise,quiet}=measure(data,k,n);
    const name=SURFACE_LAYERS[k]+' '+n;
    assert.ok(Math.abs(mean)<3,name+' luminance drift '+mean);
    assert.ok(sd>3 && sd<24,name+' contrast '+sd);
    assert.ok(quiet>.74,name+' quiet coverage '+quiet);
    if(i>0)assert.ok(sd<=measure(mips[i-1].data,k,n*2).sd+.12,name+' mip contrast must not be boosted');
    minQuiet=Math.min(minQuiet,quiet);
    assert.ok(noise<.65,name+' high frequency residual '+noise);
    minSD=Math.min(minSD,sd);maxSD=Math.max(maxSD,sd);maxResidual=Math.max(maxResidual,noise);
  }
}
// The runtime bevels must coincide with the mortar and plank edges baked in the base layer.
for(const [name,rows] of [['brick',4],['cement',2],['wood',16]]){
  const n=SURFACE_SIZE, h=n/rows, off=SURFACE_LAYERS.indexOf(name)*n*n*2;
  const red=(x,y)=>raw[off+2*(x+y*n)];
  for(let row=0;row<rows;row++){
    const y=row*h;
    let seam=0;
    for(let x=0;x<n;x++)seam+=red(x,y+h/2)-red(x,y);
    assert.ok(seam/n>6,name+' horizontal joint '+row);
    if(name==='wood')continue;
    const joint=(name==='brick' && row%2)?n/4:0;
    let end=0;
    for(let dy=0;dy<h;dy++)end+=red(joint+n/4,y+dy)-red(joint,y+dy);
    assert.ok(end/h>12,name+' end joint '+row);
  }
}
// Preserve intentional wet and glowing masks independently of albedo.
const maskStats=(name)=>{
  const k=SURFACE_LAYERS.indexOf(name),n=SURFACE_SIZE,off=k*n*n*2;
  const values=raw.subarray(off,off+n*n*2).filter((v,i)=>i%2===1);
  return {low:values.reduce((a,b)=>Math.min(a,b),255),high:values.reduce((a,b)=>Math.max(a,b),0)};
};
assert.ok(maskStats('mud').high>210&&maskStats('mud').low<130);
assert.ok(maskStats('ice').high>180&&maskStats('ice').low<160);
assert.ok(maskStats('pit').high>165);
assert.ok(readFileSync('src/services/map/terrain-surfaces.bin').length<600_000);
assert.ok(SURFACE_LOD.relief[1]<SURFACE_LOD.structure[0]);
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
  assert.ok(slots[8]>0 && slots[9]>=2 && slots[9]<=12 && slots[10]>0,tile.key);
}
// Hazard/guide artwork does not enable a 4m ground-tile outline.
assert.equal(TILE_FLAT_SAND.visual.borderLine,false);
assert.equal(cfg.surface[TILE_FLAT_SAND.id*4+3],0);
assert.ok(cfg.surface[16*4+3]>0); // retain faint tile boundaries on paving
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
console.log('PASS',tiles.length,'tiles',SURFACE_LAYERS.length,'layers',mips.length,'mips',
            {minSD,maxSD,maxResidual,minQuiet},'mobile + desktop + constrained GPU, daylight');
`;
const result=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));}catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'terrain-material').slice(0,1800));process.exitCode=1;}
