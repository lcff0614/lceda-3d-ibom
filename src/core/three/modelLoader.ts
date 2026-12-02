import JSZip from 'jszip';
import * as THREE from 'three';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import type { ComponentEntity, PcbAppearance } from '../../types/pcb';
import { DEFAULT_PCB_APPEARANCE, resolvePcbTheme } from '../gerber/pcbThemes';

export interface LoadedModelHandle {
  group: THREE.Group;
  dispose: () => void;
}

/**
 * 内存态加载嘉立创导出的 OBJ.zip（包含 .obj / .mtl / 丝印与焊盘贴图）
 * 使用 LoadingManager.setURLModifier 拦截贴图路径并重定向到内存 Blob URL
 */
export async function loadLcedaObjZip(zipFile: File): Promise<LoadedModelHandle> {
  const zip = await JSZip.loadAsync(zipFile);
  const blobUrls = new Map<string, string>();
  let objContent = '';
  let mtlContent = '';

  for (const [path, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const fileName = path.split('/').pop() ?? path;
    const lower = fileName.toLowerCase();

    if (lower.endsWith('.obj') && !objContent) {
      objContent = await entry.async('text');
    } else if (lower.endsWith('.mtl') && !mtlContent) {
      mtlContent = await entry.async('text');
    } else if (!lower.endsWith('.csv') && !lower.endsWith('.txt')) {
      const blob = await entry.async('blob');
      const url = URL.createObjectURL(blob);
      blobUrls.set(fileName, url);
      blobUrls.set(fileName.toLowerCase(), url);
    }
  }

  if (!objContent) {
    revokeUrls(blobUrls);
    throw new Error('压缩包中未找到 .obj 模型文件');
  }

  return parseObjAndMtl(objContent, mtlContent, blobUrls);
}

/**
 * 加载散落的 .obj (+ 可选 .mtl 与贴图文件)
 */
export async function loadLooseObjFiles(
  objFile: File,
  mtlFile?: File,
  textureFiles: File[] = []
): Promise<LoadedModelHandle> {
  const blobUrls = new Map<string, string>();
  for (const tex of textureFiles) {
    const url = URL.createObjectURL(tex);
    blobUrls.set(tex.name, url);
    blobUrls.set(tex.name.toLowerCase(), url);
  }

  const objContent = await objFile.text();
  const mtlContent = mtlFile ? await mtlFile.text() : '';

  return parseObjAndMtl(objContent, mtlContent, blobUrls);
}

/**
 * 将 OBJLoader 合并在同一个 Mesh 里的多个材质组 (geometry.groups) 拆分为独立子 Mesh，
 * 以便精准隐藏 PCB 原始基板材质而不误隐藏任何 3D 元器件！
 */
function splitMultiMaterialMeshes(root: THREE.Group) {
  const targets: THREE.Mesh[] = [];
  root.traverse((obj) => {
    if (
      obj instanceof THREE.Mesh &&
      Array.isArray(obj.material) &&
      obj.geometry.groups.length > 1
    ) {
      targets.push(obj);
    }
  });

  for (const mesh of targets) {
    const parent = mesh.parent;
    if (!parent) continue;
    const geo = mesh.geometry;
    const mats = mesh.material as THREE.Material[];
    const posAttr = geo.getAttribute('position');
    const normAttr = geo.getAttribute('normal');
    const uvAttr = geo.getAttribute('uv');
    const indexAttr = geo.getIndex();

    if (!posAttr) continue;

    const splitGroup = new THREE.Group();
    splitGroup.name = mesh.name || 'obj-split-group';
    splitGroup.position.copy(mesh.position);
    splitGroup.rotation.copy(mesh.rotation);
    splitGroup.scale.copy(mesh.scale);

    for (let gi = 0; gi < geo.groups.length; gi++) {
      const grp = geo.groups[gi];
      if (grp.count <= 0) continue;
      const mat = mats[grp.materialIndex ?? 0] ?? mats[0];
      const subGeo = new THREE.BufferGeometry();

      if (indexAttr) {
        const subPositions = new Float32Array(grp.count * 3);
        const subNormals = normAttr ? new Float32Array(grp.count * 3) : null;
        const subUvs = uvAttr ? new Float32Array(grp.count * 2) : null;
        for (let i = 0; i < grp.count; i++) {
          const vi = indexAttr.getX(grp.start + i);
          subPositions[i * 3] = posAttr.getX(vi);
          subPositions[i * 3 + 1] = posAttr.getY(vi);
          subPositions[i * 3 + 2] = posAttr.getZ(vi);
          if (subNormals && normAttr) {
            subNormals[i * 3] = normAttr.getX(vi);
            subNormals[i * 3 + 1] = normAttr.getY(vi);
            subNormals[i * 3 + 2] = normAttr.getZ(vi);
          }
          if (subUvs && uvAttr) {
            subUvs[i * 2] = uvAttr.getX(vi);
            subUvs[i * 2 + 1] = uvAttr.getY(vi);
          }
        }
        subGeo.setAttribute('position', new THREE.BufferAttribute(subPositions, 3));
        if (subNormals) subGeo.setAttribute('normal', new THREE.BufferAttribute(subNormals, 3));
        if (subUvs) subGeo.setAttribute('uv', new THREE.BufferAttribute(subUvs, 2));
      } else {
        const start = grp.start;
        const end = Math.min(posAttr.count, grp.start + grp.count);
        const count = end - start;
        if (count <= 0) continue;

        const subPos = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) {
          subPos[i * 3] = posAttr.getX(start + i);
          subPos[i * 3 + 1] = posAttr.getY(start + i);
          subPos[i * 3 + 2] = posAttr.getZ(start + i);
        }
        subGeo.setAttribute('position', new THREE.BufferAttribute(subPos, 3));

        if (normAttr) {
          const subNorm = new Float32Array(count * 3);
          for (let i = 0; i < count; i++) {
            subNorm[i * 3] = normAttr.getX(start + i);
            subNorm[i * 3 + 1] = normAttr.getY(start + i);
            subNorm[i * 3 + 2] = normAttr.getZ(start + i);
          }
          subGeo.setAttribute('normal', new THREE.BufferAttribute(subNorm, 3));
        }
        if (uvAttr) {
          const subUv = new Float32Array(count * 2);
          for (let i = 0; i < count; i++) {
            subUv[i * 2] = uvAttr.getX(start + i);
            subUv[i * 2 + 1] = uvAttr.getY(start + i);
          }
          subGeo.setAttribute('uv', new THREE.BufferAttribute(subUv, 2));
        }
      }

      if (!subGeo.getAttribute('normal')) {
        subGeo.computeVertexNormals();
      }

      const subMesh = new THREE.Mesh(subGeo, mat.clone());
      subMesh.name = `${mesh.name || 'obj'}__${mat.name || `mat_${gi}`}`;
      splitGroup.add(subMesh);
    }

    parent.add(splitGroup);
    parent.remove(mesh);
    geo.dispose();
    for (const m of mats) m.dispose();
  }
}

