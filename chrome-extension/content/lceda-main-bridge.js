/**
 * 运行在嘉立创EDA专业版页面 MAIN World（document_start）：
 * 1. 自动探测页面或同源 iframe 内的 `eda` 扩展 API 对象
 * 2. 通过 BroadcastChannel('lceda_3d_ibom_bridge_v1') 与可选伴侣 .eext / 独立运行脚本零拷贝通信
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

  // 记录最近的 blob: URL -> Blob，供下载捕获时直接读取，限制数量防止内存泄漏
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
      // 延迟清理，确保 click 同步/微任务钩子能完成读取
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
    // 若浏览器锁定原型链则安静跳过
  }

  // 2. 尝试在主窗口或同源 iframe 中直接探测 eda API
  function findDirectEdaApi() {
    const candidates = [window];
    try {
      const frames = document.querySelectorAll('iframe');
      for (const frame of frames) {
        try {
          if (frame.contentWindow) candidates.push(frame.contentWindow);
        } catch {
          // 跨域 iframe 忽略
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

  // 3. 当直接拿到 eda API 时，执行完整官方 4 合 1 导出流程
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

  // 4. BroadcastChannel：连接伴侣 .eext 扩展或用户在「运行脚本」中执行的脚本
  let channel = null;
  try {
    channel = new BroadcastChannel(BRIDGE_CHANNEL);
    channel.addEventListener('message', (event) => {
      const msg = event.data;
      if (!msg || msg.source !== 'lceda-bridge') return;

      if (msg.type === 'BRIDGE_PONG' || msg.type === 'BRIDGE_READY') {
        bridgeDetected = true;
        bridgeVersion = msg.version || '1.0.0';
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
    });
  } catch {
    channel = null;
  }

  // 5. 接收来自 Chrome 插件 Isolated World 的控制指令
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || msg.source !== PAGE_MSG_SOURCE || msg.direction !== 'isolated-to-main') return;

    if (msg.type === 'SET_COLLECTOR') {
      collectorEnabled = Boolean(msg.enabled);
      return;
    }

    if (msg.type === 'PING_BRIDGE') {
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
          version: bridgeVersion || '1.0.0',
        });
      }
      if (channel) {
        channel.postMessage({ source: 'chrome-ext', type: 'BRIDGE_PING' });
      }
      // 若短时间内无桥接响应，告知前端当前处于未连接桥接状态
      setTimeout(() => {
        if (!bridgeDetected && !findDirectEdaApi()) {
          postToIsolated({
            type: 'BRIDGE_STATUS',
            connected: false,
            mode: 'collector-only',
          });
        }
      }, 400);
      return;
    }

    if (msg.type === 'RUN_AUTO_EXPORT') {
      const directApi = findDirectEdaApi();
      if (directApi) {
        void runDirectEdaExport(directApi, msg.requestId, msg.options);
        return;
      }
      if (bridgeDetected && channel) {
        channel.postMessage({
          source: 'chrome-ext',
          type: 'EXPORT_REQUEST',
          requestId: msg.requestId,
          options: msg.options,
        });
        return;
      }
      // 再尝试一次即时探测
      if (channel) {
        let responded = false;
        const onTemp = (ev) => {
          if (ev.data?.source === 'lceda-bridge' && ev.data?.type === 'BRIDGE_PONG') {
            responded = true;
            bridgeDetected = true;
            bridgeVersion = ev.data.version || '1.0.0';
            channel.removeEventListener('message', onTemp);
            channel.postMessage({
              source: 'chrome-ext',
              type: 'EXPORT_REQUEST',
              requestId: msg.requestId,
              options: msg.options,
            });
          }
        };
        channel.addEventListener('message', onTemp);
        channel.postMessage({ source: 'chrome-ext', type: 'BRIDGE_PING' });
        setTimeout(() => {
          channel.removeEventListener('message', onTemp);
          if (!responded) {
            postToIsolated({
              type: 'BRIDGE_UNAVAILABLE',
              requestId: msg.requestId,
            });
          }
        }, 500);
      } else {
        postToIsolated({
          type: 'BRIDGE_UNAVAILABLE',
          requestId: msg.requestId,
        });
      }
    }
  });
})();
