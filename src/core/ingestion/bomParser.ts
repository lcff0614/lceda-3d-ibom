import Papa from 'papaparse';
import type { BomRawRecord } from '../../types/pcb';

const DESIGNATOR_HEADERS = [
  'designator',
  '位号',
  'ref',
  'reference',
  'refdes',
  'part designator',
  '元件位号',
  '标号',
];

const COMMENT_HEADERS = [
  'comment',
  'value',
  '值',
  '器件值',
  '参数',
  '规格',
  '名称',
  'name',
  '型号/值',
];

const FOOTPRINT_HEADERS = [
  'footprint',
  'package',
  '封装',
  'pcb footprint',
  'pattern',
  '封装名',
];

const LCSC_HEADERS = [
  'lcsc part',
  'lcsc part #',
  'lcsc part number',
  'lcsc',
  'supplier part',
  'supplier part #',
  'jlcpcb part #',
  '立创商城编号',
  '立创货号',
  '商城编号',
  '商品编号',
  '供应商编号',
  '编号',
];

const MPN_HEADERS = [
  'manufacturer part',
  'manufacturer part #',
  'mpn',
  '厂商型号',
  '制造商型号',
  '制造商部件号',
  'device',
  '型号',
];

const MANUFACTURER_HEADERS = ['manufacturer', '制造商', '厂商', '品牌', 'brand'];

const DESCRIPTION_HEADERS = ['description', '描述', '说明', '备注'];

export function normalizeHeader(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .replace(/^["']|["']$/g, '')
    .replace(/\s+/g, ' ');
}

function findColumnIndex(headers: string[], candidates: string[]): number {
  const normalized = headers.map(normalizeHeader);
  // 优先精确匹配
  for (const candidate of candidates) {
    const idx = normalized.indexOf(candidate);
    if (idx !== -1) return idx;
  }
  // 其次包含匹配
  for (const candidate of candidates) {
    const idx = normalized.findIndex((h) => h.includes(candidate));
    if (idx !== -1) return idx;
  }
  return -1;
}

/**
 * 拆分合并的位号字符串，如 "C1, C2, C3" 或 "R1、R2;R5" -> ["C1", "C2", "C3"]
 */
export function splitDesignators(raw: string): string[] {
  return raw
    .split(/[,，;；\s、]+/)
    .map((s) => s.trim().toUpperCase())
    .filter((s) => s.length > 0 && !/^(N\/A|NONE|-)$/.test(s));
}

export function normalizeLcscPart(raw: string): string {
  const cleaned = raw.trim().toUpperCase();
  if (!cleaned || /^(N\/A|NONE|-|NULL)$/.test(cleaned)) return '';
  // 提取标准立创货号格式 C123456
  const match = cleaned.match(/\bC\d{4,10}\b/);
  return match ? match[0] : cleaned;
}

/**
 * 解析嘉立创 BOM CSV/TSV 文本，自动定位表头行、识别分隔符并展开合并位号
 */
export function parseBomCsv(csvText: string): BomRawRecord[] {
  const parsed = Papa.parse<string[]>(csvText, {
    header: false,
    skipEmptyLines: 'greedy',
    delimitersToGuess: [',', '\t', ';'],
  });

  const rows = parsed.data;
  if (!rows || rows.length === 0) return [];

  // 扫描前 12 行，找到包含位号列的表头行（跳过嘉立创可能输出的工程标题说明行）
  let headerRowIdx = -1;
  for (let i = 0; i < Math.min(rows.length, 12); i++) {
    const row = rows[i];
    if (!row || row.length < 2) continue;
    const desIdx = findColumnIndex(row, DESIGNATOR_HEADERS);
    const hasMeta =
      findColumnIndex(row, COMMENT_HEADERS) !== -1 ||
      findColumnIndex(row, FOOTPRINT_HEADERS) !== -1 ||
      findColumnIndex(row, LCSC_HEADERS) !== -1;
    if (desIdx !== -1 && hasMeta) {
      headerRowIdx = i;
      break;
    }
  }

  if (headerRowIdx === -1) {
    // 兜底：只要找到 designator 列
    for (let i = 0; i < Math.min(rows.length, 12); i++) {
      if (findColumnIndex(rows[i], DESIGNATOR_HEADERS) !== -1) {
        headerRowIdx = i;
        break;
      }
    }
  }

  if (headerRowIdx === -1) return [];

  const headers = rows[headerRowIdx];
  const desIdx = findColumnIndex(headers, DESIGNATOR_HEADERS);
  const commentIdx = findColumnIndex(headers, COMMENT_HEADERS);
  const footprintIdx = findColumnIndex(headers, FOOTPRINT_HEADERS);
  const lcscIdx = findColumnIndex(headers, LCSC_HEADERS);
  const mpnIdx = findColumnIndex(headers, MPN_HEADERS);
  const mfrIdx = findColumnIndex(headers, MANUFACTURER_HEADERS);
  const descIdx = findColumnIndex(headers, DESCRIPTION_HEADERS);

  const records: BomRawRecord[] = [];
  const seenDesignators = new Map<string, number>();

  for (let i = headerRowIdx + 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.length === 0) continue;

    const rawDes = (row[desIdx] ?? '').trim();
    if (!rawDes) continue;

    const designators = splitDesignators(rawDes);
    if (designators.length === 0) continue;

    const comment = (commentIdx >= 0 ? row[commentIdx] ?? '' : '').trim();
    const footprint = (footprintIdx >= 0 ? row[footprintIdx] ?? '' : '').trim();
    const lcscPart = lcscIdx >= 0 ? normalizeLcscPart(row[lcscIdx] ?? '') : '';
    const manufacturerPart = (mpnIdx >= 0 ? row[mpnIdx] ?? '' : '').trim() || undefined;
    const manufacturer = (mfrIdx >= 0 ? row[mfrIdx] ?? '' : '').trim() || undefined;
    const description = (descIdx >= 0 ? row[descIdx] ?? '' : '').trim() || undefined;

    for (const designator of designators) {
      const record: BomRawRecord = {
        designator,
        comment: comment || manufacturerPart || '未命名器件',
        footprint,
        lcscPart,
        manufacturerPart,
        manufacturer,
        description,
      };

      const existingIdx = seenDesignators.get(designator);
      if (existingIdx !== undefined) {
        // 如果同一位号出现多次，合并补全缺失字段
        const prev = records[existingIdx];
        records[existingIdx] = {
          ...prev,
          comment: prev.comment || record.comment,
          footprint: prev.footprint || record.footprint,
          lcscPart: prev.lcscPart || record.lcscPart,
          manufacturerPart: prev.manufacturerPart || record.manufacturerPart,
          manufacturer: prev.manufacturer || record.manufacturer,
          description: prev.description || record.description,
        };
      } else {
        seenDesignators.set(designator, records.length);
        records.push(record);
      }
    }
  }

  return records;
}
