import assert from 'node:assert/strict';
import {existsSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import puppeteer from 'puppeteer-core';
import {createServer} from 'vite';
const executablePath=[process.env.BROWSER_PATH,process.env.CHROME_PATH,join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(executablePath);
const label=process.argv.includes('--before')?'before':'after';
const server=await createServer({cacheDir:'node_modules/.vite-character-fx-visual',plugins:[{name:'character-fx-visual',configureServer(s){s.middlewares.use('/character-fx-visual',(_req,res)=>{res.setHeader('content-type','text/html');res.end('<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><style>body{margin:0;background:#25292d;color:#e8e8e8;font:14px sans-serif}h3{margin:8px;text-align:center}section{display:grid;grid-template-columns:46px 1fr;align-items:center}canvas{display:block}</style><body></body>');});},resolveId(id){if(id==='/test-three.js')return id;},load(id){if(id==='/test-three.js')return "export * from 'three'";}}],server:{open:false,host:'127.0.0.1',port:5600,strictPort:true,hmr:false,watch:null}});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath,headless:true,protocolTimeout:240000,args:['--disable-breakpad','--enable-unsafe-swiftshader','--use-angle=swiftshader','--disable-background-timer-throttling','--no-sandbox']});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
 await page.setViewport({width:780,height:1080});
 await page.goto('http://127.0.0.1:5600/character-fx-visual');
 const detail=await page.evaluate(async()=>{
  const [THREE,{CharacterFxManager:Fx},{CharacterHitDye},{DeathAnimEffect},{DeathClipJob},{FtxAsset},{FTXQuad}]=await Promise.all([
    import('/test-three.js'),import('/src/services/fx/CharacterFxManager.ts'),import('/src/services/fx/CharacterHitDye.ts'),import('/src/services/fx/DeathAnimEffect.ts'),import('/src/services/fx/DeathClip.ts'),import('/src/vendor/player/FtxAsset.ts'),import('/src/services/render/FTXQuad.ts')]);
  let seed=42;Math.random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  const asset=await FtxAsset.load('/characters/enemies/整合运动人员，杂兵.ftx3.gz',{baseFormat:'u8'});
  const renderer=new THREE.WebGLRenderer({antialias:false,preserveDrawingBuffer:true});renderer.setSize(720,190);renderer.info.autoReset=false;
  const camera=new THREE.OrthographicCamera(-4.7,4.7,1.25,-1.25,.1,100);camera.position.set(0,1.05,7);camera.lookAt(0,1.05,0);camera.updateMatrixWorld(true);
  const scene=new THREE.Scene();scene.background=new THREE.Color('#9ca6ab');
  Fx.init(scene,renderer);
  const opts={worldSize:2,explodeStrength:-26400,explodeRadius:.55,explodeDuration:.3,pushForce:35,impulseMin:36,impulseMax:90};
  const startBake=renderer.info.render.calls,job=DeathClipJob.tryCreate(renderer,asset,0,opts,{fps:30,frames:60,maxSize:128});if(!job)throw Error('no death bake');
  while(!job.step(1)){} const clip=job.finish();if(!clip)throw Error('empty death clip');
  const bakeCalls=renderer.info.render.calls-startBake;
  const q=new FTXQuad(scene,asset);q.setScaleKeepAspect(1.62);q.setPosition(-3,0,0);q.setBillboard(camera);q.setFluidClipToBase(true,true);
  const dye=new CharacterHitDye();dye.spawn({source:asset,state:{frameIndex:0}},0,{x:.55,y:.48});
  const live=new DeathAnimEffect(scene,asset,0,renderer,opts);live.play(0,0,0);
  const baked=new DeathAnimEffect(scene,asset,0,renderer,opts,clip);baked.play(3,0,0);
  const budgets={hitCalls:0,liveCalls:0,bakedCalls:0,bakeCalls,hitBytes:dye.effect.estimatedBytes,deathBytes:live.fluidBytes,clipBytes:clip.textures.length*clip.width*clip.height*4,clipFrames:clip.frameCount,clipWidth:clip.width,clipHeight:clip.height,pressureHit:dye.effect.solver.config.pressureIterations,pressureDeath:live.fluid.solver.config.pressureIterations};
  const header=document.createElement('h3');header.textContent='受击流血  |  实时死亡流体  |  预烘焙死亡黑烟';document.body.append(header);
  const snapshots=[3,9,20,34,46],metrics=[];let wrappedLive=false,wrappedBaked=false,leakedPixels=0,missingPixels=0;
  for(let frame=1;frame<=49;frame++){
   let before=renderer.info.render.calls;dye.update(1/30);budgets.hitCalls+=renderer.info.render.calls-before;
   before=renderer.info.render.calls;if(!wrappedLive){wrappedLive=live.update(1/30,camera);if(wrappedLive)live.sleep();}budgets.liveCalls+=renderer.info.render.calls-before;
   before=renderer.info.render.calls;if(!wrappedBaked){wrappedBaked=baked.update(1/30,camera);if(wrappedBaked)baked.sleep();}budgets.bakedCalls+=renderer.info.render.calls-before;
   q.render({frameIndex:0},dye.getCompositeTexture(),dye.getFluidMix());
   if(snapshots.includes(frame)){
    renderer.render(scene,camera);
    const row=document.createElement('section'),time=document.createElement('span');time.textContent=(frame/30).toFixed(2)+'s';
    const canvas=document.createElement('canvas');canvas.width=720;canvas.height=190;canvas.getContext('2d').drawImage(renderer.domElement,0,0);row.append(time,canvas);document.body.append(row);
    const data=canvas.getContext('2d').getImageData(0,0,720,190).data;let red=0,darkLive=0,darkBaked=0;
    for(let y=0;y<190;y++)for(let x=0;x<720;x++){const i=(y*720+x)*4,r=data[i],g=data[i+1],b=data[i+2];if(x<240&&r>g*1.4&&r>b*1.25)red++;if(x>=240&&x<480&&r<110&&g<115&&b<120)darkLive++;if(x>=480&&r<110&&g<115&&b<120)darkBaked++;}
    metrics.push({frame,red,darkLive,darkBaked,mix:dye.getFluidMix()});
    // Compare to the same original FTX silhouette, including all holes.
    q.render({frameIndex:0},null,0);renderer.render(scene,camera);
    const plain=document.createElement('canvas');plain.width=720;plain.height=190;const ctx=plain.getContext('2d');ctx.drawImage(renderer.domElement,0,0);
    const base=ctx.getImageData(0,0,720,190).data;
    for(let y=0;y<190;y++)for(let x=0;x<240;x++){
     const i=(y*720+x)*4;const plainBg=base[i]===base[0]&&base[i+1]===base[1]&&base[i+2]===base[2];const dyedBg=data[i]===data[0]&&data[i+1]===data[1]&&data[i+2]===data[2];
     if(plainBg&&!dyedBg)leakedPixels++;if(!plainBg&&dyedBg)missingPixels++;
    }
    q.render({frameIndex:0},dye.getCompositeTexture(),dye.getFluidMix());
   }
  }
  const priorMix=dye.getFluidMix();dye.spawn({source:asset,state:{frameIndex:0}},0,{x:.42,y:.46});const repeatedMix=dye.getFluidMix();
  // Let the effect settle and transfer the already allocated color RT to the character cache.
  for(let i=0;i<67;i++)dye.update(1/30);
  if(dye.effect || !dye.cached)throw Error('solver was not released after settle');
  const cached=dye.cached,cacheTexture=dye.getCompositeTexture(),cacheBytes=cached.width*cached.height*4;
  const count=renderer.info.render.calls;
  for(let i=0;i<90;i++)dye.update(1/30);
  const idleCalls=renderer.info.render.calls-count;
  if(cacheTexture!==dye.getCompositeTexture()||dye.getFluidMix()!==1)throw Error('near blood disappeared');
  const sample=new Uint8Array(cacheBytes);renderer.readRenderTargetPixels(cached,0,0,cached.width,cached.height,sample);
  if(!sample.some((v,i)=>i%4===3&&v<210))throw Error('frozen cache contains no blood');
  // A different animation frame still uses its own cutout, not the frame at the time of injury.
  const animated=await FtxAsset.load('/characters/protagonist/维维美.ftx3.gz',{baseFormat:'u8'});
  const alternate=animated.getFramePair(1)?1:0;
  if(!alternate)throw Error('expected a real multi-frame protagonist FTX');
  const animatedQuad=new FTXQuad(scene,animated);animatedQuad.setScaleKeepAspect(1.62);animatedQuad.setPosition(-3,0,0);animatedQuad.setBillboard(camera);animatedQuad.setFluidClipToBase(true,true);
  q.mesh.visible=false;
  const getCanvas=()=>{renderer.render(scene,camera);const c=document.createElement('canvas');c.width=720;c.height=190;const x=c.getContext('2d');x.drawImage(renderer.domElement,0,0);return x.getImageData(0,0,720,190).data;};
  animatedQuad.render({frameIndex:alternate},cacheTexture,1);const dyed=getCanvas();
  animatedQuad.render({frameIndex:alternate},null,0);const plain=getCanvas();let switchedLeak=0,switchedMissing=0;
  for(let y=0;y<190;y++)for(let x=0;x<240;x++){const i=(y*720+x)*4;const a=plain[i]===plain[0]&&plain[i+1]===plain[1]&&plain[i+2]===plain[2],b=dyed[i]===dyed[0]&&dyed[i+1]===dyed[1]&&dyed[i+2]===dyed[2];if(a&&!b)switchedLeak++;if(!a&&b)switchedMissing++;}
  // New hits re-seed the previous stain using a single GPU copy, with no CPU readback in production.
  dye.spawn({source:asset,state:{frameIndex:0}},0,{x:.25,y:.30});
  if(!dye.effect||dye.cached||dye.getFluidMix()!==1)throw Error('cache was not resumed');
  const restored=dye.effect.solver.colorGrid.readTarget,copy=new Uint8Array(cacheBytes);renderer.readRenderTargetPixels(restored,0,0,restored.width,restored.height,copy);
  let restoreDiff=0;for(let i=0;i<sample.length;i++)if(sample[i]!==copy[i])restoreDiff++;
  dye.setViewLod(1);const lodClearedActive=!dye.effect&&!dye.cached&&!dye.getCompositeTexture();
  dye.spawn({source:asset,state:{frameIndex:0}},0,{x:.55,y:.48});for(let i=0;i<67;i++)dye.update(1/30);
  let disposed=false;dye.cached.addEventListener('dispose',()=>{disposed=true});dye.setViewLod(1);
  const lodClearedCache=disposed&&!dye.cached&&!dye.getCompositeTexture();
  dye.setViewLod(0);const didNotRegrow=!dye.getCompositeTexture();
  return {budgets,metrics,leakedPixels,missingPixels,priorMix,repeatedMix,cacheBytes,idleCalls,alternate,switchedLeak,switchedMissing,restoreDiff,lodClearedActive,lodClearedCache,didNotRegrow};
 });
 mkdirSync('.tmp',{recursive:true});writeFileSync('.tmp/character-fx-'+label+'.json',JSON.stringify(detail,null,2));await page.screenshot({path:'.tmp/character-fx-'+label+'.png',fullPage:true});
 console.log(label,JSON.stringify(detail));assert.deepEqual(errors,[]);assert.equal(detail.budgets.bakedCalls,0);assert.equal(detail.leakedPixels,0,"dye escaped original alpha silhouette");assert.equal(detail.missingPixels,0,"dye punched holes in original silhouette");assert.equal(detail.repeatedMix,detail.priorMix,"repeat hit flickered");assert.equal(detail.idleCalls,0);assert.equal(detail.switchedLeak,0);assert.equal(detail.switchedMissing,0);assert.equal(detail.restoreDiff,0);assert.ok(detail.lodClearedActive&&detail.lodClearedCache&&detail.didNotRegrow);assert.ok(detail.cacheBytes<detail.budgets.hitBytes/5);assert.ok(detail.metrics.some(m=>m.red>0)&&detail.metrics.some(m=>m.darkBaked>0));
 if(label==='after'&&existsSync('.tmp/character-fx-before.json')){
   const before=JSON.parse(readFileSync('.tmp/character-fx-before.json','utf8')).budgets;
   for(const key of Object.keys(before))if(key==='hitCalls'||key==='hitBytes')assert.ok(detail.budgets[key]<before[key],key+' should drop');else assert.equal(detail.budgets[key],before[key],key+' budget changed');
   console.log('PASS fewer dye passes, unchanged death budget, frozen cache and LOD lifecycle');
 }
}finally{await browser?.close();await server.close();}
