import type {
  AlignmentTransform,
  BoardLayer,
  ComponentEntity,
  ComponentPadShape,
  PadGeometry2D,
} from '../../types/pcb';
import type { DrillFeature } from './drillParser';
import type { GerberDrawOp, ParsedGerberLayer } from './gerberParser';
import type { GerberBoardData } from './gerberRenderer';

interface ExtractedRawPad {
  id: number;
  layer: BoardLayer;
  gx: number; // Gerber mm X
  gy: number; // Gerber mm Y
  halfW: number;
  halfH: number;
  isThroughHole: boolean;
  geometry: PadGeometry2D;
}

function sampleArcSegment(
  cx: number,
  cy: number,
  radius: number,
  startAngle: number,
  endAngle: number,
  ccw: boolean
): Array<{ x: number; y: number }> {
  let sweep = ccw ? endAngle - startAngle : startAngle - endAngle;
  while (sweep < -1e-6) sweep += Math.PI * 2;
  if (sweep < 1e-5) sweep = Math.PI * 2;
  const steps = Math.max(4, Math.min(24, Math.ceil((sweep / (Math.PI * 2)) * 20)));
  const pts: Array<{ x: number; y: number }> = [];
  for (let i = 1; i <= steps; i++) {
    const a = startAngle + (ccw ? 1 : -1) * ((sweep * i) / steps);
    pts.push({ x: cx + Math.cos(a) * radius, y: cy + Math.sin(a) * radius });
  }
  return pts;
}

function rotatePoint(x: number, y: number, deg: number): { x: number; y: number } {
  if (!deg) return { x, y };
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return { x: x * c - y * s, y: x * s + y * c };
}

