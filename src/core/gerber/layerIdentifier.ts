export type GerberLayerRole =
  | 'top-copper'
  | 'bottom-copper'
  | 'top-soldermask'
  | 'bottom-soldermask'
  | 'top-silkscreen'
  | 'bottom-silkscreen'
  | 'top-paste'
  | 'bottom-paste'
  | 'outline'
  | 'drill-pth'
  | 'drill-npth'
  | 'inner-copper'
  | 'unknown';

const GERBER_EXTS = new Set([
  '.gtl',
  '.gbl',
  '.gts',
  '.gbs',
  '.gto',
  '.gbo',
  '.gtp',
  '.gbp',
  '.gko',
  '.gm1',
  '.gm2',
  '.gm3',
  '.gbr',
  '.ger',
  '.pho',
  '.art',
  '.drl',
  '.xln',
  '.exc',
  '.drd',
  '.cmp',
  '.sol',
  '.stc',
  '.sts',
  '.plc',
  '.pls',
  '.bor',
  '.oln',
  '.g1',
  '.g2',
  '.g3',
  '.g4',
  '.gl2',
  '.gl3',
]);

export function getFileExtension(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? base.slice(dot).toLowerCase() : '';
}

export function isGerberOrDrillExtension(name: string): boolean {
  return GERBER_EXTS.has(getFileExtension(name));
}

export function isLikelyExcellonContent(text: string): boolean {
  const head = text.slice(0, 1500);
  if (/\bM48\b/.test(head)) return true;
  if (/^;.*(?:DRILL|EXCELLON|FILE_FORMAT|EASYEDA|LCEDA)/im.test(head) && /^T\d+C[\d.]+/m.test(head)) {
    return true;
  }
  if (/^T0?\d+C[\d.]+/m.test(head) && /^X[-+]?\d/m.test(text.slice(0, 4000))) {
    return true;
  }
  return false;
}

export function isLikelyGerberContent(text: string): boolean {
  const head = text.slice(0, 2000);
  return /%FS[LT][AI]X\d+Y\d+\*%|%MO(?:MM|IN)\*%|%ADD\d+/i.test(head);
}

/**
 * 通过 Gerber X2 属性 (%TF.FileFunction,...*%) + 扩展名 + 文件名语义识别图层角色
 * 完美兼容 嘉立创 EDA (标准版/专业版)、KiCad、Altium、Eagle 导出的 Gerber 压缩包
 */
