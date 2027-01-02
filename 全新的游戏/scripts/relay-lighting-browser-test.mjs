import assert from 'node:assert/strict';
import {existsSync,mkdirSync} from 'node:fs';
import puppeteer from 'puppeteer-core';
import {createServer} from 'vite';
const chrome=[process.env.BROWSER_PATH,process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-relay-light-test',plugins:[{name:'relay-light-test',configureServer(s){s.middlewares.use('/relay-lighting-test',(_req,res)=>{res.setHeader('content-type','text/html;charset=utf-8');res.end('<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><style>body{background:#151e25;margin:0;color:#e6eced;font:14px system-ui}h2{margin:10px}section{display:flex;gap:5px;padding:8px}figure{margin:0;text-align:center}figcaption{padding:7px}canvas{display:block}</style><body></body>');});},resolveId(id){if(id==='/test-three.js')return id;},load(id){if(id==='/test-three.js')return "export * from 'three'";}}],server:{host:'127.0.0.1',port:5610,strictPort:true,hmr:false,watch:null}});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox']});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});await page.setViewport({width:1240,height:1000});await page.goto('http://127.0.0.1:5610/relay-lighting-test');
 const result=await page.evaluate(async()=>{
   const [THREE,{RelayBeacons},{RELAY_STYLES,relayStyle},{FxFrame},{gameLights,LIGHT_TUNING},{SunCycle}]=await Promise.all([import('/test-three.js'),import('/src/entity/RelayBeacons.ts'),import('/src/entity/RelayBeaconModel.ts'),import('/src/fx/runtime/FxFrame.ts'),import('/src/services/render/GameLights.ts'),import('/src/services/render/SunCycle.ts')]);
   const scene=new THREE.Scene();scene.background=new THREE.Color('#26343e');gameLights.setup(scene);gameLights.setOutdoor(true);
   const renderer=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});renderer.setSize(198,270);renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=LIGHT_TUNING.exposure;
   let shaderErrors=0;renderer.debug.onShaderError=()=>shaderErrors++;
   const floor=new THREE.Mesh(new THREE.PlaneGeometry(220,220),new THREE.MeshStandardMaterial({color:0x45515b,roughness:.9}));floor.rotation.x=-Math.PI/2;floor.position.y=-.31;scene.add(floor);
   const camera=new THREE.OrthographicCamera(-3.45,3.45,4.7,-4.7,.1,200);camera.position.set(7.6,6.8,12);camera.lookAt(0,3.8,0);camera.updateMatrixWorld();
   const view=new RelayBeacons(scene,{physics:null});if(!await view.materialsReady)throw Error('No atlas');
   const cycle=new SunCycle(),records=[];
   const gl=renderer.getContext(),read=()=>{renderer.render(scene,camera);const data=new Uint8Array(198*270*4);gl.readPixels(0,0,198,270,gl.RGBA,gl.UNSIGNED_BYTE,data);return data;};
   const luma=(p,i)=>.2126*p[i]+.7152*p[i+1]+.0722*p[i+2];
   for(const hour of [8,12,20]){
     cycle.reset(hour,0,1);gameLights.follow({x:0,y:0,z:0},cycle.current,cycle.moon);
     const title=document.createElement('h2');title.textContent=hour+':00 / real game SunCycle & GameLights: before | after';document.body.append(title);
     const row=document.createElement('section');document.body.append(row);
     for(const style of RELAY_STYLES)for(const online of [false,true]){
       let id;for(let i=0;i<100;i++)if(relayStyle(i+',0')===style){id=i+',0';break;}
       const node={id,x:0,y:0,z:0,online};view.update([node],undefined,.2);const g=view.groups.get(id);
       view.presentIdle(.35,new FxFrame(camera,270));g.gem.visible=false;g.edge.visible=false;
       const m=g.body.material,afterColor=m.color.clone(),afterMetal=m.metalness,afterTuning=m.userData.nodeLightTuning.value.clone();g.group.visible=false;const background=read();g.group.visible=true;
       m.color.setScalar(1);m.userData.nodeLightTuning.value.set(0,1);const before=read();
       const pair=document.createElement('figure'),pairCanvas=document.createElement('canvas');pairCanvas.width=198;pairCanvas.height=540;const c=pairCanvas.getContext('2d');c.drawImage(renderer.domElement,0,0);
       m.color.copy(afterColor);m.metalness=afterMetal;m.userData.nodeLightTuning.value.copy(afterTuning);const after=read();c.drawImage(renderer.domElement,0,270);
       let n=0,b=0,a=0,bDark=0,aDark=0;
       for(let i=0;i<before.length;i+=4){
          if(Math.abs(after[i]-background[i])+Math.abs(after[i+1]-background[i+1])+Math.abs(after[i+2]-background[i+2])<8)continue;
          const v=luma(before,i),w=luma(after,i);n++;b+=v;a+=w;if(v<32)bDark++;if(w<32)aDark++;
       }
       pair.append(pairCanvas);const cap=document.createElement('figcaption');cap.textContent=style+' '+(online?'ON':'OFF');pair.append(cap);row.append(pair);
       records.push({hour,style,online,old:Math.round(b/n*10)/10,new:Math.round(a/n*10)/10,gain:Math.round((a/b-1)*100),oldDark:Math.round(bDark/n*100),newDark:Math.round(aDark/n*100)});
       // The far merged body uses its own compensated scalar, with no texture.
       camera.position.set(0,7,95);camera.lookAt(0,3.8,0);camera.updateMatrixWorld();view.presentIdle(.35,new FxFrame(camera,270));
       if(g.idle||Math.abs(g.body.material.color.r-1.12)>1e-6)throw Error('far material wrong');
       camera.position.set(7.6,6.8,12);camera.lookAt(0,3.8,0);camera.updateMatrixWorld();
       view.update([],undefined,0);
     }
   }
   view.dispose();renderer.dispose();return {records,shaderErrors};
 });
 mkdirSync('.tmp',{recursive:true});await page.screenshot({path:'.tmp/relay-lighting-ab.png',fullPage:true});console.log(JSON.stringify(result,null,2));assert.equal(result.shaderErrors,0);assert.deepEqual(errors,[]);
 for(const r of result.records){assert.ok(r.gain>=15&&r.new<160,JSON.stringify(r));assert.ok(r.newDark<=r.oldDark,JSON.stringify(r));}
 for(const style of ['tech','arcane','chinese'])for(const online of [true,false]){const row=result.records.filter(r=>r.style===style&&r.online===online);assert.ok(row[2].new<row[1].new,'night still darker '+style);}
 for(const r of result.records.filter(r=>r.style==='tech'&&!r.online&&r.hour!==20)){assert.ok(r.new>=48&&r.newDark<=40,'mechanical wreck must remain readable in game daylight '+JSON.stringify(r));}
 console.log('PASS actual day/night lighting, local node brightness, near/far material consistency');
}finally{await browser?.close();await server.close();}
