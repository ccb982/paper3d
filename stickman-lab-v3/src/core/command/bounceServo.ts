import type { World } from '../world';
import { getStage0IfCurrent } from '../servo/stage0Frame';
import type { Sensors } from '../sensors';
import type { LowerBodyOutput } from './lowerBody';

export type BouncePhaseName = 'idle' | 'air' | 'grip' | 'impact';

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** Whole-body airborne hold and landing servo, usable from any pose. */
export class BounceServo {
  phase: BouncePhaseName = 'idle';
  t = 0;
  private airT = 0;
  private unloadT = 0;
  private impactT = 0;
  private otherSupportT = 0;
  private footRestY = -1;
  private readonly qRef: Float64Array;
  private readonly qHold: Float64Array;
  private readonly tauGravity: Float64Array;
  private readonly ff: Float64Array;
  private readonly kp: Float64Array;
  private readonly kd: Float64Array;

  constructor(private readonly n: number) {
    this.qRef = new Float64Array(n);
    this.qHold = new Float64Array(n);
    this.tauGravity = new Float64Array(n);
    this.ff = new Float64Array(n);
    this.kp = new Float64Array(n);
    this.kd = new Float64Array(n);
  }

  get active(): boolean { return this.phase !== 'idle'; }

  reset(): void {
    this.phase = 'idle';
    this.t = 0;
    this.airT = 0;
    this.unloadT = 0;
    this.impactT = 0;
    this.otherSupportT = 0;
    this.footRestY = -1;
    this.qRef.fill(0);
    this.qHold.fill(0);
    this.tauGravity.fill(0);
    this.ff.fill(0);
    this.kp.fill(Number.NaN);
    this.kd.fill(Number.NaN);
  }

  private hasNonFootSupport(w: World, mg: number): boolean {
    const body = w.body;
    const rw = body.world;
    const footBodies = new Set<number>();
    for (const k of ['foot_l', 'foot_r', 'arch_l', 'arch_r', 'mfoot_l', 'mfoot_r']) {
      const bi = body.indexByKey.get(k);
      if (bi !== undefined) footBodies.add(bi);
    }
    const dt = Math.max(1e-5, w.dt);
    for (let bi = 0; bi < body.collidersByBody.length; bi++) {
      if (footBodies.has(bi)) continue;
      for (const col of body.collidersByBody[bi] ?? []) {
        let force = 0;
        rw.contactPairsWith(col, (other) => {
          rw.contactPair(col, other, (manifold) => {
            const n = manifold.normal();
            const ny = Math.abs(n.y);
            if (ny < 0.5) return;
            let imp = 0;
            for (let i = 0; i < manifold.numContacts(); i++) imp += manifold.contactImpulse(i);
            force += (imp / dt) * ny;
          });
        });
        if (force > 0.04 * mg) return true;
      }
    }
    return false;
  }

  update(w: World, sensors: Sensors, dt: number): 'none' | 'enter' | 'handoff' | 'release' {
    if (w.controlledFlight || (globalThis as { __SQC_JUMP_ACTIVE?: unknown }).__SQC_JUMP_ACTIVE === 1) return 'none';
    const body = w.body;
    const mg = Math.max(1, w.sk.massTotal * 9.81);
    const st0 = getStage0IfCurrent(w);
    const fzL = st0.feet[0]!.sensor.fz || 0;
    const fzR = st0.feet[1]!.sensor.fz || 0;
    const airFz = Math.max(3, Math.abs(num('SQC_BOUNCE_AIR_FZ', 0.015)) * mg);
    const contactFz = Math.max(4, Math.abs(num('SQC_BOUNCE_CONTACT_FZ', 0.03)) * mg);
    const scanSupport = this.phase !== 'idle' || (fzL < airFz && fzR < airFz);
    const nonFootSupport = scanSupport ? this.hasNonFootSupport(w, mg) : false;
    if (this.phase === 'idle') {
      const fyL = sensors.feet[0]?.y ?? 0;
      const fyR = sensors.feet[1]?.y ?? 0;
      const minFootY = Math.min(fyL, fyR);
      if ((fzL > contactFz || fzR > contactFz) && minFootY > 0.02 && minFootY < 0.2) {
        this.footRestY = this.footRestY < 0 ? minFootY : Math.min(this.footRestY, minFootY);
      }
      const restY = this.footRestY > 0 ? this.footRestY : 0.07;
      const clearance = minFootY - restY;
      const clearanceOk = clearance > Math.max(0.001, Math.abs(num('SQC_BOUNCE_CLEARANCE', 0.03)));
      const candidate = fzL < airFz && fzR < airFz && clearanceOk && !nonFootSupport;
      if (candidate) this.airT += dt;
      else this.airT = 0;
      const needT = Math.max(0.01, Math.abs(num('SQC_BOUNCE_AIR_T', 0.05)));
      if (this.airT >= needT) {
        this.phase = 'air';
        this.t = 0;
        this.airT = 0;
        this.unloadT = 0;
        this.impactT = 0;
        this.otherSupportT = 0;
        for (let i = 0; i < this.n; i++) {
          const q = body.dofs[i]?.angle ?? 0;
          this.qHold[i] = q;
          this.qRef[i] = q;
        }
        return 'enter';
      }
      return 'none';
    }
    this.t += dt;
    const cL = fzL > contactFz;
    const cR = fzR > contactFz;
    if (nonFootSupport) this.otherSupportT += dt;
    else this.otherSupportT = Math.max(0, this.otherSupportT - dt * 0.25);
    if (this.otherSupportT >= Math.max(0.2, Math.abs(num('SQC_BOUNCE_OTHER_SUPPORT_T', 0.6)))) return 'release';
    const unloadHold = Math.max(0.03, Math.abs(num('SQC_BOUNCE_UNLOAD_T', 0.12)));
    if (this.phase === 'air') {
      if (cL || cR) {
        this.phase = 'grip';
        this.impactT = 0;
        this.unloadT = 0;
      }
    } else if (this.phase === 'grip') {
      if (cL && cR) {
        this.phase = 'impact';
        this.impactT = 0;
        this.unloadT = 0;
      } else if (!cL && !cR) {
        this.unloadT += dt;
        if (this.unloadT >= unloadHold) {
          this.phase = 'air';
          this.unloadT = 0;
        }
      } else {
        this.unloadT = 0;
      }
    } else {
      if (cL && cR) {
        this.unloadT = 0;
        this.impactT += dt;
        const impactHold = Math.max(0.15, Math.abs(num('SQC_BOUNCE_IMPACT_T', 0.45)));
        let velMax = 0;
        for (let i = 0; i < this.n; i++) {
          const d = body.dofs[i];
          if (d && /^(hip|knee|foot|ankle)_/.test(d.name)) velMax = Math.max(velMax, Math.abs(d.vel));
        }
        const velOk = velMax <= Math.abs(num('SQC_BOUNCE_SETTLE_VEL', 8.0));
        const fzOk = fzL > contactFz * 0.5 && fzR > contactFz * 0.5;
        if (this.impactT >= impactHold && velOk && fzOk) return 'handoff';
      } else if (!cL && !cR) {
        this.unloadT += dt;
        if (this.unloadT >= unloadHold) {
          this.phase = 'air';
          this.unloadT = 0;
        }
      } else {
        this.unloadT = 0;
      }
    }
    return 'none';
  }

