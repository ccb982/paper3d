import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
const path=[process.env.BROWSER_PATH,'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(path);
const server=await createServer({cacheDir:'node_modules/.vite-disaster-studio-qa',server:{host:'127.0.0.1',port:5474,strictPort:true,open:false,hmr:false,watch:null},plugins:[{name:'disaster-studio-qa',configureServer(s){s.middlewares.use('/disaster-studio',(_req,res)=>{res.setHeader('Content-Type','text/html');res.end('<body style="margin:0"></body>');});}}]});
let browser;
try{
 await server.listen();mkdirSync('.dbg',{recursive:true});
 browser=await puppeteer.launch({executablePath:path,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],protocolTimeout:180000});
 for(const mobile of [false,true]){
  const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'&&/shader|webgl|invalid|exception/i.test(m.text()))errors.push(m.text().slice(0,1800));});
  await page.setViewport({width:800,height:450,hasTouch:mobile});
  await page.goto('http://127.0.0.1:5474/disaster-studio?touch='+Number(mobile));
  const r=await page.evaluate(async()=>{
   const T=await import('/node_modules/three/build/three.module.js');
   const {FxRuntime}=await import('/src/fx/index.ts');
   const {CloudSolver}=await import('/src/services/render/CloudSolver.ts');
   const cloud=await import('/src/services/fx/cloudNoise.ts');
   const {MeteorView}=await import('/src/services/fx/MeteorView.ts');
   const {BlizzardView}=await import('/src/services/fx/BlizzardView.ts');
   const {SkyDome}=await import('/src/services/render/SkyDome.ts');
   const {SunCycle}=await import('/src/services/render/SunCycle.ts');
   const {ImpactHaze}=await import('/src/services/render/ImpactHaze.ts');
   const {buildVisibility}=await import('/src/services/visibility.ts');
   const {blizzardAt}=await import('/src/systems/world/Blizzard.ts');
   const {poisonAtmosphere,withPoisonAtmosphere}=await import('/src/services/render/PoisonAtmosphere.ts');
   const scene=new T.Scene(),renderer=new T.WebGLRenderer({antialias:true,preserveDrawingBuffer:true}),cam=new T.PerspectiveCamera(58,800/450,.1,600);
   renderer.setSize(800,450);document.body.append(renderer.domElement);
   const solver=new CloudSolver(renderer);
   solver.setHour(13);solver.reset();for(let i=0;i<6;i++)solver.update(.6);
   cloud.setCloudNoiseSource(()=>({current:solver.getCurrentTexture(),previous:solver.getPrevTexture(),blend:solver.getBlend()}));
   cloud.syncCloudMaterialUniforms();
   const sky=new SkyDome();sky.attach(scene);const sun=new SunCycle();sun.reset(13,50);const optics=new ImpactHaze();
   sky.setCloudTextures(solver.getPrevTexture(),solver.getCurrentTexture(),solver.getBlend());
   const setSky=(amount,seconds)=>{optics.strength=amount;sky.setImpactHaze(amount,seconds);const light=optics.sun(sun.current);sky.update({x:0,y:0,z:0},light,sun.moon,optics.sky(sun.sky,light.daylight));};
   setSky(0,0);
   const ground=new T.Mesh(new T.PlaneGeometry(500,500),new T.MeshBasicMaterial({color:0x55514e}));ground.rotation.x=-Math.PI/2;scene.add(ground);
   scene.fog=new T.Fog(0xaac5df,80,200);
   const runtime=new FxRuntime({scene,renderer,studioViewportHeight:()=>450,studioCloud:cloud.getCloudNoiseFrame});
   const meteor=new MeteorView(scene,()=>0,runtime);
   const strike={id:'test',x:0,y:0,z:0,dx:28,dz:-14,rise:65,radius:10,at:9};
   const state=(age)=>({age,strikes:[strike],impacted:age>=9?1:0,smokeAge:Math.max(0,age-9)});
   const active=()=>runtime.studio?.slots.filter(s=>s.active).map(s=>({id:s.definition.id,visible:s.group.visible,clock:s.clock.value,cloud:s.batches.every(b=>b.mesh.material.uniforms.uCur.value===solver.getCurrentTexture()&&b.mesh.material.uniforms.uPrev.value===solver.getPrevTexture())}))??[];
   const aim=(x,y,z,px,py,pz)=>{cam.position.set(px,py,pz);cam.lookAt(x,y,z);cam.updateMatrixWorld();};
   const render=(age,dt=.016)=>{
    const vis=buildVisibility(cam);meteor.update(state(age),vis);runtime.update(dt,cam,vis,true);withPoisonAtmosphere(scene,()=>renderer.render(scene,cam));
    return {active:active(),err:renderer.getContext().getError(),calls:renderer.info.render.calls};
   };
   // Exact in-game fire renderer, same dynamic cloud texture and approved smoke source.
   aim(0,1.5,0,-2.8,2.1,3.2);
   const fire=runtime.spawn({kind:'studio',groupId:'volume-fire-demo',x:0,y:0,z:0,scale:1.15,seed:137,sustain:true,space:'upright'});
   for(let i=0;i<10;i++)runtime.update(.18,cam,buildVisibility(cam),true);
   renderer.render(scene,cam);
   const reference={active:fire.active,visible:fire.visible,err:renderer.getContext().getError(),image:renderer.domElement.toDataURL('image/png')};fire.dispose();
   aim(0,12,0,-24,5,20);
   const flight=render(8.3);
   aim(0,4,0,-27,7,22);setSky(.55,1);
   const impact=render(9.68);
   window.snapImpact=()=>{renderer.render(scene,cam);return renderer.getContext().getError();};
   let props=false;
   window.snapFog=(age,dt,outside=false)=>{
    if(!props){props=true;
      for(let x=-72;x<=72;x+=12)for(let z=-72;z<=72;z+=19){
        if(Math.abs(x)<8&&Math.abs(z)<8)continue;
        const h=1.5+(Math.abs(x+z)%9)*.35;
        const box=new T.Mesh(new T.BoxGeometry(3,h,3),new T.MeshBasicMaterial({color:0x747c82}));
        box.position.set(x,h/2,z);scene.add(box);
      }
    }
    if(outside)aim(0,1,0,-96,11,0);else aim(0,2,0,-26,5,20);
    setSky(.55,age-9);
    const result=render(age,dt);
    const fog=runtime.studio.slots.filter(s=>s.active&&s.definition?.id==='disaster-meteor-poison').map(s=>({lease:s.id,x:s.group.position.x,z:s.group.position.z,scale:s.group.scale.x,height:s.group.scale.y,extent:s.worldExtent,strength:s.strength,colors:s.definition.rows.map(r=>r.look.color),visible:s.group.visible}));
    return {...result,fog,atmosphere:poisonAtmosphere.value,restored:[scene.fog.near,scene.fog.far]};
   };
   window.snapSmoke=()=>{aim(4,17,-2,-32,12,29);setSky(.85,35);return render(54,.016);};
   window.snapSnow=()=>{
    meteor.dispose();setSky(0,0);
    const map={surfaceHeightAtFor:()=>0,underRoof:()=>false};
    const vegetation={frozen:()=>{}};
    const snow=new BlizzardView(scene,map,vegetation,runtime);
    const player={position:{x:0,y:0,z:0}},ship={position:{x:1000,y:0,z:0}};
    aim(0,2,0,-8,4,12);const vis=buildVisibility(cam);
    snow.update(48,blizzardAt(48),false,vis,player,ship,new Set(),{pool:{count:0}});setSky(0,0);
    runtime.update(.2,cam,vis,true);renderer.render(scene,cam);
    const out={active:active(),visible:snow.drifts.visible,err:renderer.getContext().getError()};
    window.cleanup=()=>{snow.dispose();runtime.update(.1,cam,vis,true);const n=active().length;runtime.dispose();solver.dispose();return n;};
    return out;
   };
   return {reference,flight,impact,rockCloud:meteor.slots[0].high.material.uniforms.uCloudCur.value===solver.getCurrentTexture(),skyCloud:sky.skyMat.uniforms.uCloudCurTex.value===solver.getCurrentTexture(),groups:runtime.studioGroups.filter(g=>g.id.startsWith('disaster-')).length};
  });
  const {image,...reference}=r.reference;writeFileSync('.dbg/disaster-studio-reference-'+Number(mobile)+'.png',Buffer.from(image.split(',')[1],'base64'));r.reference=reference;
  console.log(mobile?'mobile':'desktop',r);assert.ok(reference.active&&reference.visible&&reference.err===0);
  assert.ok(r.groups===5&&r.rockCloud&&r.skyCloud);
  assert.ok(r.flight.active.some(s=>s.id==='disaster-meteor-entry'&&s.visible&&s.cloud));
  assert.ok(r.impact.active.some(s=>s.id==='disaster-meteor-impact'&&s.visible&&s.cloud));
  assert.equal(r.flight.err,0);assert.equal(r.impact.err,0);
  await page.screenshot({path:'.dbg/disaster-studio-impact-'+Number(mobile)+'.png'});
  const early=await page.evaluate(()=>window.snapFog(19,9.32));assert.ok(early.fog.length&&early.err===0);
  await page.screenshot({path:'.dbg/poison-early-'+Number(mobile)+'.png'});
  const peak=await page.evaluate(()=>window.snapFog(54,35));assert.ok(peak.fog.length>=4&&peak.err===0);
  assert.ok(peak.fog.some(p=>p.visible)&&peak.fog.every(p=>p.scale<=26&&p.height<=9.001));
  assert.ok(new Set(peak.fog.map(p=>p.x.toFixed(1)+':'+p.z.toFixed(1))).size>=4);
  assert.ok(peak.fog.every(p=>p.colors.every(c=>parseInt(c.slice(5),16)>parseInt(c.slice(3,5),16))));
  assert.ok(peak.atmosphere>.7&&early.atmosphere<.05);assert.deepEqual(peak.restored,[80,200]);
  await page.screenshot({path:'.dbg/poison-peak-'+Number(mobile)+'.png'});
  const smoke=await page.evaluate(()=>window.snapSmoke());console.log('smoke',smoke);assert.ok(smoke.active.some(s=>s.id==='disaster-meteor-poison'&&s.visible&&s.cloud));assert.equal(smoke.err,0);assert.ok(!smoke.active.some(s=>s.id==='disaster-meteor-impact'));
  await page.screenshot({path:'.dbg/disaster-studio-smoke-'+Number(mobile)+'.png'});
  const exterior=await page.evaluate(()=>window.snapFog(55,1,true));assert.ok(exterior.err===0&&exterior.fog.length>=2&&exterior.atmosphere<.15);
  await page.screenshot({path:'.dbg/poison-exterior-'+Number(mobile)+'.png'});
  const late=await page.evaluate(()=>window.snapFog(117,63));assert.ok(late.fog.length&&late.err===0);
  assert.ok(late.atmosphere<peak.atmosphere&&Math.max(...late.fog.map(p=>p.strength))<Math.max(...peak.fog.map(p=>p.strength)));
  await page.screenshot({path:'.dbg/poison-late-'+Number(mobile)+'.png'});
  const gone=await page.evaluate(()=>window.snapFog(128,11));assert.equal(gone.fog.length,0);assert.equal(gone.atmosphere,0);assert.equal(gone.err,0);
  console.log('poison field',{early:early.fog.length,peak:peak.fog.length,exterior:exterior.fog.length,late:late.fog.length,atmosphere:peak.atmosphere,clear:gone.fog.length});
  const snow=await page.evaluate(()=>window.snapSnow());console.log('snow',snow);assert.ok(snow.visible&&snow.active.some(s=>s.id==='disaster-blizzard-drift'&&s.visible&&s.cloud));assert.equal(snow.err,0);
  await page.screenshot({path:'.dbg/disaster-studio-snow-'+Number(mobile)+'.png'});
  assert.equal(await page.evaluate(()=>window.cleanup()),0);assert.deepEqual(errors,[]);await page.close();
 }
 console.log('PASS real cloud texture identity, ABI6 storm composition, phase transfer, PC/mobile rendering and cleanup');
}finally{await browser?.close();await server.close();}
