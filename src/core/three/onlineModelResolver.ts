import * as THREE from 'three';
import type { AlignmentTransform, ComponentEntity } from '../../types/pcb';
import { disposeObject3D } from './modelLoader';
import { componentToBoardPosition } from './spatialAligner';
import { parseStepBufferToGroup } from './stepLoader';

const KICAD_CDN_BASES = [
  'https://cdn.jsdelivr.net/gh/KiCad/kicad-packages3D@master/',
  'https://raw.githubusercontent.com/KiCad/kicad-packages3D/master/',
];

const templateCache = new Map<string, Promise<THREE.Group | null>>();

/**
 * 将嘉立创 / KiCad / Altium 常见封装名称映射到开源 KiCad 官方 3D STEP 库的相对路径；
 * 测试点 (TP) 与未知异形器件返回 null（留空，仅保留真实焊盘/通孔高亮）
 */
export function resolveKicadStepPath(
  comp: Pick<ComponentEntity, 'designator' | 'footprint' | 'comment'>
): string | null {
  const des = (comp.designator || '').toUpperCase();
  const fp = (comp.footprint || '').toUpperCase();

  // 测试点/定位孔不加载 3D 实体，保持焊盘清晰可见
  if (/^TP\d*/.test(des) || /TESTPOINT|FIDUCIAL|MOUNTING/i.test(fp)) {
    return null;
  }

  // 1. 贴片电阻 R0402 / R0603 / R0805 / R1206
  if (/^R\d+/.test(des) || /\bR0(402|603|805|1206)\b/.test(fp)) {
    if (/0402/.test(fp)) return 'Resistor_SMD.3dshapes/R_0402_1005Metric.step';
    if (/0603/.test(fp)) return 'Resistor_SMD.3dshapes/R_0603_1608Metric.step';
    if (/0805/.test(fp)) return 'Resistor_SMD.3dshapes/R_0805_2012Metric.step';
    if (/1206/.test(fp)) return 'Resistor_SMD.3dshapes/R_1206_3216Metric.step';
  }

  // 2. 贴片电容 C0402 / C0603 / C0805 / C1206
  if (/^C\d+/.test(des) || /\bC0(402|603|805|1206)\b/.test(fp)) {
    if (/0402/.test(fp)) return 'Capacitor_SMD.3dshapes/C_0402_1005Metric.step';
    if (/0603/.test(fp)) return 'Capacitor_SMD.3dshapes/C_0603_1608Metric.step';
    if (/0805/.test(fp)) return 'Capacitor_SMD.3dshapes/C_0805_2012Metric.step';
    if (/1206/.test(fp)) return 'Capacitor_SMD.3dshapes/C_1206_3216Metric.step';
  }

  // 3. 贴片 LED
  if (/^LED\d*/.test(des) || /LED/.test(fp)) {
    if (/0603/.test(fp)) return 'LED_SMD.3dshapes/LED_0603_1608Metric.step';
    if (/0805/.test(fp)) return 'LED_SMD.3dshapes/LED_0805_2012Metric.step';
  }

  // 4. 贴片二极管
  if (/SOD-?123/.test(fp)) return 'Diode_SMD.3dshapes/D_SOD-123.step';
  if (/SOD-?323/.test(fp)) return 'Diode_SMD.3dshapes/D_SOD-323.step';
  if (/\bSMA\b|DO-?214AC/.test(fp)) return 'Diode_SMD.3dshapes/D_SMA.step';

  // 5. SOT / SOIC / MSOP / TSSOP / QFN / LQFP 标准 IC 封装
  if (/SOT-?23-?6/.test(fp)) return 'Package_TO_SOT_SMD.3dshapes/SOT-23-6.step';
  if (/SOT-?23-?5/.test(fp)) return 'Package_TO_SOT_SMD.3dshapes/SOT-23-5.step';
  if (/SOT-?23/.test(fp)) return 'Package_TO_SOT_SMD.3dshapes/SOT-23.step';
  if (/SOT-?223/.test(fp)) return 'Package_TO_SOT_SMD.3dshapes/SOT-223-3_TabPin2.step';
  if (/SOIC-?8|SOP-?8/.test(fp)) return 'Package_SO.3dshapes/SOIC-8_3.9x4.9mm_P1.27mm.step';
  if (/SOIC-?16|SOP-?16/.test(fp)) return 'Package_SO.3dshapes/SOIC-16_3.9x9.9mm_P1.27mm.step';
  if (/MSOP-?8/.test(fp)) return 'Package_SO.3dshapes/MSOP-8_3x3mm_P0.65mm.step';
  if (/TSSOP-?16/.test(fp)) return 'Package_SO.3dshapes/TSSOP-16_4.4x5mm_P0.65mm.step';
  if (/QFN-?16|WQFN-?16/.test(fp))
    return 'Package_DFN_QFN.3dshapes/QFN-16-1EP_3x3mm_P0.5mm_EP1.7x1.7mm.step';
  if (/QFN-?24|WQFN-?24/.test(fp))
    return 'Package_DFN_QFN.3dshapes/QFN-24-1EP_4x4mm_P0.5mm_EP2.6x2.6mm.step';
  if (/QFN-?32|WQFN-?32/.test(fp))
    return 'Package_DFN_QFN.3dshapes/QFN-32-1EP_5x5mm_P0.5mm_EP3.45x3.45mm.step';
  if (/LQFP-?32|TQFP-?32/.test(fp)) return 'Package_QFP.3dshapes/LQFP-32_7x7mm_P0.8mm.step';
  if (/LQFP-?48|TQFP-?48/.test(fp)) return 'Package_QFP.3dshapes/LQFP-48_7x7mm_P0.5mm.step';
  if (/LQFP-?64|TQFP-?64/.test(fp)) return 'Package_QFP.3dshapes/LQFP-64_10x10mm_P0.5mm.step';

  // 6. 晶振 3225
  if (/3225/.test(fp) && (/^Y\d*|^X\d*/.test(des) || /XTAL|CRYSTAL|OSC/.test(fp))) {
    return 'Crystal.3dshapes/Crystal_SMD_3225-4Pin_3.2x2.5mm.step';
  }

  // 7. 标准 2.54mm 单排/双排针 (如 HDR-TH_2x5 / PinHeader_2x05_P2.54mm / R2-C5)
  const rcMatch = fp.match(/R([12])[-_ ]?C0?(\d+)/);
  const gridMatch = fp.match(/([12])\s*[X×]\s*0?(\d+)/);
  if (/HDR|HEADER|PIN|CONN|IDC/.test(fp) && /2\.54|P2\.54/.test(fp)) {
    const rows = Number.parseInt((rcMatch?.[1] ?? gridMatch?.[1]) || '0', 10);
    const cols = Number.parseInt((rcMatch?.[2] ?? gridMatch?.[2]) || '0', 10);
    if ((rows === 1 || rows === 2) && cols >= 2 && cols <= 10) {
      const colStr = String(cols).padStart(2, '0');
      return `Connector_PinHeader_2.54mm.3dshapes/PinHeader_${rows}x${colStr}_P2.54mm_Vertical.step`;
    }
  }

  // 8. Type-C 接口
  if (/TYPE-?C|USB-?C/.test(fp)) {
    return 'Connector_USB.3dshapes/USB_C_Receptacle_HRO_TYPE-C-31-M-12.step';
  }

  return null;
}