function extractPadFromOp(
  op: GerberDrawOp,
  layer: BoardLayer,
  id: number
): ExtractedRawPad | null {
  if (op.polarity === 'clear') return null;

  if (op.kind === 'flash') {
    const { x, y, aperture, transform } = op;
    const scale = transform.scale || 1;
    const rot = transform.rotation || 0;

    if (aperture.kind === 'circle') {
      const d = aperture.diameter * scale;
      if (d < 0.12 || d > 18) return null;
      return {
        id,
        layer,
        gx: x,
        gy: y,
        halfW: d / 2,
        halfH: d / 2,
        isThroughHole: Boolean(aperture.holeDiameter && aperture.holeDiameter > 0),
        geometry: {
          kind: 'circle',
          x,
          y,
          diameter: d,
          holeDiameter: aperture.holeDiameter ? aperture.holeDiameter * scale : undefined,
        },
      };
    }

    if (aperture.kind === 'rect') {
      const w = aperture.width * scale;
      const h = aperture.height * scale;
      if (w < 0.12 || h < 0.12 || (w > 18 && h > 18)) return null;
      const rad = (rot * Math.PI) / 180;
      const halfW = (Math.abs(w * Math.cos(rad)) + Math.abs(h * Math.sin(rad))) / 2;
      const halfH = (Math.abs(w * Math.sin(rad)) + Math.abs(h * Math.cos(rad))) / 2;
      return {
        id,
        layer,
        gx: x,
        gy: y,
        halfW,
        halfH,
        isThroughHole: Boolean(aperture.holeDiameter && aperture.holeDiameter > 0),
        geometry: {
          kind: 'rect',
          x,
          y,
          width: w,
          height: h,
          rotation: rot,
          holeDiameter: aperture.holeDiameter ? aperture.holeDiameter * scale : undefined,
        },
      };
    }

    if (aperture.kind === 'obround') {
      const w = aperture.width * scale;
      const h = aperture.height * scale;
      if (w < 0.12 || h < 0.12 || (w > 18 && h > 18)) return null;
      const rad = (rot * Math.PI) / 180;
      const halfW = (Math.abs(w * Math.cos(rad)) + Math.abs(h * Math.sin(rad))) / 2;
      const halfH = (Math.abs(w * Math.sin(rad)) + Math.abs(h * Math.cos(rad))) / 2;
      return {
        id,
        layer,
        gx: x,
        gy: y,
        halfW,
        halfH,
        isThroughHole: Boolean(aperture.holeDiameter && aperture.holeDiameter > 0),
        geometry: {
          kind: 'obround',
          x,
          y,
          width: w,
          height: h,
          rotation: rot,
          holeDiameter: aperture.holeDiameter ? aperture.holeDiameter * scale : undefined,
        },
      };
    }

    if (aperture.kind === 'polygon') {
      const d = aperture.outerDiameter * scale;
      if (d < 0.12 || d > 18) return null;
      const r = d / 2;
      const pts: Array<{ x: number; y: number }> = [];
      const baseAngle = ((aperture.rotation + rot) * Math.PI) / 180;
      for (let i = 0; i < aperture.vertices; i++) {
        const a = baseAngle + (i * Math.PI * 2) / aperture.vertices;
        pts.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
      }
      return {
        id,
        layer,
        gx: x,
        gy: y,
        halfW: r,
        halfH: r,
        isThroughHole: Boolean(aperture.holeDiameter && aperture.holeDiameter > 0),
        geometry: {
          kind: 'polygon',
          x,
          y,
          points: pts,
          holeDiameter: aperture.holeDiameter ? aperture.holeDiameter * scale : undefined,
        },
      };
    }

    if (aperture.kind === 'macro') {
      // 优先提取单一 outline 多边形或 center-rect，复杂组合宏取精确外包矩形/椭圆形
      const visiblePrims = aperture.primitives.filter(
        (p) => p.type === 'thermal' || p.exposure
      );
      if (visiblePrims.length === 0) return null;

      if (visiblePrims.length === 1) {
        const p = visiblePrims[0];
        if (p.type === 'circle') {
          const offset = rotatePoint(p.cx * scale, p.cy * scale, rot + p.rot);
          const d = p.diameter * scale;
          if (d < 0.12 || d > 18) return null;
          return {
            id,
            layer,
            gx: x + offset.x,
            gy: y + offset.y,
            halfW: d / 2,
            halfH: d / 2,
            isThroughHole: false,
            geometry: { kind: 'circle', x: x + offset.x, y: y + offset.y, diameter: d },
          };
        }
        if (p.type === 'center-rect') {
          const offset = rotatePoint(p.cx * scale, p.cy * scale, rot + p.rot);
          const w = p.width * scale;
          const h = p.height * scale;
          const totalRot = rot + p.rot;
          const rad = (totalRot * Math.PI) / 180;
          const halfW = (Math.abs(w * Math.cos(rad)) + Math.abs(h * Math.sin(rad))) / 2;
          const halfH = (Math.abs(w * Math.sin(rad)) + Math.abs(h * Math.cos(rad))) / 2;
          return {
            id,
            layer,
            gx: x + offset.x,
            gy: y + offset.y,
            halfW,
            halfH,
            isThroughHole: false,
            geometry: {
              kind: 'rect',
              x: x + offset.x,
              y: y + offset.y,
              width: w,
              height: h,
              rotation: totalRot,
            },
          };
        }
        if (p.type === 'outline' && p.points.length >= 3) {
          const pts = p.points.map((pt) => {
            const rp = rotatePoint(pt.x * scale, pt.y * scale, rot + p.rot);
            return { x: rp.x, y: rp.y };
          });
          let minX = Infinity;
          let maxX = -Infinity;
          let minY = Infinity;
          let maxY = -Infinity;
          for (const pt of pts) {
            if (pt.x < minX) minX = pt.x;
            if (pt.x > maxX) maxX = pt.x;
            if (pt.y < minY) minY = pt.y;
            if (pt.y > maxY) maxY = pt.y;
          }
          const cx = (minX + maxX) / 2;
          const cy = (minY + maxY) / 2;
          const halfW = (maxX - minX) / 2;
          const halfH = (maxY - minY) / 2;
          if (halfW > 10 && halfH > 10) return null;
          return {
            id,
            layer,
            gx: x + cx,
            gy: y + cy,
            halfW,
            halfH,
            isThroughHole: false,
            geometry: {
              kind: 'polygon',
              x: x + cx,
              y: y + cy,
              points: pts.map((pt) => ({ x: pt.x - cx, y: pt.y - cy })),
            },
          };
        }
      }

      // 组合宏（如 RoundRect = 矩形 + 四角圆）：计算所有子图元的外包框
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      const expand = (px: number, py: number, rx = 0, ry = 0) => {
        if (px - rx < minX) minX = px - rx;
        if (px + rx > maxX) maxX = px + rx;
        if (py - ry < minY) minY = py - ry;
        if (py + ry > maxY) maxY = py + ry;
      };

      for (const p of visiblePrims) {
        const totalRot = rot + p.rot;
        if (p.type === 'circle') {
          const rp = rotatePoint(p.cx * scale, p.cy * scale, totalRot);
          const r = (p.diameter * scale) / 2;
          expand(rp.x, rp.y, r, r);
        } else if (p.type === 'center-rect') {
          const corners = [
            [-p.width / 2, -p.height / 2],
            [p.width / 2, -p.height / 2],
            [p.width / 2, p.height / 2],
            [-p.width / 2, p.height / 2],
          ];
          for (const [dx, dy] of corners) {
            const rp = rotatePoint((p.cx + dx) * scale, (p.cy + dy) * scale, totalRot);
            expand(rp.x, rp.y);
          }
        } else if (p.type === 'outline') {
          for (const pt of p.points) {
            const rp = rotatePoint(pt.x * scale, pt.y * scale, totalRot);
            expand(rp.x, rp.y);
          }
        } else if (p.type === 'vector-line') {
          const r = (p.width * scale) / 2;
          const p1 = rotatePoint(p.x1 * scale, p.y1 * scale, totalRot);
          const p2 = rotatePoint(p.x2 * scale, p.y2 * scale, totalRot);
          expand(p1.x, p1.y, r, r);
          expand(p2.x, p2.y, r, r);
        } else if (p.type === 'polygon') {
          const rp = rotatePoint(p.cx * scale, p.cy * scale, totalRot);
          const r = (p.diameter * scale) / 2;
          expand(rp.x, rp.y, r, r);
        } else if (p.type === 'thermal') {
          const rp = rotatePoint(p.cx * scale, p.cy * scale, totalRot);
          const r = (p.outerDiameter * scale) / 2;
          expand(rp.x, rp.y, r, r);
        }
      }

      if (!Number.isFinite(minX)) return null;
      const w = maxX - minX;
      const h = maxY - minY;
      if (w < 0.12 || h < 0.12 || (w > 18 && h > 18)) return null;
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      const isRounded = visiblePrims.some((p) => p.type === 'circle');

      return {
        id,
        layer,
        gx: x + cx,
        gy: y + cy,
        halfW: w / 2,
        halfH: h / 2,
        isThroughHole: false,
        geometry: {
          kind: isRounded ? 'obround' : 'rect',
          x: x + cx,
          y: y + cy,
          width: w,
          height: h,
          rotation: 0,
        },
      };
    }
  }

  if (op.kind === 'region' && op.contours.length > 0) {
    // 嘉立创专业版经常把圆角矩形或旋转焊盘导出为单个 G36/G37 region
    const contour = op.contours[0];
    if (!contour || contour.length === 0) return null;
    const pts: Array<{ x: number; y: number }> = [{ x: contour[0].x1, y: contour[0].y1 }];
    for (const seg of contour) {
      if (seg.kind === 'line') {
        pts.push({ x: seg.x2, y: seg.y2 });
      } else {
        pts.push(
          ...sampleArcSegment(
            seg.cx,
            seg.cy,
            seg.radius,
            seg.startAngle,
            seg.endAngle,
            seg.ccw
          )
        );
      }
    }
    if (pts.length < 3) return null;

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const w = maxX - minX;
    const h = maxY - minY;
    // 过滤掉整板铺铜或大面积开窗，仅保留器件级焊盘尺寸
    if (w < 0.15 || h < 0.15 || w > 16 || h > 16) return null;

    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    return {
      id,
      layer,
      gx: cx,
      gy: cy,
      halfW: w / 2,
      halfH: h / 2,
      isThroughHole: false,
      geometry: {
        kind: 'polygon',
        x: cx,
        y: cy,
        points: pts.map((p) => ({ x: p.x - cx, y: p.y - cy })),
      },
    };
  }

  return null;
}

