import React, { useMemo, useRef } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Compass,
  Copy,
  Download,
  ExternalLink,
  Focus,
  RotateCcw,
  Upload,
} from 'lucide-react';
import { getComponentGroupKey } from '../core/ingestion/dataMerger';
import { useProjectStore } from '../core/store/useProjectStore';
import { buildOnlineModelSearchLinks } from '../core/three/onlineModelResolver';

export const InspectorPanel: React.FC = () => {
  const components = useProjectStore((s) => s.components);
  const selectedDesignator = useProjectStore((s) => s.selectedDesignator);
  const solderedMap = useProjectStore((s) => s.solderedMap);
  const diagnostics = useProjectStore((s) => s.diagnostics);
  const fileStatus = useProjectStore((s) => s.fileStatus);
  const projectHash = useProjectStore((s) => s.projectHash);

  const toggleSoldered = useProjectStore((s) => s.toggleSoldered);
  const selectComponent = useProjectStore((s) => s.selectComponent);
  const requestFocusComponent = useProjectStore((s) => s.requestFocusComponent);
  const clearAllSoldered = useProjectStore((s) => s.clearAllSoldered);
  const exportProgressJson = useProjectStore((s) => s.exportProgressJson);
  const importProgressJson = useProjectStore((s) => s.importProgressJson);
  const showToast = useProjectStore((s) => s.showToast);

  const importInputRef = useRef<HTMLInputElement | null>(null);

  const selected = useMemo(
    () => components.find((c) => c.designator === selectedDesignator) ?? null,
    [components, selectedDesignator]
  );

  const siblings = useMemo(() => {
    if (!selected) return [];
    const key = getComponentGroupKey(selected);
    return components.filter((c) => getComponentGroupKey(c) === key);
  }, [components, selected]);

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(`已复制${label}：${text}`, 'success');
    } catch {
      showToast('剪贴板写入失败，请手动选中复制', 'warning');
    }
  };

  const handleExport = () => {
    const json = exportProgressJson();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `solder-progress-${projectHash || 'pcb'}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出焊接进度与校准配置 JSON', 'success');
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const text = await f.text();
    importProgressJson(text);
    e.target.value = '';
  };

  const jumpToNextUnsolderedSibling = () => {
    if (!selected || siblings.length <= 1) return;
    const idx = siblings.findIndex((s) => s.designator === selected.designator);
    for (let offset = 1; offset <= siblings.length; offset++) {
      const candidate = siblings[(idx + offset) % siblings.length];
      if (!solderedMap[candidate.designator]) {
        selectComponent(candidate.designator, { focus: true, highlightGroup: true });
        return;
      }
    }
    showToast('该货号下的全部器件均已焊接完成！', 'success');
  };

  const solderedTotal = useMemo(
    () => components.filter((c) => solderedMap[c.designator]).length,
    [components, solderedMap]
  );

  const topCount = useMemo(() => components.filter((c) => c.layer === 'TOP').length, [components]);
  const bottomCount = components.length - topCount;

  return (
    <aside className="panel panel-right">
      <div className="panel-header">
        <div className="panel-title-row">
          <h2 className="panel-title">{selected ? '元器件详情 Inspector' : '工程总览'}</h2>
          {selected && (
            <button
              className="btn btn-sm btn-ghost"
              onClick={() => requestFocusComponent(selected.designator)}
              title="聚焦镜头到此器件"
            >
              <Focus size={13} />
              聚焦
            </button>
          )}
        </div>
      </div>

      <div className="panel-body">
        {selected ? (
          <>
            <div className="inspector-hero">
              <div className="inspector-des-row">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span className="inspector-designator mono">{selected.designator}</span>
                  <span
                    className={`tag mono ${
                      selected.layer === 'TOP' ? 'tag-layer-top' : 'tag-layer-bottom'
                    }`}
                  >
                    {selected.layer}
                  </span>
                </div>
                <button
                  className="btn btn-icon btn-sm"
                  onClick={() => void copyText(selected.designator, '位号')}
                  title="复制位号"
                >
                  <Copy size={13} />
                </button>
              </div>

              <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>
                {selected.comment}
              </div>

              <button
                id="btn-toggle-soldered"
                className={`solder-toggle-btn ${solderedMap[selected.designator] ? 'is-soldered' : ''}`}
                onClick={() => toggleSoldered(selected.designator)}
              >
                {solderedMap[selected.designator] ? (
                  <>
                    <CheckCircle2 size={16} />
                    已焊接完成（点击撤销）
                  </>
                ) : (
                  <>
                    <Check size={16} />
                    标记为已焊接
                    <span className="kbd" style={{ marginLeft: 4 }}>
                      Space
                    </span>
                  </>
                )}
              </button>
            </div>

            {selected.unmatchedBom && (
              <div
                style={{
                  marginTop: 10,
                  padding: '8px 10px',
                  borderRadius: 8,
                  background: 'var(--accent-gold-dim)',
                  border: '1px solid rgba(234, 179, 8, 0.35)',
                  color: '#fde047',
                  fontSize: 12,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <AlertTriangle size={15} style={{ flexShrink: 0 }} />
                该位号仅存在于坐标文件，未在 BOM 表中匹配到货号信息。
              </div>
            )}

            <div className="spec-section">
              <div className="spec-title">采购与规格参数</div>
              <div className="spec-table">
                <div className="spec-row">
                  <span className="spec-key">立创货号</span>
                  <span className="spec-val mono">
                    {selected.lcscPart ? (
                      <>
                        <a
                          className="lcsc-link"
                          href={`https://so.szlcsc.com/global.html?k=${encodeURIComponent(
                            selected.lcscPart
                          )}`}
                          target="_blank"
                          rel="noreferrer"
                          title="在立创商城查询规格书与库存"
                        >
                          {selected.lcscPart}
                          <ExternalLink size={12} />
                        </a>
                        <button
                          className="btn btn-icon btn-sm"
                          style={{ width: 24, height: 24 }}
                          onClick={() => void copyText(selected.lcscPart, '立创货号')}
                          title="复制立创货号"
                        >
                          <Copy size={11} />
                        </button>
                      </>
                    ) : (
                      <span style={{ color: 'var(--text-muted)' }}>—</span>
                    )}
                  </span>
                </div>

                <div className="spec-row">
                  <span className="spec-key">器件值 / 型号</span>
                  <span className="spec-val">
                    <span>{selected.comment}</span>
                    <button
                      className="btn btn-icon btn-sm"
                      style={{ width: 24, height: 24 }}
                      onClick={() => void copyText(selected.comment, '器件型号')}
                    >
                      <Copy size={11} />
                    </button>
                  </span>
                </div>

                <div className="spec-row">
                  <span className="spec-key">封装 Footprint</span>
                  <span className="spec-val mono">{selected.footprint || '—'}</span>
                </div>

                {selected.manufacturerPart && (
                  <div className="spec-row">
                    <span className="spec-key">厂商型号 MPN</span>
                    <span className="spec-val mono" style={{ fontSize: 11.5 }}>
                      {selected.manufacturerPart}
                    </span>
                  </div>
                )}

                {selected.manufacturer && (
                  <div className="spec-row">
                    <span className="spec-key">制造商</span>
                    <span className="spec-val">{selected.manufacturer}</span>
                  </div>
                )}
              </div>
            </div>

            <div className="spec-section">
              <div className="spec-title">贴装坐标与极性朝向</div>
              <div className="spec-table">
                <div className="spec-row">
                  <span className="spec-key">CAD 坐标 (mm)</span>
                  <span className="spec-val mono">
                    X {selected.x.toFixed(2)} · Y {selected.y.toFixed(2)}
                  </span>
                </div>

                <div className="spec-row">
                  <span className="spec-key">旋转角 Rotation</span>
                  <span className="spec-val mono">
                    <span>{selected.rotation.toFixed(0)}°</span>
                    <span
                      className="rotation-compass"
                      title={`旋转角度 ${selected.rotation.toFixed(0)}°`}
                    >
                      <span
                        className="rotation-needle"
                        style={{ transform: `rotate(${-selected.rotation}deg)` }}
                      />
                    </span>
                  </span>
                </div>

                <div className="spec-row">
                  <span className="spec-key">高亮焊盘形状</span>
                  <span className="spec-val mono">
                    {selected.pads && selected.pads.length > 0
                      ? `${selected.pads.length} 个 Gerber 真实${
                          selected.pads.some((p) => p.isThroughHole) ? '焊盘/通孔' : '焊盘'
                        }`
                      : `封装估算 (${selected.estimatedSize.w.toFixed(1)}×${selected.estimatedSize.h.toFixed(1)}mm)`}
                  </span>
                </div>

                <div className="spec-row">
                  <span className="spec-key">3D 元件模型</span>
                  <span className="spec-val">
                    {selected.modelSource === 'lceda-3d' ? (
                      <span style={{ color: '#34d399', fontSize: 12 }}>LCEDA 导出模型</span>
                    ) : selected.modelSource === 'lceda-cloned' ? (
                      <span style={{ color: '#34d399', fontSize: 12 }}>LCEDA 同封装补齐</span>
                    ) : selected.modelSource === 'online-kicad' ? (
                      <span style={{ color: '#38bdf8', fontSize: 12 }}>联网匹配 (KiCad)</span>
                    ) : (
                      <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                        留空 (按焊盘高亮)
                      </span>
                    )}
                  </span>
                </div>
              </div>

              {selected.modelSource === 'none' && (
                <div className="model-search-links">
                  {buildOnlineModelSearchLinks(selected).map((item) => (
                    <a
                      key={item.label}
                      className="model-search-chip"
                      href={item.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {item.label}
                      <ExternalLink size={10} />
                    </a>
                  ))}
                </div>
              )}
            </div>

            <div className="spec-section">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <div className="spec-title">同货号位号 ({siblings.length} 颗)</div>
                {siblings.length > 1 && (
                  <button
                    className="btn btn-sm btn-active"
                    style={{ height: 23, fontSize: 11 }}
                    onClick={jumpToNextUnsolderedSibling}
                  >
                    下一颗未焊
                    <ArrowRight size={11} />
                  </button>
                )}
              </div>
              <div className="designator-grid">
                {siblings.map((sib) => {
                  const isCur = sib.designator === selected.designator;
                  const isDone = Boolean(solderedMap[sib.designator]);
                  return (
                    <button
                      key={sib.designator}
                      className={`des-chip ${isCur ? 'selected' : ''} ${isDone ? 'soldered' : ''}`}
                      onClick={() =>
                        selectComponent(sib.designator, { focus: true, highlightGroup: true })
                      }
                    >
                      {isDone && <Check size={11} />}
                      <span>{sib.designator}</span>
                      <span
                        className="des-layer-dot"
                        style={{ color: sib.layer === 'TOP' ? '#7dd3fc' : '#fde047' }}
                      >
                        {sib.layer === 'TOP' ? 'T' : 'B'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="stat-grid">
              <div className="stat-card">
                <span className="stat-val mono">{components.length}</span>
                <span className="stat-label">板载器件总数</span>
              </div>
              <div className="stat-card">
                <span className="stat-val mono" style={{ color: 'var(--accent-emerald)' }}>
                  {solderedTotal}
                </span>
                <span className="stat-label">已焊接完成</span>
              </div>
              <div className="stat-card">
                <span className="stat-val mono" style={{ color: '#7dd3fc' }}>
                  {topCount}
                </span>
                <span className="stat-label">TOP 顶层器件</span>
              </div>
              <div className="stat-card">
                <span className="stat-val mono" style={{ color: '#fde047' }}>
                  {bottomCount}
                </span>
                <span className="stat-label">BOTTOM 底层器件</span>
              </div>
            </div>

            <div className="spec-section">
              <div className="spec-title">文件流水线状态</div>
              <div className="spec-table">
                <div className="spec-row">
                  <span className="spec-key">3D 模型</span>
                  <span className="spec-val mono" style={{ fontSize: 11 }}>
                    {fileStatus.modelFileName || '虚拟基板预览'}
                  </span>
                </div>
                <div className="spec-row">
                  <span className="spec-key">BOM 清单</span>
                  <span className="spec-val mono" style={{ fontSize: 11 }}>
                    {fileStatus.bomFileName
                      ? `${fileStatus.bomCount} 位号 (${fileStatus.bomEncoding})`
                      : '未导入'}
                  </span>
                </div>
                <div className="spec-row">
                  <span className="spec-key">坐标文件</span>
                  <span className="spec-val mono" style={{ fontSize: 11 }}>
                    {fileStatus.cplFileName
                      ? `${fileStatus.cplCount} 器件 (${fileStatus.cplEncoding})`
                      : '未导入'}
                  </span>
                </div>
                {diagnostics && (
                  <div className="spec-row">
                    <span className="spec-key">BOM-坐标匹配率</span>
                    <span className="spec-val mono" style={{ color: 'var(--accent-emerald)' }}>
                      {diagnostics.matchedCount} / {diagnostics.totalComponents}
                    </span>
                  </div>
                )}
              </div>
            </div>

            {diagnostics &&
              (diagnostics.cplOnlyDesignators.length > 0 ||
                diagnostics.bomOnlyDesignators.length > 0) && (
                <div className="spec-section">
                  <div className="spec-title">数据诊断提示</div>
                  <div
                    style={{
                      padding: 10,
                      borderRadius: 8,
                      background: 'var(--bg-surface)',
                      border: '1px solid var(--border-subtle)',
                      fontSize: 11.5,
                      color: 'var(--text-secondary)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    {diagnostics.cplOnlyDesignators.length > 0 && (
                      <div>
                        仅在坐标中 ({diagnostics.cplOnlyDesignators.length})：
                        <span className="mono" style={{ color: '#fde047' }}>
                          {diagnostics.cplOnlyDesignators.slice(0, 12).join(', ')}
                          {diagnostics.cplOnlyDesignators.length > 12 ? ' ...' : ''}
                        </span>
                      </div>
                    )}
                    {diagnostics.bomOnlyDesignators.length > 0 && (
                      <div>
                        仅在 BOM 中无坐标 ({diagnostics.bomOnlyDesignators.length})：
                        <span className="mono" style={{ color: 'var(--text-muted)' }}>
                          {diagnostics.bomOnlyDesignators.slice(0, 12).join(', ')}
                          {diagnostics.bomOnlyDesignators.length > 12 ? ' ...' : ''}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              )}

            <div className="spec-section">
              <div className="spec-title">焊接进度持久化 ({projectHash || '—'})</div>
              <input
                ref={importInputRef}
                type="file"
                accept=".json"
                style={{ display: 'none' }}
                onChange={(e) => void handleImportFile(e)}
              />
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button className="btn btn-sm" onClick={handleExport}>
                  <Download size={12} />
                  导出进度 JSON
                </button>
                <button className="btn btn-sm" onClick={() => importInputRef.current?.click()}>
                  <Upload size={12} />
                  恢复进度
                </button>
                <button
                  className="btn btn-sm btn-ghost"
                  onClick={clearAllSoldered}
                  disabled={solderedTotal === 0}
                >
                  <RotateCcw size={12} />
                  清空勾选
                </button>
              </div>
            </div>

            <div className="spec-section">
              <div className="spec-title">快捷操作指南</div>
              <div className="spec-table" style={{ fontSize: 11.5 }}>
                <div className="spec-row">
                  <span className="spec-key">点击 3D 板面器件</span>
                  <span className="spec-val">查询货号并高亮同料</span>
                </div>
                <div className="spec-row">
                  <span className="spec-key">切换当前器件已焊</span>
                  <span className="spec-val">
                    <span className="kbd">Space</span>
                  </span>
                </div>
                <div className="spec-row">
                  <span className="spec-key">翻转 PCB 正反面</span>
                  <span className="spec-val">
                    <span className="kbd">F</span>
                  </span>
                </div>
                <div className="spec-row">
                  <span className="spec-key">切换上 / 下一个器件</span>
                  <span className="spec-val">
                    <span className="kbd">←</span> <span className="kbd">→</span>
                  </span>
                </div>
              </div>
            </div>

            <div
              style={{
                marginTop: 14,
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                color: 'var(--text-muted)',
                fontSize: 11.5,
              }}
            >
              <Compass size={14} />
              点击 3D 板面上的任意元器件或左侧位号芯片开始核对焊接
            </div>
          </>
        )}
      </div>
    </aside>
  );
};
