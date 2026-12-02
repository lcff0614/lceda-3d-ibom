import type {
  BomGroup,
  BomRawRecord,
  ComponentEntity,
  CplRawRecord,
  MergeDiagnostics,
} from '../../types/pcb';

const FOOTPRINT_SIZE_MAP: Array<[RegExp, [number, number]]> = [
  [/\b[RCLD]?0201\b|0201/i, [0.7, 0.4]],
  [/\b[RCLD]?0402\b|0402/i, [1.1, 0.6]],
  [/\b[RCLD]?0603\b|0603/i, [1.7, 0.9]],
  [/\b[RCLD]?0805\b|0805/i, [2.1, 1.3]],
  [/\b[RCLD]?1206\b|1206/i, [3.3, 1.7]],
  [/\b[RCLD]?1210\b|1210/i, [3.3, 2.6]],
  [/\b[RCLD]?1812\b|1812/i, [4.6, 3.3]],
  [/\b[RCLD]?2010\b|2010/i, [5.1, 2.6]],
  [/\b[RCLD]?2512\b|2512/i, [6.4, 3.3]],
  [/SOD-?523/i, [1.6, 0.9]],
  [/SOD-?323/i, [2.6, 1.3]],
  [/SOD-?123/i, [3.7, 1.7]],
  [/SMA\b|DO-?214AC/i, [5.0, 2.8]],
  [/SMB\b|DO-?214AA/i, [5.4, 3.8]],
  [/SMC\b|DO-?214AB/i, [8.0, 6.0]],
  [/SOT-?23-?[56]/i, [3.0, 2.9]],
  [/SOT-?23/i, [3.0, 2.5]],
  [/SOT-?323|SC-?70/i, [2.2, 2.1]],
  [/SOT-?89/i, [4.6, 4.2]],
  [/SOT-?223/i, [6.6, 7.0]],
  [/TO-?252|DPAK/i, [6.7, 9.8]],
  [/TO-?263|D2PAK/i, [10.2, 15.0]],
  [/MSOP-?8/i, [3.1, 4.9]],
  [/TSSOP-?16/i, [5.1, 6.4]],
  [/TSSOP-?20/i, [6.6, 6.4]],
  [/SSOP-?16|QSOP-?16/i, [5.0, 6.0]],
  [/SOP-?8|SOIC-?8/i, [5.0, 6.0]],
  [/SOP-?16|SOIC-?16/i, [10.0, 6.0]],
  [/QFN-?16|WQFN-?16/i, [3.2, 3.2]],
  [/QFN-?24|WQFN-?24/i, [4.2, 4.2]],
  [/QFN-?32|WQFN-?32/i, [5.2, 5.2]],
  [/QFN-?48|WQFN-?48/i, [7.2, 7.2]],
  [/LQFP-?32|TQFP-?32/i, [9.0, 9.0]],
  [/LQFP-?48|TQFP-?48/i, [9.0, 9.0]],
  [/LQFP-?64|TQFP-?64/i, [12.0, 12.0]],
  [/LQFP-?100|TQFP-?100/i, [16.0, 16.0]],
  [/TYPE-?C|USB-?C/i, [9.2, 7.6]],
  [/MICRO-?USB/i, [7.8, 5.6]],
  [/3225|SMD-?3225/i, [3.4, 2.7]],
  [/2016|SMD-?2016/i, [2.2, 1.8]],
  [/5032|SMD-?5032/i, [5.2, 3.4]],
  [/SW|KEY|TACT|BUTTON/i, [4.2, 3.2]],
  [/TESTPOINT|TP[-_]?|PAD/i, [1.4, 1.4]],
  [/LED[-_]?0603/i, [1.7, 0.9]],
  [/LED[-_]?0805/i, [2.1, 1.3]],
];

/**
 * 由封装名称智能估算碰撞盒尺寸 (mm)
 * 优先解析嘉立创封装命名中的显式尺寸 (如 L4.0-W4.0 / 4x4 / 1x4P)，再匹配标准封装表
 */
