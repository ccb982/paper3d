// 直接挂载主游戏天空和月亮素材，独立于大世界预加载。
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
const executablePath=[process.env.BROWSER_PATH,process.env.CHROME_PATH,
  join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),
  'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].find(p=>p&&existsSync(p));
assert.ok(executablePath);
const server=await createServer({cacheDir:'node_modules/.vite-haimao-moon',
  plugins:[{name:'moon-test',configureServer(s){s.middlewares.use('/moon-test',(_req,res)=>{
    res.setHeader('content-type','text/html');res.end('<!doctype html><link rel="icon" href="data:,"><body></body>');
  });},resolveId(id){if(id==='/moon-three.js')return id;},load(id){if(id==='/moon-three.js')return "export * from 'three'";}}],
  server:{host:'127.0.0.1',port:5596,strictPort:true,hmr:false,watch:null}});
let browser;
try{
  await server.listen();browser=await puppeteer.launch({executablePath,headless:true,args:['--enable-unsafe-swiftshader']});
  const page=await browser.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.setViewport({width:640,height:360});
  await page.goto('http://127.0.0.1:5596/moon-test');
  const result=await page.evaluate(async()=>{
    const [THREE,{SunCycle},{SkyDome},{loadAssetCached},{FxRuntime,createMoonSource}]=await Promise.all([
      import('/moon-three.js'),import('/src/services/render/SunCycle.ts'),import('/src/services/render/SkyDome.ts'),
      import('/src/services/fx/AssetCache.ts'),import('/src/fx/index.ts')]);
    const scene=new THREE.Scene(),renderer=new THREE.WebGLRenderer({preserveDrawingBuffer:true});
    renderer.setSize(640,360);document.body.append(renderer.domElement);
    const sky=new SkyDome(),sun=new SunCycle(),fx=new FxRuntime({scene,renderer});
    sky.attach(scene);sky.setMoonEffectRenderer(renderer);
    const asset=await loadAssetCached('/characters/大猫哥的月亮.scene.zip',{baseFormat:'u8'});
    const pair=asset.getFramePair(0);
    if(!pair||!asset.getFtxFrame(0))throw Error('月亮素材缺少帧');
    if(asset.frames[0]?.regionEntities?.length){
      const b=createMoonSource(asset);sky.setMoonEffect(fx.attachMoon(b.source,b.backend));
    }else sky.setMoonTexture(pair.base,pair.residual);
    const camera=new THREE.PerspectiveCamera(45,640/360,.1,1000);
    const anchor=new THREE.Vector3(900,3,-400);
    camera.position.copy(anchor);
    const sample=h=>{
      sun.reset(h,0,1);
      sky.updateMoonEffect(1/60,false);sky.update(anchor,sun.current,sun.moon,sun.sky);
      camera.lookAt(anchor.clone().add(new THREE.Vector3(sun.moon.dir.x,sun.moon.dir.y,sun.moon.dir.z).multiplyScalar(300)));
      renderer.render(scene,camera);
      const gl=renderer.getContext(),p=new Uint8Array(4);
      gl.readPixels(320,180,1,1,gl.RGBA,gl.UNSIGNED_BYTE,p);
      return {hour:sun.current.hour,elevation:sun.moon.elevationDeg,visibility:sky.moonTexMat.uniforms.uVisible.value,
        pixel:Array.from(p),ready:sky.moonTexReady};
    };
    const dusk=sample(18),night=sample(20);
    sky.moonTexMesh.visible=false;sky.moonGlowMesh.visible=false;renderer.render(scene,camera);
    const gl=renderer.getContext(),patch=new Uint8Array(32*32*4);
    gl.readPixels(304,164,32,32,gl.RGBA,gl.UNSIGNED_BYTE,patch);
    sky.moonTexMesh.visible=true;sky.moonGlowMesh.visible=true;renderer.render(scene,camera);
    const moon=new Uint8Array(patch.length);gl.readPixels(304,164,32,32,gl.RGBA,gl.UNSIGNED_BYTE,moon);
    const change=moon.reduce((total,v,i)=>total+(Math.abs(v-patch[i])>4?1:0),0);
    return {dusk,night,change};
  });
  console.log(result);assert.deepEqual(errors,[]);
  assert.ok(result.dusk.ready&&result.dusk.visibility===0);
  assert.ok(result.night.ready&&result.night.visibility>.99&&result.night.elevation>10&&result.change>100);
  console.log('PASS actual sky moon material hidden at 18:00, visible at 20:00');
}finally{await browser?.close();await server.close();}
