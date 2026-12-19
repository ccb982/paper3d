// 只在作者点击测量时创建查询。等 GPU 异步返回，避免用 CPU 提交时间代替绘制时间。
export async function measureDraws(gl:WebGL2RenderingContext, prepare:(live:boolean)=>void,
  draw:()=>number, restore:()=>void) {
  const ext=gl.getExtension('EXT_disjoint_timer_query_webgl2')
  if(!ext)throw new Error('此设备或浏览器不支持 GPU 计时，可参考显存与采样估算。')
  const queries:WebGLQuery[]=[]
  const calls:number[]=[]
  const size=gl.drawingBufferWidth+'×'+gl.drawingBufferHeight
  const samples=5
  gl.getParameter(ext.GPU_DISJOINT_EXT)
  try {
    // 同一帧内提交两组，切换、上传和预热不计时。返回浏览器前已恢复原画面。
    try {
      for(const live of [false,true]){
        prepare(live)
        calls.push(draw())
        for(let i=0;i<samples;i++){
          const q=gl.createQuery()
          if(!q)throw new Error('无法创建 GPU 计时查询。')
          queries.push(q)
          gl.beginQuery(ext.TIME_ELAPSED_EXT,q)
          try { draw() } finally { gl.endQuery(ext.TIME_ELAPSED_EXT) }
        }
      }
    } finally { restore() }
    const start=performance.now()
    while(!queries.every(q=>gl.getQueryParameter(q,gl.QUERY_RESULT_AVAILABLE))){
      if(gl.isContextLost() || performance.now()-start>5000)throw new Error('GPU 计时未返回结果，请稍后重试。')
      await new Promise(resolve=>setTimeout(resolve,20))
    }
    if(gl.getParameter(ext.GPU_DISJOINT_EXT))throw new Error('GPU 计时中断，本次结果已丢弃。')
    const ms=queries.map(q=>gl.getQueryParameter(q,gl.QUERY_RESULT)/1e6)
    if(ms.some(v=>!Number.isFinite(v)||v<=0))throw new Error('此设备的计时精度不足，请参考显存与采样估算。')
    const median=(i:number)=>ms.slice(i,i+samples).sort((a,b)=>a-b)[Math.floor(samples/2)]
    return {cached:median(0),live:median(samples),calls,size,samples}
  } finally {
    for(const q of queries)gl.deleteQuery(q)
  }
}