  build(w: World, _sensors: Sensors, dt: number): LowerBodyOutput {
    const body = w.body;
    const mg = Math.max(1, w.sk.massTotal * 9.81);
    const st0b = getStage0IfCurrent(w);
    const fzL = Math.max(0, st0b.feet[0]!.sensor.fz || 0);
    const fzR = Math.max(0, st0b.feet[1]!.sensor.fz || 0);
    const supportScale = this.phase === 'air' ? 0 : clamp((fzL + fzR) / (0.6 * mg), 0, 1);
    this.tauGravity.fill(0);
    if (supportScale > 0) {
      body.gravityComp(this.tauGravity, -9.81);
      for (let i = 0; i < this.n; i++) this.tauGravity[i] = (this.tauGravity[i] ?? 0) * supportScale;
    }
    const compliant = this.phase !== 'air';
    for (let i = 0; i < this.n; i++) {
      const d = body.dofs[i]!;
      this.qRef[i] = d.angle;
      this.ff[i] = 0;
      this.kp[i] = Number.NaN;
      this.kd[i] = Number.NaN;
      if (!/^(hip|knee|foot|ankle|spine|neck)_/.test(d.name)) continue;
      this.qRef[i] = this.qHold[i]!;
      let kp = 80;
      let kd = 12;
      if (/^hip_/.test(d.name)) { kp = 220; kd = 22; }
      else if (/^knee_/.test(d.name)) { kp = 240; kd = 24; }
      else if (/^foot_/.test(d.name)) { kp = 160; kd = 18; }
      else if (/^ankle_/.test(d.name)) { kp = 180; kd = 18; }
      const soft = compliant ? clamp(Math.abs(num('SQC_BOUNCE_COMPLIANT_KP', 0.8)), 0.3, 1) : 1;
      const damp = compliant ? Math.max(1, Math.abs(num('SQC_BOUNCE_COMPLIANT_KD', 1.5))) : 1;
      const inertia = Math.max(1e-6, Number((d as unknown as { inertiaLow?: number; inertia?: number }).inertiaLow ?? d.inertia ?? 0.05));
      const dtSafe = Math.max(1e-5, dt);
      const kpStable = Math.max(1e-4, 0.18 * inertia / (dtSafe * dtSafe));
      const kdStable = Math.max(1e-4, 0.9 * inertia / dtSafe);
      const kpOut = Math.min(kp * soft, kpStable);
      const kdCrit = 1.15 * 2 * Math.sqrt(Math.max(1e-8, kpOut * inertia));
      this.kp[i] = kpOut;
      this.kd[i] = Math.min(Math.max(kd * damp, kdCrit), kdStable);
    }
    return {
      qRef: this.qRef,
      tauGravity: this.tauGravity,
      ff: this.ff,
      support: 'both',
      mode: `bounce:${this.phase}`,
      kp: this.kp,
      kd: this.kd,
    };
  }
}
