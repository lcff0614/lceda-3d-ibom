import type { GerberBounds2D } from './gerberParser';

export type DrillFeature =
  | { kind: 'hole'; x: number; y: number; diameter: number; pth: boolean }
  | { kind: 'slot'; x1: number; y1: number; x2: number; y2: number; diameter: number; pth: boolean };

export interface ParsedDrillLayer {
  features: DrillFeature[];
  bounds: GerberBounds2D | null;
}

function parseExcellonCoord(
  raw: string,
  intDigits: number,
  decDigits: number,
  zeroMode: 'TZ' | 'LZ',
  unitScale: number
): number {
  if (raw.includes('.')) {
    return (Number.parseFloat(raw) || 0) * unitScale;
  }
  const sign = raw.startsWith('-') ? -1 : 1;
  const digits = raw.replace(/^[+-]/, '');
  if (!digits) return 0;

  // Excellon 规范：TZ 表示保留尾零(省略前导零)，LZ 表示保留前导零(省略尾零)
  let normalized = digits;
  if (zeroMode === 'LZ') {
    normalized = digits.padEnd(intDigits + decDigits, '0');
  }
  const val = Number.parseInt(normalized, 10) / Math.pow(10, decDigits);
  return sign * val * unitScale;
}

/**
 * 解析 Excellon 钻孔文件 (兼容嘉立创 EDA / KiCad / Altium 的 PTH / NPTH 钻孔及 G85 槽孔)
 */
