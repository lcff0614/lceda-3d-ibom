import JSZip from 'jszip';
import * as THREE from 'three';
import type {
  AlignmentTransform,
  ComponentEntity,
  GerberLayerSummary,
  PcbAppearance,
} from '../../types/pcb';
import { disposeObject3D, type LoadedModelHandle } from '../three/modelLoader';
import { computeAutoAlignment, DEFAULT_ALIGNMENT } from '../three/spatialAligner';
import { parseExcellonDrill, type DrillFeature } from './drillParser';
import {
  parseGerber,
  type GerberAperture,
  type GerberBounds2D,
  type GerberDrawOp,
  type MacroPrimitive,
  type ParsedGerberLayer,
} from './gerberParser';
import {
  GERBER_ROLE_LABEL,
  identifyGerberLayer,
  isGerberOrDrillExtension,
  isLikelyExcellonContent,
  isLikelyGerberContent,
  type GerberLayerRole,
} from './layerIdentifier';
import { extractBoardOutline, type ExtractedBoardOutline, type Point2D } from './outlineExtractor';
import { resolvePcbTheme } from './pcbThemes';

export interface FlyingProbePin {
  designator: string;
  pinName: string;
  gx: number;
  gy: number;
  layer: 'TOP' | 'BOTTOM';
  isThroughHole: boolean;
  shape: 'R' | 'C' | 'O' | 'P';
  sizeX: number;
  sizeY: number;
  holeSize: number;
  angle: number;
}

export interface GerberBoardData {
  sourceName: string;
  topCopper: ParsedGerberLayer | null;
  bottomCopper: ParsedGerberLayer | null;
  topMask: ParsedGerberLayer | null;
  bottomMask: ParsedGerberLayer | null;
  topSilk: ParsedGerberLayer | null;
  bottomSilk: ParsedGerberLayer | null;
  outlineLayer: ParsedGerberLayer | null;
  drills: DrillFeature[];
  flyingProbePins?: FlyingProbePin[];
  outline: ExtractedBoardOutline;
  bounds: GerberBounds2D;
  center: { x: number; y: number };
  width: number;
  height: number;
  summary: GerberLayerSummary;
}

interface RawGerberEntry {
  name: string;
  text: string;
}

function mergeBounds(list: Array<GerberBounds2D | null | undefined>): GerberBounds2D | null {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const b of list) {
    if (!b) continue;
    if (b.minX < minX) minX = b.minX;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  return Number.isFinite(minX) ? { minX, maxX, minY, maxY } : null;
}

function buildGerberBoardFromEntries(
  sourceName: string,
  entries: RawGerberEntry[]
): GerberBoardData {
  let topCopper: ParsedGerberLayer | null = null;
  let bottomCopper: ParsedGerberLayer | null = null;
  let topMask: ParsedGerberLayer | null = null;
  let bottomMask: ParsedGerberLayer | null = null;
  let topSilk: ParsedGerberLayer | null = null;
  let bottomSilk: ParsedGerberLayer | null = null;
  let outlineLayer: ParsedGerberLayer | null = null;
  const drills: DrillFeature[] = [];
  const drillBoundsList: Array<GerberBounds2D | null> = [];
  const detectedRoles = new Set<GerberLayerRole>();

  for (const entry of entries) {
    const role = identifyGerberLayer(entry.name, entry.text);
    if (role === 'unknown' || role === 'inner-copper' || role === 'top-paste' || role === 'bottom-paste') {
      continue;
    }

    if (role === 'drill-pth' || role === 'drill-npth') {
      const parsed = parseExcellonDrill(entry.text, role === 'drill-pth');
      if (parsed.features.length > 0) {
        drills.push(...parsed.features);
        drillBoundsList.push(parsed.bounds);
        detectedRoles.add(role);
      }
      continue;
    }

    if (!isLikelyGerberContent(entry.text)) continue;

    const parsed = parseGerber(entry.text);
    if (parsed.ops.length === 0) continue;
    detectedRoles.add(role);

    switch (role) {
      case 'top-copper':
        topCopper = topCopper ? mergeParsedLayers(topCopper, parsed) : parsed;
        break;
      case 'bottom-copper':
        bottomCopper = bottomCopper ? mergeParsedLayers(bottomCopper, parsed) : parsed;
        break;
      case 'top-soldermask':
        topMask = topMask ? mergeParsedLayers(topMask, parsed) : parsed;
        break;
      case 'bottom-soldermask':
        bottomMask = bottomMask ? mergeParsedLayers(bottomMask, parsed) : parsed;
        break;
      case 'top-silkscreen':
        topSilk = topSilk ? mergeParsedLayers(topSilk, parsed) : parsed;
        break;
      case 'bottom-silkscreen':
        bottomSilk = bottomSilk ? mergeParsedLayers(bottomSilk, parsed) : parsed;
        break;
      case 'outline':
        outlineLayer = outlineLayer ? mergeParsedLayers(outlineLayer, parsed) : parsed;
        break;
    }
  }

  const allFallbackBounds = mergeBounds([
    outlineLayer?.bounds,
    topCopper?.bounds,
    bottomCopper?.bounds,
    topMask?.bounds,
    bottomMask?.bounds,
    topSilk?.bounds,
    bottomSilk?.bounds,
    ...drillBoundsList,
  ]);

  if (!allFallbackBounds) {
    throw new Error('压缩包中未解析到有效的 Gerber 图层或钻孔数据');
  }

  const outline = extractBoardOutline(outlineLayer, allFallbackBounds);
  const bounds = outline.bounds;
  const width = Math.max(bounds.maxX - bounds.minX, 2);
  const height = Math.max(bounds.maxY - bounds.minY, 2);
  const center = {
    x: (bounds.minX + bounds.maxX) / 2,
    y: (bounds.minY + bounds.maxY) / 2,
  };

  return {
    sourceName,
    topCopper,
    bottomCopper,
    topMask,
    bottomMask,
    topSilk,
    bottomSilk,
    outlineLayer,
    drills,
    outline,
    bounds,
    center,
    width,
    height,
    summary: {
      layers: Array.from(detectedRoles).map((r) => GERBER_ROLE_LABEL[r]),
      drillCount: drills.length,
      widthMm: Number(width.toFixed(2)),
      heightMm: Number(height.toFixed(2)),
    },
  };
}

