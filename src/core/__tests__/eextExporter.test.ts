import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import JSZip from 'jszip';
import { describe, expect, it, vi } from 'vitest';
import { classifyDroppedFiles } from '../ingestion/fileClassifier';

const EEXT_PATH = path.resolve(
  process.cwd(),
  'lceda-extension/release/lceda-3d-ibom-exporter_v2.0.0.eext'
);

async function createMockPcbFiles() {
  const gerberZip = new JSZip();
  gerberZip.file('Gerber_BoardOutlineLayer.GKO', 'G04 Outline*\n%MOMM*%\nM02*\n');
  gerberZip.file('Gerber_TopLayer.GTL', 'G04 Top*\n%MOMM*%\nM02*\n');
  gerberZip.file('FlyingProbeTesting.json', '{"lengthUnit":"mil","pins":[]}');
  const gerberBuf = await gerberZip.generateAsync({ type: 'uint8array' });

  const objZip = new JSZip();
  objZip.file('3D_PCB1.obj', 'v 0 0 0\nv 10 0 0\nv 10 10 1.6\nf 1 2 3\n');
  objZip.file('3D_PCB1.mtl', 'newmtl mat0\nKd 0.2 0.2 0.2\n');
  const objBuf = await objZip.generateAsync({ type: 'uint8array' });

  const stepText = 'ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n';
  const bomCsv = 'Designator,Comment,Footprint,Supplier Part\nR1,10k,R0603,C25804\n';
  const cplCsv = 'Designator,Mid X,Mid Y,Layer,Rotation\nR1,10mm,20mm,Top,0\n';

  return {
    gerberFile: new File([new Uint8Array(gerberBuf)], 'Gerber_PCB1.zip', { type: 'application/zip' }),
    objFile: new File([new Uint8Array(objBuf)], '3D_PCB1.zip', { type: 'application/zip' }),
    stepFile: new File([stepText], '3D_PCB1.step', { type: 'application/octet-stream' }),
    bomFile: new File([bomCsv], 'BOM_PCB1.csv', { type: 'text/csv' }),
    cplFile: new File([cplCsv], 'PickAndPlace_PCB1.csv', { type: 'text/csv' }),
  };
}

