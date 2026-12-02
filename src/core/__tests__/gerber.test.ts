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

describe('Gerber Pad & Through-Hole Extraction + Online 3D Resolver', () => {
  it('extracts circular TP pads, 2-pad SMD resistors, and clusters 2x5 THT header pins with drill holes', async () => {
    const { assignGerberPadsToComponents } = await import('../gerber/padExtractor');
    const { resolveKicadStepPath } = await import('../three/onlineModelResolver');
    const { tagBoardSubstrateMeshes } = await import('../three/stepLoader');
    const THREE = await import('three');

    const gko = [
      '%FSLAX33Y33*%',
      '%MOMM*%',
      '%ADD10C,0.100*%',
      'D10*',
      'G01X0Y0D02*',
      'X40000Y0D01*',
      'X40000Y40000D01*',
      'X0Y40000D01*',
      'X0Y0D01*',
      'M02*',
    ].join('\n');

    // Bottom solder mask openings: TP1 (circle at 30,20), R1 (2 rects at 8,30 & 9.5,30), J1 (2x5 pins centered at 20,20)
    const j1MaskLines: string[] = [];
    const j1DrillLines: string[] = [];
    for (let row = 0; row < 2; row++) {
      for (let col = 0; col < 5; col++) {
        const px = Math.round((14.92 + col * 2.54) * 1000);
        const py = Math.round((18.73 + row * 2.54) * 1000);
        j1MaskLines.push(row === 0 && col === 0 ? `D12*` : `D10*`);
        j1MaskLines.push(`X${px}Y${py}D03*`);
        j1DrillLines.push(`X${px}Y${py}`);
      }
    }

    const gbs = [
      '%FSLAX33Y33*%',
      '%MOMM*%',
      '%ADD10C,1.700*%',
      '%ADD11R,0.700X0.800*%',
      '%ADD12R,1.700X1.700*%',
      'D10*',
      'X30000Y20000D03*', // TP1
      'D11*',
      'X8000Y30000D03*', // R1 pad 1
      'X9500Y30000D03*', // R1 pad 2
      ...j1MaskLines,
      'M02*',
    ].join('\n');

    const drl = [
      'M48',
      ';FILE_FORMAT=3:3',
      'METRIC,TZ',
      'T1C1.000',
      '%',
      'G90',
      'T1',
      ...j1DrillLines,
      'M30',
    ].join('\n');

    const zip = new JSZip();
    zip.file('Gerber_BoardOutlineLayer.GKO', gko);
    zip.file('Gerber_BottomSolderMaskLayer.GBS', gbs);
    zip.file('Drill_PTH_Through.DRL', drl);
    const blob = await zip.generateAsync({ type: 'blob' });
    const board = await parseGerberZip(new File([blob], 'Gerber_Test.zip'));

    const comps: ComponentEntity[] = [
      {
        designator: 'TP1',
        comment: 'TestPoint',
        footprint: 'TESTPOINT_D1.7',
        lcscPart: '',
        x: 30,
        y: 20,
        rotation: 0,
        layer: 'BOTTOM',
        estimatedSize: { w: 1.7, h: 1.7 },
      },
      {
        designator: 'R1',
        comment: '10k',
        footprint: 'R0603',
        lcscPart: 'C25804',
        x: 8.75,
        y: 30,
        rotation: 0,
        layer: 'BOTTOM',
        estimatedSize: { w: 1.7, h: 0.9 },
      },
      {
        designator: 'J1',
        comment: 'Header 2x5',
        footprint: 'CUSTOM_10P_CONN', // 即使封装名不规范也应通过通孔网格聚类吸齐 10 个孔
        lcscPart: '',
        x: 20,
        y: 20,
        rotation: 0,
        layer: 'BOTTOM',
        estimatedSize: { w: 2.2, h: 2.2 },
      },
    ];

    const align = computeGerberAlignment(board, comps);
    const enriched = assignGerberPadsToComponents(board, comps, align);

    const tp1 = enriched.find((c) => c.designator === 'TP1')!;
    expect(tp1.pads).toHaveLength(1);
    expect(tp1.pads![0].geometry.kind).toBe('circle');
    expect(tp1.pads![0].isThroughHole).toBe(false);

    const r1 = enriched.find((c) => c.designator === 'R1')!;
    expect(r1.pads).toHaveLength(2);
    expect(r1.pads!.every((p) => p.geometry.kind === 'rect')).toBe(true);

    const j1 = enriched.find((c) => c.designator === 'J1')!;
    const j1BottomPads = j1.pads!.filter((p) => p.layer === 'BOTTOM');
    expect(j1BottomPads).toHaveLength(10);
    expect(j1BottomPads.every((p) => p.isThroughHole && p.geometry.holeDiameter === 1.0)).toBe(true);
    expect(j1BottomPads.some((p) => p.geometry.kind === 'rect')).toBe(true); // Pin 1 square pad

    // 在线 KiCad 封装路径映射校验
    expect(resolveKicadStepPath({ designator: 'R1', footprint: 'R0603', comment: '10k' })).toBe(
      'Resistor_SMD.3dshapes/R_0603_1608Metric.step'
    );
    expect(resolveKicadStepPath({ designator: 'TP1', footprint: 'TP_1.5', comment: 'TP' })).toBeNull();
    expect(
      resolveKicadStepPath({ designator: 'J1', footprint: 'HDR-TH_R2-C5-P2.54', comment: '2x5' })
    ).toBe('Connector_PinHeader_2.54mm.3dshapes/PinHeader_2x05_P2.54mm_Vertical.step');

    // STEP 基板自动识别测试（含四角合并元器件防误隐藏校验）
    const group = new THREE.Group();
    const boardSlab = new THREE.Mesh(new THREE.BoxGeometry(40, 40, 1.6));
    boardSlab.name = 'PCB_Board';

    // 模拟 OBJ 同材质合并的四角麦克风（包围盒 34x34x1.0mm 接近整板，但真实水平面积很小）
    const cornerOffsets = [
      [-15, -15],
      [15, -15],
      [15, 15],
      [-15, 15],
    ];
    const mergedPositions: number[] = [];
    for (const [ox, oy] of cornerOffsets) {
      const b = new THREE.BoxGeometry(3.5, 2.6, 1.0).toNonIndexed();
      b.translate(ox, oy, 1.3);
      const p = b.getAttribute('position');
      for (let k = 0; k < p.count; k++) {
        mergedPositions.push(p.getX(k), p.getY(k), p.getZ(k));
      }
      b.dispose();
    }
    const mergedGeo = new THREE.BufferGeometry();
    mergedGeo.setAttribute('position', new THREE.Float32BufferAttribute(mergedPositions, 3));
    mergedGeo.computeVertexNormals();
    const mergedMics = new THREE.Mesh(mergedGeo);
    mergedMics.name = 'obj__white_mic_mat';

    group.add(boardSlab, mergedMics);

    const { substrateCount } = tagBoardSubstrateMeshes(group, { width: 40, height: 40 });
    expect(substrateCount).toBe(1);
    expect(boardSlab.userData.isPcbSubstrate).toBe(true);
    expect(mergedMics.userData.isPcbSubstrate).toBe(false);

    // 验证多材质单对象 OBJ（以嘉立创 10-mil 单位导出：40mm ≈ 157.48 单位）自动拆分 + 自动缩放 + 保留元器件可见
    const { loadLooseObjFiles } = await import('../three/modelLoader');
    const { prepareOverlayOnGerber } = await import('../three/stepLoader');
    const s = 1 / 0.254; // 10-mil units
    const objText = [
      'usemtl BoardMat',
      `v ${0} ${0} 0`,
      `v ${40 * s} ${0} 0`,
      `v ${40 * s} ${40 * s} 0`,
      `v ${0} ${40 * s} 0`,
      'f 1 2 3',
      'f 1 3 4',
      'usemtl MicMat',
      `v ${5 * s} ${5 * s} ${1.6 * s}`,
      `v ${8.5 * s} ${5 * s} ${1.6 * s}`,
      `v ${8.5 * s} ${7.6 * s} ${1.6 * s}`,
      `v ${5 * s} ${7.6 * s} ${1.6 * s}`,
      'f 5 6 7',
      'f 5 7 8',
    ].join('\n');
    const objFile = new File([objText], 'MicBoard.obj', { type: 'text/plain' });
    const loadedObj = await loadLooseObjFiles(objFile);
    const prepared = prepareOverlayOnGerber(loadedObj.group, 40, 40, true, 0, false);

    expect(prepared.detectedScale).toBeCloseTo(0.254, 3);
    expect(prepared.hiddenSubstrateCount).toBe(1);
    expect(prepared.visibleMeshCount).toBe(1);
    loadedObj.dispose();
  });

  it('binds 3D meshes per designator, auto-clones missing same-footprint siblings (R6/R7), and enforces soldered-only visibility', async () => {
    const {
      applyComponentVisibility,
      bindOverlayMeshesToComponents,
      cloneSiblingModelsForMissingComponents,
    } = await import('../three/stepLoader');
    const THREE = await import('three');

    const overlay = new THREE.Group();
    const r5Mesh = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.8, 0.45));
    r5Mesh.position.set(-2.72, 5.4, -1.03);
    r5Mesh.name = 'r5_body';
    overlay.add(r5Mesh);

    const comps: ComponentEntity[] = [
      {
        designator: 'R5',
        comment: '10k',
        footprint: 'R0603',
        lcscPart: 'C25804',
        x: -2.72,
        y: 5.4,
        rotation: 180,
        layer: 'BOTTOM',
        estimatedSize: { w: 1.7, h: 0.9 },
      },
      {
        designator: 'R6',
        comment: '10k',
        footprint: 'R0603',
        lcscPart: 'C25804',
        x: 1.6,
        y: 6.0,
        rotation: 270,
        layer: 'BOTTOM',
        estimatedSize: { w: 1.7, h: 0.9 },
      },
    ];

    const bound = bindOverlayMeshesToComponents(overlay, comps, 0, 0, 1, false);
    expect(bound.has('R5')).toBe(true);
    expect(bound.has('R6')).toBe(false);

    const { group: siblingGroup, clonedDesignators } = cloneSiblingModelsForMissingComponents(
      overlay,
      bound,
      comps,
      0,
      0,
      1,
      false
    );
    expect(Array.from(clonedDesignators)).toEqual(['R6']);

    const root = new THREE.Group();
    root.add(overlay, siblingGroup);
    root.updateMatrixWorld(true);

    // 验证 R6 克隆体已精确旋转 90° (180° -> 270°) 并落在 (1.60, 6.00)
    const r6Box = new THREE.Box3();
    root.traverse((o) => {
      if (o instanceof THREE.Mesh && o.userData.boundDesignator === 'R6') {
        r6Box.union(new THREE.Box3().setFromObject(o));
      }
    });
    const r6Center = new THREE.Vector3();
    const r6Size = new THREE.Vector3();
    r6Box.getCenter(r6Center);
    r6Box.getSize(r6Size);
    expect(r6Center.x).toBeCloseTo(1.6, 2);
    expect(r6Center.y).toBeCloseTo(6.0, 2);
    expect(r6Size.x).toBeCloseTo(0.8, 2);
    expect(r6Size.y).toBeCloseTo(1.6, 2);

    // 未焊接时全部隐藏，标记 R6 已焊后仅显示 R6
    applyComponentVisibility(root, {}, 'soldered-only', true);
    expect(r5Mesh.visible).toBe(false);

    applyComponentVisibility(root, { R6: true }, 'soldered-only', true);
    expect(r5Mesh.visible).toBe(false);
    let r6Visible = false;
    root.traverse((o) => {
      if (o instanceof THREE.Mesh && o.userData.boundDesignator === 'R6') {
        r6Visible = o.visible;
      }
    });
    expect(r6Visible).toBe(true);
  });
});
