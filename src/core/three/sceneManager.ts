import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { BoardBounds, BoardLayer } from '../../types/pcb';

interface CameraAnim {
  startTime: number;
  duration: number;
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  startTarget: THREE.Vector3;
  endTarget: THREE.Vector3;
}

export class SceneManager {
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly renderer: THREE.WebGLRenderer;
  public readonly controls: OrbitControls;

  private container: HTMLElement;
  private resizeObserver: ResizeObserver;
  private rafId: number | null = null;
  private anim: CameraAnim | null = null;
  private lastDetectedLayer: BoardLayer = 'TOP';
  private onLayerChange?: (layer: BoardLayer) => void;
  private boardRadius = 50;

  private readonly boardNormal = new THREE.Vector3(0, 0, 1);
  private readonly viewVec = new THREE.Vector3();

  constructor(container: HTMLElement, onLayerChange?: (layer: BoardLayer) => void) {
    this.container = container;
    this.onLayerChange = onLayerChange;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#0c1017');

    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);

    this.camera = new THREE.PerspectiveCamera(42, width / height, 0.2, 2000);
    this.camera.position.set(0, -18, 92);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(width, height);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.rotateSpeed = 0.78;
    this.controls.panSpeed = 0.85;
    this.controls.zoomSpeed = 1.1;
    this.controls.minDistance = 8;
    this.controls.maxDistance = 600;
    this.controls.screenSpacePanning = true;

    // 当用户手动拖拽相机时中止过渡动画
    this.controls.addEventListener('start', () => {
      this.anim = null;
    });

    this.setupLighting();

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    this.startLoop();
  }

  private setupLighting() {
    // 双面柔和均衡照明，确保翻转到底面时丝印同样清晰
    const hemi = new THREE.HemisphereLight(0xf8fafc, 0x94a3b8, 1.35);
    this.scene.add(hemi);

    const keyTop = new THREE.DirectionalLight(0xffffff, 1.15);
    keyTop.position.set(35, 45, 95);
    this.scene.add(keyTop);

    const fillTop = new THREE.DirectionalLight(0xdbeafe, 0.55);
    fillTop.position.set(-55, -35, 65);
    this.scene.add(fillTop);

    const keyBottom = new THREE.DirectionalLight(0xffffff, 1.05);
    keyBottom.position.set(-35, 40, -95);
    this.scene.add(keyBottom);

    const fillBottom = new THREE.DirectionalLight(0xe0f2fe, 0.48);
    fillBottom.position.set(50, -35, -65);
    this.scene.add(fillBottom);
  }

  public fitToBounds(bounds: BoardBounds, instant = false) {
    const maxDim = Math.max(bounds.width, bounds.height, 30);
    this.boardRadius = maxDim * 0.65;
    const dist = maxDim * 1.48;
    const endPos = new THREE.Vector3(0, -maxDim * 0.14, dist);
    const endTarget = new THREE.Vector3(0, 0, 0);

    if (instant) {
      this.camera.position.copy(endPos);
      this.controls.target.copy(endTarget);
      this.controls.update();
    } else {
      this.animateCamera(endPos, endTarget, 480);
    }
  }

  public flipToLayer(layer: BoardLayer) {
    const dist = Math.max(this.boardRadius * 2.15, 58);
    const target = this.controls.target.clone();
    target.z = 0;

    // 正面看 +Z，背面看 -Z
    const endPos =
      layer === 'TOP'
        ? new THREE.Vector3(target.x, target.y - dist * 0.08, dist)
        : new THREE.Vector3(target.x, target.y - dist * 0.08, -dist);

    this.animateCamera(endPos, target, 460);
  }

  public focusOnPoint(x: number, y: number, layer: BoardLayer) {
    const focusDist = Math.min(Math.max(this.boardRadius * 0.68, 22), 44);
    const endTarget = new THREE.Vector3(x, y, 0);
    const zSign = layer === 'TOP' ? 1 : -1;
    const endPos = new THREE.Vector3(x, y - focusDist * 0.1, zSign * focusDist);
    this.animateCamera(endPos, endTarget, 420);
  }

  public resetView(layer: BoardLayer = 'TOP') {
    const dist = Math.max(this.boardRadius * 2.25, 65);
    const zSign = layer === 'TOP' ? 1 : -1;
    this.animateCamera(
      new THREE.Vector3(0, -dist * 0.1, zSign * dist),
      new THREE.Vector3(0, 0, 0),
      450
    );
  }

  private animateCamera(endPos: THREE.Vector3, endTarget: THREE.Vector3, duration: number) {
    this.anim = {
      startTime: performance.now(),
      duration,
      startPos: this.camera.position.clone(),
      endPos,
      startTarget: this.controls.target.clone(),
      endTarget,
    };
  }

  private handleResize() {
    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  }

  private startLoop() {
    const tick = (now: number) => {
      this.rafId = requestAnimationFrame(tick);

      if (this.anim) {
        const t = Math.min(1, (now - this.anim.startTime) / this.anim.duration);
        // cubic ease-out
        const eased = 1 - Math.pow(1 - t, 3);
        this.camera.position.lerpVectors(this.anim.startPos, this.anim.endPos, eased);
        this.controls.target.lerpVectors(this.anim.startTarget, this.anim.endTarget, eased);
        if (t >= 1) {
          this.anim = null;
        }
      }

      this.controls.update();

      // 视角法向量点积判定当前朝向面 (看正面 -> TOP，翻到背面 -> BOTTOM)
      this.viewVec.copy(this.camera.position).sub(this.controls.target);
      const dot = this.viewVec.dot(this.boardNormal);
      const detected: BoardLayer = dot >= 0 ? 'TOP' : 'BOTTOM';
      if (detected !== this.lastDetectedLayer) {
        this.lastDetectedLayer = detected;
        this.onLayerChange?.(detected);
      }

      this.renderer.render(this.scene, this.camera);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  public dispose() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