function parseObjAndMtl(
  objContent: string,
  mtlContent: string,
  blobUrls: Map<string, string>
): LoadedModelHandle {
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => {
    const cleanName = decodeURIComponent(url.split(/[\\/]/).pop() || url);
    return blobUrls.get(cleanName) ?? blobUrls.get(cleanName.toLowerCase()) ?? url;
  });

  const objLoader = new OBJLoader(manager);
  if (mtlContent) {
    const mtlLoader = new MTLLoader(manager);
    const materials = mtlLoader.parse(mtlContent, '');
    materials.preload();
    objLoader.setMaterials(materials);
  }

  const group = objLoader.parse(objContent);
  splitMultiMaterialMeshes(group);

  // 为缺少贴图或暗沉材质做平滑双面渲染与质感优化，避免丝印背面不可见
  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = false;
      obj.receiveShadow = false;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (m) {
          m.side = THREE.DoubleSide;
        }
      }
    }
  });

  return {
    group,
    dispose: () => {
      disposeObject3D(group);
      revokeUrls(blobUrls);
    },
  };
}

function revokeUrls(urls: Map<string, string>) {
  const unique = new Set(urls.values());
  for (const u of unique) {
    URL.revokeObjectURL(u);
  }
}

export function disposeObject3D(root: THREE.Object3D) {
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) {
      obj.geometry?.dispose();
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (!mat) continue;
        const std = mat as THREE.MeshStandardMaterial;
        std.map?.dispose();
        std.normalMap?.dispose();
        std.roughnessMap?.dispose();
        mat.dispose();
      }
    }
  });
}

/**
 * 当用户只上传了 BOM + 坐标文件但暂未上传 3D 模型时，
 * 自动按坐标外框生成一张带丝印位号和焊盘预览的 3D 虚拟基板！
 */
