import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import type { ComponentEntity } from '../../types/pcb';
import { parseExcellonDrill } from '../gerber/drillParser';
import { parseGerber } from '../gerber/gerberParser';
import { computeGerberAlignment, parseGerberZip } from '../gerber/gerberRenderer';
import { identifyGerberLayer } from '../gerber/layerIdentifier';
import { extractBoardOutline } from '../gerber/outlineExtractor';
import { DEFAULT_PCB_APPEARANCE, resolvePcbTheme } from '../gerber/pcbThemes';
import { classifyDroppedFiles } from '../ingestion/fileClassifier';

describe('Gerber Layer Identification', () => {
  it('identifies standard LCEDA, KiCad, and Gerber X2 layer roles', () => {
    expect(identifyGerberLayer('Gerber_TopLayer.GTL')).toBe('top-copper');
    expect(identifyGerberLayer('Gerber_BottomLayer.GBL')).toBe('bottom-copper');
    expect(identifyGerberLayer('Gerber_TopSolderMaskLayer.GTS')).toBe('top-soldermask');
    expect(identifyGerberLayer('Gerber_BottomSolderMaskLayer.GBS')).toBe('bottom-soldermask');
    expect(identifyGerberLayer('Gerber_TopSilkscreenLayer.GTO')).toBe('top-silkscreen');
    expect(identifyGerberLayer('Gerber_BottomSilkscreenLayer.GBO')).toBe('bottom-silkscreen');
    expect(identifyGerberLayer('Gerber_BoardOutlineLayer.GKO')).toBe('outline');
    expect(identifyGerberLayer('Drill_PTH_Through.DRL')).toBe('drill-pth');
    expect(identifyGerberLayer('Drill_NPTH_Through.DRL')).toBe('drill-npth');

    expect(identifyGerberLayer('mic_array-F_Cu.gbr')).toBe('top-copper');
    expect(identifyGerberLayer('mic_array-B_Silkscreen.gbr')).toBe('bottom-silkscreen');
    expect(identifyGerberLayer('mic_array-Edge_Cuts.gbr')).toBe('outline');

    expect(
      identifyGerberLayer('custom.gbr', '%TF.FileFunction,Soldermask,Bot*%')
    ).toBe('bottom-soldermask');
  });
});

describe('Gerber RS-274X Parser', () => {
  it('parses standard apertures, aperture macros, regions, arcs, and polarity', () => {
    const gbr = [
      'G04 LCEDA Gerber Test*',
      '%FSLAX34Y34*%',
      '%MOMM*%',
      '%AMRoundedPad*',
      '$4=$1/2*',
      '21,1,$1,$2,0,0,$3*',
      '1,1,$4,0,0*',
      '%',
      '%ADD10C,0.250*%',
      '%ADD11R,1.600X0.800*%',
      '%ADD12RoundedPad,2.0X1.2X90*%',
      '%LPD*%',
      'D10*',
      'G01X0Y0D02*',
      'X100000Y0D01*',
      'G75*',
      'G03X120000Y20000I0J20000D01*',
      'D11*',
      'X50000Y50000D03*',
      'D12*',
      'X80000Y60000D03*',
      '%LPC*%',
      'D10*',
      'X50000Y50000D03*',
      '%LPD*%',
      'G36*',
      'G01X0Y0D02*',
      'X40000Y0D01*',
      'X40000Y40000D01*',
      'X0Y40000D01*',
      'X0Y0D01*',
      'G37*',
      'M02*',
    ].join('\n');

    const parsed = parseGerber(gbr);
    expect(parsed.units).toBe('mm');
    expect(parsed.ops.length).toBe(6);
    expect(parsed.ops[0].kind).toBe('line');
    expect(parsed.ops[1].kind).toBe('arc');
    expect(parsed.ops[2].kind).toBe('flash');
    expect(parsed.ops[3].kind).toBe('flash');
    expect(parsed.ops[4].polarity).toBe('clear');
    expect(parsed.ops[5].kind).toBe('region');

    if (parsed.ops[3].kind === 'flash' && parsed.ops[3].aperture.kind === 'macro') {
      expect(parsed.ops[3].aperture.primitives).toHaveLength(2);
      const circlePrim = parsed.ops[3].aperture.primitives[1];
      expect(circlePrim.type).toBe('circle');
      if (circlePrim.type === 'circle') {
        expect(circlePrim.diameter).toBeCloseTo(1.0, 4);
      }
    } else {
      throw new Error('Expected macro flash op');
    }

    expect(parsed.bounds).not.toBeNull();
    expect(parsed.bounds!.minX).toBeCloseTo(-0.125, 2);
    expect(parsed.bounds!.maxX).toBeGreaterThanOrEqual(12);
  });
});

