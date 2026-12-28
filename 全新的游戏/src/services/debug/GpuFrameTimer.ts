/** Optional asynchronous WebGL2 GPU timing. Never finish(), readPixels(), or
 * read a result before QUERY_RESULT_AVAILABLE; no synchronous wait for GPU. */
interface TimerExtension { TIME_ELAPSED_EXT:number;GPU_DISJOINT_EXT:number }
export class GpuFrameTimer {
  private readonly ext:TimerExtension|null;
  private active:WebGLQuery|null=null;
  private pending:WebGLQuery[]=[];
  private samples:number[]=[];
  private frames=0;
  private enabled=false;
  private failed=false;
  constructor(private readonly gl:WebGL2RenderingContext){
    this.ext=typeof gl.createQuery==='function'?gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExtension|null:null;
  }
  setEnabled(enabled:boolean):void{
    if(enabled===this.enabled)return;
    this.enabled=enabled;
    if(!enabled)this.clear();
  }
  private clear(){
    if(this.active&&this.ext){try{this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);}catch{}this.gl.deleteQuery(this.active);this.active=null;}
    for(const q of this.pending)this.gl.deleteQuery(q);
    this.pending=[];this.samples=[];this.frames=0;
  }
  begin():void {
    if(!this.enabled||!this.ext||this.failed||this.gl.isContextLost())return;
    // Sample only 1/4 frames, bounded inflight queries. Poll when due, never block.
    if(++this.frames%4!==0)return;
    try{
      if(this.active)this.end();
      if(this.gl.getParameter(this.ext.GPU_DISJOINT_EXT)){this.clear();return;}
      while(this.pending.length){
        const q=this.pending[0];
        if(!this.gl.getQueryParameter(q,this.gl.QUERY_RESULT_AVAILABLE))break;
        this.pending.shift();const ns=Number(this.gl.getQueryParameter(q,this.gl.QUERY_RESULT));this.gl.deleteQuery(q);
        if(Number.isFinite(ns)&&ns>=0){this.samples.push(ns/1e6);if(this.samples.length>16)this.samples.shift();}
      }
      if(this.pending.length>=4)return;
      const q=this.gl.createQuery();if(!q)return;
      this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT,q);this.active=q;
    }catch{this.failed=true;this.clear();}
  }
  end():void {
    if(!this.active||!this.ext)return;
    const q=this.active;this.active=null;
    try{this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);this.pending.push(q);}
    catch{this.gl.deleteQuery(q);this.failed=true;this.clear();}
  }
  snapshot():{supported:boolean;count:number;avg:number|null;peak:number|null}{
    const count=this.samples.length;
    return {supported:!!this.ext&&!this.failed,count,avg:count?this.samples.reduce((a,b)=>a+b,0)/count:null,peak:count?Math.max(...this.samples):null};
  }
  label():string{
    const x=this.snapshot();
    if(!x.supported)return 'GPU 实测：浏览器不支持计时';
    if(x.avg===null)return 'GPU 实测：采样中';
    return `GPU 实测 ${x.avg.toFixed(1)}ms (峰 ${x.peak!.toFixed(0)}, ${x.count}样本)`;
  }
}
