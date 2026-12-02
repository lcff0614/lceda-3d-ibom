import * as THREE from 'three';
import type { AlignmentTransform, BoardLayer, ComponentEntity } from '../../types/pcb';
import { getComponentGroupKey } from '../ingestion/dataMerger';
import { componentToBoardPosition } from './spatialAligner';

export interface HitboxVisualState {
  selectedDesignator: string | null;
  hoveredDesignator: string | null;
  highlightedGroupKey: string | null;
  solderedSet: Set<string>;
  dimSoldered: boolean;
  activeLayer: BoardLayer;
  opacity: number;
}

const COLOR_DEFAULT = new THREE.Color('#38bdf8');     // 浅蓝待焊提示
const COLOR_SOLDERED = new THREE.Color('#10b981');    // 翡翠绿已焊
const COLOR_SOLDERED_DIM = new THREE.Color('#065f46');
const COLOR_BATCH = new THREE.Color('#0ea5e9');       // 同货号批量高亮亮青蓝
const COLOR_HOVER = new THREE.Color('#facc15');       // 悬停高亮明黄
const COLOR_SELECTED = new THREE.Color('#f97316');    // 当前选中琥珀橙

/**
 * 使用 THREE.InstancedMesh 统一管理数百上千个器件的碰撞盒与批量高亮，保持 60fps
 * - topMesh 与 bottomMesh 严格分面，供 Raycaster 按当前相机朝向做双面隔离
 * - 同时绘制当前选中与同货号批量高亮的线框边框与选中光标环
 */
export class HitboxManager {
  public readonly root = new THREE.Group();
  public topMesh: THREE.InstancedMesh | null = null;
  public bottomMesh: THREE.InstancedMesh | null = null;

  private topComponents: ComponentEntity[] = [];
  private bottomComponents: ComponentEntity[] = [];
  private currentAlignment: AlignmentTransform | null = null;

  private boxGeo = new THREE.BoxGeometry(1, 1, 0.24);
  private topMaterial: THREE.MeshBasicMaterial;
  private bottomMaterial: THREE.MeshBasicMaterial;

  private highlightLinesGroup = new THREE.Group();
  private calibrationPinsGroup = new THREE.Group();

  private dummy = new THREE.Object3D();

