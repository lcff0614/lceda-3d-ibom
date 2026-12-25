/**
 * 运行在嘉立创EDA专业版页面 MAIN World（document_start）：
 * 1. 注册全局接收口 window.__LCEDA_3D_IBOM_RECEIVE__，供伴侣 .eext 桥接与「运行脚本」零延迟直连
 * 2. 自动探测页面全局桥接 window.__LCEDA_3D_IBOM_BRIDGE__ / 同源 iframe / eda API / BroadcastChannel / postMessage
 * 3. 在“自动收集模式”下监听 Blob 下载链接，自动捕获 Gerber / 3D / BOM / 坐标文件
 */
(function () {
  'use strict';

  if (window.__LCEDA_3D_IBOM_MAIN_BRIDGE__) return;
  window.__LCEDA_3D_IBOM_MAIN_BRIDGE__ = true;

  const BRIDGE_CHANNEL = 'lceda_3d_ibom_bridge_v1';
  const PAGE_MSG_SOURCE = 'lceda-3d-ibom-ext';

  let collectorEnabled = true;
  let bridgeDetected = false;
  let bridgeVersion = null;
  let bridgeFrameSource = null;

  const blobUrlMap = new Map();
  const MAX_BLOB_ENTRIES = 40;

  function rememberBlobUrl(url, obj) {
    if (typeof url !== 'string' || !(obj instanceof Blob)) return;
    if (blobUrlMap.size >= MAX_BLOB_ENTRIES) {
      const oldestKey = blobUrlMap.keys().next().value;
      if (oldestKey) blobUrlMap.delete(oldestKey);
    }
    blobUrlMap.set(url, obj);
  }

  function postToIsolated(payload, transferables) {
    window.postMessage(
      Object.assign({ source: PAGE_MSG_SOURCE, direction: 'main-to-isolated' }, payload),
      window.location.origin,
      transferables || []
    );
  }

  // 1. Hook URL.createObjectURL / revokeObjectURL 与 <a download>.click() 以捕获 LCEDA 导出的文件
  try {
    const origCreateObjectURL = URL.createObjectURL.bind(URL);
    const origRevokeObjectURL = URL.revokeObjectURL.bind(URL);

    URL.createObjectURL = function (obj) {
      const url = origCreateObjectURL(obj);
      rememberBlobUrl(url, obj);
      return url;
    };

    URL.revokeObjectURL = function (url) {
      setTimeout(() => blobUrlMap.delete(url), 5000);
      return origRevokeObjectURL(url);
    };

    const origAnchorClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function (...args) {
      try {
        if (collectorEnabled && this.href && this.href.startsWith('blob:')) {
          const downloadName = (this.getAttribute('download') || this.download || '').trim();
          const blob = blobUrlMap.get(this.href);
          if (downloadName && blob && blob.size > 0) {
            void blob.arrayBuffer().then((buf) => {
              postToIsolated(
                {
                  type: 'CAPTURED_DOWNLOAD',
                  fileName: downloadName,
                  mimeType: blob.type || 'application/octet-stream',
                  size: blob.size,
                  buffer: buf,
                },
                [buf]
              );
            }).catch(() => {});
          }
        }
      } catch {
        // 绝不影响原页面下载行为
      }
      return origAnchorClick.apply(this, args);
    };
  } catch {
    // 忽略
  }

  function findGlobalBridgeObject() {
    const candidates = [window];
    try {
      const frames = document.querySelectorAll('iframe');
      for (const frame of frames) {
        try {
          if (frame.contentWindow) candidates.push(frame.contentWindow);
        } catch {
          // 跨域忽略
        }
      }
    } catch {
      // 忽略
    }
    for (const win of candidates) {
      try {
        const b = win.__LCEDA_3D_IBOM_BRIDGE__;
        if (b && b.ready && typeof b.runExport === 'function') {
          return b;
        }
      } catch {
        // 忽略
      }
    }
    return null;
  }

  function findDirectEdaApi() {
    const candidates = [window];
    try {
      const frames = document.querySelectorAll('iframe');
      for (const frame of frames) {
        try {
          if (frame.contentWindow) candidates.push(frame.contentWindow);
        } catch {
          // 跨域忽略
        }
      }
    } catch {
      // 忽略
    }

    for (const win of candidates) {
      try {
        const api = win.eda;
        if (api && typeof api === 'object' && api.pcb_ManufactureData) {
          return api;
        }
      } catch {
        // 忽略
      }
    }
    return null;
  }

  async function runDirectEdaExport(api, requestId, options) {
    const cfg = options || {};
    const warnings = [];

    try {
      const doc = api.dmt_SelectControl?.getCurrentDocumentInfo
        ? await api.dmt_SelectControl.getCurrentDocumentInfo().catch(() => null)
        : null;

      if (doc && typeof doc.documentType === 'number' && doc.documentType !== 3) {
        postToIsolated({
          type: 'EXPORT_ERROR',
          requestId,
          error: '当前激活标签页不是 PCB 画布，请先切换到 PCB 页面后再点击导出',
        });
        return;
      }

      const proj = api.dmt_Project?.getCurrentProjectInfo
        ? await api.dmt_Project.getCurrentProjectInfo().catch(() => null)
        : null;
      const pcb = api.dmt_Pcb?.getCurrentPcbInfo
        ? await api.dmt_Pcb.getCurrentPcbInfo().catch(() => null)
        : null;

      const projectName = proj?.friendlyName || proj?.name || pcb?.name || 'PCB';
      const pcbName = pcb?.name || projectName;
      const safeName = String(pcbName).replace(/[\\/:*?"<>|\s]+/g, '_') || 'PCB';
      const dateStr = new Date().toISOString().slice(0, 10);

      postToIsolated({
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
        postToIsolated(
          {
            type: 'EXPORT_FILE',
            requestId,
            slot,
            name: file.name || fallbackName,
            mimeType: file.type || 'application/octet-stream',
            buffer: buf,
          },
          [buf]
        );
      };

      if (cfg.includeGerber !== false) {
        postToIsolated({
          type: 'EXPORT_PROGRESS',
          requestId,
          step: 'gerber',
          text: '正在导出 Gerber 制板文件（含钻孔与飞针焊盘）...',
        });
        const gerberFile = await api.pcb_ManufactureData.getGerberFile(
          `Gerber_${safeName}_${dateStr}`,
          undefined,
          'mm',
          undefined,
          {
            metallicDrillingInformation: true,
            nonMetallicDrillingInformation: true,
            drillTable: false,
            flyingProbeTestingFile: cfg.includeFlyingProbe !== false,
          }
        );
        await emitFile('gerber', gerberFile, `Gerber_${safeName}_${dateStr}.zip`);
      }

      if (cfg.include3D !== false) {
        const fmt = cfg.model3DFormat === 'step' ? 'step' : 'obj';
        postToIsolated({
          type: 'EXPORT_PROGRESS',
          requestId,
          step: 'model3d',
          text: `正在导出 3D 元件模型 (${fmt.toUpperCase()})...`,
        });
        try {
          const modelFile = await api.pcb_ManufactureData.get3DFile(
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
          warnings.push(`3D 模型导出失败（已跳过）：${err?.message || err}`);
        }
      }

      if (cfg.includeBom !== false) {
        postToIsolated({
          type: 'EXPORT_PROGRESS',
          requestId,
          step: 'bom',
          text: '正在导出 BOM 物料清单 (CSV)...',
        });
        const bomFile = await api.pcb_ManufactureData.getBomFile(
          `BOM_${safeName}_${dateStr}`,
          'csv'
        );
        await emitFile('bom', bomFile, `BOM_${safeName}_${dateStr}.csv`);
      }

      if (cfg.includeCpl !== false) {
        postToIsolated({
          type: 'EXPORT_PROGRESS',
          requestId,
          step: 'cpl',
          text: '正在导出贴片坐标文件 (CSV, mm)...',
        });
        const cplFile = await api.pcb_ManufactureData.getPickAndPlaceFile(
          `PickAndPlace_${safeName}_${dateStr}`,
          'csv',
          'mm'
        );
        await emitFile('cpl', cplFile, `PickAndPlace_${safeName}_${dateStr}.csv`);
      }

      postToIsolated({
        type: 'EXPORT_DONE',
        requestId,
        projectName,
        pcbName,
        warnings,
      });
    } catch (err) {
      postToIsolated({
        type: 'EXPORT_ERROR',
        requestId,
        error: err?.message || String(err),
      });
    }
  }

  // 统一处理来自桥接扩展 / 运行脚本的消息（来自全局直连函数、BroadcastChannel 或 postMessage）
  function handleBridgeMessage(msg, sourceWin) {
    if (!msg || msg.source !== 'lceda-bridge') return;

    if (sourceWin && sourceWin !== window) {
      bridgeFrameSource = sourceWin;
    }

    if (msg.type === 'BRIDGE_PONG' || msg.type === 'BRIDGE_READY') {
      bridgeDetected = true;
      bridgeVersion = msg.version || '1.1.0';
      postToIsolated({
        type: 'BRIDGE_STATUS',
        connected: true,
        mode: 'eext-bridge',
        version: bridgeVersion,
      });
      return;
    }

    if (
      msg.type === 'EXPORT_START' ||
      msg.type === 'EXPORT_PROGRESS' ||
      msg.type === 'EXPORT_DONE' ||
      msg.type === 'EXPORT_ERROR'
    ) {
      postToIsolated(msg);
      return;
    }

    if (msg.type === 'EXPORT_FILE' && msg.buffer instanceof ArrayBuffer) {
      postToIsolated(msg, [msg.buffer]);
    }
  }

  // 注册直连接收函数（供伴侣 .eext 和运行脚本绕过 BroadcastChannel 限制直接投递）
  window.__LCEDA_3D_IBOM_RECEIVE__ = function (msg) {
    handleBridgeMessage(msg, window);
  };

  let channel = null;
  try {
    channel = new BroadcastChannel(BRIDGE_CHANNEL);
    channel.addEventListener('message', (event) => handleBridgeMessage(event.data, null));
  } catch {
    channel = null;
  }

  function broadcastToBridge(msg) {
    const payload = Object.assign({ source: 'chrome-ext' }, msg);
    if (channel) {
      try {
        channel.postMessage(payload);
      } catch {
        // ignore
      }
    }
    try {
      window.postMessage(payload, '*');
    } catch {
      // ignore
    }
    if (bridgeFrameSource) {
      try {
        bridgeFrameSource.postMessage(payload, '*');
      } catch {
        // ignore
      }
    }
  }

  // 同时监听：
  // 1) 来自 Isolated World Content Script 的控制指令
  // 2) 来自同窗口或子 iframe 内 .eext 桥接的 postMessage
  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.source === 'lceda-bridge') {
      handleBridgeMessage(msg, event.source);
      return;
    }

    if (event.source !== window) return;
    if (msg.source !== PAGE_MSG_SOURCE || msg.direction !== 'isolated-to-main') return;

    if (msg.type === 'SET_COLLECTOR') {
      collectorEnabled = Boolean(msg.enabled);
      return;
    }

    if (msg.type === 'PING_BRIDGE') {
      const globalBridge = findGlobalBridgeObject();
      if (globalBridge) {
        bridgeDetected = true;
        bridgeVersion = globalBridge.version || '1.1.0';
        postToIsolated({
          type: 'BRIDGE_STATUS',
          connected: true,
          mode: 'eext-bridge',
          version: bridgeVersion,
        });
        return;
      }

      const directApi = findDirectEdaApi();
      if (directApi) {
        postToIsolated({
          type: 'BRIDGE_STATUS',
          connected: true,
          mode: 'direct-api',
          version: 'native',
        });
        return;
      }

      if (bridgeDetected) {
        postToIsolated({
          type: 'BRIDGE_STATUS',
          connected: true,
          mode: 'eext-bridge',
          version: bridgeVersion || '1.1.0',
        });
      }

      broadcastToBridge({ type: 'BRIDGE_PING' });

      setTimeout(() => {
        if (!bridgeDetected && !findGlobalBridgeObject() && !findDirectEdaApi()) {
          postToIsolated({
            type: 'BRIDGE_STATUS',
            connected: false,
            mode: 'collector-only',
          });
        }
      }, 450);
      return;
    }

    if (msg.type === 'RUN_AUTO_EXPORT') {
      const globalBridge = findGlobalBridgeObject();
      if (globalBridge) {
        bridgeDetected = true;
        bridgeVersion = globalBridge.version || '1.1.0';
        globalBridge.runExport(msg.requestId, msg.options);
        return;
      }

      const directApi = findDirectEdaApi();
      if (directApi) {
        void runDirectEdaExport(directApi, msg.requestId, msg.options);
        return;
      }

      if (bridgeDetected) {
        broadcastToBridge({
          type: 'EXPORT_REQUEST',
          requestId: msg.requestId,
          options: msg.options,
        });
        return;
      }

      // 最后再尝试一次即时探测
      let responded = false;
      const checkAndDispatch = () => {
        const b = findGlobalBridgeObject();
        if (b && !responded) {
          responded = true;
          bridgeDetected = true;
          bridgeVersion = b.version || '1.1.0';
          b.runExport(msg.requestId, msg.options);
          return true;
        }
        return false;
      };
      if (checkAndDispatch()) return;

      const onTempMsg = (ev) => {
        if (ev.data?.source === 'lceda-bridge' && (ev.data?.type === 'BRIDGE_PONG' || ev.data?.type === 'BRIDGE_READY')) {
          if (responded) return;
          responded = true;
          bridgeDetected = true;
          bridgeVersion = ev.data.version || '1.1.0';
          cleanup();
          broadcastToBridge({
            type: 'EXPORT_REQUEST',
            requestId: msg.requestId,
            options: msg.options,
          });
        }
      };
      const cleanup = () => {
        window.removeEventListener('message', onTempMsg);
        if (channel) channel.removeEventListener('message', onTempMsg);
      };
      window.addEventListener('message', onTempMsg);
      if (channel) channel.addEventListener('message', onTempMsg);
      broadcastToBridge({ type: 'BRIDGE_PING' });

      setTimeout(() => {
        cleanup();
        if (!responded && !checkAndDispatch()) {
          postToIsolated({
            type: 'BRIDGE_UNAVAILABLE',
            requestId: msg.requestId,
          });
        }
      }, 600);
    }
  });
})();
