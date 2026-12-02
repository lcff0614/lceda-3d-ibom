import Papa from 'papaparse';
import type { BoardLayer, CplRawRecord } from '../../types/pcb';
import { normalizeHeader } from './bomParser';

const DESIGNATOR_HEADERS = ['designator', '位号', 'ref', 'reference', 'refdes', 'name', '元件位号'];
const X_HEADERS = ['mid x', 'center-x(mm)', 'center-x(mil)', 'center-x', 'posx', 'pos x', '中心x', 'x'];
const Y_HEADERS = ['mid y', 'center-y(mm)', 'center-y(mil)', 'center-y', 'posy', 'pos y', '中心y', 'y'];
const ROT_HEADERS = ['rotation', 'rot', '旋转', '角度', 'angle'];
const LAYER_HEADERS = ['layer', 'side', '层', '贴片面', 'tb', '面'];
const COMMENT_HEADERS = ['val', 'value', 'comment', '器件值', '值'];
const FOOTPRINT_HEADERS = ['package', 'footprint', '封装'];

function findCol(headers: string[], candidates: string[]): number {
  const norm = headers.map(normalizeHeader);
  for (const c of candidates) {
    const idx = norm.indexOf(c);
    if (idx !== -1) return idx;
  }
  for (const c of candidates) {
    const idx = norm.findIndex((h) => h.includes(c));
    if (idx !== -1) return idx;
  }
  return -1;
}

/**
 * 解析坐标数值并统一转换为 mm
 * 支持 "12.34mm", "500mil", "0.5in", "-18.2", 以及表头指定单位 (mil)/(inch)
 */
export function parseCoordinateToMm(raw: string, headerUnit: 'mm' | 'mil' | 'in' = 'mm'): number {
  const s = (raw ?? '').trim().toLowerCase();
  if (!s) return NaN;

  let unit: 'mm' | 'mil' | 'in' = headerUnit;
  if (s.endsWith('mil')) {
    unit = 'mil';
  } else if (s.endsWith('mm')) {
    unit = 'mm';
  } else if (s.endsWith('in') || s.endsWith('inch')) {
    unit = 'in';
  }

  const numMatch = s.match(/[-+]?\d*\.?\d+(?:e[-+]?\d+)?/i);
  if (!numMatch) return NaN;
  const val = Number.parseFloat(numMatch[0]);
  if (!Number.isFinite(val)) return NaN;

  if (unit === 'mil') return val * 0.0254;
  if (unit === 'in') return val * 25.4;
  return val;
}

export function detectHeaderUnit(header: string): 'mm' | 'mil' | 'in' {
  const h = normalizeHeader(header);
  if (h.includes('mil')) return 'mil';
  if (h.includes('inch') || /\(in\)/.test(h)) return 'in';
  return 'mm';
}

export function normalizeLayer(raw: string): BoardLayer {
  const v = (raw ?? '').trim().toLowerCase();
  if (
    v === 'b' ||
    v === 'bot' ||
    v.startsWith('bottom') ||
    v.includes('底') ||
    v.includes('反') ||
    v.includes('back')
  ) {
    return 'BOTTOM';
  }
  return 'TOP';
}

export function normalizeRotation(raw: string): number {
  const numMatch = (raw ?? '').trim().match(/[-+]?\d*\.?\d+/);
  if (!numMatch) return 0;
  const deg = Number.parseFloat(numMatch[0]);
  if (!Number.isFinite(deg)) return 0;
  return ((deg % 360) + 360) % 360;
}

/**
 * 解析嘉立创坐标文件 (PickAndPlace / CPL)
 */
export function parseCplCsv(csvText: string): CplRawRecord[] {
  const parsed = Papa.parse<string[]>(csvText, {
    header: false,
    skipEmptyLines: 'greedy',
    delimitersToGuess: ['\t', ',', ';'],
  });

  const rows = parsed.data;
  if (!rows || rows.length === 0) return [];

  let headerRowIdx = -1;
  for (let i = 0; i < Math.min(rows.length, 12); i++) {
    const row = rows[i];
    if (!row || row.length < 3) continue;
    const desIdx = findCol(row, DESIGNATOR_HEADERS);
    const xIdx = findCol(row, X_HEADERS);
    const yIdx = findCol(row, Y_HEADERS);
    if (desIdx !== -1 && xIdx !== -1 && yIdx !== -1) {
      headerRowIdx = i;
      break;
    }
  }

  if (headerRowIdx === -1) return [];

  const headers = rows[headerRowIdx];
  const desIdx = findCol(headers, DESIGNATOR_HEADERS);
  const xIdx = findCol(headers, X_HEADERS);
  const yIdx = findCol(headers, Y_HEADERS);
  const rotIdx = findCol(headers, ROT_HEADERS);
  const layerIdx = findCol(headers, LAYER_HEADERS);
  const commentIdx = findCol(headers, COMMENT_HEADERS);
  const footprintIdx = findCol(headers, FOOTPRINT_HEADERS);

  const xUnit = detectHeaderUnit(headers[xIdx] ?? '');
  const yUnit = detectHeaderUnit(headers[yIdx] ?? '');

  const records: CplRawRecord[] = [];
  const seen = new Set<string>();

  for (let i = headerRowIdx + 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.length < 3) continue;

    const designator = (row[desIdx] ?? '').trim().toUpperCase();
    if (!designator || seen.has(designator)) continue;

    const x = parseCoordinateToMm(row[xIdx] ?? '', xUnit);
    const y = parseCoordinateToMm(row[yIdx] ?? '', yUnit);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;

    const rotation = rotIdx >= 0 ? normalizeRotation(row[rotIdx] ?? '0') : 0;
    const layer = layerIdx >= 0 ? normalizeLayer(row[layerIdx] ?? 'T') : 'TOP';
    const comment = commentIdx >= 0 ? (row[commentIdx] ?? '').trim() || undefined : undefined;
    const footprint = footprintIdx >= 0 ? (row[footprintIdx] ?? '').trim() || undefined : undefined;

    seen.add(designator);
    records.push({
      designator,
      x,
      y,
      rotation,
      layer,
      comment,
      footprint,
    });
  }

  return records;
}
