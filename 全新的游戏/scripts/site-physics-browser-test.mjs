import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
const chrome=[process.env.BROWSER_PATH,process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
assert.ok(chrome);
const fixture={name:'site-physics-fixture',configureServer(server){server.middlewares.use('/site-physics-fixture',(_req,res)=>{
 res.setHeader('Content-Type','text/html;charset=utf-8');res.end('<!doctype html><meta charset="utf-8"><title>Site physics test</title>');
});}};
const server=await createServer({plugins:[fixture],cacheDir:'node_modules/.vite-site-physics-test',server:{host:'127.0.0.1',port:5502,strictPort:true,hmr:false,watch:null}});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--disable-gpu']});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:5502/site-physics-fixture');
 const result=await page.evaluate(async()=>{
   const [{Scene},{ensureRapierReady,PhysicsWorld},{RasterMap},{EntityManager},{RelayEncounter},{ChestEncounter},{createNewSession},{ItemManager},{physicalSurfaceTopAt,queryStaticObstaclesInto,obstacleBlocksCharacter},{CharacterClamp}]=await Promise.all([
    import('/node_modules/three/build/three.module.js'),import('/src/services/physics/PhysicsWorld.ts'),import('/src/services/map/RasterMap.ts'),import('/src/entity/EntityManager.ts'),import('/src/modes/world/RelayEncounter.ts'),import('/src/modes/world/ChestEncounter.ts'),import('/src/core/Session.ts'),import('/src/systems/inventory/ItemManager.ts'),import('/src/services/physics/StaticObstacleRegistry.ts'),import('/src/systems/world/CharacterClamp.ts')
   ]);
   await ensureRapierReady();
   const physics=new PhysicsWorld(),raster=new RasterMap(777),em=new EntityManager(physics,raster),scene=new Scene();
   const session=createNewSession(777),items=new ItemManager(session),msgs=[];
   const ground={siteHeightAt:()=>0,chestSiteHeightAt:()=>0};
   const player={position:{x:60,y:0,z:60},dead:false,controlLocked:false,controller:{isAirborne:()=>false},airborne:false,isClimbing:false};
   const spawner={spawnRaider:()=>true,clearRaid(){},refreshDifficulty(){}};
   const relay=new RelayEncounter(scene,session,ground,spawner,em,player,t=>msgs.push(t));
   const chest=new ChestEncounter(scene,session,ground,items,em,player,t=>msgs.push(t));
   const ship={x:1e4,z:1e4};
   relay.scan(1,ship,true);chest.scan(1,true);
   physics.step();
   const n=relay.nodes.find(n=>n.id==='0,0')??relay.nodes[0],c=chest.nodes.find(c=>c.rx===0&&c.rz===0)??chest.nodes[0];
   if(!n||!c)throw Error('missing actual field nodes');
   const inspect=(p,expected)=>{
     const h=physicalSurfaceTopAt(p.x,p.z,p.y+expected),support=raster.standingHeightAt(p.x,p.z,p.y+expected),placement=raster.placementHeightAt(p.x,p.z,p.y+expected);
     const hit=physics.castRay({x:p.x,y:p.y+5,z:p.z},{x:0,y:-1,z:0},6);
     const obs=[];queryStaticObstaclesInto(p.x,p.z,.2,obs);
     const ob=obs.filter(o=>Math.hypot(o.x-p.x,o.z-p.z)<1).find(o=>Math.abs(o.y+o.hy-p.y-expected)<.05);
     Object.assign(player.position,{x:p.x,y:p.y+expected+.05,z:p.z});
     const clamp=new CharacterClamp({raster,player,clampVehicle(){}});
     for(let i=0;i<30;i++)clamp.update(player,1/60);
     return {h,support,placement,hit:hit?.point.y,solid:!!hit&&em.get(hit.handle)?.kind==='structure',standing:player.position.y,blocks:!!ob&&obstacleBlocksCharacter(ob,p.y+Math.max(0,expected-.9),.8),topNotBlocked:!!ob&&!obstacleBlocksCharacter(ob,p.y+expected,.8)};
   };
   const {RELAY_DAMAGED_TOP}=await import('/src/entity/RelayBeacons.ts');
   const node=inspect(n,RELAY_DAMAGED_TOP),closed=inspect(c,.8875);
   const nodeBase=physicalSurfaceTopAt(n.x+.8,n.z,n.y);
   const counts=physics.stats();
   for(let i=0;i<15;i++){relay.beacons.update(relay.nodes,undefined,.016);chest.view.update(chest.nodes,.016);}
   const stable=physics.stats().bodies===counts.bodies;
   // Let the real encounter read its persistent opened flag (no item grant shortcut).
   session.story.events[c.id]={count:1,lastDay:session.meta.day};
   Object.assign(player.position,{x:c.x,y:c.y,z:c.z});chest.scan(1,true);physics.step();
   const opened=inspect(c,.68);
   const yaw=((c.rx*11+c.rz*17)%8)*Math.PI/4;
   const lidP={x:c.x-.65*Math.sin(yaw),z:c.z-.65*Math.cos(yaw),y:c.y};
   const lid=physicalSurfaceTopAt(lidP.x,lidP.z,lidP.y+1.7);
   const lidRay=physics.castRay({...lidP,y:lidP.y+3},{x:0,y:-1,z:0},4)?.point.y;
   const openedCount=physics.stats().bodies,expectedOpenedCount=3*relay.nodes.length+2*chest.nodes.length;
   n.online=true;relay.beacons.update(relay.nodes,undefined,0);physics.step();
   const online=inspect(n,3.16);
   const onlineCount=physics.stats().bodies;
   n.online=false;relay.beacons.update(relay.nodes,undefined,0);physics.step();
   // Move a view with terrain change; both collider and height index move together.
   const old=n.y;n.y+=2;relay.beacons.update(relay.nodes,undefined,0);physics.step();
   const moved=physicalSurfaceTopAt(n.x,n.z,n.y+RELAY_DAMAGED_TOP),movedRay=physics.castRay({x:n.x,y:n.y+5,z:n.z},{x:0,y:-1,z:0},6)?.point.y;
   relay.leave();chest.leave();physics.step();
   const gone={bodies:physics.stats().bodies,node:physicalSurfaceTopAt(n.x,n.z,n.y+RELAY_DAMAGED_TOP),chest:physicalSurfaceTopAt(c.x,c.z,c.y+.68),ray:physics.castRay({x:c.x,y:c.y+5,z:c.z},{x:0,y:-1,z:0},6)};
   relay.scan(1,ship,true);chest.scan(1,true);physics.step();
   const restored=physicalSurfaceTopAt(c.x,c.z,c.y+.68);
   relay.dispose();chest.dispose();physics.step();
   return {node,online,onlineCount,damagedTop:RELAY_DAMAGED_TOP,nodeBase,closed,opened,counts,stable,openedCount,expectedOpenedCount,lid,lidRay,moved,movedRay,old,nY:n.y,nBase:old,cBase:c.y,gone,restored,afterDispose:physics.stats().bodies};
 });
 console.log('Site physical support',JSON.stringify(result,null,2));
 const near=(a,b)=>Number.isFinite(a)&&Math.abs(a-b)<.025;
 for(const [rec,y] of [[result.node,result.nBase+result.damagedTop],[result.online,result.nBase+3.16],[result.closed,result.cBase+.8875],[result.opened,result.cBase+.68]]){
   for(const k of ['h','support','placement','hit','standing'])assert.ok(near(rec[k],y),k+' '+JSON.stringify(rec));
   assert.ok(rec.solid&&rec.topNotBlocked);
 }
 assert.ok(result.node.blocks&&result.closed.blocks);
 assert.ok(result.stable&&result.openedCount===result.expectedOpenedCount&&result.onlineCount===result.openedCount-1&&near(result.nodeBase,result.nBase+.49));
 assert.ok(near(result.lid,result.cBase+1.7)&&near(result.lidRay,result.cBase+1.7));
 assert.ok(near(result.moved,result.old+2+result.damagedTop)&&near(result.movedRay,result.old+2+result.damagedTop));
 assert.deepEqual(result.gone,{bodies:0,node:null,chest:null,ray:null});
 assert.ok(near(result.restored,result.cBase+.68)&&result.afterDispose===0);
 assert.deepEqual(errors,[]);
 console.log('PASS actual relay/chest encounters, Rapier and RasterMap support, open lid, relocation, unload/re-entry/dispose');
}finally{await browser?.close();await server.close();}
