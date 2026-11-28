import './_boot';
import { World } from '../src/core/world';
import { support6dTau } from '../src/core/servo/support6dTau';
const w = new World();
w.reset();
const p = w.body.bodies[w.body.indexByKey.get('foot_l')!]!.translation();
const out = support6dTau({ w, side: 'l', x: p.x, y: p.y, z: p.z, wrench: [0, 350, 0, 0, 0, 5] });
console.log(JSON.stringify(out));
