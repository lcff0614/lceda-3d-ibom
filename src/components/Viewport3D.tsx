import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Crosshair, Eye, EyeOff, Lock, RotateCcw, Unlock } from 'lucide-react';
import { useProjectStore } from '../core/store/useProjectStore';
import { HitboxManager } from '../core/three/hitboxManager';
import { PickController } from '../core/three/pickController';
import { SceneManager } from '../core/three/sceneManager';
import { computeAutoAlignment, normalizeModelGroup } from '../core/three/spatialAligner';
import { applyComponentVisibility } from '../core/three/stepLoader';
import type { BoardBounds } from '../types/pcb';
import { PcbAppearancePopover } from './PcbAppearancePopover';

interface HoverPopup {
  x: number;
  y: number;
  designator: string;
  comment: string;
  lcscPart: string;
  footprint: string;
  soldered: boolean;
}

export const Viewport3D: React.FC = () => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sceneMgrRef = useRef<SceneManager | null>(null);
  const hitboxMgrRef = useRef<HitboxManager | null>(null);
  const pickCtrlRef = useRef<PickController | null>(null);
  const modelWrapperRef = useRef<THREE.Group | null>(null);
  const boundsRef = useRef<BoardBounds | null>(null);
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);
  const lastCameraFitVersionRef = useRef<number>(-1);

  const [hoverPopup, setHoverPopup] = useState<HoverPopup | null>(null);

  const modelHandle = useProjectStore((s) => s.modelHandle);
  const modelVersion = useProjectStore((s) => s.modelVersion);
  const cameraFitVersion = useProjectStore((s) => s.cameraFitVersion);
  const gerberBoard = useProjectStore((s) => s.gerberBoard);
  const pcbAppearance = useProjectStore((s) => s.pcbAppearance);
  const components = useProjectStore((s) => s.components);
  const alignment = useProjectStore((s) => s.alignment);
  const alignmentDirty = useProjectStore((s) => s.alignmentDirty);
  const cameraLayer = useProjectStore((s) => s.cameraLayer);
  const lockedLayer = useProjectStore((s) => s.lockedLayer);
  const selectedDesignator = useProjectStore((s) => s.selectedDesignator);
  const hoveredDesignator = useProjectStore((s) => s.hoveredDesignator);
  const highlightedGroupKey = useProjectStore((s) => s.highlightedGroupKey);
  const solderedMap = useProjectStore((s) => s.solderedMap);
  const dimSoldered = useProjectStore((s) => s.dimSoldered);
  const calibration = useProjectStore((s) => s.calibration);
  const cameraCommand = useProjectStore((s) => s.cameraCommand);

  const setCameraLayer = useProjectStore((s) => s.setCameraLayer);
  const setLockedLayer = useProjectStore((s) => s.setLockedLayer);
  const setDimSoldered = useProjectStore((s) => s.setDimSoldered);
  const selectComponent = useProjectStore((s) => s.selectComponent);
  const setHoveredDesignator = useProjectStore((s) => s.setHoveredDesignator);
  const updateAlignment = useProjectStore((s) => s.updateAlignment);
  const recordCalibrationMeshPoint = useProjectStore((s) => s.recordCalibrationMeshPoint);
  const cancelCalibration = useProjectStore((s) => s.cancelCalibration);
  const requestResetCamera = useProjectStore((s) => s.requestResetCamera);

  const activeLayer = lockedLayer ?? cameraLayer;
  const isCalibrating = calibration.step !== 'idle';

  const solderedSet = useMemo(() => {
    const set = new Set<string>();
    for (const [k, v] of Object.entries(solderedMap)) {
      if (v) set.add(k);
    }
    return set;
  }, [solderedMap]);

  // 1. 初始化 Three.js 场景与管理器
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const sceneMgr = new SceneManager(el, (detectedLayer) => {
      setCameraLayer(detectedLayer);
    });
    const hitboxMgr = new HitboxManager();
    const pickCtrl = new PickController();

    sceneMgr.scene.add(hitboxMgr.root);

    sceneMgrRef.current = sceneMgr;
    hitboxMgrRef.current = hitboxMgr;
    pickCtrlRef.current = pickCtrl;

    return () => {
      sceneMgr.scene.remove(hitboxMgr.root);
      hitboxMgr.dispose();
      sceneMgr.dispose();
      sceneMgrRef.current = null;
      hitboxMgrRef.current = null;
      pickCtrlRef.current = null;
    };
  }, [setCameraLayer]);

  // 2. 挂载 / 更新 3D 模型并执行包围盒归一化
  useEffect(() => {
    const sceneMgr = sceneMgrRef.current;
    if (!sceneMgr) return;

    if (modelWrapperRef.current) {
      sceneMgr.scene.remove(modelWrapperRef.current);
      modelWrapperRef.current = null;
    }

    if (!modelHandle) return;

    const { wrapper, bounds } = normalizeModelGroup(modelHandle.group, alignment.axisMode);
    sceneMgr.scene.add(wrapper);
    modelWrapperRef.current = wrapper;
    boundsRef.current = bounds;

    // 仅在加载新模型/新工程时自动重置视角，切换 PCB 颜色或图层开关时保持当前视角
    if (lastCameraFitVersionRef.current !== cameraFitVersion) {
      lastCameraFitVersionRef.current = cameraFitVersion;
      sceneMgr.fitToBounds(bounds, false);
    }

    // 若用户尚未做过手动/持久校准，自动按模型包围盒居中对齐碰撞盒
    if (!alignmentDirty && components.length > 0) {
      const auto = computeAutoAlignment(bounds, components, {
        axisMode: alignment.axisMode,
        flipY: alignment.flipY,
        scale: alignment.scale,
        hitboxOpacity: alignment.hitboxOpacity,
      });
      updateAlignment(auto, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelHandle, modelVersion, cameraFitVersion, alignment.axisMode]);

  // 3. 当器件列表变化时重建 InstancedMesh
  useEffect(() => {
    const hitboxMgr = hitboxMgrRef.current;
    if (!hitboxMgr) return;
    hitboxMgr.setComponents(components, alignment);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [components]);

  // 4. 当对齐参数变化时实时更新碰撞盒矩阵
  useEffect(() => {
    const hitboxMgr = hitboxMgrRef.current;
    if (!hitboxMgr) return;
    hitboxMgr.updateTransforms(alignment);
  }, [alignment]);

  // 5. 当选中/悬停/同货号高亮/焊接状态/当前朝向面变化时更新视觉着色与边框
  useEffect(() => {
    const hitboxMgr = hitboxMgrRef.current;
    if (!hitboxMgr) return;
    hitboxMgr.updateVisualState({
      selectedDesignator,
      hoveredDesignator,
      highlightedGroupKey,
      solderedSet,
      dimSoldered,
      activeLayer,
      opacity: alignment.hitboxOpacity,
    });
  }, [
    components,
    alignment,
    selectedDesignator,
    hoveredDesignator,
    highlightedGroupKey,
    solderedSet,
    dimSoldered,
    activeLayer,
  ]);

  // 5b. 实时按焊接状态控制每个 3D 元器件显隐（未焊接不显示模型，已焊接立即显示）
  useEffect(() => {
    const wrapper = modelWrapperRef.current;
    if (!wrapper) return;
    const effectiveMode = pcbAppearance.show3DComponents
      ? pcbAppearance.componentVisibilityMode
      : 'none';
    const hideSubstrate = Boolean(gerberBoard && pcbAppearance.hideSourceBoard);
    applyComponentVisibility(wrapper, solderedMap, effectiveMode, hideSubstrate);
  }, [
    modelHandle,
    modelVersion,
    solderedMap,
    gerberBoard,
    pcbAppearance.show3DComponents,
    pcbAppearance.componentVisibilityMode,
    pcbAppearance.hideSourceBoard,
  ]);

  // 6. 渲染两点校准十字标记点
  useEffect(() => {
    const hitboxMgr = hitboxMgrRef.current;
    if (!hitboxMgr) return;
    const pins: Array<{ x: number; y: number; color: number }> = [];
    if (calibration.point1?.mesh) {
      pins.push({ x: calibration.point1.mesh.x, y: calibration.point1.mesh.y, color: 0x38bdf8 });
    }
    if (calibration.point2?.mesh) {
      pins.push({ x: calibration.point2.mesh.x, y: calibration.point2.mesh.y, color: 0xf97316 });
    }
    hitboxMgr.setCalibrationPins(pins, alignment.boardThickness, activeLayer);
  }, [calibration, alignment.boardThickness, activeLayer]);

  // 7. 响应外部相机控制指令（翻面 / 聚焦器件 / 重置视角）
  useEffect(() => {
    const sceneMgr = sceneMgrRef.current;
    if (!sceneMgr || !cameraCommand) return;

    if (cameraCommand.type === 'flip' && cameraCommand.layer) {
      sceneMgr.flipToLayer(cameraCommand.layer);
    } else if (
      cameraCommand.type === 'focus' &&
      cameraCommand.x !== undefined &&
      cameraCommand.y !== undefined &&
      cameraCommand.layer
    ) {
      sceneMgr.focusOnPoint(cameraCommand.x, cameraCommand.y, cameraCommand.layer);
    } else if (cameraCommand.type === 'reset') {
      if (boundsRef.current) {
        sceneMgr.fitToBounds(boundsRef.current, false);
      } else {
        sceneMgr.resetView(cameraCommand.layer ?? 'TOP');
      }
    }
  }, [cameraCommand]);

  // 鼠标交互：悬停预览 + 点击拾取（区分拖拽旋转与精准点击）
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    pointerDownPosRef.current = { x: e.clientX, y: e.clientY };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const sceneMgr = sceneMgrRef.current;
    const hitboxMgr = hitboxMgrRef.current;
    const pickCtrl = pickCtrlRef.current;
    const container = containerRef.current;
    if (!sceneMgr || !hitboxMgr || !pickCtrl || !container) return;

    // 拖拽中不触发悬停检测
    if (e.buttons !== 0 || isCalibrating) {
      if (hoverPopup) setHoverPopup(null);
      return;
    }

    const res = pickCtrl.pickComponent(
      e.clientX,
      e.clientY,
      sceneMgr.renderer.domElement,
      sceneMgr.camera,
      hitboxMgr,
      activeLayer,
      alignment
    );

    if (res.component) {
      const rect = container.getBoundingClientRect();
      setHoveredDesignator(res.component.designator);
      setHoverPopup({
        x: Math.min(e.clientX - rect.left, Math.max(16, rect.width - 240)),
        y: Math.max(e.clientY - rect.top, 40),
        designator: res.component.designator,
        comment: res.component.comment,
        lcscPart: res.component.lcscPart,
        footprint: res.component.footprint,
        soldered: Boolean(solderedMap[res.component.designator]),
      });
    } else {
      if (hoveredDesignator !== null) setHoveredDesignator(null);
      if (hoverPopup) setHoverPopup(null);
    }
  };

  const handlePointerLeave = () => {
    setHoveredDesignator(null);
    setHoverPopup(null);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !pointerDownPosRef.current) return;
    const dx = e.clientX - pointerDownPosRef.current.x;
    const dy = e.clientY - pointerDownPosRef.current.y;
    pointerDownPosRef.current = null;

    // 移动超过 5px 视为相机旋转/平移操作，不触发拾取
    if (Math.hypot(dx, dy) > 5) return;

    const sceneMgr = sceneMgrRef.current;
    const hitboxMgr = hitboxMgrRef.current;
    const pickCtrl = pickCtrlRef.current;
    if (!sceneMgr || !hitboxMgr || !pickCtrl) return;

    // 两点校准模式：采集 3D 模型表面物理坐标
    if (isCalibrating) {
      const pt = pickCtrl.pickSurfacePoint(
        e.clientX,
        e.clientY,
        sceneMgr.renderer.domElement,
        sceneMgr.camera,
        modelWrapperRef.current,
        activeLayer,
        alignment.boardThickness
      );
      if (pt) {
        recordCalibrationMeshPoint(pt);
      }
      return;
    }

    const res = pickCtrl.pickComponent(
      e.clientX,
      e.clientY,
      sceneMgr.renderer.domElement,
      sceneMgr.camera,
      hitboxMgr,
      activeLayer,
      alignment
    );

    if (res.component) {
      selectComponent(res.component.designator, { focus: false, highlightGroup: true });
    }
  };

  return (
    <div className="viewport-container">
      <div
        ref={containerRef}
        id="pcb-webgl-viewport"
        className={`viewport-canvas ${isCalibrating ? 'calibrating' : ''}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerLeave}
      />

      {/* 左上角朝向面与图例 HUD */}
      <div className="hud-top-left">
        <div className="hud-badge">
          <span className={`layer-dot ${activeLayer === 'TOP' ? 'top' : 'bottom'}`} />
          <span className="mono" style={{ fontWeight: 600 }}>
            {activeLayer === 'TOP' ? 'TOP 顶层拾取中' : 'BOTTOM 底层拾取中'}
          </span>
          <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>
            {lockedLayer ? '(已锁定)' : '(自动随视角)'}
          </span>
        </div>

        <div className="hud-badge" style={{ gap: 10, fontSize: 11, color: 'var(--text-secondary)' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <i style={{ width: 8, height: 8, borderRadius: 2, background: '#f97316' }} />
            当前选中
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <i style={{ width: 8, height: 8, borderRadius: 2, background: '#38bdf8' }} />
            同货号高亮
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <i style={{ width: 8, height: 8, borderRadius: 2, background: '#10b981' }} />
            已焊完成
          </span>
        </div>
      </div>

      {/* 右上角快捷视口工具 */}
      <div className="hud-top-right">
        <PcbAppearancePopover />

        <button
          id="btn-lock-layer"
          className={`btn btn-sm ${lockedLayer ? 'btn-amber' : ''}`}
          onClick={() => setLockedLayer(lockedLayer ? null : cameraLayer)}
          title={lockedLayer ? '取消锁定拾取面，恢复随视角自动切换' : '锁定当前拾取面'}
        >
          {lockedLayer ? <Lock size={13} /> : <Unlock size={13} />}
          {lockedLayer ? `锁定 ${lockedLayer}` : '自动双面隔离'}
        </button>

        <button
          id="btn-dim-soldered"
          className={`btn btn-sm ${dimSoldered ? 'btn-active' : ''}`}
          onClick={() => setDimSoldered(!dimSoldered)}
          title="淡化已焊接器件的碰撞盒，突出未焊器件"
        >
          {dimSoldered ? <EyeOff size={13} /> : <Eye size={13} />}
          {dimSoldered ? '已淡化已焊' : '淡化已焊'}
        </button>

        <button
          id="btn-reset-camera"
          className="btn btn-sm"
          onClick={requestResetCamera}
          title="重置 3D 视角"
        >
          <RotateCcw size={13} />
          复位
        </button>
      </div>

      {/* 两点校准引导横幅 */}
      {isCalibrating && (
        <div className="calibration-banner">
          <Crosshair size={16} color="#f97316" />
          <span>
            {calibration.step === 'pick-point-1' ? (
              <>
                <strong>步骤 1 / 2：</strong>请在 3D 板面上点击{' '}
                <span className="mono" style={{ color: '#38bdf8', fontWeight: 700 }}>
                  {calibration.point1?.designator}
                </span>{' '}
                的焊盘中心
              </>
            ) : (
              <>
                <strong>步骤 2 / 2：</strong>请在 3D 板面上点击{' '}
                <span className="mono" style={{ color: '#f97316', fontWeight: 700 }}>
                  {calibration.point2?.designator}
                </span>{' '}
                的焊盘中心
              </>
            )}
          </span>
          <button className="btn btn-sm" onClick={cancelCalibration}>
            取消
          </button>
        </div>
      )}

      {/* 悬停器件轻量 Tooltip */}
      {hoverPopup && !isCalibrating && (
        <div
          className="hover-tooltip"
          style={{
            left: hoverPopup.x,
            top: hoverPopup.y,
          }}
        >
          <div className="hover-tooltip-title mono">
            <span>{hoverPopup.designator}</span>
            {hoverPopup.soldered && (
              <span
                style={{
                  fontSize: 10,
                  padding: '0 5px',
                  borderRadius: 4,
                  background: 'rgba(16,185,129,0.22)',
                  color: '#34d399',
                }}
              >
                已焊
              </span>
            )}
          </div>
          <div className="hover-tooltip-sub">{hoverPopup.comment}</div>
          <div className="hover-tooltip-sub mono" style={{ fontSize: 11, color: '#7dd3fc' }}>
            {hoverPopup.lcscPart || '无立创货号'} · {hoverPopup.footprint || '未知封装'}
          </div>
        </div>
      )}
    </div>
  );
};