function mergeParsedLayers(a: ParsedGerberLayer, b: ParsedGerberLayer): ParsedGerberLayer {
  return {
    ops: [...a.ops, ...b.ops],
    bounds: mergeBounds([a.bounds, b.bounds]),
    units: a.units,
  };
}

function parseFlyingProbeJson(jsonText: string): FlyingProbePin[] {
  try {
    const data = JSON.parse(jsonText);
    const fields: string[] = Array.isArray(data?.pins?.fields) ? data.pins.fields : [];
    const rows: unknown[][] = Array.isArray(data?.pins?.rows) ? data.pins.rows : [];
    if (fields.length === 0 || rows.length === 0) return [];

    const unit = String(data.lengthUnit ?? 'mm').toLowerCase();
    const scale = unit === 'mil' ? 0.0254 : unit === 'in' || unit === 'inch' ? 25.4 : 1.0;

    const idx = (name: string) => fields.indexOf(name);
    const iName = idx('PIN_NAME');
    const iX = idx('PIN_X');
    const iY = idx('PIN_Y');
    const iLayer = idx('LAYER');
    const iType = idx('PIN_TYPE');
    const iShape = idx('PAD_SHAPE');
    const iSX = idx('PAD_SIZEX');
    const iSY = idx('PAD_SIZEY');
    const iHole = idx('HOLE_SIZE');
    const iAngle = idx('PAD_ANGLE');

    if (iName < 0 || iX < 0 || iY < 0) return [];

    const pins: FlyingProbePin[] = [];
    for (const row of rows) {
      const pinName = String(row[iName] ?? '').trim();
      if (!pinName) continue;
      // 嘉立创格式为 "C1_1", "M1_3", "J1_10", "TP1_1"
      const des = pinName.split('_')[0].toUpperCase();
      if (!des) continue;

      const gx = Number(row[iX]) * scale;
      const gy = Number(row[iY]) * scale;
      if (!Number.isFinite(gx) || !Number.isFinite(gy)) continue;

      const rawLayer = String(row[iLayer] ?? 'T').toUpperCase();
      const layer: 'TOP' | 'BOTTOM' = rawLayer.startsWith('B') ? 'BOTTOM' : 'TOP';
      const rawType = String(row[iType] ?? '').toUpperCase();
      const holeSize = iHole >= 0 ? (Number(row[iHole]) || 0) * scale : 0;
      const isThroughHole = rawType === 'DIP' || rawType === 'TH' || holeSize > 0.05;
      const rawShape = String(row[iShape] ?? 'R').toUpperCase();
      const shape: 'R' | 'C' | 'O' | 'P' =
        rawShape === 'C' || rawShape === 'O' || rawShape === 'P' ? rawShape : 'R';
      const sizeX = iSX >= 0 ? Math.abs(Number(row[iSX]) || 0) * scale : 0.8;
      const sizeY = iSY >= 0 ? Math.abs(Number(row[iSY]) || 0) * scale : sizeX;
      const angle = iAngle >= 0 ? Number(row[iAngle]) || 0 : 0;

      // 跳过纯声孔/无铜机械孔占位 (PAD_SIZEX == HOLE_SIZE 且 pin 为 999)
      if (pinName.endsWith('_999') && holeSize > 0 && Math.abs(sizeX - holeSize) < 0.05) {
        continue;
      }

      pins.push({
        designator: des,
        pinName,
        gx,
        gy,
        layer,
        isThroughHole,
        shape,
        sizeX: Math.max(sizeX, 0.2),
        sizeY: Math.max(sizeY, 0.2),
        holeSize,
        angle,
      });
    }
    return pins;
  } catch {
    return [];
  }
}

