import type { OcctMesh, OcctModule } from 'occt-import-js';
import occtWasmUrl from 'occt-import-js/dist/occt-import-js.wasm?url';
import * as THREE from 'three';
import { disposeObject3D, type LoadedModelHandle } from './modelLoader';
import { detectSuggestedAxisMode } from './spatialAligner';

let occtPromise: Promise<OcctModule> | null = null;

/**
 * 懒加载 OpenCascade WASM 解析器（仅在用户上传 .step 或开启联网 STEP 匹配时加载，不影响首屏速度）
 */
export async function getOcctModule(): Promise<OcctModule> {
  if (!occtPromise) {
    occtPromise = (async () => {
      const mod = await import('occt-import-js');
      const factory = (mod.default ?? mod) as unknown as (args?: {
        locateFile?: (path: string) => string;
      }) => Promise<OcctModule>;
      return factory({
        locateFile: () => occtWasmUrl,
      });
    })();
  }
  return occtPromise;
}

function buildThreeMeshFromOcct(meshData: OcctMesh, index: number): THREE.Mesh | null {
  const posArr = meshData.attributes?.position?.array;
  const idxArr = meshData.index?.array;
  if (!posArr || posArr.length === 0 || !idxArr || idxArr.length === 0) {
    return null;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
  if (meshData.attributes.normal?.array?.length) {
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(meshData.attributes.normal.array, 3));
  }
  geometry.setIndex(idxArr);
  if (!geometry.getAttribute('normal')) {
    geometry.computeVertexNormals();
  }

  const defaultColor = meshData.color
    ? new THREE.Color(meshData.color[0], meshData.color[1], meshData.color[2])
    : new THREE.Color(0x94a3b8);

  const defaultMat = new THREE.MeshStandardMaterial({
    color: defaultColor,
    roughness: 0.44,
    metalness: 0.22,
    side: THREE.DoubleSide,
  });

  // 支持 STEP 每个 B-Rep 面的独立颜色（如电阻黑体+银端帽、电容棕体+锡端、麦克风金属壳等）
  const faces = meshData.brep_faces ?? [];
  const hasFaceColors = faces.some((f) => Array.isArray(f.color) && f.color.length >= 3);

  if (!hasFaceColors) {
    const mesh = new THREE.Mesh(geometry, defaultMat);
    mesh.name = meshData.name || `step-mesh-${index}`;
    return mesh;
  }

  const materials: THREE.MeshStandardMaterial[] = [defaultMat];
  const colorMatCache = new Map<string, number>();

  const getMatIndex = (rgb?: [number, number, number] | null): number => {
    if (!rgb || rgb.length < 3) return 0;
    const key = `${rgb[0].toFixed(3)},${rgb[1].toFixed(3)},${rgb[2].toFixed(3)}`;
    const existing = colorMatCache.get(key);
    if (existing !== undefined) return existing;

    // 偏银灰/金黄的金属面自动增强金属质感
    const maxC = Math.max(rgb[0], rgb[1], rgb[2]);
    const minC = Math.min(rgb[0], rgb[1], rgb[2]);
    const isMetallic =
      (maxC > 0.62 && maxC - minC < 0.14) || // 银白金属壳/锡端
      (rgb[0] > 0.65 && rgb[1] > 0.5 && rgb[2] < 0.35); // 沉金引脚
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(rgb[0], rgb[1], rgb[2]),
      roughness: isMetallic ? 0.28 : 0.48,
      metalness: isMetallic ? 0.72 : 0.14,
      side: THREE.DoubleSide,
    });
    const matIdx = materials.length;
    materials.push(mat);
    colorMatCache.set(key, matIdx);
    return matIdx;
  };

  geometry.clearGroups();
  let lastEndTri = -1;
  for (const face of faces) {
    if (face.first > lastEndTri + 1) {
      const gapStart = (lastEndTri + 1) * 3;
      const gapCount = (face.first - (lastEndTri + 1)) * 3;
      geometry.addGroup(gapStart, gapCount, 0);
    }
    const matIdx = getMatIndex(face.color);
    const start = face.first * 3;
    const count = (face.last - face.first + 1) * 3;
    if (count > 0) {
      geometry.addGroup(start, count, matIdx);
    }
    lastEndTri = Math.max(lastEndTri, face.last);
  }
  const totalTris = Math.floor(idxArr.length / 3);
  if (lastEndTri + 1 < totalTris) {
    geometry.addGroup((lastEndTri + 1) * 3, (totalTris - (lastEndTri + 1)) * 3, 0);
  }

  const mesh = new THREE.Mesh(geometry, materials);
  mesh.name = meshData.name || `step-mesh-${index}`;
  return mesh;
}

