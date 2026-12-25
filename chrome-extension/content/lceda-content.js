/**
 * 运行在嘉立创EDA专业版页面的 Isolated World：
 * - 渲染右下角可折叠浮窗面板（不遮挡画布）
 * - 协调 MAIN World 桥接脚本、伴侣 .eext 扩展、独立运行脚本与 Blob 下载自动收集器
 * - 一键打包 Gerber + 3D + BOM + 坐标为单个 .zip 并可直达打开 PCB 3D 焊接助手
 */
(function () {
  'use strict';

  if (window.__LCEDA_3D_IBOM_CONTENT_MOUNTED__) return;
  window.__LCEDA_3D_IBOM_CONTENT_MOUNTED__ = true;

  const ext = globalThis.LCEDA3DExt;
  if (!ext) return;

  const SLOTS = [
    { key: 'gerber', label: 'Gerber 制板层', settingKey: 'includeGerber', hint: '含铜层、丝印、钻孔与飞针焊盘' },
    { key: 'model3d', label: '3D 元件模型', settingKey: 'include3D', hint: 'OBJ(元件最全) 或 STEP' },
    { key: 'bom', label: 'BOM 物料清单', settingKey: 'includeBom', hint: 'CSV 格式，自动匹配位号与货号' },
    { key: 'cpl', label: '坐标文件 (CPL)', settingKey: 'includeCpl', hint: 'CSV 格式，毫米 (mm) 坐标' },
  ];

  const state = {
    expanded: false,
    bridgeConnected: false,
    bridgeMode: 'checking', // 'direct-api' | 'eext-bridge' | 'collector-only' | 'checking'
    isExporting: false,
    statusText: '',
    statusKind: 'info', // 'info' | 'success' | 'error'
    scriptFallbackText: '',
    projectName: '',
    settings: Object.assign({}, ext.DEFAULT_SETTINGS),
    collected: {
      gerber: null,
      model3d: null,
      bom: null,
      cpl: null,
    },
  };

  let activeRequestId = null;

  function postToMain(payload) {
    window.postMessage(
      Object.assign({ source: ext.PAGE_MSG_SOURCE, direction: 'isolated-to-main' }, payload),
      window.location.origin
    );
  }

  function getCollectedList() {
    return SLOTS.map((s) => state.collected[s.key]).filter(Boolean);
  }

  function inferProjectName() {
    if (state.projectName) return ext.sanitizeFilePart(state.projectName, 'PCB');
    for (const item of getCollectedList()) {
      const cleaned = item.name
        .replace(/^(Gerber|3D|BOM|PickAndPlace|CPL|Coordinate)[_-]?/i, '')
        .replace(/[_-]?\d{4}-\d{2}-\d{2}/g, '')
        .replace(/\.[^.]+$/, '');
      if (cleaned) return ext.sanitizeFilePart(cleaned, 'PCB');
    }
    const title = (document.title || '').replace(/\s*[-|–—]\s*(嘉立创EDA|EasyEDA).*$/i, '').trim();
    return ext.sanitizeFilePart(title, 'PCB');
  }

  function setStatus(text, kind) {
    state.statusText = text || '';
    state.statusKind = kind || 'info';
    render();
  }

  function loadSettingsFromBg() {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }, (res) => {
        if (!chrome.runtime.lastError && res?.ok && res.settings) {
          state.settings = Object.assign({}, ext.DEFAULT_SETTINGS, res.settings);
        }
        resolve(state.settings);
      });
    });
  }

  function persistSettingsPatch(patch) {
    state.settings = Object.assign({}, state.settings, patch);
    render();
    chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', patch }, () => {});
  }

  function triggerBlobDownload(bytes, fileName, mimeType) {
    const blob = new Blob([bytes], { type: mimeType || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.style.display = 'none';
    document.body.appendChild(a);
    // 暂时关闭收集钩子防止我们自己触发的下载被重复捕获
    postToMain({ type: 'SET_COLLECTOR', enabled: false });
    a.click();
    setTimeout(() => {
      postToMain({ type: 'SET_COLLECTOR', enabled: true });
      a.remove();
      URL.revokeObjectURL(url);
    }, 600);
  }

  function buildBundleZip() {
    const items = getCollectedList();
    if (items.length === 0) return null;
    const projectPart = inferProjectName();
    const dateStr = ext.formatDateStamp();
    const zipName = `PCB3D_${projectPart}_${dateStr}.zip`;
    const zipBytes = ext.buildZipArchive(
      items.map((it) => ({
        name: it.name,
        data: it.bytes,
      }))
    );
    return { zipName, zipBytes, fileCount: items.length };
  }

  function sendZipToTargetApp(zipName, zipBytes) {
    return new Promise((resolve, reject) => {
      const transferId = `tx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const chunkBytes = ext.TRANSFER_CHUNK_BYTES;
      const totalChunks = Math.max(1, Math.ceil(zipBytes.length / chunkBytes));
      const port = chrome.runtime.connect({ name: ext.TRANSFER_PORT_NAME });

      let settled = false;
      port.onMessage.addListener((msg) => {
        if (!msg || msg.transferId !== transferId) return;
        if (msg.type === 'UPLOAD_OK') {
          settled = true;
          port.disconnect();
          resolve(msg);
        } else if (msg.type === 'UPLOAD_ERROR') {
          settled = true;
          port.disconnect();
          reject(new Error(msg.error || '发送到 PCB 3D 焊接助手失败'));
        }
      });

      port.onDisconnect.addListener(() => {
        if (!settled) {
          reject(new Error('与扩展后台的连接中断'));
        }
      });

      port.postMessage({
        type: 'UPLOAD_START',
        transferId,
        fileName: zipName,
        mimeType: 'application/zip',
        totalSize: zipBytes.length,
        totalChunks,
        targetAppUrl: state.settings.targetAppUrl,
      });

      for (let i = 0; i < totalChunks; i++) {
        const start = i * chunkBytes;
        const end = Math.min(start + chunkBytes, zipBytes.length);
        const slice = zipBytes.subarray(start, end);
        port.postMessage({
          type: 'UPLOAD_CHUNK',
          transferId,
          index: i,
          dataBase64: ext.bytesToBase64(slice),
        });
      }

      port.postMessage({ type: 'UPLOAD_COMMIT', transferId });
    });
  }

  async function finalizeExportBundle(opts) {
    const { downloadNow, openTargetNow, warnings } = opts || {};
    const bundle = buildBundleZip();
    if (!bundle) {
      setStatus('当前还没有已导出的文件，请先执行导出或收集文件', 'error');
      return;
    }

    const actions = [];
    if (downloadNow) {
      if (state.settings.outputMode === 'separate') {
        for (const item of getCollectedList()) {
          triggerBlobDownload(item.bytes, item.name, item.mimeType);
        }
        actions.push(`已分别下载 ${bundle.fileCount} 个文件`);
      } else {
        triggerBlobDownload(bundle.zipBytes, bundle.zipName, 'application/zip');
        actions.push(`已下载 ${bundle.zipName} (${ext.formatSize(bundle.zipBytes.length)})`);
      }
    }

    if (openTargetNow) {
      setStatus(`正在将 ${bundle.zipName} 发送到 PCB 3D 焊接助手...`, 'info');
      try {
        await sendZipToTargetApp(bundle.zipName, bundle.zipBytes);
        actions.push('已自动打开并导入 PCB 3D 焊接助手');
      } catch (err) {
        setStatus(`下载已完成，但自动打开网页失败：${err?.message || err}`, 'error');
        return;
      }
    }

    const warnNote = warnings && warnings.length > 0 ? `（提示：${warnings.join('；')}）` : '';
    setStatus(`${actions.join(' · ')}${warnNote}`, 'success');
  }

  function startOneClickExport() {
    if (state.isExporting) return;
    state.expanded = true;
    state.isExporting = true;
    state.collected = { gerber: null, model3d: null, bom: null, cpl: null };
    activeRequestId = `exp_${Date.now()}`;
    setStatus('正在连接嘉立创 EDA 导出接口...', 'info');

    postToMain({
      type: 'RUN_AUTO_EXPORT',
      requestId: activeRequestId,
      options: {
        includeGerber: state.settings.includeGerber,
        includeFlyingProbe: state.settings.includeFlyingProbe,
        include3D: state.settings.include3D,
        model3DFormat: state.settings.model3DFormat,
        includeBom: state.settings.includeBom,
        includeCpl: state.settings.includeCpl,
      },
    });
  }

  async function copyRunScriptToClipboard() {
    const script = ext.buildStandaloneRunScript(state.settings);
    let copied = false;

    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(script);
        copied = true;
      }
    } catch {
      copied = false;
    }

    if (!copied) {
      try {
        const ta = document.createElement('textarea');
        ta.value = script;
        ta.setAttribute('readonly', '');
        Object.assign(ta.style, {
          position: 'fixed',
          top: '0',
          left: '0',
          width: '2px',
          height: '2px',
          padding: '0',
          border: 'none',
          opacity: '0.01',
          zIndex: '2147483647',
        });
        document.body.appendChild(ta);
        ta.focus({ preventScroll: true });
        ta.select();
        ta.setSelectionRange(0, script.length);
        copied = document.execCommand('copy');
        ta.remove();
      } catch {
        copied = false;
      }
    }

    if (copied) {
      state.scriptFallbackText = '';
      setStatus(
        '已复制一键导出脚本！请在顶部菜单打开「高级 → 运行脚本」粘贴运行，文件将自动回到此处打包',
        'success'
      );
      return true;
    }

    // 若页面策略仍阻止自动写剪贴板，直接在浮窗内展开可选文本框 + 下载 .js 兜底
    state.expanded = true;
    state.scriptFallbackText = script;
    setStatus(
      '浏览器限制了页面自动写入剪贴板，已在下方展开脚本框：请直接按 Ctrl+C 复制（或点右上角扩展图标复制）',
      'info'
    );
    return false;
  }

  function downloadBridgeEext() {
    chrome.runtime.sendMessage({ type: 'DOWNLOAD_BRIDGE_EEXT' }, (res) => {
      if (chrome.runtime.lastError || !res?.ok) {
        setStatus('下载桥接包失败，请重试', 'error');
      } else {
        setStatus(
          '已开始下载 lceda-3d-ibom-bridge_v1.1.0.eext：请在嘉立创「高级 → 扩展管理器 → 导入」更新安装并启用，然后点上方「重检」或刷新页面',
          'success'
        );
      }
    });
  }

  // 监听来自 MAIN World 桥接脚本的消息
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || msg.source !== ext.PAGE_MSG_SOURCE || msg.direction !== 'main-to-isolated') return;

    if (msg.type === 'BRIDGE_STATUS') {
      state.bridgeConnected = Boolean(msg.connected);
      state.bridgeMode = msg.mode || (msg.connected ? 'eext-bridge' : 'collector-only');
      render();
      return;
    }

    if (msg.type === 'BRIDGE_UNAVAILABLE') {
      state.isExporting = false;
      state.bridgeConnected = false;
      state.bridgeMode = 'collector-only';
      setStatus(
        '当前页面尚未加载嘉立创官方桥接扩展：可点击下方「下载伴侣桥接包 (.eext)」安装一次实现永久一键导出，或点击「复制运行脚本」在「高级 → 运行脚本」中直接运行！',
        'info'
      );
      return;
    }

    if (msg.type === 'EXPORT_START') {
      state.expanded = true;
      state.isExporting = true;
      state.projectName = msg.pcbName || msg.projectName || state.projectName;
      state.collected = { gerber: null, model3d: null, bom: null, cpl: null };
      setStatus(`开始导出工程「${state.projectName || 'PCB'}」...`, 'info');
      return;
    }

    if (msg.type === 'EXPORT_PROGRESS') {
      setStatus(msg.text || '正在导出...', 'info');
      return;
    }

    if (msg.type === 'EXPORT_FILE' && msg.buffer instanceof ArrayBuffer) {
      const bytes = new Uint8Array(msg.buffer);
      const slot = msg.slot || ext.classifyExportedFile(msg.name, bytes);
      if (slot && Object.prototype.hasOwnProperty.call(state.collected, slot)) {
        state.collected[slot] = {
          name: msg.name,
          mimeType: msg.mimeType || 'application/octet-stream',
          bytes,
          size: bytes.length,
        };
      }
      render();
      return;
    }

    if (msg.type === 'EXPORT_DONE') {
      state.isExporting = false;
      state.projectName = msg.pcbName || msg.projectName || state.projectName;
      void finalizeExportBundle({
        downloadNow: state.settings.downloadLocally,
        openTargetNow: state.settings.autoOpenTarget,
        warnings: msg.warnings || [],
      });
      return;
    }

    if (msg.type === 'EXPORT_ERROR') {
      state.isExporting = false;
      setStatus(`导出失败：${msg.error || '未知错误'}`, 'error');
      return;
    }

    if (msg.type === 'CAPTURED_DOWNLOAD' && msg.buffer instanceof ArrayBuffer) {
      const bytes = new Uint8Array(msg.buffer);
      const slot = ext.classifyExportedFile(msg.fileName, bytes);
      if (!slot) return;
      state.collected[slot] = {
        name: msg.fileName,
        mimeType: msg.mimeType || 'application/octet-stream',
        bytes,
        size: bytes.length,
      };
      const count = getCollectedList().length;
      setStatus(`已自动收集 ${msg.fileName}（当前已集齐 ${count}/4 项）`, 'success');
    }
  });

  // 监听来自 Chrome 工具栏 Popup 的指令
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== 'object') return false;

    if (msg.type === 'GET_PAGE_STATE') {
      postToMain({ type: 'PING_BRIDGE' });
      sendResponse({
        ok: true,
        state: {
          bridgeConnected: state.bridgeConnected,
          bridgeMode: state.bridgeMode,
          isExporting: state.isExporting,
          statusText: state.statusText,
          statusKind: state.statusKind,
          projectName: inferProjectName(),
          filesMeta: SLOTS.map((s) => ({
            key: s.key,
            label: s.label,
            fileName: state.collected[s.key]?.name || null,
            size: state.collected[s.key]?.size || 0,
          })),
        },
      });
      return false;
    }

    if (msg.type === 'SETTINGS_UPDATED' && msg.settings) {
      state.settings = Object.assign({}, ext.DEFAULT_SETTINGS, msg.settings);
      render();
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'TRIGGER_EXPORT') {
      startOneClickExport();
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'COPY_RUN_SCRIPT') {
      void copyRunScriptToClipboard().then((ok) => sendResponse({ ok }));
      return true;
    }

    if (msg.type === 'DOWNLOAD_ZIP') {
      void finalizeExportBundle({ downloadNow: true, openTargetNow: false }).then(() =>
        sendResponse({ ok: true })
      );
      return true;
    }

    if (msg.type === 'SEND_TO_APP') {
      void finalizeExportBundle({ downloadNow: false, openTargetNow: true }).then(() =>
        sendResponse({ ok: true })
      );
      return true;
    }

    if (msg.type === 'CLEAR_FILES') {
      state.collected = { gerber: null, model3d: null, bom: null, cpl: null };
      setStatus('已清空收集列表', 'info');
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'TOGGLE_WIDGET') {
      state.expanded = !state.expanded;
      render();
      sendResponse({ ok: true, expanded: state.expanded });
      return false;
    }

    return false;
  });

  // 安全 DOM 构建器
  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (k === 'className') node.className = v;
        else if (k === 'textContent') node.textContent = v;
        else if (k.startsWith('on') && typeof v === 'function') {
          node.addEventListener(k.slice(2).toLowerCase(), v);
        } else if (v !== undefined && v !== null && v !== false) {
          node.setAttribute(k, v === true ? '' : String(v));
        }
      }
    }
    if (Array.isArray(children)) {
      for (const ch of children) {
        if (ch === null || ch === undefined || ch === false) continue;
        node.appendChild(typeof ch === 'string' ? document.createTextNode(ch) : ch);
      }
    }
    return node;
  }

  let mountRoot = null;

  function ensureRoot() {
    if (mountRoot && document.body?.contains(mountRoot)) return mountRoot;
    mountRoot = document.getElementById('lceda-3d-ext-root');
    if (!mountRoot) {
      mountRoot = document.createElement('div');
      mountRoot.id = 'lceda-3d-ext-root';
      document.body?.appendChild(mountRoot);
    }
    return mountRoot;
  }

  function render() {
    const root = ensureRoot();
    if (!root) return;
    root.textContent = '';

    const collectedCount = getCollectedList().length;

    if (!state.expanded) {
      const fab = el(
        'button',
        {
          type: 'button',
          className: 'l3d-fab',
          title: '打开 PCB 3D 焊接助手一键导出面板',
          onClick: () => {
            state.expanded = true;
            postToMain({ type: 'PING_BRIDGE' });
            render();
          },
        },
        [
          el('span', { className: `l3d-fab-dot ${state.bridgeConnected ? 'connected' : ''}` }),
          el('span', { textContent: '3D 焊接导出' }),
          collectedCount > 0
            ? el('span', { className: 'l3d-fab-count', textContent: `${collectedCount}/4` })
            : null,
        ]
      );
      root.appendChild(fab);
      return;
    }

    const badgeText = state.bridgeConnected
      ? state.bridgeMode === 'direct-api'
        ? 'API 已就绪'
        : '桥接已就绪'
      : '自动收集就绪';

    const header = el('div', { className: 'l3d-header' }, [
      el('div', { className: 'l3d-header-left' }, [
        el('span', { className: 'l3d-title', textContent: 'PCB 3D 一键导出' }),
        el('span', {
          className: `l3d-badge ${state.bridgeConnected ? 'ok' : 'warn'}`,
          textContent: badgeText,
        }),
        !state.bridgeConnected
          ? el('button', {
              type: 'button',
              className: 'l3d-ping-btn',
              title: '重新检测嘉立创桥接扩展 (.eext)',
              textContent: '重检',
              onClick: () => {
                postToMain({ type: 'PING_BRIDGE' });
                setStatus('正在重新检测桥接扩展...（若刚安装请先启用，或点顶部菜单「PCB 3D 导出 → 连接 / 激活 Chrome 插件桥接」）', 'info');
              },
            })
          : null,
      ]),
      el('button', {
        type: 'button',
        className: 'l3d-close',
        title: '收起面板',
        textContent: '×',
        onClick: () => {
          state.expanded = false;
          render();
        },
      }),
    ]);

    const slotNodes = SLOTS.map((slot) => {
      const fileItem = state.collected[slot.key];
      const checked = Boolean(state.settings[slot.settingKey]);

      const checkbox = el('input', {
        type: 'checkbox',
        checked: checked,
        onChange: (e) => persistSettingsPatch({ [slot.settingKey]: e.target.checked }),
      });

      const rightCtrl =
        slot.key === 'model3d'
          ? el(
              'select',
              {
                className: 'l3d-fmt-select',
                title: '选择 3D 模型导出格式',
                onChange: (e) => persistSettingsPatch({ model3DFormat: e.target.value }),
              },
              [
                el('option', {
                  value: 'obj',
                  selected: state.settings.model3DFormat !== 'step',
                  textContent: 'OBJ',
                }),
                el('option', {
                  value: 'step',
                  selected: state.settings.model3DFormat === 'step',
                  textContent: 'STEP',
                }),
              ]
            )
          : null;

      return el('div', { className: `l3d-slot ${fileItem ? 'ready' : ''}` }, [
        el('div', { className: 'l3d-slot-left' }, [
          checkbox,
          el('div', { className: 'l3d-slot-info' }, [
            el('div', { className: 'l3d-slot-label', textContent: slot.label }),
            el('div', {
              className: 'l3d-slot-file',
              textContent: fileItem
                ? `✓ ${fileItem.name} (${ext.formatSize(fileItem.size)})`
                : slot.hint,
              title: fileItem ? `${fileItem.name} (${ext.formatSize(fileItem.size)})` : slot.hint,
            }),
          ]),
        ]),
        rightCtrl,
      ]);
    });

    const statusNode = state.statusText
      ? el('div', {
          className: `l3d-status-bar ${state.statusKind}`,
          textContent: state.statusText,
        })
      : null;

    let scriptDrawerNode = null;
    if (state.scriptFallbackText) {
      const ta = el('textarea', {
        className: 'l3d-script-textarea',
        readonly: true,
      });
      ta.value = state.scriptFallbackText;
      ta.addEventListener('focus', () => ta.select());

      scriptDrawerNode = el('div', { className: 'l3d-script-drawer' }, [
        ta,
        el('div', { className: 'l3d-btn-row' }, [
          el('button', {
            type: 'button',
            className: 'l3d-btn l3d-btn-primary l3d-btn-sm',
            textContent: '全选后按 Ctrl+C',
            onClick: () => {
              ta.focus();
              ta.select();
              ta.setSelectionRange(0, ta.value.length);
              const ok = document.execCommand('copy');
              if (ok) {
                state.scriptFallbackText = '';
                setStatus('已复制脚本！请到「高级 → 运行脚本」粘贴运行', 'success');
              }
            },
          }),
          el('button', {
            type: 'button',
            className: 'l3d-btn l3d-btn-sm',
            textContent: '下载 .js',
            onClick: () => {
              const bytes = new TextEncoder().encode(state.scriptFallbackText);
              triggerBlobDownload(bytes, 'lceda-3d-ibom-export.js', 'text/javascript;charset=utf-8');
            },
          }),
          el('button', {
            type: 'button',
            className: 'l3d-btn l3d-btn-sm l3d-btn-ghost',
            textContent: '收起',
            onClick: () => {
              state.scriptFallbackText = '';
              render();
            },
          }),
        ]),
      ]);
    }

    const primaryAction = el('div', { className: 'l3d-btn-col' }, [
      state.bridgeConnected
        ? el('button', {
            type: 'button',
            className: 'l3d-btn l3d-btn-primary',
            disabled: state.isExporting,
            textContent: state.isExporting
              ? '正在自动导出 4 项文件...'
              : '⚡ 一键导出当前 PCB 全部文件',
            onClick: startOneClickExport,
          })
        : el('div', { className: 'l3d-helper-box' }, [
            el('div', {
              textContent:
                '两种方式一键获取：安装伴侣 .eext v1.1.0 永久一键导出（装完点顶部菜单「PCB 3D 导出 → 连接桥接」或刷新）；或免装复制脚本到「高级 → 运行脚本」运行：',
            }),
            el('div', { className: 'l3d-btn-row' }, [
              el('button', {
                type: 'button',
                className: 'l3d-btn l3d-btn-primary l3d-btn-sm',
                textContent: '复制一键脚本',
                onClick: () => void copyRunScriptToClipboard(),
              }),
              el('button', {
                type: 'button',
                className: 'l3d-btn l3d-btn-sm',
                textContent: '下载桥接 .eext',
                onClick: downloadBridgeEext,
              }),
            ]),
          ]),
      scriptDrawerNode,
      collectedCount > 0
        ? el('div', { className: 'l3d-btn-row' }, [
            el('button', {
              type: 'button',
              className: 'l3d-btn l3d-btn-emerald l3d-btn-sm',
              disabled: state.isExporting,
              textContent: `直达 3D 焊接助手 (${collectedCount})`,
              onClick: () => void finalizeExportBundle({ downloadNow: false, openTargetNow: true }),
            }),
            el('button', {
              type: 'button',
              className: 'l3d-btn l3d-btn-sm',
              disabled: state.isExporting,
              textContent: '打包下载 ZIP',
              onClick: () => void finalizeExportBundle({ downloadNow: true, openTargetNow: false }),
            }),
            el('button', {
              type: 'button',
              className: 'l3d-btn l3d-btn-sm l3d-btn-ghost',
              disabled: state.isExporting,
              textContent: '清空',
              onClick: () => {
                state.collected = { gerber: null, model3d: null, bom: null, cpl: null };
                setStatus('已清空收集列表', 'info');
              },
            }),
          ])
        : null,
    ]);

    const footerOpts = el('div', { className: 'l3d-footer-opts' }, [
      el('label', { className: 'l3d-check' }, [
        el('input', {
          type: 'checkbox',
          checked: Boolean(state.settings.downloadLocally),
          onChange: (e) => persistSettingsPatch({ downloadLocally: e.target.checked }),
        }),
        '导出时保存到本地',
      ]),
      el('label', { className: 'l3d-check' }, [
        el('input', {
          type: 'checkbox',
          checked: Boolean(state.settings.autoOpenTarget),
          onChange: (e) => persistSettingsPatch({ autoOpenTarget: e.target.checked }),
        }),
        '自动打开 3D 助手',
      ]),
    ]);

    const panel = el('div', { className: 'l3d-panel' }, [
      header,
      el('div', { className: 'l3d-body' }, [
        el('div', { className: 'l3d-slots' }, slotNodes),
        statusNode,
        primaryAction,
        footerOpts,
      ]),
    ]);

    root.appendChild(panel);
  }

  // 初始化并持续低频探测桥接（直至连接成功）
  void loadSettingsFromBg().then(() => {
    render();
    postToMain({ type: 'PING_BRIDGE' });
    const pingTimer = setInterval(() => {
      if (state.bridgeConnected) {
        clearInterval(pingTimer);
        return;
      }
      postToMain({ type: 'PING_BRIDGE' });
    }, 3000);
  });
})();
