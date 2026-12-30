import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync,readdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
const cache=join(homedir(),'.cache','puppeteer','chrome');
const cached=existsSync(cache)?readdirSync(cache).map(dir=>join(cache,dir,'chrome-win64','chrome.exe')):[];
const path=[process.env.BROWSER_PATH,...cached,'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(path);
const server=await createServer({cacheDir:'node_modules/.vite-scorch-qa',server:{host:'127.0.0.1',port:5476,strictPort:true,open:false,hmr:false,watch:null},plugins:[{name:'scorch-qa',configureServer(s){s.middlewares.use('/scorch-qa',(_req,res)=>{res.setHeader('Content-Type','text/html');res.end('<link rel="icon" href="data:,"><body style="margin:0"></body>');});}}]});
let browser;
try{
 await server.listen();
 browser=await puppeteer.launch({executablePath:path,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],protocolTimeout:180000});
 for(const mobile of [false,true]){
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'&&/shader|webgl|invalid|exception/i.test(m.text()))errors.push(m.text());});
 await page.setViewport({width:800,height:450,hasTouch:mobile});
 await page.goto('http://127.0.0.1:5476/scorch-qa?touch='+Number(mobile));
 const out=await page.evaluate(async()=>{
  const T=await import('/node_modules/three/build/three.module.js');
  const {MOBILE_RUNTIME,TERRAIN_RAW_POSITIONS}=await import('/src/platform/RuntimeBudget.ts');
  const {TerrainMaterial,WallMaterial,configureTerrainMaterialStorage}=await import('/src/services/map/TerrainMaterial.ts');
  const {POS_XZ_OFF,POS_XZ_SPAN,POS_Y_OFF,POS_Y_SPAN}=await import('/src/services/map/FaceBuild.ts');
  const {prepareTerrainSurfaces}=await import('/src/services/map/TerrainSurface.ts');
  const {buildTileRenderConfig}=await import('/src/services/map/TileRenderConfig.ts');
  const {tileById}=await import('/src/services/map/Tiles.ts');
  const {SpellWallPool}=await import('/src/services/fx/SpellWallPool.ts');
  const {SceneFirePool}=await import('/src/services/fx/SceneFirePool.ts');
  const {buildVisibility}=await import('/src/services/visibility.ts');
  const {scorchUniforms,SCORCH_LIFETIME}=await import('/src/services/render/GroundScorch.ts');
  const {updateImpactLights}=await import('/src/services/render/MeteorLighting.ts');
  const renderer=new T.WebGLRenderer({antialias:false,preserveDrawingBuffer:true});
  renderer.setSize(480,280);document.body.append(renderer.domElement);
  configureTerrainMaterialStorage(renderer.capabilities.maxFragmentUniforms,MOBILE_RUNTIME);
  await prepareTerrainSurfaces();
  const tex=(bytes)=>{const t=new T.DataTexture(new Uint8Array(bytes),1,1);t.needsUpdate=true;return t};
  const white=tex([255,255,255,255]),light=tex([188,235,224,255]);
  const cfg=buildTileRenderConfig({blockTypes:new Uint8Array(225).fill(0)},undefined,tileById);
  const mk=(wall)=>{const geo=new T.PlaneGeometry(60,60);if(!wall)geo.rotateX(-Math.PI/2);
   if(!TERRAIN_RAW_POSITIONS){const p=geo.getAttribute('position');for(let i=0;i<p.count;i++)p.setXYZ(i,(p.getX(i)-POS_XZ_OFF)/POS_XZ_SPAN,(p.getY(i)-POS_Y_OFF)/POS_Y_SPAN,(p.getZ(i)-POS_XZ_OFF)/POS_XZ_SPAN);}
   const u=geo.getAttribute('uv');for(let i=0;i<u.count;i++)u.setY(i,1-u.getY(i));
   const m=wall?new WallMaterial(white,light,cfg):new TerrainMaterial(white,light,white,cfg);
   const mesh=new T.Mesh(geo,m);mesh.frustumCulled=false;mesh.position.set(30,0,30);const scene=new T.Scene();scene.add(mesh);return {scene,mesh};
  };
  const top=mk(false),side=mk(true),cam=new T.OrthographicCamera(-12,12,7,-7,.01,160);
  const target=new T.WebGLRenderTarget(480,280);
  const aim=(height=0,wall=false)=>{cam.up.set(0,wall?1:0,wall?0:-1);cam.position.set(30,wall?height:height+25,wall?55:30);cam.lookAt(30,height,30);cam.updateProjectionMatrix();cam.updateMatrixWorld(true);};
  const pixels=(scene)=>{const out=new Uint8Array(480*280*4);renderer.setRenderTarget(target);renderer.render(scene,cam);renderer.readRenderTargetPixels(target,0,0,480,280,out);renderer.setRenderTarget(null);return out};
  const diff=(a,b,x,z)=>{let d=0,n=0;const X=Math.round(240+x*20),Y=Math.round(140-z*20);for(let j=-6;j<=6;j++)for(let i=-6;i<=6;i++){const k=((Y+j)*480+X+i)*4;for(let q=0;q<3;q++){d+=Math.abs(a[k+q]-b[k+q]);n++}}return d/n};
  const w=new SpellWallPool(),regular=new SceneFirePool();
  aim();const base=pixels(top.scene);top.mesh.position.y=6;aim(6);const upperBase=pixels(top.scene);top.mesh.position.y=0;aim();
  w.spawn(30,30,0,()=>0);w.advance(.8,regular);w.present(null,buildVisibility(cam));
  const hot=pixels(top.scene);
  top.mesh.position.y=6;aim(6);const upper=pixels(top.scene);top.mesh.position.y=0;aim();
  w.advance(60,regular);w.present(null,buildVisibility(cam));const coal=pixels(top.scene);
  // Both actual material programs use exactly the same uniforms.
  aim(0,true);pixels(side.scene);aim();
  updateImpactLights({age:5,strikes:[{x:24,y:0,z:34,radius:1.4,at:0}]},buildVisibility(cam));
  const meteor=pixels(top.scene);updateImpactLights(undefined,buildVisibility(cam));
  const independentCount=scorchUniforms.uScorchCount.value;
  w.advance(SCORCH_LIFETIME,regular);w.present(null,buildVisibility(cam));const expired=pixels(top.scene);
  const result={mobile:MOBILE_RUNTIME,hot:diff(base,hot,0,1.5),coal:diff(base,coal,0,1.5),outside:diff(base,hot,10,5),upper:diff(upperBase,upper,0,1.5),meteor:diff(coal,meteor,-6,4),expiry:diff(base,expired,0,1.5),independentCount,uniformsShared:top.mesh.material.uniforms.uScorchCount===side.mesh.material.uniforms.uScorchCount,glError:renderer.getContext().getError()};
  return result;
 });
 console.log(out);assert.equal(out.mobile,mobile);assert.ok(out.hot>8&&out.coal>8);assert.ok(out.outside<1&&out.upper<1&&out.expiry<1);assert.ok(out.meteor>8);assert.equal(out.independentCount,1);assert.equal(out.uniformsShared,true);assert.equal(out.glError,0);assert.deepEqual(errors,[]);await page.close();
 }
 console.log('PASS production terrain and wall WebGL desktop/mobile: hot and cooling footprints, unrelated strata, meteor compatibility, expiry');
}finally{await browser?.close();await server.close();}