  constructor() {
    this.root.name = 'pcb-hitboxes-root';
    this.topMaterial = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    this.bottomMaterial = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });

    this.highlightLinesGroup.name = 'highlight-outlines';
    this.calibrationPinsGroup.name = 'calibration-pins';
    this.root.add(this.highlightLinesGroup, this.calibrationPinsGroup);
  }

  public setComponents(components: ComponentEntity[], alignment: AlignmentTransform) {
    this.clearMeshes();

    this.topComponents = components.filter((c) => c.layer === 'TOP');
    this.bottomComponents = components.filter((c) => c.layer === 'BOTTOM');
    this.currentAlignment = alignment;

    if (this.topComponents.length > 0) {
      this.topMesh = new THREE.InstancedMesh(
        this.boxGeo,
        this.topMaterial,
        this.topComponents.length
      );
      this.topMesh.name = 'top-hitboxes';
      this.topMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.root.add(this.topMesh);
    }

    if (this.bottomComponents.length > 0) {
      this.bottomMesh = new THREE.InstancedMesh(
        this.boxGeo,
        this.bottomMaterial,
        this.bottomComponents.length
      );
      this.bottomMesh.name = 'bottom-hitboxes';
      this.bottomMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.root.add(this.bottomMesh);
    }

    this.updateTransforms(alignment);
  }

  public updateTransforms(alignment: AlignmentTransform) {
    this.currentAlignment = alignment;
    this.updateLayerMatrices(this.topMesh, this.topComponents, alignment);
    this.updateLayerMatrices(this.bottomMesh, this.bottomComponents, alignment);
  }

  private updateLayerMatrices(
    mesh: THREE.InstancedMesh | null,
    comps: ComponentEntity[],
    alignment: AlignmentTransform
  ) {
    if (!mesh) return;
    for (let i = 0; i < comps.length; i++) {
      const comp = comps[i];
      const pos = componentToBoardPosition(comp, alignment, 0.14);
      const w = Math.max(comp.estimatedSize.w * alignment.scale, 0.8);
      const h = Math.max(comp.estimatedSize.h * alignment.scale, 0.6);

      this.dummy.position.copy(pos);
      const rotZ = ((alignment.flipY ? -comp.rotation : comp.rotation) * Math.PI) / 180;
      this.dummy.rotation.set(0, 0, rotZ);
      this.dummy.scale.set(w, h, 1);
      this.dummy.updateMatrix();
      mesh.setMatrixAt(i, this.dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
  }

  public updateVisualState(state: HitboxVisualState) {
    const baseOpacity = Math.max(0.08, Math.min(0.95, state.opacity));
    // 当前朝向面全清展示，背面碰撞盒降不透明度避免视觉干扰
    this.topMaterial.opacity = state.activeLayer === 'TOP' ? baseOpacity * 0.58 : baseOpacity * 0.12;
    this.bottomMaterial.opacity =
      state.activeLayer === 'BOTTOM' ? baseOpacity * 0.58 : baseOpacity * 0.12;

    this.applyColors(this.topMesh, this.topComponents, state);
    this.applyColors(this.bottomMesh, this.bottomComponents, state);
    this.rebuildOutlines(state);
  }

  private applyColors(
    mesh: THREE.InstancedMesh | null,
    comps: ComponentEntity[],
    state: HitboxVisualState
  ) {
    if (!mesh) return;
    const tmpColor = new THREE.Color();

    for (let i = 0; i < comps.length; i++) {
      const comp = comps[i];
      const isSelected = comp.designator === state.selectedDesignator;
      const isHovered = comp.designator === state.hoveredDesignator;
      const isBatch =
        state.highlightedGroupKey !== null &&
        getComponentGroupKey(comp) === state.highlightedGroupKey;
      const isSoldered = state.solderedSet.has(comp.designator);

      if (isSelected) {
        tmpColor.copy(COLOR_SELECTED);
      } else if (isHovered) {
        tmpColor.copy(COLOR_HOVER);
      } else if (isBatch) {
        tmpColor.copy(isSoldered ? COLOR_SOLDERED : COLOR_BATCH);
      } else if (isSoldered) {
        tmpColor.copy(state.dimSoldered ? COLOR_SOLDERED_DIM : COLOR_SOLDERED);
      } else {
        tmpColor.copy(COLOR_DEFAULT);
      }

      mesh.setColorAt(i, tmpColor);
    }
    if (mesh.instanceColor) {
      mesh.instanceColor.needsUpdate = true;
    }
  }

  private rebuildOutlines(state: HitboxVisualState) {
    this.clearGroup(this.highlightLinesGroup);
    if (!this.currentAlignment) return;

    const all = [...this.topComponents, ...this.bottomComponents];
    for (const comp of all) {
      const isSelected = comp.designator === state.selectedDesignator;
      const isHovered = comp.designator === state.hoveredDesignator;
      const isBatch =
        state.highlightedGroupKey !== null &&
        getComponentGroupKey(comp) === state.highlightedGroupKey;

      if (!isSelected && !isHovered && !isBatch) continue;

      const pos = componentToBoardPosition(comp, this.currentAlignment, isSelected ? 0.34 : 0.28);
      const padScale = isSelected ? 1.22 : 1.1;
      const w = Math.max(comp.estimatedSize.w * this.currentAlignment.scale * padScale, 1.1);
      const h = Math.max(comp.estimatedSize.h * this.currentAlignment.scale * padScale, 0.9);
      const rotZ =
        ((this.currentAlignment.flipY ? -comp.rotation : comp.rotation) * Math.PI) / 180;

      const color = isSelected
        ? 0xf97316
        : isHovered
        ? 0xfacc15
        : state.solderedSet.has(comp.designator)
        ? 0x34d399
        : 0x38bdf8;

      const rectGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(w, h, 0.36));
      const mat = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity: isSelected ? 1 : 0.9,
      });
      const line = new THREE.LineSegments(rectGeo, mat);
      line.position.copy(pos);
      line.rotation.z = rotZ;
      this.highlightLinesGroup.add(line);

      // 当前选中器件额外增加定位十字外圈，一眼定位
      if (isSelected) {
        const radius = Math.max(w, h) * 0.72 + 1.2;
        const ringGeo = new THREE.RingGeometry(radius, radius + 0.35, 36);
        const ringMat = new THREE.MeshBasicMaterial({
          color: 0xf97316,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.95,
        });
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.position.set(pos.x, pos.y, pos.z + (comp.layer === 'TOP' ? 0.12 : -0.12));
        this.highlightLinesGroup.add(ring);
      }
    }
  }

  /**
   * 渲染两点校准时在板面点击的十字标定点
   */
  public setCalibrationPins(
    pins: Array<{ x: number; y: number; color: number }>,
    boardThickness: number,
    layer: BoardLayer
  ) {
    this.clearGroup(this.calibrationPinsGroup);
    const z = layer === 'TOP' ? boardThickness / 2 + 0.5 : -(boardThickness / 2 + 0.5);

    for (const pin of pins) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.8, 1.25, 24),
        new THREE.MeshBasicMaterial({ color: pin.color, side: THREE.DoubleSide })
      );
      ring.position.set(pin.x, pin.y, z);

      const crossPoints = [
        new THREE.Vector3(-2.2, 0, 0),
        new THREE.Vector3(2.2, 0, 0),
        new THREE.Vector3(0, -2.2, 0),
        new THREE.Vector3(0, 2.2, 0),
      ];
      const crossGeo = new THREE.BufferGeometry().setFromPoints(crossPoints);
      const cross = new THREE.LineSegments(
        crossGeo,
        new THREE.LineBasicMaterial({ color: pin.color })
      );
      cross.position.set(pin.x, pin.y, z);

      this.calibrationPinsGroup.add(ring, cross);
    }
  }

  public getComponentByInstance(layer: BoardLayer, instanceId: number): ComponentEntity | null {
    const list = layer === 'TOP' ? this.topComponents : this.bottomComponents;
    return list[instanceId] ?? null;
  }

  public getLayerComponents(layer: BoardLayer): ComponentEntity[] {
    return layer === 'TOP' ? this.topComponents : this.bottomComponents;
  }

  public getActiveMesh(layer: BoardLayer): THREE.InstancedMesh | null {
    return layer === 'TOP' ? this.topMesh : this.bottomMesh;
  }

  private clearMeshes() {
    if (this.topMesh) {
      this.root.remove(this.topMesh);
      this.topMesh.dispose();
      this.topMesh = null;
    }
    if (this.bottomMesh) {
      this.root.remove(this.bottomMesh);
      this.bottomMesh.dispose();
      this.bottomMesh = null;
    }
    this.clearGroup(this.highlightLinesGroup);
  }

  private clearGroup(group: THREE.Group) {
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      if (child instanceof THREE.Mesh || child instanceof THREE.LineSegments) {
        child.geometry.dispose();
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        for (const m of mats) m.dispose();
      }
    }
  }

  public dispose() {
    this.clearMeshes();
    this.clearGroup(this.calibrationPinsGroup);
    this.boxGeo.dispose();
    this.topMaterial.dispose();
    this.bottomMaterial.dispose();
  }
}