/**
 * 解析二进制 STEP 缓冲区为 Three.js 网格组（单位统一为毫米 mm）
 */
export async function parseStepBufferToGroup(
  buffer: Uint8Array,
  name = 'step-model',
  linearDeflection = 0.08
): Promise<THREE.Group> {
  const occt = await getOcctModule();
  const result = occt.ReadStepFile(buffer, {
    linearUnit: 'millimeter',
    linearDeflectionType: 'absolute_value',
    linearDeflection,
    angularDeflection: 0.45,
  });

  if (!result || !result.success || !result.meshes || result.meshes.length === 0) {
    throw new Error('STEP 文件解析失败或不包含有效 3D 几何体');
  }

  const group = new THREE.Group();
  group.name = name;

  for (let i = 0; i < result.meshes.length; i++) {
    const mesh = buildThreeMeshFromOcct(result.meshes[i], i);
    if (mesh) {
      group.add(mesh);
    }
  }

  return group;
}

/**
 * 加载用户上传的嘉立创 .step / .stp 3D 模型文件
 */
export async function loadStepFile(file: File): Promise<LoadedModelHandle> {
  const ab = await file.arrayBuffer();
  const group = await parseStepBufferToGroup(new Uint8Array(ab), file.name);
  return {
    group,
    dispose: () => disposeObject3D(group),
  };
}

/**
 * 自动识别 3D 装配体（STEP 或 OBJ）中的“原始 PCB 光板基板”网格，并打标 `userData.isPcbSubstrate = true`
 * 以便叠加到 Gerber 高清彩板上时一键隐藏重复基板，只保留真实 3D 元件！
 */
export function tagBoardSubstrateMeshes(
  root: THREE.Object3D,
  referenceSize?: { width: number; height: number }
): { substrateBox: THREE.Box3 | null; substrateCount: number } {
  root.updateMatrixWorld(true);
  const wholeBox = new THREE.Box3().setFromObject(root);
  const wholeSize = new THREE.Vector3();
  wholeBox.getSize(wholeSize);

  const refW = referenceSize?.width ?? wholeSize.x;
  const refH = referenceSize?.height ?? wholeSize.y;
  const refMinSpan = Math.min(refW, refH);
  const refMaxSpan = Math.max(refW, refH);

  const substrateBox = new THREE.Box3();
  let substrateCount = 0;

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const box = new THREE.Box3().setFromObject(obj);
    if (box.isEmpty()) return;
    const size = new THREE.Vector3();
    box.getSize(size);

    const meshMinXY = Math.min(size.x, size.y);
    const meshMaxXY = Math.max(size.x, size.y);
    const isFlatSlab = size.z >= 0.2 && size.z <= 3.8;
    const nameLooksLikeBoard = /\b(pcb|board|substrate|fr4|boardoutline)\b|电路板|基板/i.test(
      obj.name || ''
    );
    const spanMatchesBoard =
      refMinSpan > 5 &&
      meshMinXY >= refMinSpan * 0.76 &&
      meshMaxXY >= refMaxSpan * 0.76 &&
      meshMinXY <= refMinSpan * 1.25 &&
      meshMaxXY <= refMaxSpan * 1.25;

    const isSubstrate =
      (isFlatSlab && spanMatchesBoard) ||
      (nameLooksLikeBoard && isFlatSlab && meshMinXY >= refMinSpan * 0.55);

    obj.userData.isPcbSubstrate = isSubstrate;
    if (isSubstrate) {
      substrateBox.union(box);
      substrateCount++;
    }
  });

  return {
    substrateBox: substrateCount > 0 ? substrateBox : null,
    substrateCount,
  };
}

/**
 * 切换 3D 装配体中原始 PCB 基板的可见性（叠加在 Gerber 板上时隐藏），
 * 或在单独使用 STEP 模型时对基板进行实时换色
 */
export function applySubstrateStyle(
  root: THREE.Object3D,
  hideSubstrate: boolean,
  recolorHex?: string
) {
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (!obj.userData.isPcbSubstrate) return;

    obj.visible = !hideSubstrate;
    if (!hideSubstrate && recolorHex) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (m instanceof THREE.MeshStandardMaterial) {
          if (!m.userData.origColorHex) {
            m.userData.origColorHex = m.color.getHex();
          }
          m.color.set(recolorHex);
        }
      }
    }
  });
}

