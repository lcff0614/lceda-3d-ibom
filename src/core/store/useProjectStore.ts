import * as THREE from 'three';
import { create } from 'zustand';
import type {
  AlignmentTransform,
  BoardLayer,
  BomGroup,
  BomRawRecord,
  CalibrationState,
  ComponentEntity,
  CplRawRecord,
  LoadedFileStatus,
  MergeDiagnostics,
  PcbAppearance,
  ProjectHistoryRecord,
} from '../../types/pcb';
import { DEMO_BOM_CSV, DEMO_CPL_TSV, DEMO_PROJECT_NAME } from '../demo/sampleProject';
import {
  buildGerber3DModel,
  computeGerberAlignment,
  parseGerberZip,
  parseLooseGerberFiles,
  type GerberBoardData,
} from '../gerber/gerberRenderer';
import { assignGerberPadsToComponents } from '../gerber/padExtractor';
import { DEFAULT_PCB_APPEARANCE, resolvePcbTheme } from '../gerber/pcbThemes';
import { parseBomCsv } from '../ingestion/bomParser';
import { parseCplCsv } from '../ingestion/cplParser';
import {
  buildBomGroups,
  computeProjectHash,
  getComponentGroupKey,
  mergeBomAndCpl,
} from '../ingestion/dataMerger';
import { classifyDroppedFiles } from '../ingestion/fileClassifier';
import { entriesFromFiles, type ImportedFileEntry } from '../storage/filePicker';
import {
  clearAllProjectHistory,
  deleteProjectHistory,
  listProjectHistory,
  loadProjectHistoryEntries,
  mergeSessionEntries,
  saveProjectHistory,
  touchProjectHistoryAccess,
} from '../storage/projectHistory';
import {
  buildDemoPcbModel,
  buildFallbackBoardMesh,
  loadLcedaObjZip,
  loadLooseObjFiles,
  type LoadedModelHandle,
} from '../three/modelLoader';
import {
  buildOnlineMissingModelsGroup,
  type OnlineModelsBuildResult,
} from '../three/onlineModelResolver';
import {
  DEFAULT_ALIGNMENT,
  detectSuggestedAxisMode,
  solveTwoPointAlignment,
} from '../three/spatialAligner';
import {
  applyComponentVisibility,
  applySubstrateStyle,
  bindOverlayMeshesToComponents,
  cloneSiblingModelsForMissingComponents,
  loadStepFile,
  prepareOverlayOnGerber,
  tagBoardSubstrateMeshes,
} from '../three/stepLoader';

const STORAGE_SOLDER_PREFIX = 'pcb3d_solder_v1_';
const STORAGE_ALIGN_PREFIX = 'pcb3d_align_v1_';
const STORAGE_APPEARANCE_KEY = 'pcb3d_appearance_v1';

export type FilterStatus = 'all' | 'unsoldered' | 'soldered';

export interface CameraCommand {
  seq: number;
  type: 'flip' | 'focus' | 'reset';
  layer?: BoardLayer;
  x?: number;
  y?: number;
}

interface ToastState {
  id: number;
  type: 'info' | 'success' | 'warning' | 'error';
  text: string;
}

interface ProjectStore {
  projectName: string;
  projectHash: string;
  hasProject: boolean;
  isLoading: boolean;
  isLoadingOnlineModels: boolean;

  rawBom: BomRawRecord[];
  rawCpl: CplRawRecord[];
  components: ComponentEntity[];
  bomGroups: BomGroup[];
  diagnostics: MergeDiagnostics | null;
  fileStatus: LoadedFileStatus;

  // 解析后的 Gerber 原始数据 + 独立的 LCEDA 3D 元件模型 (.step / OBJ) + 联网补充模型
  gerberBoard: GerberBoardData | null;
  componentModelHandle: LoadedModelHandle | null;
  onlineModelHandle: OnlineModelsBuildResult | null;
  pcbAppearance: PcbAppearance;

  // 合成后挂载到 Three.js 场景的根模型句柄与版本号
  modelHandle: LoadedModelHandle | null;
  modelVersion: number;
  cameraFitVersion: number;
  isAutoModel: boolean;

  alignment: AlignmentTransform;
  alignmentDirty: boolean;

  // 交互状态
  cameraLayer: BoardLayer;
  lockedLayer: BoardLayer | null;
  selectedDesignator: string | null;
  hoveredDesignator: string | null;
  highlightedGroupKey: string | null;

  // 侧边栏筛选
  searchQuery: string;
  filterStatus: FilterStatus;
  filterCurrentLayerOnly: boolean;
  dimSoldered: boolean;

  // 焊接持久化状态
  solderedMap: Record<string, boolean>;

  // 校准向导状态
  showCalibrationBar: boolean;
  calibration: CalibrationState;

  // 相机控制指令
  cameraCommand: CameraCommand | null;

  // 提示消息
  toast: ToastState | null;

  // 本地导入工程历史记录
  projectHistory: ProjectHistoryRecord[];
  isHistoryLoaded: boolean;
  openingHistoryId: string | null;
  activeHistoryId: string | null;
  activeSourceEntries: ImportedFileEntry[];

  // Actions
  loadProjectHistory: () => Promise<void>;
  openHistoryProject: (id: string) => Promise<void>;
  deleteHistoryRecord: (id: string) => Promise<void>;
  clearHistoryRecords: () => Promise<void>;
  ingestFiles: (
    files: File[] | ImportedFileEntry[],
    opts?: { fromHistoryId?: string; resetBeforeIngest?: boolean }
  ) => Promise<void>;
  loadDemoProject: () => void;
  resetProject: () => void;
  updatePcbAppearance: (patch: Partial<PcbAppearance>) => void;
  syncOnlineMissingModels: () => Promise<void>;

  setCameraLayer: (layer: BoardLayer) => void;
  setLockedLayer: (layer: BoardLayer | null) => void;
  selectComponent: (designator: string | null, opts?: { focus?: boolean; highlightGroup?: boolean }) => void;
  setHoveredDesignator: (designator: string | null) => void;
  setHighlightedGroupKey: (groupKey: string | null) => void;

  setSearchQuery: (q: string) => void;
  setFilterStatus: (status: FilterStatus) => void;
  setFilterCurrentLayerOnly: (only: boolean) => void;
  setDimSoldered: (dim: boolean) => void;

  toggleSoldered: (designator: string) => void;
  setGroupSoldered: (groupKey: string, soldered: boolean) => void;
  clearAllSoldered: () => void;
  exportProgressJson: () => string;
  importProgressJson: (jsonText: string) => boolean;

  updateAlignment: (patch: Partial<AlignmentTransform>, persist?: boolean) => void;
  setShowCalibrationBar: (show: boolean) => void;
  startTwoPointCalibration: (ref1: string, ref2: string) => void;
  cancelCalibration: () => void;
  recordCalibrationMeshPoint: (point: { x: number; y: number }) => void;

