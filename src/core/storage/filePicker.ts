/**
 * 本地文件拾取与拖拽路径提取工具
 * - 优先使用 File System Access API (showOpenFilePicker / getAsFileSystemHandle) 捕获真实本地文件句柄
 * - 兼容所有浏览器，自动回退至标准 File Input / DataTransfer.files
 * - 支持拖入整个工程文件夹并保留相对路径 (如 "PCB1/Gerber_PCB1.zip")
 */

export interface LocalFileHandle {
  readonly kind: 'file';
  readonly name: string;
  getFile(): Promise<File>;
  queryPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
}

interface LocalDirectoryHandle {
  readonly kind: 'directory';
  readonly name: string;
  values(): AsyncIterable<LocalFileHandle | LocalDirectoryHandle>;
}

type LocalFsHandle = LocalFileHandle | LocalDirectoryHandle;

interface OpenFilePickerWindow extends Window {
  showOpenFilePicker?: (options?: {
    multiple?: boolean;
    excludeAcceptAllOption?: boolean;
    types?: Array<{
      description?: string;
      accept: Record<string, string[]>;
    }>;
  }) => Promise<LocalFileHandle[]>;
}

interface DataTransferItemWithHandle extends DataTransferItem {
  getAsFileSystemHandle?: () => Promise<LocalFsHandle | null>;
}

interface FileWithOptionalPath extends File {
  path?: string;
}

export interface ImportedFileEntry {
  file: File;
  localPath: string;
  handle?: LocalFileHandle;
  /** 仅用于同工程增量追加文件时按类型去重替换（不持久化） */
  slotKey?: string;
}

export const PCB_FILE_ACCEPT_ATTR =
  '.zip,.gbr,.gtl,.gbl,.gts,.gbs,.gto,.gbo,.gko,.gm1,.drl,.xln,.obj,.mtl,.png,.jpg,.jpeg,.step,.stp,.csv,.tsv,.txt';

const PICKER_TYPES = [
  {
    description: 'PCB 工程文件 (Gerber / 3D / BOM / 坐标)',
    accept: {
      'application/zip': ['.zip'],
      'text/csv': ['.csv', '.tsv', '.txt'],
      'application/octet-stream': [
        '.gbr',
        '.gtl',
        '.gbl',
        '.gts',
        '.gbs',
        '.gto',
        '.gbo',
        '.gko',
        '.gm1',
        '.drl',
        '.xln',
        '.obj',
        '.mtl',
        '.step',
        '.stp',
      ],
      'image/png': ['.png'],
      'image/jpeg': ['.jpg', '.jpeg'],
    },
  },
];

/**
 * 提取浏览器允许暴露的最佳本地路径标识
 */
export function getBestLocalPath(file: File, prefixDir?: string): string {
  const nativePath = (file as FileWithOptionalPath).path;
  if (typeof nativePath === 'string' && nativePath.trim().length > 0) {
    return nativePath.trim();
  }
  if (typeof file.webkitRelativePath === 'string' && file.webkitRelativePath.trim().length > 0) {
    return file.webkitRelativePath.trim();
  }
  if (prefixDir) {
    return `${prefixDir}/${file.name}`;
  }
  return file.name;
}

export function entriesFromFiles(files: File[]): ImportedFileEntry[] {
  return files.map((file) => ({
    file,
    localPath: getBestLocalPath(file),
  }));
}

async function collectDirectoryEntries(
  dirHandle: LocalDirectoryHandle,
  prefix: string,
  out: ImportedFileEntry[]
): Promise<void> {
  const currentDir = prefix ? `${prefix}/${dirHandle.name}` : dirHandle.name;
  for await (const child of dirHandle.values()) {
    if (child.kind === 'file') {
      const file = await child.getFile();
      out.push({
        file,
        localPath: `${currentDir}/${child.name}`,
        handle: child,
      });
    } else if (child.kind === 'directory') {
      await collectDirectoryEntries(child, currentDir, out);
    }
  }
}

/**
 * 从拖拽事件 DataTransfer 中同步启动句柄捕获，异步还原完整文件与路径列表
 */
export async function extractDroppedFileEntries(
  dataTransfer: DataTransfer | null
): Promise<ImportedFileEntry[]> {
  if (!dataTransfer) return [];

  // 必须在事件循环同步阶段立即取出 files 和启动 getAsFileSystemHandle，否则事件结束后 DataTransfer 会清空
  const fallbackFiles = Array.from(dataTransfer.files ?? []);
  const items = Array.from(dataTransfer.items ?? []);

  const handlePromises: Array<Promise<LocalFsHandle | null>> = [];
  for (const item of items) {
    if (item.kind !== 'file') continue;
    const withHandle = item as DataTransferItemWithHandle;
    if (typeof withHandle.getAsFileSystemHandle === 'function') {
      handlePromises.push(
        withHandle.getAsFileSystemHandle().catch(() => null)
      );
    }
  }

  if (handlePromises.length > 0) {
    const resolvedHandles = await Promise.all(handlePromises);
    const collected: ImportedFileEntry[] = [];
    for (const handle of resolvedHandles) {
      if (!handle) continue;
      try {
        if (handle.kind === 'file') {
          const file = await handle.getFile();
          collected.push({
            file,
            localPath: getBestLocalPath(file),
            handle,
          });
        } else if (handle.kind === 'directory') {
          await collectDirectoryEntries(handle, '', collected);
        }
      } catch {
        // 单个句柄读取失败时跳过，稍后兜底
      }
    }
    if (collected.length > 0) {
      return collected;
    }
  }

  return entriesFromFiles(fallbackFiles);
}

/**
 * 触发本地文件选择：
 * - Chromium 桌面端优先使用 showOpenFilePicker 以持久化 FileSystemFileHandle
 * - 用户取消返回 null；不支持或受限时自动回退到 <input type="file">
 */
export async function pickLocalFiles(
  fallbackInput: HTMLInputElement | null
): Promise<ImportedFileEntry[] | null> {
  const pickerWin = typeof window !== 'undefined' ? (window as OpenFilePickerWindow) : null;
  const canUsePicker =
    pickerWin &&
    typeof pickerWin.showOpenFilePicker === 'function' &&
    window.self === window.top;

  if (canUsePicker && pickerWin.showOpenFilePicker) {
    try {
      const handles = await pickerWin.showOpenFilePicker({
        multiple: true,
        excludeAcceptAllOption: false,
        types: PICKER_TYPES,
      });
      const entries: ImportedFileEntry[] = [];
      for (const handle of handles) {
        const file = await handle.getFile();
        entries.push({
          file,
          localPath: getBestLocalPath(file),
          handle,
        });
      }
      return entries;
    } catch (err) {
      // 用户主动取消选择框，不要再弹出回退 input
      if (err instanceof DOMException && err.name === 'AbortError') {
        return null;
      }
      // 其余权限/格式限制异常则回退到传统 file input
    }
  }

  fallbackInput?.click();
  return null;
}
