import { RELAY, type RelayRepair } from '../../systems/world/RelayRepair';
import './relay.css';
import { MOBILE_RUNTIME } from '../../platform/RuntimeBudget';

export class RelayProgress {
  private root = document.createElement('div');
  private label = document.createElement('b');
  private fill = document.createElement('div');
  constructor(onCancel?:()=>void) {
    this.root.className = 'relay-repair';
    const bar = document.createElement('div');
    bar.style.cssText = 'margin:6px 0;height:5px;background:#425163';
    this.fill.style.cssText = 'height:100%;background:#ffbf66;transform-origin:left';
    bar.append(this.fill);
    const note = document.createElement(MOBILE_RUNTIME && onCancel ? 'button' : 'span');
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
    const text = '中继节点　' + Math.ceil(RELAY.seconds - job.elapsed) + ' 秒　　袭击 ' + job.waves + ' / ' + RELAY.waves.length;
    if (this.label.textContent !== text) this.label.textContent = text;
    this.fill.style.transform = 'scaleX(' + job.elapsed / RELAY.seconds + ')';
  }
  hide() { this.root.remove(); }
}
