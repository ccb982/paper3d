// Optional in-process benchmark for scripts/regional-snow-browser-test.mjs --perf.
// Stops the game update only for paired camera trials, then measures live frames.
import {writeFileSync} from 'node:fs';
export async function measureSnow(page,dir){
  await page.evaluate(()=>window.waitFrames(85));
  const setup=await page.evaluate(()=>{
    const m=window.__ppMode(),gl=m.renderer.getContext(),q=m.regional.cover,r=m.raster;
    window.place(350,852);r.beginDay(m.curDay+2);m.player.floorMotion.random=Math.random;
    window.aim(353,62.48,851,-4,8,13);
    const ext=gl.getExtension('EXT_disjoint_timer_query_webgl2');
    const info=gl.getExtension('WEBGL_debug_renderer_info');
    const gpu=gl.getParameter(info?.UNMASKED_RENDERER_WEBGL??gl.RENDERER);
    const mem=()=>{
      let cpu=0,gfx=0,tris=0,calls=0,patches=0;
      for(const b of q.batches.values()){
        for(const a of b.patches.values()){cpu+=a.data.byteLength;patches++}
        if(b.mesh.visible){
          gfx+=b.mesh.geometry.index.array.byteLength+b.mesh.geometry.attributes.position.data.array.byteLength;
          tris+=b.mesh.geometry.drawRange.count/3;calls++;
        }
      }
      return {tris,calls,patches,cpu:cpu+r.snow.bytes,gfx,marks:r.snow.bytes};
    };
    const frame=m.render.bind(m),update=m.update.bind(m);
    const stats=(ar)=>{
      if(!ar.length)return null;
      const a=[...ar].sort((a,b)=>a-b),p=r=>+a[Math.floor((a.length-1)*r)].toFixed(3);
      return {n:a.length,avg:+(a.reduce((a,b)=>a+b,0)/a.length).toFixed(3),p50:p(.5),p95:p(.95),p99:p(.99),max:p(1)};
    };
    let live=false;
    let mode='normal',t=0,now=0,sample=false,signal,remaining=0;
    let measures={},current;
    let pending=[];
    const flush=()=>{
      if(!ext)return;
      if(gl.getParameter(ext.GPU_DISJOINT_EXT)){
        for(const {query} of pending)gl.deleteQuery(query);pending=[];return;
      }
      while(pending.length&&gl.getQueryParameter(pending[0].query,gl.QUERY_RESULT_AVAILABLE)){
        const {query,store}=pending.shift();
        const ns=Number(gl.getQueryParameter(query,gl.QUERY_RESULT));gl.deleteQuery(query);
        if(ns>0)store.gpu.push(ns/1e6);
      }
    };
    let updateTime=0;
    m.update=dt=>{
      if(!live)return;
      const start=performance.now();
      update(dt);
      updateTime=performance.now()-start;
    };
    m.render=()=>{
      const time=performance.now(),ms=time-now;
      now=time;t++;
      let query;
      flush();
      if(ext&&pending.length<9&&sample&&t%2===0){
        query=gl.createQuery();gl.beginQuery(ext.TIME_ELAPSED_EXT,query);
      }
      const u0=performance.now();
      if(!live&&mode!=='off'){
        const motion=mode==='run'||mode==='shot'||mode==='storm';
        const x=motion?351+4.6*Math.sin(t*.026):350;
        const z=motion?851+2.1*Math.sin(t*.043):852;
        r.snow.advance(1/60,mode==='storm'?1:0);
        if(motion){
          const p={x,z,y:r.standingHeightAt(x,z,62)};
          r.snow.walk(m.player,p,true);
          if((mode==='shot'||mode==='storm')&&t%5===0){
            const tx=353+6*Math.sin(t*.51),tz=849+5.5*Math.cos(t*.63);
            r.snow.shoot({x:tx-.8,y:63.4,z:tz},{x:tx,y:62,z:tz},true);
          }
        }
        q.update(1/60,{x,z});
      }
      for(const b of q.batches.values()){
        b.mesh.visible=b.patches.size>0&&mode!=='off';
        b.mesh.renderOrder=mode==='back'?1:-4;
      }
      const u1=performance.now();frame();const u2=performance.now();
      if(query){gl.endQuery(ext.TIME_ELAPSED_EXT);pending.push({query,store:current})}
      if(sample&&current){
        const rc=m.renderer.info.render;
        current.ms.push(ms);current.cpu.push(live?updateTime:u1-u0);current.render.push(u2-u1);
        current.draws.push(rc.calls);current.tris.push(rc.triangles);
        if(--remaining<=0){sample=false;signal(true);}
      }
    };
    window.measure=async(label,n)=>{
      mode=label;live=label.startsWith('world');
      if(label==='world-blizzard'){
        if(!m.disasters.force('blizzard'))throw Error('storm not available');
        m.disasters.update(35,m.vis);
        r.snow.advance(60,1);
      }
      await window.waitFrames(21);
      current=measures[label]??={ms:[],gpu:[],cpu:[],render:[],draws:[],tris:[]};
      await new Promise(res=>{remaining=n;signal=res;sample=true});
      const summary=Object.fromEntries(Object.entries(current).map(([k,a])=>[k,stats(a)]));
      const s={label,...summary,mem:mem(),queued:q.jobs.length};
      return s;
    };
    return {gpu,res:[gl.drawingBufferWidth,gl.drawingBufferHeight],ext:!!ext,mem:mem(),seed:r.worldSeed};
  });
  console.log('bench',setup);
  const results=[];
  for(const label of (process.env.SEQ??'off back front front back off run shot storm world-clear world-blizzard').split(' ')){
    const val=await page.evaluate((l,n)=>window.measure(l,n),label,+(process.env.N||240));
    results.push(val);
    console.log(label,'fps',Math.round(1000/val.ms.avg),'CPU mean/p95',val.cpu.avg,val.cpu.p95,
      'GPU median',val.gpu?.p50,'frame p95',val.ms.p95,'submitted',val.draws.p50,val.tris.p50);
    writeFileSync(dir+'/'+(process.env.BENCH||'timing')+'.json',JSON.stringify({setup,results},null,2));
  }
}
