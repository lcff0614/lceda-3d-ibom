export type GerberPolarity = 'dark' | 'clear';

export type MirrorMode = 'N' | 'X' | 'Y' | 'XY';

export interface ApertureTransform {
  mirror: MirrorMode;
  rotation: number; // degrees CCW
  scale: number;
}

export type MacroPrimitive =
  | { type: 'circle'; exposure: boolean; diameter: number; cx: number; cy: number; rot: number }
  | {
      type: 'vector-line';
      exposure: boolean;
      width: number;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      rot: number;
    }
  | {
      type: 'center-rect';
      exposure: boolean;
      width: number;
      height: number;
      cx: number;
      cy: number;
      rot: number;
    }
  | {
      type: 'outline';
      exposure: boolean;
      points: Array<{ x: number; y: number }>;
      rot: number;
    }
  | {
      type: 'polygon';
      exposure: boolean;
      vertices: number;
      cx: number;
      cy: number;
      diameter: number;
      rot: number;
    }
  | {
      type: 'thermal';
      cx: number;
      cy: number;
      outerDiameter: number;
      innerDiameter: number;
      gap: number;
      rot: number;
    };

export type GerberAperture =
  | { kind: 'circle'; diameter: number; holeDiameter?: number }
  | { kind: 'rect'; width: number; height: number; holeDiameter?: number }
  | { kind: 'obround'; width: number; height: number; holeDiameter?: number }
  | {
      kind: 'polygon';
      outerDiameter: number;
      vertices: number;
      rotation: number;
      holeDiameter?: number;
    }
  | { kind: 'macro'; name: string; primitives: MacroPrimitive[] };

export type ContourSegment =
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number }
  | {
      kind: 'arc';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      cx: number;
      cy: number;
      radius: number;
      startAngle: number;
      endAngle: number;
      ccw: boolean;
    };

export type GerberDrawOp =
  | {
      kind: 'line';
      polarity: GerberPolarity;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      aperture: GerberAperture;
    }
  | {
      kind: 'arc';
      polarity: GerberPolarity;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      cx: number;
      cy: number;
      radius: number;
      startAngle: number;
      endAngle: number;
      ccw: boolean;
      aperture: GerberAperture;
    }
  | {
      kind: 'flash';
      polarity: GerberPolarity;
      x: number;
      y: number;
      aperture: GerberAperture;
      transform: ApertureTransform;
    }
  | {
      kind: 'region';
      polarity: GerberPolarity;
      contours: ContourSegment[][];
    };

