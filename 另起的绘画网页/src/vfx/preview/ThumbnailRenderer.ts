// ============================================================
// vfx/preview/ThumbnailRenderer —— 云密度缩略图（GPU 直出）
// ============================================================
// 用途：预设面板里那个 64px 小图，直接显示当前生效的云密度纹理。
// 之前是 CPU 把 fbm 的 Uint8Array 画进 canvas —— 只能显示 fbm，
// 流体云（在 GPU 的 RT 上）画不出来。这里用一块独立的 WebGL 上下文，
// 把任意 THREE.Texture 的 alpha（= 密度）打成灰度输出，两种来源统一。

import * as THREE from 'three';

const VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const FRAG = /* glsl */ `
  uniform sampler2D uTex;
  uniform float uHasTex;
  varying vec2 vUv;
  void main() {
    if (uHasTex < 0.5) {
      gl_FragColor = vec4(0.06, 0.06, 0.09, 1.0);
      return;
    }
    // rgb 与 a 都是密度（fbm：rgb=密度；流体云：a=遮盖度，rgb 是 HSL 色）
    vec4 t = texture2D(uTex, vUv);
    float d = max(t.a, 0.0);
    gl_FragColor = vec4(vec3(d), 1.0);
  }
`;

export class ThumbnailRenderer {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly material: THREE.ShaderMaterial;
  private readonly geometry: THREE.PlaneGeometry;
  private readonly mesh: THREE.Mesh;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false });
    this.renderer.setPixelRatio(1);
    this.renderer.setClearColor(0x101018, 1);
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        uTex: { value: null as THREE.Texture | null },
        uHasTex: { value: 0 },
      },
      depthTest: false,
      depthWrite: false,
      transparent: false,
    });
    this.geometry = new THREE.PlaneGeometry(2, 2);
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.scene.add(this.mesh);
    this.resize(128);
  }

  /** 把纹理画到缩略图画布（null = 显示空槽） */
  render(tex: THREE.Texture | null): void {
    const u = this.material.uniforms;
    u.uTex.value = tex;
    u.uHasTex.value = tex ? 1 : 0;
    this.renderer.render(this.scene, this.camera);
  }

  /** 画布像素尺寸（内部按 1:1 渲染，CSS 决定显示大小） */
  resize(size: number): void {
    const s = Math.max(16, Math.min(512, Math.round(size)));
    this.renderer.setSize(s, s, false);
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.renderer.dispose();
  }
}
