/**
 * 嘉立创 EDA 专业版伴侣桥接扩展（配合 Chrome 扩展「嘉立创 EDA 一键导出助手」使用）
 * 严格遵循官方 esbuild IIFE 输出约定 (globalName: edaEsbuildExportName)
 */
// oxlint-disable-next-line no-unused-vars
var edaEsbuildExportName = (() => {
  const BRIDGE_CHANNEL = 'lceda_3d_ibom_bridge_v1';
  const BRIDGE_VERSION = '1.0.0';
  let channel = null;

  function postBridge(payload) {
    if (!channel) return;
    try {
      channel.postMessage(Object.assign({ source: 'lceda-bridge', version: BRIDGE_VERSION }, payload));
    } catch {
      // 忽略通道已关闭异常
    }
  }

  function sanitizeName(name) {
    return String(name || 'PCB')
      .trim()
      .replace(/[\\/:*?"<>|\s]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'PCB';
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
    const exportedFiles = [];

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
        exportedFiles.push(file);
        const buf = await file.arrayBuffer();
        postBridge({
          type: 'EXPORT_FILE',
          requestId,
          slot,
          name: file.name || fallbackName,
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

      postBridge({
        type: 'EXPORT_DONE',
        requestId,
        projectName,
        pcbName,
        warnings,
      });

      // 若用户直接从 EDA 顶部菜单触发且未安装 Chrome 扩展，也能直接逐个保存文件
      if (triggerSaveFallback && !channel && eda.sys_FileSystem?.saveFile) {
        for (const f of exportedFiles) {
          await eda.sys_FileSystem.saveFile(f);
        }
      }

      eda.sys_ToastMessage?.showMessage?.(
        `已导出 ${exportedFiles.length} 个文件并发送到 Chrome 导出助手`,
        'success'
      );
    } catch (err) {
      const msg = err?.message || String(err);
      postBridge({ type: 'EXPORT_ERROR', requestId, error: msg });
      eda.sys_ToastMessage?.showMessage?.(`一键导出失败：${msg}`, 'error');
    }
  }

  function ensureChannel() {
    if (channel || typeof BroadcastChannel === 'undefined') return;
    try {
      channel = new BroadcastChannel(BRIDGE_CHANNEL);
      channel.addEventListener('message', (event) => {
        const msg = event.data;
        if (!msg || msg.source !== 'chrome-ext') return;
        if (msg.type === 'BRIDGE_PING') {
          postBridge({
            type: 'BRIDGE_PONG',
            hasPcbApi: Boolean(typeof eda !== 'undefined' && eda.pcb_ManufactureData),
          });
        } else if (msg.type === 'EXPORT_REQUEST') {
          void runExport(msg.requestId || `req_${Date.now()}`, msg.options, false);
        }
      });
      postBridge({ type: 'BRIDGE_READY' });
    } catch {
      channel = null;
    }
  }

  function activate() {
    ensureChannel();
  }

  function exportAllFor3DIbom() {
    ensureChannel();
    void runExport(`menu_${Date.now()}`, undefined, true);
  }

  function about() {
    eda.sys_Dialog?.showInformationMessage?.(
      `PCB 3D 焊接助手一键导出桥接 v${BRIDGE_VERSION}\n安装本桥接后，可直接通过 Chrome 扩展一键导出 Gerber（含飞针焊盘）、3D 模型、BOM 与坐标文件，并自动打开 PCB 3D 焊接助手。`,
      '关于 PCB 3D 焊接助手桥接'
    );
  }

  return {
    activate,
    exportAllFor3DIbom,
    about,
  };
})();