export function parseExcellonDrill(text: string, pth = true): ParsedDrillLayer {
  let unitScale = 1.0; // 默认 mm，若识别到 INCH 则切为 25.4
  let intDigits = 3;
  let decDigits = 3;
  let hasExplicitFormat = false;
  let zeroMode: 'TZ' | 'LZ' = 'TZ';
  let inHeader = false;

  const tools = new Map<number, number>();
  let currentToolDia = 0.8;

  let curX = 0;
  let curY = 0;
  let routingPlunged = false;

  const features: DrillFeature[] = [];
  const bounds: GerberBounds2D = {
    minX: Infinity,
    maxX: -Infinity,
    minY: Infinity,
    maxY: -Infinity,
  };

  const expand = (x: number, y: number, r: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x - r < bounds.minX) bounds.minX = x - r;
    if (x + r > bounds.maxX) bounds.maxX = x + r;
    if (y - r < bounds.minY) bounds.minY = y - r;
    if (y + r > bounds.maxY) bounds.maxY = y + r;
  };

  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // 注释行里常包含格式声明: ;FILE_FORMAT=3:3 或 ;FORMAT={3:3/ absolute / metric / decimal}
    if (line.startsWith(';')) {
      const fmtMatch = line.match(/(?:FILE_FORMAT|FORMAT)\s*=\s*\{?(\d+):(\d+)/i);
      if (fmtMatch) {
        intDigits = Number.parseInt(fmtMatch[1], 10);
        decDigits = Number.parseInt(fmtMatch[2], 10);
        hasExplicitFormat = true;
      }
      if (/METRIC/i.test(line)) {
        unitScale = 1.0;
        if (!hasExplicitFormat) {
          intDigits = 3;
          decDigits = 3;
        }
      } else if (/INCH/i.test(line)) {
        unitScale = 25.4;
        if (!hasExplicitFormat) {
          intDigits = 2;
          decDigits = 4;
        }
      }
      if (/KEEP_ZEROS|LEADING/i.test(line) && !/TRAILING/i.test(line)) {
        zeroMode = 'LZ';
      }
      continue;
    }

    const upper = line.toUpperCase();

    if (upper === 'M48') {
      inHeader = true;
      continue;
    }
    if (upper === '%' || upper === 'M95') {
      inHeader = false;
      continue;
    }
    if (upper === 'M30' || upper === 'M00') {
      break;
    }

    // 单位与零压缩模式声明
    if (upper.startsWith('METRIC')) {
      unitScale = 1.0;
      const dotFmt = upper.match(/(0+)\.(0+)/);
      if (dotFmt) {
        intDigits = dotFmt[1].length;
        decDigits = dotFmt[2].length;
        hasExplicitFormat = true;
      } else if (!hasExplicitFormat) {
        intDigits = 3;
        decDigits = 3;
      }
      if (upper.includes('LZ')) zeroMode = 'LZ';
      if (upper.includes('TZ')) zeroMode = 'TZ';
      continue;
    }

    if (upper.startsWith('INCH')) {
      unitScale = 25.4;
      const dotFmt = upper.match(/(0+)\.(0+)/);
      if (dotFmt) {
        intDigits = dotFmt[1].length;
        decDigits = dotFmt[2].length;
        hasExplicitFormat = true;
      } else if (!hasExplicitFormat) {
        intDigits = 2;
        decDigits = 4;
      }
      if (upper.includes('LZ')) zeroMode = 'LZ';
      if (upper.includes('TZ')) zeroMode = 'TZ';
      continue;
    }

    if (upper === 'M71') {
      unitScale = 1.0;
      continue;
    }
    if (upper === 'M72') {
      unitScale = 25.4;
      continue;
    }

    // 刀具直径定义 (如 T01C0.800 或 T1F00S00C0.0315)
    const toolDef = upper.match(/^T0*(\d+).*C([\d.]+)/);
    if (toolDef) {
      const id = Number.parseInt(toolDef[1], 10);
      const dia = (Number.parseFloat(toolDef[2]) || 0.8) * unitScale;
      tools.set(id, dia);
      continue;
    }

    if (inHeader) continue;

    // 刀具切换 (如 T01 或 T1)
    const toolSel = upper.match(/^T0*(\d+)$/);
    if (toolSel) {
      const id = Number.parseInt(toolSel[1], 10);
      const found = tools.get(id);
      if (found !== undefined) currentToolDia = found;
      continue;
    }

    // 铣槽模式 M15 (下刀) / M16 (抬刀)
    if (upper === 'M15') {
      routingPlunged = true;
      continue;
    }
    if (upper === 'M16' || upper === 'M17') {
      routingPlunged = false;
      continue;
    }

    // G85 槽孔指令: X1Y1G85X2Y2
    if (upper.includes('G85')) {
      const [left, right] = upper.split('G85');
      const lx = left.match(/X([-+]?[\d.]+)/);
      const ly = left.match(/Y([-+]?[\d.]+)/);
      const rx = right.match(/X([-+]?[\d.]+)/);
      const ry = right.match(/Y([-+]?[\d.]+)/);

      const x1 = lx ? parseExcellonCoord(lx[1], intDigits, decDigits, zeroMode, unitScale) : curX;
      const y1 = ly ? parseExcellonCoord(ly[1], intDigits, decDigits, zeroMode, unitScale) : curY;
      const x2 = rx ? parseExcellonCoord(rx[1], intDigits, decDigits, zeroMode, unitScale) : x1;
      const y2 = ry ? parseExcellonCoord(ry[1], intDigits, decDigits, zeroMode, unitScale) : y1;

      curX = x2;
      curY = y2;
      const r = currentToolDia / 2;
      features.push({ kind: 'slot', x1, y1, x2, y2, diameter: currentToolDia, pth });
      expand(x1, y1, r);
      expand(x2, y2, r);
      continue;
    }

    // 普通坐标钻孔 / 路由线段
    const xm = upper.match(/X([-+]?[\d.]+)/);
    const ym = upper.match(/Y([-+]?[\d.]+)/);
    if (!xm && !ym) continue;

    const prevX = curX;
    const prevY = curY;
    const nextX = xm
      ? parseExcellonCoord(xm[1], intDigits, decDigits, zeroMode, unitScale)
      : prevX;
    const nextY = ym
      ? parseExcellonCoord(ym[1], intDigits, decDigits, zeroMode, unitScale)
      : prevY;

    curX = nextX;
    curY = nextY;

    if (upper.startsWith('G00')) {
      // 快速移动，不下钻
      continue;
    }

    if (routingPlunged || upper.startsWith('G01')) {
      const r = currentToolDia / 2;
      features.push({
        kind: 'slot',
        x1: prevX,
        y1: prevY,
        x2: nextX,
        y2: nextY,
        diameter: currentToolDia,
        pth,
      });
      expand(prevX, prevY, r);
      expand(nextX, nextY, r);
    } else {
      const r = currentToolDia / 2;
      features.push({ kind: 'hole', x: nextX, y: nextY, diameter: currentToolDia, pth });
      expand(nextX, nextY, r);
    }
  }

  return {
    features,
    bounds: Number.isFinite(bounds.minX) ? bounds : null,
  };
}
