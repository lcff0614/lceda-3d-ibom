import React, { useEffect, useRef, useState } from 'react';
import { Box, Check, Globe, Layers, Loader2, Palette, RotateCw } from 'lucide-react';
import { PCB_COLOR_PRESETS, resolvePcbTheme } from '../core/gerber/pcbThemes';
import { useProjectStore } from '../core/store/useProjectStore';

export const PcbAppearancePopover: React.FC = () => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const pcbAppearance = useProjectStore((s) => s.pcbAppearance);
  const fileStatus = useProjectStore((s) => s.fileStatus);
  const gerberBoard = useProjectStore((s) => s.gerberBoard);
  const isLoadingOnlineModels = useProjectStore((s) => s.isLoadingOnlineModels);
  const updatePcbAppearance = useProjectStore((s) => s.updatePcbAppearance);

  const theme = resolvePcbTheme(pcbAppearance);
  const hasLceda3D = Boolean(fileStatus.componentModelFileName);
  const hasOverlayOnGerber = Boolean(gerberBoard && hasLceda3D);
  const isObjOnly =
    !gerberBoard && (fileStatus.modelType === 'obj-zip' || fileStatus.modelType === 'obj');

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  const cycleOverlayRotation = () => {
    const next = ((pcbAppearance.overlayRotateZ + 90) % 360) as 0 | 90 | 180 | 270;
    updatePcbAppearance({ overlayRotateZ: next });
  };

  return (
    <div ref={rootRef} className="appearance-anchor">
      <button
        id="btn-pcb-appearance"
        className={`btn btn-sm ${open ? 'btn-active' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title="手动切换 PCB 阻焊颜色、表面工艺、图层与 3D 元器件模型策略"
      >
        <span className="swatch-dot" style={{ background: theme.swatchHex }} />
        <Palette size={13} />
        PCB 颜色 / 模型
        {isLoadingOnlineModels && <Loader2 size={12} className="spin" />}
      </button>

      {open && (
        <div className="appearance-popover" role="dialog" aria-label="PCB 颜色与 3D 元件设置">
          <div className="appearance-section">
            <div className="appearance-label">
              <span>阻焊颜色</span>
              <span className="mono" style={{ color: 'var(--text-muted)', fontSize: 11 }}>
                {theme.label}
              </span>
            </div>

            <div className="swatch-grid">
              {PCB_COLOR_PRESETS.map((preset) => {
                const active = pcbAppearance.preset === preset.id;
                const darkCheck = preset.id === 'white' || preset.id === 'yellow';
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={`swatch-btn ${active ? 'active' : ''}`}
                    style={{ background: preset.swatchHex }}
                    title={preset.label}
                    onClick={() => updatePcbAppearance({ preset: preset.id })}
                  >
                    {active && (
                      <Check size={13} color={darkCheck ? '#111827' : '#ffffff'} strokeWidth={3} />
                    )}
                  </button>
                );
              })}

              <label
                className={`swatch-btn swatch-custom ${
                  pcbAppearance.preset === 'custom' ? 'active' : ''
                }`}
                style={{
                  background:
                    pcbAppearance.preset === 'custom'
                      ? pcbAppearance.customHex
                      : 'conic-gradient(#ef4444, #eab308, #10b981, #38bdf8, #8b5cf6, #ef4444)',
                }}
                title="自定义 PCB 阻焊颜色"
              >
                <input
                  type="color"
                  value={pcbAppearance.customHex}
                  onChange={(e) =>
                    updatePcbAppearance({ preset: 'custom', customHex: e.target.value })
                  }
                  style={{ opacity: 0, position: 'absolute', inset: 0, cursor: 'pointer' }}
                />
                {pcbAppearance.preset === 'custom' && (
                  <Check size={12} color="#ffffff" strokeWidth={3} />
                )}
              </label>
            </div>
          </div>

          <div className="appearance-section">
            <div className="appearance-label">
              <span>焊盘表面工艺</span>
            </div>
            <div className="finish-row">
              <button
                type="button"
                className={`btn btn-sm ${pcbAppearance.finish === 'enig' ? 'btn-active' : ''}`}
                style={{ flex: 1 }}
                onClick={() => updatePcbAppearance({ finish: 'enig' })}
              >
                <span className="swatch-dot" style={{ background: '#dcb64d' }} />
                沉金 ENIG
              </button>
              <button
                type="button"
                className={`btn btn-sm ${pcbAppearance.finish === 'hasl' ? 'btn-active' : ''}`}
                style={{ flex: 1 }}
                onClick={() => updatePcbAppearance({ finish: 'hasl' })}
              >
                <span className="swatch-dot" style={{ background: '#cfd7e2' }} />
                喷锡 HASL
              </button>
            </div>
          </div>

          <div className="appearance-section">
            <div className="appearance-label">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Layers size={12} color="#38bdf8" />
                PCB 图层显示
              </span>
            </div>
            <div className="layer-toggle-grid">
              <label className="layer-check">
                <input
                  type="checkbox"
                  checked={pcbAppearance.showCopper}
                  onChange={(e) => updatePcbAppearance({ showCopper: e.target.checked })}
                />
                铜皮走线
              </label>
              <label className="layer-check">
                <input
                  type="checkbox"
                  checked={pcbAppearance.showPads}
                  onChange={(e) => updatePcbAppearance({ showPads: e.target.checked })}
                />
                开窗焊盘
              </label>
              <label className="layer-check">
                <input
                  type="checkbox"
                  checked={pcbAppearance.showSilkscreen}
                  onChange={(e) => updatePcbAppearance({ showSilkscreen: e.target.checked })}
                />
                丝印文字
              </label>
              <label className="layer-check">
                <input
                  type="checkbox"
                  checked={pcbAppearance.showDrills}
                  onChange={(e) => updatePcbAppearance({ showDrills: e.target.checked })}
                />
                钻孔通孔
              </label>
            </div>
          </div>

          <div className="appearance-section" style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10 }}>
            <div className="appearance-label">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Box size={12} color="#38bdf8" />
                3D 元器件模型
              </span>
              {hasLceda3D && (
                <span className="mono" style={{ fontSize: 10.5, color: '#34d399' }}>
                  LCEDA {fileStatus.componentModelType?.toUpperCase()}
                </span>
              )}
            </div>

            <div className="finish-row">
              <button
                type="button"
                className={`btn btn-sm ${
                  pcbAppearance.componentVisibilityMode === 'soldered-only' &&
                  pcbAppearance.show3DComponents
                    ? 'btn-active'
                    : ''
                }`}
                style={{ flex: 1, padding: '0 6px' }}
                onClick={() =>
                  updatePcbAppearance({
                    show3DComponents: true,
                    componentVisibilityMode: 'soldered-only',
                  })
                }
                title="未焊接器件隐藏 3D 模型，标记已焊接后立即显示"
              >
                仅已焊
              </button>
              <button
                type="button"
                className={`btn btn-sm ${
                  pcbAppearance.componentVisibilityMode === 'all' && pcbAppearance.show3DComponents
                    ? 'btn-active'
                    : ''
                }`}
                style={{ flex: 1, padding: '0 6px' }}
                onClick={() =>
                  updatePcbAppearance({
                    show3DComponents: true,
                    componentVisibilityMode: 'all',
                  })
                }
                title="预览全部 3D 元器件模型"
              >
                全部显示
              </button>
              <button
                type="button"
                className={`btn btn-sm ${
                  pcbAppearance.componentVisibilityMode === 'none' || !pcbAppearance.show3DComponents
                    ? 'btn-active'
                    : ''
                }`}
                style={{ flex: 1, padding: '0 6px' }}
                onClick={() =>
                  updatePcbAppearance({
                    show3DComponents: false,
                    componentVisibilityMode: 'none',
                  })
                }
                title="隐藏全部 3D 元器件模型，仅看光板与焊盘"
              >
                隐藏
              </button>
            </div>

            {hasOverlayOnGerber && (
              <>
                <label
                  className="layer-check"
                  title="隐藏 STEP/OBJ 自带的粗糙光板，露出下方高清 Gerber 彩板"
                >
                  <input
                    type="checkbox"
                    checked={pcbAppearance.hideSourceBoard}
                    onChange={(e) => updatePcbAppearance({ hideSourceBoard: e.target.checked })}
                  />
                  隐藏原模型基板（仅保留 3D 元器件）
                </label>

                <div className="finish-row">
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ flex: 1 }}
                    onClick={cycleOverlayRotation}
                    title="若 STEP/OBJ 相对 Gerber 旋转了 90°/180°，点击微调叠加角度"
                  >
                    <RotateCw size={12} />
                    旋转 ({pcbAppearance.overlayRotateZ}°)
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${pcbAppearance.overlayFlipZ ? 'btn-active' : ''}`}
                    style={{ flex: 1 }}
                    onClick={() =>
                      updatePcbAppearance({ overlayFlipZ: !pcbAppearance.overlayFlipZ })
                    }
                    title="若 3D 元件跑到了板的另一面，点击上下翻转叠加层"
                  >
                    上下翻转
                  </button>
                </div>
              </>
            )}

            {fileStatus.overlayStats && (
              <div className="appearance-meta mono" style={{ color: '#34d399' }}>
                3D 绑定 {fileStatus.overlayStats.boundComponentCount ?? 0} 颗
                {Boolean(fileStatus.overlayStats.siblingClonedCount) &&
                  ` + 同封装补齐 ${fileStatus.overlayStats.siblingClonedCount} 颗`}
                {Math.abs(fileStatus.overlayStats.detectedScale - 1) > 0.01 &&
                  ` · ${fileStatus.overlayStats.detectedScale}×`}
              </div>
            )}

            <div className="appearance-label" style={{ marginTop: 2 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Globe size={12} color="#38bdf8" />
                缺失 3D 模型策略
              </span>
            </div>
            <div className="finish-row">
              <button
                type="button"
                className={`btn btn-sm ${
                  pcbAppearance.missingModelStrategy === 'empty' ? 'btn-active' : ''
                }`}
                style={{ flex: 1 }}
                onClick={() => updatePcbAppearance({ missingModelStrategy: 'empty' })}
                title="缺失模型的器件保持空白，直接按真实焊盘/通孔形状高亮"
              >
                留空 (焊盘)
              </button>
              <button
                type="button"
                className={`btn btn-sm ${
                  pcbAppearance.missingModelStrategy === 'online' ? 'btn-active' : ''
                }`}
                style={{ flex: 1 }}
                onClick={() => updatePcbAppearance({ missingModelStrategy: 'online' })}
                disabled={isLoadingOnlineModels}
                title="从开源 KiCad 3D 库联网拉取常见标准封装 STEP，找不到则自动留空"
              >
                {isLoadingOnlineModels ? (
                  <>
                    <Loader2 size={12} className="spin" />
                    匹配中...
                  </>
                ) : (
                  '联网补齐'
                )}
              </button>
            </div>
          </div>

          {fileStatus.gerberSummary && (
            <div className="appearance-meta mono">
              Gerber: {fileStatus.gerberSummary.widthMm}×{fileStatus.gerberSummary.heightMm}mm ·{' '}
              {fileStatus.gerberSummary.layers.length} 层 · {fileStatus.gerberSummary.drillCount} 孔
              {Boolean(fileStatus.onlineModelCount) && ` · 联网+${fileStatus.onlineModelCount}`}
            </div>
          )}

          {isObjOnly && (
            <div className="appearance-hint">
              当前仅导入了 OBJ 烘焙模型，建议再拖入一份 Gerber.zip 以启用高清换色与真实焊盘高亮。
            </div>
          )}
        </div>
      )}
    </div>
  );
};
