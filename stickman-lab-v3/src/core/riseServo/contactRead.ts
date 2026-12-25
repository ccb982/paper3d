import type { World } from '../world';
import { getStage0IfCurrent } from '../servo/stage0Frame';
import type { FootSensorReading } from './footContact';

export interface ContactRead {
  fc: FootSensorReading;
  active: boolean;
  copValid: boolean;
  copInside: boolean;
  copX: number;
  copZ: number;
  fz: number;
  footSpeed: number;
}

export interface GripOptions {
  fzMin: number;
  footSpeedMax?: number;
}

export function readContact(w: World, side: 'l' | 'r', fzGate: number): ContactRead {
  const st0 = getStage0IfCurrent(w);
  const fc = st0.feet[side === 'l' ? 0 : 1]!.sensor;
  return {
    fc,
    active: fc.contact || fc.loadValid || fc.fzHeld > fzGate,
    copValid: fc.copValid,
    copInside: fc.copInside,
    copX: fc.copX,
    copZ: fc.copZ,
    fz: fc.fzFiltered,
    footSpeed: fc.footSpeed,
  };
}

export function contactActiveFlat(r: ContactRead, flat: boolean): boolean {
  return flat && r.active;
}

export function gripOk(r: ContactRead, o: GripOptions): boolean {
  return r.active
    && r.fz >= Math.max(0, o.fzMin)
    && r.copValid
    && r.copInside
    && r.footSpeed <= Math.max(0.01, o.footSpeedMax ?? 0.15);
}
