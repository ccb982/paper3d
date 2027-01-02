import assert from 'node:assert/strict';
import {existsSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import puppeteer from 'puppeteer-core';
import {createServer} from 'vite';
const chrome=[process.env.BROWSER_PATH,process.env.CHROME_PATH,join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-relay-model',plugins:[{name:'relay-model-preview',configureServer(s){s.middlewares.use('/relay-model-preview',(_req,res)=>{res.setHeader('content-type','text/html;charset=utf-8');res.end('<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><style>body{margin:0;background:#151c23;color:#dce9ed;font:14px sans-serif}h2{font:600 18px sans-serif;margin:16px 18px 8px}section{display:flex;padding:0 12px;gap:4px}figure{margin:0;text-align:center;font:12px sans-serif}figcaption{padding:6px}canvas{display:block}</style><body></body>');});},resolveId(id){if(id==='/test-three.js')return id;},load(id){if(id==='/test-three.js')return "export * from 'three'";}}],server:{host:'127.0.0.1',port:5602,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox']});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});await page.setViewport({width:1200,height:1100});await page.goto('http://127.0.0.1:5602/relay-model-preview');
 const details=await page.evaluate(async()=>{
   const [THREE,{RelayBeacons},{RELAY_STYLES,relayStyle,buildRelayModel,createRelayModelParts}]=await Promise.all([import('/test-three.js'),import('/src/entity/RelayBeacons.ts'),import('/src/entity/RelayBeaconModel.ts')]);
   const scene=new THREE.Scene();scene.background=new THREE.Color('#27343e');
   const lights=[new THREE.HemisphereLight(0xddeeff,0x4a3730,1.6),new THREE.DirectionalLight(0xffe3c0,2.8),new THREE.DirectionalLight(0x7cb7dc,1.3)];
   lights[1].position.set(-4,8,5);lights[2].position.set(6,3,-4);scene.add(...lights);
   const floor=new THREE.Mesh(new THREE.PlaneGeometry(40,40),new THREE.MeshStandardMaterial({color:0x43505a,roughness:.92}));floor.rotation.x=-Math.PI/2;floor.position.y=-.17;scene.add(floor);
   const renderer=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});renderer.setSize(190,260);renderer.setPixelRatio(1);renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.ACESFilmicToneMapping;
   const camera=new THREE.OrthographicCamera(-2.1,2.1,2.87,-2.87,.1,100);camera.left*=1.8;camera.right*=1.8;camera.top*=1.8;camera.bottom*=1.8;camera.updateProjectionMatrix();camera.position.set(4.6*1.8,4*1.8,7.8*1.8);camera.lookAt(0,2.05*1.8,0);camera.updateMatrixWorld();
   const view=new RelayBeacons(scene,{physics:null}),results=[];
   if(!await view.materialsReady)throw Error('material atlas not loaded');
   const headings={tech:'01 / TECHNOLOGY',arcane:'02 / ARCANE',chinese:'03 / ORIENTAL SHRINE'};
   for(const style of RELAY_STYLES){
     let id;for(let i=0;i<100;i++)if(relayStyle(i+',0')===style){id=i+',0';break;}
     const node={id,x:0,y:0,z:0,online:false},nodes=[node];
     const staticModel=buildRelayModel('damaged',style),intact=buildRelayModel('intact',style);
     const parts=['damaged','intact'].map(state=>{const ps=createRelayModelParts(state,style);const ids=ps.map(p=>p.id);for(const p of ps)p.geometry.dispose();return {count:ids.length,unique:ids.length===new Set(ids).size};});
     const header=document.createElement('h2');header.textContent=headings[style];document.body.append(header);
     const row=document.createElement('section');document.body.append(row);
     function shot(label){renderer.render(scene,camera);const fig=document.createElement('figure'),canvas=document.createElement('canvas');canvas.width=190;canvas.height=260;canvas.getContext('2d').drawImage(renderer.domElement,0,0);fig.append(canvas);const t=document.createElement('figcaption');t.textContent=label;fig.append(t);row.append(fig);}
     view.update(nodes,undefined,0);const group=view.groups.get(id),base=group.body.geometry;shot('DAMAGED');
     view.update(nodes,node,0,{node,ready:false,progress:0});const approach=!view.active&&group.body.visible;
     view.update(nodes,node,0,{node,ready:true,progress:0});
     const startExact=view.active.animation.tracks.every(t=>(!t.old||t.old.mesh.visible&&t.old.mesh.position.distanceTo(t.old.center)<1e-6)&&(!t.next||!t.next.mesh.visible));
     let uniquePos=new Set(),stable=true,visible=[];
     for(const p of [.17,.38,.62,.83,.97]){
       view.update(nodes,node,0,{node,ready:true,progress:p});
       const assembly=view.active.animation,meshes=assembly.group.children;
       visible.push(meshes.filter(m=>m.visible).length);
       uniquePos.add(meshes.map(m=>m.visible?m.position.toArray().map(n=>n.toFixed(2)).join(','):'-').join('|'));
       if(p===.38){
         view.update(nodes,node,0,{node,ready:false,progress:p});stable=stable&&view.active.animation===assembly;
       }
       if(p!==.97)shot(Math.round(p*100)+'%');
     }
     view.update(nodes,node,0,{node,ready:true,progress:1});
     const endExact=view.active.animation.tracks.every(t=>(!t.old||!t.old.mesh.visible)&&(!t.next||t.next.mesh.visible&&t.next.mesh.position.distanceTo(t.next.center)<1e-6&&t.next.mesh.scale.x===1&&Math.abs(t.next.mesh.rotation.y)<1e-6));
     node.online=true;view.update(nodes,undefined,0);shot('RESTORED');const switched=!view.active&&group.body.visible&&group.body.geometry!==base&&group.edge.visible;
     node.online=false;view.update(nodes,node,0,{node,ready:true,progress:.45});view.update(nodes,undefined,0);const cancelled=!view.active&&group.body.visible&&group.body.geometry===base&&!group.edge.visible;
     results.push({style,id,parts,approach,stable,switched,cancelled,startExact,endExact,stages:uniquePos.size,visible,damagedBounds:staticModel.boundingBox.max.toArray(),intactBounds:intact.boundingBox.max.toArray()});
     staticModel.dispose();intact.dispose();view.update([],undefined,0);
   }
   view.dispose();renderer.dispose();return results;
 });
 mkdirSync('.tmp',{recursive:true});await page.screenshot({path:'.tmp/relay-repair-styles.png',fullPage:true});console.log(JSON.stringify(details,null,2));
 assert.deepEqual(errors,[]);for(const d of details){assert.ok(d.parts.every(p=>p.unique&&p.count>20));assert.ok(d.approach&&d.stable&&d.switched&&d.cancelled&&d.startExact&&d.endExact&&d.stages===5);}
 console.log('PASS six models, five distinct repair stages per style, waiting, suspension, committed completion and cancellation');
}finally{await browser?.close();await server.close()}
