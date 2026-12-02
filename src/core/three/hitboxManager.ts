import * as THREE from 'three';
import type {
  AlignmentTransform,
  BoardLayer,
  ComponentEntity,
  ComponentPadShape,
  PadGeometry2D,
} from '../../types/pcb';
import { getComponentGroupKey } from '../ingestion/dataMerger';
import { componentToBoardPosition } from './spatialAligner';

export interface HitboxVisualState {
  selectedDesignator: string | null;
  hoveredDesignator: string | null;
  highlightedGroupKey: string | null;
  solderedSet: Set<string>;
  dimSoldered: boolean;
  activeLayer: BoardLayer;
  opacity: number;
}

const COLOR_DEFAULT = new THREE.Color('#38bdf8');     // 浅蓝待焊提示
const COLOR_SOLDERED = new THREE.Color('#10b981');    // 翡翠绿已焊
const COLOR_SOLDERED_DIM = new THREE.Color('#065f46');
const COLOR_BATCH = new THREE.Color('#0ea5e9');       // 同货号批量高亮亮青蓝
const COLOR_HOVER = new THREE.Color('#facc15');       // 悬停高亮明黄
const COLOR_SELECTED = new THREE.Color('#f97316');    // 当前选中琥珀橙

interface ComponentPadVisual {
  comp: ComponentEntity;
  layer: BoardLayer;
  pads: ComponentPadShape[];
  material: THREE.MeshBasicMaterial;
  meshes: THREE.Mesh[];
  geometries: THREE.BufferGeometry[];
}

function buildPadShape2D(geo: PadGeometry2D, scale: number): THREE.Shape {
  const shape = new THREE.Shape();

  if (geo.kind === 'circle') {
    const r = Math.max((geo.diameter * scale) / 2, 0.14);
    shape.absarc(0, 0, r, 0, Math.PI * 2, false);
  } else if (geo.kind === 'rect') {
    const hw = Math.max((geo.width * scale) / 2, 0.14);
    const hh = Math.max((geo.height * scale) / 2, 0.14);
    shape.moveTo(-hw, -hh);
    shape.lineTo(hw, -hh);
    shape.lineTo(hw, hh);
    shape.lineTo(-hw, hh);
    shape.closePath();
  } else if (geo.kind === 'obround') {
    const w = Math.max(geo.width * scale, 0.28);
    const h = Math.max(geo.height * scale, 0.28);
    const rx = w / 2;
    const ry = h / 2;
    const r = Math.min(rx, ry);
    if (Math.abs(w - h) < 1e-3) {
      shape.absarc(0, 0, r, 0, Math.PI * 2, false);
    } else if (w > h) {
      const flat = rx - r;
      shape.moveTo(-flat, -ry);
      shape.lineTo(flat, -ry);
      shape.absarc(flat, 0, r, -Math.PI / 2, Math.PI / 2, false);
      shape.lineTo(-flat, ry);
      shape.absarc(-flat, 0, r, Math.PI / 2, (Math.PI * 3) / 2, false);
      shape.closePath();
    } else {
      const flat = ry - r;
      shape.moveTo(-rx, -flat);
      shape.absarc(0, -flat, r, Math.PI, 0, false);
      shape.lineTo(rx, flat);
      shape.absarc(0, flat, r, 0, Math.PI, false);
      shape.closePath();
    }
  } else if (geo.kind === 'polygon' && geo.points.length >= 3) {
    shape.moveTo(geo.points[0].x * scale, geo.points[0].y * scale);
    for (let i = 1; i < geo.points.length; i++) {
      shape.lineTo(geo.points[i].x * scale, geo.points[i].y * scale);
    }
    shape.closePath();
  } else {
    shape.absarc(0, 0, 0.4, 0, Math.PI * 2, false);
  }

  // 若为通孔焊盘，在形状中心挖出真实圆孔形成环形高亮
  if (geo.holeDiameter && geo.holeDiameter > 0.08) {
    const hr = (geo.holeDiameter * scale) / 2;
    const hole = new THREE.Path();
    hole.absarc(0, 0, hr, 0, Math.PI * 2, true);
    shape.holes.push(hole);
  }

  return shape;
}