function extractSidePads(
  maskLayer: ParsedGerberLayer | null,
  copperLayer: ParsedGerberLayer | null,
  drills: DrillFeature[],
  layer: BoardLayer,
  startId: number
): ExtractedRawPad[] {
  const source = maskLayer ?? copperLayer;
  const pads: ExtractedRawPad[] = [];
  let nextId = startId;

  if (source) {
    for (const op of source.ops) {
      // 如果回退到铜皮层，只提取 flash 焊盘，避免把走线和铺铜当焊盘
      if (!maskLayer && op.kind !== 'flash') continue;
      const pad = extractPadFromOp(op, layer, nextId);
      if (pad) {
        pads.push(pad);
        nextId++;
      }
    }
  }

  // 将 PTH 金属化通孔关联到对应焊盘（生成真实带孔通孔环），若某插件孔不在阻焊层则补建焊盘环
  for (const d of drills) {
    if (!d.pth) continue;
    if (d.kind === 'hole') {
      let matched = false;
      for (const pad of pads) {
        const dist = Math.hypot(pad.gx - d.x, pad.gy - d.y);
        if (dist <= Math.max(0.18, Math.min(pad.halfW, pad.halfH) * 0.65)) {
          pad.isThroughHole = true;
          pad.geometry.holeDiameter = Math.max(pad.geometry.holeDiameter ?? 0, d.diameter);
          matched = true;
        }
      }
      // 孔径 >= 0.55mm 视为插件引脚孔（排除普通 0.3mm 过孔）
      if (!matched && d.diameter >= 0.55 && d.diameter <= 6.0) {
        const outerDia = d.diameter + 0.65;
        pads.push({
          id: nextId++,
          layer,
          gx: d.x,
          gy: d.y,
          halfW: outerDia / 2,
          halfH: outerDia / 2,
          isThroughHole: true,
          geometry: {
            kind: 'circle',
            x: d.x,
            y: d.y,
            diameter: outerDia,
            holeDiameter: d.diameter,
          },
        });
      }
    }
  }

  // 过滤极小的裸露过孔（非焊盘），减少杂点干扰
  return pads.filter((p) => {
    const maxDim = Math.max(p.halfW, p.halfH) * 2;
    if (p.isThroughHole && (p.geometry.holeDiameter ?? 0) <= 0.42 && maxDim <= 0.8) {
      return false;
    }
    return true;
  });
}

