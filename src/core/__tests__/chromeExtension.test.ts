import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { classifyDroppedFiles } from '../ingestion/fileClassifier';

const EXT_DIR = path.resolve(process.cwd(), 'chrome-extension');

function loadExtensionGlobals() {
  const sandbox: Record<string, unknown> = {
    TextEncoder,
    TextDecoder,
    Uint8Array,
    Uint32Array,
    DataView,
    ArrayBuffer,
    Date,
    Set,
    Math,
    Number,
    String,
    Boolean,
    Object,
    Array,
    JSON,
    btoa,
    atob,
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  const ctx = vm.createContext(sandbox);

  for (const rel of ['shared/zip-builder.js', 'shared/file-classifier.js', 'shared/protocol.js']) {
    const code = fs.readFileSync(path.join(EXT_DIR, rel), 'utf8');
    vm.runInContext(code, ctx, { filename: rel });
  }

  return sandbox.LCEDA3DExt as {
    buildZipArchive: (entries: Array<{ name: string; data: Uint8Array }>) => Uint8Array;
    classifyExportedFile: (name: string, data: Uint8Array | null) => string | null;
    bytesToBase64: (bytes: Uint8Array) => string;
    base64ToBytes: (b64: string) => Uint8Array;
    buildStandaloneRunScript: (opts?: Record<string, unknown>) => string;
    sanitizeFilePart: (name: string, fallback?: string) => string;
    formatSize: (bytes: number) => string;
  };
}

describe('Chrome Extension (lceda-3d-ibom exporter)', () => {
  it('has valid Manifest V3 and all referenced assets exist on disk', () => {
    const manifestPath = path.join(EXT_DIR, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

    expect(manifest.manifest_version).toBe(3);
    expect(manifest.background.service_worker).toBe('background/service-worker.js');

    const referencedPaths: string[] = [
      manifest.action.default_popup,
      manifest.background.service_worker,
      ...Object.values(manifest.icons as Record<string, string>),
      ...manifest.content_scripts.flatMap((cs: { js?: string[]; css?: string[] }) => [
        ...(cs.js ?? []),
        ...(cs.css ?? []),
      ]),
      ...manifest.web_accessible_resources.flatMap((r: { resources: string[] }) => r.resources),
    ];

    for (const rel of referencedPaths) {
      expect(fs.existsSync(path.join(EXT_DIR, rel)), `Missing file: ${rel}`).toBe(true);
    }
  });

  it('packs Gerber.zip + 3D.zip + BOM.csv + CPL.csv into a standard ZIP recognized by lceda-3d-ibom', async () => {
    const ext = loadExtensionGlobals();

    // 构造模拟 Gerber.zip 与 3D OBJ.zip
    const gerberZip = new JSZip();
    gerberZip.file('Gerber_BoardOutlineLayer.GKO', 'G04 Outline*\n%MOMM*%\nM02*\n');
    gerberZip.file('Gerber_TopLayer.GTL', 'G04 Top*\n%MOMM*%\nM02*\n');
    gerberZip.file('FlyingProbeTesting.json', '{"lengthUnit":"mil","pins":[]}');
    const gerberBytes = await gerberZip.generateAsync({ type: 'uint8array' });

    const objZip = new JSZip();
    objZip.file('3D_PCB1.obj', 'v 0 0 0\nv 10 0 0\nv 10 10 1.6\nf 1 2 3\n');
    objZip.file('3D_PCB1.mtl', 'newmtl mat0\nKd 0.2 0.2 0.2\n');
    const objBytes = await objZip.generateAsync({ type: 'uint8array' });

    const bomBytes = new TextEncoder().encode(
      'Designator,Comment,Footprint,Supplier Part\nR1,10k,R0603,C25804\n'
    );
    const cplBytes = new TextEncoder().encode(
      'Designator,Mid X,Mid Y,Layer,Rotation\nR1,10mm,20mm,Top,0\n'
    );

    // 验证扩展自带文件分类器
    expect(ext.classifyExportedFile('Gerber_测试板.zip', gerberBytes)).toBe('gerber');
    expect(ext.classifyExportedFile('3D_测试板.zip', objBytes)).toBe('model3d');
    expect(ext.classifyExportedFile('BOM_测试板.csv', bomBytes)).toBe('bom');
    expect(ext.classifyExportedFile('PickAndPlace_测试板.csv', cplBytes)).toBe('cpl');

    // 使用零依赖 PKZIP 打包为综合 ZIP
    const bundleBytes = ext.buildZipArchive([
      { name: 'Gerber_测试板.zip', data: gerberBytes },
      { name: '3D_测试板.zip', data: objBytes },
      { name: 'BOM_测试板.csv', data: bomBytes },
      { name: 'PickAndPlace_测试板.csv', data: cplBytes },
    ]);

    // 验证标准 JSZip 能完整解压且包含中文文件名
    const loadedZip = await JSZip.loadAsync(bundleBytes);
    expect(Object.keys(loadedZip.files).sort()).toEqual([
      '3D_测试板.zip',
      'BOM_测试板.csv',
      'Gerber_测试板.zip',
      'PickAndPlace_测试板.csv',
    ]);

    // 验证 PCB 3D 焊接助手的 classifyDroppedFiles 能一次识别全部 4 类文件！
    const bundleFile = new File([new Uint8Array(bundleBytes)], 'PCB3D_测试板_2026-12-25.zip', {
      type: 'application/zip',
    });
    const classified = await classifyDroppedFiles([bundleFile]);
    const kinds = new Set(classified.map((c) => c.kind));
    expect(kinds.has('model-gerber-zip')).toBe(true);
    expect(kinds.has('model-obj-zip')).toBe(true);
    expect(kinds.has('bom')).toBe(true);
    expect(kinds.has('cpl')).toBe(true);
  });

  it('roundtrips binary chunks via base64 and generates syntactically valid standalone run script', () => {
    const ext = loadExtensionGlobals();
    const binary = new Uint8Array(1024);
    for (let i = 0; i < binary.length; i++) binary[i] = i & 0xff;

    const b64 = ext.bytesToBase64(binary);
    const decoded = ext.base64ToBytes(b64);
    expect(Array.from(decoded)).toEqual(Array.from(binary));

    const script = ext.buildStandaloneRunScript({ model3DFormat: 'obj', includeFlyingProbe: true });
    expect(() => new vm.Script(script)).not.toThrow();
    expect(script).toContain('eda.pcb_ManufactureData.getGerberFile');
    expect(script).toContain('flyingProbeTestingFile: true');
    expect(script).toContain('eda.pcb_ManufactureData.get3DFile');
    expect(script).toContain('eda.pcb_ManufactureData.getBomFile');
    expect(script).toContain('eda.pcb_ManufactureData.getPickAndPlaceFile');
  });

  it('packages a valid LCEDA Pro companion bridge v1.1.0 .eext that escapes with(sandbox) shadowing', async () => {
    const eextPath = path.join(EXT_DIR, 'bridge-eext/lceda-3d-ibom-bridge_v1.1.0.eext');
    const eextBytes = fs.readFileSync(eextPath);
    const zip = await JSZip.loadAsync(eextBytes);

    expect(zip.file('extension.json')).not.toBeNull();
    expect(zip.file('dist/index.js')).not.toBeNull();
    expect(zip.file('images/logo.png')).not.toBeNull();

    const extJson = JSON.parse(await zip.file('extension.json')!.async('text'));
    expect(extJson.uuid).toMatch(/^[a-z0-9]{32}$/);
    expect(extJson.version).toBe('1.1.0');
    expect(extJson.entry).toBe('./dist/index');
    expect(extJson.activationEvents?.onStartupFinished).toBe(true);

    const indexCode = await zip.file('dist/index.js')!.async('text');
    const receivedMessages: Array<Record<string, unknown>> = [];
    const realGlobal: Record<string, unknown> = {
      __LCEDA_3D_IBOM_RECEIVE__: (msg: Record<string, unknown>) => receivedMessages.push(msg),
    };
    const ctx = vm.createContext(realGlobal);

    // 模拟嘉立创 EDA with(sandbox) 遮蔽 BroadcastChannel / window / globalThis
    const wrapped = `
      const sandbox = { BroadcastChannel: undefined, window: undefined, globalThis: undefined };
      with (sandbox) {
        ${indexCode}
        globalThis; // shadowed
        __exported = edaEsbuildExportName;
      }
    `;
    vm.runInContext(wrapped, ctx);

    const exported = realGlobal.__exported as Record<string, unknown>;
    expect(typeof exported.activate).toBe('function');
    expect(typeof exported.connectBridge).toBe('function');
    expect(typeof exported.exportAllFor3DIbom).toBe('function');
    expect(typeof exported.about).toBe('function');

    // 验证桥接成功穿透 sandbox，在真实全局对象上注册 __LCEDA_3D_IBOM_BRIDGE__ 并发送 BRIDGE_READY
    const bridgeObj = realGlobal.__LCEDA_3D_IBOM_BRIDGE__ as Record<string, unknown>;
    expect(bridgeObj).toBeDefined();
    expect(bridgeObj.ready).toBe(true);
    expect(bridgeObj.version).toBe('1.1.0');
    expect(typeof bridgeObj.runExport).toBe('function');
    expect(receivedMessages.some((m) => m.type === 'BRIDGE_READY')).toBe(true);
  });
});
