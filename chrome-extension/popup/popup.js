/**
 * Chrome 工具栏 Popup 控制器
 */
(function () {
  'use strict';

  const ext = globalThis.LCEDA3DExt;
  let activeTabId = null;
  let isLcedaTab = false;
  let currentSettings = Object.assign({}, ext.DEFAULT_SETTINGS);

  const $ = (id) => document.getElementById(id);

  function isLcedaUrl(url) {
    return /^https:\/\/(pro\.lceda\.cn|pro\.easyeda\.com)\//i.test(String(url || ''));
  }

  function showPopupStatus(text, kind) {
    const box = $('export-status');
    if (!text) {
      box.classList.add('hidden');
      return;
    }
    box.textContent = text;
    box.className = `status-box ${kind || ''}`;
  }

  function sendToTab(msg) {
    return new Promise((resolve) => {
      if (!activeTabId) {
        resolve(null);
        return;
      }
      chrome.tabs.sendMessage(activeTabId, msg, (res) => {
        if (chrome.runtime.lastError) {
          resolve(null);
        } else {
          resolve(res);
        }
      });
    });
  }

  async function saveSettingsPatch(patch) {
    const res = await new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', patch }, resolve);
    });
    if (res?.ok && res.settings) {
      currentSettings = res.settings;
      if (isLcedaTab) {
        await sendToTab({ type: 'SETTINGS_UPDATED', settings: currentSettings });
      }
    }
  }

  function renderSettings() {
    $('input-target-url').value = currentSettings.targetAppUrl || ext.DEFAULT_SETTINGS.targetAppUrl;
    $('select-3d-format').value = currentSettings.model3DFormat === 'step' ? 'step' : 'obj';
    $('select-output-mode').value = currentSettings.outputMode === 'separate' ? 'separate' : 'zip';
    $('chk-flying-probe').checked = Boolean(currentSettings.includeFlyingProbe);
    $('chk-download-local').checked = Boolean(currentSettings.downloadLocally);
    $('chk-auto-open').checked = Boolean(currentSettings.autoOpenTarget);
  }

  function renderPageState(pageState) {
    const pill = $('status-pill');
    if (!pageState) {
      pill.textContent = '未连接页面';
      pill.className = 'pill pill-muted';
      return;
    }

    if (pageState.bridgeConnected) {
      pill.textContent = pageState.bridgeMode === 'direct-api' ? 'API 已就绪' : '桥接已就绪';
      pill.className = 'pill pill-ok';
      $('btn-auto-export').classList.remove('hidden');
      $('no-bridge-actions').classList.add('hidden');
    } else {
      pill.textContent = '自动收集模式';
      pill.className = 'pill pill-info';
      $('btn-auto-export').classList.add('hidden');
      $('no-bridge-actions').classList.remove('hidden');
    }

    $('btn-auto-export').disabled = Boolean(pageState.isExporting);
    $('btn-auto-export').textContent = pageState.isExporting
      ? '正在导出 4 项文件...'
      : '⚡ 一键导出当前 PCB 全部文件';

    const listEl = $('file-list');
    listEl.textContent = '';
    let readyCount = 0;

    for (const item of pageState.filesMeta || []) {
      const ready = Boolean(item.fileName);
      if (ready) readyCount++;
      const row = document.createElement('div');
      row.className = `file-item ${ready ? 'ready' : ''}`;

      const label = document.createElement('span');
      label.className = 'file-item-label';
      label.textContent = item.label;

      const meta = document.createElement('span');
      meta.className = 'file-item-meta';
      meta.textContent = ready ? `✓ ${item.fileName} (${ext.formatSize(item.size)})` : '待导出';
      if (ready) meta.title = `${item.fileName} (${ext.formatSize(item.size)})`;

      row.appendChild(label);
      row.appendChild(meta);
      listEl.appendChild(row);
    }

    if (readyCount > 0) {
      $('collected-actions').classList.remove('hidden');
    } else {
      $('collected-actions').classList.add('hidden');
    }

    if (pageState.statusText) {
      showPopupStatus(pageState.statusText, pageState.statusKind);
    }
  }

  async function refreshState() {
    if (!isLcedaTab) return;
    const res = await sendToTab({ type: 'GET_PAGE_STATE' });
    if (res?.ok && res.state) {
      renderPageState(res.state);
    } else {
      showPopupStatus('请刷新一下嘉立创 EDA 网页以激活插件脚本', 'error');
    }
  }

  function downloadBridgeEext() {
    chrome.runtime.sendMessage({ type: 'DOWNLOAD_BRIDGE_EEXT' }, (res) => {
      if (res?.ok) {
        showPopupStatus(
          '已下载桥接包 .eext：在嘉立创「高级 → 扩展管理器 → 导入」安装一次即可永久一键导出',
          'success'
        );
      } else {
        showPopupStatus('下载桥接包失败', 'error');
      }
    });
  }

  async function init() {
    const settingsRes = await new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }, resolve);
    });
    if (settingsRes?.ok && settingsRes.settings) {
      currentSettings = Object.assign({}, ext.DEFAULT_SETTINGS, settingsRes.settings);
    }
    renderSettings();

    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    activeTabId = tab?.id ?? null;
    isLcedaTab = isLcedaUrl(tab?.url);

    if (isLcedaTab) {
      $('lceda-view').classList.remove('hidden');
      await refreshState();
      setInterval(() => void refreshState(), 1200);
    } else {
      $('not-lceda-view').classList.remove('hidden');
      $('status-pill').textContent = '非 EDA 页面';
      $('status-pill').className = 'pill pill-muted';
    }

    // 绑定按钮事件
    $('btn-open-lceda').addEventListener('click', () => {
      chrome.tabs.create({ url: 'https://pro.lceda.cn/editor' });
    });

    $('btn-open-target-idle').addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'OPEN_TARGET_APP', url: currentSettings.targetAppUrl });
    });

    $('btn-footer-app').addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'OPEN_TARGET_APP', url: currentSettings.targetAppUrl });
    });

    $('btn-footer-eext').addEventListener('click', downloadBridgeEext);
    $('btn-download-eext').addEventListener('click', downloadBridgeEext);

    $('btn-toggle-widget').addEventListener('click', () => {
      void sendToTab({ type: 'TOGGLE_WIDGET' });
    });

    $('btn-auto-export').addEventListener('click', async () => {
      await sendToTab({ type: 'TRIGGER_EXPORT' });
      await refreshState();
    });

    $('btn-copy-script').addEventListener('click', async () => {
      const res = await sendToTab({ type: 'COPY_RUN_SCRIPT' });
      if (res?.ok) {
        showPopupStatus('已复制脚本！在嘉立创「高级 → 运行脚本」粘贴运行即可自动打包', 'success');
      } else {
        const script = ext.buildStandaloneRunScript(currentSettings);
        await navigator.clipboard.writeText(script);
        showPopupStatus('已复制脚本！在嘉立创「高级 → 运行脚本」粘贴运行即可自动打包', 'success');
      }
    });

    $('btn-send-app').addEventListener('click', async () => {
      await sendToTab({ type: 'SEND_TO_APP' });
      await refreshState();
    });

    $('btn-download-zip').addEventListener('click', async () => {
      await sendToTab({ type: 'DOWNLOAD_ZIP' });
      await refreshState();
    });

    $('btn-clear-files').addEventListener('click', async () => {
      await sendToTab({ type: 'CLEAR_FILES' });
      await refreshState();
    });

    // 设置项持久化
    $('input-target-url').addEventListener('change', (e) => {
      const val = e.target.value.trim() || ext.DEFAULT_SETTINGS.targetAppUrl;
      void saveSettingsPatch({ targetAppUrl: val });
    });
    $('select-3d-format').addEventListener('change', (e) => {
      void saveSettingsPatch({ model3DFormat: e.target.value });
    });
    $('select-output-mode').addEventListener('change', (e) => {
      void saveSettingsPatch({ outputMode: e.target.value });
    });
    $('chk-flying-probe').addEventListener('change', (e) => {
      void saveSettingsPatch({ includeFlyingProbe: e.target.checked });
    });
    $('chk-download-local').addEventListener('change', (e) => {
      void saveSettingsPatch({ downloadLocally: e.target.checked });
    });
    $('chk-auto-open').addEventListener('change', (e) => {
      void saveSettingsPatch({ autoOpenTarget: e.target.checked });
    });
  }

  void init();
})();
