// 实景对白。人物、光照和镜头由场景驱动，DOM 只负责字幕和阅读操作。
import type { DialogueViewHandlers, DialogueViewLike, DialogueViewState } from '../../systems/dialogue/DialogueTypes';
import './dialogue.css';

type Sheet = 'history' | 'settings' | 'skip';
const preferences = { speed: 1, wait: 1, size: 1 };

// 控件直接用线条绘制，避免引入图片、字体和图标库。
const toolbar = `
  <div class="dv-tools">
    <button data-do="settings" aria-label="对话设置" title="对话设置">
      <svg viewBox="0 0 48 48" fill="currentColor">
        <path fill-rule="evenodd" d="M19 3h6l1 5 4 2 5-3 4 4-3 5 2 4 5 1v6l-6 1-2 3h-6v10l-3 1-1 4h-6l-1-6-4-2-5 3-4-5 3-5-2-4-5-1v-6l5-1 2-4-3-5 4-4 5 3 4-1zm3 12a8 8 0 1 0 0 16 8 8 0 1 0 0-16"/>
        <path d="M31 33h15v2H31zm0 5h15v2H31zm0 5h15v2H31z"/>
      </svg>
    </button>
    <button data-do="history" aria-label="对话记录" title="对话记录">
      <svg viewBox="0 0 48 48" fill="currentColor">
        <path fill="none" stroke="currentColor" stroke-width="3.1" d="M6 24a18 18 0 0 1 33-10M42 24a18 18 0 0 1-33 10"/>
        <path d="M0 21h12l-6 8zm36 6h12l-6-8z"/><text x="24" y="28" text-anchor="middle" font-size="11" font-family="Arial" font-weight="bold">LOG</text>
      </svg>
    </button>
    <button data-do="hide" aria-label="隐藏界面" title="隐藏界面">
      <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="3.2">
        <path d="M31 12C20 9 10 14 2 24q9 11 20 12m7-1q9-2 17-11-4-6-9-9M35 3 19 44"/>
        <path d="M28 20a6 6 0 1 0-5 10" stroke-width="5"/>
      </svg>
    </button>
    <button data-do="auto" aria-pressed="false">自动 <span>OFF</span></button>
    <button data-do="skip">跳过 <i></i></button>
  </div>`;

export class DialogueView implements DialogueViewLike {
  private readonly root = document.createElement('div');
  private readonly speaker = document.createElement('div');
  private readonly line = document.createElement('div');
  private readonly typed = document.createTextNode('');
  private readonly rest = document.createElement('span');
  private readonly choices = document.createElement('div');
  private readonly overlay = document.createElement('div');
  private readonly autoButton: HTMLButtonElement;
  private readonly skipButton: HTMLButtonElement;
  private handlers: DialogueViewHandlers | null = null;
  private state?: DialogueViewState;
  private log: {name:string; text:string; reply?:boolean}[] = [];
  private sheet?: Sheet;
  private auto = false;
  private timer = 0;
  private chars: string[] = [];
  private shown = 0;
  private savedFocus: HTMLElement | null = null;

  constructor(parent: HTMLElement = document.body) {
    const root = this.root;
    root.className = 'dialogue-view';
    root.hidden = true;
    root.tabIndex = -1;
    root.setAttribute('role','dialog');
    root.setAttribute('aria-modal','true');
    root.setAttribute('aria-label','剧情对话');
    root.innerHTML = '<div class="dv-frame">' + toolbar + '</div>';
    this.autoButton = root.querySelector('[data-do=auto]')!;
    this.skipButton = root.querySelector('[data-do=skip]')!;
    this.speaker.className = 'dv-speaker';
    this.line.className = 'dv-line';
    this.rest.className = 'dv-rest';
    this.line.append(this.typed, this.rest);
    const caption = document.createElement('div');
    caption.className = 'dv-caption';
    caption.append(this.speaker, this.line);
    this.choices.className = 'dv-choices';
    this.overlay.className = 'dv-overlay';
    this.overlay.hidden = true;
    caption.append(this.choices);
    root.firstElementChild!.append(caption);
    root.append(this.overlay);
    for (const event of ['pointerdown','pointerup','mousedown','mouseup','touchstart','touchend','dblclick','wheel']) {
      root.addEventListener(event, e => e.stopPropagation());
    }
    root.addEventListener('contextmenu', e => { e.preventDefault(); e.stopPropagation(); });
    root.addEventListener('click', this.click);
    parent.append(root);
  }