export function buildFallbackBoardMesh(
  components: ComponentEntity[],
  boardThickness = 1.6,
  appearance: PcbAppearance = DEFAULT_PCB_APPEARANCE
): LoadedModelHandle {
  let minX = -35;
  let maxX = 35;
  let minY = -25;
  let maxY = 25;

  if (components.length > 0) {
    minX = Infinity;
    maxX = -Infinity;
    minY = Infinity;
    maxY = -Infinity;
    for (const c of components) {
      minX = Math.min(minX, c.x - c.estimatedSize.w / 2);
      maxX = Math.max(maxX, c.x + c.estimatedSize.w / 2);
      minY = Math.min(minY, c.y - c.estimatedSize.h / 2);
      maxY = Math.max(maxY, c.y + c.estimatedSize.h / 2);
    }
    const pad = 6;
    minX -= pad;
    maxX += pad;
    minY -= pad;
    maxY += pad;
  }

  const width = Math.max(maxX - minX, 30);
  const height = Math.max(maxY - minY, 20);
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;

  return buildProceduralPcbGroup({
    width,
    height,
    thickness: boardThickness,
    components,
    centerOffset: { x: centerX, y: centerY },
    detailed3DParts: false,
    boardTitle: 'VIRTUAL PCB PREVIEW (导入 Gerber.zip 可显示真实焊盘与丝印)',
    appearance,
  });
}

/**
 * 为内置示例工程生成高颜值程序化 3D PCB 模型（含双面丝印贴图、沉金焊盘、典型元器件 3D 封装）
 */
export function buildDemoPcbModel(
  components: ComponentEntity[],
  appearance: PcbAppearance = DEFAULT_PCB_APPEARANCE
): LoadedModelHandle {
  return buildProceduralPcbGroup({
    width: 68,
    height: 46,
    thickness: 1.6,
    components,
    centerOffset: { x: 0, y: 0 },
    detailed3DParts: true,
    boardTitle: 'AUDIO-ADC-REV2.1  TLV320ADC6140',
    appearance,
  });
}

interface ProceduralPcbOptions {
  width: number;
  height: number;
  thickness: number;
  components: ComponentEntity[];
  centerOffset: { x: number; y: number };
  detailed3DParts: boolean;
  boardTitle: string;
  appearance: PcbAppearance;
}

