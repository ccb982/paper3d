import * as THREE from 'three';
import { TerrainMap, type TerrainKind } from '../core/terrain/terrainMap';

export interface TerrainLandmark { x: number; z: number; label: string; color?: number; }
export interface TerrainViewOptions {
  halfExtent?: number;
  step?: number;
  gridStep?: number;
  landmarks?: TerrainLandmark[];
}
export interface TerrainView {
  group: THREE.Group;
  mesh: THREE.Mesh;
  grid: THREE.LineSegments;
  landmarks: THREE.Group;
  dispose: () => void;
}

const PALETTE: Record<TerrainKind, [number, number]> = {
  flat: [0xd9dccf, 0xc5d3b6],
  slope: [0xc8ae87, 0xb89a70],
  plateau: [0xb8cc9f, 0xa6bf8d],
  cliff: [0x96948f, 0x7e7c78],
};

/** 把 TerrainMap 解析高度场变成可见地形网格（顶点色 + 光照 + 贴地网格 + 地标）。 */
export function buildTerrainView(terrain: TerrainMap, opts: TerrainViewOptions = {}): TerrainView {
  const half = opts.halfExtent ?? 48;
  const step = opts.step ?? 0.5;
  const gridStep = opts.gridStep ?? 4;
  const n = Math.round((half * 2) / step);
  const group = new THREE.Group();
  group.name = 'terrain-module';

  const positions = new Float32Array((n + 1) * (n + 1) * 3);
  const colors = new Float32Array((n + 1) * (n + 1) * 3);
  const indices = new Uint32Array(n * n * 6);
  const cA = new THREE.Color(), cB = new THREE.Color(), cOut = new THREE.Color();
  for (let iz = 0; iz <= n; iz++) {
    const z = -half + iz * step;
    for (let ix = 0; ix <= n; ix++) {
      const x = -half + ix * step;
      const h = terrain.heightAt(x, z);
      const pi = (iz * (n + 1) + ix) * 3;
      positions[pi] = x; positions[pi + 1] = h; positions[pi + 2] = z;
      const kind = terrain.kindAt(x, z);
      const pal = PALETTE[kind];
      const noise = 0.5 + 0.5 * Math.sin(x * 0.31 + Math.cos(z * 0.27) * 2.1) * Math.cos(z * 0.23 - x * 0.07);
      cA.setHex(pal[0]); cB.setHex(pal[1]);
      cOut.copy(cA).lerp(cB, Math.min(1, Math.max(0, noise * 0.75 + Math.max(0, Math.min(1, (h + 1.5) / 5.5)) * 0.25)));
      if (kind === 'cliff') cOut.multiplyScalar(0.92 + 0.12 * noise);
      const ci = (iz * (n + 1) + ix) * 3;
      colors[ci] = cOut.r; colors[ci + 1] = cOut.g; colors[ci + 2] = cOut.b;
    }
  }
  let k = 0;
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const a = iz * (n + 1) + ix, b = a + 1, c = a + (n + 1), d = c + 1;
      indices[k++] = a; indices[k++] = c; indices[k++] = b;
      indices[k++] = b; indices[k++] = c; indices[k++] = d;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeVertexNormals();
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'terrain-mesh';
  mesh.receiveShadow = true;
  group.add(mesh);

  group.add(new THREE.HemisphereLight(0xffffff, 0x6b7280, 1.35));
  const sun = new THREE.DirectionalLight(0xfff4dd, 1.7);
  sun.position.set(-18, 32, 14);
  group.add(sun);
  const fill = new THREE.DirectionalLight(0xbcd7ff, 0.55);
  fill.position.set(20, 14, -16);
  group.add(fill);

  // 贴地网格：沿地形高度采样，不在坡面“穿模”。
  const linePts: number[] = [];
  const majorPts: number[] = [];
  const gcount = Math.floor(half / gridStep);
  const sampleStep = 1;
  for (let gi = -gcount; gi <= gcount; gi++) {
    const c = gi * gridStep;
    const major = gi % 5 === 0;
    const arr = major ? majorPts : linePts;
    for (let s = -half; s < half; s += sampleStep) {
      for (const [x0, z0, x1, z1] of [[c, s, c, s + sampleStep], [s, c, s + sampleStep, c]] as const) {
        arr.push(x0, terrain.heightAt(x0, z0) + 0.035, z0, x1, terrain.heightAt(x1, z1) + 0.035, z1);
      }
    }
  }
  const mkLines = (pts: number[], color: number, opacity: number): THREE.LineSegments => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false }));
  };
  const minor = mkLines(linePts, 0x5b6470, 0.16);
  const major = mkLines(majorPts, 0x3f4854, 0.3);
  const ggrid = new THREE.Group();
  ggrid.add(minor, major);
  group.add(ggrid);
  const grid = major;

  // 地标：名称 + 实时高度，便于确认四个地形特征确实进入场景。
  const lmGroup = new THREE.Group();
  lmGroup.name = 'terrain-landmarks';
  const defs: TerrainLandmark[] = opts.landmarks ?? [
    { x: 11, z: 0, label: '陡脊', color: 0x8f7b68 },
    { x: 21, z: 12, label: '高原', color: 0x7fa36f },
    { x: -9, z: 11, label: '急岩', color: 0x77736f },
    { x: 17, z: -10, label: '洼地', color: 0x6b9cae },
  ];
  for (const lm of defs) {
    const h = terrain.heightAt(lm.x, lm.z);
    const cv = document.createElement('canvas');
    cv.width = 256; cv.height = 96;
    const g2 = cv.getContext('2d')!;
    g2.fillStyle = 'rgba(22,27,34,0.82)';
    g2.beginPath(); g2.roundRect(8, 10, 240, 72, 18); g2.fill();
    g2.strokeStyle = `#${(lm.color ?? 0xffffff).toString(16).padStart(6, '0')}`;
    g2.lineWidth = 5; g2.stroke();
    g2.fillStyle = '#f8fafc'; g2.textAlign = 'center'; g2.textBaseline = 'middle';
    g2.font = 'bold 40px system-ui, "Segoe UI", sans-serif';
    g2.fillText(`${lm.label} ${h.toFixed(1)}m`, 128, 48);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }));
    sp.scale.set(2.6, 0.98, 1);
    sp.position.set(lm.x, h + 1.05, lm.z);
    sp.renderOrder = 990;
    lmGroup.add(sp);
    const poleGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(lm.x, h, lm.z), new THREE.Vector3(lm.x, h + 0.62, lm.z),
    ]);
    const pole = new THREE.Line(poleGeo, new THREE.LineBasicMaterial({ color: lm.color ?? 0xffffff, transparent: true, opacity: 0.85 }));
    lmGroup.add(pole);
  }
  group.add(lmGroup);

  const dispose = (): void => {
    geo.dispose();
    mat.dispose();
    for (const o of [minor, major]) { (o.geometry as THREE.BufferGeometry).dispose(); (o.material as THREE.Material).dispose(); }
    lmGroup.traverse((o) => {
      if (o instanceof THREE.Sprite) { o.material.map?.dispose(); o.material.dispose(); }
      else if (o instanceof THREE.Line) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
    });
  };
  return { group, mesh, grid, landmarks: lmGroup, dispose };
}