export function identifyGerberLayer(fileName: string, contentPreview = ''): GerberLayerRole {
  const base = (fileName.split(/[\\/]/).pop() ?? fileName).toLowerCase();
  const ext = getFileExtension(base);
  const head = contentPreview.slice(0, 2500);

  // 1. 优先识别 Gerber X2 标准 FileFunction 属性
  const x2Match = head.match(/%TF\.FileFunction,([^*]+)\*%/i);
  if (x2Match) {
    const fn = x2Match[1].toLowerCase();
    if (fn.includes('profile')) return 'outline';
    if (fn.includes('copper')) {
      if (fn.includes(',top')) return 'top-copper';
      if (fn.includes(',bot')) return 'bottom-copper';
      if (fn.includes(',inr')) return 'inner-copper';
    }
    if (fn.includes('soldermask')) {
      if (fn.includes(',top')) return 'top-soldermask';
      if (fn.includes(',bot')) return 'bottom-soldermask';
    }
    if (fn.includes('legend') || fn.includes('silk')) {
      if (fn.includes(',top')) return 'top-silkscreen';
      if (fn.includes(',bot')) return 'bottom-silkscreen';
    }
    if (fn.includes('paste')) {
      if (fn.includes(',top')) return 'top-paste';
      if (fn.includes(',bot')) return 'bottom-paste';
    }
    if (fn.includes('nonplated')) return 'drill-npth';
    if (fn.includes('plated')) return 'drill-pth';
  }

  // 2. 钻孔文件识别 (DRL / XLN / EXC / 含 Excellon 头的 TXT)
  if (
    ext === '.drl' ||
    ext === '.xln' ||
    ext === '.exc' ||
    ext === '.drd' ||
    (ext === '.txt' && isLikelyExcellonContent(head))
  ) {
    if (/(?:npth|non[-_]?plated|unplated|no[-_]?pth)/i.test(base)) {
      return 'drill-npth';
    }
    return 'drill-pth';
  }

  // 3. 标准 Protel / 嘉立创扩展名
  switch (ext) {
    case '.gtl':
    case '.cmp':
      return 'top-copper';
    case '.gbl':
    case '.sol':
      return 'bottom-copper';
    case '.gts':
    case '.stc':
      return 'top-soldermask';
    case '.gbs':
    case '.sts':
      return 'bottom-soldermask';
    case '.gto':
    case '.plc':
      return 'top-silkscreen';
    case '.gbo':
    case '.pls':
      return 'bottom-silkscreen';
    case '.gtp':
      return 'top-paste';
    case '.gbp':
      return 'bottom-paste';
    case '.gko':
    case '.gm1':
    case '.bor':
    case '.oln':
      return 'outline';
    case '.g1':
    case '.g2':
    case '.g3':
    case '.g4':
    case '.gl2':
    case '.gl3':
      return 'inner-copper';
  }

  // 4. 文件名关键词匹配 (.gbr / .ger / .pho / 无标准后缀的 KiCad / EasyEDA 文件)
  if (/(?:outline|edge[_-]?cuts|profile|keepout|border|boardoutline|mechanical1)/i.test(base)) {
    return 'outline';
  }
  if (/(?:f[_-]?cu|top[_-]?layer|top[_-]?copper|copper[_-]?top)/i.test(base)) {
    return 'top-copper';
  }
  if (/(?:b[_-]?cu|bot(?:tom)?[_-]?layer|bot(?:tom)?[_-]?copper|copper[_-]?bot)/i.test(base)) {
    return 'bottom-copper';
  }
  if (/(?:f[_-]?mask|top[_-]?solder(?:mask)?|soldermask[_-]?top)/i.test(base)) {
    return 'top-soldermask';
  }
  if (/(?:b[_-]?mask|bot(?:tom)?[_-]?solder(?:mask)?|soldermask[_-]?bot)/i.test(base)) {
    return 'bottom-soldermask';
  }
  if (/(?:f[_-]?silk|top[_-]?silk(?:screen)?|silkscreen[_-]?top|top[_-]?legend)/i.test(base)) {
    return 'top-silkscreen';
  }
  if (/(?:b[_-]?silk|bot(?:tom)?[_-]?silk(?:screen)?|silkscreen[_-]?bot|bot(?:tom)?[_-]?legend)/i.test(base)) {
    return 'bottom-silkscreen';
  }
  if (/(?:f[_-]?paste|top[_-]?paste)/i.test(base)) {
    return 'top-paste';
  }
  if (/(?:b[_-]?paste|bot(?:tom)?[_-]?paste)/i.test(base)) {
    return 'bottom-paste';
  }
  if (/(?:in\d+[_-]?cu|inner|g[1-9]\d*|l[2-9])/i.test(base)) {
    return 'inner-copper';
  }

  // 5. 兜底检查 LCEDA 注释里的图层名 (如 G04 Layer: TopLayer*)
  const commentLayer = head.match(/G04[^*]*?(TopLayer|BottomLayer|TopSolderMaskLayer|BottomSolderMaskLayer|TopSilkscreenLayer|BottomSilkscreenLayer|BoardOutline|Edge\.Cuts)/i);
  if (commentLayer) {
    const tag = commentLayer[1].toLowerCase();
    if (tag.includes('toplayer')) return 'top-copper';
    if (tag.includes('bottomlayer')) return 'bottom-copper';
    if (tag.includes('topsoldermask')) return 'top-soldermask';
    if (tag.includes('bottomsoldermask')) return 'bottom-soldermask';
    if (tag.includes('topsilk')) return 'top-silkscreen';
    if (tag.includes('bottomsilk')) return 'bottom-silkscreen';
    if (tag.includes('outline') || tag.includes('edge')) return 'outline';
  }

  return 'unknown';
}

export const GERBER_ROLE_LABEL: Record<GerberLayerRole, string> = {
  'top-copper': '顶层铜皮 (GTL)',
  'bottom-copper': '底层铜皮 (GBL)',
  'top-soldermask': '顶层阻焊 (GTS)',
  'bottom-soldermask': '底层阻焊 (GBS)',
  'top-silkscreen': '顶层丝印 (GTO)',
  'bottom-silkscreen': '底层丝印 (GBO)',
  'top-paste': '顶层钢网 (GTP)',
  'bottom-paste': '底层钢网 (GBP)',
  outline: '板框外轮廓 (GKO)',
  'drill-pth': '金属化钻孔 (PTH)',
  'drill-npth': '非金属化孔 (NPTH)',
  'inner-copper': '内电层',
  unknown: '未知层',
};