  requestFlipLayer: (layer: BoardLayer) => void;
  requestResetCamera: () => void;
  requestFocusComponent: (designator: string) => void;

  showToast: (text: string, type?: ToastState['type']) => void;
}

function loadPersistedSoldered(projectHash: string): Record<string, boolean> {
  if (!projectHash) return {};
  try {
    const raw = localStorage.getItem(STORAGE_SOLDER_PREFIX + projectHash);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function savePersistedSoldered(projectHash: string, map: Record<string, boolean>) {
  if (!projectHash) return;
  try {
    localStorage.setItem(STORAGE_SOLDER_PREFIX + projectHash, JSON.stringify(map));
  } catch {
    // 忽略配额异常
  }
}

function loadPersistedAlignment(projectHash: string): AlignmentTransform | null {
  if (!projectHash) return null;
  try {
    const raw = localStorage.getItem(STORAGE_ALIGN_PREFIX + projectHash);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.offsetX === 'number') {
      return { ...DEFAULT_ALIGNMENT, ...parsed };
    }
    return null;
  } catch {
    return null;
  }
}

function savePersistedAlignment(projectHash: string, alignment: AlignmentTransform) {
  if (!projectHash) return;
  try {
    localStorage.setItem(STORAGE_ALIGN_PREFIX + projectHash, JSON.stringify(alignment));
  } catch {
    // 忽略配额异常
  }
}

function loadPersistedAppearance(): PcbAppearance {
  try {
    const raw = localStorage.getItem(STORAGE_APPEARANCE_KEY);
    if (!raw) return { ...DEFAULT_PCB_APPEARANCE };
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return { ...DEFAULT_PCB_APPEARANCE, ...parsed };
    }
    return { ...DEFAULT_PCB_APPEARANCE };
  } catch {
    return { ...DEFAULT_PCB_APPEARANCE };
  }
}

function savePersistedAppearance(appearance: PcbAppearance) {
  try {
    localStorage.setItem(STORAGE_APPEARANCE_KEY, JSON.stringify(appearance));
  } catch {
    // 忽略配额异常
  }
}

/**
 * 合成最终场景 3D 根对象（Gerber 高清彩板 + LCEDA 导出的 STEP/OBJ 元件层 + 联网补齐的标准 3D 封装）
 * 注意：dispose() 仅销毁本次临时生成的 Gerber 基板网格，不会误释放持久缓存的 componentModelHandle！
 */
function composeActiveSceneModel(opts: {
  gerberBoard: GerberBoardData | null;
  componentModelHandle: LoadedModelHandle | null;
  componentModelType: 'step' | 'obj-zip' | 'obj' | null | undefined;
  onlineModelHandle: OnlineModelsBuildResult | null;
  appearance: PcbAppearance;
  alignment: AlignmentTransform;
  solderedMap: Record<string, boolean>;
  components: ComponentEntity[];
  modelType: LoadedFileStatus['modelType'];
  isAutoModel: boolean;
}): {
  handle: LoadedModelHandle | null;
  overlayRoot: THREE.Object3D | null;
  lcedaBound: Set<string>;
  siblingCloned: Set<string>;
  overlayStats?: {
    visibleMeshCount: number;
    hiddenSubstrateCount: number;
    detectedScale: number;
    boundComponentCount: number;
    siblingClonedCount: number;
  };
} {
  const {
    gerberBoard,
    componentModelHandle,
    componentModelType,
    onlineModelHandle,
    appearance,
    alignment,
    solderedMap,
    components,
    modelType,
    isAutoModel,
  } = opts;

  const boardThickness = alignment.boardThickness;
  const effectiveVisMode = appearance.show3DComponents
    ? appearance.componentVisibilityMode
    : 'none';
  const lcedaBound = new Set<string>();
  const siblingCloned = new Set<string>();

  if (gerberBoard) {
    const gerberHandle = buildGerber3DModel(gerberBoard, appearance, boardThickness);
    const root = new THREE.Group();
    root.name = 'gerber-composite-pcb';
    root.userData.preNormalizedBounds = {
      minX: -gerberBoard.width / 2,
      maxX: gerberBoard.width / 2,
      minY: -gerberBoard.height / 2,
      maxY: gerberBoard.height / 2,
      width: gerberBoard.width,
      height: gerberBoard.height,
      thickness: boardThickness,
    };
    root.add(gerberHandle.group);

    let overlayRoot: THREE.Object3D | null = null;
    let overlayStats:
      | {
          visibleMeshCount: number;
          hiddenSubstrateCount: number;
          detectedScale: number;
          boundComponentCount: number;
          siblingClonedCount: number;
        }
      | undefined;

    if (componentModelHandle) {
      componentModelHandle.group.parent?.remove(componentModelHandle.group);
      const prepared = prepareOverlayOnGerber(
        componentModelHandle.group,
        gerberBoard.width,
        gerberBoard.height,
        appearance.hideSourceBoard,
        appearance.overlayRotateZ,
        appearance.overlayFlipZ
      );
      root.add(prepared.wrapper);
      overlayRoot = prepared.wrapper;

      // 绑定每个 3D 元件网格到精确位号，并为同板同封装缺失器件（如 R6/R7）克隆真实 LCEDA 模型
      const boundMap = bindOverlayMeshesToComponents(
        prepared.wrapper,
        components,
        alignment.offsetX,
        alignment.offsetY,
        alignment.scale,
        alignment.flipY
      );
      for (const des of boundMap.keys()) lcedaBound.add(des);

      const { group: siblingGroup, clonedDesignators } = cloneSiblingModelsForMissingComponents(
        prepared.wrapper,
        boundMap,
        components,
        alignment.offsetX,
        alignment.offsetY,
        alignment.scale,
        alignment.flipY
      );
      for (const des of clonedDesignators) siblingCloned.add(des);
      if (clonedDesignators.size > 0) {
        root.add(siblingGroup);
      }

      overlayStats = {
        visibleMeshCount: prepared.visibleMeshCount,
        hiddenSubstrateCount: prepared.hiddenSubstrateCount,
        detectedScale: prepared.detectedScale,
        boundComponentCount: boundMap.size,
        siblingClonedCount: clonedDesignators.size,
      };
    }

    if (onlineModelHandle && appearance.missingModelStrategy === 'online') {
      onlineModelHandle.group.parent?.remove(onlineModelHandle.group);
      root.add(onlineModelHandle.group);
    }

    applyComponentVisibility(root, solderedMap, effectiveVisMode, appearance.hideSourceBoard);

    return {
      handle: {
        group: root,
        dispose: () => {
          if (componentModelHandle) {
            componentModelHandle.group.parent?.remove(componentModelHandle.group);
          }
          if (onlineModelHandle) {
            onlineModelHandle.group.parent?.remove(onlineModelHandle.group);
          }
          gerberHandle.dispose();
        },
      },
      overlayRoot,
      lcedaBound,
      siblingCloned,
      overlayStats,
    };
  }

  if (componentModelHandle) {
    componentModelHandle.group.parent?.remove(componentModelHandle.group);
    const root = new THREE.Group();
    root.name = 'lceda-3d-standalone';
    root.add(componentModelHandle.group);

    if (componentModelType === 'step') {
      tagBoardSubstrateMeshes(componentModelHandle.group);
      const theme = resolvePcbTheme(appearance);
      applySubstrateStyle(componentModelHandle.group, false, theme.substrateHex);
    } else {
      tagBoardSubstrateMeshes(componentModelHandle.group);
    }

    const boundMap = bindOverlayMeshesToComponents(
      componentModelHandle.group,
      components,
      alignment.offsetX,
      alignment.offsetY,
      alignment.scale,
      alignment.flipY
    );
    for (const des of boundMap.keys()) lcedaBound.add(des);

    const { group: siblingGroup, clonedDesignators } = cloneSiblingModelsForMissingComponents(
      componentModelHandle.group,
      boundMap,
      components,
      alignment.offsetX,
      alignment.offsetY,
      alignment.scale,
      alignment.flipY
    );
    for (const des of clonedDesignators) siblingCloned.add(des);
    if (clonedDesignators.size > 0) {
      root.add(siblingGroup);
    }

    if (onlineModelHandle && appearance.missingModelStrategy === 'online') {
      onlineModelHandle.group.parent?.remove(onlineModelHandle.group);
      root.add(onlineModelHandle.group);
    }

    applyComponentVisibility(root, solderedMap, effectiveVisMode, false);

    return {
      handle: {
        group: root,
        dispose: () => {
          componentModelHandle.group.parent?.remove(componentModelHandle.group);
          if (onlineModelHandle) {
            onlineModelHandle.group.parent?.remove(onlineModelHandle.group);
          }
        },
      },
      overlayRoot: componentModelHandle.group,
      lcedaBound,
      siblingCloned,
    };
  }

  if (modelType === 'demo' && components.length > 0) {
    const demoHandle = buildDemoPcbModel(components, appearance);
    applyComponentVisibility(demoHandle.group, solderedMap, effectiveVisMode, false);
    return { handle: demoHandle, overlayRoot: null, lcedaBound, siblingCloned };
  }

  if (isAutoModel && components.length > 0) {
    return {
      handle: buildFallbackBoardMesh(components, boardThickness, appearance),
      overlayRoot: null,
      lcedaBound,
      siblingCloned,
    };
  }

  return { handle: null, overlayRoot: null, lcedaBound, siblingCloned };
}

