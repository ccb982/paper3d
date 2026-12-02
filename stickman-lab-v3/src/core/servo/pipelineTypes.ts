import type { FootSensorReading } from './footContact';

export interface Stage0FootState {
  side: 'l' | 'r';
  active: boolean;
  contact: boolean;
  state: 'airborne' | 'touchdown' | 'loaded' | 'slipping';
  sensor: FootSensorReading;
  footX: number;
  footY: number;
  footZ: number;
  copX: number;
  copZ: number;
  copValid: boolean;
  halfX: number;
  halfZ: number;
  fz: number;
  load: number;
  anchorActive: boolean;
  anchorError: number;
  copPermit: boolean;
  copPermitReason: string;
  flat: boolean;
  footTilt: number;
  contactArea: number;
}

export interface Stage0State {
  q: Float64Array;
  qd: Float64Array;
  comX: number;
  comY: number;
  comZ: number;
  comVX: number;
  comVY: number;
  comVZ: number;
  feet: [Stage0FootState, Stage0FootState];
}

export interface PoseRef {
  qRef: Float64Array;
  source: 'ik' | 'anchor' | 'motion';
}

export interface SupportTarget {
  fzL: number;
  fzR: number;
  copL: number;
  copR: number;
  copZL: number;
  copZR: number;
  wrenches: number[][];
  feasible: boolean;
}

export interface FrameRefs {
  pose: PoseRef;
  support: SupportTarget;
}
