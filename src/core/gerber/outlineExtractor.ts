import type { GerberBounds2D, ParsedGerberLayer } from './gerberParser';

export interface Point2D {
  x: number;
  y: number;
}

export interface ExtractedBoardOutline {
  outer: Point2D[];
  cutouts: Point2D[][];
  bounds: GerberBounds2D;
}

interface PolySegment {
  points: Point2D[];
}

function sampleArcPoints(
  cx: number,
  cy: number,
  radius: number,
  startAngle: number,
  endAngle: number,
  ccw: boolean
): Point2D[] {
  let sweep = ccw ? endAngle - startAngle : startAngle - endAngle;
  while (sweep < -1e-6) sweep += Math.PI * 2;
  if (sweep < 1e-5) sweep = Math.PI * 2;

  const steps = Math.max(6, Math.min(96, Math.ceil((sweep / (Math.PI * 2)) * 64)));
  const pts: Point2D[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = startAngle + (ccw ? 1 : -1) * ((sweep * i) / steps);
    pts.push({
      x: cx + Math.cos(a) * radius,
      y: cy + Math.sin(a) * radius,
    });
  }
  return pts;
}

function polygonSignedArea(pts: Point2D[]): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area += a.x * b.y - b.x * a.y;
  }
  return area / 2;
}

function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function boundsOfPoints(pts: Point2D[]): GerberBounds2D {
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
  return { minX, maxX, minY, maxY };
}

function rectLoop(b: GerberBounds2D): Point2D[] {
  return [
    { x: b.minX, y: b.minY },
    { x: b.maxX, y: b.minY },
    { x: b.maxX, y: b.maxY },
    { x: b.minX, y: b.maxY },
  ];
}

/**
 * 从 BoardOutline (GKO / Edge_Cuts) 图层中链式拼接闭合外框与内切槽；
 * 若 GKO 缺失或线段未闭合，则自动安全回退至整板外包矩形。
 */
export function extractBoardOutline(
  outlineLayer: ParsedGerberLayer | null,
  fallbackBounds: GerberBounds2D
): ExtractedBoardOutline {
  if (!outlineLayer || outlineLayer.ops.length === 0) {
    return {
      outer: rectLoop(fallbackBounds),
      cutouts: [],
      bounds: fallbackBounds,
    };
  }

  const segments: PolySegment[] = [];
  const closedLoops: Point2D[][] = [];

  for (const op of outlineLayer.ops) {
    if (op.polarity === 'clear') continue;
    if (op.kind === 'line') {
      if (Math.hypot(op.x2 - op.x1, op.y2 - op.y1) > 1e-4) {
        segments.push({
          points: [
            { x: op.x1, y: op.y1 },
            { x: op.x2, y: op.y2 },
          ],
        });
      }
    } else if (op.kind === 'arc') {
      const pts = sampleArcPoints(
        op.cx,
        op.cy,
        op.radius,
        op.startAngle,
        op.endAngle,
        op.ccw
      );
      if (pts.length >= 3 && dist(pts[0], pts[pts.length - 1]) < 0.05) {
        closedLoops.push(pts.slice(0, -1));
      } else if (pts.length >= 2) {
        segments.push({ points: pts });
      }
    } else if (op.kind === 'region') {
      for (const contour of op.contours) {
        const pts: Point2D[] = [];
        for (const seg of contour) {
          if (seg.kind === 'line') {
            if (pts.length === 0) pts.push({ x: seg.x1, y: seg.y1 });
            pts.push({ x: seg.x2, y: seg.y2 });
          } else {
            const arcPts = sampleArcPoints(
              seg.cx,
              seg.cy,
              seg.radius,
              seg.startAngle,
              seg.endAngle,
              seg.ccw
            );
            pts.push(...(pts.length > 0 ? arcPts.slice(1) : arcPts));
          }
        }
        if (pts.length >= 3) {
          closedLoops.push(pts);
        }
      }
    }
  }

  // 贪心端点链式拼接未闭合线段为闭合环
  const used = new Array<boolean>(segments.length).fill(false);
  const TOL = 0.08; // 0.08mm 端点容差，兼容浮点取整

  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const chain: Point2D[] = [...segments[i].points];

    let extended = true;
    while (extended) {
      extended = false;
      const tail = chain[chain.length - 1];
      const head = chain[0];
      if (chain.length >= 3 && dist(head, tail) <= TOL) {
        break;
      }

      let bestIdx = -1;
      let bestReverse = false;
      let bestDist = TOL;

      for (let j = 0; j < segments.length; j++) {
        if (used[j]) continue;
        const pts = segments[j].points;
        const dStart = dist(tail, pts[0]);
        const dEnd = dist(tail, pts[pts.length - 1]);
        if (dStart <= bestDist) {
          bestDist = dStart;
          bestIdx = j;
          bestReverse = false;
        }
        if (dEnd <= bestDist) {
          bestDist = dEnd;
          bestIdx = j;
          bestReverse = true;
        }
      }

      if (bestIdx !== -1) {
        used[bestIdx] = true;
        const nextPts = bestReverse
          ? [...segments[bestIdx].points].reverse()
          : segments[bestIdx].points;
        chain.push(...nextPts.slice(1));
        extended = true;
      }
    }

    if (chain.length >= 3 && dist(chain[0], chain[chain.length - 1]) <= 0.25) {
      if (dist(chain[0], chain[chain.length - 1]) < 1e-3) {
        chain.pop();
      }
      if (chain.length >= 3 && Math.abs(polygonSignedArea(chain)) > 1.0) {
        closedLoops.push(chain);
      }
    }
  }

  if (closedLoops.length === 0) {
    const b = outlineLayer.bounds ?? fallbackBounds;
    return {
      outer: rectLoop(b),
      cutouts: [],
      bounds: b,
    };
  }

  // 按面积降序，面积最大的为外框，其余落在外框内部的小环为板内铣槽/开窗
  closedLoops.sort((a, b) => Math.abs(polygonSignedArea(b)) - Math.abs(polygonSignedArea(a)));

  const outer = closedLoops[0];
  const outerBounds = boundsOfPoints(outer);
  const cutouts: Point2D[][] = [];

  for (let i = 1; i < closedLoops.length; i++) {
    const loop = closedLoops[i];
    const lb = boundsOfPoints(loop);
    if (
      lb.minX >= outerBounds.minX - 0.5 &&
      lb.maxX <= outerBounds.maxX + 0.5 &&
      lb.minY >= outerBounds.minY - 0.5 &&
      lb.maxY <= outerBounds.maxY + 0.5
    ) {
      cutouts.push(loop);
    }
  }

  return {
    outer,
    cutouts,
    bounds: outerBounds,
  };
}