/**
 * 当工程没有导入 Gerber 焊盘数据时，根据封装类型合成合理的焊盘/通孔形状
 * （测试点 -> 圆形；阻容二端 -> 左右双焊盘；多针排针 -> 通孔环形阵列）
 */
function synthesizeFallbackPads(comp: ComponentEntity): ComponentPadShape[] {
  const w = Math.max(comp.estimatedSize.w, 0.7);
  const h = Math.max(comp.estimatedSize.h, 0.5);
  const isTestPoint = /^TP\d*/i.test(comp.designator) || /TESTPOINT|TP[-_]/i.test(comp.footprint);
  const isTwoPinSmd =
    /^(R|C|L|D|LED|FB|F)\d+/i.test(comp.designator) &&
    !/ARRAY|RN|CN|NET/i.test(comp.footprint) &&
    w >= h * 1.15;
  const isHeader =
    /^(J|P|CN|H)\d+/i.test(comp.designator) &&
    /HDR|HEADER|PIN|2X|1X|CONN|IDC/i.test(comp.footprint);

  if (isTestPoint) {
    return [
      {
        layer: comp.layer,
        isThroughHole: false,
        geometry: {
          kind: 'circle',
          x: comp.x,
          y: comp.y,
          diameter: Math.max(1.0, Math.min(w, h)),
        },
      },
    ];
  }

  if (isTwoPinSmd) {
    const padW = Math.max(0.32, w * 0.34);
    const padH = Math.max(0.35, h * 0.92);
    const offset = w / 2 - padW / 2;
    const rad = (comp.rotation * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    return [
      {
        layer: comp.layer,
        isThroughHole: false,
        geometry: {
          kind: 'rect',
          x: comp.x - offset * cos,
          y: comp.y - offset * sin,
          width: padW,
          height: padH,
          rotation: comp.rotation,
        },
      },
      {
        layer: comp.layer,
        isThroughHole: false,
        geometry: {
          kind: 'rect',
          x: comp.x + offset * cos,
          y: comp.y + offset * sin,
          width: padW,
          height: padH,
          rotation: comp.rotation,
        },
      },
    ];
  }

  if (isHeader) {
    const cols = Math.max(2, Math.min(16, Math.round(w / 2.54)));
    const rows = h >= 4.0 ? 2 : 1;
    const rad = (comp.rotation * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const pads: ComponentPadShape[] = [];
    for (let r = 0; r < rows; r++) {
      for (let col = 0; col < cols; col++) {
        const lx = cols === 1 ? 0 : -w * 0.38 + (w * 0.76 * col) / (cols - 1);
        const ly = rows === 1 ? 0 : -h * 0.25 + (h * 0.5 * r) / (rows - 1);
        const gx = comp.x + lx * cos - ly * sin;
        const gy = comp.y + lx * sin + ly * cos;
        const isPin1 = r === 0 && col === 0;
        pads.push({
          layer: comp.layer,
          isThroughHole: true,
          geometry: isPin1
            ? {
                kind: 'rect',
                x: gx,
                y: gy,
                width: 1.7,
                height: 1.7,
                rotation: comp.rotation,
                holeDiameter: 0.95,
              }
            : {
                kind: 'circle',
                x: gx,
                y: gy,
                diameter: 1.7,
                holeDiameter: 0.95,
              },
        });
      }
    }
    return pads;
  }

  return [
    {
      layer: comp.layer,
      isThroughHole: false,
      geometry: {
        kind: 'rect',
        x: comp.x,
        y: comp.y,
        width: w,
        height: h,
        rotation: comp.rotation,
      },
    },
  ];
}

/**
 * 焊盘/通孔形状高亮与点击拾取管理器：
 * - 当有 Gerber 真实焊盘数据时，严格按每个器件的实际焊盘形状（圆、矩形、跑道形、异形多边形）及通孔环渲染可点击高亮区
 * - 双面严格分面 (topPickGroup / bottomPickGroup)，杜绝穿透误点背面器件
 * - 支持悬停、选中、同货号批量高亮的逐焊盘描边与定位外环
 */
export class HitboxManager {
  public readonly root = new THREE.Group();
  public readonly topPickGroup = new THREE.Group();
  public readonly bottomPickGroup = new THREE.Group();

  private components: ComponentEntity[] = [];
  private topComponents: ComponentEntity[] = [];
  private bottomComponents: ComponentEntity[] = [];
  private visuals: ComponentPadVisual[] = [];
  private currentAlignment: AlignmentTransform | null = null;
  private lastVisualState: HitboxVisualState | null = null;

  private highlightLinesGroup = new THREE.Group();
  private calibrationPinsGroup = new THREE.Group();

  constructor() {
    this.root.name = 'pcb-hitboxes-root';
    this.topPickGroup.name = 'top-pad-hitboxes';
    this.bottomPickGroup.name = 'bottom-pad-hitboxes';
    this.highlightLinesGroup.name = 'highlight-outlines';
    this.calibrationPinsGroup.name = 'calibration-pins';
    this.root.add(
      this.topPickGroup,
      this.bottomPickGroup,
      this.highlightLinesGroup,
      this.calibrationPinsGroup
    );
  }

  public setComponents(components: ComponentEntity[], alignment: AlignmentTransform) {
    this.components = components;
    this.topComponents = components.filter(
      (c) => c.layer === 'TOP' || Boolean(c.pads?.some((p) => p.layer === 'TOP'))
    );
    this.bottomComponents = components.filter(
      (c) => c.layer === 'BOTTOM' || Boolean(c.pads?.some((p) => p.layer === 'BOTTOM'))
    );
    this.currentAlignment = alignment;
    this.rebuildPadMeshes(alignment);
    if (this.lastVisualState) {
      this.updateVisualState(this.lastVisualState);
    }
  }

  public updateTransforms(alignment: AlignmentTransform) {
    this.currentAlignment = alignment;
    this.rebuildPadMeshes(alignment);
    if (this.lastVisualState) {
      this.updateVisualState(this.lastVisualState);
    }
  }

  private rebuildPadMeshes(alignment: AlignmentTransform) {
    this.clearVisuals();

    for (const comp of this.components) {
      const effectivePads =
        comp.pads && comp.pads.length > 0 ? comp.pads : synthesizeFallbackPads(comp);

      // 按层分组（通孔接插件可能在 TOP 和 BOTTOM 两面都有真实焊盘环）
      for (const layer of ['TOP', 'BOTTOM'] as const) {
        const layerPads = effectivePads.filter((p) => p.layer === layer);
        if (layerPads.length === 0) continue;

        const mat = new THREE.MeshBasicMaterial({
          color: COLOR_DEFAULT.clone(),
          transparent: true,
          opacity: 0.24,
          depthWrite: false,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -2,
        });

        const meshes: THREE.Mesh[] = [];
        const geometries: THREE.BufferGeometry[] = [];
        const targetGroup = layer === 'TOP' ? this.topPickGroup : this.bottomPickGroup;

        for (const pad of layerPads) {
          const shape = buildPadShape2D(pad.geometry, alignment.scale);
          const geo = new THREE.ShapeGeometry(shape, 20);
          const mesh = new THREE.Mesh(geo, mat);

          const pos = componentToBoardPosition(
            { x: pad.geometry.x, y: pad.geometry.y, layer },
            alignment,
            0.055
          );
          mesh.position.copy(pos);

          const padRot =
            pad.geometry.kind === 'rect' || pad.geometry.kind === 'obround'
              ? pad.geometry.rotation
              : 0;
          mesh.rotation.z = ((alignment.flipY ? -padRot : padRot) * Math.PI) / 180;
          mesh.userData = {
            designator: comp.designator,
            component: comp,
            layer,
            pad,
          };

          targetGroup.add(mesh);
          meshes.push(mesh);
          geometries.push(geo);
        }

        this.visuals.push({
          comp,
          layer,
          pads: layerPads,
          material: mat,
          meshes,
          geometries,
        });
      }
    }
  }

  public updateVisualState(state: HitboxVisualState) {
    this.lastVisualState = state;
    const baseOpacity = Math.max(0.08, Math.min(0.95, state.opacity));

    for (const v of this.visuals) {
      const comp = v.comp;
      const isSelected = comp.designator === state.selectedDesignator;
      const isHovered = comp.designator === state.hoveredDesignator;
      const isBatch =
        state.highlightedGroupKey !== null &&
        getComponentGroupKey(comp) === state.highlightedGroupKey;
      const isSoldered = state.solderedSet.has(comp.designator);
      const isActiveSide = v.layer === state.activeLayer;

      let targetColor = COLOR_DEFAULT;
      let layerFactor = isActiveSide ? 0.32 : 0.06;

      if (isSelected) {
        targetColor = COLOR_SELECTED;
        layerFactor = isActiveSide ? 0.82 : 0.25;
      } else if (isHovered) {
        targetColor = COLOR_HOVER;
        layerFactor = isActiveSide ? 0.72 : 0.18;
      } else if (isBatch) {
        targetColor = isSoldered ? COLOR_SOLDERED : COLOR_BATCH;
        layerFactor = isActiveSide ? 0.68 : 0.2;
      } else if (isSoldered) {
        targetColor = state.dimSoldered ? COLOR_SOLDERED_DIM : COLOR_SOLDERED;
        layerFactor = isActiveSide ? (state.dimSoldered ? 0.14 : 0.42) : 0.05;
      }

      v.material.color.copy(targetColor);
      v.material.opacity = Math.min(0.92, baseOpacity * layerFactor);
    }

    this.rebuildOutlines(state);
  }

  private rebuildOutlines(state: HitboxVisualState) {
    this.clearGroup(this.highlightLinesGroup);
    if (!this.currentAlignment) return;

    const alignment = this.currentAlignment;

    for (const v of this.visuals) {
      const comp = v.comp;
      const isSelected = comp.designator === state.selectedDesignator;
      const isHovered = comp.designator === state.hoveredDesignator;
      const isBatch =
        state.highlightedGroupKey !== null &&
        getComponentGroupKey(comp) === state.highlightedGroupKey;

      if (!isSelected && !isHovered && !isBatch) continue;

      const color = isSelected
        ? 0xf97316
        : isHovered
        ? 0xfacc15
        : state.solderedSet.has(comp.designator)
        ? 0x34d399
        : 0x38bdf8;

      const zLift = isSelected ? 0.11 : 0.09;
      const lineMat = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity: v.layer === state.activeLayer ? 0.98 : 0.35,
      });

      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;

      // 为每个真实焊盘/通孔绘制锐利轮廓线（含通孔内圈）
      for (let i = 0; i < v.pads.length; i++) {
        const pad = v.pads[i];
        const shape = buildPadShape2D(pad.geometry, alignment.scale);
        const pos = componentToBoardPosition(
          { x: pad.geometry.x, y: pad.geometry.y, layer: v.layer },
          alignment,
          zLift
        );
        const padRot =
          pad.geometry.kind === 'rect' || pad.geometry.kind === 'obround'
            ? pad.geometry.rotation
            : 0;
        const rotZ = ((alignment.flipY ? -padRot : padRot) * Math.PI) / 180;

        // 外轮廓
        const outerPts = shape.getSpacedPoints(pad.geometry.kind === 'rect' ? 4 : 28);
        const outerGeo = new THREE.BufferGeometry().setFromPoints(
          outerPts.map((p) => new THREE.Vector3(p.x, p.y, 0))
        );
        const outerLine = new THREE.LineLoop(outerGeo, lineMat);
        outerLine.position.copy(pos);
        outerLine.rotation.z = rotZ;
        this.highlightLinesGroup.add(outerLine);

        // 通孔内环轮廓
        for (const hole of shape.holes) {
          const holePts = hole.getSpacedPoints(20);
          const holeGeo = new THREE.BufferGeometry().setFromPoints(
            holePts.map((p) => new THREE.Vector3(p.x, p.y, 0))
          );
          const holeLine = new THREE.LineLoop(holeGeo, lineMat);
          holeLine.position.copy(pos);
          holeLine.rotation.z = rotZ;
          this.highlightLinesGroup.add(holeLine);
        }

        // 记录该器件焊盘群的外包框，供选中定位环居中
        const padR =
          pad.geometry.kind === 'circle'
            ? (pad.geometry.diameter * alignment.scale) / 2
            : pad.geometry.kind === 'rect' || pad.geometry.kind === 'obround'
            ? (Math.max(pad.geometry.width, pad.geometry.height) * alignment.scale) / 2
            : 0.8;
        if (pos.x - padR < minX) minX = pos.x - padR;
        if (pos.x + padR > maxX) maxX = pos.x + padR;
        if (pos.y - padR < minY) minY = pos.y - padR;
        if (pos.y + padR > maxY) maxY = pos.y + padR;
      }

      // 当前选中器件在焊盘群外围绘制清晰的定位提示环
      if (isSelected && Number.isFinite(minX)) {
        const cx = (minX + maxX) / 2;
        const cy = (minY + maxY) / 2;
        const span = Math.hypot(maxX - minX, maxY - minY);
        const radius = Math.max(1.4, span * 0.56 + 0.75);
        const ringGeo = new THREE.RingGeometry(radius, radius + 0.28, 40);
        const ringMat = new THREE.MeshBasicMaterial({
          color: 0xf97316,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: v.layer === state.activeLayer ? 0.92 : 0.25,
        });
        const ring = new THREE.Mesh(ringGeo, ringMat);
        const zRing =
          v.layer === 'TOP'
            ? alignment.boardThickness / 2 + 0.14
            : -(alignment.boardThickness / 2 + 0.14);
        ring.position.set(cx, cy, zRing);
        this.highlightLinesGroup.add(ring);
      }
    }
  }

  /**
   * 渲染两点校准时在板面点击的十字标定点
   */
  public setCalibrationPins(
    pins: Array<{ x: number; y: number; color: number }>,
    boardThickness: number,
    layer: BoardLayer
  ) {
    this.clearGroup(this.calibrationPinsGroup);
    const z = layer === 'TOP' ? boardThickness / 2 + 0.5 : -(boardThickness / 2 + 0.5);

    for (const pin of pins) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.8, 1.25, 24),
        new THREE.MeshBasicMaterial({ color: pin.color, side: THREE.DoubleSide })
      );
      ring.position.set(pin.x, pin.y, z);

      const crossPoints = [
        new THREE.Vector3(-2.2, 0, 0),
        new THREE.Vector3(2.2, 0, 0),
        new THREE.Vector3(0, -2.2, 0),
        new THREE.Vector3(0, 2.2, 0),
      ];
      const crossGeo = new THREE.BufferGeometry().setFromPoints(crossPoints);
      const cross = new THREE.LineSegments(
        crossGeo,
        new THREE.LineBasicMaterial({ color: pin.color })
      );
      cross.position.set(pin.x, pin.y, z);

      this.calibrationPinsGroup.add(ring, cross);
    }
  }

  public getLayerComponents(layer: BoardLayer): ComponentEntity[] {
    return layer === 'TOP' ? this.topComponents : this.bottomComponents;
  }

  public getActivePickGroup(layer: BoardLayer): THREE.Group {
    return layer === 'TOP' ? this.topPickGroup : this.bottomPickGroup;
  }

  private clearVisuals() {
    for (const v of this.visuals) {
      for (const mesh of v.meshes) {
        mesh.parent?.remove(mesh);
      }
      for (const geo of v.geometries) {
        geo.dispose();
      }
      v.material.dispose();
    }
    this.visuals = [];
    this.clearGroup(this.highlightLinesGroup);
  }

  private clearGroup(group: THREE.Group) {
    const disposedMats = new Set<THREE.Material>();
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      if (
        child instanceof THREE.Mesh ||
        child instanceof THREE.LineSegments ||
        child instanceof THREE.LineLoop ||
        child instanceof THREE.Line
      ) {
        child.geometry.dispose();
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        for (const m of mats) {
          if (!disposedMats.has(m)) {
            disposedMats.add(m);
            m.dispose();
          }
        }
      }
    }
  }

  public dispose() {
    this.clearVisuals();
    this.clearGroup(this.calibrationPinsGroup);
  }
}