export function estimateFootprintSize(footprint: string): { w: number; h: number } {
  const fp = (footprint ?? '').trim();
  if (!fp) return { w: 2.2, h: 2.2 };

  // 1. 解析嘉立创标准封装名里的 Lx.x-Wx.x (例如 WQFN-24_L4.0-W4.0-P0.50)
  const lwMatch = fp.match(/L(\d+(?:\.\d+)?)\s*[-_xX]\s*W(\d+(?:\.\d+)?)/i);
  if (lwMatch) {
    const l = Number.parseFloat(lwMatch[1]);
    const w = Number.parseFloat(lwMatch[2]);
    if (l >= 0.4 && l <= 60 && w >= 0.4 && w <= 60) {
      return { w: Math.max(l, 0.7), h: Math.max(w, 0.7) };
    }
  }

  // 2. 解析排针排母类 HDR-TH_4P-P2.54 / PinHeader_1x04_P2.54mm / HDR-2x5 / R2-C5-P2.54
  const headerGrid = fp.match(/(\d+)\s*[xX]\s*0?(\d+).*?(?:P|PITCH)?[-_]?(\d+(?:\.\d+)?)/i);
  const lcedaRcGrid = fp.match(/R(\d+)[-_ ]?C0?(\d+)/i);
  if (/HDR|HEADER|PIN|CONN|XH|PH|GH|SH|JST|IDC/i.test(fp)) {
    if (headerGrid) {
      const rows = Number.parseInt(headerGrid[1], 10);
      const cols = Number.parseInt(headerGrid[2], 10);
      const pitch = Number.parseFloat(headerGrid[3]);
      if (rows >= 1 && rows <= 4 && cols >= 1 && cols <= 40 && pitch >= 0.5 && pitch <= 5.5) {
        return {
          w: Math.min(cols * pitch + 0.6, 55),
          h: Math.min(rows * pitch + 0.6, 20),
        };
      }
    }
    if (lcedaRcGrid) {
      const rows = Number.parseInt(lcedaRcGrid[1], 10);
      const cols = Number.parseInt(lcedaRcGrid[2], 10);
      const pitchMatch = fp.match(/P(\d+(?:\.\d+)?)/i);
      const pitch = pitchMatch ? Number.parseFloat(pitchMatch[1]) : 2.54;
      if (rows >= 1 && rows <= 4 && cols >= 1 && cols <= 40 && pitch >= 0.5 && pitch <= 5.5) {
        return {
          w: Math.min(cols * pitch + 0.8, 55),
          h: Math.min(rows * pitch + 0.8, 20),
        };
      }
    }
  }

  // 3. 标准封装正则表
  for (const [regex, [w, h]] of FOOTPRINT_SIZE_MAP) {
    if (regex.test(fp)) return { w, h };
  }

  if (/MIC|MEMS/i.test(fp)) {
    return { w: 3.8, h: 3.0 };
  }

  // 4. 默认兜底尺寸
  return { w: 2.2, h: 2.2 };
}

/**
 * 以 Designator 为主键融合 BOM 与 CPL 坐标数据
 */
