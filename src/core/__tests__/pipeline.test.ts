import { describe, expect, it } from 'vitest';
import { DEMO_BOM_CSV, DEMO_CPL_TSV } from '../demo/sampleProject';
import { parseBomCsv, splitDesignators } from '../ingestion/bomParser';
import { parseCoordinateToMm, parseCplCsv } from '../ingestion/cplParser';
import {
  buildBomGroups,
  computeProjectHash,
  estimateFootprintSize,
  mergeBomAndCpl,
} from '../ingestion/dataMerger';
import { decodeBufferAuto } from '../ingestion/encoding';
import { solveTwoPointAlignment } from '../three/spatialAligner';

describe('Encoding Auto-Detection', () => {
  it('decodes UTF-16LE with BOM (FF FE) used by LCEDA PickAndPlace exports', () => {
    const str = 'Designator\tMid X\tMid Y\nC1\t10.5mm\t-4.2mm';
    const buf = new ArrayBuffer(2 + str.length * 2);
    const view = new Uint8Array(buf);
    view[0] = 0xff;
    view[1] = 0xfe;
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      view[2 + i * 2] = code & 0xff;
      view[2 + i * 2 + 1] = (code >> 8) & 0xff;
    }

    const decoded = decodeBufferAuto(buf);
    expect(decoded.encoding).toBe('utf-16le');
    expect(decoded.text).toContain('Designator\tMid X\tMid Y');
    expect(decoded.text).toContain('C1\t10.5mm\t-4.2mm');
  });

  it('decodes UTF-8 with BOM (EF BB BF)', () => {
    const encoder = new TextEncoder();
    const payload = encoder.encode('位号,器件值,立创商城编号\nR1,10k,C25804');
    const bytes = new Uint8Array(3 + payload.length);
    bytes.set([0xef, 0xbb, 0xbf], 0);
    bytes.set(payload, 3);

    const decoded = decodeBufferAuto(bytes.buffer);
    expect(decoded.encoding).toBe('utf-8-bom');
    expect(decoded.text).toContain('位号,器件值,立创商城编号');
  });

  it('falls back to GB18030 for GBK-encoded Chinese CSVs', () => {
    // "位号,封装" in GBK: 位(CE BB) 号(BA C5) , 封(B7 E2) 装(D7 B0)
    const gbkBytes = new Uint8Array([0xce, 0xbb, 0xba, 0xc5, 0x2c, 0xb7, 0xe2, 0xd7, 0xb0]);
    const decoded = decodeBufferAuto(gbkBytes.buffer);
    expect(decoded.encoding).toBe('gb18030');
    expect(decoded.text).toBe('位号,封装');
  });
});

describe('BOM & CPL Parsing + Data Merging', () => {
  it('splits multi-designator strings cleanly', () => {
    expect(splitDesignators('C1, C2, C3')).toEqual(['C1', 'C2', 'C3']);
    expect(splitDesignators('R1、R2; R5，R10')).toEqual(['R1', 'R2', 'R5', 'R10']);
  });

  it('parses Chinese LCEDA BOM with leading metadata rows', () => {
    const csv = [
      '嘉立创 EDA 专业版 BOM 导出',
      '导出时间: 2026-01-01',
      '位号,值,封装,立创商城编号,厂商型号',
      '"C1,C2,C3",100nF,C0603,C14663,CL10B104KB8NNNC',
      'U1,TLV320ADC6140,WQFN-24_L4.0-W4.0,C2682552,TLV320ADC6140IRTER',
    ].join('\n');

    const records = parseBomCsv(csv);
    expect(records).toHaveLength(4);
    expect(records.map((r) => r.designator)).toEqual(['C1', 'C2', 'C3', 'U1']);
    expect(records[0].lcscPart).toBe('C14663');
    expect(records[3].comment).toBe('TLV320ADC6140');
  });

  it('normalizes mm, mil, and inch coordinates in CPL', () => {
    expect(parseCoordinateToMm('12.5mm')).toBeCloseTo(12.5, 4);
    expect(parseCoordinateToMm('100mil')).toBeCloseTo(2.54, 4);
    expect(parseCoordinateToMm('1in')).toBeCloseTo(25.4, 4);
    expect(parseCoordinateToMm('500', 'mil')).toBeCloseTo(12.7, 4);
  });

  it('merges demo BOM and CPL with 100% match rate and groups by LCSC part', () => {
    const bom = parseBomCsv(DEMO_BOM_CSV);
    const cpl = parseCplCsv(DEMO_CPL_TSV);
    const { entities, diagnostics } = mergeBomAndCpl(bom, cpl);

    expect(entities.length).toBe(34);
    expect(diagnostics.matchedCount).toBe(34);
    expect(diagnostics.bomOnlyDesignators).toEqual([]);
    expect(diagnostics.cplOnlyDesignators).toEqual([]);

    const groups = buildBomGroups(entities);
    const cap100n = groups.find((g) => g.lcscPart === 'C14663');
    expect(cap100n?.components.length).toBe(8);

    const hash1 = computeProjectHash(entities, 'demo');
    const hash2 = computeProjectHash([...entities].reverse(), 'demo');
    expect(hash1).toBe(hash2);
  });

  it('estimates footprint sizes from explicit Lx-Wx patterns and standard codes', () => {
    expect(estimateFootprintSize('C0603')).toEqual({ w: 1.7, h: 0.9 });
    expect(estimateFootprintSize('WQFN-24_L4.0-W4.0-P0.50')).toEqual({ w: 4, h: 4 });
    expect(estimateFootprintSize('USB-C-SMD_TYPE-C-16P')).toEqual({ w: 9.2, h: 7.6 });
    expect(estimateFootprintSize('UNKNOWN_CUSTOM_PART')).toEqual({ w: 2.2, h: 2.2 });
  });
});

describe('Two-Point Spatial Calibration', () => {
  it('solves offset, scale, and flipY accurately', () => {
    // True transform: offsetX = 12.5, offsetY = -7.25, scale = 1.0, flipY = true
    const cad1 = { x: -20, y: 15 };
    const cad2 = { x: 30, y: -10 };
    const mesh1 = { x: -20 * 1.0 + 12.5, y: -15 * 1.0 - 7.25 };
    const mesh2 = { x: 30 * 1.0 + 12.5, y: 10 * 1.0 - 7.25 };

    const solved = solveTwoPointAlignment(cad1, cad2, mesh1, mesh2);
    expect(solved.flipY).toBe(true);
    expect(solved.scale).toBeCloseTo(1.0, 3);
    expect(solved.offsetX).toBeCloseTo(12.5, 3);
    expect(solved.offsetY).toBeCloseTo(-7.25, 3);
  });

  it('solves non-unit scale without Y flip', () => {
    // True transform: offsetX = -5, offsetY = 3, scale = 2.0, flipY = false
    const cad1 = { x: 10, y: 4 };
    const cad2 = { x: -6, y: 20 };
    const mesh1 = { x: 10 * 2 - 5, y: 4 * 2 + 3 };
    const mesh2 = { x: -6 * 2 - 5, y: 20 * 2 + 3 };

    const solved = solveTwoPointAlignment(cad1, cad2, mesh1, mesh2);
    expect(solved.flipY).toBe(false);
    expect(solved.scale).toBeCloseTo(2.0, 3);
    expect(solved.offsetX).toBeCloseTo(-5, 3);
    expect(solved.offsetY).toBeCloseTo(3, 3);
  });
});
