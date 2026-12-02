import React, { useMemo, useState } from 'react';
import { Crosshair, FlipVertical2, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { useProjectStore } from '../core/store/useProjectStore';
import { DEFAULT_ALIGNMENT } from '../core/three/spatialAligner';

export const CalibrationBar: React.FC = () => {
  const showCalibrationBar = useProjectStore((s) => s.showCalibrationBar);
  const alignment = useProjectStore((s) => s.alignment);
  const components = useProjectStore((s) => s.components);
  const calibration = useProjectStore((s) => s.calibration);

  const updateAlignment = useProjectStore((s) => s.updateAlignment);
  const setShowCalibrationBar = useProjectStore((s) => s.setShowCalibrationBar);
  const startTwoPointCalibration = useProjectStore((s) => s.startTwoPointCalibration);
  const cancelCalibration = useProjectStore((s) => s.cancelCalibration);

  const [pickedRef1, setPickedRef1] = useState<string>('');
  const [pickedRef2, setPickedRef2] = useState<string>('');

  // 自动选择距离最远的两个器件作为默认校准基准点，提高仿射求解精度
  const defaultRefs = useMemo<[string, string]>(() => {
    if (components.length < 2) return ['', ''];
    const topComps = components.filter((c) => c.layer === 'TOP');
    const pool = topComps.length >= 2 ? topComps : components;

    let bestA = pool[0];
    let bestB = pool[pool.length - 1];
    let maxDist = -1;
    const sample = pool.slice(0, 40);
    for (let i = 0; i < sample.length; i++) {
      for (let j = i + 1; j < sample.length; j++) {
        const d = Math.hypot(sample[i].x - sample[j].x, sample[i].y - sample[j].y);
        if (d > maxDist) {
          maxDist = d;
          bestA = sample[i];
          bestB = sample[j];
        }
      }
    }
    return [bestA.designator, bestB.designator];
  }, [components]);

  const ref1 = components.some((c) => c.designator === pickedRef1) ? pickedRef1 : defaultRefs[0];
  const ref2 = components.some((c) => c.designator === pickedRef2) ? pickedRef2 : defaultRefs[1];
  const setRef1 = setPickedRef1;
  const setRef2 = setPickedRef2;

  if (!showCalibrationBar) return null;

  const isCalibrating = calibration.step !== 'idle';

  return (
    <div className="calibration-drawer">
      <div className="calib-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <SlidersHorizontal size={15} color="#38bdf8" />
          <strong style={{ fontSize: 13 }}>3D 空间坐标对齐与两点校准器</strong>
          <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
            解决 USB / 排针伸出板框引起的包围盒偏移，参数按工程自动保存
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            className="btn btn-sm btn-ghost"
            onClick={() => updateAlignment({ ...DEFAULT_ALIGNMENT }, true)}
            title="重置全部对齐参数"
          >
            <RotateCcw size={12} />
            重置参数
          </button>
          <button
            className="btn btn-icon btn-sm btn-ghost"
            onClick={() => setShowCalibrationBar(false)}
            title="收起校准栏"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* 手动微调网格 */}
      <div className="calib-grid">
        <div className="field-group">
          <div className="field-label">
            <span>Offset X (mm)</span>
            <span className="mono">{alignment.offsetX.toFixed(2)}</span>
          </div>
          <input
            type="number"
            step="0.2"
            className="number-input"
            value={alignment.offsetX}
            onChange={(e) =>
              updateAlignment({ offsetX: Number.parseFloat(e.target.value) || 0 })
            }
          />
          <input
            type="range"
            min={-60}
            max={60}
            step={0.1}
            className="range-input"
            value={Math.max(-60, Math.min(60, alignment.offsetX))}
            onChange={(e) => updateAlignment({ offsetX: Number.parseFloat(e.target.value) })}
          />
        </div>

        <div className="field-group">
          <div className="field-label">
            <span>Offset Y (mm)</span>
            <span className="mono">{alignment.offsetY.toFixed(2)}</span>
          </div>
          <input
            type="number"
            step="0.2"
            className="number-input"
            value={alignment.offsetY}
            onChange={(e) =>
              updateAlignment({ offsetY: Number.parseFloat(e.target.value) || 0 })
            }
          />
          <input
            type="range"
            min={-60}
            max={60}
            step={0.1}
            className="range-input"
            value={Math.max(-60, Math.min(60, alignment.offsetY))}
            onChange={(e) => updateAlignment({ offsetY: Number.parseFloat(e.target.value) })}
          />
        </div>

        <div className="field-group">
          <div className="field-label">
            <span>比例缩放 Scale</span>
            <span className="mono">{alignment.scale.toFixed(3)}</span>
          </div>
          <input
            type="number"
            step="0.01"
            min="0.01"
            max="100"
            className="number-input"
            value={alignment.scale}
            onChange={(e) => {
              const v = Number.parseFloat(e.target.value);
              if (v > 0) updateAlignment({ scale: v });
            }}
          />
          <input
            type="range"
            min={0.5}
            max={2.0}
            step={0.005}
            className="range-input"
            value={Math.max(0.5, Math.min(2.0, alignment.scale))}
            onChange={(e) => updateAlignment({ scale: Number.parseFloat(e.target.value) })}
          />
        </div>

        <div className="field-group">
          <div className="field-label">
            <span>基板厚度 (mm)</span>
            <span className="mono">{alignment.boardThickness.toFixed(2)}</span>
          </div>
          <input
            type="number"
            step="0.1"
            min="0.2"
            max="6"
            className="number-input"
            value={alignment.boardThickness}
            onChange={(e) => {
              const v = Number.parseFloat(e.target.value);
              if (v >= 0.2) updateAlignment({ boardThickness: v });
            }}
          />
          <input
            type="range"
            min={0.4}
            max={3.2}
            step={0.1}
            className="range-input"
            value={Math.max(0.4, Math.min(3.2, alignment.boardThickness))}
            onChange={(e) => updateAlignment({ boardThickness: Number.parseFloat(e.target.value) })}
          />
        </div>

        <div className="field-group">
          <div className="field-label">
            <span>碰撞盒透明度</span>
            <span className="mono">{Math.round(alignment.hitboxOpacity * 100)}%</span>
          </div>
          <input
            type="range"
            min={0.15}
            max={0.95}
            step={0.05}
            className="range-input"
            style={{ marginTop: 8 }}
            value={alignment.hitboxOpacity}
            onChange={(e) => updateAlignment({ hitboxOpacity: Number.parseFloat(e.target.value) })}
          />
        </div>

        <div className="field-group" style={{ gap: 6 }}>
          <div className="field-label">
            <span>坐标系适配</span>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              id="btn-flip-y"
              className={`btn btn-sm ${alignment.flipY ? 'btn-active' : ''}`}
              style={{ flex: 1 }}
              onClick={() => updateAlignment({ flipY: !alignment.flipY })}
            >
              <FlipVertical2 size={13} />
              Y 轴翻转
            </button>
            <button
              id="btn-axis-mode"
              className={`btn btn-sm ${alignment.axisMode === 'XZ' ? 'btn-active' : ''}`}
              onClick={() =>
                updateAlignment({ axisMode: alignment.axisMode === 'XY' ? 'XZ' : 'XY' })
              }
              title="切换 3D 模型平铺轴向（部分导出工具为 Y-up）"
            >
              轴向 {alignment.axisMode}
            </button>
          </div>
        </div>
      </div>

      {/* 两点基准校准向导 */}
      <div className="calib-wizard-row">
        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)' }}>
          两点基准校准：
        </span>

        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12 }}>
          <span style={{ color: '#38bdf8' }}>基准点 1</span>
          <select
            className="select-input"
            value={ref1}
            onChange={(e) => setRef1(e.target.value)}
            disabled={components.length < 2 || isCalibrating}
          >
            {components.map((c) => (
              <option key={c.designator} value={c.designator}>
                {c.designator} ({c.layer})
              </option>
            ))}
          </select>
        </label>

        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12 }}>
          <span style={{ color: '#f97316' }}>基准点 2</span>
          <select
            className="select-input"
            value={ref2}
            onChange={(e) => setRef2(e.target.value)}
            disabled={components.length < 2 || isCalibrating}
          >
            {components.map((c) => (
              <option key={c.designator} value={c.designator}>
                {c.designator} ({c.layer})
              </option>
            ))}
          </select>
        </label>

        {isCalibrating ? (
          <button className="btn btn-sm btn-amber" onClick={cancelCalibration}>
            取消标定
          </button>
        ) : (
          <button
            id="btn-start-two-point"
            className="btn btn-sm btn-primary"
            disabled={components.length < 2 || !ref1 || !ref2 || ref1 === ref2}
            onClick={() => startTwoPointCalibration(ref1, ref2)}
          >
            <Crosshair size={13} />
            开始两点精准校准
          </button>
        )}
      </div>
    </div>
  );
};