function annotateComponentModelStatus(
  components: ComponentEntity[],
  lcedaCovered: Set<string>,
  siblingCloned: Set<string>,
  onlineMatched: Set<string>
): ComponentEntity[] {
  return components.map((c) => {
    if (lcedaCovered.has(c.designator)) {
      return { ...c, has3DModel: true, modelSource: 'lceda-3d' as const };
    }
    if (siblingCloned.has(c.designator)) {
      return { ...c, has3DModel: true, modelSource: 'lceda-cloned' as const };
    }
    if (onlineMatched.has(c.designator)) {
      return { ...c, has3DModel: true, modelSource: 'online-kicad' as const };
    }
    return { ...c, has3DModel: false, modelSource: 'none' as const };
  });
}

let toastCounter = 0;
let cameraSeq = 0;
let onlineFetchSeq = 0;

export const useProjectStore = create<ProjectStore>((set, get) => ({
  projectName: '',
  projectHash: '',
  hasProject: false,
  isLoading: false,
  isLoadingOnlineModels: false,

  rawBom: [],
  rawCpl: [],
  components: [],
  bomGroups: [],
  diagnostics: null,
  fileStatus: {
    modelFileName: null,
    modelType: null,
    componentModelFileName: null,
    componentModelType: null,
    onlineModelCount: 0,
    bomFileName: null,
    bomCount: 0,
    cplFileName: null,
    cplCount: 0,
  },

  gerberBoard: null,
  componentModelHandle: null,
  onlineModelHandle: null,
  pcbAppearance: loadPersistedAppearance(),

  modelHandle: null,
  modelVersion: 0,
  cameraFitVersion: 0,
  isAutoModel: false,

  alignment: { ...DEFAULT_ALIGNMENT },
  alignmentDirty: false,

  cameraLayer: 'TOP',
  lockedLayer: null,
  selectedDesignator: null,
  hoveredDesignator: null,
  highlightedGroupKey: null,

  searchQuery: '',
  filterStatus: 'all',
  filterCurrentLayerOnly: false,
  dimSoldered: false,

  solderedMap: {},

  showCalibrationBar: false,
  calibration: {
    step: 'idle',
    point1: null,
    point2: null,
  },

  cameraCommand: null,
  toast: null,

  projectHistory: [],
  isHistoryLoaded: false,
  openingHistoryId: null,
  activeHistoryId: null,
  activeSourceEntries: [],

  showToast: (text, type = 'info') => {
    const id = ++toastCounter;
    set({ toast: { id, type, text } });
    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        if (get().toast?.id === id) {
          set({ toast: null });
        }
      }, 4500);
    }
  },

  loadProjectHistory: async () => {
    try {
      const records = await listProjectHistory();
      set({ projectHistory: records, isHistoryLoaded: true });
    } catch {
      set({ isHistoryLoaded: true });
    }
  },

  openHistoryProject: async (id: string) => {
    if (get().openingHistoryId || get().isLoading) return;
    set({ openingHistoryId: id });
    try {
      const loaded = await loadProjectHistoryEntries(id);
      if (!loaded) {
        set({ openingHistoryId: null });
        get().showToast('该历史记录对应的本地文件不可用或已被移除，请重新导入', 'error');
        await get().loadProjectHistory();
        return;
      }

      await get().ingestFiles(loaded.entries, {
        fromHistoryId: id,
        resetBeforeIngest: true,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '重新打开历史工程失败';
      get().showToast(`打开历史工程失败：${msg}`, 'error');
    } finally {
      set({ openingHistoryId: null });
    }
  },

  deleteHistoryRecord: async (id: string) => {
    try {
      await deleteProjectHistory(id);
      const records = await listProjectHistory();
      set((state) => ({
        projectHistory: records,
        activeHistoryId: state.activeHistoryId === id ? null : state.activeHistoryId,
      }));
      get().showToast('已删除该条历史记录', 'info');
    } catch {
      get().showToast('删除历史记录失败', 'error');
    }
  },

  clearHistoryRecords: async () => {
    try {
      await clearAllProjectHistory();
      set({
        projectHistory: [],
        activeHistoryId: null,
      });
      get().showToast('已清空全部导入历史记录', 'info');
    } catch {
      get().showToast('清空历史记录失败', 'error');
    }
  },

  ingestFiles: async (inputFiles, opts = {}) => {
    if (inputFiles.length === 0) return;

    const incomingEntries: ImportedFileEntry[] =
      inputFiles[0] instanceof File
        ? entriesFromFiles(inputFiles as File[])
        : (inputFiles as ImportedFileEntry[]);
    const rawFiles = incomingEntries.map((entry) => entry.file);

    set({ isLoading: true });

    try {
      const classified = await classifyDroppedFiles(rawFiles);
      const state = get();
      const shouldResetPrevious =
        Boolean(opts.resetBeforeIngest) || state.fileStatus.modelType === 'demo';

      let nextBom = state.rawBom;
      let nextCpl = state.rawCpl;
      let nextGerberBoard = state.gerberBoard;
      let nextComponentModelHandle = state.componentModelHandle;
      let nextOnlineModelHandle = state.onlineModelHandle;
      let nextModelVersion = state.modelVersion;
      let nextCameraFitVersion = state.cameraFitVersion;
      let nextIsAutoModel = state.isAutoModel;
      let nextProjectName = state.projectName;
      const nextFileStatus: LoadedFileStatus = { ...state.fileStatus };
      let suggestedAxisMode = state.alignment.axisMode;
      let loadedNewVisual = false;

      // 演示模式或从历史记录重新打开时，先清空旧工程残留数据
      if (shouldResetPrevious) {
        nextBom = [];
        nextCpl = [];
        nextGerberBoard = null;
        nextComponentModelHandle?.dispose();
        nextComponentModelHandle = null;
        nextOnlineModelHandle?.dispose();
        nextOnlineModelHandle = null;
        state.modelHandle?.dispose();
        nextFileStatus.modelFileName = null;
        nextFileStatus.modelType = null;
        nextFileStatus.gerberSummary = undefined;
        nextFileStatus.componentModelFileName = null;
        nextFileStatus.componentModelType = null;
        nextFileStatus.overlayStats = undefined;
        nextFileStatus.onlineModelCount = 0;
        nextFileStatus.bomFileName = null;
        nextFileStatus.bomCount = 0;
        nextFileStatus.cplFileName = null;
        nextFileStatus.cplCount = 0;
        nextProjectName = '';
      }

      const bomFile = classified.find((f) => f.kind === 'bom');
      const cplFile = classified.find((f) => f.kind === 'cpl');
      const gerberZipFile = classified.find((f) => f.kind === 'model-gerber-zip');
      const looseGerberFiles = classified
        .filter((f) => f.kind === 'model-gerber')
        .map((f) => f.file);
      const objZipFile = classified.find((f) => f.kind === 'model-obj-zip');
      const looseObjFile = classified.find((f) => f.kind === 'model-obj');
      const looseMtlFile = classified.find((f) => f.kind === 'model-mtl');
      const looseTexFiles = classified.filter((f) => f.kind === 'model-texture').map((f) => f.file);
      const stepFile = classified.find((f) => f.kind === 'model-step');

      const summaryParts: string[] = [];

      if (bomFile?.decoded) {
        nextBom = parseBomCsv(bomFile.decoded.text);
        nextFileStatus.bomFileName = bomFile.name;
        nextFileStatus.bomEncoding = bomFile.decoded.encoding.toUpperCase();
        nextFileStatus.bomCount = nextBom.length;
        if (!nextProjectName) {
          nextProjectName = bomFile.name.replace(/^BOM[_-]?/i, '').replace(/\.[^.]+$/, '');
        }
        summaryParts.push(`BOM (${nextBom.length} 位号)`);
      }

      if (cplFile?.decoded) {
        nextCpl = parseCplCsv(cplFile.decoded.text);
        nextFileStatus.cplFileName = cplFile.name;
        nextFileStatus.cplEncoding = cplFile.decoded.encoding.toUpperCase();
        nextFileStatus.cplCount = nextCpl.length;
        if (!nextProjectName) {
          nextProjectName = cplFile.name
            .replace(/^(PickAndPlace|CPL|Coordinates?)[_-]?/i, '')
            .replace(/\.[^.]+$/, '');
        }
        summaryParts.push(`坐标 (${nextCpl.length} 器件)`);
      }

      // 1. 解析 Gerber 制板层（可与 STEP / OBJ 3D 元件模型共存叠加！）
      if (gerberZipFile) {
        const board = await parseGerberZip(gerberZipFile.file);
        nextGerberBoard = board;
        nextIsAutoModel = false;
        loadedNewVisual = true;
        suggestedAxisMode = 'XY';
        nextFileStatus.modelFileName = gerberZipFile.name;
        nextFileStatus.modelType = 'gerber-zip';
        nextFileStatus.gerberSummary = board.summary;
        nextProjectName = gerberZipFile.name.replace(/^Gerber[_-]?/i, '').replace(/\.zip$/i, '');
        summaryParts.push(
          `Gerber (${board.summary.widthMm}×${board.summary.heightMm}mm, ${board.summary.layers.length} 层)`
        );
      } else if (looseGerberFiles.length > 0) {
        const board = await parseLooseGerberFiles(looseGerberFiles);
        nextGerberBoard = board;
        nextIsAutoModel = false;
        loadedNewVisual = true;
        suggestedAxisMode = 'XY';
        nextFileStatus.modelFileName = `${board.sourceName} (${looseGerberFiles.length} 个 Gerber 文件)`;
        nextFileStatus.modelType = 'gerber';
        nextFileStatus.gerberSummary = board.summary;
        if (!nextProjectName) {
          nextProjectName = board.sourceName;
        }
        summaryParts.push(
          `Gerber (${board.summary.widthMm}×${board.summary.heightMm}mm, ${board.summary.layers.length} 层)`
        );
      }

      // 2. 解析 LCEDA 导出的 3D 元件装配体 (.step / OBJ.zip / .obj)
      if (stepFile) {
        const handle = await loadStepFile(stepFile.file);
        nextComponentModelHandle?.dispose();
        nextComponentModelHandle = handle;
        nextIsAutoModel = false;
        loadedNewVisual = true;
        nextFileStatus.componentModelFileName = stepFile.name;
        nextFileStatus.componentModelType = 'step';
        if (!nextGerberBoard) {
          suggestedAxisMode = detectSuggestedAxisMode(handle.group);
          nextFileStatus.modelFileName = stepFile.name;
          nextFileStatus.modelType = 'step';
          nextFileStatus.gerberSummary = undefined;
        }
        if (!nextProjectName) {
          nextProjectName = stepFile.name.replace(/\.(step|stp)$/i, '');
        }
        summaryParts.push(nextGerberBoard ? 'STEP 3D 元件叠加' : 'STEP 3D 模型');
      } else if (objZipFile) {
        const handle = await loadLcedaObjZip(objZipFile.file);
        nextComponentModelHandle?.dispose();
        nextComponentModelHandle = handle;
        nextIsAutoModel = false;
        loadedNewVisual = true;
        nextFileStatus.componentModelFileName = objZipFile.name;
        nextFileStatus.componentModelType = 'obj-zip';
        if (!nextGerberBoard) {
          suggestedAxisMode = detectSuggestedAxisMode(handle.group);
          nextFileStatus.modelFileName = objZipFile.name;
          nextFileStatus.modelType = 'obj-zip';
          nextFileStatus.gerberSummary = undefined;
          nextProjectName = objZipFile.name.replace(/\.zip$/i, '');
        }
        summaryParts.push(nextGerberBoard ? 'OBJ 3D 元件叠加' : '3D 模型 (OBJ.zip)');
      } else if (looseObjFile) {
        const handle = await loadLooseObjFiles(looseObjFile.file, looseMtlFile?.file, looseTexFiles);
        nextComponentModelHandle?.dispose();
        nextComponentModelHandle = handle;
        nextIsAutoModel = false;
        loadedNewVisual = true;
        nextFileStatus.componentModelFileName = looseObjFile.name;
        nextFileStatus.componentModelType = 'obj';
        if (!nextGerberBoard) {
          suggestedAxisMode = detectSuggestedAxisMode(handle.group);
          nextFileStatus.modelFileName = looseObjFile.name;
          nextFileStatus.modelType = 'obj';
          nextFileStatus.gerberSummary = undefined;
        }
        if (!nextProjectName) {
          nextProjectName = looseObjFile.name.replace(/\.obj$/i, '');
        }
        summaryParts.push(nextGerberBoard ? 'OBJ 3D 元件叠加' : '3D 模型 (OBJ)');
      }

      if (summaryParts.length === 0) {
        set({ isLoading: false });
        get().showToast('未识别到有效的 Gerber / STEP / OBJ / BOM / 坐标文件，请检查文件内容', 'error');
        return;
      }

      const { entities: mergedEntities, diagnostics } = mergeBomAndCpl(nextBom, nextCpl);

      const projectHash = computeProjectHash(mergedEntities, nextProjectName);
      const persistedSoldered = loadPersistedSoldered(projectHash);
      const persistedAlign = loadPersistedAlignment(projectHash);

      let nextAlignment: AlignmentTransform;
      let nextAlignmentDirty: boolean;

      if (persistedAlign) {
        nextAlignment = persistedAlign;
        nextAlignmentDirty = true;
      } else if (nextGerberBoard) {
        nextAlignment = computeGerberAlignment(nextGerberBoard, mergedEntities, {
          boardThickness: state.alignment.boardThickness,
          hitboxOpacity: state.alignment.hitboxOpacity,
        });
        nextAlignmentDirty = true;
      } else {
        nextAlignment = {
          ...DEFAULT_ALIGNMENT,
          axisMode: suggestedAxisMode,
        };
        nextAlignmentDirty = false;
      }

      // 如果有 Gerber 图层，提取所有真实焊盘与通孔形状关联到对应元器件
      let finalEntities = nextGerberBoard
        ? assignGerberPadsToComponents(nextGerberBoard, mergedEntities, nextAlignment)
        : mergedEntities;

      // 清理旧的联网补齐模型（将在下方按需异步重新匹配）
      if (loadedNewVisual || cplFile) {
        nextOnlineModelHandle?.dispose();
        nextOnlineModelHandle = null;
        nextFileStatus.onlineModelCount = 0;
      }

      if (!nextGerberBoard && !nextComponentModelHandle && finalEntities.length > 0) {
        nextIsAutoModel = true;
        suggestedAxisMode = 'XY';
      }

      state.modelHandle?.dispose();
      const composed = composeActiveSceneModel({
        gerberBoard: nextGerberBoard,
        componentModelHandle: nextComponentModelHandle,
        componentModelType: nextFileStatus.componentModelType,
        onlineModelHandle: nextOnlineModelHandle,
        appearance: state.pcbAppearance,
        alignment: nextAlignment,
        solderedMap: persistedSoldered,
        components: finalEntities,
        modelType: nextFileStatus.modelType,
        isAutoModel: nextIsAutoModel,
      });

      nextFileStatus.overlayStats = composed.overlayStats;

      finalEntities = annotateComponentModelStatus(
        finalEntities,
        composed.lcedaBound,
        composed.siblingCloned,
        new Set()
      );

      const bomGroups = buildBomGroups(finalEntities);

      if (loadedNewVisual || nextIsAutoModel) {
        nextModelVersion++;
        nextCameraFitVersion++;
      } else if (composed.handle) {
        nextModelVersion++;
      }

      const finalProjectName = nextProjectName || '未命名 PCB 工程';

      // 为每个输入文件打上单一槽位标识，便于同一工程分次追加文件时精准替换旧文件
      const SINGLE_SLOT_KINDS = new Set([
        'bom',
        'cpl',
        'model-gerber-zip',
        'model-step',
        'model-obj-zip',
        'model-obj',
        'model-mtl',
      ]);
      const taggedIncomingEntries: ImportedFileEntry[] = incomingEntries
        .filter((entry) => {
          const matchedKinds = classified.filter((c) => c.file === entry.file && c.kind !== 'unknown');
          if (matchedKinds.length > 0) return true;
          // 综合 ZIP 内部文件拆解后 c.file 不再是外层 ZIP 对象，保留所有 ZIP
          return entry.file.name.toLowerCase().endsWith('.zip');
        })
        .map((entry) => {
          const matchedKinds = classified
            .filter((c) => c.file === entry.file && c.kind !== 'unknown')
            .map((c) => c.kind);
          const uniqueKinds = Array.from(new Set(matchedKinds));
          const slotKey =
            uniqueKinds.length === 1 && SINGLE_SLOT_KINDS.has(uniqueKinds[0])
              ? uniqueKinds[0]
              : undefined;
          return { ...entry, slotKey };
        });

      const effectiveIncomingEntries =
        taggedIncomingEntries.length > 0 ? taggedIncomingEntries : incomingEntries;

      const isAppendingToActive =
        !opts.fromHistoryId &&
        !shouldResetPrevious &&
        state.hasProject &&
        state.fileStatus.modelType !== 'demo';

      const nextSourceEntries = isAppendingToActive
        ? mergeSessionEntries(state.activeSourceEntries, effectiveIncomingEntries)
        : effectiveIncomingEntries;

      let nextActiveHistoryId: string | null = opts.fromHistoryId ?? state.activeHistoryId;
      let nextHistoryList = state.projectHistory;

      try {
        if (opts.fromHistoryId) {
          await touchProjectHistoryAccess(opts.fromHistoryId);
          nextActiveHistoryId = opts.fromHistoryId;
        } else {
          const saved = await saveProjectHistory({
            existingId: isAppendingToActive ? state.activeHistoryId : null,
            projectName: finalProjectName,
            projectHash,
            entries: nextSourceEntries,
            componentCount: finalEntities.length,
          });
          nextActiveHistoryId = saved.id;
        }
        nextHistoryList = await listProjectHistory();
      } catch {
        // 本地历史存储失败（例如磁盘配额满）不应阻断工程正常打开
      }

      set({
        projectName: finalProjectName,
        projectHash,
        hasProject: true,
        isLoading: false,
        rawBom: nextBom,
        rawCpl: nextCpl,
        components: finalEntities,
        bomGroups,
        diagnostics,
        fileStatus: nextFileStatus,
        gerberBoard: nextGerberBoard,
        componentModelHandle: nextComponentModelHandle,
        onlineModelHandle: nextOnlineModelHandle,
        modelHandle: composed.handle,
        modelVersion: nextModelVersion,
        cameraFitVersion: nextCameraFitVersion,
        isAutoModel: nextIsAutoModel,
        alignment: nextAlignment,
        alignmentDirty: nextAlignmentDirty,
        solderedMap: persistedSoldered,
        selectedDesignator: null,
        hoveredDesignator: null,
        highlightedGroupKey: null,
        calibration: { step: 'idle', point1: null, point2: null },
        activeHistoryId: nextActiveHistoryId,
        activeSourceEntries: nextSourceEntries,
        projectHistory: nextHistoryList,
        isHistoryLoaded: true,
      });

      const matchedPadsComps = finalEntities.filter((c) => (c.pads?.length ?? 0) > 0).length;
      const padNote =
        nextGerberBoard && matchedPadsComps > 0 ? ` · ${matchedPadsComps} 颗真实焊盘` : '';
      const cloneNote =
        composed.siblingCloned.size > 0
          ? ` · 同封装自动补齐 ${composed.siblingCloned.size} 颗 (${Array.from(
              composed.siblingCloned
            ).join(',')})`
          : '';
      const modeHint =
        composed.overlayStats && state.pcbAppearance.componentVisibilityMode === 'soldered-only'
          ? '（未焊器件自动隐藏 3D 模型，标记已焊后显示）'
          : '';
      const actionVerb = opts.fromHistoryId ? '已重新打开历史工程' : '已成功导入';
      get().showToast(
        `${actionVerb}：${summaryParts.join(' + ')}${padNote}${cloneNote}${modeHint}`,
        'success'
      );

      // 如果用户开启了“联网匹配缺失 3D 封装”，异步补齐缺失的标准封装
      if (state.pcbAppearance.missingModelStrategy === 'online' && finalEntities.length > 0) {
        void get().syncOnlineMissingModels();
      }
    } catch (err) {
      set({ isLoading: false });
      const msg = err instanceof Error ? err.message : '文件解析失败';
      get().showToast(`导入失败：${msg}`, 'error');
    }
  },

  loadDemoProject: () => {
    const state = get();
    state.modelHandle?.dispose();
    state.componentModelHandle?.dispose();
    state.onlineModelHandle?.dispose();

    const bomRecords = parseBomCsv(DEMO_BOM_CSV);
    const cplRecords = parseCplCsv(DEMO_CPL_TSV);
    const { entities, diagnostics } = mergeBomAndCpl(bomRecords, cplRecords);
    const bomGroups = buildBomGroups(entities);
    const demoModel = buildDemoPcbModel(entities, state.pcbAppearance);
    const projectHash = computeProjectHash(entities, DEMO_PROJECT_NAME);
    const persistedSoldered = loadPersistedSoldered(projectHash);
    const effectiveMode = state.pcbAppearance.show3DComponents
      ? state.pcbAppearance.componentVisibilityMode
      : 'none';
    applyComponentVisibility(demoModel.group, persistedSoldered, effectiveMode, false);

    set({
      projectName: DEMO_PROJECT_NAME,
      projectHash,
      hasProject: true,
      isLoading: false,
      isLoadingOnlineModels: false,
      rawBom: bomRecords,
      rawCpl: cplRecords,
      components: entities,
      bomGroups,
      diagnostics,
      fileStatus: {
        modelFileName: 'AudioADC_TLV320 (内置示例)',
        modelType: 'demo',
        componentModelFileName: null,
        componentModelType: null,
        onlineModelCount: 0,
        bomFileName: 'BOM_AudioADC_Rev2.1.csv',
        bomEncoding: 'UTF-8',
        bomCount: bomRecords.length,
        cplFileName: 'PickAndPlace_AudioADC_Rev2.1.csv',
        cplEncoding: 'UTF-16LE',
        cplCount: cplRecords.length,
      },
      gerberBoard: null,
      componentModelHandle: null,
      onlineModelHandle: null,
      modelHandle: demoModel,
      modelVersion: state.modelVersion + 1,
      cameraFitVersion: state.cameraFitVersion + 1,
      isAutoModel: false,
      alignment: {
        ...DEFAULT_ALIGNMENT,
        offsetX: 0,
        offsetY: 0,
        scale: 1,
        flipY: false,
        boardThickness: 1.6,
        axisMode: 'XY',
      },
      alignmentDirty: true,
      solderedMap: persistedSoldered,
      selectedDesignator: 'U1',
      hoveredDesignator: null,
      highlightedGroupKey: getComponentGroupKey(entities[0]),
      cameraLayer: 'TOP',
      lockedLayer: null,
      showCalibrationBar: false,
      calibration: { step: 'idle', point1: null, point2: null },
      activeHistoryId: null,
      activeSourceEntries: [],
    });

    const u1 = entities.find((c) => c.designator === 'U1');
    if (u1) {
      set({
        selectedDesignator: u1.designator,
        highlightedGroupKey: getComponentGroupKey(u1),
      });
    }

    get().showToast('已加载音频 ADC 演示板：支持切换 PCB 颜色、已焊显示 3D 模型、同货号高亮与焊接打卡', 'success');
  },

  resetProject: () => {
    const state = get();
    state.modelHandle?.dispose();
    state.componentModelHandle?.dispose();
    state.onlineModelHandle?.dispose();
    set({
      projectName: '',
      projectHash: '',
      hasProject: false,
      isLoadingOnlineModels: false,
      rawBom: [],
      rawCpl: [],
      components: [],
      bomGroups: [],
      diagnostics: null,
      fileStatus: {
        modelFileName: null,
        modelType: null,
        gerberSummary: undefined,
        componentModelFileName: null,
        componentModelType: null,
        overlayStats: undefined,
        onlineModelCount: 0,
        bomFileName: null,
        bomCount: 0,
        cplFileName: null,
        cplCount: 0,
      },
      gerberBoard: null,
      componentModelHandle: null,
      onlineModelHandle: null,
      modelHandle: null,
      modelVersion: state.modelVersion + 1,
      cameraFitVersion: state.cameraFitVersion + 1,
      isAutoModel: false,
      alignment: { ...DEFAULT_ALIGNMENT },
      alignmentDirty: false,
      selectedDesignator: null,
      hoveredDesignator: null,
      highlightedGroupKey: null,
      solderedMap: {},
      showCalibrationBar: false,
      calibration: { step: 'idle', point1: null, point2: null },
      activeHistoryId: null,
      activeSourceEntries: [],
    });
    void get().loadProjectHistory();
  },

  updatePcbAppearance: (patch) => {
    const state = get();
    const prevStrategy = state.pcbAppearance.missingModelStrategy;
    const nextAppearance: PcbAppearance = { ...state.pcbAppearance, ...patch };
    savePersistedAppearance(nextAppearance);

    // 若仅切换“仅已焊显示 / 全部显示 / 全部隐藏”或原基板隐藏，不重建纹理，由 Viewport3D <0.1ms 直接刷新可见性
    const needsGeometryRebuild =
      patch.preset !== undefined ||
      patch.customHex !== undefined ||
      patch.finish !== undefined ||
      patch.showCopper !== undefined ||
      patch.showPads !== undefined ||
      patch.showSilkscreen !== undefined ||
      patch.showDrills !== undefined ||
      patch.overlayRotateZ !== undefined ||
      patch.overlayFlipZ !== undefined ||
      patch.missingModelStrategy !== undefined;

    if (!needsGeometryRebuild) {
      set({ pcbAppearance: nextAppearance });
      return;
    }

    state.modelHandle?.dispose();
    const composed = composeActiveSceneModel({
      gerberBoard: state.gerberBoard,
      componentModelHandle: state.componentModelHandle,
      componentModelType: state.fileStatus.componentModelType,
      onlineModelHandle: state.onlineModelHandle,
      appearance: nextAppearance,
      alignment: state.alignment,
      solderedMap: state.solderedMap,
      components: state.components,
      modelType: state.fileStatus.modelType,
      isAutoModel: state.isAutoModel,
    });

    const onlineSet =
      nextAppearance.missingModelStrategy === 'online'
        ? state.onlineModelHandle?.matchedDesignators ?? new Set<string>()
        : new Set<string>();

    const nextComponents =
      composed.lcedaBound.size > 0 || composed.siblingCloned.size > 0
        ? annotateComponentModelStatus(
            state.components,
            composed.lcedaBound,
            composed.siblingCloned,
            onlineSet
          )
        : state.components;

    set({
      pcbAppearance: nextAppearance,
      modelHandle: composed.handle,
      modelVersion: state.modelVersion + 1,
      components: nextComponents,
      fileStatus: {
        ...state.fileStatus,
        overlayStats: composed.overlayStats,
        onlineModelCount: onlineSet.size,
      },
    });

    // 若刚切换到“联网补齐缺失 3D 封装”，触发异步加载
    if (
      prevStrategy !== 'online' &&
      nextAppearance.missingModelStrategy === 'online' &&
      state.components.length > 0 &&
      state.fileStatus.modelType !== 'demo'
    ) {
      void get().syncOnlineMissingModels();
    }
  },

  syncOnlineMissingModels: async () => {
    const state = get();
    if (state.components.length === 0 || state.fileStatus.modelType === 'demo') return;
    const seq = ++onlineFetchSeq;
    set({ isLoadingOnlineModels: true });

    try {
      const covered = new Set(
        state.components
          .filter((c) => c.modelSource === 'lceda-3d' || c.modelSource === 'lceda-cloned')
          .map((c) => c.designator)
      );
      const result = await buildOnlineMissingModelsGroup(
        state.components,
        covered,
        state.alignment
      );

      // 忽略过期并发请求
      if (seq !== onlineFetchSeq) {
        result.dispose();
        return;
      }

      const latest = get();
      latest.onlineModelHandle?.dispose();
      latest.modelHandle?.dispose();

      const composed = composeActiveSceneModel({
        gerberBoard: latest.gerberBoard,
        componentModelHandle: latest.componentModelHandle,
        componentModelType: latest.fileStatus.componentModelType,
        onlineModelHandle: result,
        appearance: latest.pcbAppearance,
        alignment: latest.alignment,
        solderedMap: latest.solderedMap,
        components: latest.components,
        modelType: latest.fileStatus.modelType,
        isAutoModel: latest.isAutoModel,
      });

      const updatedComponents = annotateComponentModelStatus(
        latest.components,
        composed.lcedaBound,
        composed.siblingCloned,
        result.matchedDesignators
      );
      const missingCount = updatedComponents.filter((c) => !c.has3DModel).length;

      set({
        isLoadingOnlineModels: false,
        onlineModelHandle: result,
        modelHandle: composed.handle,
        modelVersion: latest.modelVersion + 1,
        components: updatedComponents,
        bomGroups: buildBomGroups(updatedComponents),
        fileStatus: {
          ...latest.fileStatus,
          overlayStats: composed.overlayStats,
          onlineModelCount: result.matchedDesignators.size,
        },
      });

      if (result.matchedDesignators.size > 0) {
        get().showToast(
          `已联网补齐 ${result.matchedDesignators.size} 颗标准 3D 封装（其余 ${missingCount} 颗保持留空，按真实焊盘高亮）`,
          'success'
        );
      } else {
        get().showToast(
          '当前缺失器件暂无匹配的开源标准 3D 封装，已保持留空并按真实焊盘/通孔形状高亮',
          'info'
        );
      }
    } catch {
      if (seq === onlineFetchSeq) {
        set({ isLoadingOnlineModels: false });
        get().showToast('联网获取标准 3D 封装失败，已自动保持留空并保留焊盘高亮', 'warning');
      }
    }
  },

  setCameraLayer: (layer) => {
    if (get().cameraLayer !== layer) {
      set({ cameraLayer: layer });
    }
  },

  setLockedLayer: (layer) => set({ lockedLayer: layer }),

  selectComponent: (designator, opts = {}) => {
    if (!designator) {
      set({ selectedDesignator: null });
      return;
    }
    const comp = get().components.find((c) => c.designator === designator);
    if (!comp) return;

    const patch: Partial<ProjectStore> = {
      selectedDesignator: comp.designator,
    };
    if (opts.highlightGroup !== false) {
      patch.highlightedGroupKey = getComponentGroupKey(comp);
    }
    set(patch);

    if (opts.focus) {
      get().requestFocusComponent(comp.designator);
    }
  },

  setHoveredDesignator: (designator) => {
    if (get().hoveredDesignator !== designator) {
      set({ hoveredDesignator: designator });
    }
  },

  setHighlightedGroupKey: (groupKey) => {
    const current = get().highlightedGroupKey;
    set({ highlightedGroupKey: current === groupKey ? null : groupKey });
  },

  setSearchQuery: (q) => set({ searchQuery: q }),
  setFilterStatus: (status) => set({ filterStatus: status }),
  setFilterCurrentLayerOnly: (only) => set({ filterCurrentLayerOnly: only }),
  setDimSoldered: (dim) => set({ dimSoldered: dim }),

  toggleSoldered: (designator) => {
    const { solderedMap, projectHash } = get();
    const next = { ...solderedMap };
    if (next[designator]) {
      delete next[designator];
    } else {
      next[designator] = true;
    }
    savePersistedSoldered(projectHash, next);
    set({ solderedMap: next });
  },

  setGroupSoldered: (groupKey, soldered) => {
    const { bomGroups, solderedMap, projectHash } = get();
    const group = bomGroups.find((g) => g.groupKey === groupKey);
    if (!group) return;

    const next = { ...solderedMap };
    for (const des of group.designators) {
      if (soldered) {
        next[des] = true;
      } else {
        delete next[des];
      }
    }
    savePersistedSoldered(projectHash, next);
    set({ solderedMap: next });
    get().showToast(
      `${soldered ? '已批量标记焊接完成' : '已重置焊接状态'}：${group.comment} (${group.designators.length} 颗)`,
      'success'
    );
  },

  clearAllSoldered: () => {
    const { projectHash } = get();
    savePersistedSoldered(projectHash, {});
    set({ solderedMap: {} });
    get().showToast('已重置本工程的全部焊接进度', 'info');
  },

  exportProgressJson: () => {
    const { projectName, projectHash, solderedMap, alignment } = get();
    return JSON.stringify(
      {
        version: 1,
        exportedAt: new Date().toISOString(),
        projectName,
        projectHash,
        solderedDesignators: Object.keys(solderedMap).filter((k) => solderedMap[k]),
        alignment,
      },
      null,
      2
    );
  },

  importProgressJson: (jsonText: string) => {
    try {
      const data = JSON.parse(jsonText);
      const list: string[] = Array.isArray(data.solderedDesignators)
        ? data.solderedDesignators
        : [];
      const next: Record<string, boolean> = {};
      for (const des of list) {
        if (typeof des === 'string') next[des.toUpperCase()] = true;
      }
      savePersistedSoldered(get().projectHash, next);
      if (data.alignment && typeof data.alignment.offsetX === 'number') {
        const mergedAlign = { ...get().alignment, ...data.alignment };
        savePersistedAlignment(get().projectHash, mergedAlign);
        set({ solderedMap: next, alignment: mergedAlign, alignmentDirty: true });
      } else {
        set({ solderedMap: next });
      }
      get().showToast(`已恢复 ${list.length} 颗器件的焊接进度`, 'success');
      return true;
    } catch {
      get().showToast('进度 JSON 格式无效', 'error');
      return false;
    }
  },

  updateAlignment: (patch, persist = true) => {
    const state = get();
    const next = { ...state.alignment, ...patch };
    if (persist) {
      savePersistedAlignment(state.projectHash, next);
    }

    const spatialChanged =
      patch.offsetX !== undefined ||
      patch.offsetY !== undefined ||
      patch.scale !== undefined ||
      patch.flipY !== undefined;

    if (state.gerberBoard && state.components.length > 0 && spatialChanged) {
      const nextComps = assignGerberPadsToComponents(state.gerberBoard, state.components, next);
      set({ alignment: next, alignmentDirty: true, components: nextComps });
    } else {
      set({ alignment: next, alignmentDirty: true });
    }
  },

  setShowCalibrationBar: (show) => {
    set({
      showCalibrationBar: show,
      calibration: show ? get().calibration : { step: 'idle', point1: null, point2: null },
    });
  },

  startTwoPointCalibration: (ref1, ref2) => {
    const comps = get().components;
    const c1 = comps.find((c) => c.designator === ref1);
    const c2 = comps.find((c) => c.designator === ref2);
    if (!c1 || !c2 || c1.designator === c2.designator) {
      get().showToast('请选择两个不同的已知位号作为校准基准点', 'warning');
      return;
    }
    set({
      showCalibrationBar: true,
      calibration: {
        step: 'pick-point-1',
        point1: { designator: c1.designator, cad: { x: c1.x, y: c1.y }, mesh: null },
        point2: { designator: c2.designator, cad: { x: c2.x, y: c2.y }, mesh: null },
      },
    });
    get().showToast(`校准第 1 步：请在 3D 板面上点击 ${c1.designator} 的焊盘中心`, 'info');
  },

  cancelCalibration: () => {
    set({ calibration: { step: 'idle', point1: null, point2: null } });
  },

  recordCalibrationMeshPoint: (point) => {
    const { calibration } = get();
    if (calibration.step === 'pick-point-1' && calibration.point1 && calibration.point2) {
      set({
        calibration: {
          ...calibration,
          step: 'pick-point-2',
          point1: { ...calibration.point1, mesh: point },
        },
      });
      get().showToast(
        `已标定 ${calibration.point1.designator}，第 2 步：请点击 ${calibration.point2.designator} 的焊盘中心`,
        'info'
      );
    } else if (calibration.step === 'pick-point-2' && calibration.point1?.mesh && calibration.point2) {
      const solved = solveTwoPointAlignment(
        calibration.point1.cad,
        calibration.point2.cad,
        calibration.point1.mesh,
        point
      );
      get().updateAlignment(solved, true);
      set({
        calibration: {
          step: 'idle',
          point1: calibration.point1,
          point2: { ...calibration.point2, mesh: point },
        },
      });
      get().showToast(
        `两点校准完成！Offset=(${solved.offsetX}, ${solved.offsetY}) Scale=${solved.scale} FlipY=${solved.flipY ? '是' : '否'}`,
        'success'
      );
    }
  },

  requestFlipLayer: (layer) => {
    set({
      cameraCommand: {
        seq: ++cameraSeq,
        type: 'flip',
        layer,
      },
    });
  },

  requestResetCamera: () => {
    set({
      cameraCommand: {
        seq: ++cameraSeq,
        type: 'reset',
        layer: get().lockedLayer ?? get().cameraLayer,
      },
    });
  },

  requestFocusComponent: (designator) => {
    const { components, alignment } = get();
    const comp = components.find((c) => c.designator === designator);
    if (!comp) return;
    const signedY = alignment.flipY ? -comp.y : comp.y;
    const wx = comp.x * alignment.scale + alignment.offsetX;
    const wy = signedY * alignment.scale + alignment.offsetY;
    set({
      lockedLayer: null,
      cameraCommand: {
        seq: ++cameraSeq,
        type: 'focus',
        layer: comp.layer,
        x: wx,
        y: wy,
      },
    });
  },
}));