/**
 * 解析嘉立创 / KiCad / Altium 导出的 Gerber.zip 压缩包
 */
export async function parseGerberZip(zipFile: File): Promise<GerberBoardData> {
  const zip = await JSZip.loadAsync(zipFile);
  const entries: RawGerberEntry[] = [];
  let flyingProbePins: FlyingProbePin[] | undefined;

  for (const [path, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    if (path.startsWith('__MACOSX/') || path.includes('/._')) continue;

    const baseName = path.split('/').pop() ?? path;
    const lower = baseName.toLowerCase();

    if (lower === 'flyingprobetesting.json') {
      const jsonText = await entry.async('text');
      const parsed = parseFlyingProbeJson(jsonText);
      if (parsed.length > 0) flyingProbePins = parsed;
      continue;
    }

    if (lower.endsWith('.csv') || lower.endsWith('.pdf') || lower.endsWith('.png') || lower.endsWith('.jpg')) {
      continue;
    }

    if (isGerberOrDrillExtension(baseName) || lower.endsWith('.txt')) {
      const text = await entry.async('text');
      if (lower.endsWith('.txt') && !isLikelyExcellonContent(text) && !isLikelyGerberContent(text)) {
        continue;
      }
      entries.push({ name: baseName, text });
    }
  }

  const board = buildGerberBoardFromEntries(zipFile.name, entries);
  if (flyingProbePins) {
    board.flyingProbePins = flyingProbePins;
  }
  return board;
}

/**
 * 解析用户直接多选拖入的散落 Gerber / Drill 文件
 */
export async function parseLooseGerberFiles(files: File[]): Promise<GerberBoardData> {
  const entries: RawGerberEntry[] = [];
  for (const f of files) {
    const text = await f.text();
    entries.push({ name: f.name, text });
  }
  const primaryName =
    files[0]?.name.replace(/[_-]?(TopLayer|BottomLayer|BoardOutline|GTL|GBL|GKO).*$/i, '') ||
    'Gerber_PCB';
  return buildGerberBoardFromEntries(primaryName, entries);
}

/**
 * 根据 Gerber 真实物理坐标与 CPL 器件坐标自动计算 0 误差对齐变换：
 * - 若 CPL 坐标直接落在 Gerber 板框范围内，直接用 (-center.x, -center.y, flipY=false)
 * - 若 Y 轴取反后落在 Gerber 板框范围内，自动启用 flipY=true
 * - 否则回退到包围盒中心对齐
 */
export function computeGerberAlignment(
  board: GerberBoardData,
  components: ComponentEntity[],
  base: Partial<AlignmentTransform> = {}
): AlignmentTransform {
  const boardThickness = base.boardThickness ?? DEFAULT_ALIGNMENT.boardThickness;
  const hitboxOpacity = base.hitboxOpacity ?? DEFAULT_ALIGNMENT.hitboxOpacity;

  if (components.length === 0) {
    return {
      offsetX: Number((-board.center.x).toFixed(3)),
      offsetY: Number((-board.center.y).toFixed(3)),
      scale: 1,
      flipY: false,
      boardThickness,
      axisMode: 'XY',
      hitboxOpacity,
    };
  }

  const margin = Math.max(3, Math.max(board.width, board.height) * 0.08);
  const { minX, maxX, minY, maxY } = board.bounds;

  let directInside = 0;
  let flipYInside = 0;
  for (const c of components) {
    if (c.x >= minX - margin && c.x <= maxX + margin) {
      if (c.y >= minY - margin && c.y <= maxY + margin) directInside++;
      if (-c.y >= minY - margin && -c.y <= maxY + margin) flipYInside++;
    }
  }

  const directRatio = directInside / components.length;
  const flipYRatio = flipYInside / components.length;

  if (directRatio >= 0.7 && directRatio >= flipYRatio) {
    return {
      offsetX: Number((-board.center.x).toFixed(3)),
      offsetY: Number((-board.center.y).toFixed(3)),
      scale: 1,
      flipY: false,
      boardThickness,
      axisMode: 'XY',
      hitboxOpacity,
    };
  }

  if (flipYRatio >= 0.7) {
    return {
      offsetX: Number((-board.center.x).toFixed(3)),
      offsetY: Number((-board.center.y).toFixed(3)),
      scale: 1,
      flipY: true,
      boardThickness,
      axisMode: 'XY',
      hitboxOpacity,
    };
  }

  return computeAutoAlignment(
    {
      minX: -board.width / 2,
      maxX: board.width / 2,
      minY: -board.height / 2,
      maxY: board.height / 2,
      width: board.width,
      height: board.height,
      thickness: boardThickness,
    },
    components,
    {
      ...base,
      axisMode: 'XY',
      scale: 1,
    }
  );
}

// ============================= Canvas 2D 光栅化引擎 =============================

function drawObroundPath(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const rx = w / 2;
  const ry = h / 2;
  const r = Math.min(rx, ry);
  if (Math.abs(w - h) < 1e-4) {
    ctx.arc(0, 0, r, 0, Math.PI * 2);
  } else if (w > h) {
    const flat = rx - r;
    ctx.moveTo(-flat, -ry);
    ctx.lineTo(flat, -ry);
    ctx.arc(flat, 0, r, -Math.PI / 2, Math.PI / 2);
    ctx.lineTo(-flat, ry);
    ctx.arc(-flat, 0, r, Math.PI / 2, (Math.PI * 3) / 2);
    ctx.closePath();
  } else {
    const flat = ry - r;
    ctx.moveTo(-rx, -flat);
    ctx.arc(0, -flat, r, Math.PI, 0);
    ctx.lineTo(rx, flat);
    ctx.arc(0, flat, r, 0, Math.PI);
    ctx.closePath();
  }
}

function drawRegularPolygonPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerDiameter: number,
  vertices: number,
  rotDeg: number
) {
  const r = outerDiameter / 2;
  const baseRad = (rotDeg * Math.PI) / 180;
  for (let i = 0; i < vertices; i++) {
    const a = baseRad + (i * Math.PI * 2) / vertices;
    const px = cx + Math.cos(a) * r;
    const py = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function drawMacroPrimitive(ctx: CanvasRenderingContext2D, p: MacroPrimitive) {
  ctx.save();
  if (p.rot) {
    ctx.rotate((p.rot * Math.PI) / 180);
  }

  if (p.type === 'circle') {
    ctx.beginPath();
    ctx.arc(p.cx, p.cy, p.diameter / 2, 0, Math.PI * 2);
    ctx.fill();
  } else if (p.type === 'center-rect') {
    ctx.fillRect(p.cx - p.width / 2, p.cy - p.height / 2, p.width, p.height);
  } else if (p.type === 'vector-line') {
    const dx = p.x2 - p.x1;
    const dy = p.y2 - p.y1;
    const len = Math.hypot(dx, dy);
    if (len > 1e-6) {
      const ang = Math.atan2(dy, dx);
      ctx.translate(p.x1, p.y1);
      ctx.rotate(ang);
      ctx.fillRect(0, -p.width / 2, len, p.width);
    }
  } else if (p.type === 'outline') {
    if (p.points.length >= 3) {
      ctx.beginPath();
      ctx.moveTo(p.points[0].x, p.points[0].y);
      for (let i = 1; i < p.points.length; i++) {
        ctx.lineTo(p.points[i].x, p.points[i].y);
      }
      ctx.closePath();
      ctx.fill();
    }
  } else if (p.type === 'polygon') {
    ctx.beginPath();
    drawRegularPolygonPath(ctx, p.cx, p.cy, p.diameter, p.vertices, 0);
    ctx.fill();
  } else if (p.type === 'thermal') {
    const rOut = p.outerDiameter / 2;
    const rIn = p.innerDiameter / 2;
    const halfGap = p.gap / 2;
    if (rOut > rIn && rOut > halfGap) {
      const aOut = Math.asin(Math.min(0.99, halfGap / rOut));
      const aIn = Math.asin(Math.min(0.99, halfGap / Math.max(rIn, halfGap + 1e-4)));
      for (let q = 0; q < 4; q++) {
        const base = (q * Math.PI) / 2;
        ctx.beginPath();
        ctx.arc(p.cx, p.cy, rOut, base + aOut, base + Math.PI / 2 - aOut, false);
        ctx.arc(p.cx, p.cy, rIn, base + Math.PI / 2 - aIn, base + aIn, true);
        ctx.closePath();
        ctx.fill();
      }
    }
  }

  ctx.restore();
}

function drawFlashAperture(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  aperture: GerberAperture,
  transform: { mirror: 'N' | 'X' | 'Y' | 'XY'; rotation: number; scale: number },
  polarity: 'dark' | 'clear',
  minStrokeMm: number
) {
  ctx.save();
  ctx.translate(x, y);
  if (transform.rotation) {
    ctx.rotate((transform.rotation * Math.PI) / 180);
  }
  const sx = (transform.mirror === 'X' || transform.mirror === 'XY' ? -1 : 1) * transform.scale;
  const sy = (transform.mirror === 'Y' || transform.mirror === 'XY' ? -1 : 1) * transform.scale;
  if (sx !== 1 || sy !== 1) {
    ctx.scale(sx, sy);
  }

  const withHole = (drawOuter: () => void, holeDiameter?: number) => {
    ctx.beginPath();
    drawOuter();
    if (holeDiameter && holeDiameter > 0) {
      const hr = holeDiameter / 2;
      ctx.moveTo(hr, 0);
      ctx.arc(0, 0, hr, 0, Math.PI * 2, true);
      ctx.fill('evenodd');
    } else {
      ctx.fill();
    }
  };

  switch (aperture.kind) {
    case 'circle': {
      const r = Math.max(aperture.diameter / 2, minStrokeMm / 2);
      withHole(() => ctx.arc(0, 0, r, 0, Math.PI * 2), aperture.holeDiameter);
      break;
    }
    case 'rect': {
      const w = Math.max(aperture.width, minStrokeMm);
      const h = Math.max(aperture.height, minStrokeMm);
      withHole(() => ctx.rect(-w / 2, -h / 2, w, h), aperture.holeDiameter);
      break;
    }
    case 'obround': {
      const w = Math.max(aperture.width, minStrokeMm);
      const h = Math.max(aperture.height, minStrokeMm);
      withHole(() => drawObroundPath(ctx, w, h), aperture.holeDiameter);
      break;
    }
    case 'polygon': {
      withHole(
        () =>
          drawRegularPolygonPath(
            ctx,
            0,
            0,
            Math.max(aperture.outerDiameter, minStrokeMm),
            aperture.vertices,
            aperture.rotation
          ),
        aperture.holeDiameter
      );
      break;
    }
    case 'macro': {
      for (const p of aperture.primitives) {
        if (p.type === 'thermal') {
          ctx.globalCompositeOperation = polarity === 'dark' ? 'source-over' : 'destination-out';
          drawMacroPrimitive(ctx, p);
        } else {
          const isAdditive = p.exposure ? polarity === 'dark' : polarity === 'clear';
          ctx.globalCompositeOperation = isAdditive ? 'source-over' : 'destination-out';
          drawMacroPrimitive(ctx, p);
        }
      }
      break;
    }
  }

  ctx.restore();
}

function getStrokeWidth(aperture: GerberAperture, minStrokeMm: number): number {
  switch (aperture.kind) {
    case 'circle':
      return Math.max(aperture.diameter, minStrokeMm);
    case 'rect':
    case 'obround':
      return Math.max(Math.min(aperture.width, aperture.height), minStrokeMm);
    case 'polygon':
      return Math.max(aperture.outerDiameter, minStrokeMm);
    case 'macro':
      return Math.max(0.15, minStrokeMm);
  }
}

function drawGerberOp(
  ctx: CanvasRenderingContext2D,
  op: GerberDrawOp,
  minStrokeMm: number
) {
  ctx.globalCompositeOperation = op.polarity === 'dark' ? 'source-over' : 'destination-out';

  if (op.kind === 'line') {
    if (op.aperture.kind === 'rect') {
      // 矩形孔径沿轴向或任意方向扫描
      const hw = op.aperture.width / 2;
      const hh = op.aperture.height / 2;
      if (Math.abs(op.x1 - op.x2) < 1e-5) {
        const yMin = Math.min(op.y1, op.y2) - hh;
        const yMax = Math.max(op.y1, op.y2) + hh;
        ctx.fillRect(op.x1 - hw, yMin, op.aperture.width, yMax - yMin);
        return;
      }
      if (Math.abs(op.y1 - op.y2) < 1e-5) {
        const xMin = Math.min(op.x1, op.x2) - hw;
        const xMax = Math.max(op.x1, op.x2) + hw;
        ctx.fillRect(xMin, op.y1 - hh, xMax - xMin, op.aperture.height);
        return;
      }
    }

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = getStrokeWidth(op.aperture, minStrokeMm);
    ctx.beginPath();
    ctx.moveTo(op.x1, op.y1);
    ctx.lineTo(op.x2, op.y2);
    ctx.stroke();
  } else if (op.kind === 'arc') {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = getStrokeWidth(op.aperture, minStrokeMm);
    ctx.beginPath();
    // 在 scale(sx, -sy) 的 Y-up 坐标系中，anticlockwise = !ccw 恰好对应 Gerber G03(CCW) / G02(CW)
    ctx.arc(op.cx, op.cy, op.radius, op.startAngle, op.endAngle, !op.ccw);
    ctx.stroke();
  } else if (op.kind === 'flash') {
    drawFlashAperture(ctx, op.x, op.y, op.aperture, op.transform, op.polarity, minStrokeMm);
  } else if (op.kind === 'region') {
    ctx.beginPath();
    for (const contour of op.contours) {
      if (contour.length === 0) continue;
      ctx.moveTo(contour[0].x1, contour[0].y1);
      for (const seg of contour) {
        if (seg.kind === 'line') {
          ctx.lineTo(seg.x2, seg.y2);
        } else {
          ctx.arc(seg.cx, seg.cy, seg.radius, seg.startAngle, seg.endAngle, !seg.ccw);
        }
      }
      ctx.closePath();
    }
    ctx.fill('nonzero');
  }
}

function rasterizeGerberLayer(
  layer: ParsedGerberLayer,
  bounds: GerberBounds2D,
  cw: number,
  ch: number,
  minPixelWidth = 1.0
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d')!;

  const width = Math.max(bounds.maxX - bounds.minX, 1e-3);
  const height = Math.max(bounds.maxY - bounds.minY, 1e-3);
  const scaleX = cw / width;
  const scaleY = ch / height;
  const minStrokeMm = minPixelWidth / Math.min(scaleX, scaleY);

  ctx.save();
  ctx.translate(0, ch);
  ctx.scale(scaleX, -scaleY);
  ctx.translate(-bounds.minX, -bounds.minY);
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#ffffff';

  for (const op of layer.ops) {
    drawGerberOp(ctx, op, minStrokeMm);
  }

  ctx.restore();
  return canvas;
}

function createTintedCanvas(maskCanvas: HTMLCanvasElement, colorHex: string): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = maskCanvas.width;
  out.height = maskCanvas.height;
  const ctx = out.getContext('2d')!;
  ctx.drawImage(maskCanvas, 0, 0);
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = colorHex;
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.globalCompositeOperation = 'source-over';
  return out;
}

function intersectMasks(
  a: HTMLCanvasElement,
  b: HTMLCanvasElement,
  fillHex: string
): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = a.width;
  out.height = a.height;
  const ctx = out.getContext('2d')!;
  ctx.drawImage(a, 0, 0);
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(b, 0, 0);
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = fillHex;
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.globalCompositeOperation = 'source-over';
  return out;
}

