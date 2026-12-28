import * as THREE from 'three';
import { ShipRenderer } from '../../entity/ship/ShipRenderer';

/** 复用基地的 WebGL 上下文和渲染循环。展示模型拥有自己的相机和灯光，不创建实体。 */
export class ShipTechPreview {
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-5, 5, 3, -3, .1, 100);
  private ship = new ShipRenderer(this.scene, 1);
  private viewport = new THREE.Vector4();
  private size = new THREE.Vector2();
  private yaw = 1.04;
  private elevation = .47;
  private anchor: { x: number; y: number; yaw: number; elevation: number } | null = null;
  private scale = 1;
  private ring: THREE.LineSegments;

  constructor(private stage: HTMLElement) {
    this.scene.background = new THREE.Color(0x0b1721);
    const key = new THREE.DirectionalLight(0xfff5df, 3.1);
    const rim = new THREE.DirectionalLight(0x88d9ff, 3.9);
    key.position.set(6, 11, 4);
    rim.position.set(-3, 5, -6);
    this.scene.add(key, rim, new THREE.HemisphereLight(0xe1f4ff, 0x7186a5, 1.55));
    this.ship.setThrottle(0);
    // 两圈刻度位于船底下方，随观察角度变化。
    const points: number[] = [];
    const point = (a: number, r: number) => points.push(Math.cos(a) * r, -.73, Math.sin(a) * r);
    for (let i = 0; i < 180; i++) {
      const a = i * Math.PI / 90, b = (i + 1) * Math.PI / 90;
      point(a, 3.69); point(b, 3.69);
      point(a, 3.75); point(a, i % 15 ? 3.81 : 3.96);
      if (i % 45 < 29) { point(a, 3.55); point(b, 3.55); }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    this.ring = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0x36515e }));
    this.scene.add(this.ring);
    stage.onpointerdown = e => {
      if (e.button !== 0 || !e.isPrimary) return;
      this.anchor = { x: e.clientX, y: e.clientY, yaw: this.yaw, elevation: this.elevation };
      stage.setPointerCapture(e.pointerId);
    };
    stage.onpointermove = e => {
      const a = this.anchor;
      if (!a || !stage.hasPointerCapture(e.pointerId)) return;
      this.yaw = a.yaw - (e.clientX - a.x) * .01;
      this.elevation = THREE.MathUtils.clamp(a.elevation + (e.clientY - a.y) * .008, -.2, 1.35);
    };
    stage.onlostpointercapture = () => { this.anchor = null; };
    stage.onwheel = e => {
      e.preventDefault();
      this.scale = THREE.MathUtils.clamp(this.scale * Math.exp(-e.deltaY * .001), .78, 1.55);
    };
  }

  show(installed: readonly string[], preview?: string): void {
    this.ship.setRefits(installed, preview);
  }

  render(renderer: THREE.WebGLRenderer): void {
    const rect = this.stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    renderer.getViewport(this.viewport);
    renderer.getSize(this.size);
    const rx = this.size.x / innerWidth, ry = this.size.y / innerHeight;
    renderer.setViewport(rect.left * rx, (innerHeight - rect.bottom) * ry, rect.width * rx, rect.height * ry);
    const cam = this.camera;
    const aspect = rect.width / rect.height;
    const halfWidth = Math.max(4.2, aspect * Math.max(2.38, 3.88 * Math.sin(this.elevation) + .36)) / this.scale;
    cam.left = -halfWidth; cam.right = halfWidth;
    cam.top = halfWidth / aspect; cam.bottom = -cam.top;
    cam.position.setFromSphericalCoords(15, Math.PI / 2 - this.elevation, this.yaw);
    cam.lookAt(0, 0, 0);
    // 窄屏预留顶部切换按钮，避免舰尾压到控件。
    const offset = rect.width < 660 ? .40 : .13;
    cam.top += offset; cam.bottom += offset;
    cam.updateProjectionMatrix();
    try { renderer.render(this.scene, cam); }
    finally { renderer.setViewport(this.viewport); }
  }

  dispose(): void {
    this.ship.dispose();
    this.ring.geometry.dispose();
    (this.ring.material as THREE.Material).dispose();
    this.scene.clear();
  }
}
