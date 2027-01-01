import {existsSync} from 'node:fs';import puppeteer from 'puppeteer-core';import {createServer} from 'vite';
const exe=['C:/Users/22641/AppData/Local/Google/Chrome/Application/chrome.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
const server=await createServer({cacheDir:'node_modules/.vite-vdbg',server:{open:false,host:'127.0.0.1',port:5596,strictPort:true,hmr:false,watch:null}});
await server.listen(); const b=await puppeteer.launch({executablePath:exe,headless:true,args:['--no-sandbox','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const p=await b.newPage(); p.on('pageerror',e=>console.log('PAGEERR',e.message)); p.on('console',m=>console.log('CON',m.type(),m.text())); p.on('requestfailed',r=>console.log('REQFAIL',r.url(),r.failure()?.errorText));
await p.goto('http://127.0.0.1:5596/voxel-check.html?manual',{waitUntil:'domcontentloaded'});
await new Promise(r=>setTimeout(r,5000)); console.log(await p.evaluate(()=>({vc:typeof window.voxelCheck,game:!!window.voxelCheck?.game,body:document.body.innerText.slice(0,120)})));
await b.close(); await server.close();
