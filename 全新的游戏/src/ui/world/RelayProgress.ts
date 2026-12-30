import { RELAY, type RelayRepair } from '../../systems/world/RelayRepair';
import './relay.css';
import { MOBILE_RUNTIME } from '../../platform/RuntimeBudget';

export class RelayProgress {
  private root = document.createElement('div');
  private label = document.createElement('b');
  private fill = document.createElement('div');
  private note:HTMLElement;
  constructor(onCancel?:()=>void) {
    this.root.className = 'relay-repair';
    const bar = document.createElement('div');
    bar.style.cssText = 'margin:6px 0;height:5px;background:#425163';
    this.fill.style.cssText = 'height:100%;background:#ffbf66;transform-origin:left';
    bar.append(this.fill);
    const note = this.note = document.createElement(MOBILE_RUNTIME && onCancel ? 'button' : 'span');
    note.style.color = '#ffd68e';
    if(note instanceof HTMLButtonElement){
      note.type='button';note.className='relay-cancel';
      note.textContent='停火维修中 · 点击中断并清空进度';
      note.onclick=()=>onCancel?.();
    }else note.textContent = '停火维修中　·　按 F 中断将清空进度';
    this.root.append(this.label,bar,note);
  }
  update(job: RelayRepair): void {
    if (!job.busy) { this.hide(); return; }
    if (!this.root.isConnected) document.body.append(this.root);
    const drone=job.worker==='drone';
    const text=(drone?(job.working?'无人机维修':'无人机飞往节点'):'中继节点')+'　'+Math.max(0,Math.ceil(job.duration-job.elapsed))+' 秒　　袭击 '+job.waves+' / '+RELAY.waves.length;
    const note=(drone?'保持 '+RELAY.droneRange+'m 内':'停火维修中')+(this.note instanceof HTMLButtonElement?' · 点击中断':' · 按 F 中断')+'并清空进度';
    if(this.note.textContent!==note)this.note.textContent=note;
    if (this.label.textContent !== text) this.label.textContent = text;
    this.fill.style.transform = 'scaleX(' + job.elapsed / job.duration + ')';
  }
  hide() { this.root.remove(); }
}
