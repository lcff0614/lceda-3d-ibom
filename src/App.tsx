import React, { useEffect, useMemo, useRef } from 'react';
import {
  Cpu,
  FlipHorizontal2,
  FolderUp,
  Home,
  Layers,
  Play,
  SlidersHorizontal,
} from 'lucide-react';
import { BomGroupList } from './components/BomGroupList';
import { CalibrationBar } from './components/CalibrationBar';
import { DropZoneOverlay } from './components/DropZoneOverlay';
import { InspectorPanel } from './components/InspectorPanel';
import { Viewport3D } from './components/Viewport3D';
import { PCB_FILE_ACCEPT_ATTR, pickLocalFiles } from './core/storage/filePicker';
import { useProjectStore } from './core/store/useProjectStore';

export function App() {
  const hasProject = useProjectStore((s) => s.hasProject);
  const projectName = useProjectStore((s) => s.projectName);
  const components = useProjectStore((s) => s.components);
  const solderedMap = useProjectStore((s) => s.solderedMap);
  const cameraLayer = useProjectStore((s) => s.cameraLayer);
  const lockedLayer = useProjectStore((s) => s.lockedLayer);
  const selectedDesignator = useProjectStore((s) => s.selectedDesignator);
  const showCalibrationBar = useProjectStore((s) => s.showCalibrationBar);
  const calibration = useProjectStore((s) => s.calibration);
  const toast = useProjectStore((s) => s.toast);

  const loadProjectHistory = useProjectStore((s) => s.loadProjectHistory);
  const ingestFiles = useProjectStore((s) => s.ingestFiles);
  const loadDemoProject = useProjectStore((s) => s.loadDemoProject);
  const resetProject = useProjectStore((s) => s.resetProject);
  const requestFlipLayer = useProjectStore((s) => s.requestFlipLayer);
  const setShowCalibrationBar = useProjectStore((s) => s.setShowCalibrationBar);
  const toggleSoldered = useProjectStore((s) => s.toggleSoldered);
  const selectComponent = useProjectStore((s) => s.selectComponent);
  const setHighlightedGroupKey = useProjectStore((s) => s.setHighlightedGroupKey);
  const cancelCalibration = useProjectStore((s) => s.cancelCalibration);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeLayer = lockedLayer ?? cameraLayer;

  useEffect(() => {
    void loadProjectHistory();
  }, [loadProjectHistory]);

  const solderedCount = useMemo(
    () => components.filter((c) => solderedMap[c.designator]).length,
    [components, solderedMap]
  );

  const progressPct =
    components.length > 0 ? Math.round((solderedCount / components.length) * 100) : 0;

  // 全局高频焊接快捷键 (Space 标记已焊 / F 翻转正反面 / ←→ 切换器件 / Esc 取消)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }

      if (!hasProject) return;

      if (e.code === 'Space' && selectedDesignator) {
        e.preventDefault();
        toggleSoldered(selectedDesignator);
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        requestFlipLayer(activeLayer === 'TOP' ? 'BOTTOM' : 'TOP');
      } else if (e.key === 'Escape') {
        if (calibration.step !== 'idle') {
          cancelCalibration();
        } else {
          selectComponent(null);
          setHighlightedGroupKey(null);
        }
      } else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && components.length > 0) {
        e.preventDefault();
        const idx = selectedDesignator
          ? components.findIndex((c) => c.designator === selectedDesignator)
          : -1;
        const delta = e.key === 'ArrowRight' ? 1 : -1;
        const nextIdx =
          idx === -1
            ? 0
            : (idx + delta + components.length) % components.length;
        selectComponent(components[nextIdx].designator, {
          focus: true,
          highlightGroup: true,
        });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    hasProject,
    selectedDesignator,
    activeLayer,
    calibration.step,
    components,
    toggleSoldered,
    requestFlipLayer,
    cancelCalibration,
    selectComponent,
    setHighlightedGroupKey,
  ]);

  const handleUploadChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length > 0) {
      void ingestFiles(files);
    }
    e.target.value = '';
  };

  const handleImportClick = () => {
    void pickLocalFiles(fileInputRef.current).then((entries) => {
      if (entries && entries.length > 0) {
        void ingestFiles(entries);
      }
    });
  };

  return (
    <div className="app-shell">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={PCB_FILE_ACCEPT_ATTR}
        style={{ display: 'none' }}
        onChange={handleUploadChange}
      />

      {/* 顶部工具栏 */}
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand">
            <div className="brand-mark">
              <Cpu size={16} />
            </div>
            <h1 className="brand-title">PCB 3D 焊接助手</h1>
          </div>

          {hasProject && (
            <div className="project-badge" title={projectName}>
              <Layers size={13} color="#38bdf8" style={{ flexShrink: 0 }} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{projectName}</span>
            </div>
          )}
        </div>

        {/* 正反面切换与焊接进度 */}
        <div className="topbar-center">
          {hasProject && (
            <>
              <div className="segmented" role="group" aria-label="正反面视角切换">
                <button
                  id="btn-view-top"
                  className={`segmented-btn ${activeLayer === 'TOP' ? 'active-top' : ''}`}
                  onClick={() => requestFlipLayer('TOP')}
                >
                  TOP 顶层
                </button>
                <button
                  id="btn-view-bottom"
                  className={`segmented-btn ${activeLayer === 'BOTTOM' ? 'active-bottom' : ''}`}
                  onClick={() => requestFlipLayer('BOTTOM')}
                >
                  BOTTOM 底层
                </button>
              </div>

              <button
                id="btn-flip-board"
                className="btn btn-sm"
                onClick={() => requestFlipLayer(activeLayer === 'TOP' ? 'BOTTOM' : 'TOP')}
                title="快捷键 F 翻转板面"
              >
                <FlipHorizontal2 size={13} />
                翻面 <span className="kbd">F</span>
              </button>

              <div className="progress-pill" title="已焊接进度（按工程哈希自动持久化）">
                <span style={{ color: 'var(--text-secondary)' }}>已焊</span>
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: `${progressPct}%` }} />
                </div>
                <span className="mono" style={{ fontWeight: 600, color: '#34d399' }}>
                  {solderedCount}/{components.length} ({progressPct}%)
                </span>
              </div>
            </>
          )}
        </div>

        {/* 右侧工程控制 */}
        <div className="topbar-right">
          {hasProject && (
            <button
              id="btn-toggle-calibration"
              className={`btn btn-sm ${showCalibrationBar ? 'btn-active' : ''}`}
              onClick={() => setShowCalibrationBar(!showCalibrationBar)}
            >
              <SlidersHorizontal size={13} />
              坐标校准
            </button>
          )}

          <button
            id="btn-import-files"
            className="btn btn-sm btn-primary"
            onClick={handleImportClick}
          >
            <FolderUp size={13} />
            导入文件
          </button>

          {!hasProject ? (
            <button className="btn btn-sm btn-emerald" onClick={loadDemoProject}>
              <Play size={13} />
              演示板
            </button>
          ) : (
            <button
              id="btn-reset-project"
              className="btn btn-sm btn-ghost"
              onClick={resetProject}
              title="返回导入主页并查看历史记录"
            >
              <Home size={13} />
              主页
            </button>
          )}
        </div>
      </header>

      {/* 三栏工作台 */}
      <main className="workspace">
        <BomGroupList />

        <section style={{ position: 'relative', minWidth: 0, minHeight: 0 }}>
          <Viewport3D />
          <CalibrationBar />
        </section>

        <InspectorPanel />

        {/* 首页引导 & 全局拖拽上传遮罩 */}
        <DropZoneOverlay />
      </main>

      {/* 全局 Toast 提示 */}
      {toast && (
        <div className={`toast toast-${toast.type}`} role="status">
          {toast.text}
        </div>
      )}
    </div>
  );
}

export default App;
