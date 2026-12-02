import * as THREE from 'three';
import type { AlignmentTransform, BoardLayer, ComponentEntity } from '../../types/pcb';
import type { HitboxManager } from './hitboxManager';
import { componentToBoardPosition } from './spatialAligner';

export interface PickResult {
  component: ComponentEntity | null;
  method: 'hitbox' | 'nearest' | 'none';
  boardPoint: { x: number; y: number } | null;
}

/**
 * 射线拾取控制器：
 * 1. 双面隔离：仅对当前朝向面 (activeLayer) 的碰撞盒 InstancedMesh 发射射线，杜绝穿透误点背面器件
 * 2. 最近邻吸附：若射线未直接命中碰撞盒（如 0201 / 测试点），求射线与当前板面的交点并吸附 1.8mm 内最近器件
 * 3. 两点校准模式：直接返回板面/3D 模型表面上的精确 (x, y) 物理交点
 */
export class PickController {
  private raycaster = new THREE.Raycaster();
  private ndc = new THREE.Vector2();

  public pickComponent(
    clientX: number,
    clientY: number,
    domElement: HTMLElement,
    camera: THREE.Camera,
    hitboxManager: HitboxManager,
    activeLayer: BoardLayer,
    alignment: AlignmentTransform,
    snapRadiusMm = 1.8
  ): PickResult {
    this.updateRay(clientX, clientY, domElement, camera);

    const pickGroup = hitboxManager.getActivePickGroup(activeLayer);
    const boardPoint = this.intersectBoardPlane(activeLayer, alignment.boardThickness);

    if (pickGroup.children.length > 0) {
      const hits = this.raycaster.intersectObjects(pickGroup.children, false);
      if (hits.length > 0) {
        const comp = hits[0].object.userData?.component as ComponentEntity | undefined;
        if (comp) {
          return { component: comp, method: 'hitbox', boardPoint };
        }
      }
    }

    // 未直接命中焊盘形状 -> 吸附 1.8mm 内最近的焊盘中心或器件中心
    if (boardPoint) {
      const candidates = hitboxManager.getLayerComponents(activeLayer);
      let nearest: ComponentEntity | null = null;
      let bestDist = snapRadiusMm;

      for (const comp of candidates) {
        const layerPads = comp.pads?.filter((p) => p.layer === activeLayer) ?? [];
        if (layerPads.length > 0) {
          for (const pad of layerPads) {
            const pPos = componentToBoardPosition(
              { x: pad.geometry.x, y: pad.geometry.y, layer: activeLayer },
              alignment,
              0
            );
            const d = Math.hypot(pPos.x - boardPoint.x, pPos.y - boardPoint.y);
            if (d < bestDist) {
              bestDist = d;
              nearest = comp;
            }
          }
        }
        const pos = componentToBoardPosition(comp, alignment, 0);
        const dist = Math.hypot(pos.x - boardPoint.x, pos.y - boardPoint.y);
        if (dist < bestDist) {
          bestDist = dist;
          nearest = comp;
        }
      }

      if (nearest) {
        return { component: nearest, method: 'nearest', boardPoint };
      }
    }

    return { component: null, method: 'none', boardPoint };
  }

  /**
   * 校准点拾取：优先与 3D 模型表面求交，失败时与板面平面求交
   */
  public pickSurfacePoint(
    clientX: number,
    clientY: number,
    domElement: HTMLElement,
    camera: THREE.Camera,
    modelRoot: THREE.Object3D | null,
    activeLayer: BoardLayer,
    boardThickness: number
  ): { x: number; y: number } | null {
    this.updateRay(clientX, clientY, domElement, camera);

    if (modelRoot) {
      const hits = this.raycaster.intersectObject(modelRoot, true);
      if (hits.length > 0) {
        return {
          x: Number(hits[0].point.x.toFixed(3)),
          y: Number(hits[0].point.y.toFixed(3)),
        };
      }
    }

    return this.intersectBoardPlane(activeLayer, boardThickness);
  }

  private updateRay(
    clientX: number,
    clientY: number,
    domElement: HTMLElement,
    camera: THREE.Camera
  ) {
    const rect = domElement.getBoundingClientRect();
    this.ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.ndc, camera);
  }

  private intersectBoardPlane(
    layer: BoardLayer,
    boardThickness: number
  ): { x: number; y: number } | null {
    const z = layer === 'TOP' ? boardThickness / 2 : -boardThickness / 2;
    // 平面方程: 0*x + 0*y + 1*z - z0 = 0
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -z);
    const target = new THREE.Vector3();
    const hit = this.raycaster.ray.intersectPlane(plane, target);
    if (!hit) return null;
    return { x: Number(target.x.toFixed(3)), y: Number(target.y.toFixed(3)) };
  }
}
