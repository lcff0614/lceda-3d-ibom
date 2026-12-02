import * as THREE from 'three';
import type {
  AlignmentTransform,
  BoardBounds,
  ComponentEntity,
  ModelAxisMode,
} from '../../types/pcb';

export const DEFAULT_ALIGNMENT: AlignmentTransform = {
  offsetX: 0,
  offsetY: 0,
  scale: 1,
  flipY: false,
  boardThickness: 1.6,
  axisMode: 'XY',
  hitboxOpacity: 0.72,
};

/**
 * 将器件的 CAD 坐标转换为 Three.js 场景中的板面 3D 坐标
 */
export function componentToBoardPosition(
  comp: Pick<ComponentEntity, 'x' | 'y' | 'layer'>,
  alignment: AlignmentTransform,
  zOffset = 0.08
): THREE.Vector3 {
  const signedY = alignment.flipY ? -comp.y : comp.y;
  const wx = comp.x * alignment.scale + alignment.offsetX;
  const wy = signedY * alignment.scale + alignment.offsetY;
  const halfT = alignment.boardThickness / 2;
  const wz = comp.layer === 'TOP' ? halfT + zOffset : -(halfT + zOffset);
  return new THREE.Vector3(wx, wy, wz);
}

/**
 * 归一化 3D PCB 模型：
 * - 按 axisMode 将模型平铺至 XY 平面（Z 为板厚方向）
 * - 将包围盒居中于原点 (0, 0, 0)
 * - 估算基板厚度（当存在较高的接插件导致总高度 > 4mm 时回退到标准 1.6mm，避免碰撞盒悬空）
 */
export function normalizeModelGroup(
  rawGroup: THREE.Object3D,
  axisMode: ModelAxisMode
): { wrapper: THREE.Group; bounds: BoardBounds } {
  const wrapper = new THREE.Group();
  wrapper.name = 'pcb-model-wrapper';

  // 先重置变换
  rawGroup.position.set(0, 0, 0);
  rawGroup.rotation.set(0, 0, 0);
  rawGroup.scale.set(1, 1, 1);

  // Gerber 合成板已严格在 XY 平面归零对齐 (0, 0, 0)，不得按单面/伸出器件包围盒二次平移
  const preBounds = rawGroup.userData?.preNormalizedBounds as BoardBounds | undefined;
  if (preBounds) {
    wrapper.add(rawGroup);
    wrapper.updateMatrixWorld(true);
    return { wrapper, bounds: preBounds };
  }

  if (axisMode === 'XZ') {
    // 将 Y-up 平面模型旋转 90° 到 XY 平面 (+Z 朝上)
    rawGroup.rotation.x = Math.PI / 2;
  }

  rawGroup.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(rawGroup);

  if (box.isEmpty()) {
    wrapper.add(rawGroup);
    return {
      wrapper,
      bounds: {
        minX: -40,
        maxX: 40,
        minY: -30,
        maxY: 30,
        width: 80,
        height: 60,
        thickness: 1.6,
      },
    };
  }

  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);

  // 将模型水平居中，Z 轴居中（或尽量让板体居中）
  rawGroup.position.sub(center);
  wrapper.add(rawGroup);
  wrapper.updateMatrixWorld(true);

  const normalizedBox = new THREE.Box3().setFromObject(wrapper);
  const estimatedThickness =
    size.z >= 0.4 && size.z <= 3.6 ? Number(size.z.toFixed(2)) : 1.6;

  return {
    wrapper,
    bounds: {
      minX: normalizedBox.min.x,
      maxX: normalizedBox.max.x,
      minY: normalizedBox.min.y,
      maxY: normalizedBox.max.y,
      width: size.x,
      height: size.y,
      thickness: estimatedThickness,
    },
  };
}

/**
 * 自动猜测模型原始朝向：如果 Y 维度明显小于 X 和 Z，大概率是 Y-up (XZ 平面)
 */
