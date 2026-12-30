import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {mkdirSync} from 'node:fs';
const server=await createServer({cacheDir:'node_modules/.vite-ship-height-qa',server:{host:'127.0.0.1',port:5492,strictPort:true,hmr:false,watch:null}});
let browser;
try{
 await server.listen();mkdirSync('.dbg',{recursive:true});
 browser=await puppeteer.launch({executablePath:process.env.BROWSER_PATH,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-background-timer-throttling'],protocolTimeout:240000});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'&&/WebGLProgram|Shader Error|VALIDATE_STATUS/i.test(m.text()))errors.push(m.text().slice(0,1400));});
 await page.setViewport({width:1120,height:700});
 await page.goto('http://127.0.0.1:5492/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:150000});
 await page.evaluate(()=>window.__ppEnterWorld());
 await page.waitForFunction(()=>!!window.__ppMode?.()?.ship,{timeout:180000});

 const result=await page.evaluate(async()=>{
   const m=window.__ppMode();
   m.finishDock();m.cameraCtrl.update=()=>{};
   const {conditionTable}=await import('/src/systems/ai/conditions.ts');
   const {behaviorTable}=await import('/src/systems/ai/behaviors.ts');
   const {shipHullDistance}=await import('/src/entity/ship/hullShape.ts');
   const {AGENT_TARGET_SHIP}=await import('/src/systems/swarm/AgentPool.ts');
   const s=m.ship,p=m.player,base=s.position.y;
   Object.assign(s.position,{x:1800,y:base+30,z:840});
   Object.assign(p.position,{x:1860,y:base,z:840});
   const ep={x:1790,y:base,z:840};
   const e={entity:{position:ep},position:ep,attackType:'ranged',directiveKind:'none',swarmUid:-1,aiAttackTimer:0,aiSwingDone:false,fireHold:false,hitAnchorY:()=>ep.y+1};
   const received=[],ctx={...m.aiCtx,target:null,dt:.1,focusY:p.hitAnchorY(),attack:o=>received.push(o)};
   const selected=conditionTable.seePlayer(e,ctx,{radius:80});
   if(!selected||ctx.target.actor!==s)throw Error('ship actor lost from candidate selection');
   behaviorTable.rangedShot(e,ctx,{});
   const originY=ep.y+1,aimY=s.hitAnchorY(),expected=(aimY-originY)/Math.hypot(10,aimY-originY);
   const entityDy=received[0].dirY;
   // Exercise the actual WorldMode hook, not just its math function.
   const oldAttack=m.aiCtx.attack;m.aiCtx.attack=o=>received.push(o);
   m.swarmHooks.onAgentRanged(AGENT_TARGET_SHIP,5,1790,840,1800,840,0,28,4,0,originY,aimY);
   m.aiCtx.attack=oldAttack;
   const proxyDy=received[1].dirY;
   // Damage is routed through the real session ship HP entry point.
   const oldhp=m.session.ship.hp,oldshield=m.session.ship.shield;m.session.ship.shield=0;
   m.swarmHooks.melee(AGENT_TARGET_SHIP,20,1800,840,base+1,3);
   const lower=m.session.ship.hp;
   m.swarmHooks.melee(AGENT_TARGET_SHIP,20,1800,840,base+30,3);
   const same=m.session.ship.hp;
   m.session.ship.shield=oldshield;
   return {entityDy,proxyDy,expected,oldhp,lower,same,actualShipY:s.position.y,aimY,originY,hullDistance:shipHullDistance({x:1800,y:base+1,z:840},s.position,s.headingValue)};
 });
 console.log('real WorldMode height',result);
 assert.ok(Math.abs(result.entityDy-result.expected)<.03);
 assert.ok(Math.abs(result.proxyDy-result.expected)<1e-6);
 assert.equal(result.lower,result.oldhp);
 assert.ok(result.same<result.lower);
 assert.deepEqual(errors,[]);
 console.log('PASS actual enemy WorldMode ship anchor and cross-floor melee');
}finally{await browser?.close();await server.close();}
