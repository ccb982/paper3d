// Optional WebGL2 timestamps around a single real lava draw. No synchronous
// readback during the measured frames. Run the same view at two distances.
export async function measureLavaDraw(page){
  const stats=await page.evaluate(async()=>{
    const q=window.regionCheck,mesh=q.peek().volcano.surface.mesh,{scene,camera,renderer}=q;
    const gl=renderer.getContext(),ext=gl.getExtension('EXT_disjoint_timer_query_webgl2');
    const info=gl.getExtension('WEBGL_debug_renderer_info');
    const report={gpu:gl.getParameter(info?.UNMASKED_RENDERER_WEBGL??gl.RENDERER),
      width:gl.drawingBufferWidth,height:gl.drawingBufferHeight,area:q.peek().volcano.field.cells.size,
      tris:mesh.geometry.drawRange.count/3};
    if(!ext)return {...report,timer:false};
    const prior=[mesh.onBeforeRender,mesh.onAfterRender];
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    const pending=[],pose=q.pose();
    const read=values=>{
      if(gl.getParameter(ext.GPU_DISJOINT_EXT)){
        for(const query of pending)gl.deleteQuery(query);
        pending.length=0;return;
      }
      while(pending.length&&gl.getQueryParameter(pending[0],gl.QUERY_RESULT_AVAILABLE)){
        const query=pending.shift(),ns=Number(gl.getQueryParameter(query,gl.QUERY_RESULT));
        gl.deleteQuery(query);if(ns>0)values.push(ns*1e-6);
      }
    };
    try{
      for(const distance of [13.7,32]){
        q.view(pose.yaw,pose.pitch,distance);
        const values=[];let active,run=false,calls=0;
        mesh.onBeforeRender=()=>{
          if(run&&pending.length<10){
            active=gl.createQuery();gl.beginQuery(ext.TIME_ELAPSED_EXT,active);
          }
        };
        mesh.onAfterRender=()=>{
          calls++;
          if(active){gl.endQuery(ext.TIME_ELAPSED_EXT);pending.push(active);active=null;}
        };
        for(let i=0;i<140;i++){
          await frame();read(values);
          run=i>=20;renderer.render(scene,camera);
        }
        run=false;
        for(let i=0;pending.length&&i<60;i++){await frame();read(values);}
        if(calls!==140||pending.length)throw Error('Missing draw or timer readback');
        values.sort((a,b)=>a-b);
        const quantile=q=>values.length?+values[Math.floor(q*(values.length-1))].toFixed(4):null;
        report[distance]={callsPerFrame:calls/140,samples:values.length,p50ms:quantile(.5),p95ms:quantile(.95)};
      }
    }finally{
      [mesh.onBeforeRender,mesh.onAfterRender]=prior;
      for(const query of pending)gl.deleteQuery(query);
      q.view(pose.yaw,pose.pitch,pose.distance);
    }
    return report;
  });
  console.log('Single lava draw, excluding combat, terrain and particle passes',JSON.stringify(stats));
}