export function detectSuggestedAxisMode(group: THREE.Object3D): ModelAxisMode {
  group.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(group);
  if (box.isEmpty()) return 'XY';
  const size = new THREE.Vector3();
  box.getSize(size);

  if (size.y < size.z * 0.45 && size.y < size.x * 0.45) {
    return 'XZ';
  }
  return 'XY';
}

/**
 * 基于模型包围盒与器件坐标包围盒进行初步中心对齐
 */
export function computeAutoAlignment(
  bounds: BoardBounds | null,
  components: ComponentEntity[],
  base: Partial<AlignmentTransform> = {}
): AlignmentTransform {
  const flipY = base.flipY ?? false;
  const scale = base.scale ?? 1;
  const axisMode = base.axisMode ?? 'XY';
  const hitboxOpacity = base.hitboxOpacity ?? DEFAULT_ALIGNMENT.hitboxOpacity;
  const boardThickness = bounds?.thickness ?? base.boardThickness ?? 1.6;

  if (components.length === 0) {
    return {
      offsetX: 0,
      offsetY: 0,
      scale,
      flipY,
      boardThickness,
      axisMode,
      hitboxOpacity,
    };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const c of components) {
    const cy = flipY ? -c.y : c.y;
    if (c.x < minX) minX = c.x;
    if (c.x > maxX) maxX = c.x;
    if (cy < minY) minY = cy;
    if (cy > maxY) maxY = cy;
  }

  const cadCenterX = (minX + maxX) / 2;
  const cadCenterY = (minY + maxY) / 2;

  const modelCenterX = bounds ? (bounds.minX + bounds.maxX) / 2 : 0;
  const modelCenterY = bounds ? (bounds.minY + bounds.maxY) / 2 : 0;

  return {
    offsetX: Number((modelCenterX - cadCenterX * scale).toFixed(3)),
    offsetY: Number((modelCenterY - cadCenterY * scale).toFixed(3)),
    scale,
    flipY,
    boardThickness,
    axisMode,
    hitboxOpacity,
  };
}

/**
 * 两点基准校准算法：
 * 依次点击板子上两个已知位号焊盘中心，通过 2D 相似/轴向仿射变换反推出精确的
 * (offsetX, offsetY, scale, flipY)
 */
export function solveTwoPointAlignment(
  cadP1: { x: number; y: number },
  cadP2: { x: number; y: number },
  meshP1: { x: number; y: number },
  meshP2: { x: number; y: number }
): Partial<AlignmentTransform> {
  const dxCad = cadP2.x - cadP1.x;
  const dyCad = cadP2.y - cadP1.y;
  const dxMesh = meshP2.x - meshP1.x;
  const dyMesh = meshP2.y - meshP1.y;

  // 判断 Y 轴是否需要翻转（当 Y 方向差值足够大时判定）
  const flipY = Math.abs(dyCad) > 0.05 && Math.abs(dyMesh) > 0.05 ? dyCad * dyMesh < 0 : false;
  const distCad = Math.hypot(dxCad, dyCad);
  const distMesh = Math.hypot(dxMesh, dyMesh);

  let scale = distCad > 1e-4 && distMesh > 1e-4 ? distMesh / distCad : 1;
  // 若缩放值极接近 1.0 (误差 < 3%)，默认贴近真实物理比例，但保留精确拟合结果
  if (!Number.isFinite(scale) || scale <= 0.001 || scale > 1000) {
    scale = 1;
  }

  const signedY1 = flipY ? -cadP1.y : cadP1.y;
  const signedY2 = flipY ? -cadP2.y : cadP2.y;

  // 用两点的平均偏移提高抗手抖精度
  const offsetX1 = meshP1.x - cadP1.x * scale;
  const offsetX2 = meshP2.x - cadP2.x * scale;
  const offsetY1 = meshP1.y - signedY1 * scale;
  const offsetY2 = meshP2.y - signedY2 * scale;

  return {
    offsetX: Number(((offsetX1 + offsetX2) / 2).toFixed(3)),
    offsetY: Number(((offsetY1 + offsetY2) / 2).toFixed(3)),
    scale: Number(scale.toFixed(4)),
    flipY,
  };
}