function gerberGeometryToCad(
  geo: PadGeometry2D,
  board: GerberBoardData,
  alignment: AlignmentTransform
): PadGeometry2D {
  const invScale = Math.abs(alignment.scale) > 1e-6 ? 1 / alignment.scale : 1;
  const toCadX = (gx: number) => (gx - board.center.x - alignment.offsetX) * invScale;
  const toCadY = (gy: number) => {
    const boardY = gy - board.center.y;
    const raw = (boardY - alignment.offsetY) * invScale;
    return alignment.flipY ? -raw : raw;
  };

  const cx = toCadX(geo.x);
  const cy = toCadY(geo.y);

  switch (geo.kind) {
    case 'circle':
      return {
        kind: 'circle',
        x: cx,
        y: cy,
        diameter: geo.diameter * invScale,
        holeDiameter: geo.holeDiameter ? geo.holeDiameter * invScale : undefined,
      };
    case 'rect':
      return {
        kind: 'rect',
        x: cx,
        y: cy,
        width: geo.width * invScale,
        height: geo.height * invScale,
        rotation: alignment.flipY ? -geo.rotation : geo.rotation,
        holeDiameter: geo.holeDiameter ? geo.holeDiameter * invScale : undefined,
      };
    case 'obround':
      return {
        kind: 'obround',
        x: cx,
        y: cy,
        width: geo.width * invScale,
        height: geo.height * invScale,
        rotation: alignment.flipY ? -geo.rotation : geo.rotation,
        holeDiameter: geo.holeDiameter ? geo.holeDiameter * invScale : undefined,
      };
    case 'polygon':
      return {
        kind: 'polygon',
        x: cx,
        y: cy,
        points: geo.points.map((pt) => ({
          x: pt.x * invScale,
          y: (alignment.flipY ? -pt.y : pt.y) * invScale,
        })),
        holeDiameter: geo.holeDiameter ? geo.holeDiameter * invScale : undefined,
      };
  }
}

