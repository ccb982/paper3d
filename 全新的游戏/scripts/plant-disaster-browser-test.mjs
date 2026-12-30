// Run with BROWSER_PATH pointing to a local Chromium binary. Exercises real
// FTX cards, GPU buffers, temperature, visual pools and streaming without a save.
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';

const server=await createServer({
  cacheDir:'node_modules/.vite-plant-test',server:{host:'127.0.0.1',port:5791,open:false,hmr:false,watch:null},
  plugins:[{name:'plant-test',configureServer(s){
    s.middlewares.use('/weather-check',(_,res)=>{res.setHeader('Content-Type','text/html');res.end('<link rel="icon" href="data:,"><body style="margin:0"></body>');});
  }}],
});
let browser;
try{
  await server.listen();mkdirSync('.dbg',{recursive:true});
  browser=await puppeteer.launch({executablePath:process.env.BROWSER_PATH,headless:true,
    args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],protocolTimeout:180000});
  for(const mobile of [false,true]){
    const page=await browser.newPage(),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('console',m=>{if(m.type()==='error')errors.push((m.location().url+' '+m.text()).slice(0,1300));});
    await page.setViewport({width:800,height:450,hasTouch:mobile});
    await page.goto(server.resolvedUrls.local[0]+'weather-check?touch='+Number(mobile));
    const initial=await page.evaluate(async()=>{
      const root=await import('/src/services/map/decor/MapEntityDecorBase.ts');
      const {ChunkManager}=await import('/src/services/map/ChunkManager.ts');
      const {PlantEnvironment}=await import('/src/services/map/decor/PlantEnvironment.ts');
      const {RasterMap,chunkKeyOf}=await import('/src/services/map/RasterMap.ts');
      const {FtxAsset}=await import('/src/vendor/player/FtxAsset.ts');
      const {BlizzardView}=await import('/src/services/fx/BlizzardView.ts');
      const {MeteorView}=await import('/src/services/fx/MeteorView.ts');
      const {blizzardAt}=await import('/src/systems/world/Blizzard.ts');
      const {buildVisibility}=await import('/src/services/visibility.ts');
      const {SceneFirePool}=await import('/src/services/fx/SceneFirePool.ts');
      const {FxRuntime}=await import('/src/fx/index.ts');
      const T=await import('/node_modules/three/build/three.module.js');
      const scene=new T.Scene(),map=new RasterMap(745),reg=new Map();
      map.beginDay(1);
      const camera=new T.PerspectiveCamera(52,800/450,.1,320);
      camera.position.set(8,3.1,13);camera.lookAt(8,1.7,4);
      const renderer=new T.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});
      renderer.setSize(800,450);document.body.append(renderer.domElement);
      const ground=new T.Mesh(new T.PlaneGeometry(200,200),new T.MeshBasicMaterial({color:0x69584d}));
      ground.rotation.x=-Math.PI/2;scene.add(ground);
      scene.background=new T.Color(0x829bb1);scene.fog=new T.Fog(0xacc5de,36,200);
      const fx=new FxRuntime({scene,renderer,studioViewportHeight:()=>renderer.domElement.height}),fires=new SceneFirePool();
      const veg=new PlantEnvironment(scene,map,reg);
      const keys=['young_tree','herb_grass','flower_bloom','berry_bush'];
      for(const [i,name] of ['树','草','花','浆果丛'].entries()){
        root.setPropAtlas(keys[i],await FtxAsset.load(encodeURI('/textures/'+name+'.ftx3.gz'),{baseFormat:'u8'}));
      }
      root.attachPlantBatchRoot(scene);
      const plans=keys.map((propKey,i)=>({propKey,x:3.4+3*i,y:0,z:4,rotY:.3,scale:1.25,variant:i}));
      const ctx={cx:0,cz:0,originX:0,originZ:0,planIdx:[1,3,6,7]};
      const make=()=>{
        const layer=root.buildPropLayer(plans,ctx);
        const list=plans.map((p,i)=>({...p,key:p.propKey,cx:0,cz:0,index:ctx.planIdx[i],h:root.plantHeight(root.mapDecorByKey(p.propKey),p)}));
        reg.set(chunkKeyOf(0,0),list);
        for(const p of list)veg.attach(p);
        return layer;
      };
      let layer=make();
      const snow=new BlizzardView(scene,map,veg,fx);
      const vis=buildVisibility(camera);
      const frame=dt=>{
        veg.update(dt,fires,{count:0,heatRevision:0},fx,vis);
        fx.update(dt,camera,vis,true);renderer.render(scene,camera);
        const state=keys.map(key=>{
          const mesh=scene.getObjectByName('plantBatch:'+key);
          // A replacement segment may be allocated before the old one is released.
          const slots=Array.from({length:mesh.count},(_,i)=>i).filter(i=>mesh.instanceMatrix.array[i*16+5]>0);
          if(slots.length!==1)throw Error(key+' has '+slots.length+' live instances');
          const offset=slots[0]*2;
          return Array.from(mesh.geometry.getAttribute('aCondition').array.slice(offset,offset+2));
        });
        return {state,fireCount:scene.getObjectByName('SharedFireDepthSorted')?.count??0,error:renderer.getContext().getError(),calls:renderer.info.render.calls};
      };
      const player={position:{x:16,y:0,z:3}},ship={position:{x:1000,y:0,z:0}};
      window.shelter=()=>{
        const age=68,weather=blizzardAt(age);
        snow.update(age,weather,true,vis,player,ship,new Set(),{pool:{count:0}});
        return !snow.snow.visible&&!snow.drifts.visible;
      };
      window.snow=age=>{
        const weather=blizzardAt(age);
        veg.setCold(weather.ice);
        snow.update(age,weather,false,vis,player,ship,new Set(),{pool:{count:0}});
        ground.material.color.setHex(0xb4c8da);
        return frame(.2);
      };
      window.blast=()=>{
        veg.setCold(0);snow.hide();snow.dispose();
        ground.material.color.setHex(0x463531);
        veg.blast({x:7,y:0,z:4,radius:3},true);
        frame(.2);return frame(.25);
      };
      window.rebuild=()=>{
        root.unregisterPlantGustChunk(0,0);
        const old=layer;layer=make();
        old.traverse(o=>o.userData.decorDispose?.());
        frame(.3);return frame(.4);
      };
      // Force a growth of the shared geometry and a visibility round trip.
      window.expand=()=>{
        const more=Array.from({length:80},(_,i)=>({...plans[0],x:i%10*4,z:Math.floor(i/10)*4}));
        const newLayer=root.buildPropLayer(more,{cx:1,cz:0,originX:60,originZ:0,planIdx:more.map((_,i)=>i)});
        newLayer.traverse(o=>o.userData.decorDispose?.());
        root.setPlantChunkVisible(0,0,false);
        root.setPlantChunkVisible(0,0,true);
        return frame(0).state;
      };
      // During a budgeted rebuild the old cards remain on screen. Exercise the
      // actual teardown path with a minimal manager and no physical bodies.
      window.queueTerrain=()=>{
        const chunks=Object.assign(Object.create(ChunkManager.prototype),{
          propRegistry:reg,propBodies:new Map(),apronBodies:new Map(),
        });
        chunks.teardownDecorOnly(chunkKeyOf(0,0),layer,false);
      };
      window.redraw=frame;
      window.nextDay=(day=2)=>{
        if('plantDamage' in map.exportPersistState())throw Error('plant state leaked into world save');
        map.beginDay(day);
        return window.rebuild();
      };
      window.chain=()=>{
        fires.ignite(plans[0].x,0,plans[0].z);
        const first=frame(.25);fires.clear();
        const second=frame(1.21);
        const third=frame(1.21);
        const lit=frame(.8);return {first,second,third,lit,logicalFires:fires.burningCount};
      };
      window.shower=()=>{
        const meteor=new MeteorView(scene,()=>0,fx);
        const strikes=[{x:8,y:0,z:-12,dx:53,dz:12,rise:105,radius:9,at:9}];
        for(const age of [8.6,9.58,11.2,33]){
          meteor.update({age,strikes,smokeAge:Math.max(0,age-9)},vis);
          fx.update(.16,camera,vis,true);renderer.render(scene,camera);
        }
        meteor.dispose();veg.dispose();
        return !scene.getObjectByName('disaster:meteor')&&!scene.getObjectByName('vegetation:splinters');
      };
      return frame(.1);
    });
    assert.deepEqual(initial.state,Array(4).fill([1,0]));
    const snap=async(label,act)=>{
      const result=await page.evaluate(act);
      assert.equal(result.error,0);
      assert.equal(result.fireCount,Number(label==='hit'||label==='burn'||label==='ember'),label+' visible fire count');
      await page.screenshot({path:'.dbg/vegetation-'+label+(mobile?'-touch':'')+'.png'});
      return result.state;
    };
    await snap('wind',()=>window.snow(26));
    const frozen=await snap('frozen',()=>window.snow(68));
    assert.deepEqual(frozen,Array(4).fill([255,0]));
    assert.equal(await page.evaluate(()=>window.shelter()),true);
    assert.deepEqual(await page.evaluate(()=>window.expand()),frozen);
    const hit=await snap('hit',()=>window.blast());
    assert.ok(hit[0][1]>0&&hit[0][1]<255);assert.equal(hit[1][1],255);assert.equal(hit[2][1],255);assert.equal(hit[3][1],0);
    const rebuilt=await snap('burn',()=>window.rebuild());
    assert.ok(rebuilt[0][1]>hit[0][1]);assert.equal(rebuilt[1][1],255);
    assert.deepEqual(await page.evaluate(()=>window.expand()),rebuilt);
    await page.evaluate(()=>window.queueTerrain());
    const ember=await snap('ember',()=>window.redraw(5.5));
    assert.ok(ember[0][1]>rebuilt[0][1]&&ember[0][1]<255);
    assert.equal((await snap('char',()=>window.redraw(17)))[0][1],255);
    assert.deepEqual((await page.evaluate(()=>window.nextDay())).state,initial.state);
    const chain=await page.evaluate(()=>window.chain());
    console.log('Chain shared flame counts',chain.first.fireCount,chain.second.fireCount,chain.third.fireCount);
    assert.ok(chain.first.state[0][1]>0);assert.equal(chain.first.state[1][1],0);
    assert.ok(chain.second.state[1][1]>0&&chain.second.state[2][1]>0);assert.equal(chain.second.state[3][1],0);
    assert.ok(chain.third.state.every(p=>p[1]>0));assert.equal(chain.logicalFires,0);
    assert.ok(chain.third.fireCount>=3);assert.equal(chain.lit.fireCount,4);
    await page.screenshot({path:'.dbg/vegetation-chain-'+(mobile?'touch':'desktop')+'.png'});
    const reset=await page.evaluate(()=>window.nextDay(3));assert.deepEqual(reset.state,initial.state);assert.equal(reset.fireCount,0);
    assert.equal(await page.evaluate(()=>window.shower()),true);
    assert.deepEqual(errors,[]);
    console.log('PASS',mobile?'touch':'desktop','plant buffer growth, wind, shelter, frost, blast, burning through pending rebuilds, day reset and meteor shaders');
    await page.close();
  }
}finally{await browser?.close();await server.close();}