describe('Excellon Drill Parser', () => {
  it('parses LCEDA METRIC TZ drills and G85 routed slots', () => {
    const drl = [
      'M48',
      ';FILE_FORMAT=3:3',
      'METRIC,TZ',
      'T1C0.800',
      'T2C3.200',
      '%',
      'G90',
      'T1',
      'X10000Y20000',
      'X12540Y20000',
      'T2',
      'X5000Y15000G85X8000Y15000',
      'M30',
    ].join('\n');

    const parsed = parseExcellonDrill(drl, true);
    expect(parsed.features).toHaveLength(3);
    expect(parsed.features[0]).toMatchObject({
      kind: 'hole',
      x: 10,
      y: 20,
      diameter: 0.8,
      pth: true,
    });
    expect(parsed.features[1]).toMatchObject({
      kind: 'hole',
      x: 12.54,
      y: 20,
      diameter: 0.8,
    });
    expect(parsed.features[2]).toMatchObject({
      kind: 'slot',
      x1: 5,
      y1: 15,
      x2: 8,
      y2: 15,
      diameter: 3.2,
    });
  });
});

describe('Board Outline Extraction & Gerber ZIP Pipeline', () => {
  it('chains GKO segments into a closed board loop and aligns CPL coordinates automatically', async () => {
    const gko = [
      '%FSLAX33Y33*%',
      '%MOMM*%',
      '%ADD10C,0.100*%',
      'D10*',
      'G01X10000Y20000D02*',
      'X50000Y20000D01*',
      'X50000Y50000D01*',
      'X10000Y50000D01*',
      'X10000Y20000D01*',
      'M02*',
    ].join('\n');

    const gtl = [
      '%FSLAX33Y33*%',
      '%MOMM*%',
      '%ADD10C,1.500*%',
      'D10*',
      'X20000Y30000D03*',
      'X40000Y40000D03*',
      'M02*',
    ].join('\n');

    const outlineLayer = parseGerber(gko);
    const extracted = extractBoardOutline(outlineLayer, { minX: 0, maxX: 10, minY: 0, maxY: 10 });
    expect(extracted.outer.length).toBe(4);
    expect(extracted.bounds).toEqual({ minX: 10, maxX: 50, minY: 20, maxY: 50 });

    const zip = new JSZip();
    zip.file('Gerber_BoardOutlineLayer.GKO', gko);
    zip.file('Gerber_TopLayer.GTL', gtl);
    zip.file('PCB下单必读.txt', '嘉立创打样说明');
    const blob = await zip.generateAsync({ type: 'blob' });
    const zipFile = new File([blob], 'Gerber_MicBoard.zip', { type: 'application/zip' });

    const classified = await classifyDroppedFiles([zipFile]);
    expect(classified).toHaveLength(1);
    expect(classified[0].kind).toBe('model-gerber-zip');

    const board = await parseGerberZip(zipFile);
    expect(board.width).toBeCloseTo(40, 2);
    expect(board.height).toBeCloseTo(30, 2);
    expect(board.center.x).toBeCloseTo(30, 2);
    expect(board.center.y).toBeCloseTo(35, 2);

    const mockComps: ComponentEntity[] = [
      {
        designator: 'M1',
        comment: 'MIC',
        footprint: 'MIC_3526',
        lcscPart: 'C12345',
        x: 20,
        y: 30,
        rotation: 0,
        layer: 'BOTTOM',
        estimatedSize: { w: 3.5, h: 2.6 },
      },
      {
        designator: 'M2',
        comment: 'MIC',
        footprint: 'MIC_3526',
        lcscPart: 'C12345',
        x: 40,
        y: 40,
        rotation: 0,
        layer: 'BOTTOM',
        estimatedSize: { w: 3.5, h: 2.6 },
      },
    ];

    const align = computeGerberAlignment(board, mockComps);
    expect(align.offsetX).toBeCloseTo(-30, 3);
    expect(align.offsetY).toBeCloseTo(-35, 3);
    expect(align.flipY).toBe(false);
    expect(align.scale).toBe(1);
  });
});

describe('PCB Color Themes', () => {
  it('switches silkscreen contrast automatically for light/dark solder masks and finishes', () => {
    const blue = resolvePcbTheme({ ...DEFAULT_PCB_APPEARANCE, preset: 'blue', finish: 'enig' });
    expect(blue.silkscreenHex).toBe('#f4f7fb');
    expect(blue.padHex).toBe('#dcb64d');

    const white = resolvePcbTheme({ ...DEFAULT_PCB_APPEARANCE, preset: 'white', finish: 'hasl' });
    expect(white.silkscreenHex).toBe('#1c222b');
    expect(white.padHex).toBe('#cfd7e2');

    const customLight = resolvePcbTheme({
      ...DEFAULT_PCB_APPEARANCE,
      preset: 'custom',
      customHex: '#f0f4f8',
    });
    expect(customLight.silkscreenHex).toBe('#1a2029');
  });
});
