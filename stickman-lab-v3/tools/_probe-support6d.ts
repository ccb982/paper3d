import './_boot';
import { solveSupport6d } from '../src/core/servo/support6dQp';
const out = solveSupport6d({
  mass: 70, gravity: 9.81, aY: 0, aZ: 0.2,
  feet: [
    { active: true, x: 0, z: 0.1, halfX: 0.12, halfZ: 0.06, fyRef: 350, fxRef: 0, copXRef: 0.02, copZRef: 0.1, fzMin: 20, fzMax: 700, mu: 0.7 },
    { active: true, x: 0, z: -0.1, halfX: 0.12, halfZ: 0.06, fyRef: 350, fxRef: 0, copXRef: 0.02, copZRef: -0.1, fzMin: 20, fzMax: 700, mu: 0.7 },
  ],
});
console.log(JSON.stringify(out, null, 2));
