import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import JSZip from 'jszip';
import { describe, expect, it, vi } from 'vitest';
import { classifyDroppedFiles } from '../ingestion/fileClassifier';

const EEXT_PATH = path.resolve(
  process.cwd(),
  'lceda-extension/release/lceda-3d-ibom-exporter_v2.0.1.eext'
);

async function createMockPcbFiles(extensionless = true) {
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
    // 复现嘉立创专业版真实行为：Gerber / 3D / PickAndPlace 的 File.name 经常省略扩展名
    gerberFile: new File(
      [new Uint8Array(gerberBuf)],
      extensionless ? 'Gerber_PCB1_2026-12-25' : 'Gerber_PCB1.zip',
      { type: 'application/octet-stream' }
    ),
    objFile: new File(
      [new Uint8Array(objBuf)],
      extensionless ? '3D_PCB1_2026-12-25' : '3D_PCB1.zip',
      { type: 'application/octet-stream' }
    ),
    stepFile: new File(
      [stepText],
      extensionless ? '3D_PCB1_2026-12-25' : '3D_PCB1.step',
      { type: 'application/octet-stream' }
    ),
    bomFile: new File([bomCsv], 'BOM_PCB1_2026-12-25.csv', { type: 'text/csv' }),
    cplFile: new File(
      [cplCsv],
      extensionless ? 'PickAndPlace_PCB1_2026-12-25' : 'PickAndPlace_PCB1.csv',
      { type: 'text/plain' }
    ),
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
    expect(manifest.version).toBe('2.0.1');
    expect(manifest.entry).toBe('./dist/index');
    expect(manifest.headerMenus.pcb[0].menuItems.length).toBeGreaterThanOrEqual(4);
  });

  it('auto-appends extensions for extensionless LCEDA files, avoids blocking progress bar, and produces a ZIP readable by lceda-3d-ibom', async () => {
    const zip = await JSZip.loadAsync(fs.readFileSync(EEXT_PATH));
    const indexCode = await zip.file('dist/index.js')!.async('text');
    const mockFiles = await createMockPcbFiles(true);

    const saved: Array<{ blob: Blob; fileName: string }> = [];
    const showProgressBar = vi.fn();
    const showLoading = vi.fn();
    const destroyProgressBar = vi.fn();
    const destroyLoading = vi.fn();
    const updateToastMessage = vi.fn();
    const closeToastMessage = vi.fn();
    const toasts: Array<{ text: string; type: string; timer?: number; id?: string }> = [];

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
        showProgressBar,
        showLoading,
        destroyProgressBar,
        destroyLoading,
      },
      sys_Message: {
        showToastMessage: (
          text: string,
          type: string,
          timer?: number,
          _panel?: unknown,
          _btn?: unknown,
          _cb?: unknown,
          id?: string
        ) => toasts.push({ text, type, timer, id }),
        updateToastMessage,
        closeToastMessage,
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

    // 1. 测试 OBJ 4 合 1 导出（含无后缀 File.name 修复）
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

    // 绝不调用会锁死画布的全局 showProgressBar / showLoading，且必须调用防御性清理
    expect(showProgressBar).not.toHaveBeenCalled();
    expect(showLoading).not.toHaveBeenCalled();
    expect(destroyProgressBar).toHaveBeenCalled();
    expect(destroyLoading).toHaveBeenCalled();
    expect(updateToastMessage).toHaveBeenCalled();
    expect(closeToastMessage).toHaveBeenCalledWith('lceda-3d-ibom-export-progress');
    expect(toasts.some((t) => t.type === 'success')).toBe(true);

    expect(saved).toHaveLength(1);
    expect(saved[0].fileName).toMatch(/^PCB3D_PCB1_\d{4}-\d{2}-\d{2}\.zip$/);

    // 检查外层 ZIP 内文件名均已补全正确后缀
    const savedBytes = new Uint8Array(await saved[0].blob.arrayBuffer());
    const outerZip = await JSZip.loadAsync(savedBytes);
    const entryNames = Object.keys(outerZip.files).sort();
    expect(entryNames).toEqual([
      '3D_PCB1_2026-12-25.zip',
      'BOM_PCB1_2026-12-25.csv',
      'Gerber_PCB1_2026-12-25.zip',
      'PickAndPlace_PCB1_2026-12-25.csv',
    ]);

    // 验证导出的单个 ZIP 能被 PCB 3D 焊接助手完整识别出全部 4 类文件！
    const savedFile = new File([savedBytes], saved[0].fileName, { type: 'application/zip' });
    const classified = await classifyDroppedFiles([savedFile]);
    const kinds = new Set(classified.map((c) => c.kind));
    expect(kinds.has('model-gerber-zip')).toBe(true);
    expect(kinds.has('model-obj-zip')).toBe(true);
    expect(kinds.has('bom')).toBe(true);
    expect(kinds.has('cpl')).toBe(true);

    // 2. 测试 STEP 4 合 1 导出（无后缀 STEP 也能按 ISO-10303-21 魔数补齐 .step）
    saved.length = 0;
    exportsObj.exportBundleStep();
    await new Promise((r) => setTimeout(r, 80));
    expect(saved).toHaveLength(1);
    expect(saved[0].fileName).toMatch(/^PCB3D_PCB1_STEP_\d{4}-\d{2}-\d{2}\.zip$/);
    const stepZipBytes = new Uint8Array(await saved[0].blob.arrayBuffer());
    const stepOuterZip = await JSZip.loadAsync(stepZipBytes);
    expect(Object.keys(stepOuterZip.files)).toContain('3D_PCB1_2026-12-25.step');
    const stepClassified = await classifyDroppedFiles([
      new File([stepZipBytes], saved[0].fileName, { type: 'application/zip' }),
    ]);
    expect(stepClassified.some((c) => c.kind === 'model-step')).toBe(true);
    expect(stepClassified.some((c) => c.kind === 'model-gerber-zip')).toBe(true);
  });

  it('falls back to auto-dismissing toast on older LCEDA versions without closeToastMessage', async () => {
    const zip = await JSZip.loadAsync(fs.readFileSync(EEXT_PATH));
    const indexCode = await zip.file('dist/index.js')!.async('text');
    const mockFiles = await createMockPcbFiles(true);
    const toasts: Array<{ text: string; type: string; timer?: number }> = [];

    const mockEda = {
      dmt_SelectControl: { getCurrentDocumentInfo: async () => ({ documentType: 3 }) },
      dmt_Pcb: { getCurrentPcbInfo: async () => ({ name: 'PCB1' }) },
      pcb_ManufactureData: {
        getGerberFile: async () => mockFiles.gerberFile,
        get3DFile: async () => mockFiles.objFile,
        getBomFile: async () => mockFiles.bomFile,
        getPickAndPlaceFile: async () => mockFiles.cplFile,
      },
      sys_FileSystem: { saveFile: async () => undefined },
      sys_Message: {
        showToastMessage: (text: string, type: string, timer?: number) =>
          toasts.push({ text, type, timer }),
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
    vm.runInContext(`${indexCode}; __exports = edaEsbuildExportName;`, ctx);
    (realGlobal.__exports as { exportBundleNo3D: () => void }).exportBundleNo3D();
    await new Promise((r) => setTimeout(r, 80));

    expect(toasts.length).toBeGreaterThan(0);
    // 旧版不支持 closeToastMessage 时，绝不发送 timer=0 的永久吐司
    expect(toasts.every((t) => typeof t.timer === 'number' && t.timer > 0)).toBe(true);
  });
});
