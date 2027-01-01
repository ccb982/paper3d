import type { Frame, Request } from '@haimao/contract';

/** 固定步由海猫自己累积。最多一帧在途，卡顿时只传最新目标，不能积压过期的世界快照。 */
export class HaimaoWorker {
  private worker = new Worker(new URL('./haimao.worker.ts',import.meta.url),{type:'module'});
  private busy = false;
  private elapsed = 0;
  private waiting = 0;
  private output?: Frame;
  private error?: string;
  private started = false;

  constructor() {
    this.worker.onmessage = ({data}:MessageEvent<Frame|{error:string}>) => {
      this.busy = false;
      if ('error' in data) this.error = data.error;
      else this.output = data;
    };
    this.worker.onerror = e => { this.error = e.message || '物理线程启动失败'; };
    this.worker.onmessageerror = () => { this.error = '无法接收海猫的姿态'; };
  }
  update(dt:number, sample:(dt:number)=>Request):Frame | undefined {
    if (this.error) throw Error(this.error);
    this.elapsed = Math.min(.15,this.elapsed + Math.max(0,dt));
    if (this.busy) {
      this.waiting += dt;
      if (this.waiting > (this.started ? 5 : 20)) throw Error('海猫物理线程未响应');
      return;
    }
    const ready = this.output;
    this.output = undefined;
    if (ready) this.started = true;
    if (!this.started || this.elapsed >= 1/60 - 1e-8) {
      const req = sample(this.started ? Math.min(.1,this.elapsed) : 0);
      this.elapsed = this.started ? this.elapsed - req.dt : 0;
      const transfers = [];
      if (req.near) transfers.push(req.near.values.buffer);
      if (req.far) transfers.push(req.far.values.buffer);
      this.busy = true;
      this.waiting = 0;
      this.worker.postMessage(req,transfers);
    }
    return ready;
  }
  dispose():void {
    this.worker.terminate();
    this.output = undefined;
  }
}
