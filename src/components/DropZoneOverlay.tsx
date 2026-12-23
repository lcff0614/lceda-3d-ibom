import React, { useEffect, useRef, useState } from 'react';
import {
  Box,
  CheckCircle2,
  Cpu,
  FileSpreadsheet,
  MapPin,
  Play,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import {
  extractDroppedFileEntries,
  PCB_FILE_ACCEPT_ATTR,
  pickLocalFiles,
} from '../core/storage/filePicker';
import { useProjectStore } from '../core/store/useProjectStore';
import { ProjectHistoryTable } from './ProjectHistoryTable';

export const DropZoneOverlay: React.FC = () => {
  const hasProject = useProjectStore((s) => s.hasProject);
  const isLoading = useProjectStore((s) => s.isLoading);
  const fileStatus = useProjectStore((s) => s.fileStatus);
  const ingestFiles = useProjectStore((s) => s.ingestFiles);
  const loadDemoProject = useProjectStore((s) => s.loadDemoProject);

  const [isDraggingWindow, setIsDraggingWindow] = useState(false);
  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onDragEnter = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setIsDraggingWindow(true);
    };
    const onDragOver = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
    };
    const onDragLeave = (e: DragEvent) => {
      e.preventDefault();
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setIsDraggingWindow(false);
      }
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      dragDepthRef.current = 0;
      setIsDraggingWindow(false);
      const entriesPromise = extractDroppedFileEntries(e.dataTransfer);
      void entriesPromise.then((entries) => {
        if (entries.length > 0) {
          void ingestFiles(entries);
        }
      });
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [ingestFiles]);

  const handleFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    if (picked.length > 0) {
      void ingestFiles(picked);
    }
    e.target.value = '';
  };

  const handleTriggerClick = () => {
    if (isLoading) return;
    void pickLocalFiles(fileInputRef.current).then((entries) => {
      if (entries && entries.length > 0) {
        void ingestFiles(entries);
      }
    });
  };

  // 已进入工程时，仅在拖拽文件经过窗口时显示半透明覆盖层
  if (hasProject && !isDraggingWindow) {
    return null;
  }

  return (
    <div className={hasProject ? 'dropzone-drag-overlay' : 'dropzone-landing'}>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={PCB_FILE_ACCEPT_ATTR}
        style={{ display: 'none' }}
        onChange={handleFilePick}
      />

      <div className={`dropzone-card ${!hasProject ? 'dropzone-card-landing' : ''}`}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div className="brand-mark" style={{ width: 38, height: 38, borderRadius: 10 }}>
              <Cpu size={20} />
            </div>
            <div>
              <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, letterSpacing: '-0.02em' }}>
                {hasProject ? '松开鼠标以追加或更新工程文件' : 'PCB 3D 焊接辅助查询系统'}
              </h2>
              <p style={{ margin: '3px 0 0', fontSize: 12.5, color: 'var(--text-secondary)' }}>
                拖入嘉立创 Gerber.zip（+ 可选 .step / OBJ.zip 3D 元件）、BOM 与坐标文件，高清还原真实焊盘、丝印与 3D 元件
              </p>
            </div>
          </div>
        </div>

        <div
          id="dropzone-trigger"
          className={`dropzone-area ${isDraggingWindow ? 'dragging' : ''}`}
          onClick={handleTriggerClick}
        >
          <Upload size={28} color="#38bdf8" />
          <div style={{ fontSize: 14, fontWeight: 600 }}>
            {isLoading ? '正在解析文件与构建 3D 场景...' : '拖拽文件或文件夹到此处，或点击选择多个文件'}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            推荐同时拖入 <span className="mono">Gerber.zip + .step + BOM + 坐标</span>，或全部打包在同一个 <span className="mono">.zip</span>
          </div>
        </div>

        <div className="file-slot-grid">
          <div className={`file-slot ${fileStatus.modelFileName ? 'loaded' : ''}`}>
            <div className="file-slot-title">
              {fileStatus.modelFileName ? (
                <CheckCircle2 size={14} color="#10b981" />
              ) : (
                <Box size={14} color="#38bdf8" />
              )}
              1. PCB 图层 / 3D 模型 (Gerber.zip + .step)
            </div>
            <div className="file-slot-desc">
              {fileStatus.modelFileName
                ? [
                    fileStatus.gerberSummary
                      ? `Gerber ${fileStatus.gerberSummary.widthMm}×${fileStatus.gerberSummary.heightMm}mm`
                      : fileStatus.modelFileName,
                    fileStatus.componentModelFileName && fileStatus.gerberSummary
                      ? `+ ${fileStatus.componentModelFileName}`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' ')
                : 'Gerber 还原真实板框/焊盘/丝印与换色；附加 .step / OBJ.zip 叠加嘉立创 3D 元件'}
            </div>
          </div>

          <div className={`file-slot ${fileStatus.bomFileName ? 'loaded' : ''}`}>
            <div className="file-slot-title">
              {fileStatus.bomFileName ? (
                <CheckCircle2 size={14} color="#10b981" />
              ) : (
                <FileSpreadsheet size={14} color="#38bdf8" />
              )}
              2. BOM 清单 (.csv)
            </div>
            <div className="file-slot-desc">
              {fileStatus.bomFileName
                ? `${fileStatus.bomFileName} (${fileStatus.bomCount} 位号)`
                : '自动兼容 UTF-8 / GBK，自动拆解合并位号如 C1,C2,C3'}
            </div>
          </div>

          <div className={`file-slot ${fileStatus.cplFileName ? 'loaded' : ''}`}>
            <div className="file-slot-title">
              {fileStatus.cplFileName ? (
                <CheckCircle2 size={14} color="#10b981" />
              ) : (
                <MapPin size={14} color="#38bdf8" />
              )}
              3. 坐标文件 (.csv)
            </div>
            <div className="file-slot-desc">
              {fileStatus.cplFileName
                ? `${fileStatus.cplFileName} (${fileStatus.cplCount} 器件)`
                : '自动解码 UTF-16LE / Tab 分隔，自动换算 mm/mil 单位'}
            </div>
          </div>
        </div>

        {/* 主页历史导入记录 */}
        {!hasProject && <ProjectHistoryTable />}

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
            paddingTop: 4,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--text-muted)' }}>
            <ShieldCheck size={14} color="#10b981" />
            100% 本地浏览器内存运算，不上传图纸，导入历史与焊接进度仅保存在本机浏览器
          </div>

          {!hasProject && (
            <button
              id="btn-load-demo"
              className="btn btn-emerald"
              style={{ height: 34, padding: '0 14px', fontSize: 12.5 }}
              onClick={loadDemoProject}
            >
              <Play size={14} />
              加载示例开发板立即体验
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

