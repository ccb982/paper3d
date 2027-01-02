import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import puppeteer from 'puppeteer-core';
import {createServer} from 'vite';
const executablePath=[process.env.BROWSER_PATH,process.env.CHROME_PATH,join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(executablePath);
const server=await createServer({cacheDir:'node_modules/.vite-haimao-impacts',plugins:[{name:'wall-motion-test',configureServer(s){s.middlewares.use('/wall-test',(_req,res)=>{res.setHeader('content-type','text/html');res.end('<!doctype html><title>wall test</title>');});}}],server:{open:false,host:'127.0.0.1',port:5599,strictPort:true,hmr:false,watch:null}});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath,headless:true,protocolTimeout:240000,args:['--disable-breakpad','--disable-background-timer-throttling','--no-sandbox']});
 const page=await browser.newPage();await page.goto('http://127.0.0.1:5599/wall-test');
 const results=await page.evaluate(async()=>{
  const {HaimaoWorker}=await import('/src/boss/haimao/workerClient.ts'),{SceneAdapter}=await import('/src/boss/haimao/sceneAdapter.ts');
  async function run(height,targetX,wallX=8){
   const origin={x:0,y:0,z:0},heightAt=x=>x>=wallX?height:0,adapter=new SceneAdapter(origin,(x,z)=>heightAt(x)),worker=new HaimaoWorker();
   let boss=origin;const player={x:targetX,y:heightAt(targetX),z:0},ship={x:-50,y:0,z:0};const phases=new Set(),events=[];let maxX=-Infinity,maxBase=-Infinity,standingAtTop=false,last,steps=0;
   try{
    for(let i=0;i<=180;i++){
     const r=adapter.read(i===0?0:.1,boss,player,ship,{x:-1,z:0},true,true);
     const f=await new Promise((ok,fail)=>{const timer=setTimeout(()=>fail(Error('worker timeout')),60000);worker.worker.onmessage=({data})=>{clearTimeout(timer);data.error?fail(Error(data.error)):ok(data)};worker.worker.postMessage(r);});
     boss=adapter.world(f.pose.center);maxX=Math.max(maxX,boss.x);maxBase=Math.max(maxBase,f.pose.baseY*9);phases.add(f.motion+'/'+f.stage);last={x:boss.x,base:f.pose.baseY*9,stage:f.stage};steps=f.steps;
     for(const e of f.signals)if(e.type==='reassemble')events.push({time:f.time,cause:e.cause,at:adapter.world(e.at)});
     if(boss.x>wallX+2&&f.pose.baseY*9>=height-.5&&f.motion!=='hop'&&f.motion!=='jump'&&f.stage!=='air')standingAtTop=true;
     if(standingAtTop&&i>60)break;
    }
    return {height,maxX,maxBase,standingAtTop,events,phases:[...phases],last,steps};
   }finally{worker.dispose();}
  }
  return [await run(2,18),await run(20,18)];
 });console.log(JSON.stringify(results,null,2));
 assert.ok(results[0].maxX>8&&results[0].maxBase>1.5,'low step not crossed');
 assert.ok(results[1].phases.some(p=>/hop|jump/.test(p))&&results[1].maxBase>19,'tall wall jump did not reach elevation');
 assert.ok(results[1].events.every(e=>e.cause!=='stuck'),'tall wall stuck recovery');
 console.log('HAIMAO WALL MOTION PASS');
}finally{await browser?.close();await server.close();}
