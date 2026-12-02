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
 * 计算网格在世界 XY 平面上的水平面投影总面积（仅统计法向接近 ±Z 的水平三角面）
 * 用途：精准区分真正的 PCB 光板（水平面积 >= 42% 板面积）与散布在板四角的元器件合批网格（包围盒很大但实际水平面积 < 18%）！
 */
function computeHorizontalProjectedArea(mesh: THREE.Mesh): number {
  const geo = mesh.geometry;
  const pos = geo.getAttribute('position');
  if (!pos || pos.count < 3) return 0;

  const index = geo.getIndex();
  const triCount = index ? Math.floor(index.count / 3) : Math.floor(pos.count / 3);
  if (triCount === 0) return 0;

  const mat = mesh.matrixWorld;
  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const cross = new THREE.Vector3();

  let area = 0;
  for (let t = 0; t < triCount; t++) {
    const i0 = index ? index.getX(t * 3) : t * 3;
    const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;

    v0.fromBufferAttribute(pos, i0).applyMatrix4(mat);
    v1.fromBufferAttribute(pos, i1).applyMatrix4(mat);
    v2.fromBufferAttribute(pos, i2).applyMatrix4(mat);

    e1.subVectors(v1, v0);
    e2.subVectors(v2, v0);
    cross.crossVectors(e1, e2);

    const len = cross.length();
    if (len > 1e-8 && Math.abs(cross.z) / len >= 0.8) {
      area += 0.5 * Math.abs(cross.z);
    }
  }
  return area;
}

/**
 * 自动识别 3D 装配体（STEP 或 OBJ）中的“原始 PCB 光板基板”网格，并打标 `userData.isPcbSubstrate = true`
 * - 使用真实水平投影面积过滤，杜绝把同材质合并的四角贴片/麦克风误判为基板并隐藏
 * - 安全兜底：如果全部网格都被判定为基板（单一融合模型），则全部保留可见，绝不让 3D 模型变空白
 */
