import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
const chrome=[process.env.CHROME_PATH,'C:/ Program Files/Google/Chrome/Application/chrome.exe'.replace('/ ','/')].find(p=>p&&existsSync(p));assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-relay-sentinel-qa',server:{host:'127.0.0.1',port:5449,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--disable-gpu-sandbox','--window-size=1024,640'],protocolTimeout:240000});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.setViewport({width:1024,height:640});
 await page.goto('http://127.0.0.1:5449/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:120000});
 await page.evaluate(()=>window.__ppEnterWorld());await page.waitForFunction(()=>!!window.__ppMode?.()?.ship,{timeout:120000});
 const result=await page.evaluate(async()=>{
   const m=window.__ppMode(),r=m.raster;
   const {locateRelay}=await import('/src/systems/world/RelayField.ts');
   m.finishDock();for(let x=-19;x<=-13;x++)for(let z=22;z<=27;z++)r.ensureData(x,z);
   const node=locateRelay(r,r.worldSeed,-8,12);if(!node)throw Error('No relay location for seed '+r.worldSeed);
   Object.assign(m.player.position,{x:node.x,y:node.y,z:node.z});
   m.player.controlLocked=false;m.entities.onEntityMoved(m.player);
   m.relay.nearby=node;
   if(!m.relay.interact()||!m.relay.busy)throw Error('Real repair start failed');
   const uidSet=new Set(m.swarm.raidMembers());
   const s=m.spawnSentinelAt(node.x,node.z,node.y);if(!s)throw Error('No sentinel asset');
   const records=[];
   const old=m.combatSystem.deps.showAgentDamage;
   m.combatSystem.deps.showAgentDamage=(x,y,z,damage)=>{records.push({x,y,z,damage});old(x,y,z,damage);};
   const i=m.swarm.nearestAgentIndex(s.position.x,s.position.z,42);
   const uid=m.swarm.agentUid(i),before=m.swarm.pool.hp[i],def=m.swarm.pool.defense[i],attack=s.attackDamage();
   const expected=Math.max(1,Math.round(attack-def));
   if(!uidSet.has(uid))throw Error('Target is not a newly spawned relay raider');
   s.think(.016);
   const after=m.swarm.pool.hp[i],feedback=records.slice();
   const snap=m.swarm.pool.snapshot(i);
   let promoted=null;
   if(after>0){
     const ok=m.spawner.promoteAgent(snap);if(!ok)throw Error('Promotion failed');
     m.swarm.removeAgent(i,false);
     const e=m.spawner.entityByUid(uid);
     promoted={hp:e.hp,maxHp:e.maxHp,uid:e.swarmUid};
   }
   m.combatSystem.deps.showAgentDamage=old;
   return {uid,before,attack,def,expected,after,feedback,promoted,snapshotMax:snap.maxHp,bound:s.visualShotBound,seed:r.worldSeed,repairBusy:m.relay.busy};
 });
 console.log('Actual relay first hit',result,errors);
 assert.equal(result.after,result.before-result.expected);
 assert.equal(result.feedback.length,1);assert.equal(result.feedback[0].damage,result.expected);
 assert.ok(result.repairBusy&&result.bound);
 if(result.promoted){assert.equal(result.promoted.hp,result.after);assert.equal(result.promoted.maxHp,result.snapshotMax);assert.equal(result.promoted.uid,result.uid);}
 assert.deepEqual(errors,[]);
}finally{await browser?.close();await server.close();}
