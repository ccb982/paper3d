import assert from 'node:assert/strict';
import {existsSync,mkdirSync} from 'node:fs';
import puppeteer from 'puppeteer-core';
import {createServer} from 'vite';
const chrome=[process.env.BROWSER_PATH,process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const mobile=process.argv.includes('--touch');
const server=await createServer({cacheDir:'node_modules/.vite-relay-material-test',plugins:[{name:'relay-material-preview',configureServer(s){s.middlewares.use('/relay-material-preview',(_req,res)=>{res.setHeader('content-type','text/html;charset=utf-8');res.end('<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><style>body{margin:0;background:#151e25;color:#dae7e9;font:15px system-ui}h2{margin:12px 16px}section{display:flex;gap:8px;margin:8px}figure{margin:0;text-align:center}figcaption{padding:5px}canvas{display:block}</style><body></body>');});},resolveId(id){if(id==='/test-three.js')return id;},load(id){if(id==='/test-three.js')return "export * from 'three'";}}],server:{host:'127.0.0.1',port:5608,strictPort:true,hmr:false,watch:null}});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox']});const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});await page.setViewport({width:1250,height:1200});await page.goto('http://127.0.0.1:5608/relay-material-preview?touch='+(mobile?1:0));
 const result=await page.evaluate(async()=>{
   const [THREE,{RelayBeacons,relaySupportTop},{RELAY_STYLES,relayStyle},{FxFrame},{RELAY_SIZE_SCALE}]=await Promise.all([import('/test-three.js'),import('/src/entity/RelayBeacons.ts'),import('/src/entity/RelayBeaconModel.ts'),import('/src/fx/runtime/FxFrame.ts'),import('/src/config/relayGeometry.ts')]);
   const scene=new THREE.Scene();scene.background=new THREE.Color('#26343e');
   const renderer=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});renderer.setSize(400,530);renderer.setPixelRatio(1);renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.ACESFilmicToneMapping;
   let shaderErrors=0;renderer.debug.onShaderError=()=>shaderErrors++;
   const lights=[new THREE.HemisphereLight(0xddeeff,0x40382c,2.2),new THREE.DirectionalLight(0xffe6cb,3.4),new THREE.DirectionalLight(0x9edaff,2.0)];
   lights[1].position.set(-5,10,7);lights[2].position.set(6,4,-5);scene.add(...lights);
   const floor=new THREE.Mesh(new THREE.PlaneGeometry(80,80),new THREE.MeshStandardMaterial({color:0x45515b,roughness:.9}));floor.rotation.x=-Math.PI/2;floor.position.y=-.31;scene.add(floor);
   const camera=new THREE.OrthographicCamera(-3.45,3.45,4.85,-4.85,.1,100);camera.position.set(7.6,6.8,12);camera.lookAt(0,4.0,0);camera.updateMatrixWorld();
   const view=new RelayBeacons(scene,{physics:null});if(!await view.materialsReady)throw Error('No texture');
   const {loadRelayMaterialAtlas}=await import('/src/entity/RelayMaterialAtlas.ts');
   const {ftxPrepareStats}=await import('/src/vendor/player/core/ftxPrepareClient.ts');
   const sharedAtlas=await loadRelayMaterialAtlas();const records=[];
   const details=document.createElement('div');details.id='normal-detail';
   const rows=[false,true].map(on=>{const h=document.createElement('h2');h.textContent=on?'WITH FTX RESIDUAL NORMAL':'ALBEDO ONLY / NORMAL DISABLED';details.append(h);const row=document.createElement('section');details.append(row);return row;});
   for(const online of [false,true]){
     const title=document.createElement('h2');title.textContent=online?'RESTORED / 5.69 m':'DAMAGED / LARGE LANDMARK';document.body.append(title);
     const row=document.createElement('section');document.body.append(row);
     for(const style of RELAY_STYLES){
       let id;for(let i=0;i<100;i++)if(relayStyle(i+',0')===style){id=i+',0';break;}
       const node={id,x:0,y:0,z:0,online};
       view.update([node],undefined,0.35);
       const g=view.groups.get(id);
       renderer.render(scene,camera);
       const gl=renderer.getContext(),before=new Uint8Array(400*530*4),after=new Uint8Array(before.length);gl.readPixels(0,0,400,530,gl.RGBA,gl.UNSIGNED_BYTE,before);
       view.presentIdle(.35,new FxFrame(camera,530));renderer.render(scene,camera);gl.readPixels(0,0,400,530,gl.RGBA,gl.UNSIGNED_BYTE,after);
       let changed=0;for(let i=0;i<before.length;i+=4)if(Math.abs(before[i]-after[i])+Math.abs(before[i+1]-after[i+1])+Math.abs(before[i+2]-after[i+2])>12)changed++;
       const normal=g.body.material.normalMap;
       // Identical pose, lighting, material and albedo. Turn off *only* the
       // residual normal to measure its own visible contribution.
       g.body.material.normalMap=null;g.body.material.needsUpdate=true;renderer.render(scene,camera);
       const withoutNormal=new Uint8Array(before.length);gl.readPixels(0,0,400,530,gl.RGBA,gl.UNSIGNED_BYTE,withoutNormal);
       let normalPixels=0;for(let i=0;i<after.length;i+=4)if(Math.abs(after[i]-withoutNormal[i])+Math.abs(after[i+1]-withoutNormal[i+1])+Math.abs(after[i+2]-withoutNormal[i+2])>8)normalPixels++;
       g.body.material.normalMap=normal;g.body.material.needsUpdate=true;renderer.render(scene,camera);
       const fg=document.createElement('figure'),c=document.createElement('canvas');c.width=400;c.height=530;c.getContext('2d').drawImage(renderer.domElement,0,0);fg.append(c);const cap=document.createElement('figcaption');cap.textContent=style.toUpperCase();fg.append(cap);row.append(fg);
       if(online){
         const cameraPos=camera.position.clone(),cameraRot=camera.quaternion.clone(),bounds=[camera.left,camera.right,camera.top,camera.bottom];
         camera.left=-1.75;camera.right=1.75;camera.top=2.32;camera.bottom=-2.32;
         const center=style==='chinese'?4.08:style==='arcane'?2.72:2.55;
         camera.position.set(4.6,center+1.65,7.3);camera.lookAt(0,center,0);camera.updateProjectionMatrix();camera.updateMatrixWorld();
         for(let n=0;n<2;n++){
           g.body.material.normalMap=n?normal:null;g.body.material.needsUpdate=true;renderer.render(scene,camera);
           const fig=document.createElement('figure'),canvas=document.createElement('canvas');canvas.width=400;canvas.height=530;canvas.getContext('2d').drawImage(renderer.domElement,0,0);fig.append(canvas);
           const c=document.createElement('figcaption');c.textContent=style.toUpperCase();fig.append(c);rows[n].append(fig);
         }
         g.body.material.normalMap=normal;g.body.material.needsUpdate=true;camera.position.copy(cameraPos);camera.quaternion.copy(cameraRot);[camera.left,camera.right,camera.top,camera.bottom]=bounds;camera.updateProjectionMatrix();camera.updateMatrixWorld();
       }
       // Change IOR only, across all opaque dielectric pieces in the exact
       // same pose. Confirms the per-part profile reaches the physical BRDF.
       const meshes=[g.body,...(g.idle?.motion.group.children??[])],saved=[];
       for(const mesh of meshes){
         const attr=mesh.geometry.getAttribute('relaySurface');if(!attr)continue;
         const arr=attr.array.slice();saved.push([attr,arr]);
         for(let k=0;k<attr.count;k++)if(attr.getZ(k)<.1)attr.setW(k,2.15);
         attr.needsUpdate=true;
       }
       renderer.render(scene,camera);const iorp=new Uint8Array(before.length);gl.readPixels(0,0,400,530,gl.RGBA,gl.UNSIGNED_BYTE,iorp);
       let iorPixels=0;for(let i=0;i<after.length;i+=4)if(Math.abs(after[i]-iorp[i])+Math.abs(after[i+1]-iorp[i+1])+Math.abs(after[i+2]-iorp[i+2])>5)iorPixels++;
       for(const [attr,arr] of saved){attr.array.set(arr);attr.needsUpdate=true;}
       const uv=g.body.geometry.attributes.uv,profile=g.body.geometry.attributes.relaySurface,tiles=new Set(),iors=new Set();
       let maxUv=0;for(let i=0;i<uv.count;i++){maxUv=Math.max(maxUv,uv.getX(i),uv.getY(i));tiles.add(Math.round(profile.getX(i)));iors.add(profile.getW(i).toFixed(2));}
       records.push({iorPixels,maxUv,tiles:[...tiles],iors:[...iors],style,online,scale:g.group.scale.x,top:relaySupportTop(style,online),atlas:g.body.material.map?.image?.width,atlasHeight:g.body.material.map?.image?.height,physical:g.body.material.isMeshPhysicalMaterial,profile:g.body.geometry.getAttribute('relaySurface').count>0,normal:!!g.body.material.normalMap,normalFormat:g.body.material.normalMap?.format,normalPixels,changed});
       view.update([],undefined,0);
     }
   }
   document.body.append(details);
   const atlas=view.detail.map;
   const shared=atlas===sharedAtlas.color&&!view.detail.roughnessMap&&!view.detail.metalnessMap&&view.detail.normalMap===sharedAtlas.normal;
   const workerJobs=ftxPrepareStats.materialJobs,relief=sharedAtlas.relief;
   view.dispose();renderer.dispose();
   return {records,shaderErrors,shared,workerJobs,relief,scale:RELAY_SIZE_SCALE};
 });
 mkdirSync('.tmp',{recursive:true});const detail=await page.$('#normal-detail');if(!mobile)await detail.screenshot({path:'.tmp/relay-residual-normal-ab.png'});
 await page.evaluate(()=>document.querySelector('#normal-detail').remove());
 await page.screenshot({path:mobile?'.tmp/relay-material-mobile.png':'.tmp/relay-material-closeup.png',fullPage:true});console.log(JSON.stringify(result,null,2));
 assert.equal(result.shaderErrors,0);assert.equal(result.shared,true);assert.equal(result.workerJobs,1);assert.ok(result.relief.variedPixels/result.relief.occupiedPixels>.05);assert.deepEqual(errors,[]);
 for(const record of result.records){assert.equal(record.scale,1.8);assert.equal(record.atlas,1024);assert.equal(record.atlasHeight,512);assert.ok(record.normal&&record.physical&&record.profile&&record.changed>1000&&record.normalPixels>100,JSON.stringify(record));if(record.online)assert.ok(Math.abs(record.top-5.688)<.01);}
 assert.ok(result.records.filter(r=>r.online&&['arcane','chinese'].includes(r.style)).every(r=>r.iorPixels>50&&r.iors.length>=3&&r.maxUv>1.5));
 console.log('PASS one shared FTX, tiled UVs, physical IOR A/B, residual normals, native worker, six models');
}finally{await browser?.close();await server.close();}
