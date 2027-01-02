// Run from the game directory. A temporary browser profile uses its own seed 417 day.
import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync,mkdirSync} from 'node:fs';
const executablePath=[process.env.BROWSER_PATH,process.env.CHROME_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].find(p=>p&&existsSync(p));
assert.ok(executablePath);

const touch=process.argv.includes('--touch'),port=touch?5529:5528;
const dir='.dbg/regional/volcano'+(touch?'-mobile':'');
mkdirSync(dir,{recursive:true});
const server=await createServer({server:{host:'127.0.0.1',port,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try{
  await server.listen();
  browser=await puppeteer.launch({executablePath,headless:true,protocolTimeout:240000,
    args:['--enable-gpu','--force-high-performance-gpu','--disable-background-timer-throttling','--disable-renderer-backgrounding',
      ...(process.platform==='win32'?['--use-angle=d3d11']:[])],defaultViewport:{width:1120,height:700}});
  const page=await browser.newPage(),errors=[];
  await page.evaluateOnNewDocument(()=>{window.__PP_HUD=false});
  page.on('pageerror',e=>{errors.push(e.message);console.log('page error',e.message.slice(0,440))});
  page.on('console',m=>{if(m.type()==='error'&&/WebGLProgram|Shader Error|VALIDATE_STATUS|INVALID|exception|TypeError/i.test(m.text())){
    errors.push(m.text());console.log('console',m.text().slice(0,740));
  }});
  await page.goto('http://127.0.0.1:'+port+'/?perf=1&seed=417&touch='+(touch?1:0),{waitUntil:'domcontentloaded',timeout:120000});
  await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:150000});
  console.log('base');
  await page.evaluate(()=>{window.__ppMode().session.gacha.totalPulls=50;window.__ppEnterWorld()});
  await page.waitForFunction(()=>!!window.__ppMode?.()?.regional&&!!window.__ppMode()?.chunks,{timeout:180000});

  // Let the arrival shaders finish before unloading the arrival chunks.
  // A test teleport otherwise disposes materials still in Three's compile queue.
  await page.evaluate(async()=>{
    const {terrainProgramsReady}=await import('/src/services/map/TerrainProgramPrewarm.ts');
    await terrainProgramsReady();
    const m=window.__ppMode();await m.renderer.compileAsync(m.scene,m.camera);
  });
  console.log('dock',await page.evaluate(()=>{
    const m=window.__ppMode(),x=-33,z=361;
    [...document.querySelectorAll('button')].find(b=>b.textContent==='关闭 ×')?.click();
    m.chunks.bootstrap(x,z);
    Object.assign(m.ship.position,{x,z,y:m.raster.surfaceHeightAt(x,z)});
    m.camBlend=null;m.takeoff=false;m.landing=null;
    m.finishDock();m.chunks.forceFineMode();m.chunks.endLandingPhase();
    window.place=(x,z)=>{
      const y=m.raster.standingHeightAt(x,z,m.raster.surfaceHeightAt(x,z)+.2);
      Object.assign(m.player.position,{x,y,z});m.cameraCtrl.snapTo(x,y,z);
    };
    window.place(-47.5,351.5);
    window.waitFrames=n=>new Promise(resolve=>{const frame=()=>--n?requestAnimationFrame(frame):resolve(true);requestAnimationFrame(frame)});
    return {seed:m.raster.worldSeed,phase:m.phase,location:m.player.position,key:m.raster.getChunkData(-1,5)?.groupKey};
  }));
  await page.waitForFunction(()=>{
    const m=window.__ppMode();return m.phase==='explore'&&m.chunks.snowLighting(-1,5);
  },{timeout:170000});
  const impact=await page.evaluate(async()=>{
    const m=window.__ppMode(),r=m.raster,v=m.regional.volcano;
    m.camBlend=null;window.place(-47.5,351.5);m.cameraCtrl.update=()=>{};
    await window.waitFrames(16);
    const candidates=[[-50.5,346.5],[-53.5,349.5],[-49.5,352.5],[-42.5,345.5],[-52.5,352.5]];
    candidates.sort(([a,b],[c,d])=>Number(!!m.chunks.queryPropsNear(a,b,3))-Number(!!m.chunks.queryPropsNear(c,d,3)));
    const [x,z]=candidates.find(([a,b])=>Number.isFinite(v.field.open(a,b))&&!r.isLevelPatched(a,b))??[];
    if(!x)throw Error('No open rock at the test site');
    const c=m.camera;c.position.set(x-7,10,z+10);c.lookAt(x,.38,z);c.updateMatrixWorld();
    window.lavaPoint={x,z};
    const shot=async(player)=>{
      const y=r.surfaceHeightAt(x,z),pool=player?m.bullets:m.enemyBullets;
      const b=pool.spawn({x,y:y+1.6,z,dirX:0,dirY:-1,dirZ:0,speed:30,lifetime:.24,damage:1,camp:player?'player':'enemy'});
      if(!b)throw Error('Bullet spawn failed');
      await window.waitFrames(9);
      return {layers:r.levelAtWorld(Math.floor(x),Math.floor(z)),depth:r.levelDepthAt(x,z),
        springs:v.field.springs.length,area:v.field.cells.size};
    };
    return {x,z,enemy:await shot(false),first:await shot(true),second:await shot(true)};
  });
  console.log('live projectiles',impact);
  assert.equal(impact.enemy.layers,0);assert.equal(impact.first.layers,1);
  assert.equal(impact.first.springs,0);assert.equal(impact.second.layers,2);
  assert.equal(impact.second.springs,1);
  await page.waitForFunction(()=>window.__ppMode().regional.volcano.field.cells.size>=16,{timeout:35000});
  const damage=await page.evaluate(async()=>{
    const m=window.__ppMode(),{x,z}=window.lavaPoint,r=m.raster,q=m.regional;
    // Keep the genuine entities at their contact points for precisely one
    // environmental tick. No AI attacks, movement, or unrelated frame damage.
    const resume=m.update;m.update=()=>{};
    const spawn=(X,Z,air)=>{
      const def=m.mobDefs.find(d=>!!d.isAir===air&&!d.suicide);
      const e=m.spawner.createEnemyEntity(def,X,r.surfaceHeightAt(X,Z),Z,500,500);
      m.enemies.push(e);m.enemyDefs.set(e,def);
      return e;
    };
    try{
      const hot=[...q.volcano.field.cells.values()].filter(c=>c.fill>.81&&c.heat>.5&&Math.abs(c.x+.5-x)>.9);
      if(!hot.length)throw Error('No flowing lava reached a neighbour');
      const a=hot[0],enemy=spawn(a.x+.5,a.z+.5,false),air=spawn(x,z,true),safe=spawn(x+8,z,false);
      window.place(x,z);
      const actors=[m.player,enemy,air,safe],before=actors.map(e=>e.hp);
      const feet=actors.map(e=>({...e.position}));
      const active=actors.map(e=>e.lifeState);
      q.scan(.5,true);
      const after=actors.map(e=>e.hp);
      return {before,after,loss:after.map((n,i)=>before[i]-n),feet,active,area:q.volcano.field.cells.size};
    }finally{m.update=resume;}
  });
  console.log('real player, grounded enemy, flying enemy, dry enemy',damage);
  assert.deepEqual(damage.loss,[9,9,0,0]);
  await page.evaluate(()=>window.waitFrames(4));
  await page.screenshot({path:dir+'/combat.png'});
  const check=await page.evaluate(()=>{
    const m=window.__ppMode(),q=m.regional,v=q.volcano;
    const draws=v.surface.mesh.geometry.drawRange.count;
    const live=v.surface.mesh.parent===m.scene;
    const start=performance.now();
    const p=m.player.position;window.place(p.x+12,p.z+12);
    for(let i=0;i<176;i++){v.scan(.125,false);v.present();}
    return {live,draws,elapsed:performance.now()-start,active:v.field.active,removed:!v.surface.mesh.parent};
  });
  console.log('cooling and release',check);
  assert.ok(check.live&&check.draws>0&&!check.active&&check.removed);
  assert.deepEqual(errors,[]);
  console.log('PASS real volcano, terrain impacts, lava damage, cleanup');
}finally{await browser?.close();await server.close();}
