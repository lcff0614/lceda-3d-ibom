import React, { useEffect, useRef, useState } from 'react';
import { Check, Layers, Palette } from 'lucide-react';
import { PCB_COLOR_PRESETS, resolvePcbTheme } from '../core/gerber/pcbThemes';
import { useProjectStore } from '../core/store/useProjectStore';

export const PcbAppearancePopover: React.FC = () => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const pcbAppearance = useProjectStore((s) => s.pcbAppearance);
  const fileStatus = useProjectStore((s) => s.fileStatus);
  const updatePcbAppearance = useProjectStore((s) => s.updatePcbAppearance);

  const theme = resolvePcbTheme(pcbAppearance);
  const isObjModel = fileStatus.modelType === 'obj-zip' || fileStatus.modelType === 'obj';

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

  return (
    <div ref={rootRef} className="appearance-anchor">
      <button
        id="btn-pcb-appearance"
        className={`btn btn-sm ${open ? 'btn-active' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title="手动切换 PCB 阻焊颜色、表面工艺与图层显示"
      >
        <span
          className="swatch-dot"
          style={{ background: theme.swatchHex }}
        />
        <Palette size={13} />
        PCB 颜色
      </button>

      {open && (
        <div className="appearance-popover" role="dialog" aria-label="PCB 颜色与外观设置">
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
                    {active && <Check size={13} color={darkCheck ? '#111827' : '#ffffff'} strokeWidth={3} />}
                  </button>
                );
              })}

              <label
                className={`swatch-btn swatch-custom ${pcbAppearance.preset === 'custom' ? 'active' : ''}`}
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
                图层显示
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

          {fileStatus.gerberSummary && (
            <div className="appearance-meta mono">
              Gerber: {fileStatus.gerberSummary.widthMm}×{fileStatus.gerberSummary.heightMm}mm ·{' '}
              {fileStatus.gerberSummary.layers.length} 层 · {fileStatus.gerberSummary.drillCount} 孔
            </div>
          )}

          {isObjModel && (
            <div className="appearance-hint">
              当前为 OBJ 烘焙贴图模型，换色与图层开关仅对 Gerber / 虚拟板生效。
            </div>
          )}
        </div>
      )}
    </div>
  );
};
