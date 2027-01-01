import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
const chrome=[process.env.BROWSER_PATH,process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-morton-test',server:{host:'127.0.0.1',port:5571,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try{
 await server.listen();
 browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-background-timer-throttling'],protocolTimeout:180000});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error'&&/WebGLProgram|Shader Error|VALIDATE_STATUS|Morton FTX/i.test(m.text()))errors.push(m.text());});
 await page.setViewport({width:1000,height:650});
 await page.goto('http://127.0.0.1:5571/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:120000});
 const icon=await page.evaluate(async()=>{
  const {loadStaticFtxIconCanvas}=await import('/src/services/item/ItemIconRegistry.ts');
  const c=await loadStaticFtxIconCanvas('morton');let data=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
  let transparent=0;for(let i=3;i<data.length;i+=4)if(data[i]===0)transparent++;
  const m=window.__ppMode();m.session.outOfRun.owned.morton=1;
  return {w:c.width,h:c.height,transparent};
 });
 console.log('icon',icon);assert.ok(icon.transparent>5000);assert.equal(icon.h,192);
 await page.evaluate(()=>window.__ppEnterWorld());
 await page.waitForFunction(()=>!!window.__ppMode?.()?.mortons?.asset&&!!window.__ppMode?.()?.chests,{timeout:120000});
 const result=await page.evaluate(async()=>{
  const m=window.__ppMode();
  const {applyDamage}=await import('/src/services/combat/DamagePipeline.ts');
  const {allySystem}=await import('/src/systems/ally/AllySystem.ts');
  const {renderManager}=await import('/src/services/render/RenderManager.ts');
  const {MORTON,Morton}=await import('/src/systems/ally/MortonSystem.ts');
  const {builtinStudioCatalog}=await import('/src/fx/channels/studio/catalog.ts');
  const {executeAttack}=await import('/src/services/combat/Attack.ts');
  m.takeoff=false;m.landing=null;m.camBlend=null;m.finishDock();
  // The test explicitly steps AI/physics below. Pause unrelated RAF gameplay while awaiting mask assets so a live enemy cannot consume the test subject.
  const resume=m.update.bind(m);m.update=()=>{};
  const s=m.mortons,p=m.player.position,def=m.mobDefs.find(d=>!d.isAir&&!d.suicide);
  const fx=renderManager.fxRuntime;
  const mk=(x,z,hp)=>{const y=m.raster.surfaceHeightAtFor(x,z,p.y+2);const e=m.spawner.createEnemyEntity(def,x,y,z,hp,hp);m.enemies.push(e);m.enemyDefs.set(e,def);return e;};
  const tick=()=>s.update(m.entities,m.scene,m.player,m.swarm,fx);
  const e=mk(p.x+7,p.z+3,1),at={...e.position};applyDamage(10,m.player,e,{ignoreDefense:true});tick();
  const a=s.active.find(v=>v.position.x===at.x&&v.position.z===at.z);
  if(!a)throw Error('entity kill did not create Morton');
  const b=mk(at.x+2,at.z,10000),before=b.hp,roll=a.spinAngle;
  a.updateAI(1.25,m.camera);a.render(m.camera);
  const autonomous=before-b.hp,rotated=roll!==a.spinAngle,axial=!a.billboard&&Math.abs(a.renderer.meshObject.rotation.y-a.spinAngle)<1e-6&&Math.abs(a.renderer.meshObject.rotation.z)<=8*Math.PI/180;
  const body=!!a.entity.rigidBody, candidate=m.enemyTargetCandidates(b).some(c=>c.actor===a);
  // Player bullet collision uses real hit pipeline, not direct damage call.
  const bul=m.bullets.spawn({owner:m.player,camp:'player',x:a.position.x-2,y:a.position.y,z:a.position.z,dirX:1,dirY:0,dirZ:0,speed:30,lifetime:1,damage:8});
  if(!bul)throw Error('player bullet pool spawn failed');
  const beforeBlast=b.hp;
  for(let i=0;i<12&&!a.triggered;i++)m.physics.step();
  if(!a.triggered)throw Error('real player bullet did not collide with Morton');
  const playerTrigger=a.triggered;tick();
  const blast=beforeBlast-b.hp,removed=a.lifeState!=='active';
  // Real item manager equipment path; two masks stack the bonus but mount one visual.
  const im=m.itemManager;
  const equip=()=>{const g=im.grantItem('rabbit_mask',1,'npc'),loc=im.getItems(g.layer).find(it=>it.itemId==='rabbit_mask');return im.useItem(g.layer,loc.row,loc.col).success;};
  if(!equip()||!equip())throw Error('rabbit equipment failed');
  m.refreshPlayerStats();
  // Proxy death path, then enemy melee attack targeting this exact neutral summon.
  m.onAgentKilled(0,at.x-4,at.y,at.z);tick();
  const c=s.active.find(v=>v.position.x===at.x-4&&v.position.z===at.z);
  if(!c)throw Error('proxy kill hook did not create Morton');
  await Promise.all([c.maskLayer.chain,c.maskBackLayer.chain]);
  c.updateAI(.2,m.camera);c.render(m.camera);
  const mask=c.renderer.meshObject.getObjectByName('equipment:rabbit_mask');
  const {loadFtxCached}=await import('/src/services/fx/AssetCache.ts');
  const {RABBIT_HEAD_ASSET}=await import('/src/services/render/FtxRegion.ts');
  const mounted=c.maskLayer.mounted.get('rabbit_mask');
  const sameTexture=mounted.asset===await loadFtxCached(RABBIT_HEAD_ASSET)&&c.maskBackLayer.mounted.get('rabbit_mask').asset===mounted.asset;
  const maskCopies=c.renderer.meshObject.children.filter(o=>o.name==='equipment:rabbit_mask').length;
  const rabbitRatio=c.blastDamage(100),rabbitMasks=c.rabbitMasks;
  const {queryFinalStats}=await import('/src/services/combat/FinalStats.ts');
  const d=mk(c.position.x+2,c.position.z,10000),dBefore=d.hp,expected=c.blastDamage(queryFinalStats(m.player).attackPower);
  executeAttack(m.entities,null,{type:'melee',source:b,onlyActor:c,camp:'enemy',x:c.position.x,y:c.position.y,z:c.position.z,range:2,damage:1});
  const enemyTrigger=c.triggered;tick();
  const boostedBlast=dBefore-d.hp;
  const noRecursion=s.active.every(v=>v!==a&&v!==c);
  m.update=resume;
  return {position:at,autonomous,rotated,axial,body,candidate,playerTrigger,blast,removed,enemyTrigger,noRecursion,mask:!!mask&&mask.parent===c.renderer.meshObject,sameTexture,maskCopies,rabbitRatio,rabbitMasks,expected,boostedBlast,fx:!!builtinStudioCatalog().get('morton-magic-burst'),gallery:allySystem.allies.filter(v=>v instanceof Morton).length};
 });
 console.log('Morton real world',result);
 assert.ok(result.autonomous>0&&result.rotated&&result.axial&&result.body&&result.candidate&&result.playerTrigger&&result.blast>0&&result.removed&&result.enemyTrigger&&result.noRecursion&&result.fx);
 assert.ok(result.mask&&result.sameTexture);assert.equal(result.maskCopies,1);assert.equal(result.rabbitMasks,2);assert.equal(result.rabbitRatio,320);assert.ok(result.boostedBlast>=result.expected);
 await new Promise(r=>setTimeout(r,1800));
 assert.deepEqual(errors,[]);
 console.log('PASS actual WorldMode relic, spawn, summon, rotation, targeting, player and enemy hit, AoE and studio');
}finally{await browser?.close();await server.close();}