function createSilkscreenTexture(
  opts: ProceduralPcbOptions,
  layer: 'TOP' | 'BOTTOM'
): THREE.CanvasTexture {
  const theme = resolvePcbTheme(opts.appearance);
  const pxPerMm = 24;
  const cw = Math.min(2048, Math.max(512, Math.round(opts.width * pxPerMm)));
  const ch = Math.min(2048, Math.max(512, Math.round(opts.height * pxPerMm)));

  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d')!;

  // 阻焊油墨底色（随 PCB 颜色主题动态切换）
  ctx.fillStyle = theme.substrateHex;
  ctx.fillRect(0, 0, cw, ch);

  // 微妙的铜箔覆铜纹理与走线感
  if (opts.appearance.showCopper) {
    ctx.save();
    ctx.globalAlpha = 0.35;
    ctx.strokeStyle = theme.copperUnderMaskHex;
    ctx.lineWidth = Math.max(1, cw / 520);
    for (let i = 1; i < 12; i++) {
      const y = (ch / 12) * i;
      ctx.beginPath();
      ctx.moveTo(cw * 0.05, y);
      ctx.lineTo(cw * 0.95, y);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 板边细丝印外框
  if (opts.appearance.showSilkscreen) {
    ctx.save();
    ctx.globalAlpha = 0.72;
    ctx.strokeStyle = theme.silkscreenHex;
    ctx.lineWidth = Math.max(2, cw / 450);
    ctx.strokeRect(cw * 0.015, ch * 0.02, cw * 0.97, ch * 0.96);
    ctx.restore();
  }

  const toCanvasX = (cadX: number) => {
    const relX = cadX - opts.centerOffset.x;
    const norm = (relX + opts.width / 2) / opts.width;
    return layer === 'TOP' ? norm * cw : (1 - norm) * cw;
  };
  const toCanvasY = (cadY: number) => {
    const relY = cadY - opts.centerOffset.y;
    const norm = 1 - (relY + opts.height / 2) / opts.height;
    return norm * ch;
  };

  // 四角定位孔（沉金/喷锡环 + 钻孔）
  if (opts.appearance.showDrills) {
    const holeMargin = 3.5;
    const holes = [
      [-opts.width / 2 + holeMargin, -opts.height / 2 + holeMargin],
      [opts.width / 2 - holeMargin, -opts.height / 2 + holeMargin],
      [-opts.width / 2 + holeMargin, opts.height / 2 - holeMargin],
      [opts.width / 2 - holeMargin, opts.height / 2 - holeMargin],
    ];
    for (const [hx, hy] of holes) {
      const cx = toCanvasX(hx + opts.centerOffset.x);
      const cy = toCanvasY(hy + opts.centerOffset.y);
      const rOuter = (2.2 / opts.width) * cw;
      const rInner = (1.35 / opts.width) * cw;
      if (opts.appearance.showPads) {
        ctx.fillStyle = theme.padHex;
        ctx.beginPath();
        ctx.arc(cx, cy, rOuter, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = theme.drillHoleHex;
      ctx.beginPath();
      ctx.arc(cx, cy, rInner, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 板面标题丝印
  if (opts.appearance.showSilkscreen) {
    ctx.save();
    ctx.globalAlpha = 0.82;
    ctx.fillStyle = theme.silkscreenHex;
    ctx.font = `600 ${Math.round(cw * 0.017)}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${opts.boardTitle}  [${layer}]`, cw * 0.08, ch * 0.93);
    ctx.restore();
  }

  // 为该面每个元器件绘制焊盘 + 丝印轮廓 + 清晰位号
  const layerComps = opts.components.filter((c) => c.layer === layer);
  for (const c of layerComps) {
    const cx = toCanvasX(c.x);
    const cy = toCanvasY(c.y);
    const pw = (c.estimatedSize.w / opts.width) * cw;
    const ph = (c.estimatedSize.h / opts.height) * ch;
    const isTestPoint = /^TP\d*/i.test(c.designator) || /TESTPOINT|TP[-_]/i.test(c.footprint);
    const isHeader = /^(J|P|CN|H)\d*/i.test(c.designator) && /HDR|HEADER|PIN|2X|1X|CONN|IDC/i.test(c.footprint);

    ctx.save();
    ctx.translate(cx, cy);
    const rotRad = (layer === 'TOP' ? -c.rotation : c.rotation) * (Math.PI / 180);
    ctx.rotate(rotRad);

    // 焊盘绘制
    if (opts.appearance.showPads) {
      ctx.fillStyle = theme.padHex;
      if (isTestPoint) {
        // 圆形测试点焊盘
        const r = Math.max(4, Math.min(pw, ph) * 0.45);
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fill();
      } else if (isHeader) {
        // 多针直插通孔焊盘阵列
        const cols = Math.max(2, Math.min(12, Math.round(c.estimatedSize.w / 2.54)));
        const rows = c.estimatedSize.h >= 4.0 ? 2 : 1;
        const rPad = Math.max(3.5, Math.min(pw / (cols * 2.4), ph / (rows * 2.4)));
        for (let r = 0; r < rows; r++) {
          for (let col = 0; col < cols; col++) {
            const px = cols === 1 ? 0 : -pw * 0.36 + (pw * 0.72 * col) / (cols - 1);
            const py = rows === 1 ? 0 : -ph * 0.25 + (ph * 0.5 * r) / (rows - 1);
            ctx.fillStyle = theme.padHex;
            ctx.beginPath();
            ctx.arc(px, py, rPad, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = theme.drillHoleHex;
            ctx.beginPath();
            ctx.arc(px, py, rPad * 0.52, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      } else if (pw <= ph * 1.4 && pw > (3.5 / opts.width) * cw) {
        // IC 类多引脚焊盘（四周）
        const pinsPerSide = Math.max(4, Math.min(8, Math.round(pw / 10)));
        const padW = pw / (pinsPerSide * 2.1);
        const padL = Math.max(4, pw * 0.14);
        for (let i = 0; i < pinsPerSide; i++) {
          const offset = -pw * 0.36 + (pw * 0.72 * i) / Math.max(1, pinsPerSide - 1);
          ctx.fillRect(offset - padW / 2, -ph / 2 - padL * 0.35, padW, padL);
          ctx.fillRect(offset - padW / 2, ph / 2 - padL * 0.65, padW, padL);
          ctx.fillRect(-pw / 2 - padL * 0.35, offset - padW / 2, padL, padW);
          ctx.fillRect(pw / 2 - padL * 0.65, offset - padW / 2, padL, padW);
        }
        ctx.fillRect(-pw * 0.24, -ph * 0.24, pw * 0.48, ph * 0.48);
      } else {
        // 阻容二端 SMD 焊盘
        const padW = Math.max(3, pw * 0.3);
        ctx.fillRect(-pw / 2 - padW * 0.15, -ph * 0.44, padW, ph * 0.88);
        ctx.fillRect(pw / 2 - padW * 0.85, -ph * 0.44, padW, ph * 0.88);
      }
    }

    // 丝印外框
    if (opts.appearance.showSilkscreen && !isTestPoint) {
      ctx.save();
      ctx.globalAlpha = 0.82;
      ctx.strokeStyle = theme.silkscreenHex;
      ctx.lineWidth = Math.max(1.2, cw / 900);
      ctx.strokeRect(-pw * 0.54, -ph * 0.54, pw * 1.08, ph * 1.08);

      // 极性/1脚点
      if (/^(U|D|LED|J|Q|M|MIC)/i.test(c.designator)) {
        ctx.fillStyle = theme.silkscreenHex;
        ctx.beginPath();
        ctx.arc(-pw * 0.62, -ph * 0.45, Math.max(2.2, cw / 520), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    ctx.restore();

    // 丝印位号文字
    if (opts.appearance.showSilkscreen) {
      ctx.fillStyle = theme.silkscreenHex;
      const fontSize = Math.max(11, Math.min(20, Math.round(cw * 0.0145)));
      ctx.font = `600 ${fontSize}px "JetBrains Mono", monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(c.designator, cx, cy - ph * 0.62 - 2);
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

function buildProceduralPcbGroup(opts: ProceduralPcbOptions): LoadedModelHandle {
  const group = new THREE.Group();
  group.name = 'procedural-pcb-board';

  const theme = resolvePcbTheme(opts.appearance);
  const topTex = createSilkscreenTexture(opts, 'TOP');
  const bottomTex = createSilkscreenTexture(opts, 'BOTTOM');

  const edgeMat = new THREE.MeshStandardMaterial({
    color: theme.edgeHex,
    roughness: 0.72,
    metalness: 0.08,
  });
  const topMat = new THREE.MeshStandardMaterial({
    map: topTex,
    roughness: theme.roughness,
    metalness: 0.14,
  });
  const bottomMat = new THREE.MeshStandardMaterial({
    map: bottomTex,
    roughness: theme.roughness,
    metalness: 0.14,
  });

  // BoxGeometry 6 个面材质顺序: +X, -X, +Y, -Y, +Z (Top), -Z (Bottom)
  const boardGeo = new THREE.BoxGeometry(opts.width, opts.height, opts.thickness);
  const boardMesh = new THREE.Mesh(boardGeo, [
    edgeMat,
    edgeMat,
    edgeMat,
    edgeMat,
    topMat,
    bottomMat,
  ]);
  boardMesh.name = 'pcb-substrate';
  group.add(boardMesh);

  if (opts.detailed3DParts) {
    const icBodyMat = new THREE.MeshStandardMaterial({
      color: 0x1c2026,
      roughness: 0.48,
      metalness: 0.12,
    });
    const metalShieldMat = new THREE.MeshStandardMaterial({
      color: 0xb8c0ca,
      roughness: 0.28,
      metalness: 0.85,
    });
    const capBodyMat = new THREE.MeshStandardMaterial({
      color: 0x9b7346,
      roughness: 0.45,
      metalness: 0.15,
    });
    const resBodyMat = new THREE.MeshStandardMaterial({
      color: 0x171a20,
      roughness: 0.52,
      metalness: 0.1,
    });
    const solderTipMat = new THREE.MeshStandardMaterial({
      color: 0xd0d6de,
      roughness: 0.25,
      metalness: 0.88,
    });
    const ledBodyMat = new THREE.MeshStandardMaterial({
      color: 0xfef3c7,
      emissive: 0x22c55e,
      emissiveIntensity: 0.25,
      roughness: 0.3,
    });

    for (const comp of opts.components) {
      if (/^TP/i.test(comp.designator)) continue;

      const partGroup = new THREE.Group();
      const relX = comp.x - opts.centerOffset.x;
      const relY = comp.y - opts.centerOffset.y;
      const sign = comp.layer === 'TOP' ? 1 : -1;
      const w = comp.estimatedSize.w;
      const h = comp.estimatedSize.h;

      let bodyHeight = 0.55;
      if (/TYPE-?C|USB/i.test(comp.footprint)) {
        bodyHeight = 3.16;
        const shell = new THREE.Mesh(new THREE.BoxGeometry(w, h, bodyHeight), metalShieldMat);
        shell.position.z = sign * (bodyHeight / 2);
        partGroup.add(shell);
      } else if (/HDR|HEADER|PIN/i.test(comp.footprint)) {
        bodyHeight = 2.5;
        const housing = new THREE.Mesh(new THREE.BoxGeometry(w, h, bodyHeight), icBodyMat);
        housing.position.z = sign * (bodyHeight / 2);
        partGroup.add(housing);
        const pinCount = Math.max(2, Math.round(w / 2.54));
        for (let p = 0; p < pinCount; p++) {
          const px = -w / 2 + 1.27 + p * ((w - 2.54) / Math.max(1, pinCount - 1));
          const pin = new THREE.Mesh(new THREE.BoxGeometry(0.64, 0.64, 6.2), solderTipMat);
          pin.position.set(px, 0, sign * 3.1);
          partGroup.add(pin);
        }
      } else if (/^U/i.test(comp.designator)) {
        bodyHeight = /QFN/i.test(comp.footprint) ? 0.85 : 1.15;
        const body = new THREE.Mesh(new THREE.BoxGeometry(w * 0.9, h * 0.9, bodyHeight), icBodyMat);
        body.position.z = sign * (bodyHeight / 2);
        partGroup.add(body);
        const pin1Dot = new THREE.Mesh(
          new THREE.CylinderGeometry(0.24, 0.24, 0.06, 12),
          new THREE.MeshStandardMaterial({ color: 0x9ca3af, roughness: 0.6 })
        );
        pin1Dot.rotation.x = Math.PI / 2;
        pin1Dot.position.set(-w * 0.28, h * 0.28, sign * (bodyHeight + 0.02));
        partGroup.add(pin1Dot);
      } else if (/^Y/i.test(comp.designator)) {
        bodyHeight = 0.8;
        const lid = new THREE.Mesh(new THREE.BoxGeometry(w * 0.92, h * 0.92, bodyHeight), metalShieldMat);
        lid.position.z = sign * (bodyHeight / 2);
        partGroup.add(lid);
      } else if (/^L/i.test(comp.designator)) {
        bodyHeight = 1.4;
        const core = new THREE.Mesh(new THREE.BoxGeometry(w * 0.92, h * 0.92, bodyHeight), icBodyMat);
        core.position.z = sign * (bodyHeight / 2);
        partGroup.add(core);
      } else if (/^SW/i.test(comp.designator)) {
        bodyHeight = 1.5;
        const base = new THREE.Mesh(new THREE.BoxGeometry(w * 0.92, h * 0.92, 1.0), metalShieldMat);
        base.position.z = sign * 0.5;
        const btn = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 0.95, 0.7, 16), icBodyMat);
        btn.rotation.x = Math.PI / 2;
        btn.position.z = sign * 1.25;
        partGroup.add(base, btn);
      } else {
        // 标准 SMD 贴片阻容/LED
        bodyHeight = w > 2.2 ? 0.9 : 0.55;
        const mat = /^C/i.test(comp.designator)
          ? capBodyMat
          : /^LED/i.test(comp.designator)
          ? ledBodyMat
          : resBodyMat;
        const centerBody = new THREE.Mesh(
          new THREE.BoxGeometry(w * 0.62, h * 0.88, bodyHeight),
          mat
        );
        centerBody.position.z = sign * (bodyHeight / 2);
        const capL = new THREE.Mesh(
          new THREE.BoxGeometry(w * 0.2, h * 0.92, bodyHeight * 1.02),
          solderTipMat
        );
        capL.position.set(-w * 0.39, 0, sign * (bodyHeight / 2));
        const capR = capL.clone();
        capR.position.x = w * 0.39;
        partGroup.add(centerBody, capL, capR);
      }

      partGroup.position.set(relX, relY, sign * (opts.thickness / 2));
      partGroup.rotation.z = (comp.rotation * Math.PI) / 180;
      partGroup.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.userData.boundDesignator = comp.designator;
          obj.userData.isOverlayPart = true;
        }
      });
      group.add(partGroup);
    }
  }

  return {
    group,
    dispose: () => {
      disposeObject3D(group);
    },
  };
}