export interface GerberBounds2D {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface ParsedGerberLayer {
  ops: GerberDrawOp[];
  bounds: GerberBounds2D | null;
  units: 'mm' | 'in';
}

interface FormatSpec {
  zeroMode: 'L' | 'T';
  coordMode: 'A' | 'I';
  xInt: number;
  xDec: number;
  yInt: number;
  yDec: number;
}

/**
 * 解析 Gerber Aperture Macro 算术表达式（支持 $1 变量、+ - x / 括号）
 */
function evalMacroExpr(expr: string, vars: Map<number, number>): number {
  const cleaned = expr.replace(/\s+/g, '');
  if (!cleaned) return 0;

  // 分词
  const tokens: string[] = [];
  let i = 0;
  while (i < cleaned.length) {
    const ch = cleaned[i];
    if (ch === '$') {
      let j = i + 1;
      while (j < cleaned.length && /\d/.test(cleaned[j])) j++;
      tokens.push(cleaned.slice(i, j));
      i = j;
    } else if (/\d|\./.test(ch)) {
      let j = i;
      while (j < cleaned.length && /[\d.]/.test(cleaned[j])) j++;
      tokens.push(cleaned.slice(i, j));
      i = j;
    } else if ('+-xX*/()'.includes(ch)) {
      tokens.push(ch === 'X' || ch === '*' ? 'x' : ch);
      i++;
    } else {
      i++;
    }
  }

  let pos = 0;

  function parseAddSub(): number {
    let val = parseMulDiv();
    while (pos < tokens.length && (tokens[pos] === '+' || tokens[pos] === '-')) {
      const op = tokens[pos++];
      const rhs = parseMulDiv();
      val = op === '+' ? val + rhs : val - rhs;
    }
    return val;
  }

  function parseMulDiv(): number {
    let val = parseUnary();
    while (pos < tokens.length && (tokens[pos] === 'x' || tokens[pos] === '/')) {
      const op = tokens[pos++];
      const rhs = parseUnary();
      if (op === 'x') val *= rhs;
      else val = Math.abs(rhs) > 1e-12 ? val / rhs : 0;
    }
    return val;
  }

  function parseUnary(): number {
    if (pos < tokens.length && tokens[pos] === '+') {
      pos++;
      return parseUnary();
    }
    if (pos < tokens.length && tokens[pos] === '-') {
      pos++;
      return -parseUnary();
    }
    return parsePrimary();
  }

  function parsePrimary(): number {
    const tok = tokens[pos++];
    if (!tok) return 0;
    if (tok === '(') {
      const val = parseAddSub();
      if (tokens[pos] === ')') pos++;
      return val;
    }
    if (tok.startsWith('$')) {
      const idx = Number.parseInt(tok.slice(1), 10);
      return vars.get(idx) ?? 0;
    }
    const n = Number.parseFloat(tok);
    return Number.isFinite(n) ? n : 0;
  }

  return parseAddSub();
}

function instantiateMacro(
  name: string,
  bodyLines: string[],
  paramValues: number[],
  unitScale: number
): GerberAperture {
  const vars = new Map<number, number>();
  paramValues.forEach((v, idx) => vars.set(idx + 1, v));

  const primitives: MacroPrimitive[] = [];

  for (const rawLine of bodyLines) {
    const line = rawLine.trim();
    if (!line) continue;

    // 宏内部变量赋值: $4=$1/2
    const assignMatch = line.match(/^\$(\d+)=(.+)$/);
    if (assignMatch) {
      const varId = Number.parseInt(assignMatch[1], 10);
      vars.set(varId, evalMacroExpr(assignMatch[2], vars));
      continue;
    }

    const parts = line.split(',');
    const code = Number.parseInt(parts[0], 10);
    if (!Number.isFinite(code) || code === 0) continue;

    const vals = parts.slice(1).map((p) => evalMacroExpr(p, vars));

    if (code === 1) {
      // Circle: exposure, diameter, cx, cy[, rot]
      primitives.push({
        type: 'circle',
        exposure: (vals[0] ?? 1) !== 0,
        diameter: Math.abs(vals[1] ?? 0) * unitScale,
        cx: (vals[2] ?? 0) * unitScale,
        cy: (vals[3] ?? 0) * unitScale,
        rot: vals[4] ?? 0,
      });
    } else if (code === 2 || code === 20) {
      // Vector Line: exposure, width, x1, y1, x2, y2, rot
      primitives.push({
        type: 'vector-line',
        exposure: (vals[0] ?? 1) !== 0,
        width: Math.abs(vals[1] ?? 0) * unitScale,
        x1: (vals[2] ?? 0) * unitScale,
        y1: (vals[3] ?? 0) * unitScale,
        x2: (vals[4] ?? 0) * unitScale,
        y2: (vals[5] ?? 0) * unitScale,
        rot: vals[6] ?? 0,
      });
    } else if (code === 21) {
      // Center Line (Rect): exposure, width, height, cx, cy, rot
      primitives.push({
        type: 'center-rect',
        exposure: (vals[0] ?? 1) !== 0,
        width: Math.abs(vals[1] ?? 0) * unitScale,
        height: Math.abs(vals[2] ?? 0) * unitScale,
        cx: (vals[3] ?? 0) * unitScale,
        cy: (vals[4] ?? 0) * unitScale,
        rot: vals[5] ?? 0,
      });
    } else if (code === 22) {
      // Lower Left Line (Rect): exposure, width, height, llx, lly, rot
      const w = Math.abs(vals[1] ?? 0) * unitScale;
      const h = Math.abs(vals[2] ?? 0) * unitScale;
      const llx = (vals[3] ?? 0) * unitScale;
      const lly = (vals[4] ?? 0) * unitScale;
      primitives.push({
        type: 'center-rect',
        exposure: (vals[0] ?? 1) !== 0,
        width: w,
        height: h,
        cx: llx + w / 2,
        cy: lly + h / 2,
        rot: vals[5] ?? 0,
      });
    } else if (code === 4) {
      // Outline: exposure, nVertices, x0, y0, ..., xn, yn, rot
      const exposure = (vals[0] ?? 1) !== 0;
      const nVerts = Math.max(0, Math.round(vals[1] ?? 0));
      const pts: Array<{ x: number; y: number }> = [];
      const pairCount = nVerts + 1;
      for (let k = 0; k < pairCount; k++) {
        const px = vals[2 + k * 2];
        const py = vals[2 + k * 2 + 1];
        if (px !== undefined && py !== undefined) {
          pts.push({ x: px * unitScale, y: py * unitScale });
        }
      }
      const rot = vals[2 + pairCount * 2] ?? 0;
      if (pts.length >= 3) {
        primitives.push({ type: 'outline', exposure, points: pts, rot });
      }
    } else if (code === 5) {
      // Regular Polygon: exposure, nVertices, cx, cy, diameter, rot
      primitives.push({
        type: 'polygon',
        exposure: (vals[0] ?? 1) !== 0,
        vertices: Math.max(3, Math.round(vals[1] ?? 4)),
        cx: (vals[2] ?? 0) * unitScale,
        cy: (vals[3] ?? 0) * unitScale,
        diameter: Math.abs(vals[4] ?? 0) * unitScale,
        rot: vals[5] ?? 0,
      });
    } else if (code === 7) {
      // Thermal: cx, cy, outerD, innerD, gap, rot
      primitives.push({
        type: 'thermal',
        cx: (vals[0] ?? 0) * unitScale,
        cy: (vals[1] ?? 0) * unitScale,
        outerDiameter: Math.abs(vals[2] ?? 0) * unitScale,
        innerDiameter: Math.abs(vals[3] ?? 0) * unitScale,
        gap: Math.abs(vals[4] ?? 0) * unitScale,
        rot: vals[5] ?? 0,
      });
    }
  }

  return { kind: 'macro', name, primitives };
}

function parseCoordinateToken(
  raw: string,
  intDigits: number,
  decDigits: number,
  zeroMode: 'L' | 'T',
  unitScale: number
): number {
  if (raw.includes('.')) {
    return (Number.parseFloat(raw) || 0) * unitScale;
  }
  const sign = raw.startsWith('-') ? -1 : 1;
  const digits = raw.replace(/^[+-]/, '');
  if (!digits) return 0;

  let normalized = digits;
  if (zeroMode === 'T') {
    normalized = digits.padEnd(intDigits + decDigits, '0');
  }
  const val = Number.parseInt(normalized, 10) / Math.pow(10, decDigits);
  return sign * val * unitScale;
}

function computeArcParams(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  iOff: number,
  jOff: number,
  ccw: boolean,
  multiQuadrant: boolean
): {
  cx: number;
  cy: number;
  radius: number;
  startAngle: number;
  endAngle: number;
} {
  if (multiQuadrant) {
    const cx = x1 + iOff;
    const cy = y1 + jOff;
    const radius = Math.hypot(x1 - cx, y1 - cy);
    const startAngle = Math.atan2(y1 - cy, x1 - cx);
    let endAngle = Math.atan2(y2 - cy, x2 - cx);

    if (Math.hypot(x2 - x1, y2 - y1) < 1e-5) {
      // RS-274X G75: 起点终点重合代表整圆 360°
      endAngle = ccw ? startAngle + Math.PI * 2 : startAngle - Math.PI * 2;
    }
    return { cx, cy, radius, startAngle, endAngle };
  }

  // Single-quadrant (G74): I, J 为非负值，测试四个象限符号组合
  const ai = Math.abs(iOff);
  const aj = Math.abs(jOff);
  const candidates: Array<[number, number]> = [
    [x1 + ai, y1 + aj],
    [x1 + ai, y1 - aj],
    [x1 - ai, y1 + aj],
    [x1 - ai, y1 - aj],
  ];

  let best = {
    cx: x1 + iOff,
    cy: y1 + jOff,
    radius: Math.hypot(iOff, jOff),
    startAngle: 0,
    endAngle: 0,
    score: Infinity,
  };

  for (const [cx, cy] of candidates) {
    const r1 = Math.hypot(x1 - cx, y1 - cy);
    const r2 = Math.hypot(x2 - cx, y2 - cy);
    const rErr = Math.abs(r1 - r2);
    const a1 = Math.atan2(y1 - cy, x1 - cx);
    const a2 = Math.atan2(y2 - cy, x2 - cx);

    let sweep = ccw ? a2 - a1 : a1 - a2;
    while (sweep < -1e-6) sweep += Math.PI * 2;
    while (sweep >= Math.PI * 2) sweep -= Math.PI * 2;

    const quadPenalty = sweep <= Math.PI / 2 + 0.03 ? 0 : 1000;
    const score = rErr + quadPenalty;
    if (score < best.score) {
      best = { cx, cy, radius: (r1 + r2) / 2, startAngle: a1, endAngle: a2, score };
    }
  }

  return {
    cx: best.cx,
    cy: best.cy,
    radius: best.radius,
    startAngle: best.startAngle,
    endAngle: best.endAngle,
  };
}

function getApertureHalfExtent(aperture: GerberAperture): { rx: number; ry: number } {
  switch (aperture.kind) {
    case 'circle':
      return { rx: aperture.diameter / 2, ry: aperture.diameter / 2 };
    case 'rect':
    case 'obround':
      return { rx: aperture.width / 2, ry: aperture.height / 2 };
    case 'polygon':
      return { rx: aperture.outerDiameter / 2, ry: aperture.outerDiameter / 2 };
    case 'macro': {
      let maxR = 0.2;
      for (const p of aperture.primitives) {
        if (p.type === 'circle') {
          maxR = Math.max(maxR, Math.hypot(p.cx, p.cy) + p.diameter / 2);
        } else if (p.type === 'center-rect') {
          maxR = Math.max(maxR, Math.hypot(p.cx, p.cy) + Math.hypot(p.width, p.height) / 2);
        } else if (p.type === 'vector-line') {
          maxR = Math.max(
            maxR,
            Math.hypot(p.x1, p.y1) + p.width / 2,
            Math.hypot(p.x2, p.y2) + p.width / 2
          );
        } else if (p.type === 'outline') {
          for (const pt of p.points) {
            maxR = Math.max(maxR, Math.hypot(pt.x, pt.y));
          }
        } else if (p.type === 'polygon') {
          maxR = Math.max(maxR, Math.hypot(p.cx, p.cy) + p.diameter / 2);
        } else if (p.type === 'thermal') {
          maxR = Math.max(maxR, Math.hypot(p.cx, p.cy) + p.outerDiameter / 2);
        }
      }
      return { rx: maxR, ry: maxR };
    }
  }
}

function expandBounds(b: GerberBounds2D, x: number, y: number, padX = 0, padY = 0) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  if (x - padX < b.minX) b.minX = x - padX;
  if (x + padX > b.maxX) b.maxX = x + padX;
  if (y - padY < b.minY) b.minY = y - padY;
  if (y + padY > b.maxY) b.maxY = y + padY;
}

