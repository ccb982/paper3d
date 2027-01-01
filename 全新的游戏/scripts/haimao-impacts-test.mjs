// 小场景使用正式受击体、主世界 Rapier、子弹、火焰、FTX 管线和海猫 Worker。
import assert from 'node:assert/strict';
import { existsSync,mkdirSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';
const executablePath=[process.env.BROWSER_PATH,process.env.CHROME_PATH,
  join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),
  'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/google-chrome','/usr/bin/chromium'].find(p=>p&&existsSync(p));
assert.ok(executablePath,'请设置 BROWSER_PATH');
const server=await createServer({cacheDir:'node_modules/.vite-haimao-impacts',
  plugins:[{name:'impact-test',configureServer(s){
    s.middlewares.use('/impact-test',(_req,res)=>{
      res.setHeader('content-type','text/html');
      res.end('<!doctype html><link rel="icon" href="data:,"><body style="margin:0"></body>');
    });
  },resolveId(id){if(id==='/test-three.js')return id;},
  load(id){if(id==='/test-three.js')return "export * from 'three'";}}],
  server:{open:false,host:'127.0.0.1',port:5597,strictPort:true,hmr:false,watch:null}});
const shots=process.argv.includes('--screenshots');
let browser;
try{
  await server.listen();
  browser=await puppeteer.launch({executablePath,headless:true,protocolTimeout:180000,
    args:['--disable-breakpad','--enable-unsafe-swiftshader','--disable-background-timer-throttling']});
  const page=await browser.newPage(),errors=[];
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text()); if(m.type()!=='debug')console.log(m.text().slice(0,320));});
  page.on('response',r=>{if(r.status()>=400)console.error(r.status(),r.url());});
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.stack);});
  await page.setViewport({width:720,height:840});
  await page.goto('http://127.0.0.1:5597/impact-test');
  const summary=await page.evaluate(async()=>{
    const [THREE,{ensureRapierReady,PhysicsWorld},{RasterMap},{EntityManager},{CharacterBase},{CharacterFxManager},
      {HaimaoEntity},{HaimaoWorker},{SceneAdapter},{PaperModel,paperTextures},{BulletEntity},{CombatSystem},
      {SceneFirePool},{SceneFireHazards},{resolveTargetLock}]=await Promise.all([
        import('/test-three.js'),import('/src/services/physics/PhysicsWorld.ts'),
        import('/src/services/map/RasterMap.ts'),import('/src/entity/EntityManager.ts'),import('/src/entity/CharacterBase.ts'),
        import('/src/services/fx/CharacterFxManager.ts'),import('/src/boss/haimao/haimaoEntity.ts'),
        import('/src/boss/haimao/workerClient.ts'),import('/src/boss/haimao/sceneAdapter.ts'),import('/src/boss/haimao/paperModel.ts'),
        import('/src/services/combat/BulletEntity.ts'),import('/src/systems/combat/CombatSystem.ts'),
        import('/src/services/fx/SceneFirePool.ts'),import('/src/services/combat/SceneFireHazards.ts'),import('/src/services/combat/TargetLock.ts')]);
    await ensureRapierReady();
    const scene=new THREE.Scene(),renderer=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});
    renderer.setSize(720,840);renderer.setClearColor(0x263344);
    document.body.appendChild(renderer.domElement);
    const camera=new THREE.PerspectiveCamera(43,720/840,.1,1000);
    const O={x:1110,y:8,z:-447},adapter=new SceneAdapter(O,()=>O.y),asset=await paperTextures();
    const bodyModel=new PaperModel(adapter,asset);
    CharacterFxManager.init(scene,renderer);
    camera.position.set(O.x+24,O.y+8,O.z+1);camera.lookAt(O.x,O.y+8,O.z);
    const physics=new PhysicsWorld(),em=new EntityManager(physics,new RasterMap(777));
    class Person extends CharacterBase {createRenderer(){return null;}}
    const player=new Person(em,{kind:'player',x:O.x+18,y:O.y,z:O.z,asset,animMap:{states:{idle:{'前':['head']}}}});
    player.camp='player';player.hp=500;
    const actor=new HaimaoEntity(em,O,null,player);
    const worker=new HaimaoWorker(),swarm={count:0};
    const inbound=[],wounds=[],packets=[];
    const receive=actor.receiveImpact.bind(actor);
    actor.receiveImpact=e=>{inbound.push(e);receive(e);};
    actor.onWound=(bone,point)=>{wounds.push(bone);bodyModel.wound(bone,point);};
    const ship={x:O.x-20,y:O.y,z:O.z};
    const ask=async dt=>{
      const r=adapter.read(dt,actor.position,player.position,ship,{x:-1,z:0},true,true);
      r.impulses=actor.takeImpulses();packets.push(r.impulses??[]);
      const f=await new Promise((ok,fail)=>{
        const id=setTimeout(()=>fail(Error('物理线程超时')),60000);
        worker.worker.onmessage=({data})=>{clearTimeout(id);if(data.error)fail(Error(data.error));else ok(data);};
        worker.worker.postMessage(r);
      });
      actor.syncPose(f,adapter);
      em.onEntityMoved(actor);
      physics.setKinematicPosition(actor.entity.rigidBody.handle,actor.position.x,actor.position.y,actor.position.z);
      physics.step();
      bodyModel.update(f.pose,Math.max(dt,.017),O.y);
      return f;
    };
    const f=await ask(0);
    const rig=f.rig;
    scene.add(bodyModel.root);
    const draw=()=>renderer.render(scene,camera);
    draw();
    const part=key=>actor.body.parts.find(p=>p.key===key);
    const combat=new CombatSystem({physics,swarm,enemies:()=>[actor]});
    const bullet=new BulletEntity(em,{x:0,y:0,z:0,dirX:-1,dirY:0,dirZ:0,camp:'player',speed:50});
    bullet.onHit=payload=>combat.resolveBulletHit(payload);
    function shoot(y,z){
      const o={x:O.x+7,y,z},direction={x:-1,y:0,z:0};
      const lock=resolveTargetLock(em,swarm,{origin:o,dir:direction},player,60,()=>false);
      const n=inbound.length,hp=actor.hp;
      bullet.activate({...o,dirX:-1,dirY:0,dirZ:0,speed:50,camp:'player',damage:36});
      for(let i=0;i<16;i++){
        physics.step();
        bullet.prevPhysPos=physics.getPosition(bullet.entity.rigidBody.handle);
      }
      bullet.deactivate();
      return {hits:inbound.length-n,damage:hp-actor.hp,lock:lock?.entity===actor,bone:inbound.length>n?rig.find(p=>p.bone===wounds.at(-1))?.key:null,
        x:inbound.length>n?inbound.at(-1).impulse.x:0};
    }
    const fireAt=key=>{const p=part(key).p;return shoot(p.y,p.z);};
    const info={scale:bodyModel.root.scale.x,frames:asset.frameCount,rig:rig.length,
      gap:shoot(O.y+2,O.z),head:fireAt('head'),torso:fireAt('spine3'),leg:fireAt('shin_l')};
    for(let i=0;i<5;i++)bodyModel.update(f.pose,.04,O.y);
    info.dyes=[...bodyModel.layers.values()].filter(l=>l.dye.getFluidMix()>.1).map(l=>l.name).sort();
    draw();
    console.log(JSON.stringify(info));
    window.test={player,actor,physics,worker,em,swarm,bodyModel,ask,draw,inbound,packets,f,rig,O,SceneFirePool,SceneFireHazards};
    return info;
  });
  if(shots){mkdirSync('.tmp',{recursive:true});await page.screenshot({path:'.tmp/haimao-wounds.png'});}
  const contact=await page.evaluate(async()=>{
    const {player,actor,physics,worker,em,swarm,bodyModel,ask,draw,inbound,packets,f,rig,O,SceneFirePool,SceneFireHazards}=window.test;
    const [left,right]=actor.footContacts();
    const fires=new SceneFirePool(),hazards=new SceneFireHazards(),hp=actor.hp;
    fires.ignite(left.x,left.y,left.z,.6);
    hazards.update(.49,fires,player,em,swarm);
    const before=actor.hp;
    hazards.update(.01,fires,player,em,swarm);
    const burned=hp-actor.hp;
    fires.clear();
    // 角色以 9 米/秒撞上右脚。保持贴靠不能反复推。
    const id=player.entity.rigidBody.handle;
    for(let i=0;i<=24;i++) {
      const p=player.position;
      p.x=right.x+3.6-i*.15;p.y=O.y;p.z=right.z;
      if(i===0)physics.setPosition(id,p.x,p.y+player.bodyOffsetY,p.z);
      physics.setKinematicPosition(id,p.x,p.y+player.bodyOffsetY,p.z);
      physics.step();
    }
    for(let i=0;i<15;i++)physics.step();
    const result={before:hp-before,burned,kinds:inbound.map(e=>e.kind),feet:[left,right]};
    const f2=await ask(.1);
    result.applied=packets.at(-1).map(p=>rig.find(b=>b.bone===p.bone).key);
    result.packetKinds=packets.at(-1).map(p=>p.kind);
    // Compare the original scene impact with the actual packet consumed by the physics worker.
    result.gains=packets.at(-1).map((p,i)=>{
      const original=inbound[i].impulse, j=p.impulse;
      const k=(j.x*original.x+j.y*original.y+j.z*original.z)/(original.x**2+original.y**2+original.z**2);
      return +(9*k).toFixed(6);
    });
    await ask(.1);
    result.empty=packets.at(-1).length===0;
    result.finite=f2.pose.bones.every(Number.isFinite);
    result.step=f2.time-f.time;
    const count=physics.stats().colliders;
    actor.retire('recycled');
    result.removed=count-physics.stats().colliders;
    worker.dispose();bodyModel.dispose();
    return result;
  });
  console.log('碰撞与火焰',contact);
  assert.deepEqual(errors,[]);
  assert.equal(summary.frames,12);assert.equal(summary.scale,9);assert.equal(summary.rig,17);
  assert.equal(summary.gap.hits,0);assert.equal(summary.gap.lock,false);
  for(const [key,bone] of [['head','head'],['torso','spine3'],['leg','shin_l']]){
    const s=summary[key];assert.ok(s.lock&&s.hits===1&&s.damage>0&&s.x<0&&s.bone===bone,key);
  }
  assert.deepEqual(summary.dyes,['head','shin_l','torso']);
  assert.equal(contact.before,0);assert.equal(contact.burned,5);
  assert.deepEqual(contact.kinds,['bullet','bullet','bullet','fire','character']);
  assert.deepEqual(contact.applied.slice(0,4),['head','spine3','shin_l','foot_l']);
  assert.ok(['foot_r','shin_r'].includes(contact.applied[4]));
  assert.deepEqual(contact.gains,[16,16,16,6,10]);
  assert.deepEqual(contact.packetKinds,contact.kinds);
  assert.ok(contact.finite&&contact.step>.099&&contact.empty&&contact.removed===17);
  console.log('PASS 分段弹击、FTX 染料、单脚火焰、角色碰撞、物理交接及回收');
} finally {await browser?.close();await server.close();}
