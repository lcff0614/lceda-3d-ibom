/**
 * Chrome 扩展各层共享协议、默认配置、工具函数与「运行脚本」生成器
 */
(function (root) {
  'use strict';

  const BRIDGE_CHANNEL = 'lceda_3d_ibom_bridge_v1';
  const PAGE_MSG_SOURCE = 'lceda-3d-ibom-ext';
  const SETTINGS_KEY = 'lceda_3d_ibom_settings_v1';
  const TRANSFER_PORT_NAME = 'lceda-3d-ibom-transfer';
  const TRANSFER_CHUNK_BYTES = 384 * 1024; // 384KB raw -> ~512KB base64 per chunk

  const DEFAULT_SETTINGS = {
    targetAppUrl: 'https://lcff0614.github.io/lceda-3d-ibom/',
    includeGerber: true,
    includeFlyingProbe: true,
    include3D: true,
    model3DFormat: 'obj', // 'obj' | 'step'
    includeBom: true,
    includeCpl: true,
    outputMode: 'zip', // 'zip' | 'separate'
    autoOpenTarget: true,
    downloadLocally: true,
  };

  function sanitizeFilePart(name, fallback) {
    const clean = String(name || '')
      .trim()
      .replace(/[\\/:*?"<>|]+/g, '_')
      .replace(/\s+/g, '_')
      .replace(/^_+|_+$/g, '');
    return clean || fallback || 'PCB';
  }

  function formatDateStamp(date) {
    const d = date instanceof Date ? date : new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function formatSize(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    if (bytes < 1024) return `${Math.round(bytes)} B`;
    const kb = bytes / 1024;
    if (kb < 1024) return `${kb < 10 ? kb.toFixed(2) : kb.toFixed(1)} KB`;
    const mb = kb / 1024;
    return `${mb < 10 ? mb.toFixed(2) : mb.toFixed(1)} MB`;
  }

  function bytesToBase64(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let binary = '';
    const sliceSize = 0x8000;
    for (let i = 0; i < u8.length; i += sliceSize) {
      const sub = u8.subarray(i, Math.min(i + sliceSize, u8.length));
      binary += String.fromCharCode.apply(null, sub);
    }
    return btoa(binary);
  }

  function base64ToBytes(b64) {
    const binary = atob(b64);
    const len = binary.length;
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }

  /**
   * 生成可在嘉立创EDA专业版「高级 -> 运行脚本」直接运行的一键导出脚本（免装 .eext）
   * 脚本会穿透 with(sandbox) 取得真实页面 window，调用官方 eda.pcb_ManufactureData 导出全部文件，
   * 并直接回传给 Chrome 插件打包与自动打开 PCB 3D 焊接助手！
   */
  function buildStandaloneRunScript(opts) {
    const cfg = Object.assign({}, DEFAULT_SETTINGS, opts || {});
    const modelFmt = cfg.model3DFormat === 'step' ? 'step' : 'obj';
    return `// 嘉立创EDA 专业版 -> PCB 3D 焊接助手 一键导出脚本（搭配 Chrome 插件使用）
// 使用方式：在 PCB 画布打开「高级 -> 运行脚本」，粘贴本代码并点击运行
(async () => {
  const realWin = (() => {
    try { return new Function('return this')(); } catch {}
    try { return (0, eval)('this'); } catch {}
    try { return globalThis; } catch {}
    return typeof window !== 'undefined' ? window : undefined;
  })();
  const BC = realWin && realWin.BroadcastChannel;
  const ch = typeof BC === 'function' ? new BC(${JSON.stringify(BRIDGE_CHANNEL)}) : null;
  const reqId = 'script_' + Date.now();
  const post = (msg) => {
    const payload = Object.assign({ source: 'lceda-bridge', requestId: reqId }, msg);
    if (realWin && typeof realWin.__LCEDA_3D_IBOM_RECEIVE__ === 'function') {
      try { realWin.__LCEDA_3D_IBOM_RECEIVE__(payload); return; } catch {}
    }
    if (ch) {
      try { ch.postMessage(payload); return; } catch {}
    }
    if (realWin && typeof realWin.postMessage === 'function') {
      try { realWin.postMessage(payload, '*'); } catch {}
    }
  };
  try {
    const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
    if (!doc || doc.documentType !== 3) {
      post({ type: 'EXPORT_ERROR', error: '请先切换到 PCB 画布标签页再运行导出脚本' });
      eda.sys_ToastMessage?.showMessage?.('请先打开 PCB 画布再运行导出脚本', 'warn');
      return;
    }
    const proj = await eda.dmt_Project.getCurrentProjectInfo().catch(() => null);
    const pcb = await eda.dmt_Pcb.getCurrentPcbInfo().catch(() => null);
    const baseName = (pcb?.name || proj?.friendlyName || proj?.name || 'PCB').replace(/[\\\\/:*?"<>|\\s]+/g, '_');
    const dateStr = new Date().toISOString().slice(0, 10);
    const warnings = [];
    const sendFile = async (slot, file, fallbackName) => {
      if (!file) { warnings.push(slot + ' 未返回文件'); return; }
      const buf = await file.arrayBuffer();
      post({ type: 'EXPORT_FILE', slot, name: file.name || fallbackName, mimeType: file.type || 'application/octet-stream', buffer: buf });
    };
    post({ type: 'EXPORT_START', projectName: proj?.friendlyName || proj?.name || baseName, pcbName: pcb?.name || baseName });
    ${cfg.includeGerber ? `post({ type: 'EXPORT_PROGRESS', step: 'gerber', text: '正在导出 Gerber 制板文件（含飞针焊盘数据）...' });
    const gerberFile = await eda.pcb_ManufactureData.getGerberFile(
      'Gerber_' + baseName + '_' + dateStr,
      undefined,
      'mm',
      undefined,
      { metallicDrillingInformation: true, nonMetallicDrillingInformation: true, drillTable: false, flyingProbeTestingFile: ${Boolean(cfg.includeFlyingProbe)} }
    );
    await sendFile('gerber', gerberFile, 'Gerber_' + baseName + '_' + dateStr + '.zip');` : ''}
    ${cfg.include3D ? `post({ type: 'EXPORT_PROGRESS', step: 'model3d', text: '正在导出 3D 元件模型 (${modelFmt.toUpperCase()})...' });
    const modelFile = await eda.pcb_ManufactureData.get3DFile(
      '3D_' + baseName + '_' + dateStr,
      '${modelFmt}',
      ['Component Model'],
      'Outfit',
      true
    ).catch((e) => { warnings.push('3D 导出跳过: ' + (e?.message || e)); return undefined; });
    await sendFile('model3d', modelFile, '3D_' + baseName + '_' + dateStr + '.${modelFmt === 'step' ? 'step' : 'zip'}');` : ''}
    ${cfg.includeBom ? `post({ type: 'EXPORT_PROGRESS', step: 'bom', text: '正在导出 BOM 清单 (CSV)...' });
    const bomFile = await eda.pcb_ManufactureData.getBomFile('BOM_' + baseName + '_' + dateStr, 'csv');
    await sendFile('bom', bomFile, 'BOM_' + baseName + '_' + dateStr + '.csv');` : ''}
    ${cfg.includeCpl ? `post({ type: 'EXPORT_PROGRESS', step: 'cpl', text: '正在导出坐标文件 (CSV, mm)...' });
    const cplFile = await eda.pcb_ManufactureData.getPickAndPlaceFile('PickAndPlace_' + baseName + '_' + dateStr, 'csv', 'mm');
    await sendFile('cpl', cplFile, 'PickAndPlace_' + baseName + '_' + dateStr + '.csv');` : ''}
    post({ type: 'EXPORT_DONE', projectName: proj?.friendlyName || proj?.name || baseName, pcbName: pcb?.name || baseName, warnings });
    eda.sys_ToastMessage?.showMessage?.('全部文件已发送到 Chrome 插件！', 'success');
  } catch (err) {
    post({ type: 'EXPORT_ERROR', error: err?.message || String(err) });
    eda.sys_ToastMessage?.showMessage?.('导出失败: ' + (err?.message || err), 'error');
  } finally {
    if (ch) setTimeout(() => { try { ch.close(); } catch {} }, 1500);
  }
})();`;
  }

  const ns = (root.LCEDA3DExt = root.LCEDA3DExt || {});
  ns.BRIDGE_CHANNEL = BRIDGE_CHANNEL;
  ns.PAGE_MSG_SOURCE = PAGE_MSG_SOURCE;
  ns.SETTINGS_KEY = SETTINGS_KEY;
  ns.TRANSFER_PORT_NAME = TRANSFER_PORT_NAME;
  ns.TRANSFER_CHUNK_BYTES = TRANSFER_CHUNK_BYTES;
  ns.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
  ns.sanitizeFilePart = sanitizeFilePart;
  ns.formatDateStamp = formatDateStamp;
  ns.formatSize = formatSize;
  ns.bytesToBase64 = bytesToBase64;
  ns.base64ToBytes = base64ToBytes;
  ns.buildStandaloneRunScript = buildStandaloneRunScript;
})(typeof globalThis !== 'undefined' ? globalThis : self);