/**
 * 解析标准 Gerber RS-274X (含 X2 扩展属性与 Aperture Macros) 为归一化毫米图元列表
 */
export function parseGerber(text: string): ParsedGerberLayer {
  const format: FormatSpec = {
    zeroMode: 'L',
    coordMode: 'A',
    xInt: 3,
    xDec: 5,
    yInt: 3,
    yDec: 5,
  };

  let units: 'mm' | 'in' = 'mm';
  let unitScale = 1.0;
  let polarity: GerberPolarity = 'dark';
  let interpMode: 'linear' | 'cw' | 'ccw' = 'linear';
  let multiQuadrant = true; // 现代 LCEDA/KiCad 默认多象限，遇到 G74 会切换
  let inRegion = false;

  const transform: ApertureTransform = {
    mirror: 'N',
    rotation: 0,
    scale: 1,
  };

  let srX = 1;
  let srY = 1;
  let srI = 0;
  let srJ = 0;

  const macros = new Map<string, string[]>();
  const apertures = new Map<number, GerberAperture>();
  let currentAperture: GerberAperture = { kind: 'circle', diameter: 0.1 };

  let curX = 0;
  let curY = 0;
  let lastDCode = 2;

  const ops: GerberDrawOp[] = [];
  let activeRegionContours: ContourSegment[][] = [];
  let activeContour: ContourSegment[] = [];

  const bounds: GerberBounds2D = {
    minX: Infinity,
    maxX: -Infinity,
    minY: Infinity,
    maxY: -Infinity,
  };

  const pushOpWithSR = (op: GerberDrawOp) => {
    const emit = (dx: number, dy: number) => {
      if (dx === 0 && dy === 0) {
        ops.push(op);
        updateBoundsForOp(op);
        return;
      }
      if (op.kind === 'line') {
        const shifted: GerberDrawOp = {
          ...op,
          x1: op.x1 + dx,
          y1: op.y1 + dy,
          x2: op.x2 + dx,
          y2: op.y2 + dy,
        };
        ops.push(shifted);
        updateBoundsForOp(shifted);
      } else if (op.kind === 'arc') {
        const shifted: GerberDrawOp = {
          ...op,
          x1: op.x1 + dx,
          y1: op.y1 + dy,
          x2: op.x2 + dx,
          y2: op.y2 + dy,
          cx: op.cx + dx,
          cy: op.cy + dy,
        };
        ops.push(shifted);
        updateBoundsForOp(shifted);
      } else if (op.kind === 'flash') {
        const shifted: GerberDrawOp = {
          ...op,
          x: op.x + dx,
          y: op.y + dy,
        };
        ops.push(shifted);
        updateBoundsForOp(shifted);
      } else if (op.kind === 'region') {
        const shifted: GerberDrawOp = {
          ...op,
          contours: op.contours.map((c) =>
            c.map((seg) =>
              seg.kind === 'line'
                ? {
                    ...seg,
                    x1: seg.x1 + dx,
                    y1: seg.y1 + dy,
                    x2: seg.x2 + dx,
                    y2: seg.y2 + dy,
                  }
                : {
                    ...seg,
                    x1: seg.x1 + dx,
                    y1: seg.y1 + dy,
                    x2: seg.x2 + dx,
                    y2: seg.y2 + dy,
                    cx: seg.cx + dx,
                    cy: seg.cy + dy,
                  }
            )
          ),
        };
        ops.push(shifted);
        updateBoundsForOp(shifted);
      }
    };

    for (let ix = 0; ix < srX; ix++) {
      for (let iy = 0; iy < srY; iy++) {
        emit(ix * srI, iy * srJ);
      }
    }
  };

  const updateBoundsForOp = (op: GerberDrawOp) => {
    if (op.polarity === 'clear') return;
    if (op.kind === 'line') {
      const { rx, ry } = getApertureHalfExtent(op.aperture);
      expandBounds(bounds, op.x1, op.y1, rx, ry);
      expandBounds(bounds, op.x2, op.y2, rx, ry);
    } else if (op.kind === 'arc') {
      const { rx, ry } = getApertureHalfExtent(op.aperture);
      expandBounds(bounds, op.x1, op.y1, rx, ry);
      expandBounds(bounds, op.x2, op.y2, rx, ry);
      // 采样圆弧外极值点，保证包围盒精确
      let sweep = op.ccw ? op.endAngle - op.startAngle : op.startAngle - op.endAngle;
      while (sweep < 0) sweep += Math.PI * 2;
      const steps = Math.max(4, Math.ceil((sweep / (Math.PI * 2)) * 16));
      for (let s = 1; s < steps; s++) {
        const a = op.startAngle + (op.ccw ? 1 : -1) * (sweep * s) / steps;
        expandBounds(bounds, op.cx + Math.cos(a) * op.radius, op.cy + Math.sin(a) * op.radius, rx, ry);
      }
    } else if (op.kind === 'flash') {
      const { rx, ry } = getApertureHalfExtent(op.aperture);
      const r = Math.max(rx, ry) * op.transform.scale;
      expandBounds(bounds, op.x, op.y, r, r);
    } else if (op.kind === 'region') {
      for (const contour of op.contours) {
        for (const seg of contour) {
          expandBounds(bounds, seg.x1, seg.y1);
          expandBounds(bounds, seg.x2, seg.y2);
          if (seg.kind === 'arc') {
            let sweep = seg.ccw ? seg.endAngle - seg.startAngle : seg.startAngle - seg.endAngle;
            while (sweep < 0) sweep += Math.PI * 2;
            const steps = Math.max(4, Math.ceil((sweep / (Math.PI * 2)) * 12));
            for (let s = 1; s < steps; s++) {
              const a = seg.startAngle + (seg.ccw ? 1 : -1) * (sweep * s) / steps;
              expandBounds(bounds, seg.cx + Math.cos(a) * seg.radius, seg.cy + Math.sin(a) * seg.radius);
            }
          }
        }
      }
    }
  };

  // 将文本拆分为扩展参数块 (%...%) 和普通命令 (*分隔)
  const len = text.length;
  let cursor = 0;

  const handleExtendedBlock = (block: string) => {
    const trimmed = block.trim();
    if (!trimmed) return;

    // Aperture Macro (%AMName*...*%)
    if (trimmed.startsWith('AM')) {
      const parts = trimmed.split('*').map((s) => s.trim()).filter(Boolean);
      const header = parts[0];
      const name = header.slice(2).trim();
      if (name) {
        macros.set(name, parts.slice(1));
      }
      return;
    }

    // 同一 %...% 内可能有多个 * 结束的子命令
    const subCmds = trimmed.split('*').map((s) => s.trim()).filter(Boolean);
    for (const cmd of subCmds) {
      if (cmd.startsWith('FS')) {
        const m = cmd.match(/^FS([LT])?([AI])?X(\d)(\d)Y(\d)(\d)/);
        if (m) {
          format.zeroMode = (m[1] as 'L' | 'T') || 'L';
          format.coordMode = (m[2] as 'A' | 'I') || 'A';
          format.xInt = Number.parseInt(m[3], 10);
          format.xDec = Number.parseInt(m[4], 10);
          format.yInt = Number.parseInt(m[5], 10);
          format.yDec = Number.parseInt(m[6], 10);
        }
      } else if (cmd === 'MOMM') {
        units = 'mm';
        unitScale = 1.0;
      } else if (cmd === 'MOIN') {
        units = 'in';
        unitScale = 25.4;
      } else if (cmd === 'LPD') {
        polarity = 'dark';
      } else if (cmd === 'LPC') {
        polarity = 'clear';
      } else if (cmd.startsWith('LM')) {
        const mode = cmd.slice(2).trim().toUpperCase();
        if (mode === 'N' || mode === 'X' || mode === 'Y' || mode === 'XY') {
          transform.mirror = mode;
        }
      } else if (cmd.startsWith('LR')) {
        const angle = Number.parseFloat(cmd.slice(2));
        if (Number.isFinite(angle)) transform.rotation = angle;
      } else if (cmd.startsWith('LS')) {
        const sc = Number.parseFloat(cmd.slice(2));
        if (Number.isFinite(sc) && sc > 0) transform.scale = sc;
      } else if (cmd.startsWith('SR')) {
        const xm = cmd.match(/X(\d+)/);
        const ym = cmd.match(/Y(\d+)/);
        const im = cmd.match(/I([-+]?[\d.]+)/);
        const jm = cmd.match(/J([-+]?[\d.]+)/);
        srX = xm ? Math.max(1, Number.parseInt(xm[1], 10)) : 1;
        srY = ym ? Math.max(1, Number.parseInt(ym[1], 10)) : 1;
        srI = im ? (Number.parseFloat(im[1]) || 0) * unitScale : 0;
        srJ = jm ? (Number.parseFloat(jm[1]) || 0) * unitScale : 0;
      } else if (cmd.startsWith('ADD')) {
        const adMatch = cmd.match(/^ADD(\d+)([^,]+)(?:,(.*))?$/);
        if (!adMatch) continue;
        const code = Number.parseInt(adMatch[1], 10);
        const typeName = adMatch[2].trim();
        const modStr = (adMatch[3] ?? '').trim();
        const mods = modStr ? modStr.split(/[xX]/).map((n) => Number.parseFloat(n)) : [];

        if (typeName === 'C') {
          apertures.set(code, {
            kind: 'circle',
            diameter: Math.abs(mods[0] ?? 0) * unitScale,
            holeDiameter: mods[1] && mods[1] > 0 ? mods[1] * unitScale : undefined,
          });
        } else if (typeName === 'R') {
          apertures.set(code, {
            kind: 'rect',
            width: Math.abs(mods[0] ?? 0) * unitScale,
            height: Math.abs(mods[1] ?? mods[0] ?? 0) * unitScale,
            holeDiameter: mods[2] && mods[2] > 0 ? mods[2] * unitScale : undefined,
          });
        } else if (typeName === 'O') {
          apertures.set(code, {
            kind: 'obround',
            width: Math.abs(mods[0] ?? 0) * unitScale,
            height: Math.abs(mods[1] ?? mods[0] ?? 0) * unitScale,
            holeDiameter: mods[2] && mods[2] > 0 ? mods[2] * unitScale : undefined,
          });
        } else if (typeName === 'P') {
          apertures.set(code, {
            kind: 'polygon',
            outerDiameter: Math.abs(mods[0] ?? 0) * unitScale,
            vertices: Math.max(3, Math.round(mods[1] ?? 4)),
            rotation: mods[2] ?? 0,
            holeDiameter: mods[3] && mods[3] > 0 ? mods[3] * unitScale : undefined,
          });
        } else {
          const macroBody = macros.get(typeName);
          if (macroBody) {
            apertures.set(code, instantiateMacro(typeName, macroBody, mods, unitScale));
          } else {
            // 未知宏回退为圆形
            const d = mods[0] && Number.isFinite(mods[0]) ? Math.abs(mods[0]) * unitScale : 0.4;
            apertures.set(code, { kind: 'circle', diameter: d });
          }
        }
      }
    }
  };

  const handleWordCommand = (rawCmd: string) => {
    const cmd = rawCmd.replace(/\s+/g, '');
    if (!cmd) return;
    if (cmd.startsWith('G04') || cmd.startsWith('G4')) return; // comment
    if (cmd === 'M02' || cmd === 'M00' || cmd === 'M01') return;

    // 解析可能在同一语句里的多个 G 代码
    let rest = cmd;
    const gRegex = /G0?(\d+)/g;
    let gMatch: RegExpExecArray | null;
    while ((gMatch = gRegex.exec(cmd)) !== null) {
      const gCode = Number.parseInt(gMatch[1], 10);
      if (gCode === 1) interpMode = 'linear';
      else if (gCode === 2) interpMode = 'cw';
      else if (gCode === 3) interpMode = 'ccw';
      else if (gCode === 36) {
        inRegion = true;
        activeRegionContours = [];
        activeContour = [];
      } else if (gCode === 37) {
        if (activeContour.length > 0) {
          activeRegionContours.push(activeContour);
          activeContour = [];
        }
        if (activeRegionContours.length > 0) {
          pushOpWithSR({
            kind: 'region',
            polarity,
            contours: activeRegionContours,
          });
        }
        activeRegionContours = [];
        inRegion = false;
      } else if (gCode === 70) {
        units = 'in';
        unitScale = 25.4;
      } else if (gCode === 71) {
        units = 'mm';
        unitScale = 1.0;
      } else if (gCode === 74) {
        multiQuadrant = false;
      } else if (gCode === 75) {
        multiQuadrant = true;
      } else if (gCode === 90) {
        format.coordMode = 'A';
      } else if (gCode === 91) {
        format.coordMode = 'I';
      }
    }
    rest = rest.replace(/G\d+/g, '');
    if (!rest) return;

    // 解析 D 代码
    const dMatch = rest.match(/D0*(\d+)/);
    let dCode: number | null = null;
    if (dMatch) {
      dCode = Number.parseInt(dMatch[1], 10);
      if (dCode >= 10) {
        const found = apertures.get(dCode);
        if (found) currentAperture = found;
        // 若没有伴随坐标，则只是切换孔径
        if (!/[XYIJ]/.test(rest)) return;
        dCode = null;
      }
    }

    const xMatch = rest.match(/X([-+]?[\d.]+)/);
    const yMatch = rest.match(/Y([-+]?[\d.]+)/);
    const iMatch = rest.match(/I([-+]?[\d.]+)/);
    const jMatch = rest.match(/J([-+]?[\d.]+)/);

    const hasCoord = Boolean(xMatch || yMatch || iMatch || jMatch);
    if (!hasCoord && dCode === null) return;

    const prevX = curX;
    const prevY = curY;

    let nextX = prevX;
    let nextY = prevY;
    if (xMatch) {
      const v = parseCoordinateToken(xMatch[1], format.xInt, format.xDec, format.zeroMode, unitScale);
      nextX = format.coordMode === 'I' ? prevX + v : v;
    }
    if (yMatch) {
      const v = parseCoordinateToken(yMatch[1], format.yInt, format.yDec, format.zeroMode, unitScale);
      nextY = format.coordMode === 'I' ? prevY + v : v;
    }

    const iOff = iMatch
      ? parseCoordinateToken(iMatch[1], format.xInt, format.xDec, format.zeroMode, unitScale)
      : 0;
    const jOff = jMatch
      ? parseCoordinateToken(jMatch[1], format.yInt, format.yDec, format.zeroMode, unitScale)
      : 0;

    const opCode = dCode !== null ? dCode : lastDCode;
    if (opCode === 1 || opCode === 2 || opCode === 3) {
      lastDCode = opCode;
    }

    curX = nextX;
    curY = nextY;

    if (inRegion) {
      if (opCode === 2) {
        if (activeContour.length > 0) {
          activeRegionContours.push(activeContour);
          activeContour = [];
        }
      } else if (opCode === 1) {
        if (interpMode === 'linear') {
          activeContour.push({ kind: 'line', x1: prevX, y1: prevY, x2: nextX, y2: nextY });
        } else {
          const ccw = interpMode === 'ccw';
          const arc = computeArcParams(prevX, prevY, nextX, nextY, iOff, jOff, ccw, multiQuadrant);
          activeContour.push({
            kind: 'arc',
            x1: prevX,
            y1: prevY,
            x2: nextX,
            y2: nextY,
            cx: arc.cx,
            cy: arc.cy,
            radius: arc.radius,
            startAngle: arc.startAngle,
            endAngle: arc.endAngle,
            ccw,
          });
        }
      }
      return;
    }

    if (opCode === 1) {
      if (interpMode === 'linear') {
        pushOpWithSR({
          kind: 'line',
          polarity,
          x1: prevX,
          y1: prevY,
          x2: nextX,
          y2: nextY,
          aperture: currentAperture,
        });
      } else {
        const ccw = interpMode === 'ccw';
        const arc = computeArcParams(prevX, prevY, nextX, nextY, iOff, jOff, ccw, multiQuadrant);
        pushOpWithSR({
          kind: 'arc',
          polarity,
          x1: prevX,
          y1: prevY,
          x2: nextX,
          y2: nextY,
          cx: arc.cx,
          cy: arc.cy,
          radius: arc.radius,
          startAngle: arc.startAngle,
          endAngle: arc.endAngle,
          ccw,
          aperture: currentAperture,
        });
      }
    } else if (opCode === 3) {
      pushOpWithSR({
        kind: 'flash',
        polarity,
        x: nextX,
        y: nextY,
        aperture: currentAperture,
        transform: { ...transform },
      });
    }
  };

  while (cursor < len) {
    // 跳过空白与换行
    while (cursor < len && (text[cursor] === '\r' || text[cursor] === '\n' || text[cursor] === ' ' || text[cursor] === '\t')) {
      cursor++;
    }
    if (cursor >= len) break;

    if (text[cursor] === '%') {
      const end = text.indexOf('%', cursor + 1);
      if (end === -1) break;
      handleExtendedBlock(text.slice(cursor + 1, end));
      cursor = end + 1;
    } else {
      const star = text.indexOf('*', cursor);
      if (star === -1) break;
      handleWordCommand(text.slice(cursor, star));
      cursor = star + 1;
    }
  }

  return {
    ops,
    bounds: Number.isFinite(bounds.minX) ? bounds : null,
    units,
  };
}