async function fetchKicadStepTemplate(relPath: string): Promise<THREE.Group | null> {
  const cached = templateCache.get(relPath);
  if (cached) return cached;

  const promise = (async () => {
    for (const base of KICAD_CDN_BASES) {
      try {
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), 12000);
        const res = await fetch(base + relPath, { signal: controller.signal });
        window.clearTimeout(timer);
        if (!res.ok) continue;

        const buf = new Uint8Array(await res.arrayBuffer());
        const group = await parseStepBufferToGroup(buf, relPath, 0.12);

        // 将器件模型底面归一化到 z = 0，XY 居中
        group.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(group);
        if (!box.isEmpty()) {
          const center = new THREE.Vector3();
          box.getCenter(center);
          group.position.set(-center.x, -center.y, -box.min.z);
        }

        const normalized = new THREE.Group();
        normalized.add(group);
        return normalized;
      } catch {
        // 尝试下一个镜像源；全部失败时返回 null（自动留空）
      }
    }
    return null;
  })();

  templateCache.set(relPath, promise);
  return promise;
}

function cloneGroupShallowGeo(template: THREE.Group): THREE.Group {
  return template.clone(true);
}

export interface OnlineModelsBuildResult {
  group: THREE.Group;
  matchedDesignators: Set<string>;
  dispose: () => void;
}

