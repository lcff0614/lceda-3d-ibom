export type BoardLayer = 'TOP' | 'BOTTOM';

export type ModelAxisMode = 'XY' | 'XZ';

export type PadGeometry2D =
  | { kind: 'circle'; x: number; y: number; diameter: number; holeDiameter?: number }
  | {
      kind: 'rect';
      x: number;
      y: number;
      width: number;
      height: number;
      rotation: number;
      holeDiameter?: number;
    }
  | {
      kind: 'obround';
      x: number;
      y: number;
      width: number;
      height: number;
      rotation: number;
      holeDiameter?: number;
    }
  | {
      kind: 'polygon';
      x: number;
      y: number;
      points: Array<{ x: number; y: number }>;
      holeDiameter?: number;
    };

export interface ComponentPadShape {
  layer: BoardLayer;
  isThroughHole: boolean;
  geometry: PadGeometry2D;
}

export interface ComponentEntity {
  designator: string;        // 唯一主键，如 "U3", "C12"
  // 来自 BOM
  comment: string;           // 器件值/型号，如 "100nF", "TLV320ADC6140"
  footprint: string;         // 封装，如 "C0603", "WQFN-24"
  lcscPart: string;          // 立创货号，如 "C14663" (无则为空字符串)
  manufacturerPart?: string; // 厂商型号
  manufacturer?: string;     // 制造商
  description?: string;      // 补充说明
  // 来自坐标文件 (统一归一化为 mm)
  x: number;
  y: number;
  rotation: number;          // 角度 0-360
  layer: BoardLayer;
  // 系统自动推导的渲染辅助属性
  estimatedSize: { w: number; h: number }; // 由封装名正则估算的尺寸 (mm)
  pads?: ComponentPadShape[]; // 从 Gerber 提取的真实焊盘/通孔形状 (CAD mm 坐标)
  has3DModel?: boolean;       // 是否已有 3D 元件模型
  modelSource?: 'lceda-3d' | 'lceda-cloned' | 'online-kicad' | 'none';
  unmatchedBom?: boolean;    // 仅出现在坐标文件而未匹配到 BOM
}

export interface BomRawRecord {
  designator: string;
  comment: string;
  footprint: string;
  lcscPart: string;
  manufacturerPart?: string;
  manufacturer?: string;
  description?: string;
}

export interface CplRawRecord {
  designator: string;
  x: number;
  y: number;
  rotation: number;
  layer: BoardLayer;
  comment?: string;
  footprint?: string;
}

export interface AlignmentTransform {
  offsetX: number;
  offsetY: number;
  scale: number;             // 默认 1.0 (若模型单位与坐标不一致可自动缩放)
  flipY: boolean;            // 嘉立创与 Three.js 坐标系 Y 轴适配
  boardThickness: number;    // 默认 1.6mm，可从 3D 模型自动估算或手动改
  axisMode: ModelAxisMode;   // 模型原始朝向 (XY 平面 Z 为厚度，或 XZ 平面 Y 为厚度)
  hitboxOpacity: number;     // 碰撞盒透明度 0.1 - 1.0
}

export interface BomGroup {
  groupKey: string;          // 优先使用立创货号，否则 comment + footprint
  lcscPart: string;
  comment: string;
  footprint: string;
  manufacturerPart?: string;
  designators: string[];
  components: ComponentEntity[];
}

export type PcbColorPresetId =
  | 'blue'
  | 'green'
  | 'black'
  | 'white'
  | 'red'
  | 'purple'
  | 'yellow'
  | 'custom';

export type SurfaceFinishId = 'enig' | 'hasl';

export type MissingModelStrategy = 'empty' | 'online';

export type ComponentVisibilityMode = 'soldered-only' | 'all' | 'none';

export interface PcbAppearance {
  preset: PcbColorPresetId;
  customHex: string;
  finish: SurfaceFinishId;
  showCopper: boolean;
  showPads: boolean;
  showSilkscreen: boolean;
  showDrills: boolean;
  show3DComponents: boolean;
  componentVisibilityMode: ComponentVisibilityMode;
  hideSourceBoard: boolean;
  missingModelStrategy: MissingModelStrategy;
  overlayRotateZ: 0 | 90 | 180 | 270;
  overlayFlipZ: boolean;
}

export interface GerberLayerSummary {
  layers: string[];
  drillCount: number;
  widthMm: number;
  heightMm: number;
}

export interface ComponentOverlayStats {
  visibleMeshCount: number;
  hiddenSubstrateCount: number;
  detectedScale: number;
  boundComponentCount?: number;
  siblingClonedCount?: number;
}

export interface LoadedFileStatus {
  modelFileName: string | null;
  modelType: 'obj-zip' | 'obj' | 'gerber-zip' | 'gerber' | 'step' | 'demo' | null;
  gerberSummary?: GerberLayerSummary;
  componentModelFileName?: string | null;
  componentModelType?: 'step' | 'obj-zip' | 'obj' | null;
  overlayStats?: ComponentOverlayStats;
  onlineModelCount?: number;
  bomFileName: string | null;
  bomEncoding?: string;
  bomCount: number;
  cplFileName: string | null;
  cplEncoding?: string;
  cplCount: number;
}

export interface MergeDiagnostics {
  totalComponents: number;
  matchedCount: number;
  cplOnlyDesignators: string[];
  bomOnlyDesignators: string[];
}

export type CalibrationStep = 'idle' | 'pick-point-1' | 'pick-point-2';

export interface CalibrationPointPair {
  designator: string;
  cad: { x: number; y: number };
  mesh: { x: number; y: number } | null;
}

export interface CalibrationState {
  step: CalibrationStep;
  point1: CalibrationPointPair | null;
  point2: CalibrationPointPair | null;
}

export interface BoardBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  width: number;
  height: number;
  thickness: number;
}

export interface HistoryFileMeta {
  name: string;
  localPath: string;
  size: number;
  type: string;
  lastModified: number;
  hasLocalHandle: boolean;
}

export interface ProjectHistoryRecord {
  id: string;
  projectName: string;
  projectHash: string;
  files: HistoryFileMeta[];
  totalSize: number;
  componentCount: number;
  importedAt: number;
  lastAccessedAt: number;
}