/**
 * 从已解析的 Gerber 数据中提取所有真实开窗焊盘与金属化通孔，
 * 并通过旋转封装包络 + Voronoi 最近邻 + 直插排针网格聚类精确关联到每个元器件。
 */
export function assignGerberPadsToComponents(
  board: GerberBoardData,
  components: ComponentEntity[],
  alignment: AlignmentTransform
): ComponentEntity[] {
  if (components.length === 0) return components;

  const topPads = extractSidePads(board.topMask, board.topCopper, board.drills, 'TOP', 1);
  const bottomPads = extractSidePads(
    board.bottomMask,
    board.bottomCopper,
    board.drills,
    'BOTTOM',
    100000
  );

  // 将每个器件坐标投影到 Gerber 毫米坐标系
  const compGerberPos = components.map((c) => {
    const signedY = alignment.flipY ? -c.y : c.y;
    const gx = c.x * alignment.scale + alignment.offsetX + board.center.x;
    const gy = signedY * alignment.scale + alignment.offsetY + board.center.y;
    const isTestPoint = /^TP\d*/i.test(c.designator) || /TESTPOINT|TP[-_]/i.test(c.footprint);
    const isConnector =
      /^(J|P|CN|H|CON)\d*/i.test(c.designator) ||
      /HDR|HEADER|PIN|CONN|XH|PH|GH|SH|IDC|USB/i.test(c.footprint);
    const isMicOrModule =
      /^(M|MIC|MK|U|Y|L|SW)\d*/i.test(c.designator) || /MIC|MEMS|QFN|QFP|LGA|BGA/i.test(c.footprint);
    const margin = isTestPoint ? 0.55 : isConnector ? 1.8 : isMicOrModule ? 1.25 : 0.75;
    return {
      comp: c,
      gx,
      gy,
      isTestPoint,
      isConnector,
      halfW: Math.max(c.estimatedSize.w / 2, 0.55) + margin,
      halfH: Math.max(c.estimatedSize.h / 2, 0.45) + margin,
      rotRad: ((alignment.flipY ? -c.rotation : c.rotation) * Math.PI) / 180,
    };
  });

  const assignedByDesignator = new Map<string, ComponentPadShape[]>();
  const addPad = (designator: string, pad: ExtractedRawPad) => {
    let list = assignedByDesignator.get(designator);
    if (!list) {
      list = [];
      assignedByDesignator.set(designator, list);
    }
    list.push({
      layer: pad.layer,
      isThroughHole: pad.isThroughHole,
      geometry: gerberGeometryToCad(pad.geometry, board, alignment),
    });
  };

  const assignLayerPads = (layerPads: ExtractedRawPad[], side: BoardLayer) => {
    const assignedPadIds = new Set<number>();
    const padOwner = new Map<number, number>(); // padId -> compIdx

    // Pass 1: 旋转封装包络 + Voronoi 最近邻归属
    for (const pad of layerPads) {
      let bestIdx = -1;
      let bestScore = Infinity;

      for (let i = 0; i < compGerberPos.length; i++) {
        const info = compGerberPos[i];
        // 非通孔焊盘仅匹配同层器件；通孔焊盘允许跨层匹配接插件（双面均有焊盘环）
        if (info.comp.layer !== side && !(pad.isThroughHole && info.isConnector)) {
          continue;
        }

        const dx = pad.gx - info.gx;
        const dy = pad.gy - info.gy;
        const euclid = Math.hypot(dx, dy);

        // 旋转到器件局部坐标系
        const cos = Math.cos(-info.rotRad);
        const sin = Math.sin(-info.rotRad);
        const lx = Math.abs(dx * cos - dy * sin);
        const ly = Math.abs(dx * sin + dy * cos);

        // 也允许 90° 估算宽高互换容差（针对封装长宽方向与丝印不一致的情况）
        const normDirect = Math.max(lx / info.halfW, ly / info.halfH);
        const normSwapped = Math.max(lx / info.halfH, ly / info.halfW);
        const normD = info.isTestPoint ? euclid / Math.max(info.halfW, 0.9) : Math.min(normDirect, normSwapped * 1.12);

        if (normD > 1.08) continue;

        // 测试点精确中心重合给予强优先权，防止被旁边阻容抢走
        const centerBonus = info.isTestPoint && euclid < 0.45 ? 0.25 : 1.0;
        const score = (euclid * 0.65 + normD * 1.2) * centerBonus;

        if (score < bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }

      if (bestIdx !== -1) {
        assignedPadIds.add(pad.id);
        padOwner.set(pad.id, bestIdx);
      }
    }

    // Pass 2: 直插接插件/多针排针的同间距通孔网格洪泛聚类（如 J1 2x5 牛角座/排针）
    const thtPads = layerPads.filter((p) => p.isThroughHole);
    for (let i = 0; i < compGerberPos.length; i++) {
      const info = compGerberPos[i];
      if (!info.isConnector) continue;

      // 找到已归属该接插件的种子通孔，或距离中心 3.2mm 内最近的未归属通孔
      const queue: ExtractedRawPad[] = [];
      for (const p of thtPads) {
        if (padOwner.get(p.id) === i) {
          queue.push(p);
        }
      }
      if (queue.length === 0) {
        let seed: ExtractedRawPad | null = null;
        let bestSeedDist = 3.2;
        for (const p of thtPads) {
          if (assignedPadIds.has(p.id)) continue;
          const d = Math.hypot(p.gx - info.gx, p.gy - info.gy);
          if (d < bestSeedDist) {
            bestSeedDist = d;
            seed = p;
          }
        }
        if (seed) {
          assignedPadIds.add(seed.id);
          padOwner.set(seed.id, i);
          queue.push(seed);
        }
      }

      // BFS 吸收相邻 2.9mm 内的未归属通孔（覆盖 1.27 / 2.0 / 2.54mm 排针间距）
      while (queue.length > 0) {
        const cur = queue.shift()!;
        for (const candidate of thtPads) {
          if (assignedPadIds.has(candidate.id)) continue;
          const stepDist = Math.hypot(candidate.gx - cur.gx, candidate.gy - cur.gy);
          if (stepDist > 2.95) continue;

          // 确保该通孔不更靠近其他接插件
          const distToSelf = Math.hypot(candidate.gx - info.gx, candidate.gy - info.gy);
          if (distToSelf > 32) continue;
          let closerToOther = false;
          for (let j = 0; j < compGerberPos.length; j++) {
            if (j === i) continue;
            const other = compGerberPos[j];
            const distOther = Math.hypot(candidate.gx - other.gx, candidate.gy - other.gy);
            if (distOther < Math.min(1.4, distToSelf * 0.7)) {
              closerToOther = true;
              break;
            }
          }
          if (!closerToOther) {
            assignedPadIds.add(candidate.id);
            padOwner.set(candidate.id, i);
            queue.push(candidate);
          }
        }
      }
    }

    // 输出最终归属结果
    for (const pad of layerPads) {
      const ownerIdx = padOwner.get(pad.id);
      if (ownerIdx !== undefined) {
        addPad(compGerberPos[ownerIdx].comp.designator, pad);
      }
    }
  };

  assignLayerPads(topPads, 'TOP');
  assignLayerPads(bottomPads, 'BOTTOM');

  // 若 Gerber ZIP 内含嘉立创专业版 FlyingProbeTesting.json，直接按精确 PIN_NAME 归属焊盘（0 误匹配）
  const fpAssigned = new Map<string, ComponentPadShape[]>();
  if (board.flyingProbePins && board.flyingProbePins.length > 0) {
    const seenKey = new Set<string>();
    for (const pin of board.flyingProbePins) {
      const layersToEmit: BoardLayer[] = pin.isThroughHole ? ['TOP', 'BOTTOM'] : [pin.layer];
      for (const layer of layersToEmit) {
        const dedupKey = `${pin.designator}|${layer}|${pin.gx.toFixed(2)}|${pin.gy.toFixed(2)}`;
        if (seenKey.has(dedupKey)) continue;
        seenKey.add(dedupKey);

        // 对异形多边形焊盘（如麦克风声孔环 'P'），优先采用同坐标处 Gerber 阻焊层的真实多边形几何
        const sidePool = layer === 'TOP' ? topPads : bottomPads;
        let matchedGerberGeo: PadGeometry2D | null = null;
        if (pin.shape === 'P') {
          let bestD = 0.25;
          for (const gp of sidePool) {
            const d = Math.hypot(gp.gx - pin.gx, gp.gy - pin.gy);
            if (d < bestD) {
              bestD = d;
              matchedGerberGeo = gp.geometry;
            }
          }
        }

        const geo: PadGeometry2D =
          matchedGerberGeo ??
          (pin.shape === 'C'
            ? {
                kind: 'circle',
                x: pin.gx,
                y: pin.gy,
                diameter: Math.max(pin.sizeX, pin.sizeY),
                holeDiameter: pin.holeSize > 0.05 ? pin.holeSize : undefined,
              }
            : pin.shape === 'O'
            ? {
                kind: 'obround',
                x: pin.gx,
                y: pin.gy,
                width: pin.sizeX,
                height: pin.sizeY,
                rotation: pin.angle,
                holeDiameter: pin.holeSize > 0.05 ? pin.holeSize : undefined,
              }
            : {
                kind: 'rect',
                x: pin.gx,
                y: pin.gy,
                width: pin.sizeX,
                height: pin.sizeY,
                rotation: pin.angle,
                holeDiameter: pin.holeSize > 0.05 ? pin.holeSize : undefined,
              });

        let list = fpAssigned.get(pin.designator);
        if (!list) {
          list = [];
          fpAssigned.set(pin.designator, list);
        }
        list.push({
          layer,
          isThroughHole: pin.isThroughHole,
          geometry: gerberGeometryToCad(geo, board, alignment),
        });
      }
    }
  }

  return components.map((comp) => {
    const exactFp = fpAssigned.get(comp.designator);
    return {
      ...comp,
      pads:
        exactFp && exactFp.length > 0
          ? exactFp
          : assignedByDesignator.get(comp.designator) ?? [],
    };
  });
}
