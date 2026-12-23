import React, { useState } from 'react';
import {
  Clock,
  FolderOpen,
  HardDrive,
  History,
  Loader2,
  Trash2,
} from 'lucide-react';
import {
  formatDateTime,
  formatFileSize,
  getSolderedCountForProject,
} from '../core/storage/projectHistory';
import { useProjectStore } from '../core/store/useProjectStore';
import type { ProjectHistoryRecord } from '../types/pcb';

function buildFilesTooltip(record: ProjectHistoryRecord): string {
  return record.files
    .map((f) => {
      const pathLabel = f.localPath || f.name;
      const modeTag = f.hasLocalHandle ? ' [本地句柄]' : ' [本地缓存]';
      return `${pathLabel} (${formatFileSize(f.size)})${modeTag}`;
    })
    .join('\n');
}

export const ProjectHistoryTable: React.FC = () => {
  const projectHistory = useProjectStore((s) => s.projectHistory);
  const isHistoryLoaded = useProjectStore((s) => s.isHistoryLoaded);
  const isLoading = useProjectStore((s) => s.isLoading);
  const openingHistoryId = useProjectStore((s) => s.openingHistoryId);
  const openHistoryProject = useProjectStore((s) => s.openHistoryProject);
  const deleteHistoryRecord = useProjectStore((s) => s.deleteHistoryRecord);
  const clearHistoryRecords = useProjectStore((s) => s.clearHistoryRecords);

  const [confirmClear, setConfirmClear] = useState(false);

  const handleRowOpen = (record: ProjectHistoryRecord) => {
    if (isLoading || openingHistoryId) return;
    void openHistoryProject(record.id);
  };

  const handleRowKeyDown = (e: React.KeyboardEvent<HTMLTableRowElement>, record: ProjectHistoryRecord) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleRowOpen(record);
    }
  };

  const handleDelete = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    void deleteHistoryRecord(id);
  };

  return (
    <section className="history-section" aria-label="历史导入工程记录">
      <div className="history-header">
        <div className="history-header-left">
          <History size={14} color="#38bdf8" />
          <span className="history-title">历史导入工程</span>
          <span className="history-count-badge mono">{projectHistory.length} 条</span>
          {projectHistory.length > 0 && (
            <span className="history-subtitle">点击任意行可直接重新进入工程</span>
          )}
        </div>

        {projectHistory.length > 0 && (
          <div className="history-header-actions">
            {confirmClear ? (
              <>
                <button
                  type="button"
                  className="btn btn-sm history-btn-danger"
                  onClick={() => {
                    setConfirmClear(false);
                    void clearHistoryRecords();
                  }}
                >
                  确认清空
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setConfirmClear(false)}
                >
                  取消
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setConfirmClear(true)}
                title="清空全部历史导入记录"
              >
                <Trash2 size={12} />
                清空历史
              </button>
            )}
          </div>
        )}
      </div>

      {!isHistoryLoaded ? (
        <div className="history-empty">
          <Loader2 size={13} className="spin" />
          正在读取本地历史记录...
        </div>
      ) : projectHistory.length === 0 ? (
        <div className="history-empty">
          <Clock size={13} />
          暂无历史导入记录 —— 成功导入一次工程后将自动记录本地文件并展示在此处
        </div>
      ) : (
        <div className="history-table-wrap">
          <table className="history-table">
            <thead>
              <tr>
                <th className="col-index">序号</th>
                <th className="col-name">文件名 / 本地路径</th>
                <th className="col-size">文件大小</th>
                <th className="col-time">导入时间</th>
                <th className="col-time">最后访问时间</th>
                <th className="col-action">操作</th>
              </tr>
            </thead>
            <tbody>
              {projectHistory.map((record, idx) => {
                const isOpening = openingHistoryId === record.id;
                const hasHandle = record.files.some((f) => f.hasLocalHandle);
                const solderedCount = getSolderedCountForProject(record.projectHash);
                const filesTooltip = buildFilesTooltip(record);
                const pathPreview = record.files.map((f) => f.localPath || f.name).join(' · ');

                return (
                  <tr
                    key={record.id}
                    className={`history-row ${isOpening ? 'opening' : ''}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => handleRowOpen(record)}
                    onKeyDown={(e) => handleRowKeyDown(e, record)}
                    title={`点击重新进入工程「${record.projectName}」\n${filesTooltip}`}
                  >
                    <td className="col-index mono">
                      {isOpening ? (
                        <Loader2 size={13} className="spin" color="#38bdf8" />
                      ) : (
                        idx + 1
                      )}
                    </td>

                    <td className="col-name">
                      <div className="history-name-main">
                        <FolderOpen size={13} color="#38bdf8" style={{ flexShrink: 0 }} />
                        <span className="history-project-name">{record.projectName}</span>
                        <span className="history-meta-pill mono">
                          {record.files.length} 个文件
                        </span>
                        {hasHandle && (
                          <span
                            className="history-meta-pill history-pill-handle"
                            title="已关联浏览器本地文件句柄"
                          >
                            <HardDrive size={10} />
                            本地句柄
                          </span>
                        )}
                        {record.componentCount > 0 && solderedCount > 0 && (
                          <span className="history-meta-pill history-pill-progress mono">
                            已焊 {solderedCount}/{record.componentCount}
                          </span>
                        )}
                      </div>
                      <div className="history-path-sub mono" title={filesTooltip}>
                        {pathPreview}
                      </div>
                    </td>

                    <td className="col-size mono" title={filesTooltip}>
                      {formatFileSize(record.totalSize)}
                    </td>

                    <td className="col-time mono">{formatDateTime(record.importedAt)}</td>

                    <td className="col-time mono history-time-access">
                      {formatDateTime(record.lastAccessedAt)}
                    </td>

                    <td className="col-action">
                      <button
                        type="button"
                        className="history-delete-btn"
                        aria-label={`删除历史记录 ${record.projectName}`}
                        title="删除此条历史记录"
                        onClick={(e) => handleDelete(e, record.id)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