/**
 * 联网从开源 KiCad 3D 库为缺少本地 3D 模型的器件批量加载标准 STEP 封装；
 * 找不到的封装或无网络时自动留空，不生成任何占位方块。
 */
export async function buildOnlineMissingModelsGroup(
  components: ComponentEntity[],
  coveredDesignators: Set<string>,
  alignment: AlignmentTransform
): Promise<OnlineModelsBuildResult> {
  const root = new THREE.Group();
  root.name = 'online-kicad-3d-components';
  const matchedDesignators = new Set<string>();

  const targets: Array<{ comp: ComponentEntity; relPath: string }> = [];
  const uniquePaths = new Set<string>();

  for (const comp of components) {
    if (coveredDesignators.has(comp.designator)) continue;
    const relPath = resolveKicadStepPath(comp);
    if (!relPath) continue;
    targets.push({ comp, relPath });
    uniquePaths.add(relPath);
  }

  if (uniquePaths.size === 0) {
    return {
      group: root,
      matchedDesignators,
      dispose: () => disposeObject3D(root),
    };
  }

  // 并发抓取唯一封装（按封装去重，一块板子通常只需请求 3~8 个文件）
  const entries = await Promise.all(
    Array.from(uniquePaths).map(async (p) => [p, await fetchKicadStepTemplate(p)] as const)
  );
  const loadedTemplates = new Map<string, THREE.Group>();
  for (const [p, grp] of entries) {
    if (grp) loadedTemplates.set(p, grp);
  }

  for (const { comp, relPath } of targets) {
    const tpl = loadedTemplates.get(relPath);
    if (!tpl) continue;

    const instance = cloneGroupShallowGeo(tpl);
    const pos = componentToBoardPosition(comp, alignment, 0.02);
    instance.position.copy(pos);

    const rotZ = ((alignment.flipY ? -comp.rotation : comp.rotation) * Math.PI) / 180;
    if (comp.layer === 'BOTTOM') {
      // 底层器件绕 X 轴翻转 180° 贴附到 -Z 板面
      instance.rotation.set(Math.PI, 0, -rotZ);
    } else {
      instance.rotation.set(0, 0, rotZ);
    }

    if (Math.abs(alignment.scale - 1) > 1e-4) {
      instance.scale.setScalar(alignment.scale);
    }

    instance.name = `online-${comp.designator}`;
    instance.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.userData.boundDesignator = comp.designator;
        obj.userData.isOverlayPart = true;
      }
    });
    root.add(instance);
    matchedDesignators.add(comp.designator);
  }

  return {
    group: root,
    matchedDesignators,
    dispose: () => {
      // 几何与材质由模板缓存复用，仅清空挂载子节点
      while (root.children.length > 0) {
        root.remove(root.children[0]);
      }
    },
  };
}

/**
 * 为右侧 Inspector 生成便捷的联网 3D 模型搜索链接
 */
export function buildOnlineModelSearchLinks(comp: ComponentEntity): Array<{ label: string; url: string }> {
  const query = comp.manufacturerPart || comp.lcscPart || comp.comment || comp.footprint;
  const q = encodeURIComponent(query);
  const links: Array<{ label: string; url: string }> = [];
  if (comp.lcscPart) {
    links.push({
      label: '立创商城 3D',
      url: `https://so.szlcsc.com/global.html?k=${encodeURIComponent(comp.lcscPart)}`,
    });
  }
  links.push({
    label: 'SnapEDA 3D',
    url: `https://www.snapeda.com/search/?q=${q}`,
  });
  links.push({
    label: 'GrabCAD',
    url: `https://grabcad.com/library?query=${q}`,
  });
  return links;
}
