/**
 * 嘉立创 EDA 专业版伴侣桥接扩展 v1.1.0（配合 Chrome 扩展「嘉立创 EDA 一键导出助手」使用）
 * 严格遵循官方 esbuild IIFE 输出约定 (globalName: edaEsbuildExportName)
 *
 * 关键实现：嘉立创 EDA 专业版在 with(sandbox) 中执行扩展脚本，会遮蔽 window / BroadcastChannel；
 * 本桥接参照官方 eext-run-api-gateway 的方式通过 getRealGlobal() 获取真实页面 window，
 * 同时注册 3 条通信通道（window 全局句柄 + BroadcastChannel + postMessage），
 * 确保 Chrome 扩展能秒级检测到本桥接并完成零拷贝文件导出。
 */
// oxlint-disable-next-line no-unused-vars
var edaEsbuildExportName = (() => {
  const BRIDGE_CHANNEL = 'lceda_3d_ibom_bridge_v1';
  const BRIDGE_VERSION = '1.1.0';
  let channel = null;
  let msgBound = false;
  let realWinCache = null;

  function getRealGlobal() {
    if (realWinCache) return realWinCache;
    try {
      // 参照官方 eext-run-api-gateway：穿透 with(sandbox) 取得真实页面全局对象
      const g = new Function('return this')();
      if (g) {
        realWinCache = g;
        return g;
      }
    } catch {
      // ignore
    }
    try {
      if (typeof globalThis !== 'undefined') return globalThis;
    } catch {
      // ignore
    }
    try {
      if (typeof window !== 'undefined') return window;
    } catch {
      // ignore
    }
    return null;
  }

  function postBridge(payload) {
    const msg = Object.assign({ source: 'lceda-bridge', version: BRIDGE_VERSION }, payload);
    const realWin = getRealGlobal();

    // 通道 1：直接调用 Chrome 插件 MAIN World 注册的接收函数（零延迟、不受 BroadcastChannel 限制）
    if (realWin && typeof realWin.__LCEDA_3D_IBOM_RECEIVE__ === 'function') {
      try {
        realWin.__LCEDA_3D_IBOM_RECEIVE__(msg);
        return true;
      } catch {
        // 回退后续通道
      }
    }

    // 通道 2：BroadcastChannel
    let sent = false;
    if (channel) {
      try {
        channel.postMessage(msg);
        sent = true;
      } catch {
        // ignore
      }
    }

    // 通道 3：window.postMessage / window.top.postMessage
    if (!sent && realWin) {
      try {
        if (typeof realWin.postMessage === 'function') {
          realWin.postMessage(msg, '*');
          sent = true;
        }
      } catch {
        // ignore
      }
      try {
        if (realWin.top && realWin.top !== realWin && typeof realWin.top.postMessage === 'function') {
          realWin.top.postMessage(msg, '*');
          sent = true;
        }
      } catch {
        // ignore
      }
    }
    return sent;
  }

  function sanitizeName(name) {
    return (
      String(name || 'PCB')
        .trim()
        .replace(/[\\/:*?"<>|\s]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'PCB'
    );
  }

  // 内置轻量标准 Store ZIP 打包器（用于用户直接点 EDA 菜单且未装 Chrome 插件时也能一键保存单包 ZIP）
  function buildSimpleZip(entries) {
    const crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      crcTable[i] = c >>> 0;
    }
    const crc32 = (u8) => {
      let c = 0xffffffff;
      for (let i = 0; i < u8.length; i++) c = crcTable[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
      return (c ^ 0xffffffff) >>> 0;
    };
    const enc = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    let offset = 0;
    const now = new Date();
    const dosTime = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | ((now.getSeconds() >> 1) & 31);
    const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 127) << 9) | (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);

    for (const item of entries) {
      const nameBytes = enc.encode(item.name);
      const data = item.bytes;
      const sum = crc32(data);
      const sz = data.length;

      const lh = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true);
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, sum, true);
      lv.setUint32(18, sz, true);
      lv.setUint32(22, sz, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      lh.set(nameBytes, 30);
      localParts.push(lh, data);

      const ch = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, sum, true);
      cv.setUint32(20, sz, true);
      cv.setUint32(24, sz, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);
      centralParts.push(ch);

      offset += lh.length + sz;
    }

    let cSize = 0;
    for (const c of centralParts) cSize += c.length;
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, centralParts.length, true);
    ev.setUint16(10, centralParts.length, true);
    ev.setUint32(12, cSize, true);
    ev.setUint32(16, offset, true);

    const out = new Uint8Array(offset + cSize + 22);
    let pos = 0;
    for (const p of localParts) { out.set(p, pos); pos += p.length; }
    for (const c of centralParts) { out.set(c, pos); pos += c.length; }
    out.set(eocd, pos);
    return out;
  }

  async function runExport(requestId, options, triggerSaveFallback) {
    const cfg = Object.assign(
      {
        includeGerber: true,
        includeFlyingProbe: true,
        include3D: true,
        model3DFormat: 'obj',
        includeBom: true,
        includeCpl: true,
      },
      options || {}
    );
    const warnings = [];
    const collectedEntries = [];

    try {
      const doc = eda.dmt_SelectControl?.getCurrentDocumentInfo
        ? await eda.dmt_SelectControl.getCurrentDocumentInfo().catch(() => null)
        : null;
      if (doc && typeof doc.documentType === 'number' && doc.documentType !== 3) {
        const msg = '当前未处于 PCB 画布，请先切换到 PCB 标签页后再执行一键导出';
        postBridge({ type: 'EXPORT_ERROR', requestId, error: msg });
        eda.sys_ToastMessage?.showMessage?.(msg, 'warn');
        return;
      }

      const proj = eda.dmt_Project?.getCurrentProjectInfo
        ? await eda.dmt_Project.getCurrentProjectInfo().catch(() => null)
        : null;
      const pcb = eda.dmt_Pcb?.getCurrentPcbInfo
        ? await eda.dmt_Pcb.getCurrentPcbInfo().catch(() => null)
        : null;

      const projectName = proj?.friendlyName || proj?.name || pcb?.name || 'PCB';
      const pcbName = pcb?.name || projectName;
      const safeName = sanitizeName(pcbName);
      const dateStr = new Date().toISOString().slice(0, 10);

      postBridge({
        type: 'EXPORT_START',
        requestId,
        projectName,
        pcbName,
      });

      const emitFile = async (slot, file, fallbackName) => {
        if (!file) {
          warnings.push(`${slot} 未生成文件`);
          return;
        }
        const buf = await file.arrayBuffer();
        const fileName = file.name || fallbackName;
        collectedEntries.push({ name: fileName, bytes: new Uint8Array(buf.slice(0)) });
        postBridge({
          type: 'EXPORT_FILE',
          requestId,
          slot,
          name: fileName,
          mimeType: file.type || 'application/octet-stream',
          buffer: buf,
        });
      };

      if (cfg.includeGerber) {
        postBridge({
          type: 'EXPORT_PROGRESS',
          requestId,
          step: 'gerber',
          text: '正在导出 Gerber 制板文件（含钻孔与飞针焊盘）...',
        });
        const gerberFile = await eda.pcb_ManufactureData.getGerberFile(
          `Gerber_${safeName}_${dateStr}`,
          undefined,
          'mm',
          undefined,
          {
            metallicDrillingInformation: true,
            nonMetallicDrillingInformation: true,
            drillTable: false,
            flyingProbeTestingFile: Boolean(cfg.includeFlyingProbe),
          }
        );
        await emitFile('gerber', gerberFile, `Gerber_${safeName}_${dateStr}.zip`);
      }

      if (cfg.include3D) {
        const fmt = cfg.model3DFormat === 'step' ? 'step' : 'obj';
        postBridge({
          type: 'EXPORT_PROGRESS',
          requestId,
          step: 'model3d',
          text: `正在导出 3D 元件模型 (${fmt.toUpperCase()})...`,
        });
        try {
          const modelFile = await eda.pcb_ManufactureData.get3DFile(
            `3D_${safeName}_${dateStr}`,
            fmt,
            ['Component Model'],
            'Outfit',
            true
          );
          await emitFile(
            'model3d',
            modelFile,
            `3D_${safeName}_${dateStr}.${fmt === 'step' ? 'step' : 'zip'}`
          );
        } catch (err) {
          warnings.push(`3D 模型导出跳过：${err?.message || err}`);
        }
      }

      if (cfg.includeBom) {
        postBridge({
          type: 'EXPORT_PROGRESS',
          requestId,
          step: 'bom',
          text: '正在导出 BOM 清单 (CSV)...',
        });
        const bomFile = await eda.pcb_ManufactureData.getBomFile(
          `BOM_${safeName}_${dateStr}`,
          'csv'
        );
        await emitFile('bom', bomFile, `BOM_${safeName}_${dateStr}.csv`);
      }

      if (cfg.includeCpl) {
        postBridge({
          type: 'EXPORT_PROGRESS',
          requestId,
          step: 'cpl',
          text: '正在导出坐标文件 (CSV, mm)...',
        });
        const cplFile = await eda.pcb_ManufactureData.getPickAndPlaceFile(
          `PickAndPlace_${safeName}_${dateStr}`,
          'csv',
          'mm'
        );
        await emitFile('cpl', cplFile, `PickAndPlace_${safeName}_${dateStr}.csv`);
      }

      const deliveredToExt = postBridge({
        type: 'EXPORT_DONE',
        requestId,
        projectName,
        pcbName,
        warnings,
      });

      const realWin = getRealGlobal();
      const hasChromeExt = Boolean(realWin && typeof realWin.__LCEDA_3D_IBOM_RECEIVE__ === 'function');

      // 若用户直接从 EDA 顶部菜单点击导出且未安装 Chrome 扩展，直接打包为单个 ZIP 保存本地
      if (triggerSaveFallback && (!hasChromeExt || !deliveredToExt) && collectedEntries.length > 0 && eda.sys_FileSystem?.saveFile) {
        const zipBytes = buildSimpleZip(collectedEntries);
        const zipFile = new File([zipBytes], `PCB3D_${safeName}_${dateStr}.zip`, {
          type: 'application/zip',
        });
        await eda.sys_FileSystem.saveFile(zipFile);
      }

      eda.sys_ToastMessage?.showMessage?.(
        hasChromeExt
          ? `已导出 ${collectedEntries.length} 个文件并发送到 Chrome 导出助手`
          : `已打包导出 ${collectedEntries.length} 个文件为 PCB3D_${safeName}_${dateStr}.zip`,
        'success'
      );
    } catch (err) {
      const msg = err?.message || String(err);
      postBridge({ type: 'EXPORT_ERROR', requestId, error: msg });
      eda.sys_ToastMessage?.showMessage?.(`一键导出失败：${msg}`, 'error');
    }
  }

  function handleIncoming(msg) {
    if (!msg || msg.source !== 'chrome-ext') return;
    if (msg.type === 'BRIDGE_PING') {
      postBridge({
        type: 'BRIDGE_PONG',
        hasPcbApi: Boolean(typeof eda !== 'undefined' && eda.pcb_ManufactureData),
      });
    } else if (msg.type === 'EXPORT_REQUEST') {
      void runExport(msg.requestId || `req_${Date.now()}`, msg.options, false);
    }
  }

  function initBridge() {
    const realWin = getRealGlobal();

    // 通道 1：在真实页面 window 上注册全局桥接对象，Chrome 插件 MAIN World 可直接发现并调用
    if (realWin) {
      try {
        realWin.__LCEDA_3D_IBOM_BRIDGE__ = {
          version: BRIDGE_VERSION,
          ready: true,
          hasPcbApi: () => Boolean(typeof eda !== 'undefined' && eda.pcb_ManufactureData),
          runExport: (reqId, opts) => void runExport(reqId || `req_${Date.now()}`, opts, false),
        };
      } catch {
        // ignore
      }
    }

    // 通道 2：真实 window.BroadcastChannel
    if (!channel && realWin && typeof realWin.BroadcastChannel === 'function') {
      try {
        channel = new realWin.BroadcastChannel(BRIDGE_CHANNEL);
        channel.addEventListener('message', (event) => handleIncoming(event.data));
      } catch {
        channel = null;
      }
    }

    // 通道 3：真实 window message 事件监听
    if (!msgBound && realWin && typeof realWin.addEventListener === 'function') {
      try {
        realWin.addEventListener('message', (event) => handleIncoming(event.data));
        msgBound = true;
      } catch {
        // ignore
      }
    }

    postBridge({
      type: 'BRIDGE_READY',
      hasPcbApi: Boolean(typeof eda !== 'undefined' && eda.pcb_ManufactureData),
    });
  }

  // 模块加载时立即初始化，不等待菜单点击
  try {
    initBridge();
  } catch {
    // ignore
  }

  function activate() {
    initBridge();
  }

  function connectBridge() {
    initBridge();
    const realWin = getRealGlobal();
    const linked = Boolean(realWin && typeof realWin.__LCEDA_3D_IBOM_RECEIVE__ === 'function');
    eda.sys_ToastMessage?.showMessage?.(
      linked
        ? `Chrome 插件桥接已连接 (v${BRIDGE_VERSION})，可直接点击右下角浮窗一键导出`
        : `桥接已激活 (v${BRIDGE_VERSION})，如尚未看到 Chrome 插件请刷新页面`,
      'success'
    );
  }

  function exportAllFor3DIbom() {
    initBridge();
    void runExport(`menu_${Date.now()}`, undefined, true);
  }

  function about() {
    initBridge();
    eda.sys_Dialog?.showInformationMessage?.(
      `PCB 3D 焊接助手一键导出桥接 v${BRIDGE_VERSION}\n安装本桥接后，可直接通过 Chrome 扩展一键导出 Gerber（含飞针焊盘）、3D 模型、BOM 与坐标文件，并自动打开 PCB 3D 焊接助手。\n也可直接在顶部菜单「PCB 3D 导出 → 一键导出至 3D 焊接助手」导出完整压缩包。`,
      '关于 PCB 3D 焊接助手桥接'
    );
  }

  return {
    activate,
    connectBridge,
    exportAllFor3DIbom,
    about,
  };
})();
