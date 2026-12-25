/**
 * Chrome Extension Manifest V3 Service Worker
 * - 管理插件设置（chrome.storage.local）
 * - 使用扩展源 IndexedDB 暂存导出压缩包，防止 MV3 Service Worker 休眠导致跨标签页传输丢失
 * - 通过长连接 Port 分片中转大体积 ZIP（支持 50MB+）到 PCB 3D 焊接助手标签页
 * - 提供伴侣桥接包 .eext 一键下载
 */

const SETTINGS_KEY = 'lceda_3d_ibom_settings_v1';
const TRANSFER_PORT_NAME = 'lceda-3d-ibom-transfer';
const TRANSFER_DB_NAME = 'lceda_3d_ibom_transfer_db';
const TRANSFER_STORE = 'transfers';
const TRANSFER_TTL_MS = 15 * 60 * 1000;

const DEFAULT_SETTINGS = {
  targetAppUrl: 'https://lcff0614.github.io/lceda-3d-ibom/',
  includeGerber: true,
  includeFlyingProbe: true,
  include3D: true,
  model3DFormat: 'obj',
  includeBom: true,
  includeCpl: true,
  outputMode: 'zip',
  autoOpenTarget: true,
  downloadLocally: true,
};

function openTransferDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(TRANSFER_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(TRANSFER_STORE)) {
        db.createObjectStore(TRANSFER_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB 打开失败'));
  });
}

async function saveTransferRecord(record) {
  const db = await openTransferDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(TRANSFER_STORE, 'readwrite');
    tx.objectStore(TRANSFER_STORE).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB 写入失败'));
  });
}

async function getTransferRecord(id) {
  const db = await openTransferDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(TRANSFER_STORE, 'readonly');
    const req = tx.objectStore(TRANSFER_STORE).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error || new Error('IndexedDB 读取失败'));
  });
}

async function deleteTransferRecord(id) {
  const db = await openTransferDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(TRANSFER_STORE, 'readwrite');
    tx.objectStore(TRANSFER_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB 删除失败'));
  });
}

async function pruneExpiredTransfers() {
  try {
    const db = await openTransferDb();
    const now = Date.now();
    await new Promise((resolve) => {
      const tx = db.transaction(TRANSFER_STORE, 'readwrite');
      const store = tx.objectStore(TRANSFER_STORE);
      const req = store.getAll();
      req.onsuccess = () => {
        for (const item of req.result || []) {
          if (!item.createdAt || now - item.createdAt > TRANSFER_TTL_MS) {
            store.delete(item.id);
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // 忽略清理异常
  }
}

async function loadSettings() {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  return Object.assign({}, DEFAULT_SETTINGS, stored[SETTINGS_KEY] || {});
}

async function saveSettings(patch) {
  const current = await loadSettings();
  const next = Object.assign({}, current, patch || {});
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

function buildImportUrl(baseUrl, transferId) {
  const cleanBase = String(baseUrl || DEFAULT_SETTINGS.targetAppUrl).trim() || DEFAULT_SETTINGS.targetAppUrl;
  try {
    const url = new URL(cleanBase);
    url.hash = `lceda_import=${encodeURIComponent(transferId)}`;
    return url.toString();
  } catch {
    return `${DEFAULT_SETTINGS.targetAppUrl}#lceda_import=${encodeURIComponent(transferId)}`;
  }
}

// 1. 普通消息通道：配置读写、伴侣 .eext 下载、打开目标站
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;

  if (msg.type === 'GET_SETTINGS') {
    void loadSettings()
      .then((settings) => sendResponse({ ok: true, settings }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === 'SAVE_SETTINGS') {
    void saveSettings(msg.patch)
      .then((settings) => sendResponse({ ok: true, settings }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === 'DOWNLOAD_BRIDGE_EEXT') {
    const url = chrome.runtime.getURL('bridge-eext/lceda-3d-ibom-bridge_v1.1.0.eext');
    chrome.downloads.download(
      {
        url,
        filename: 'lceda-3d-ibom-bridge_v1.1.0.eext',
        saveAs: true,
      },
      (downloadId) => {
        if (chrome.runtime.lastError) {
          sendResponse({ ok: false, error: chrome.runtime.lastError.message });
        } else {
          sendResponse({ ok: true, downloadId });
        }
      }
    );
    return true;
  }

  if (msg.type === 'OPEN_TARGET_APP') {
    void loadSettings()
      .then((settings) => chrome.tabs.create({ url: msg.url || settings.targetAppUrl }))
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  return false;
});

// 2. 长连接分片中转通道：LCEDA 页面 -> Service Worker (IDB) -> PCB 3D 焊接助手页面
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== TRANSFER_PORT_NAME) return;

  let uploadState = null;

  port.onMessage.addListener((msg) => {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'UPLOAD_START') {
      uploadState = {
        id: msg.transferId,
        fileName: msg.fileName || 'PCB3D_Bundle.zip',
        mimeType: msg.mimeType || 'application/zip',
        totalSize: msg.totalSize || 0,
        totalChunks: msg.totalChunks || 0,
        targetAppUrl: msg.targetAppUrl || DEFAULT_SETTINGS.targetAppUrl,
        chunks: new Array(msg.totalChunks || 0),
        createdAt: Date.now(),
      };
      return;
    }

    if (msg.type === 'UPLOAD_CHUNK' && uploadState && msg.transferId === uploadState.id) {
      uploadState.chunks[msg.index] = msg.dataBase64;
      return;
    }

    if (msg.type === 'UPLOAD_COMMIT' && uploadState && msg.transferId === uploadState.id) {
      const record = uploadState;
      uploadState = null;
      void (async () => {
        try {
          await pruneExpiredTransfers();
          await saveTransferRecord(record);
          const openUrl = buildImportUrl(record.targetAppUrl, record.id);
          await chrome.tabs.create({ url: openUrl });
          port.postMessage({ type: 'UPLOAD_OK', transferId: record.id, url: openUrl });
        } catch (err) {
          port.postMessage({
            type: 'UPLOAD_ERROR',
            transferId: record.id,
            error: err?.message || String(err),
          });
        }
      })();
      return;
    }

    if (msg.type === 'FETCH_TRANSFER' && msg.transferId) {
      const transferId = msg.transferId;
      void (async () => {
        try {
          const record = await getTransferRecord(transferId);
          if (!record) {
            port.postMessage({
              type: 'DOWNLOAD_ERROR',
              transferId,
              error: '导出数据已过期或已被读取',
            });
            return;
          }
          port.postMessage({
            type: 'DOWNLOAD_META',
            transferId,
            fileName: record.fileName,
            mimeType: record.mimeType,
            totalSize: record.totalSize,
            totalChunks: record.chunks.length,
          });
          for (let i = 0; i < record.chunks.length; i++) {
            port.postMessage({
              type: 'DOWNLOAD_CHUNK',
              transferId,
              index: i,
              dataBase64: record.chunks[i],
            });
          }
          port.postMessage({ type: 'DOWNLOAD_DONE', transferId });
          await deleteTransferRecord(transferId);
        } catch (err) {
          port.postMessage({
            type: 'DOWNLOAD_ERROR',
            transferId,
            error: err?.message || String(err),
          });
        }
      })();
    }
  });
});
