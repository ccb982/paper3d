import * as THREE from 'three';
import type { SummonKind } from '../core/summonRuntime';
import { BOMB_RADIUS } from '../core/combat/handPoses';

export const makePropMesh = (kind: SummonKind): THREE.Group => {
  const g = new THREE.Group();
  const add = (geo: THREE.BufferGeometry, color: number, pos: [number, number, number], rot?: [number, number, number]): THREE.Mesh => {
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color }));
    m.position.set(pos[0], pos[1], pos[2]);
    if (rot) m.rotation.set(rot[0], rot[1], rot[2]);
    g.add(m);
    return m;
  };
  if (kind === 'knife') {
    add(new THREE.CylinderGeometry(0.022, 0.024, 0.16, 10), 0x3b2b22, [0, 0, 0]);
    add(new THREE.BoxGeometry(0.03, 0.02, 0.15), 0xc9a24a, [0, 0.085, 0]);
    add(new THREE.BoxGeometry(0.012, 0.30, 0.05), 0xdce7f0, [0, 0.245, 0]);
    add(new THREE.ConeGeometry(0.035, 0.10, 4), 0xdce7f0, [0, 0.445, 0], [0, Math.PI / 4, 0]);
    add(new THREE.SphereGeometry(0.027, 8, 6), 0xc9a24a, [0, -0.085, 0]);
  } else {
    const bodyMat = new THREE.MeshBasicMaterial({ color: 0x22262c });
    const ball = new THREE.Mesh(new THREE.SphereGeometry(BOMB_RADIUS, 18, 14), bodyMat);
    g.add(ball);
    const hiMat = new THREE.MeshBasicMaterial({ color: 0x3a4048 });
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.038, 0.045, 10), hiMat);
    cap.position.set(0, 0.13, 0); g.add(cap);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.116, 0.010, 6, 20), new THREE.MeshBasicMaterial({ color: 0x8a7448 }));
    ring.rotation.x = Math.PI / 2; g.add(ring);
    const fuse = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.085, 6), new THREE.MeshBasicMaterial({ color: 0xbfa36a }));
    fuse.position.set(0.012, 0.195, 0.012); fuse.rotation.z = -0.35; g.add(fuse);
    const spark = new THREE.Mesh(new THREE.SphereGeometry(0.022, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffb347 }));
    spark.position.set(0.028, 0.242, 0.012); g.add(spark);
  }
  return g;
};
