import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearAllProjectHistory,
  deleteProjectHistory,
  formatDateTime,
  formatFileSize,
  listProjectHistory,
  loadProjectHistoryEntries,
  mergeSessionEntries,
  saveProjectHistory,
  touchProjectHistoryAccess,
} from '../storage/projectHistory';
import type { ImportedFileEntry, LocalFileHandle } from '../storage/filePicker';
import { useProjectStore } from '../store/useProjectStore';

function makeFile(name: string, content: string, type = 'text/plain'): File {
  return new File([content], name, { type, lastModified: 1700000000000 });
}

describe('project import history storage', () => {
  beforeEach(async () => {
    await clearAllProjectHistory();
    useProjectStore.getState().resetProject();
  });

  it('saves, sorts by lastAccessedAt, preserves importedAt on access, and deletes records', async () => {
    const fileA = makeFile('Gerber_BoardA.zip', 'A'.repeat(2048), 'application/zip');
    const fileB = makeFile('BOM_BoardA.csv', 'Designator,Comment\nR1,10k', 'text/csv');

    const recA = await saveProjectHistory({
      projectName: 'BoardA',
      projectHash: 'hash_a',
      entries: [
        { file: fileA, localPath: 'BoardA/Gerber_BoardA.zip' },
        { file: fileB, localPath: 'BoardA/BOM_BoardA.csv' },
      ],
      componentCount: 12,
      now: 1700000001000,
    });

    expect(recA.totalSize).toBe(fileA.size + fileB.size);
    expect(recA.importedAt).toBe(1700000001000);
    expect(recA.lastAccessedAt).toBe(1700000001000);
    expect(recA.files.map((f) => f.localPath)).toEqual([
      'BoardA/Gerber_BoardA.zip',
      'BoardA/BOM_BoardA.csv',
    ]);

    const fileC = makeFile('Gerber_BoardB.zip', 'B'.repeat(4096), 'application/zip');
    const recB = await saveProjectHistory({
      projectName: 'BoardB',
      projectHash: 'hash_b',
      entries: [{ file: fileC, localPath: 'Gerber_BoardB.zip' }],
      componentCount: 5,
      now: 1700000005000,
    });

    // BoardB 导入更晚，排在最前
    let list = await listProjectHistory();
    expect(list.map((r) => r.id)).toEqual([recB.id, recA.id]);

    // 重新访问 BoardA：仅更新 lastAccessedAt，保留原 importedAt，且排到第 1 位
    const touched = await touchProjectHistoryAccess(recA.id, 1700000010000);
    expect(touched?.importedAt).toBe(1700000001000);
    expect(touched?.lastAccessedAt).toBe(1700000010000);

    list = await listProjectHistory();
    expect(list.map((r) => r.id)).toEqual([recA.id, recB.id]);

    // 恢复 BoardA 文件内容
    const loaded = await loadProjectHistoryEntries(recA.id);
    expect(loaded).not.toBeNull();
    expect(loaded!.entries).toHaveLength(2);
    expect(loaded!.entries[0].localPath).toBe('BoardA/Gerber_BoardA.zip');
    expect(loaded!.entries[0].file.size).toBe(2048);

    // 删除单条记录
    await deleteProjectHistory(recA.id);
    list = await listProjectHistory();
    expect(list.map((r) => r.id)).toEqual([recB.id]);
    expect(await loadProjectHistoryEntries(recA.id)).toBeNull();
  });

  it('prefers granted local FileSystemFileHandle and falls back to cached blob otherwise', async () => {
    const cachedFile = makeFile('BOM.csv', 'Designator,Comment\nR1,1k', 'text/csv');
    const diskUpdatedFile = makeFile('BOM.csv', 'Designator,Comment\nR1,10k\nR2,10k', 'text/csv');

    const grantedHandle: LocalFileHandle = {
      kind: 'file',
      name: 'BOM.csv',
      queryPermission: async () => 'granted',
      getFile: async () => diskUpdatedFile,
    };

    const rec = await saveProjectHistory({
      projectName: 'HandleBoard',
      projectHash: 'hash_handle',
      entries: [{ file: cachedFile, localPath: 'HandleBoard/BOM.csv', handle: grantedHandle }],
      componentCount: 1,
      now: 1700000000000,
    });

    expect(rec.files[0].hasLocalHandle).toBe(true);

    const loadedFresh = await loadProjectHistoryEntries(rec.id);
    expect(loadedFresh?.source).toBe('handle');
    expect(await loadedFresh?.entries[0].file.text()).toContain('R2,10k');

    // 当句柄处于 prompt 状态时，零弹窗回退到缓存 Blob
    const promptHandle: LocalFileHandle = {
      kind: 'file',
      name: 'BOM.csv',
      queryPermission: async () => 'prompt',
      getFile: async () => diskUpdatedFile,
    };
    const rec2 = await saveProjectHistory({
      projectName: 'PromptBoard',
      projectHash: 'hash_prompt',
      entries: [{ file: cachedFile, localPath: 'PromptBoard/BOM.csv', handle: promptHandle }],
      componentCount: 1,
      now: 1700000002000,
    });

    const loadedCache = await loadProjectHistoryEntries(rec2.id);
    expect(loadedCache?.source).toBe('cache');
    expect(await loadedCache?.entries[0].file.text()).toContain('R1,1k');
  });

  it('merges incremental session files by filename or unique slot without duplicates', () => {
    const existing: ImportedFileEntry[] = [
      { file: makeFile('Gerber.zip', 'g'), localPath: 'Gerber.zip', slotKey: 'model-gerber-zip' },
      { file: makeFile('BOM_v1.csv', 'b1'), localPath: 'BOM_v1.csv', slotKey: 'bom' },
    ];
    const incoming: ImportedFileEntry[] = [
      { file: makeFile('BOM_v2.csv', 'b2'), localPath: 'BOM_v2.csv', slotKey: 'bom' },
      { file: makeFile('CPL.csv', 'c1'), localPath: 'CPL.csv', slotKey: 'cpl' },
    ];

    const merged = mergeSessionEntries(existing, incoming);
    expect(merged.map((e) => e.file.name)).toEqual(['Gerber.zip', 'BOM_v2.csv', 'CPL.csv']);
  });

  it('integrates with useProjectStore: import -> homepage history -> reopen -> delete', async () => {
    const objText = [
      'v 0 0 0',
      'v 40 0 0',
      'v 40 40 1.6',
      'v 0 40 1.6',
      'f 1 2 3',
      'f 1 3 4',
    ].join('\n');
    const bomCsv = 'Designator,Comment,Footprint,Supplier Part\nR1,10k,R0603,C25804\n';
    const cplCsv = 'Designator,Mid X,Mid Y,Layer,Rotation\nR1,10mm,20mm,Top,0\n';

    const objFile = makeFile('Board_TestBoard.obj', objText, 'text/plain');
    const bomFile = makeFile('BOM_TestBoard.csv', bomCsv, 'text/csv');
    const cplFile = makeFile('CPL_TestBoard.csv', cplCsv, 'text/csv');

    await useProjectStore.getState().ingestFiles([
      { file: objFile, localPath: 'TestBoard/Board_TestBoard.obj' },
      { file: bomFile, localPath: 'TestBoard/BOM_TestBoard.csv' },
      { file: cplFile, localPath: 'TestBoard/CPL_TestBoard.csv' },
    ]);

    let state = useProjectStore.getState();
    expect(state.hasProject).toBe(true);
    expect(state.projectHistory).toHaveLength(1);
    const record = state.projectHistory[0];
    expect(record.files.map((f) => f.localPath)).toEqual([
      'TestBoard/Board_TestBoard.obj',
      'TestBoard/BOM_TestBoard.csv',
      'TestBoard/CPL_TestBoard.csv',
    ]);
    expect(record.totalSize).toBe(objFile.size + bomFile.size + cplFile.size);
    const originalImportedAt = record.importedAt;

    // 返回主页
    useProjectStore.getState().resetProject();
    expect(useProjectStore.getState().hasProject).toBe(false);

    // 稍等几毫秒再从历史重新打开，验证 lastAccessedAt 更新而 importedAt 保持不变
    await new Promise((r) => setTimeout(r, 15));
    await useProjectStore.getState().openHistoryProject(record.id);

    state = useProjectStore.getState();
    expect(state.hasProject).toBe(true);
    expect(state.components).toHaveLength(1);
    expect(state.components[0].designator).toBe('R1');
    expect(state.projectHistory[0].importedAt).toBe(originalImportedAt);
    expect(state.projectHistory[0].lastAccessedAt).toBeGreaterThan(originalImportedAt);

    // 删除该历史记录
    await useProjectStore.getState().deleteHistoryRecord(record.id);
    expect(useProjectStore.getState().projectHistory).toHaveLength(0);
  });

  it('formats file sizes and timestamps cleanly', () => {
    expect(formatFileSize(0)).toBe('0 B');
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(1536)).toBe('1.50 KB');
    expect(formatFileSize(4 * 1024 * 1024 + 512 * 1024)).toBe('4.50 MB');
    expect(formatDateTime(new Date(2026, 11, 23, 9, 5, 8).getTime())).toBe('2026-12-23 09:05:08');
  });
});
