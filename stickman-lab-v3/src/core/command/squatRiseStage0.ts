import type { World } from '../world';
import { sampleFootContact, type FootSensorReading } from '../servo/footContact';

/** 起立专属 Stage0：只读接触/抓地/足姿/CoM，不写执行器。 */
export interface RiseStage0Out {
  t: number;
  l: FootSensorReading;
  r: FootSensorReading;
  contactL: boolean;
  contactR: boolean;
  any: boolean;
  both: boolean;
  comX: number;
  comZ: number;
  mass: number;
}

export function riseStage0(w: World): RiseStage0Out {
  const l = sampleFootContact(w, 'l');
  const r = sampleFootContact(w, 'r');
  let m = 0, cx = 0, cz = 0;
  for (const rb of w.body.bodies) {
    const c = rb.worldCom();
    const mm = rb.mass();
    m += mm; cx += mm * c.x; cz += mm * c.z;
  }
  const mass = Math.max(1, m);
  const out: RiseStage0Out = {
    t: +w.clock.toFixed(3),
    l, r,
    contactL: l.contact, contactR: r.contact,
    any: l.contact || r.contact, both: l.contact && r.contact,
    comX: m > 1e-9 ? cx / m : 0,
    comZ: m > 1e-9 ? cz / m : 0,
    mass,
  };
  (globalThis as { __SQC_RISE_STAGE0?: unknown }).__SQC_RISE_STAGE0 = {
    t: out.t, contactL: out.contactL ? 1 : 0, contactR: out.contactR ? 1 : 0,
    fzL: +l.fzFiltered.toFixed(0), fzR: +r.fzFiltered.toFixed(0),
    copL: +l.copMarginNorm.toFixed(3), copR: +r.copMarginNorm.toFixed(3),
    flatL: l.flat ? 1 : 0, flatR: r.flat ? 1 : 0,
    tiltL: +l.footTilt.toFixed(3), tiltR: +r.footTilt.toFixed(3),
    comX: +out.comX.toFixed(4), comZ: +out.comZ.toFixed(4),
  };
  return out;
}
