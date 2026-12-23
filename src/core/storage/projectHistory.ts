import type { HistoryFileMeta, ProjectHistoryRecord } from '../../types/pcb';
import type { ImportedFileEntry, LocalFileHandle } from './filePicker';

const DB_NAME = 'pcb3d_project_history_v1';
const DB_VERSION = 1;
const STORE_RECORDS = 'records';
const STORE_FILES = 'files';
const STORAGE_SOLDER_PREFIX = 'pcb3d_solder_v1_';

interface StoredHistoryFile extends HistoryFileMeta {
  blob?: Blob;
  handle?: LocalFileHandle;
}

interface StoredHistoryFilesRow {
  id: string;
  files: StoredHistoryFile[];
}

export interface SaveProjectHistoryInput {
  existingId?: string | null;
  projectName: string;
  projectHash: string;
  entries: ImportedFileEntry[];
  componentCount: number;
  now?: number;
}

export interface LoadedHistoryProject {
  record: ProjectHistoryRecord;
  entries: ImportedFileEntry[];
  source: 'handle' | 'cache' | 'mixed';
}

// 非 IndexedDB 环境（如单元测试或受限隐私模式）的内存兜底存储
const memoryRecords = new Map<string, ProjectHistoryRecord>();
const memoryFiles = new Map<string, StoredHistoryFilesRow>();

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openHistoryDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_RECORDS)) {
        db.createObjectStore(STORE_RECORDS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_FILES)) {
        db.createObjectStore(STORE_FILES, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      dbPromise = null;
      reject(request.error ?? new Error('无法打开本地历史记录数据库'));
    };
  });
  return dbPromise;
}

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 请求失败'));
  });
}

function idbTransactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 事务中止'));
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 事务错误'));
  });
}

function sortHistoryRecords(records: ProjectHistoryRecord[]): ProjectHistoryRecord[] {
  return [...records].sort((a, b) => {
    if (b.lastAccessedAt !== a.lastAccessedAt) {
      return b.lastAccessedAt - a.lastAccessedAt;
    }
    return b.importedAt - a.importedAt;
  });
}

