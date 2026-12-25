/**
 * 运行在 PCB 3D 焊接助手页面（GitHub Pages / localhost）：
 * 检测到 URL Hash 中的 #lceda_import=<id> 时，从 Chrome 扩展 Service Worker 接收完整工程 ZIP，
 * 并通过原生 DropEvent 自动导入到 3D 焊接助手中，无需手动二次拖拽！
 */
(function () {
  'use strict';

  const ext = globalThis.LCEDA3DExt;
  if (!ext) return;

  function parseTransferIdFromHash() {
    const hash = window.location.hash || '';
    const m = hash.match(/lceda_import=([^&]+)/);
    return m ? decodeURIComponent(m[1]) : null;
  }

  function showBanner(text, isError) {
    let el = document.getElementById('lceda-3d-import-banner');
    if (!el) {
      el = document.createElement('div');
      el.id = 'lceda-3d-import-banner';
      Object.assign(el.style, {
        position: 'fixed',
        top: '14px',
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: '999999',
        padding: '9px 16px',
        borderRadius: '8px',
        background: isError ? '#3b1518' : '#111827',
        border: `1px solid ${isError ? '#ef4444' : '#38bdf8'}`,
        color: '#f1f5f9',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        fontSize: '12.5px',
        fontWeight: '500',
        boxShadow: '0 10px 30px rgba(0,0,0,0.45)',
      });
      document.body.appendChild(el);
    }
    el.style.borderColor = isError ? '#ef4444' : '#38bdf8';
    el.style.background = isError ? '#3b1518' : '#111827';
    el.textContent = text;
    return el;
  }

  function hideBanner(delayMs) {
    setTimeout(() => {
      const el = document.getElementById('lceda-3d-import-banner');
      if (el) el.remove();
    }, delayMs || 0);
  }

  function waitForAppMounted(timeoutMs) {
    return new Promise((resolve) => {
      if (document.querySelector('.app-shell')) {
        setTimeout(resolve, 180);
        return;
      }
      const start = Date.now();
      const timer = setInterval(() => {
        if (document.querySelector('.app-shell') || Date.now() - start > timeoutMs) {
          clearInterval(timer);
          setTimeout(resolve, 200);
        }
      }, 100);
    });
  }

  function fetchTransferPayload(transferId) {
    return new Promise((resolve, reject) => {
      const port = chrome.runtime.connect({ name: ext.TRANSFER_PORT_NAME });
      let meta = null;
      const chunks = [];

      port.onMessage.addListener((msg) => {
        if (!msg || msg.transferId !== transferId) return;
        if (msg.type === 'DOWNLOAD_META') {
          meta = msg;
        } else if (msg.type === 'DOWNLOAD_CHUNK') {
          chunks[msg.index] = ext.base64ToBytes(msg.dataBase64);
        } else if (msg.type === 'DOWNLOAD_DONE') {
          port.disconnect();
          let totalLen = 0;
          for (const c of chunks) totalLen += c ? c.length : 0;
          const merged = new Uint8Array(totalLen);
          let pos = 0;
          for (const c of chunks) {
            if (!c) continue;
            merged.set(c, pos);
            pos += c.length;
          }
          resolve({
            fileName: meta?.fileName || 'PCB3D_Bundle.zip',
            mimeType: meta?.mimeType || 'application/zip',
            bytes: merged,
          });
        } else if (msg.type === 'DOWNLOAD_ERROR') {
          port.disconnect();
          reject(new Error(msg.error || '读取导出文件失败'));
        }
      });

      port.onDisconnect.addListener(() => {
        if (!meta) {
          reject(new Error('扩展通信通道已断开'));
        }
      });

      port.postMessage({ type: 'FETCH_TRANSFER', transferId });
    });
  }

  async function runAutoImport() {
    const transferId = parseTransferIdFromHash();
    if (!transferId) return;

    // 清理 URL Hash，防止刷新页面重复触发
    try {
      const cleanUrl = window.location.pathname + window.location.search;
      window.history.replaceState(null, '', cleanUrl);
    } catch {
      // 忽略
    }

    showBanner('正在从嘉立创 EDA 扩展接收工程文件...', false);

    try {
      const [payload] = await Promise.all([
        fetchTransferPayload(transferId),
        waitForAppMounted(8000),
      ]);

      const file = new File([payload.bytes], payload.fileName, {
        type: payload.mimeType || 'application/zip',
        lastModified: Date.now(),
      });

      const dt = new DataTransfer();
      dt.items.add(file);

      const dropEvent = new DragEvent('drop', {
        dataTransfer: dt,
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(dropEvent);

      showBanner(`已自动导入 ${payload.fileName} (${ext.formatSize(payload.bytes.length)})`, false);
      hideBanner(2800);
    } catch (err) {
      showBanner(`自动导入失败：${err?.message || err}`, true);
      hideBanner(5000);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => void runAutoImport(), { once: true });
  } else {
    void runAutoImport();
  }
})();
