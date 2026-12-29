import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const steel = 0x3b4b62, pearl = 0xd9e4e9, navy = 0x213042, safety = 0xf0a337;
const ice = 0x70edff, amber = 0xffcf77;

/** 机头 +Z。所有外设直接挂在姿态组下，GLB 替换基础模型也会保留。
 *  只在建船或切换预览时组装，所有模块共用一批金属、一批自发光灯。 */
export function buildShipRefits(installed: readonly string[], preview?: string): THREE.Group {
  const root = new THREE.Group();
  root.name = 'ship-refits';
  const metal: THREE.BufferGeometry[] = [], lamps: THREE.BufferGeometry[] = [];
  let highlight = false;
  const researchRefits:Record<string,string>={foundry:'research_l1',assembly:'research_l2',equipment_mid:'research_l3',precision_foundry:'research_l4',advanced_sync:'research_l5'};
  function enabled(id: string): boolean {
    const alias=researchRefits[id];
    highlight = id === preview || (!!alias&&alias===preview);
    return highlight || installed.includes(id) || (!!alias&&installed.includes(alias));
  }
  function add(source: THREE.BufferGeometry, color: number, x: number, y: number, z: number,
    rx = 0, ry = 0, rz = 0): void {
    const g = source.index ? source.toNonIndexed() : source;
    if (g !== source) source.dispose();
    g.applyQuaternion(new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')));
    g.translate(x, y, z);
    const lit = color === ice || color === amber;
    const tint = new THREE.Color(color);
    if (highlight) tint.lerp(new THREE.Color(0xffb23d), lit ? .95 : .44);
    const count = g.getAttribute('position').count;
    const rgb = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) tint.toArray(rgb, i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(rgb, 3));
    (lit ? lamps : metal).push(g);
  }
  function box(w: number, h: number, d: number) { return new THREE.BoxGeometry(w, h, d); }
  // 削去舱体四角。横截面在 XY 面，挤出方向与机身一致。
  function pod(w: number, h: number, d: number) {
    const a = w / 2, b = h / 2, c = Math.min(a, b) * .42;
    const cut = new THREE.Shape();
    cut.moveTo(-a + c, b);
    cut.lineTo(a - c, b); cut.lineTo(a, b - c); cut.lineTo(a, -b + c);
    cut.lineTo(a - c, -b); cut.lineTo(-a + c, -b);
    cut.lineTo(-a, -b + c); cut.lineTo(-a, b - c); cut.closePath();
    return new THREE.ExtrudeGeometry(cut, { depth: d, bevelEnabled: false }).translate(0, 0, -d / 2);
  }

  for (const s of [-1, 1]) {
    if (enabled('support_link')) {
      add(pod(.22,.36,.37),steel,s*.56,.64,-.72);
      add(new THREE.TorusGeometry(.13,.021,6,16),ice,s*.56,.83,-.72,Math.PI/2);
      add(box(.025,.35,.025),pearl,s*.56,.94,-.72);
    }
    if (enabled('field_workshop')) {
      add(pod(.46,.32,.68),navy,s*1.2,.56,-.5);
      add(pod(.4,.15,.61),steel,s*1.2,.76,-.5);
      for (let i=0;i<3;i++) add(box(.085,.025,.46),amber,s*1.2+(i-1)*.11,.84,-.5);
    }
    if (enabled('advanced_sync')) {
      add(pod(.28,.37,.7),pearl,s*.72,.72,-1.36);
      add(new THREE.TorusGeometry(.174,.027,6,18),ice,s*.72,.95,-1.36,Math.PI/2);
      add(new THREE.TorusGeometry(.122,.02,6,16),amber,s*.72,1.05,-1.36,Math.PI/2);
    }
    if (enabled('keel')) {
      // 双纵梁与横向锁扣，沿舰脊下倾。
      add(pod(.24, .22, 2.82), navy, s * .255, .49, -.12, .061);
      add(pod(.188, .105, 2.7), pearl, s * .255, .584, -.12, .061);
      add(box(.054, .018, 2.38), ice, s * .255, .64, -.12, .061);
      for (const z of [-1.07, -.13, .81]) add(box(.26, .115, .085), safety, s * .255, .61 - z * .061, z, .061);
    }
    if (enabled('foundry')) {
      add(pod(.58, .33, .83), navy, s * .81, .12, .11);
      add(pod(.53, .51, 1.19), steel, s * 1.03, .2, .15);
      add(pod(.56, .485, .83), safety, s * 1.03, .24, .16);
      for (let i = 0; i < 5; i++) add(box(.32, .035, .065), navy, s * 1.03, .48, .43 - i * .135);
      add(box(.28, .07, .024), amber, s * 1.03, .26, .75);
    }
    if (enabled('assembly')) {
      add(pod(.28, .48, .52), steel, s * .39, .8, -2.14, 0, 0, s * .28);
      add(pod(.28, .18, .75), pearl, s * .405, .96, -2.13);
      add(box(.11, .05, .32), ice, s * .4, 1.053, -2.04);
      if (s === 1) {
        add(pod(1.45, .17, .32), navy, 0, 1.095, -2.22);
        add(box(1.29, .044, .025), ice, 0, 1.1, -2.053);
        add(pod(.38, .13, .36), safety, 0, 1.16, -2.22);
      }
    }
    if (enabled('plating')) {
      // 三段装甲跟随舰艏渐缩，每段有独立前缘。
      for (let i = 0; i < 3; i++) {
        const x = s * (.76 - i * .188), z = 1.01 + i * .625;
        const h = .63 - i * .095;
        add(pod(.42 - i * .043, h, .61), navy, x, .08, z, 0, -s * .29);
        add(pod(.408 - i * .04, h * .91, .53), pearl, x + s * .05, .135, z, 0, -s * .29);
        add(box(.17, .028, .34), steel, x + s * .05, .14 + h * .455, z, 0, -s * .29);
        add(box(.17, .03, .082), safety, x, .142 + h * .455, z + .185, 0, -s * .29);
      }
    }
    if (enabled('shield')) {
      // 翼尖盾鳍和贯穿线圈。
      add(pod(.31, .29, .86), steel, s * 2.275, .12, -.9);
      add(pod(.155, .83, .42), navy, s * 2.42, .466, -.98, -.37, 0, -s * .4);
      add(pod(.175, .82, .15), pearl, s * 2.42, .505, -.84, -.37, 0, -s * .4);
      add(box(.19, .57, .055), ice, s * 2.44, .505, -.976, -.37, 0, -s * .4);
      add(new THREE.TorusGeometry(.145, .029, 6, 16), ice, s * 2.275, .12, -.46);
      add(box(.15, .06, .02), ice, s * 2.275, .12, -1.338);
    }
    if (enabled('cargo')) {
      add(pod(.66, .43, 1.31), navy, s * 1.77, -.019, -1.954);
      for (const z of [-1.63, -2.265]) {
        add(pod(.65, .56, .58), safety, s * 1.825, 0, z);
        add(pod(.69, .585, .092), steel, s * 1.825, 0, z);
        add(box(.15, .1, .28), navy, s * 2.09, .05, z);
        add(box(.02, .035, .18), amber, s * 2.17, .05, z);
      }
    }
    if (enabled('tanks')) {
      add(pod(.21, .26, .75), steel, s * 1.78, .17, -.73);
      add(new THREE.CapsuleGeometry(.23, 1.49, 3, 10), pearl, s * 1.78, .39, -.25, Math.PI / 2);
      for (const z of [-.73, .2]) {
        add(new THREE.CylinderGeometry(.246, .246, .142, 10), navy, s * 1.78, .39, z, Math.PI / 2);
        add(new THREE.CylinderGeometry(.25, .25, .052, 10), safety, s * 1.78, .39, z, Math.PI / 2);
      }
    }
  }
  // Abstract exterior detail accents for research tiers. They share the
  // same two material batches and never introduce separate scene objects.
  const accents:readonly [string,number,number,number,number][]=[
    ['keel_mid',.28,.68,-.10,safety],['shield_mid',2.25,.44,-1.06,pearl],['cargo_mid',1.82,.34,-1.63,steel],['tanks_mid',1.78,.69,.1,steel],['foundry_mid',1.03,.54,-.10,amber],['support_mid',.57,1.09,-.72,pearl],['equipment_mid',1.2,.85,-.7,ice],['medical_mid',.9,.54,-1.45,pearl],
    ['keel2',.28,.66,-.72,steel],['keel3',.28,.68,.45,pearl],
    ['shield2',2.25,.44,-.73,ice],['cargo2',1.82,.28,-2.06,steel],['cargo3',1.82,.36,-2.06,amber],
    ['tanks2',1.78,.66,-.4,pearl],['tanks3',1.78,.73,-.98,amber],
    ['precision_foundry',1.03,.54,.25,ice],['support_array',.57,1.02,-.72,ice],
    ['support_network',.57,1.16,-.72,amber],['drone_workshop',.74,.8,-1.05,steel],
    ['training_lab',.9,.42,-1.2,pearl],['stimulant_lab',.9,.5,-1.2,ice],['medical_workshop',.9,.58,-1.2,amber]
  ];
  for(const [id,x,y,z,color] of accents)if(enabled(id))for(const sign of [-1,1]){
    add(pod(.19,.12,.28),steel,sign*x,y,z);
    add(box(.08,.021,.16),color,sign*x,y+.073,z);
  }
  for (const batch of [metal, lamps]) {
    if (!batch.length) continue;
    const geometry = mergeGeometries(batch);
    for (const g of batch) g.dispose();
    const material = batch === lamps
      ? new THREE.MeshBasicMaterial({ vertexColors: true })
      : new THREE.MeshStandardMaterial({ vertexColors: true, metalness: .27, roughness: .55, flatShading: true });
    root.add(new THREE.Mesh(geometry, material));
  }
  return root;
}