  get isOpen(): boolean { return !!this.handlers; }
  private get hiddenUI(): boolean { return this.root.classList.contains('dv-clean'); }

  open(handlers: DialogueViewHandlers): void {
    if (this.isOpen) this.close();
    this.handlers = handlers;
    this.savedFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.root.hidden = false;
    document.body.classList.add('dialogue-live');
    this.root.focus({preventScroll:true});
    this.setAuto(false);
    window.addEventListener('keydown',this.key,true);
    document.addEventListener('visibilitychange',this.schedule);
  }

  render(state: DialogueViewState): void {
    this.state = state;
    this.log.push({name:state.speaker, text:state.text});
    this.speaker.textContent = state.speaker;
    this.line.setAttribute('aria-label',state.text);
    this.root.dataset.size = String(preferences.size);
    this.chars = Array.from(state.text);
    this.shown = preferences.speed === 2 ? this.chars.length : Math.min(1,this.chars.length);
    this.choices.replaceChildren();
    for (const [i,choice] of state.choices.entries()) {
      const btn = document.createElement('button');
      btn.dataset.choice = String(i);
      const key = document.createElement('small');
      key.textContent = String(i+1);
      btn.append(key, choice.label);
      this.choices.append(btn);
    }
    this.skipButton.disabled = !!state.choices.length || !this.handlers?.onSkip;
    this.paint();
    this.schedule();
  }

  // 未显示部分仍占据排版宽度，标点避头尾、多行换行不会让字幕逐字跳动。
  private paint() {
    this.typed.data = this.chars.slice(0,this.shown).join('');
    this.rest.textContent = this.chars.slice(this.shown).join('');
    this.choices.hidden = this.shown < this.chars.length || !this.choices.childElementCount;
  }

  private schedule = () => {
    clearTimeout(this.timer);
    if (!this.handlers || !this.state || this.sheet || this.hiddenUI || document.hidden) return;
    if (this.shown < this.chars.length) {
      const start=performance.now(), interval=preferences.speed === 0 ? 65 : 33;
      this.timer = window.setTimeout(() => {
        // 低帧率下按真实经过的时间补字，避免一次长帧只出现一个字。
        const count=Math.max(1,Math.round((performance.now()-start)/interval));
        this.shown=Math.min(this.chars.length,this.shown+count);
        this.paint();
        this.schedule();
      }, interval);
    } else if (this.auto && !this.state.choices.length) {
      const ms = [850,1650,2900][preferences.wait] + Math.min(4600,this.chars.length*48);
      this.timer = window.setTimeout(() => this.handlers?.onAdvance(),ms);
    }
  };

  private advance() {
    if (this.shown < this.chars.length) {
      this.shown = this.chars.length;
      this.paint();
      this.schedule();
    } else if (!this.state?.choices.length) this.handlers?.onAdvance();
  }

  private choose(i: number) {
    const item = this.state?.choices[i];
    if (!item) return;
    this.log.push({name:'选择', text:item.label, reply:true});
    this.root.focus({preventScroll:true});
    this.handlers?.onChoose(i);
  }

  private setAuto(v:boolean) {
    this.auto = v;
    this.autoButton.setAttribute('aria-pressed',String(v));
    this.autoButton.querySelector('span')!.textContent = v ? 'ON' : 'OFF';
    this.schedule();
  }

  private toggleUI() {
    this.root.classList.toggle('dv-clean');
    this.root.focus({preventScroll:true});
    this.schedule();
  }