describe('Standalone LCEDA Pro .eext 4-in-1 ZIP exporter', () => {
  it('contains valid manifest, entry bundle, embedded iframe UI, and icon', async () => {
    const zip = await JSZip.loadAsync(fs.readFileSync(EEXT_PATH));
    expect(zip.file('extension.json')).not.toBeNull();
    expect(zip.file('dist/index.js')).not.toBeNull();
    expect(zip.file('iframe/index.html')).not.toBeNull();
    expect(zip.file('images/logo.png')).not.toBeNull();

    const manifest = JSON.parse(await zip.file('extension.json')!.async('text'));
    expect(manifest.uuid).toMatch(/^[a-z0-9]{32}$/);
    expect(manifest.version).toBe('2.0.0');
    expect(manifest.entry).toBe('./dist/index');
    expect(manifest.headerMenus.pcb[0].menuItems.length).toBeGreaterThanOrEqual(4);
  });

  it('exports Gerber(+FlyingProbe) + 3D(OBJ) + BOM + CPL into a single ZIP readable by lceda-3d-ibom', async () => {
    const zip = await JSZip.loadAsync(fs.readFileSync(EEXT_PATH));
    const indexCode = await zip.file('dist/index.js')!.async('text');
    const mockFiles = await createMockPcbFiles();

    const saved: Array<{ blob: Blob; fileName: string }> = [];
    const progressCalls: number[] = [];
    const toasts: Array<{ text: string; type: string }> = [];

    const getGerberFile = vi.fn(async () => mockFiles.gerberFile);
    const get3DFile = vi.fn(async (_name: string, fmt: string) =>
      fmt === 'step' ? mockFiles.stepFile : mockFiles.objFile
    );
    const getBomFile = vi.fn(async () => mockFiles.bomFile);
    const getPickAndPlaceFile = vi.fn(async () => mockFiles.cplFile);

    const mockEda = {
      dmt_SelectControl: {
        getCurrentDocumentInfo: async () => ({ documentType: 3, uuid: 'pcb-1' }),
      },
      dmt_Project: {
        getCurrentProjectInfo: async () => ({ friendlyName: 'AudioBoard', name: 'AudioBoard' }),
      },
      dmt_Pcb: {
        getCurrentPcbInfo: async () => ({ name: 'PCB1' }),
      },
      pcb_ManufactureData: {
        getGerberFile,
        get3DFile,
        getBomFile,
        getPickAndPlaceFile,
      },
      sys_FileSystem: {
        saveFile: async (blob: Blob, fileName: string) => {
          saved.push({ blob, fileName });
        },
      },
      sys_LoadingAndProgressBar: {
        showProgressBar: (pct: number) => progressCalls.push(pct),
      },
      sys_Message: {
        showToastMessage: (text: string, type: string) => toasts.push({ text, type }),
      },
      sys_MessageBus: {
        subscribe: vi.fn(),
        publish: vi.fn(),
      },
    };

    const realGlobal: Record<string, unknown> = {
      eda: mockEda,
      Blob,
      File,
      TextEncoder,
      Uint8Array,
      Uint32Array,
      DataView,
      Date,
      Set,
      Math,
      Number,
      String,
      Boolean,
      Object,
      Array,
      Promise,
      Error,
    };
    const ctx = vm.createContext(realGlobal);

    // 在模拟的 with(sandbox) 中执行，不依赖任何 window / BroadcastChannel 全局变量
    vm.runInContext(
      `
      const sandbox = { window: undefined, BroadcastChannel: undefined, globalThis: undefined };
      with (sandbox) {
        ${indexCode}
        __exports = edaEsbuildExportName;
      }
      `,
      ctx
    );

    const exportsObj = realGlobal.__exports as {
      exportBundleObj: () => void;
      exportBundleStep: () => void;
      exportBundleNo3D: () => void;
    };

    // 1. 测试 OBJ 4 合 1 导出
    exportsObj.exportBundleObj();
    await new Promise((r) => setTimeout(r, 80));

    expect(getGerberFile).toHaveBeenCalledWith(
      expect.stringMatching(/^Gerber_PCB1_/),
      undefined,
      'mm',
      undefined,
      expect.objectContaining({ flyingProbeTestingFile: true })
    );
    expect(get3DFile).toHaveBeenCalledWith(
      expect.stringMatching(/^3D_PCB1_/),
      'obj',
      ['Component Model'],
      'Outfit',
      true
    );
    expect(getBomFile).toHaveBeenCalledWith(expect.stringMatching(/^BOM_PCB1_/), 'csv');
    expect(getPickAndPlaceFile).toHaveBeenCalledWith(
      expect.stringMatching(/^PickAndPlace_PCB1_/),
      'csv',
      'mm'
    );

    expect(saved).toHaveLength(1);
    expect(saved[0].fileName).toMatch(/^PCB3D_PCB1_\d{4}-\d{2}-\d{2}\.zip$/);
    expect(progressCalls[progressCalls.length - 1]).toBe(100);
    expect(toasts.some((t) => t.type === 'success')).toBe(true);

    // 验证导出的单个 ZIP 能被 PCB 3D 焊接助手完整识别出全部 4 类文件！
    const savedBytes = new Uint8Array(await saved[0].blob.arrayBuffer());
    const savedFile = new File([savedBytes], saved[0].fileName, { type: 'application/zip' });
    const classified = await classifyDroppedFiles([savedFile]);
    const kinds = new Set(classified.map((c) => c.kind));
    expect(kinds.has('model-gerber-zip')).toBe(true);
    expect(kinds.has('model-obj-zip')).toBe(true);
    expect(kinds.has('bom')).toBe(true);
    expect(kinds.has('cpl')).toBe(true);

    // 2. 测试 STEP 4 合 1 导出
    saved.length = 0;
    exportsObj.exportBundleStep();
    await new Promise((r) => setTimeout(r, 80));
    expect(saved).toHaveLength(1);
    expect(saved[0].fileName).toMatch(/^PCB3D_PCB1_STEP_\d{4}-\d{2}-\d{2}\.zip$/);
    const stepZipBytes = new Uint8Array(await saved[0].blob.arrayBuffer());
    const stepClassified = await classifyDroppedFiles([
      new File([stepZipBytes], saved[0].fileName, { type: 'application/zip' }),
    ]);
    expect(stepClassified.some((c) => c.kind === 'model-step')).toBe(true);
    expect(stepClassified.some((c) => c.kind === 'model-gerber-zip')).toBe(true);
  });
});
