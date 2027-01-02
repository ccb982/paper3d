import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import puppeteer from 'puppeteer-core';
import {createServer} from 'vite';
const executablePath=[process.env.BROWSER_PATH,process.env.CHROME_PATH,join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(executablePath);
const server=await createServer({cacheDir:'node_modules/.vite-player-dye-recovery',plugins:[{name:'player-dye-test',configureServer(s){s.middlewares.use('/player-dye-test',(_req,res)=>{res.setHeader('content-type','text/html');res.end('<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,">');});},resolveId(id){if(id==='/test-three.js')return id;},load(id){if(id==='/test-three.js')return "export * from 'three'";}}],server:{open:false,host:'127.0.0.1',port:5601,strictPort:true,hmr:false,watch:null}});
let browser;
try {
 await server.listen();browser=await puppeteer.launch({executablePath,headless:true,protocolTimeout:240000,args:['--enable-unsafe-swiftshader','--use-angle=swiftshader','--no-sandbox']});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});await page.goto('http://127.0.0.1:5601/player-dye-test');
 const result=await page.evaluate(async()=>{
  const [THREE,{CharacterFxManager:Fx},{CharacterHitDye},{FtxAsset},{setSimNow,simNow,simNowMs,advanceSimClock}]=await Promise.all([import('/test-three.js'),import('/src/services/fx/CharacterFxManager.ts'),import('/src/services/fx/CharacterHitDye.ts'),import('/src/vendor/player/FtxAsset.ts'),import('/src/services/SimClock.ts')]);
  const asset=await FtxAsset.load('/characters/protagonist/\u7ef4\u7ef4\u7f8e.ftx3.gz',{baseFormat:'u8'});
  const renderer=new THREE.WebGLRenderer({antialias:false});renderer.info.autoReset=false;Fx.init(new THREE.Scene(),renderer);
  const source={source:asset,state:{frameIndex:0}},dye=new CharacterHitDye();dye.idleFadeSeconds=60;dye.bypassQuota=true;
  const update=(dt)=>{advanceSimClock(dt);dye.update(dt)};
  setSimNow(0);dye.spawn(source,0,{x:.5,y:.44});for(let i=0;i<67;i++)update(1/30);
  const initial=dye.getFluidMix(),cached=dye.getCompositeTexture(),calls=renderer.info.render.calls;
  setSimNow(30);dye.update(0);const half=dye.getFluidMix();
  for(let i=0;i<30;i++)update(0);const paused=dye.getFluidMix(),sameTexture=cached===dye.getCompositeTexture(),idleCalls=renderer.info.render.calls-calls;
  dye.spawn(source,0,{x:.4,y:.50});const rehitMix=dye.getFluidMix();for(let i=0;i<67;i++)update(1/30);
  const afterRehit=dye.getFluidMix();setSimNow(89.9);dye.update(0);const beforeExpiry=dye.getFluidMix();const stillExists=!!dye.getCompositeTexture();
  setSimNow(90);dye.update(0);const expired=!dye.getCompositeTexture()&&dye.getFluidMix()===0;
  const enemy=new CharacterHitDye();enemy.duration=.1;enemy.spawn(source,0,{x:.5,y:.44});for(let i=0;i<4;i++){advanceSimClock(1/30);enemy.update(1/30)};
  const enemyTexture=enemy.getCompositeTexture();advanceSimClock(120);enemy.update(0);const enemyRetained=!!enemyTexture&&enemyTexture===enemy.getCompositeTexture()&&enemy.getFluidMix()===1;enemy.dispose();
  return {initial,half,paused,sameTexture,idleCalls,rehitMix,afterRehit,beforeExpiry,stillExists,expired,enemyRetained,now:simNow(),nowMs:simNowMs()};
 });
 console.log(JSON.stringify(result));assert.deepEqual(errors,[]);assert.ok(result.initial>.99);assert.ok(result.half>.45&&result.half<.55);assert.equal(result.paused,result.half);assert.equal(result.idleCalls,0);assert.equal(result.rehitMix,result.half);assert.ok(result.afterRehit>.99);assert.ok(result.sameTexture&&result.stillExists&&result.expired&&result.enemyRetained);assert.ok(result.beforeExpiry>0&&result.beforeExpiry<.01);assert.equal(result.nowMs,result.now*1000);console.log('PASS player blood fades on simulation clock, paused time does not advance, new hit restarts 60 seconds, enemy cache unchanged.');
}finally{await browser?.close();await server.close()}
