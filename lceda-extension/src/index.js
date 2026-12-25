/**
 * 嘉立创 EDA 专业版官方扩展：PCB 3D 焊接助手 · 一键导出 (v2.0.1)
 *
 * 无需任何 Chrome 浏览器扩展，也无需开启「外部交互」权限，
 * 在嘉立创 EDA 专业版网页端与客户端均可一键导出：
 *   1. Gerber 制板文件（含钻孔 + FlyingProbeTesting.json 飞针焊盘数据）
 *   2. 3D 元件模型（OBJ.zip 或 STEP）
 *   3. BOM 物料清单 (.csv)
 *   4. 贴片坐标文件 (.csv, mm)
 * 并自动打包为单个标准 ZIP 文件 PCB3D_<PCB名>_<日期>.zip 保存到本地，
 * 直接拖入 PCB 3D 焊接助手 (https://lcff0614.github.io/lceda-3d-ibom/) 即可打开！
 */
// oxlint-disable-next-line no-unused-vars
var edaEsbuildExportName = (() => {
  const EXT_VERSION = '2.0.1';
  const HELPER_URL = 'https://lcff0614.github.io/lceda-3d-ibom/';
  const PANEL_ID = 'lceda-3d-ibom-export-panel';
  const PROGRESS_TOAST_ID = 'lceda-3d-ibom-export-progress';
  const TOPIC_EXPORT_CMD = 'lceda-3d-ibom:export-cmd';
  const TOPIC_EXPORT_STATE = 'lceda-3d-ibom:export-state';
  const TOPIC_OPEN_WEB = 'lceda-3d-ibom:open-web';

  let busSubscribed = false;
  let exporting = false;

  // ===================== 零依赖标准 PKZIP (Store + CRC32 + UTF-8) =====================
  const CRC_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    CRC_TABLE[i] = c >>> 0;
  }

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function normalizeZipEntryName(name, usedNames) {
    let clean = String(name || 'file.bin')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
      .replace(/\.\.\//g, '');
    if (!clean) clean = 'file.bin';
    if (!usedNames.has(clean.toLowerCase())) {
      usedNames.add(clean.toLowerCase());
      return clean;
    }
    const dot = clean.lastIndexOf('.');
    const base = dot > 0 ? clean.slice(0, dot) : clean;
    const ext = dot > 0 ? clean.slice(dot) : '';
    let seq = 2;
    while (usedNames.has(`${base}_${seq}${ext}`.toLowerCase())) seq++;
    const unique = `${base}_${seq}${ext}`;
    usedNames.add(unique.toLowerCase());
    return unique;
  }

  function buildZipArchive(entries) {
    const encoder = new TextEncoder();
    const usedNames = new Set();
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    const now = new Date();
    const dosTime =
      ((now.getHours() & 0x1f) << 11) |
      ((now.getMinutes() & 0x3f) << 5) |
      ((now.getSeconds() >> 1) & 0x1f);
    const dosDate =
      (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
      (((now.getMonth() + 1) & 0x0f) << 5) |
      (now.getDate() & 0x1f);

    for (const item of entries) {
      if (!item || !item.bytes) continue;
      const data = item.bytes instanceof Uint8Array ? item.bytes : new Uint8Array(item.bytes);
      const entryName = normalizeZipEntryName(item.name, usedNames);
      const nameBytes = encoder.encode(entryName);
      const sum = crc32(data);
      const sz = data.length;

      const lh = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
      lv.setUint16(8, 0, true);      // STORE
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
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);
      centralParts.push(ch);

      offset += lh.length + sz;
    }

    let centralSize = 0;
    for (const c of centralParts) centralSize += c.length;

    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, centralParts.length, true);
    ev.setUint16(10, centralParts.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    const out = new Uint8Array(offset + centralSize + 22);
    let pos = 0;
    for (const p of localParts) {
      out.set(p, pos);
      pos += p.length;
    }
    for (const c of centralParts) {
      out.set(c, pos);
      pos += c.length;
    }
    out.set(eocd, pos);
    return out;
  }

  // ===================== 工具辅助 =====================
  function sanitizeName(name) {
    return (
      String(name || 'PCB')
        .trim()
        .replace(/[\\/:*?"<>|\s]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'PCB'
    );
  }

  /**
   * 嘉立创制造导出接口返回的 File.name 经常省略扩展名（如 "Gerber_PCB1_2026-12-25"、"PickAndPlace_PCB1_2026-12-25"），
   * 按文件魔数与槽位补齐准确扩展名，确保打包后可被 PCB 3D 焊接助手 100% 识别。
   */
  function ensureExportFileName(rawName, fallbackName, bytes, defaultExt) {
    let base = String(rawName || fallbackName || 'export').trim();
    if (!base) base = fallbackName || 'export';

    // 1. 检测 PKZIP 魔数 (50 4B 03 04 / 50 4B 05 06)
    const isZipMagic =
      bytes &&
      bytes.length >= 4 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x4b &&
      (bytes[2] === 0x03 || bytes[2] === 0x05);
    if (isZipMagic) {
      return /\.zip$/i.test(base) ? base : `${base}.zip`;
    }

    // 2. 检测 STEP 文本头 (ISO-10303-21)
    if (bytes && bytes.length >= 12) {
      let head = '';
      for (let i = 0; i < Math.min(bytes.length, 32); i++) {
        head += String.fromCharCode(bytes[i]);
      }
      if (head.includes('ISO-10303-21')) {
        return /\.(step|stp)$/i.test(base) ? base : `${base}.step`;
      }
    }

    // 3. 按槽位默认扩展名补齐（避免重复拼接如 .csv.csv）
    if (defaultExt) {
      const normExt = defaultExt.startsWith('.') ? defaultExt : `.${defaultExt}`;
      if (!base.toLowerCase().endsWith(normExt.toLowerCase())) {
        return `${base}${normExt}`;
      }
    }
    return base;
  }

  function formatSize(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    if (bytes < 1024) return `${Math.round(bytes)} B`;
    const kb = bytes / 1024;
    if (kb < 1024) return `${kb < 10 ? kb.toFixed(2) : kb.toFixed(1)} KB`;
    const mb = kb / 1024;
    return `${mb < 10 ? mb.toFixed(2) : mb.toFixed(1)} MB`;
  }

  function showToast(text, type, timerSeconds) {
    const duration = typeof timerSeconds === 'number' ? timerSeconds : 4;
    try {
      if (eda.sys_Message && typeof eda.sys_Message.showToastMessage === 'function') {
        eda.sys_Message.showToastMessage(text, type || 'info', duration);
        return;
      }
    } catch {
      // fallback
    }
    try {
      if (eda.sys_ToastMessage && typeof eda.sys_ToastMessage.showMessage === 'function') {
        eda.sys_ToastMessage.showMessage(text, type || 'info', duration);
      }
    } catch {
      // ignore
    }
  }

  // 使用非阻塞吐司提示进度，绝不使用会锁死画布的全局 showProgressBar 遮罩！
  let progressToastShown = false;

  function showProgressToast(text) {
    try {
      const canManagedToast =
        eda.sys_Message &&
        typeof eda.sys_Message.showToastMessage === 'function' &&
        typeof eda.sys_Message.updateToastMessage === 'function' &&
        typeof eda.sys_Message.closeToastMessage === 'function';
      if (canManagedToast) {
        if (progressToastShown) {
          eda.sys_Message.updateToastMessage(PROGRESS_TOAST_ID, text);
          return;
        }
        eda.sys_Message.showToastMessage(
          text,
          'info',
          0,
          undefined,
          undefined,
          undefined,
          PROGRESS_TOAST_ID
        );
        progressToastShown = true;
        return;
      }
    } catch {
      // fallback
    }
    showToast(text, 'info', 3);
  }

  function clearProgressUi() {
    if (progressToastShown) {
      progressToastShown = false;
      try {
        eda.sys_Message?.closeToastMessage?.(PROGRESS_TOAST_ID);
      } catch {
        // ignore
      }
    }
    // 防御性清理：若嘉立创内部 get3DFile / getGerberFile 残留了模态遮罩，主动销毁恢复画布操作
    try {
      eda.sys_LoadingAndProgressBar?.destroyProgressBar?.();
    } catch {
      // ignore
    }
    try {
      eda.sys_LoadingAndProgressBar?.destroyLoading?.();
    } catch {
      // ignore
    }
  }

  function publishState(payload) {
    try {
      if (eda.sys_MessageBus && typeof eda.sys_MessageBus.publish === 'function') {
        eda.sys_MessageBus.publish(TOPIC_EXPORT_STATE, payload);
      }
    } catch {
      // ignore
    }
  }

  // ===================== 核心 4 合 1 导出流程 =====================
  async function runBundleExport(options) {
    if (exporting) {
      showToast('正在导出中，请稍候...', 'warn');
      return;
    }

    const cfg = Object.assign(
      {
        includeGerber: true,
        includeFlyingProbe: true,
        include3D: true,
        model3DFormat: 'obj', // 'obj' | 'step'
        includeBom: true,
        includeCpl: true,
        outputMode: 'zip', // 'zip' | 'separate'
        openWebAfterExport: false,
      },
      options || {}
    );

    if (!cfg.includeGerber && !cfg.include3D && !cfg.includeBom && !cfg.includeCpl) {
      showToast('请至少勾选一项要导出的文件', 'warn');
      return;
    }

    exporting = true;
    const warnings = [];
    const collected = [];

    const report = (pct, step, text, extra) => {
      if (pct < 100) {
        showProgressToast(`PCB 3D 导出：${text}`);
      }
      publishState(
        Object.assign(
          {
            running: pct < 100,
            progress: pct,
            step,
            text,
            files: collected.map((f) => ({ slot: f.slot, name: f.name, size: f.bytes.length })),
            warnings: [...warnings],
          },
          extra || {}
        )
      );
    };

    try {
      // 1. 校验当前激活文档为 PCB 画布
      const doc = eda.dmt_SelectControl?.getCurrentDocumentInfo
        ? await eda.dmt_SelectControl.getCurrentDocumentInfo().catch(() => null)
        : null;
      if (doc && typeof doc.documentType === 'number' && doc.documentType !== 3) {
        const msg = '当前未处于 PCB 画布，请先切换到 PCB 标签页后再执行导出';
        showToast(msg, 'warn');
        publishState({ running: false, error: msg, files: [], warnings: [] });
        return;
      }

      const proj = eda.dmt_Project?.getCurrentProjectInfo
        ? await eda.dmt_Project.getCurrentProjectInfo().catch(() => null)
        : null;
      const pcb = eda.dmt_Pcb?.getCurrentPcbInfo
        ? await eda.dmt_Pcb.getCurrentPcbInfo().catch(() => null)
        : null;

      const rawName = pcb?.name || proj?.friendlyName || proj?.name || 'PCB';
      const safeName = sanitizeName(rawName);
      const dateStr = new Date().toISOString().slice(0, 10);

      const addExportedFile = async (slot, file, fallbackName, defaultExt) => {
        if (!file) {
          warnings.push(`${slot} 未生成文件`);
          return;
        }
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        const finalName = ensureExportFileName(file.name, fallbackName, bytes, defaultExt);
        collected.push({
          slot,
          name: finalName,
          mimeType: file.type || (finalName.endsWith('.zip') ? 'application/zip' : 'text/csv'),
          bytes,
          file,
        });
      };

      if (cfg.includeGerber) {
        report(15, 'gerber', '1/4 正在导出 Gerber 制板文件（含钻孔与飞针焊盘）...');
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
        await addExportedFile('gerber', gerberFile, `Gerber_${safeName}_${dateStr}.zip`, '.zip');
      }

      if (cfg.include3D) {
        const fmt = cfg.model3DFormat === 'step' ? 'step' : 'obj';
        report(40, 'model3d', `2/4 正在导出 3D 元件模型 (${fmt.toUpperCase()})...`);
        try {
          const modelFile = await eda.pcb_ManufactureData.get3DFile(
            `3D_${safeName}_${dateStr}`,
            fmt,
            ['Component Model'],
            'Outfit',
            true
          );
          const expectedExt = fmt === 'step' ? '.step' : '.zip';
          await addExportedFile(
            'model3d',
            modelFile,
            `3D_${safeName}_${dateStr}${expectedExt}`,
            expectedExt
          );
        } catch (err) {
          warnings.push(`3D 模型导出失败已跳过 (${err?.message || err})`);
        }
      }

      if (cfg.includeBom) {
        report(70, 'bom', '3/4 正在导出 BOM 物料清单 (CSV)...');
        const bomFile = await eda.pcb_ManufactureData.getBomFile(
          `BOM_${safeName}_${dateStr}`,
          'csv'
        );
        await addExportedFile('bom', bomFile, `BOM_${safeName}_${dateStr}.csv`, '.csv');
      }

      if (cfg.includeCpl) {
        report(85, 'cpl', '4/4 正在导出贴片坐标文件 (CSV, mm)...');
        const cplFile = await eda.pcb_ManufactureData.getPickAndPlaceFile(
          `PickAndPlace_${safeName}_${dateStr}`,
          'csv',
          'mm'
        );
        await addExportedFile('cpl', cplFile, `PickAndPlace_${safeName}_${dateStr}.csv`, '.csv');
      }

      if (collected.length === 0) {
        throw new Error('未能导出任何有效文件，请确认当前 PCB 工程已保存');
      }

      clearProgressUi();

      if (cfg.outputMode === 'separate') {
        report(94, 'save', `正在依次保存 ${collected.length} 个文件...`);
        for (const item of collected) {
          const blob = new Blob([item.bytes], { type: item.mimeType });
          await eda.sys_FileSystem.saveFile(blob, item.name);
        }
        clearProgressUi();
        const msg = `已分别导出 ${collected.length} 个文件！可直接全部拖入 PCB 3D 焊接助手`;
        report(100, 'done', msg, { done: true });
        showToast(msg, 'success', 5);
      } else {
        const zipBytes = buildZipArchive(collected);
        const suffix = cfg.include3D && cfg.model3DFormat === 'step' ? '_STEP' : '';
        const zipName = `PCB3D_${safeName}${suffix}_${dateStr}.zip`;
        const zipBlob = new Blob([zipBytes], { type: 'application/zip' });
        await eda.sys_FileSystem.saveFile(zipBlob, zipName);

        const warnNote = warnings.length > 0 ? `（注意：${warnings.join('；')}）` : '';
        const msg = `已导出 ${zipName} (${formatSize(zipBytes.length)}，含 ${collected.length} 个文件)${warnNote}`;
        report(100, 'done', msg, { done: true, zipName, zipSize: zipBytes.length });
        showToast(msg, 'success', 5);
      }

      if (cfg.openWebAfterExport) {
        open3DHelperWeb();
      }
    } catch (err) {
      const msg = err?.message || String(err);
      publishState({
        running: false,
        error: `导出失败：${msg}`,
        files: collected.map((f) => ({ slot: f.slot, name: f.name, size: f.bytes.length })),
        warnings,
      });
      showToast(`导出失败：${msg}`, 'error', 6);
    } finally {
      clearProgressUi();
      exporting = false;
    }
  }

  function subscribePanelBus() {
    if (busSubscribed) return;
    try {
      if (eda.sys_MessageBus && typeof eda.sys_MessageBus.subscribe === 'function') {
        eda.sys_MessageBus.subscribe(TOPIC_EXPORT_CMD, (opts) => {
          void runBundleExport(opts);
        });
        eda.sys_MessageBus.subscribe(TOPIC_OPEN_WEB, () => {
          open3DHelperWeb();
        });
        busSubscribed = true;
      }
    } catch {
      // ignore
    }
  }

  function activate() {
    subscribePanelBus();
  }

  function exportBundleObj() {
    subscribePanelBus();
    void runBundleExport({
      includeGerber: true,
      includeFlyingProbe: true,
      include3D: true,
      model3DFormat: 'obj',
      includeBom: true,
      includeCpl: true,
      outputMode: 'zip',
    });
  }

  function exportBundleStep() {
    subscribePanelBus();
    void runBundleExport({
      includeGerber: true,
      includeFlyingProbe: true,
      include3D: true,
      model3DFormat: 'step',
      includeBom: true,
      includeCpl: true,
      outputMode: 'zip',
    });
  }

  function exportBundleNo3D() {
    subscribePanelBus();
    void runBundleExport({
      includeGerber: true,
      includeFlyingProbe: true,
      include3D: false,
      includeBom: true,
      includeCpl: true,
      outputMode: 'zip',
    });
  }

  async function openCustomDialog() {
    subscribePanelBus();
    try {
      const opened = await eda.sys_IFrame.openIFrame(
        '/iframe/index.html',
        460,
        510,
        PANEL_ID,
        {
          title: 'PCB 3D 焊接助手 · 一键导出',
          maximizeButton: false,
          minimizeButton: true,
        }
      );
      if (!opened && typeof eda.sys_IFrame.showIFrame === 'function') {
        await eda.sys_IFrame.showIFrame(PANEL_ID);
      }
    } catch {
      // 若旧版不支持 openIFrame 选项则降级调用最简签名
      try {
        await eda.sys_IFrame.openIFrame('/iframe/index.html', 460, 510);
      } catch (err) {
        showToast(`无法打开自定义面板：${err?.message || err}`, 'error');
      }
    }
  }

  function open3DHelperWeb() {
    try {
      if (eda.sys_Window && typeof eda.sys_Window.open === 'function') {
        eda.sys_Window.open(HELPER_URL, '_blank');
        return;
      }
    } catch {
      // ignore
    }
    showToast(`请在浏览器打开：${HELPER_URL}`, 'info');
  }

  function about() {
    eda.sys_Dialog?.showInformationMessage?.(
      `PCB 3D 焊接助手 · 一键导出扩展 v${EXT_VERSION}\n\n在 PCB 画布点击顶部菜单「PCB 3D 导出 → 一键导出 4 合 1 压缩包 (OBJ，推荐)」，即可一次性导出 Gerber（含飞针焊盘）、3D 元件模型、BOM 清单与坐标文件，并自动打包为单个 ZIP 压缩包。\n\n将导出的 ZIP 直接拖入 PCB 3D 焊接助手即可使用：\n${HELPER_URL}`,
      '关于 PCB 3D 焊接助手导出扩展'
    );
  }

  return {
    activate,
    exportBundleObj,
    exportBundleStep,
    exportBundleNo3D,
    openCustomDialog,
    open3DHelperWeb,
    about,
  };
})();