function compositeGerberFaceTexture(
  board: GerberBoardData,
  side: 'TOP' | 'BOTTOM',
  appearance: PcbAppearance
): THREE.CanvasTexture {
  const theme = resolvePcbTheme(appearance);

  // 自适应高清纹理分辨率：长边最高 3072px，保证丝印文字和 0402 焊盘锐利清晰
  const maxDim = Math.max(board.width, board.height, 1);
  const pxPerMm = Math.min(52, Math.max(18, 2560 / maxDim));
  const cw = Math.min(3072, Math.max(512, Math.round(board.width * pxPerMm)));
  const ch = Math.min(3072, Math.max(512, Math.round(board.height * pxPerMm)));

  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d')!;

  // 1. 阻焊底色（覆盖在 FR4 基材上）
  ctx.fillStyle = theme.substrateHex;
  ctx.fillRect(0, 0, cw, ch);

  const copperLayer = side === 'TOP' ? board.topCopper : board.bottomCopper;
  const maskLayer = side === 'TOP' ? board.topMask : board.bottomMask;
  const silkLayer = side === 'TOP' ? board.topSilk : board.bottomSilk;

  const copperMask = copperLayer ? rasterizeGerberLayer(copperLayer, board.bounds, cw, ch, 1.0) : null;
  const solderMask = maskLayer ? rasterizeGerberLayer(maskLayer, board.bounds, cw, ch, 1.0) : null;

  // 2. 阻焊层下的铜皮走线与覆铜（略亮一档，真实还原板面走线质感）
  if (appearance.showCopper && copperMask) {
    const tintedCopper = createTintedCanvas(copperMask, theme.copperUnderMaskHex);
    ctx.drawImage(tintedCopper, 0, 0);
  }

  // 3. 阻焊开窗露出的沉金 / 喷锡焊盘 (Copper ∩ SolderMaskOpening)
  let exposedPadsMask: HTMLCanvasElement | null = null;
  if (appearance.showPads) {
    if (copperMask && solderMask) {
      // 无铜阻焊开窗（微弱裸 FR4 底色）
      const bareFr4 = createTintedCanvas(solderMask, theme.fr4BareHex);
      ctx.save();
      ctx.globalAlpha = 0.28;
      ctx.drawImage(bareFr4, 0, 0);
      ctx.restore();

      const exposedPads = intersectMasks(copperMask, solderMask, theme.padHex);
      ctx.drawImage(exposedPads, 0, 0);
      exposedPadsMask = exposedPads;
    } else if (solderMask) {
      const fallbackPads = createTintedCanvas(solderMask, theme.padHex);
      ctx.drawImage(fallbackPads, 0, 0);
      exposedPadsMask = fallbackPads;
    } else if (copperMask) {
      const fallbackCopper = createTintedCanvas(copperMask, theme.padHex);
      ctx.drawImage(fallbackCopper, 0, 0);
      exposedPadsMask = fallbackCopper;
    }
  }

  // 4. 丝印层（自动避开开窗金属焊盘，与真实 PCB 制板工艺一致）
  if (appearance.showSilkscreen && silkLayer) {
    const silkMask = rasterizeGerberLayer(silkLayer, board.bounds, cw, ch, 1.35);
    const tintedSilk = createTintedCanvas(silkMask, theme.silkscreenHex);
    if (exposedPadsMask) {
      const sctx = tintedSilk.getContext('2d')!;
      sctx.globalCompositeOperation = 'destination-out';
      sctx.drawImage(exposedPadsMask, 0, 0);
      sctx.globalCompositeOperation = 'source-over';
    }
    ctx.drawImage(tintedSilk, 0, 0);
  }

  // 5. 钻孔层（PTH 金属化孔与 NPTH 安装孔/槽孔）
  if (appearance.showDrills && board.drills.length > 0) {
    const scaleX = cw / board.width;
    const scaleY = ch / board.height;

    ctx.save();
    ctx.translate(0, ch);
    ctx.scale(scaleX, -scaleY);
    ctx.translate(-board.bounds.minX, -board.bounds.minY);

    for (const d of board.drills) {
      if (d.kind === 'hole') {
        if (d.pth && appearance.showPads) {
          ctx.fillStyle = theme.viaRingHex;
          ctx.beginPath();
          ctx.arc(d.x, d.y, d.diameter / 2 + 0.05, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = theme.drillHoleHex;
        ctx.beginPath();
        ctx.arc(d.x, d.y, Math.max(d.diameter / 2, 0.08), 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.lineCap = 'round';
        if (d.pth && appearance.showPads) {
          ctx.strokeStyle = theme.viaRingHex;
          ctx.lineWidth = d.diameter + 0.1;
          ctx.beginPath();
          ctx.moveTo(d.x1, d.y1);
          ctx.lineTo(d.x2, d.y2);
          ctx.stroke();
        }
        ctx.strokeStyle = theme.drillHoleHex;
        ctx.lineWidth = Math.max(d.diameter, 0.16);
        ctx.beginPath();
        ctx.moveTo(d.x1, d.y1);
        ctx.lineTo(d.x2, d.y2);
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

// ============================= 3D PCB 实体几何构建 =============================

function pointInPolygon(pt: Point2D, poly: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function simplifyPolygon(pts: Point2D[], minSeg = 0.02): Point2D[] {
  const out: Point2D[] = [];
  for (const p of pts) {
    if (out.length === 0 || Math.hypot(p.x - out[out.length - 1].x, p.y - out[out.length - 1].y) >= minSeg) {
      out.push(p);
    }
  }
  if (out.length > 2 && Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) < minSeg) {
    out.pop();
  }
  return out;
}

function buildBoardShape(board: GerberBoardData, punchLargeNpthHoles: boolean): THREE.Shape {
  const cx = board.center.x;
  const cy = board.center.y;

  const shape = new THREE.Shape();
  const outer = simplifyPolygon(board.outline.outer);
  if (outer.length >= 3) {
    shape.moveTo(outer[0].x - cx, outer[0].y - cy);
    for (let i = 1; i < outer.length; i++) {
      shape.lineTo(outer[i].x - cx, outer[i].y - cy);
    }
    shape.closePath();
  } else {
    const hw = board.width / 2;
    const hh = board.height / 2;
    shape.moveTo(-hw, -hh);
    shape.lineTo(hw, -hh);
    shape.lineTo(hw, hh);
    shape.lineTo(-hw, hh);
    shape.closePath();
  }

  // 板内铣槽/开窗作为真实 3D 镂空
  for (const rawCutout of board.outline.cutouts) {
    const cutout = simplifyPolygon(rawCutout);
    if (cutout.length < 3) continue;
    const hole = new THREE.Path();
    hole.moveTo(cutout[0].x - cx, cutout[0].y - cy);
    for (let i = 1; i < cutout.length; i++) {
      hole.lineTo(cutout[i].x - cx, cutout[i].y - cy);
    }
    hole.closePath();
    shape.holes.push(hole);
  }

  // 较大的非金属化安装孔 (>= 1.6mm) 直接在 3D 板上真实打穿（避免重叠孔破坏三角剖分）
  if (punchLargeNpthHoles) {
    const punched: Array<{ x: number; y: number; r: number }> = [];
    for (const d of board.drills) {
      if (d.kind === 'hole' && !d.pth && d.diameter >= 1.6) {
        const r = d.diameter / 2;
        const overlapsExisting = punched.some(
          (p) => Math.hypot(p.x - d.x, p.y - d.y) < p.r + r + 0.15
        );
        if (
          !overlapsExisting &&
          d.x - r > board.bounds.minX + 0.3 &&
          d.x + r < board.bounds.maxX - 0.3 &&
          d.y - r > board.bounds.minY + 0.3 &&
          d.y + r < board.bounds.maxY - 0.3 &&
          pointInPolygon({ x: d.x, y: d.y }, outer)
        ) {
          const hole = new THREE.Path();
          hole.absarc(d.x - cx, d.y - cy, r, 0, Math.PI * 2, true);
          shape.holes.push(hole);
          punched.push({ x: d.x, y: d.y, r });
        }
      }
    }
  }

  return shape;
}

function assignPlanarUVs(geometry: THREE.BufferGeometry, width: number, height: number) {
  const pos = geometry.getAttribute('position');
  const uvs = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    uvs[i * 2] = (x + width / 2) / width;
    uvs[i * 2 + 1] = (y + height / 2) / height;
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
}

function flipGeometryToNegativeZ(geometry: THREE.BufferGeometry) {
  const index = geometry.getIndex();
  if (index) {
    const arr = index.array;
    for (let i = 0; i < arr.length; i += 3) {
      const tmp = arr[i + 1];
      arr[i + 1] = arr[i + 2];
      arr[i + 2] = tmp;
    }
    index.needsUpdate = true;
  }
  const normal = geometry.getAttribute('normal');
  if (normal) {
    for (let i = 0; i < normal.count; i++) {
      normal.setXYZ(i, 0, 0, -1);
    }
    normal.needsUpdate = true;
  }
}

/**
 * 将解析好的 GerberBoardData 渲染为真实 3D 挤出板体 + 双面高清丝印/焊盘/走线 PBR 贴图
 */
export function buildGerber3DModel(
  board: GerberBoardData,
  appearance: PcbAppearance,
  boardThickness = 1.6
): LoadedModelHandle {
  const group = new THREE.Group();
  group.name = 'gerber-pcb-board';

  const theme = resolvePcbTheme(appearance);
  const topTex = compositeGerberFaceTexture(board, 'TOP', appearance);
  const bottomTex = compositeGerberFaceTexture(board, 'BOTTOM', appearance);

  const shape = buildBoardShape(board, appearance.showDrills);
  const coreThickness = Math.max(0.2, boardThickness - 0.04);

  // 1. FR4 挤出基板主体（带真实板框、切槽与大型安装孔）
  const edgeGeo = new THREE.ExtrudeGeometry(shape, {
    depth: coreThickness,
    bevelEnabled: false,
    curveSegments: 24,
  });
  edgeGeo.translate(0, 0, -coreThickness / 2);
  const edgeMat = new THREE.MeshStandardMaterial({
    color: theme.edgeHex,
    roughness: 0.72,
    metalness: 0.06,
  });
  const coreMesh = new THREE.Mesh(edgeGeo, edgeMat);
  coreMesh.name = 'gerber-pcb-core';
  group.add(coreMesh);

  // 2. 顶面高清 Gerber 合成贴图 (+Z)
  const topGeo = new THREE.ShapeGeometry(shape, 24);
  assignPlanarUVs(topGeo, board.width, board.height);
  topGeo.translate(0, 0, boardThickness / 2);
  const topMat = new THREE.MeshStandardMaterial({
    map: topTex,
    roughness: theme.roughness,
    metalness: 0.14,
  });
  const topMesh = new THREE.Mesh(topGeo, topMat);
  topMesh.name = 'gerber-pcb-top';
  group.add(topMesh);

  // 3. 底面高清 Gerber 合成贴图 (-Z，翻转法向与三角绕序，保证与世界坐标 1:1 对齐且丝印正向可读)
  const bottomGeo = new THREE.ShapeGeometry(shape, 24);
  assignPlanarUVs(bottomGeo, board.width, board.height);
  flipGeometryToNegativeZ(bottomGeo);
  bottomGeo.translate(0, 0, -boardThickness / 2);
  const bottomMat = new THREE.MeshStandardMaterial({
    map: bottomTex,
    roughness: theme.roughness,
    metalness: 0.14,
  });
  const bottomMesh = new THREE.Mesh(bottomGeo, bottomMat);
  bottomMesh.name = 'gerber-pcb-bottom';
  group.add(bottomMesh);

  return {
    group,
    dispose: () => {
      disposeObject3D(group);
    },
  };
}