export function mergeBomAndCpl(
  bomRecords: BomRawRecord[],
  cplRecords: CplRawRecord[]
): { entities: ComponentEntity[]; diagnostics: MergeDiagnostics } {
  const bomMap = new Map<string, BomRawRecord>();
  for (const item of bomRecords) {
    bomMap.set(item.designator.toUpperCase(), item);
  }

  const entities: ComponentEntity[] = [];
  const matchedDesignators = new Set<string>();
  const cplOnlyDesignators: string[] = [];

  for (const cpl of cplRecords) {
    const key = cpl.designator.toUpperCase();
    const bom = bomMap.get(key);

    if (bom) {
      matchedDesignators.add(key);
    } else {
      cplOnlyDesignators.push(key);
    }

    const footprint = bom?.footprint || cpl.footprint || '';
    const comment = bom?.comment || cpl.comment || (bom ? '未命名器件' : '未匹配 BOM');

    entities.push({
      designator: key,
      comment,
      footprint,
      lcscPart: bom?.lcscPart || '',
      manufacturerPart: bom?.manufacturerPart,
      manufacturer: bom?.manufacturer,
      description: bom?.description,
      x: cpl.x,
      y: cpl.y,
      rotation: cpl.rotation,
      layer: cpl.layer,
      estimatedSize: estimateFootprintSize(footprint),
      unmatchedBom: bomRecords.length > 0 && !bom,
    });
  }

  // 按自然序排序 (C1, C2, ..., C10, R1, R2, U1...)
  entities.sort((a, b) => naturalCompareDesignator(a.designator, b.designator));

  const bomOnlyDesignators: string[] = [];
  for (const [des] of bomMap) {
    if (!matchedDesignators.has(des)) {
      bomOnlyDesignators.push(des);
    }
  }
  bomOnlyDesignators.sort(naturalCompareDesignator);

  return {
    entities,
    diagnostics: {
      totalComponents: entities.length,
      matchedCount: matchedDesignators.size,
      cplOnlyDesignators,
      bomOnlyDesignators,
    },
  };
}

export function naturalCompareDesignator(a: string, b: string): number {
  const matchA = a.match(/^([A-Z]+)(\d+)(.*)$/i);
  const matchB = b.match(/^([A-Z]+)(\d+)(.*)$/i);
  if (matchA && matchB) {
    const prefixCmp = matchA[1].localeCompare(matchB[1]);
    if (prefixCmp !== 0) return prefixCmp;
    const numCmp = Number.parseInt(matchA[2], 10) - Number.parseInt(matchB[2], 10);
    if (numCmp !== 0) return numCmp;
    return matchA[3].localeCompare(matchB[3]);
  }
  return a.localeCompare(b);
}

/**
 * 为组件分配同货号分组键：优先立创货号，否则 Comment + Footprint
 */
export function getComponentGroupKey(comp: ComponentEntity): string {
  if (comp.lcscPart) return `LCSC:${comp.lcscPart}`;
  return `VAL:${comp.comment.trim().toUpperCase()}|${comp.footprint.trim().toUpperCase()}`;
}

export function buildBomGroups(components: ComponentEntity[]): BomGroup[] {
  const map = new Map<string, BomGroup>();

  for (const comp of components) {
    const groupKey = getComponentGroupKey(comp);
    let group = map.get(groupKey);
    if (!group) {
      group = {
        groupKey,
        lcscPart: comp.lcscPart,
        comment: comp.comment,
        footprint: comp.footprint,
        manufacturerPart: comp.manufacturerPart,
        designators: [],
        components: [],
      };
      map.set(groupKey, group);
    }
    group.designators.push(comp.designator);
    group.components.push(comp);
  }

  // 按数量降序（常用阻容排前面），其次按货号/位号排序
  return Array.from(map.values()).sort((a, b) => {
    if (b.components.length !== a.components.length) {
      return b.components.length - a.components.length;
    }
    return naturalCompareDesignator(a.designators[0] ?? '', b.designators[0] ?? '');
  });
}

/**
 * 生成确定性项目哈希（FNV-1a 32-bit），用于 IndexedDB / localStorage 按工程隔离焊接进度与校准参数
 */
export function computeProjectHash(components: ComponentEntity[], projectName = ''): string {
  const signature =
    projectName +
    '|' +
    components
      .map(
        (c) =>
          `${c.designator}:${c.layer}:${c.x.toFixed(1)},${c.y.toFixed(1)}:${c.lcscPart || c.comment}`
      )
      .sort()
      .join(';');

  let hash = 0x811c9dc5;
  for (let i = 0; i < signature.length; i++) {
    hash ^= signature.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `pcb_${(hash >>> 0).toString(16).padStart(8, '0')}`;
}
