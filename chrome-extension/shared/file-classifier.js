/**
 * 识别嘉立创 EDA 导出的 4 类核心文件：
 * - gerber: Gerber_*.zip（制板图层 + 钻孔 + 飞针测试文件）
 * - model3d: 3D_*.zip (OBJ+MTL) 或 *.step / *.stp / *.obj
 * - bom: BOM_*.csv / *.tsv
 * - cpl: PickAndPlace_*.csv / CPL_*.csv / Coordinate_*.csv
 */
(function (root) {
  'use strict';

  function decodePreviewText(bytes) {
    if (!bytes || bytes.length === 0) return '';
    const slice = bytes.subarray(0, Math.min(bytes.length, 4096));
    try {
      // 检测 UTF-16LE BOM (FF FE)
      if (slice.length >= 2 && slice[0] === 0xff && slice[1] === 0xfe) {
        return new TextDecoder('utf-16le').decode(slice);
      }
      // 检测 UTF-16BE BOM (FE FF)
      if (slice.length >= 2 && slice[0] === 0xfe && slice[1] === 0xff) {
        return new TextDecoder('utf-16be').decode(slice);
      }
      // 无 BOM 的 UTF-16LE 启发式（偶数位 ASCII、奇数位 0x00）
      let zeroOdd = 0;
      const sampleLen = Math.min(slice.length, 64);
      for (let i = 1; i < sampleLen; i += 2) {
        if (slice[i] === 0) zeroOdd++;
      }
      if (sampleLen >= 16 && zeroOdd > sampleLen * 0.35) {
        return new TextDecoder('utf-16le').decode(slice);
      }
      return new TextDecoder('utf-8', { fatal: false }).decode(slice);
    } catch {
      return '';
    }
  }

  /**
   * 扫描 ZIP 字节流中 ASCII 文件名特征，区分 Gerber.zip 与 3D OBJ.zip
   */
  function sniffZipKind(bytes) {
    if (!bytes || bytes.length < 22) return null;
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return null;

    // 扫描末尾最多 64KB（含 Central Directory，所有文件名均位于此处）
    const tailStart = Math.max(0, bytes.length - 65536);
    const tail = bytes.subarray(tailStart);
    let ascii = '';
    for (let i = 0; i < tail.length; i++) {
      const b = tail[i];
      ascii += b >= 32 && b <= 126 ? String.fromCharCode(b) : ' ';
    }
    const lower = ascii.toLowerCase();

    const hasObj = /\.obj\b/.test(lower) || /\.mtl\b/.test(lower);
    const hasGerber =
      /\.(gtl|gbl|gts|gbs|gto|gbo|gko|gm1|drl|xln|gbr)\b/.test(lower) ||
      /gerber_/.test(lower) ||
      /flyingprobetesting\.json/.test(lower);

    if (hasObj && !hasGerber) return 'model3d';
    if (hasGerber && !hasObj) return 'gerber';
    if (hasObj) return 'model3d';
    if (hasGerber) return 'gerber';
    return null;
  }

  /**
   * 分类单个导出文件
   * @param {string} fileName
   * @param {Uint8Array | ArrayBuffer | null} data
   * @returns {'gerber' | 'model3d' | 'bom' | 'cpl' | null}
   */
  function classifyExportedFile(fileName, data) {
    const name = String(fileName || '').trim();
    const lower = name.toLowerCase();
    const bytes = data
      ? (data instanceof Uint8Array ? data : new Uint8Array(data))
      : null;

    if (/\.(step|stp|obj)$/i.test(lower)) {
      return 'model3d';
    }

    if (lower.endsWith('.zip')) {
      const byZipContent = bytes ? sniffZipKind(bytes) : null;
      if (byZipContent) return byZipContent;
      if (/gerber|pcb_fab|cam/i.test(lower)) return 'gerber';
      if (/(^|[_-])3d([_-]|\.|$)|obj|model/i.test(lower)) return 'model3d';
      return null;
    }

    if (/\.(csv|tsv|txt)$/i.test(lower)) {
      if (bytes && bytes.length > 0) {
        const headerText = decodePreviewText(bytes).toLowerCase();
        const firstLines = headerText.split(/\r?\n/).slice(0, 6).join('\n');
        const hasCoord =
          /(mid\s*x|center[-_ ]?x|pos\s*x|中心\s*x)/i.test(firstLines) &&
          /(mid\s*y|center[-_ ]?y|pos\s*y|中心\s*y)/i.test(firstLines);
        if (hasCoord) return 'cpl';

        const hasBom =
          /(designator|位号|ref)/i.test(firstLines) &&
          /(comment|value|footprint|封装|supplier|lcsc|立创|货号|quantity|数量|manufacturer)/i.test(firstLines);
        if (hasBom) return 'bom';
      }

      if (/pickandplace|pick[_-]?place|cpl|coord|坐标|pos/i.test(lower)) {
        return 'cpl';
      }
      if (/bom|物料/i.test(lower)) {
        return 'bom';
      }
    }

    return null;
  }

  const ns = (root.LCEDA3DExt = root.LCEDA3DExt || {});
  ns.classifyExportedFile = classifyExportedFile;
  ns.sniffZipKind = sniffZipKind;
})(typeof globalThis !== 'undefined' ? globalThis : self);
