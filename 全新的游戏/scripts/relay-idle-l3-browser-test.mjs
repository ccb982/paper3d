import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
const chrome=[process.env.BROWSER_PATH,process.env.CHROME_PATH,join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-relay-idle',plugins:[{name:'relay-idle-fixture',configureServer(s){s.middlewares.use('/relay-idle-test',(_req,res)=>{res.setHeader('content-type','text/html;charset=utf-8');res.end('<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><style>body{margin:0;background:#172028;color:white;font:16px sans-serif}h3{margin:12px}</style><body></body>');});},resolveId(id){if(id==='/test-three.js')return id;},load(id){if(id==='/test-three.js')return "export * from 'three'";}}],server:{host:'127.0.0.1',port:5604,strictPort:true,hmr:false,watch:null}});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox']});const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});await page.setViewport({width:960,height:920});await page.goto('http://127.0.0.1:5604/relay-idle-test');
 const results=await page.evaluate(async()=>{
   const [THREE,{RelayBeacons},{relayStyle,RELAY_STYLES},{FxRuntime}]=await Promise.all([import('/test-three.js'),import('/src/entity/RelayBeacons.ts'),import('/src/entity/RelayBeaconModel.ts'),import('/src/fx/index.ts')]);
   const scene=new THREE.Scene();scene.background=new THREE.Color('#25323b');
   const renderer=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});renderer.setSize(940,400);renderer.outputColorSpace=THREE.SRGBColorSpace;
   let shaderErrors=0;renderer.debug.onShaderError=()=>shaderErrors++;
   const lights=[new THREE.HemisphereLight(0xddeeff,0x4a3730,1.8),new THREE.DirectionalLight(0xffe3c0,2.8)];lights[1].position.set(-4,8,5);scene.add(...lights);
   const floor=new THREE.Mesh(new THREE.PlaneGeometry(200,200),new THREE.MeshStandardMaterial({color:0x43505a,roughness:.92}));floor.rotation.x=-Math.PI/2;floor.position.y=-.17;scene.add(floor);
   const cloudData=new Uint8Array(64*64*4);for(let y=0;y<64;y++)for(let x=0;x<64;x++)cloudData[(y*64+x)*4+3]=Math.max(0,Math.min(255,124+70*Math.sin(x*.21)*Math.cos(y*.3)+42*Math.sin(x*.52+y*.47)));
   const cloud=new THREE.DataTexture(cloudData,64,64);cloud.needsUpdate=true;cloud.minFilter=THREE.LinearFilter;cloud.magFilter=THREE.LinearFilter;
   const runtime=new FxRuntime({scene,renderer,studioViewportHeight:()=>400,studioCloud:()=>({current:cloud,previous:cloud,blend:1})});
   const camera=new THREE.PerspectiveCamera(45,940/400,.1,300);
   function cam(d,away=false){camera.position.set(0,8.2,d);camera.lookAt(0,3.6,away?d+40:0);camera.updateMatrixWorld();}
   cam(18);
   const view=new RelayBeacons(scene,{physics:null},runtime);
   if(!await view.materialsReady)throw Error('material atlas not loaded');
   const nodes=RELAY_STYLES.map((style,j)=>{let id;for(let i=0;i<100;i++)if(relayStyle(i+',0')===style){id=i+',0';break;}return {id,x:(j-1)*6.85,y:0,z:0,online:false};});
   const step=(dt=.35,repair)=>{view.update(nodes,repair?.node,dt,repair);runtime.update(dt,camera);renderer.render(scene,camera);};
   const leases=()=>runtime.studio?.slots.filter(s=>s.active&&s.definition?.id.startsWith('relay-'))??[];
   const capture=()=>[...view.groups.values()].map(g=>g.idle?.motion.group.children.map(m=>[m.position.toArray(),m.rotation.toArray().slice(0,3)])??[]);
   const groups=()=>[...view.groups.values()].filter(g=>!!g.idle).length;
   const shot=(title)=>{const h=document.createElement('h3');h.textContent=title;document.body.append(h);const c=document.createElement('canvas');c.width=940;c.height=400;c.getContext('2d').drawImage(renderer.domElement,0,0);document.body.append(c);};
   step();step();const damaged=leases().map(s=>s.definition.id);const prev=capture();step(.6);const moves=JSON.stringify(prev)!==JSON.stringify(capture());const visibleDamaged=leases().filter(s=>s.group.visible).length;
   shot('DAMAGED / leaking, unstable crystal, dying lantern');
   // All six authored groups must actually be accepted and sustained.
   for(const n of nodes)n.online=true;step();step();const intact=leases().map(s=>s.definition.id),visibleIntact=leases().filter(s=>s.group.visible).length;
   const next=capture();step(.6);const intactMoves=JSON.stringify(next)!==JSON.stringify(capture());shot('RESTORED / active signal, crystal resonance, glowing lantern');
   step(7);const sustained=leases().length;cam(75);step();const hysteresis=groups();cam(90);step();const far=[groups(),leases().length];
   cam(75);step();const noReenter=groups();cam(60);step();step();const reenter=[groups(),leases().length];cam(60,true);step();const culled=[groups(),leases().length];
   cam(18);step();for(const n of nodes)n.online=false;step();step();const activeRepair={node:nodes[0],ready:true,progress:.4};step(.35,activeRepair);const repairExclusive=groups()===2&&leases().length===2&&!!view.active;
   view.dispose();const clean=[leases().length,view.groups.size];runtime.dispose();renderer.dispose();cloud.dispose();
   return {damaged,intact,moves,intactMoves,visibleDamaged,visibleIntact,sustained,hysteresis,far,noReenter,reenter,culled,repairExclusive,clean,shaderErrors};
 });
 mkdirSync('.tmp',{recursive:true});await page.screenshot({path:'.tmp/relay-idle-l3.png',fullPage:true});console.log(results);
 assert.equal(results.damaged.length,3);assert.equal(results.intact.length,3);assert.ok(results.moves&&results.intactMoves);
 assert.equal(results.visibleDamaged,3);assert.equal(results.visibleIntact,3);assert.equal(results.sustained,3);assert.equal(results.hysteresis,3);assert.deepEqual(results.far,[0,0]);assert.equal(results.noReenter,0);assert.deepEqual(results.reenter,[3,3]);assert.deepEqual(results.culled,[0,0]);assert.ok(results.repairExclusive);assert.deepEqual(results.clean,[0,0]);assert.equal(results.shaderErrors,0);assert.deepEqual(errors,[]);
 console.log('PASS six actual Studio loops, L3 entry/exit, motion, repair exclusivity, release and shaders');
}finally{await browser?.close();await server.close();}