/**
 * 将 LCEDA 导出的 STEP / OBJ 3D 装配体与已居中的 Gerber 3D PCB 自动对齐叠加：
 * - 自动适配 XY/XZ 轴向
 * - 优先使用识别出的原始基板中心作为对齐锚点（不受伸出板边的排针/USB 影响）
 * - 非正方形板自动检测 90° 旋转匹配，并支持用户手动 0°/90°/180°/270° 微调
 */
export function prepareOverlayOnGerber(
  rawGroup: THREE.Group,
  gerberWidth: number,
  gerberHeight: number,
  hideSourceBoard: boolean,
  extraRotateZDeg: 0 | 90 | 180 | 270 = 0
): THREE.Group {
  const wrapper = new THREE.Group();
  wrapper.name = 'lceda-3d-components-overlay';

  rawGroup.position.set(0, 0, 0);
  rawGroup.rotation.set(0, 0, 0);
  rawGroup.scale.set(1, 1, 1);

  const axisMode = detectSuggestedAxisMode(rawGroup);
  if (axisMode === 'XZ') {
    rawGroup.rotation.x = Math.PI / 2;
  }

  rawGroup.updateMatrixWorld(true);
  const { substrateBox } = tagBoardSubstrateMeshes(rawGroup, {
    width: gerberWidth,
    height: gerberHeight,
  });

  const anchorBox = substrateBox ?? new THREE.Box3().setFromObject(rawGroup);
  const anchorCenter = new THREE.Vector3();
  const anchorSize = new THREE.Vector3();
  anchorBox.getCenter(anchorCenter);
  anchorBox.getSize(anchorSize);

  // 将模型以基板中心归零至原点
  rawGroup.position.sub(anchorCenter);

  // 非正方形板如果 STEP 长宽与 Gerber 恰好互换，自动旋转 90°
  let autoRotZ = 0;
  if (Math.abs(gerberWidth - gerberHeight) > 2.5) {
    const directErr =
      Math.abs(anchorSize.x - gerberWidth) + Math.abs(anchorSize.y - gerberHeight);
    const swappedErr =
      Math.abs(anchorSize.x - gerberHeight) + Math.abs(anchorSize.y - gerberWidth);
    if (swappedErr + 2.0 < directErr) {
      autoRotZ = 90;
    }
  }

  wrapper.add(rawGroup);
  wrapper.rotation.z = (((autoRotZ + extraRotateZDeg) % 360) * Math.PI) / 180;
  applySubstrateStyle(rawGroup, hideSourceBoard);
  wrapper.updateMatrixWorld(true);

  return wrapper;
}

/**
 * 探测哪些元器件位置已被 LCEDA 导出的 3D 元件模型覆盖（供联网补齐跳过已有模型、及 Inspector 状态显示）
 */
export function detectCoveredDesignators(
  overlayRoot: THREE.Object3D,
  components: Array<{ designator: string; x: number; y: number; layer: 'TOP' | 'BOTTOM' }>,
  offsetX: number,
  offsetY: number,
  scale: number,
  flipY: boolean
): Set<string> {
  const covered = new Set<string>();
  overlayRoot.updateMatrixWorld(true);

  const partBoxes: Array<{ minX: number; maxX: number; minY: number; maxY: number; midZ: number }> =
    [];
  overlayRoot.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (obj.userData.isPcbSubstrate) return;
    if (!obj.visible) return;
    const b = new THREE.Box3().setFromObject(obj);
    if (b.isEmpty()) return;
    partBoxes.push({
      minX: b.min.x - 0.35,
      maxX: b.max.x + 0.35,
      minY: b.min.y - 0.35,
      maxY: b.max.y + 0.35,
      midZ: (b.min.z + b.max.z) / 2,
    });
  });

  if (partBoxes.length === 0) return covered;

  for (const c of components) {
    const signedY = flipY ? -c.y : c.y;
    const wx = c.x * scale + offsetX;
    const wy = signedY * scale + offsetY;
    for (const pb of partBoxes) {
      if (wx >= pb.minX && wx <= pb.maxX && wy >= pb.minY && wy <= pb.maxY) {
        // 确认在正确板面（或通孔器件跨越正反面）
        const onExpectedSide =
          c.layer === 'TOP' ? pb.midZ >= -0.4 : pb.midZ <= 0.4;
        if (onExpectedSide) {
          covered.add(c.designator);
          break;
        }
      }
    }
  }

  return covered;
}
