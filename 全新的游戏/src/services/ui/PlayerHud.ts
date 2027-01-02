// Player status: one retained HUD tree; no new render loop.
import type {ActiveEffect} from '../combat/EffectSystem';
export class PlayerHud {
  private readonly root = document.createElement('div');
  private readonly value = document.createElement('span');
  private readonly change = document.createElement('span');
  private readonly fill = document.createElement('div');
  private readonly resonance = document.createElement('div');
  private readonly buff = document.createElement('div');
  private readonly trail = document.createElement('div');
  private readonly vignette = document.createElement('div');
  private prevHp = -1;
  private prevMax = -1;
  private trailHp = 0;
  private timer = 0;
  private edgeTimer = 0;
  private accumulated = 0;
  private lastSigned = '';
  private lastRatio = -1;
  private lastTrail = -1;
  private lastState = '';
  private edge = 0;

  constructor() {
    this.root.className = 'combat-player-hud';
    this.vignette.className = 'combat-player-vignette';
    const header = document.createElement('div');
    header.className = 'combat-player-header';
    const label = document.createElement('span');
    label.textContent = 'HP';
    label.className = 'combat-player-label';
    this.value.className = 'combat-player-value';
    this.change.className = 'combat-player-change';
    header.append(label, this.value, this.change);
    const bar = document.createElement('div');
    bar.className = 'combat-player-bar';
    this.trail.className = 'combat-player-trail';
    this.fill.className = 'combat-player-fill';
    bar.append(this.trail, this.fill);
    this.buff.className='combat-player-buff';this.buff.hidden=true;
    this.resonance.className='combat-player-buff';this.resonance.hidden=true;
    this.resonance.style.color='#dfbcff';
    this.root.append(header, bar, this.buff, this.resonance);
    document.body.append(this.vignette, this.root);
  }

  setVisible(v: boolean): void {
    this.root.style.display = v ? 'block' : 'none';
    if (!v) {
      this.prevHp = this.prevMax = -1;
      this.timer = this.edgeTimer = this.accumulated = 0;
      this.vignette.style.opacity = '0';
      this.change.textContent = '';
      this.lastSigned = '';
    }
  }

  /** Real net HP change, not an inferred hit or an extra healing mechanic.
   *  Max-HP changes, first spawn and revival initialise the display silently. */
  update(hp: number, maxHp: number, dt = 1 / 60): void {
    if (!Number.isFinite(maxHp) || maxHp <= 0) return;
    hp = Math.max(0, Math.min(maxHp, hp));
    dt = Math.max(0, Math.min(.25, dt));
    const reset = this.prevMax !== maxHp || this.prevHp < 0 || (this.prevHp === 0 && hp > 0);
    if (reset) {
      this.trailHp = hp;
      this.accumulated = this.timer = this.edgeTimer = 0;
      this.vignette.style.opacity = '0';
    } else {
      const delta = Math.ceil(hp) - Math.ceil(this.prevHp);
      if (delta !== 0) {
        if (Math.sign(delta) !== Math.sign(this.accumulated) || this.timer <= 0) this.accumulated = 0;
        this.accumulated += delta;
        this.timer = .95;
        if (delta < 0) {
          this.trailHp = Math.max(this.trailHp, this.prevHp);
          this.edge = Math.min(.8, .24 + Math.abs(delta) / maxHp * 2);
          this.edgeTimer = .42;
          this.vignette.dataset.feedback = 'hurt';
        } else {
          this.trailHp = hp;
          // Small regeneration changes remain at the HP label; large heals get a light rim.
          if (delta >= 3) {
            this.edge = Math.min(.34, .12 + delta / maxHp * .7);
            this.edgeTimer = .38;
            this.vignette.dataset.feedback = 'heal';
          }
        }
      }
    }
    this.prevHp = hp;
    this.prevMax = maxHp;
    this.trailHp = Math.max(hp, this.trailHp - maxHp * dt * .65);
    const ratio = hp / maxHp;
    const trailRatio = this.trailHp / maxHp;
    const state = ratio <= .25 ? 'critical' : ratio <= .5 ? 'low' : 'normal';
    if (state !== this.lastState) {
      this.lastState = state;
      this.root.dataset.state = state;
    }
    if (ratio !== this.lastRatio) {
      this.fill.style.transform = `scaleX(${ratio})`;
      this.lastRatio = ratio;
    }
    if (trailRatio !== this.lastTrail) {
      this.trail.style.transform = `scaleX(${trailRatio})`;
      this.lastTrail = trailRatio;
    }
    const label = `${Math.ceil(hp)} / ${Math.ceil(maxHp)}`;
    if (this.value.textContent !== label) this.value.textContent = label;
    if (this.timer > 0) {
      this.timer = Math.max(0, this.timer - dt);
      const signed = this.accumulated > 0 ? `+${this.accumulated}` : String(this.accumulated);
      if (signed !== this.lastSigned) {
        this.change.textContent = signed;
        this.lastSigned = signed;
        this.change.dataset.feedback = this.accumulated < 0 ? 'hurt' : 'heal';
      }
      this.change.style.opacity = String(Math.min(1, this.timer * 3));
    } else if (this.lastSigned) {
      this.change.textContent = '';
      this.lastSigned = '';
    }
    if (this.edgeTimer > 0) {
      this.edgeTimer = Math.max(0, this.edgeTimer - dt);
      this.vignette.style.opacity = String(this.edge * this.edgeTimer / .42);
    }
  }
  updateEffects(effects?:readonly ActiveEffect[]|null):void{
    const practice=effects?.find(e=>e.id==='leithanien-practice'&&e.remaining>0);
    this.resonance.hidden=!practice;
    if(practice){
      const text=practice.label+' · '+Math.ceil(practice.remaining)+'s';
      if(this.resonance.textContent!==text)this.resonance.textContent=text;
    }
    const fx=effects?.find(e=>e.source==='consumable'&&e.label&&e.remaining>0);
    if(!fx){this.buff.hidden=true;return;}
    const next=fx.label+' ×'+fx.stacks+' · '+Math.ceil(fx.remaining)+'s';
    if(this.buff.textContent!==next)this.buff.textContent=next;
    this.buff.hidden=false;
  }
  dispose(): void {
    this.root.remove();
    this.vignette.remove();
  }
}
