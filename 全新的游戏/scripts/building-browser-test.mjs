import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';

const server=await createServer({cacheDir:'node_modules/.vite-building-test',server:{host:'127.0.0.1',port:5564,strictPort:true,hmr:false,watch:null}});
let browser;
try{
  await server.listen();
  browser=await puppeteer.launch({executablePath:process.env.BROWSER_PATH,headless:true,protocolTimeout:220000,
    args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-background-timer-throttling']});
  const page=await browser.newPage(),errors=[];
  page.on('pageerror',e=>{console.error(e.message);errors.push(e.message);});
  await page.setViewport({width:896,height:540});
  await page.goto('http://127.0.0.1:5564/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
  await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:150000});
  await page.evaluate(()=>window.__ppEnterWorld());
  await page.waitForFunction(()=>!!window.__ppMode?.()?.ship,{timeout:200000});
  const result=await page.evaluate(async()=>{
    const {landformForChunk}=await import('/src/services/map/WorldLandforms.ts');
    const {slabCeilingAt}=await import('/src/services/physics/StaticObstacleRegistry.ts');
    const {dismantle}=await import('/src/modes/world/BuildingTool.ts');
    const m=window.__ppMode(),r=m.raster,p=m.player,im=m.itemManager,registry=m.entities.mapPlacements;
    m.takeoff=false;m.landing=null;m.camBlend=null;m.finishDock();
    const check=(yes,label)=>{if(!yes)throw Error('Building: '+label);};
    let a;
    outer:for(let i=-6;i<=6;i++)for(let j=-6;j<=6;j++){
      a=landformForChunk(r.worldSeed,i*4,j*4,15);
      if(a?.kind==='ruins')break outer;
    }
    const x=a.centerX*4+2,z=a.centerZ*4+2;
    for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++)r.ensureData(Math.floor(x/60)+i,Math.floor(z/60)+j);
    Object.assign(p.position,{x,y:0,z:z+8});p.controlLocked=false;
    const slab='floor_slab',wall='tumu_laojie',close=(a,b)=>Math.abs(a-b)<.003;
    const aim=(ox,oy,oz,dx,dy,dz)=>{
      m.camera.position.set(x+ox,oy,z+oz);m.camera.lookAt(x+dx,dy,z+dz);m.camera.updateMatrixWorld(true);
    };
    const select=(id,n)=>{if(n)check(im.addItem('player',id,n),'grant '+id);m.selectedQuickItem=id;};
    const place=()=>{
      m.updateDeployPreview();
      const v=m.deployPreview.ghost;
      check(v.visible,'missing preview '+m.selectedQuickItem);
      const y=v.position.y-v.scale.y/2+.006,px=v.position.x,pz=v.position.z;
      const count=im.countItem('player',m.selectedQuickItem);
      m.firePlayerBullet();
      const shot=m.sentinelShots.at(-1),b=shot?.building;
      check(b&&close(b.position.y,y)&&close(b.position.x,px)&&close(b.position.z,pz),'shot and preview disagree');
      check(count===im.countItem('player',m.selectedQuickItem)+1,'ammo charge');
      return b;
    };
    select(wall,5);
    aim(0,4,8,0,0,0);
    const w=place();check(close(w.position.z,z)&&close(w.position.y,0),'ground wall');
    aim(1.85,2,7,1.85,2,0);
    const w2=place();check(close(w2.position.x,x+4),'continuous wall in flight');
    const count=im.countItem('player',wall);
    m.firePlayerBullet();check(im.countItem('player',wall)===count,'overlap charged');
    m.updateSentinelShots(4);
    select(slab,7);aim(0,3.28,7,0,3.28,0);
    const plate=place();
    check(close(plate.position.y,3.12)&&close(plate.position.z,z+2.4),'side height');
    aim(1.81,6,2.4,1.81,0,2.4);
    const ext=place();check(close(ext.position.x,x+4)&&close(ext.position.y,3.12),'slab continuation');
    m.updateSentinelShots(4);
    check(m.buildingTool.flying.size===0,'stale reservation');
    const top=r.standingHeightAt(x,z+2.4,3.44),bottom=r.standingHeightAt(x,z+2.4,0);
    check(close(top,3.44)&&close(bottom,0),'walking heights '+top+' '+bottom);
    check(close(r.placementHeightAt(x,z+2.4,3.44),top)&&close(slabCeilingAt(x,z+2.4,1),3.12),'support');
    check(close(r.placementHeightAt(x,z+2.4,3),bottom),'slab top leaked through underside');
    check(r.underRoof(x,0,z+2.4)&&!r.underRoof(x,3.44,z+2.4),'shelter');
    const key=code=>window.dispatchEvent(new KeyboardEvent('keydown',{code}));
    aim(-5,3,8,-5,3,0);m.updateDeployPreview();key('KeyV');m.updateDeployPreview();
    check(m.buildingTool.floating,'floating shortcut');
    const air=place();check(close(air.position.y,3),'floating');
    m.updateSentinelShots(4);
    const saved=registry.snapshot().filter(o=>o.type==='wall'&&o.data.variant==='slab');
    check(saved.length===3,'save length '+saved.length);
    for(const e of m.playerCovers.filter(e=>e.variant==='slab'))e.retire('mode_cleanup');
    check(!r.underRoof(x,0,z+2.4),'stale ceiling');
    check(registry.restore(saved).length===0,'restore');
    const restored=m.playerCovers.find(e=>e.variant==='slab'&&e.lifeState==='active'&&close(e.position.x,x));
    for(let i=0;i<40;i++)restored.onUpdate(.1);
    check(close(restored.position.y,3.12),'floating height lost on restore');
    select('default');aim(0,5,2.4,0,0,2.4);m.updateDeployPreview();
    key('KeyX');m.updateDeployPreview();
    check(m.buildingTool.confirm===restored,'cannot select restored slab from above');
    aim(-7,2,7,-7,2,1);m.updateDeployPreview();
    check(!m.buildingTool.confirm,'aiming away did not cancel dismantling');
    const remove=(item,material)=>{
      select('default');m.updateDeployPreview();
      const n=im.countTotal(material),len=registry.snapshot().length;
      key('KeyX');m.updateDeployPreview();
      check(m.buildingTool.confirm&&registry.snapshot().length===len,'first press '+item);
      document.getElementById('build-x').click();m.updateDeployPreview();
      check(im.countTotal(material)===n+1&&registry.snapshot().length===len-1,'refund '+item);
    };
    aim(0,1,2.4,0,4,2.4);remove(slab,'wood');
    check(!dismantle(restored,im)&&!r.underRoof(x,0,z+2.4),'repeated refund or phantom surface');
    aim(0,2,7,0,2,0);remove(wall,'raw_rock');
    check(!m.playerCovers.some(e=>e.lifeState==='active'&&e.variant==='wall'&&close(e.position.x,x)),'wall still exists');
    return {top,bottom,restored:saved.length,returned:['raw_rock','wood']};
  });
  assert.deepEqual(errors,[]);
  console.log('PASS actual building controls, preview, reservation, collision, shelter, restoration, dismantling and refund',result);
}finally{await browser?.close();await server.close();}
