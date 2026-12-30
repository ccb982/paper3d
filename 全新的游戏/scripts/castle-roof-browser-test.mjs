import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {mkdirSync} from 'node:fs';
const server=await createServer({cacheDir:'node_modules/.vite-castle-material-qa',server:{host:'127.0.0.1',port:5485,strictPort:true,hmr:false,watch:null},plugins:[{name:'castle-material-qa',configureServer(s){s.middlewares.use('/castle-material',(_,res)=>{res.setHeader('Content-Type','text/html');res.end('<body style="margin:0"></body>');});}}]});
let browser;try{
 await server.listen();mkdirSync('.dbg',{recursive:true});
 browser=await puppeteer.launch({executablePath:process.env.BROWSER_PATH,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],protocolTimeout:180000});
 for(const mobile of [false,true]){
  const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'&&/shader|webgl|invalid/i.test(m.text()))errors.push(m.text().slice(0,1500));});
  await page.setViewport({width:800,height:500,hasTouch:mobile});
  await page.goto('http://127.0.0.1:5485/castle-material?touch='+Number(mobile));
  const out=await page.evaluate(async(mobile)=>{
   const T=await import('/node_modules/three/build/three.module.js');
   const {TerrainMaterial,configureTerrainMaterialStorage}=await import('/src/services/map/TerrainMaterial.ts');
   const {buildTileRenderConfig}=await import('/src/services/map/TileRenderConfig.ts');
   const {buildCaveCaps}=await import('/src/services/map/decor/CaveCap.ts');
   const {prepareTerrainSurfaces}=await import('/src/services/map/TerrainSurface.ts');
   const {landformForChunk}=await import('/src/services/map/WorldLandforms.ts');
   const {generateChunk}=await import('/src/services/map/ChunkGenerator.ts');
   const {TILE_CASTLE_BRICK}=await import('/src/services/map/Tiles.ts');
   const renderer=new T.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});renderer.setSize(800,500);document.body.append(renderer.domElement);
   configureTerrainMaterialStorage(renderer.capabilities.maxFragmentUniforms,mobile);
   await prepareTerrainSurfaces();
   let d,cx,cz,index;
   const seed=745;
   for(let i=-20;i<20&&!d;i++){
     const r=landformForChunk(seed,i*4,-4,15);if(r?.kind!=='ruins')continue;
     for(let z=-4;z<0&&!d;z++)for(let x=i*4;x<i*4+4&&!d;x++){
       const c=generateChunk(seed,x,z),k=c.roofMaterial?.findIndex((m,b)=>m===24&&c.caveCap[b]===6);
       if(k>=0){d=c;cx=x;cz=z;index=k;}
     }
   }
   if(!d)throw Error('no castle house cap');
   const tex=new T.DataTexture(new Uint8Array([255,255,255,255]),1,1);tex.needsUpdate=true;
   const mat=new TerrainMaterial(tex,tex,tex,buildTileRenderConfig(d),true);
   const cap=buildCaveCaps(cx,cz,seed,d.caveCap,mat,d.caveCeil,d.roofMaterial);
   const scene=new T.Scene();scene.background=new T.Color(0x88a3b6);scene.fog=new T.Fog(0x88a3b6,80,190);scene.add(cap.mesh);
   const camera=new T.PerspectiveCamera(60,800/500,.05,250);
   const x=(index%15)*4+2,z=Math.floor(index/15)*4+2;
   camera.position.set(x+4,9,z+6);camera.lookAt(x,6,z);camera.updateMatrixWorld();
   renderer.render(scene,camera);const err=renderer.getContext().getError(),calls=renderer.info.render.calls;
   const pixels=renderer.getContext();const sample=new Uint8Array(4);pixels.readPixels(400,250,1,1,pixels.RGBA,pixels.UNSIGNED_BYTE,sample);
   return {err,calls,vertexCount:cap.mesh.geometry.attributes.position.count,ids:[...new Set(cap.mesh.geometry.attributes.aRoofMaterial.array)],sample:[...sample]};
  },mobile);
  console.log(mobile?'mobile':'desktop',out);
  assert.equal(out.err,0);assert.ok(out.calls>0&&out.vertexCount>100&&out.ids.every(x=>x===24));assert.deepEqual(errors,[]);
  await page.screenshot({path:'.dbg/castle-roof-material-'+Number(mobile)+'.png'});await page.close();
 }
 console.log('PASS real masonry roof shader & material table, desktop and mobile');
}finally{await browser?.close();await server.close();}