  private panel(which?: Sheet) {
    this.sheet = which;
    this.overlay.replaceChildren();
    this.overlay.hidden = !which;
    this.root.firstElementChild!.toggleAttribute('inert',!!which);
    this.root.focus({preventScroll:true});
    this.schedule();
    if (!which) return;
    const panel = document.createElement('section');
    panel.className = 'dv-sheet dv-'+which;
    const title = {settings:'对话设置', history:'对话记录', skip:'跳过剧情'}[which];
    panel.innerHTML = '<header>'+title+'<button data-do="back" aria-label="关闭">×</button></header>';
    this.overlay.append(panel);
    if (which === 'history') {
      const scroll = document.createElement('div');
      scroll.className = 'dv-scroll';
      scroll.tabIndex = 0;
      for (const entry of this.log) {
        const row = document.createElement('div');
        const name = document.createElement('b');
        name.textContent = entry.name;
        if (entry.reply) row.className='dv-reply';
        row.append(name,entry.text);
        scroll.append(row);
      }
      panel.append(scroll);
      scroll.scrollTop = scroll.scrollHeight;
    } else if (which === 'skip') {
      panel.insertAdjacentHTML('beforeend','<p>跳过后续对白？遇到选项时会停下。</p><footer><button data-do="back">取消</button><button data-do="confirm">确认跳过</button></footer>');
    } else {
      const setting = (key:keyof typeof preferences,label:string,options:string[]) => {
        const row = document.createElement('div');
        row.className = 'dv-setting';
        row.append(label);
        options.forEach((option,i) => {
          const b = document.createElement('button');
          b.textContent = option;
          b.setAttribute('aria-pressed',String(preferences[key]===i));
          b.onclick = () => {
            preferences[key]=i;
            for (const el of row.children) el.setAttribute('aria-pressed',String(el===b));
            this.root.dataset.size=String(preferences.size);
            if (preferences.speed===2) { this.shown=this.chars.length; this.paint(); }
          };
          row.append(b);
        });
        panel.append(row);
      };
      setting('speed','文字速度',['慢','标准','瞬显']);
      setting('wait','自动间隔',['短','标准','长']);
      setting('size','字幕大小',['小','标准','大']);
    }
  }

  private click = (e: MouseEvent) => {
    e.stopPropagation();
    if (!this.handlers) return;
    if (this.hiddenUI) { this.toggleUI(); return; }
    const b = (e.target as Element).closest('button');
    const action = b?.dataset.do;
    if (this.sheet) {
      if (action==='confirm' && this.sheet==='skip') {
        this.panel();
        this.handlers.onSkip?.();
        if (this.isOpen && this.state?.choices.length) this.advance();
      } else if (e.target===this.overlay || action==='back') this.panel();
      return;
    }
    if (b) {
      if(e.detail>0)this.root.focus({preventScroll:true});
      if (b.dataset.choice!=null) this.choose(Number(b.dataset.choice));
      else if (action==='auto') this.setAuto(!this.auto);
      else if (action==='hide') this.toggleUI();
      else if (action==='history' || action==='settings' || action==='skip') this.panel(action);
      return;
    }
    if (!this.choices.contains(e.target as Node)) this.advance();
  };

  private key = (e:KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    e.stopImmediatePropagation();
    const k = e.key.toLowerCase();
    if (k==='tab') {
      e.preventDefault();
      const controls=Array.from(this.root.querySelectorAll<HTMLElement>('button:enabled, [tabindex="0"]'))
        .filter(el=>!el.closest('[inert]') && el.getClientRects().length);
      const idx=controls.indexOf(document.activeElement as HTMLElement);
      controls[(idx+(e.shiftKey?-1:1)+controls.length)%controls.length]?.focus();
      return;
    }
    if (e.repeat) return;
    if (this.hiddenUI) { e.preventDefault(); this.toggleUI(); return; }
    if ((k==='enter'||k===' ') && e.target instanceof HTMLButtonElement && e.target.matches(':focus-visible')) return;
    if (this.sheet) {
      if (k==='escape') this.panel();
      return;
    }
    e.preventDefault();
    if (k===' '||k==='enter'||k==='e') this.advance();
    else if (/^[1-9]$/.test(k)) this.choose(Number(k)-1);
    else if (k==='h') this.toggleUI();
    else if (k==='l') this.panel('history');
    else if (k==='escape') this.panel('settings');
  };

  close(): void {
    if (!this.isOpen) return;
    clearTimeout(this.timer);
    this.handlers = null;
    this.state = undefined;
    this.sheet = undefined;
    this.log.length=0;
    this.choices.replaceChildren();
    this.overlay.replaceChildren();
    this.overlay.hidden=true;
    this.root.firstElementChild!.removeAttribute('inert');
    this.root.classList.remove('dv-clean');
    this.root.hidden=true;
    document.body.classList.remove('dialogue-live');
    window.removeEventListener('keydown',this.key,true);
    document.removeEventListener('visibilitychange',this.schedule);
    if (this.savedFocus?.isConnected) this.savedFocus.focus({preventScroll:true});
    this.savedFocus=null;
  }

  dispose(): void {
    this.close();
    this.root.remove();
  }
}