function generateRecordId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `proj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function computeFilesSignature(files: Array<{ name: string; size: number }>): string {
  return files
    .map((f) => `${f.name.toLowerCase()}:${f.size}`)
    .sort()
    .join('|');
}

function buildFileMetaList(entries: ImportedFileEntry[]): HistoryFileMeta[] {
  return entries.map((e) => ({
    name: e.file.name,
    localPath: e.localPath || e.file.name,
    size: e.file.size,
    type: e.file.type || '',
    lastModified: e.file.lastModified || 0,
    hasLocalHandle: Boolean(e.handle),
  }));
}

/**
 * 合并同一工程增量追加的文件：按同文件名或单一槽位替换旧文件，防止历史记录重复堆积
 */
export function mergeSessionEntries(
  existing: ImportedFileEntry[],
  incoming: ImportedFileEntry[]
): ImportedFileEntry[] {
  const result = [...existing];
  for (const entry of incoming) {
    const lowerName = entry.file.name.toLowerCase();
    const sameNameIdx = result.findIndex((item) => item.file.name.toLowerCase() === lowerName);
    if (sameNameIdx >= 0) {
      result[sameNameIdx] = entry;
      continue;
    }
    if (entry.slotKey) {
      const sameSlotIdx = result.findIndex((item) => item.slotKey === entry.slotKey);
      if (sameSlotIdx >= 0) {
        result[sameSlotIdx] = entry;
        continue;
      }
    }
    result.push(entry);
  }
  return result;
}

/**
 * 读取全部导入历史元数据（按最后访问时间倒序）
 */
export async function listProjectHistory(): Promise<ProjectHistoryRecord[]> {
  if (!hasIndexedDb()) {
    return sortHistoryRecords(Array.from(memoryRecords.values()));
  }
  try {
    const db = await openHistoryDb();
    const tx = db.transaction(STORE_RECORDS, 'readonly');
    const store = tx.objectStore(STORE_RECORDS);
    const all = (await idbRequest(store.getAll())) as ProjectHistoryRecord[];
    return sortHistoryRecords(all ?? []);
  } catch {
    return sortHistoryRecords(Array.from(memoryRecords.values()));
  }
}

async function writeRecordAndFiles(
  record: ProjectHistoryRecord,
  storedFiles: StoredHistoryFile[]
): Promise<void> {
  if (!hasIndexedDb()) {
    memoryRecords.set(record.id, record);
    memoryFiles.set(record.id, { id: record.id, files: storedFiles });
    return;
  }

  const db = await openHistoryDb();

  const tryCommit = async (filesToSave: StoredHistoryFile[], recordToSave: ProjectHistoryRecord) => {
    const tx = db.transaction([STORE_RECORDS, STORE_FILES], 'readwrite');
    tx.objectStore(STORE_RECORDS).put(recordToSave);
    tx.objectStore(STORE_FILES).put({ id: recordToSave.id, files: filesToSave } satisfies StoredHistoryFilesRow);
    await idbTransactionDone(tx);
  };

  try {
    await tryCommit(storedFiles, record);
  } catch (err) {
    // 某些浏览器不支持 structured-clone FileSystemFileHandle 时，剥离句柄仅保留本地 Blob 缓存重试
    const hasAnyHandle = storedFiles.some((f) => Boolean(f.handle));
    if (hasAnyHandle) {
      const withoutHandles = storedFiles.map(({ handle: _h, ...rest }) => ({
        ...rest,
        hasLocalHandle: false,
      }));
      const downgradedRecord: ProjectHistoryRecord = {
        ...record,
        files: record.files.map((f) => ({ ...f, hasLocalHandle: false })),
      };
      try {
        await tryCommit(withoutHandles, downgradedRecord);
        return;
      } catch {
        // 继续尝试仅保留句柄（例如超出浏览器磁盘配额但有本地句柄时）
      }
    }

    if (hasAnyHandle && storedFiles.every((f) => Boolean(f.handle))) {
      const handleOnly = storedFiles.map(({ blob: _b, ...rest }) => rest);
      await tryCommit(handleOnly, record);
      return;
    }

    throw err;
  }
}

/**
 * 成功导入工程后写入或更新一条历史记录
 */
export async function saveProjectHistory(
  input: SaveProjectHistoryInput
): Promise<ProjectHistoryRecord> {
  const now = input.now ?? Date.now();
  const fileMetas = buildFileMetaList(input.entries);
  const totalSize = fileMetas.reduce((sum, f) => sum + f.size, 0);
  const incomingSig = computeFilesSignature(fileMetas);

  const existingList = await listProjectHistory();
  let matched: ProjectHistoryRecord | undefined;

  if (input.existingId) {
    matched = existingList.find((r) => r.id === input.existingId);
  }
  if (!matched) {
    matched = existingList.find((r) => {
      if (
        input.componentCount > 0 &&
        input.projectHash &&
        r.projectHash === input.projectHash &&
        r.projectName === input.projectName
      ) {
        return true;
      }
      return computeFilesSignature(r.files) === incomingSig;
    });
  }

  const recordId = matched?.id ?? generateRecordId();
  const record: ProjectHistoryRecord = {
    id: recordId,
    projectName: input.projectName || fileMetas[0]?.name || '未命名 PCB 工程',
    projectHash: input.projectHash,
    files: fileMetas,
    totalSize,
    componentCount: input.componentCount,
    importedAt: now,
    lastAccessedAt: now,
  };

  const storedFiles: StoredHistoryFile[] = input.entries.map((entry, idx) => ({
    ...fileMetas[idx],
    blob: entry.file,
    handle: entry.handle,
  }));

  await writeRecordAndFiles(record, storedFiles);
  return record;
}

/**
 * 读取历史记录对应的本地文件（优先用已授权本地句柄读取最新磁盘文件，否则零弹窗直接从 IndexedDB 缓存还原）
 */
export async function loadProjectHistoryEntries(
  id: string
): Promise<LoadedHistoryProject | null> {
  let record: ProjectHistoryRecord | undefined;
  let filesRow: StoredHistoryFilesRow | undefined;

  if (!hasIndexedDb()) {
    record = memoryRecords.get(id);
    filesRow = memoryFiles.get(id);
  } else {
    const db = await openHistoryDb();
    const tx = db.transaction([STORE_RECORDS, STORE_FILES], 'readonly');
    record = (await idbRequest(tx.objectStore(STORE_RECORDS).get(id))) as
      | ProjectHistoryRecord
      | undefined;
    filesRow = (await idbRequest(tx.objectStore(STORE_FILES).get(id))) as
      | StoredHistoryFilesRow
      | undefined;
  }

  if (!record || !filesRow || filesRow.files.length === 0) {
    return null;
  }

  const entries: ImportedFileEntry[] = [];
  let handleReadCount = 0;
  let cacheReadCount = 0;

  for (const stored of filesRow.files) {
    let resolvedFile: File | null = null;

    // 1. 若本地文件句柄已具有读取权限，直接从本地磁盘读取最新版本
    if (stored.handle) {
      try {
        const perm = stored.handle.queryPermission
          ? await stored.handle.queryPermission({ mode: 'read' })
          : 'granted';
        if (perm === 'granted') {
          resolvedFile = await stored.handle.getFile();
          handleReadCount++;
        }
      } catch {
        // 本地文件可能已移动或删除，回退至缓存
      }
    }

    // 2. 零弹窗直接从本地 IndexedDB 缓存恢复 File 对象
    if (!resolvedFile && stored.blob) {
      resolvedFile =
        stored.blob instanceof File
          ? stored.blob
          : new File([stored.blob], stored.name, {
              type: stored.type,
              lastModified: stored.lastModified,
            });
      cacheReadCount++;
    }

    // 3. 若未缓存 Blob 但持有本地句柄，借助用户点击事件申请读取权限
    if (!resolvedFile && stored.handle?.requestPermission) {
      try {
        const perm = await stored.handle.requestPermission({ mode: 'read' });
        if (perm === 'granted') {
          resolvedFile = await stored.handle.getFile();
          handleReadCount++;
        }
      } catch {
        // 用户拒绝或文件不存在
      }
    }

    if (resolvedFile) {
      entries.push({
        file: resolvedFile,
        localPath: stored.localPath || stored.name,
        handle: stored.handle,
      });
    }
  }

  if (entries.length === 0) {
    return null;
  }

  const source: LoadedHistoryProject['source'] =
    handleReadCount > 0 && cacheReadCount > 0
      ? 'mixed'
      : handleReadCount > 0
        ? 'handle'
        : 'cache';

  return { record, entries, source };
}

/**
 * 仅更新某条历史记录的最后访问时间（保留原始导入时间不变）
 */
export async function touchProjectHistoryAccess(
  id: string,
  now: number = Date.now()
): Promise<ProjectHistoryRecord | null> {
  if (!hasIndexedDb()) {
    const existing = memoryRecords.get(id);
    if (!existing) return null;
    const updated: ProjectHistoryRecord = { ...existing, lastAccessedAt: now };
    memoryRecords.set(id, updated);
    return updated;
  }

  const db = await openHistoryDb();
  const tx = db.transaction(STORE_RECORDS, 'readwrite');
  const store = tx.objectStore(STORE_RECORDS);
  const existing = (await idbRequest(store.get(id))) as ProjectHistoryRecord | undefined;
  if (!existing) return null;

  const updated: ProjectHistoryRecord = { ...existing, lastAccessedAt: now };
  store.put(updated);
  await idbTransactionDone(tx);
  return updated;
}

/**
 * 删除单条历史记录及其缓存文件
 */
export async function deleteProjectHistory(id: string): Promise<void> {
  memoryRecords.delete(id);
  memoryFiles.delete(id);
  if (!hasIndexedDb()) return;

  const db = await openHistoryDb();
  const tx = db.transaction([STORE_RECORDS, STORE_FILES], 'readwrite');
  tx.objectStore(STORE_RECORDS).delete(id);
  tx.objectStore(STORE_FILES).delete(id);
  await idbTransactionDone(tx);
}

/**
 * 清空全部历史记录
 */
export async function clearAllProjectHistory(): Promise<void> {
  memoryRecords.clear();
  memoryFiles.clear();
  if (!hasIndexedDb()) return;

  const db = await openHistoryDb();
  const tx = db.transaction([STORE_RECORDS, STORE_FILES], 'readwrite');
  tx.objectStore(STORE_RECORDS).clear();
  tx.objectStore(STORE_FILES).clear();
  await idbTransactionDone(tx);
}

/**
 * 格式化文件大小（B / KB / MB / GB）
 */
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(2) : kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(2) : mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

/**
 * 格式化本地日期时间为 YYYY-MM-DD HH:mm:ss
 */
export function formatDateTime(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '-';
  const d = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/**
 * 读取指定工程在 localStorage 中保存的已焊器件数（用于在主页历史列表中辅助展示进度）
 */
export function getSolderedCountForProject(projectHash: string): number {
  if (!projectHash || typeof localStorage === 'undefined') return 0;
  try {
    const raw = localStorage.getItem(STORAGE_SOLDER_PREFIX + projectHash);
    if (!raw) return 0;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return 0;
    return Object.values(parsed as Record<string, unknown>).filter(Boolean).length;
  } catch {
    return 0;
  }
}