export function tagBoardSubstrateMeshes(
  root: THREE.Object3D,
  referenceSize?: { width: number; height: number }
): { substrateBox: THREE.Box3 | null; substrateCount: number; totalMeshCount: number } {
  root.updateMatrixWorld(true);
  const wholeBox = new THREE.Box3().setFromObject(root);
  const wholeSize = new THREE.Vector3();
  wholeBox.getSize(wholeSize);

  const refW = referenceSize?.width ?? wholeSize.x;
  const refH = referenceSize?.height ?? wholeSize.y;
  const refMinSpan = Math.min(refW, refH);
  const refMaxSpan = Math.max(refW, refH);
  const refArea = Math.max(refW * refH, 1);

  const allMeshes: THREE.Mesh[] = [];
  const substrateMeshes: THREE.Mesh[] = [];
  const substrateBox = new THREE.Box3();

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    allMeshes.push(obj);
    obj.userData.isPcbSubstrate = false;

    const box = new THREE.Box3().setFromObject(obj);
    if (box.isEmpty()) return;
    const size = new THREE.Vector3();
    box.getSize(size);

    const meshMinXY = Math.min(size.x, size.y);
    const meshMaxXY = Math.max(size.x, size.y);
    // 真正的 PCB 光板可能是 0.4~3.6mm 厚的板体，也可能是 OBJ 里厚度接近 0 的顶/底贴图平面
    const isFlatSlab = size.z <= 3.6;
    const matNames = (Array.isArray(obj.material) ? obj.material : [obj.material])
      .map((m) => m?.name || '')
      .join(' ');
    const combinedName = `${obj.name || ''} ${matNames}`;
    const nameLooksLikeBoard =
      /\b(pcb|board|substrate|fr4|boardoutline|soldermask|top_?layer|bot(?:tom)?_?layer|silkscreen)\b|电路板|基板/i.test(
        combinedName
      );
    const spanMatchesBoard =
      refMinSpan > 5 &&
      meshMinXY >= refMinSpan * 0.72 &&
      meshMaxXY >= refMaxSpan * 0.72 &&
      meshMinXY <= refMinSpan * 1.28 &&
      meshMaxXY <= refMaxSpan * 1.28;

    if (!isFlatSlab) return;

    // OBJ 导出的整板平铺 2D 丝印/铜皮层（厚度 <= 0.08mm 且跨度 >= 45% 板宽）直接归类为原基板层
    const isFlatBoardOverlayPlane =
      size.z <= 0.08 && meshMaxXY >= refMinSpan * 0.45 && meshMinXY >= refMinSpan * 0.28;

    if (!isFlatBoardOverlayPlane && !spanMatchesBoard) return;

    const horizArea = computeHorizontalProjectedArea(obj);
    const areaRatio = horizArea / refArea;

    // 真实基板（单面 >= 0.45，双面 ~1.8-2.0），或整板 2D 丝印/铜皮平面
    const isSubstrate =
      isFlatBoardOverlayPlane ||
      (spanMatchesBoard && (areaRatio >= 0.42 || (nameLooksLikeBoard && areaRatio >= 0.24)));

    if (isSubstrate) {
      obj.userData.isPcbSubstrate = true;
      substrateMeshes.push(obj);
      // 仅用真实厚板体（或大面积基板）作为对齐锚框，避免局部丝印拉偏中心
      if (spanMatchesBoard && areaRatio >= 0.35) {
        substrateBox.union(box);
      }
    }
  });

  // Pass 2: 识别 EasyEDA OBJ 中单独拆出的 PCB 垂直侧边切边墙 (FR4 边壁：XY 与板框一致且 Z 严格落在基板厚度内)
  if (!substrateBox.isEmpty()) {
    for (const obj of allMeshes) {
      if (obj.userData.isPcbSubstrate) continue;
      const box = new THREE.Box3().setFromObject(obj);
      if (box.isEmpty()) continue;
      const size = new THREE.Vector3();
      box.getSize(size);
      const meshMinXY = Math.min(size.x, size.y);
      const meshMaxXY = Math.max(size.x, size.y);
      const matchesBoardEdgeXY =
        Math.abs(meshMinXY - refMinSpan) <= Math.max(1.5, refMinSpan * 0.06) &&
        Math.abs(meshMaxXY - refMaxSpan) <= Math.max(1.5, refMaxSpan * 0.06);
      const insideBoardZ =
        box.min.z >= substrateBox.min.z - 0.18 && box.max.z <= substrateBox.max.z + 0.18;
      if (matchesBoardEdgeXY && insideBoardZ) {
        obj.userData.isPcbSubstrate = true;
        substrateMeshes.push(obj);
      }
    }
  }

  // 安全保护：如果整个文件只有融合在一起的网格（全部被标成了基板），宁可保留也不全部隐藏
  if (substrateMeshes.length > 0 && substrateMeshes.length >= allMeshes.length) {
    for (const m of substrateMeshes) {
      m.userData.isPcbSubstrate = false;
    }
    return {
      substrateBox: substrateBox.isEmpty() ? null : substrateBox,
      substrateCount: 0,
      totalMeshCount: allMeshes.length,
    };
  }

  return {
    substrateBox: !substrateBox.isEmpty() ? substrateBox : null,
    substrateCount: substrateMeshes.length,
    totalMeshCount: allMeshes.length,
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
    if (!obj.userData.isPcbSubstrate) {
      obj.visible = true;
      return;
    }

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

const KNOWN_CAD_SCALES = [1.0, 0.254, 2.54, 25.4, 10.0, 0.1, 1000.0, 0.001, 0.0254];

function detectOverlayScale(
  rawSizeX: number,
  rawSizeY: number,
  gerberWidth: number,
  gerberHeight: number
): number {
  const rawMax = Math.max(rawSizeX, rawSizeY);
  const rawMin = Math.min(rawSizeX, rawSizeY);
  const gerberMax = Math.max(gerberWidth, gerberHeight);
  const gerberMin = Math.min(gerberWidth, gerberHeight);

  if (rawMax < 1e-5 || gerberMax < 1) return 1.0;
  const ratio = gerberMax / rawMax;
  if (ratio >= 0.84 && ratio <= 1.2) return 1.0;

  // 优先吸附常见 CAD 导出单位倍率（嘉立创 10mil=0.254、cm=10、inch=25.4、m=1000）
  for (const candidate of KNOWN_CAD_SCALES) {
    if (Math.abs(ratio - candidate) / candidate <= 0.1) {
      return candidate;
    }
  }

  // 若长宽比一致，按实际物理板框比例缩放
  const rawAspect = rawMin > 1e-5 ? rawMax / rawMin : 1;
  const gerberAspect = gerberMin > 1e-5 ? gerberMax / gerberMin : 1;
  if (Math.abs(rawAspect - gerberAspect) / Math.max(gerberAspect, 1) <= 0.25) {
    return Number(ratio.toFixed(4));
  }

  return 1.0;
}

export interface PreparedOverlayResult {
  wrapper: THREE.Group;
  visibleMeshCount: number;
  hiddenSubstrateCount: number;
  detectedScale: number;
}

/**
 * 将 LCEDA 导出的 STEP / OBJ 3D 装配体与已居中的 Gerber 3D PCB 自动对齐叠加：
 * - 自动适配 XY/XZ 轴向与单位倍率（兼容 mm / 10mil / cm / inch / m）
 * - 优先使用识别出的原始基板中心作为对齐锚点（不受伸出板边的排针/USB 影响）
 * - 非正方形板自动检测 90° 旋转匹配，并支持用户手动 0°/90°/180°/270° 与上下翻转微调
 */
export function prepareOverlayOnGerber(
  rawGroup: THREE.Group,
  gerberWidth: number,
  gerberHeight: number,
  hideSourceBoard: boolean,
  extraRotateZDeg: 0 | 90 | 180 | 270 = 0,
  flipZ = false
): PreparedOverlayResult {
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
  const rawBox = new THREE.Box3().setFromObject(rawGroup);
  const rawSize = new THREE.Vector3();
  rawBox.getSize(rawSize);

  const detectedScale = detectOverlayScale(rawSize.x, rawSize.y, gerberWidth, gerberHeight);
  if (Math.abs(detectedScale - 1) > 1e-4) {
    rawGroup.scale.setScalar(detectedScale);
    rawGroup.updateMatrixWorld(true);
  }

  const { substrateBox, substrateCount, totalMeshCount } = tagBoardSubstrateMeshes(rawGroup, {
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

  // 非正方形板如果 STEP/OBJ 长宽与 Gerber 恰好互换，自动旋转 90°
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
  wrapper.rotation.set(
    flipZ ? Math.PI : 0,
    0,
    (((autoRotZ + extraRotateZDeg) % 360) * Math.PI) / 180
  );
  applySubstrateStyle(rawGroup, hideSourceBoard);
  wrapper.updateMatrixWorld(true);

  const hiddenCount = hideSourceBoard ? substrateCount : 0;
  return {
    wrapper,
    visibleMeshCount: Math.max(0, totalMeshCount - hiddenCount),
    hiddenSubstrateCount: hiddenCount,
    detectedScale,
  };
}

export interface BindableComponentInfo {
  designator: string;
  comment: string;
  footprint: string;
  lcscPart: string;
  x: number;
  y: number;
  rotation: number;
  layer: 'TOP' | 'BOTTOM';
  estimatedSize: { w: number; h: number };
}

/**
 * 将 3D 元件层（OBJ / STEP）中的每个非基板网格精确绑定到对应的位号 (designator)，
 * 使每个元器件可以随焊接状态独立显隐（未焊隐藏、已焊显示），并为同封装缺失器件提供克隆源！
 */
export function bindOverlayMeshesToComponents(
  overlayRoot: THREE.Object3D,
  components: BindableComponentInfo[],
  offsetX: number,
  offsetY: number,
  scale: number,
  flipY: boolean
): Map<string, THREE.Mesh[]> {
  const boundMap = new Map<string, THREE.Mesh[]>();
  if (components.length === 0) return boundMap;

  overlayRoot.updateMatrixWorld(true);

  const compPositions = components.map((c) => {
    const signedY = flipY ? -c.y : c.y;
    const wx = c.x * scale + offsetX;
    const wy = signedY * scale + offsetY;
    const isTestPoint = /^TP\d*/i.test(c.designator);
    const maxRadius = Math.max(
      Math.hypot(c.estimatedSize.w, c.estimatedSize.h) * 0.65 * scale + 0.85,
      1.6
    );
    return { comp: c, wx, wy, isTestPoint, maxRadius };
  });

  overlayRoot.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (obj.userData.isPcbSubstrate) {
      obj.userData.boundDesignator = undefined;
      return;
    }

    obj.userData.isOverlayPart = true;
    obj.userData.boundDesignator = undefined;

    const box = new THREE.Box3().setFromObject(obj);
    if (box.isEmpty()) return;

    const center = new THREE.Vector3();
    box.getCenter(center);

    let bestDes: string | null = null;
    let bestScore = Infinity;

    for (const info of compPositions) {
      if (info.isTestPoint) continue;

      const onExpectedSide =
        info.comp.layer === 'TOP' ? center.z >= -0.45 : center.z <= 0.45;
      if (!onExpectedSide) continue;

      const dist = Math.hypot(center.x - info.wx, center.y - info.wy);
      // 同时检查网格中心是否落在组件包络内，防止麦克风等偏心封装漏绑
      const insideExpanded =
        center.x >= info.wx - info.maxRadius &&
        center.x <= info.wx + info.maxRadius &&
        center.y >= info.wy - info.maxRadius &&
        center.y <= info.wy + info.maxRadius;

      if (!insideExpanded || dist > info.maxRadius) continue;

      if (dist < bestScore) {
        bestScore = dist;
        bestDes = info.comp.designator;
      }
    }

    if (bestDes) {
      obj.userData.boundDesignator = bestDes;
      let list = boundMap.get(bestDes);
      if (!list) {
        list = [];
        boundMap.set(bestDes, list);
      }
      list.push(obj);
    }
  });

  return boundMap;
}

function getDesignatorPrefix(designator: string): string {
  const m = designator.match(/^([A-Z]+)/i);
  return (m ? m[1] : designator).toUpperCase();
}

/**
 * 同板同封装 3D 元件克隆补齐：
 * 当 LCEDA 导出的 OBJ/STEP 中漏掉了部分器件（例如 R6 / R7 未导出，但同板 R1~R5 / R8 已有真实 0603 模型），
 * 自动从同板上同货号/同封装的已有 LCEDA 3D 模型克隆一份并精确摆放到缺失位号的坐标与旋转角！
 */
export function cloneSiblingModelsForMissingComponents(
  overlayRoot: THREE.Object3D,
  boundMap: Map<string, THREE.Mesh[]>,
  components: BindableComponentInfo[],
  offsetX: number,
  offsetY: number,
  scale: number,
  flipY: boolean
): { group: THREE.Group; clonedDesignators: Set<string> } {
  const cloneRoot = new THREE.Group();
  cloneRoot.name = 'lceda-sibling-cloned-components';
  const clonedDesignators = new Set<string>();

  if (boundMap.size === 0) {
    return { group: cloneRoot, clonedDesignators };
  }

  overlayRoot.updateMatrixWorld(true);

  const compByDes = new Map<string, BindableComponentInfo>();
  for (const c of components) {
    compByDes.set(c.designator, c);
  }

  const donors: Array<{ comp: BindableComponentInfo; meshes: THREE.Mesh[] }> = [];
  for (const [des, meshes] of boundMap.entries()) {
    const c = compByDes.get(des);
    if (c && meshes.length > 0) {
      donors.push({ comp: c, meshes });
    }
  }

  const findDonor = (target: BindableComponentInfo) => {
    const tFp = target.footprint.trim().toUpperCase();
    const tLcsc = target.lcscPart.trim().toUpperCase();
    const tPrefix = getDesignatorPrefix(target.designator);

    // 1. 同立创货号 + 同封装
    if (tLcsc) {
      const m1 = donors.find(
        (d) =>
          d.comp.lcscPart.trim().toUpperCase() === tLcsc &&
          (!tFp || d.comp.footprint.trim().toUpperCase() === tFp)
      );
      if (m1) return m1;
    }

    // 2. 同封装 + 同位号前缀 (如 R6/R7 匹配 R1/R5 的 R0603，不误匹配 C0603)
    if (tFp) {
      const m2 = donors.find(
        (d) =>
          d.comp.footprint.trim().toUpperCase() === tFp &&
          getDesignatorPrefix(d.comp.designator) === tPrefix
      );
      if (m2) return m2;
    }

    // 3. 仅同立创货号
    if (tLcsc) {
      const m3 = donors.find((d) => d.comp.lcscPart.trim().toUpperCase() === tLcsc);
      if (m3) return m3;
    }

    // 4. 同位号前缀 + 相同封装尺寸 (如 R0603 与 0603 命名略有差异)
    if (['R', 'C', 'L', 'D', 'LED', 'M', 'MIC'].includes(tPrefix)) {
      const m4 = donors.find(
        (d) =>
          getDesignatorPrefix(d.comp.designator) === tPrefix &&
          Math.abs(d.comp.estimatedSize.w - target.estimatedSize.w) <= 0.15 &&
          Math.abs(d.comp.estimatedSize.h - target.estimatedSize.h) <= 0.15
      );
      if (m4) return m4;
    }

    return null;
  };

  for (const target of components) {
    if (boundMap.has(target.designator)) continue;
    if (/^TP\d*/i.test(target.designator)) continue;

    const donor = findDonor(target);
    if (!donor) continue;

    const donorSignedY = flipY ? -donor.comp.y : donor.comp.y;
    const donorWx = donor.comp.x * scale + offsetX;
    const donorWy = donorSignedY * scale + offsetY;
    const donorRotRad = ((flipY ? -donor.comp.rotation : donor.comp.rotation) * Math.PI) / 180;

    const targetSignedY = flipY ? -target.y : target.y;
    const targetWx = target.x * scale + offsetX;
    const targetWy = targetSignedY * scale + offsetY;
    const targetRotRad = ((flipY ? -target.rotation : target.rotation) * Math.PI) / 180;

    // 构造 donor -> 原点 -> target 的精确刚体变换矩阵（ZYX 顺序保证同面严格按 targetRot - donorRot 旋转，跨面正确翻转 Z）
    const donorFrame = new THREE.Matrix4().compose(
      new THREE.Vector3(donorWx, donorWy, 0),
      new THREE.Quaternion().setFromEuler(
        new THREE.Euler(donor.comp.layer === 'BOTTOM' ? Math.PI : 0, 0, donorRotRad, 'ZYX')
      ),
      new THREE.Vector3(1, 1, 1)
    );
    const targetFrame = new THREE.Matrix4().compose(
      new THREE.Vector3(targetWx, targetWy, 0),
      new THREE.Quaternion().setFromEuler(
        new THREE.Euler(target.layer === 'BOTTOM' ? Math.PI : 0, 0, targetRotRad, 'ZYX')
      ),
      new THREE.Vector3(1, 1, 1)
    );

    const deltaMatrix = new THREE.Matrix4().multiplyMatrices(
      targetFrame,
      donorFrame.clone().invert()
    );

    const partGroup = new THREE.Group();
    partGroup.name = `sibling-clone-${target.designator}`;

    for (const srcMesh of donor.meshes) {
      const worldMat = new THREE.Matrix4().multiplyMatrices(deltaMatrix, srcMesh.matrixWorld);
      const clone = new THREE.Mesh(srcMesh.geometry, srcMesh.material);
      clone.name = `${target.designator}__${srcMesh.name}`;
      clone.matrixAutoUpdate = true;
      worldMat.decompose(clone.position, clone.quaternion, clone.scale);
      clone.userData = {
        isPcbSubstrate: false,
        isOverlayPart: true,
        isSiblingClone: true,
        boundDesignator: target.designator,
      };
      partGroup.add(clone);
    }

    cloneRoot.add(partGroup);
    clonedDesignators.add(target.designator);
  }

  return { group: cloneRoot, clonedDesignators };
}

/**
 * 实时按焊接状态控制每个 3D 元器件模型的可见性（零重建开销，60fps 即时响应 Space 打卡）：
 * - 'soldered-only': 未焊接隐藏模型，标记已焊接后立即显示该器件的 3D 模型
 * - 'all': 全部显示
 * - 'none': 全部隐藏
 */
export function applyComponentVisibility(
  root: THREE.Object3D | null,
  solderedMap: Record<string, boolean>,
  mode: 'soldered-only' | 'all' | 'none',
  hideSourceBoard: boolean
) {
  if (!root) return;

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;

    if (obj.userData.isPcbSubstrate) {
      obj.visible = !hideSourceBoard;
      return;
    }

    const des = obj.userData.boundDesignator as string | undefined;
    if (des) {
      if (mode === 'none') {
        obj.visible = false;
      } else if (mode === 'all') {
        obj.visible = true;
      } else {
        obj.visible = Boolean(solderedMap[des]);
      }
      return;
    }

    if (obj.userData.isOverlayPart) {
      obj.visible = mode === 'all';
    }
  });
}

/**
 * 探测哪些元器件位置已被 LCEDA 导出的 3D 元件模型覆盖
 */
export function detectCoveredDesignators(
  overlayRoot: THREE.Object3D,
  components: BindableComponentInfo[],
  offsetX: number,
  offsetY: number,
  scale: number,
  flipY: boolean
): Set<string> {
  const bound = bindOverlayMeshesToComponents(
    overlayRoot,
    components,
    offsetX,
    offsetY,
    scale,
    flipY
  );
  return new Set(bound.keys());
}
