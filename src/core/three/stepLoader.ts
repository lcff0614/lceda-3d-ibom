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

    if (!isFlatSlab || !spanMatchesBoard) return;

    const horizArea = computeHorizontalProjectedArea(obj);
    const areaRatio = horizArea / refArea;

    // 真实基板（单面 >= 0.45，双面 ~1.8-2.0），分散在板面各处的元器件合批网格通常 < 0.22
    const isSubstrate = areaRatio >= 0.42 || (nameLooksLikeBoard && areaRatio >= 0.24);
    if (isSubstrate) {
      obj.userData.isPcbSubstrate = true;
      substrateMeshes.push(obj);
      substrateBox.union(box);
    }
  });

  // 安全保护：如果整个文件只有融合在一起的网格（全部被标成了基板），宁可保留也不全部隐藏
  if (substrateMeshes.length > 0 && substrateMeshes.length >= allMeshes.length) {
    for (const m of substrateMeshes) {
      m.userData.isPcbSubstrate = false;
    }
    return {
      substrateBox,
      substrateCount: 0,
      totalMeshCount: allMeshes.length,
    };
  }

  return {
    substrateBox: substrateMeshes.length > 0 ? substrateBox : null,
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
