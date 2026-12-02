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
} from '../../types/pcb';
import { DEMO_BOM_CSV, DEMO_CPL_TSV, DEMO_PROJECT_NAME } from '../demo/sampleProject';
import { parseBomCsv } from '../ingestion/bomParser';
import { parseCplCsv } from '../ingestion/cplParser';
import {
  buildBomGroups,
  computeProjectHash,
  getComponentGroupKey,
  mergeBomAndCpl,
} from '../ingestion/dataMerger';
import { classifyDroppedFiles } from '../ingestion/fileClassifier';
import {
  buildDemoPcbModel,
  buildFallbackBoardMesh,
  loadLcedaObjZip,
  loadLooseObjFiles,
  type LoadedModelHandle,
} from '../three/modelLoader';
import {
  DEFAULT_ALIGNMENT,
  detectSuggestedAxisMode,
  solveTwoPointAlignment,
} from '../three/spatialAligner';

const STORAGE_SOLDER_PREFIX = 'pcb3d_solder_v1_';
const STORAGE_ALIGN_PREFIX = 'pcb3d_align_v1_';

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

  rawBom: BomRawRecord[];
  rawCpl: CplRawRecord[];
  components: ComponentEntity[];
  bomGroups: BomGroup[];
  diagnostics: MergeDiagnostics | null;
  fileStatus: LoadedFileStatus;

  // 3D 模型句柄与版本（用于通知 Viewport3D 重建场景对象）
  modelHandle: LoadedModelHandle | null;
  modelVersion: number;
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

  // Actions
  ingestFiles: (files: File[]) => Promise<void>;
  loadDemoProject: () => void;
  resetProject: () => void;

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

let toastCounter = 0;
let cameraSeq = 0;

export const useProjectStore = create<ProjectStore>((set, get) => ({
  projectName: '',
  projectHash: '',
  hasProject: false,
  isLoading: false,

  rawBom: [],
  rawCpl: [],
  components: [],
  bomGroups: [],
  diagnostics: null,
  fileStatus: {
    modelFileName: null,
    modelType: null,
    bomFileName: null,
    bomCount: 0,
    cplFileName: null,
    cplCount: 0,
  },

  modelHandle: null,
  modelVersion: 0,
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

  showToast: (text, type = 'info') => {
    const id = ++toastCounter;
    set({ toast: { id, type, text } });
    window.setTimeout(() => {
      if (get().toast?.id === id) {
        set({ toast: null });
      }
    }, 3600);
  },

  ingestFiles: async (files: File[]) => {
    if (files.length === 0) return;
    set({ isLoading: true });

    try {
      const classified = await classifyDroppedFiles(files);
      const state = get();

      let nextBom = state.rawBom;
      let nextCpl = state.rawCpl;
      let nextModelHandle = state.modelHandle;
      let nextModelVersion = state.modelVersion;
      let nextIsAutoModel = state.isAutoModel;
      let nextProjectName = state.projectName;
      const nextFileStatus: LoadedFileStatus = { ...state.fileStatus };
      let suggestedAxisMode = state.alignment.axisMode;
      let loadedNewModel = false;

      // 如果之前在演示模式，上传真实文件时先清空演示残留数据
      if (state.fileStatus.modelType === 'demo') {
        nextBom = [];
        nextCpl = [];
        nextModelHandle?.dispose();
        nextModelHandle = null;
        nextFileStatus.modelFileName = null;
        nextFileStatus.modelType = null;
        nextFileStatus.bomFileName = null;
        nextFileStatus.bomCount = 0;
        nextFileStatus.cplFileName = null;
        nextFileStatus.cplCount = 0;
        nextProjectName = '';
      }

      const bomFile = classified.find((f) => f.kind === 'bom');
      const cplFile = classified.find((f) => f.kind === 'cpl');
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

      if (objZipFile) {
        const handle = await loadLcedaObjZip(objZipFile.file);
        nextModelHandle?.dispose();
        nextModelHandle = handle;
        nextModelVersion++;
        nextIsAutoModel = false;
        loadedNewModel = true;
        suggestedAxisMode = detectSuggestedAxisMode(handle.group);
        nextFileStatus.modelFileName = objZipFile.name;
        nextFileStatus.modelType = 'obj-zip';
        nextProjectName = objZipFile.name.replace(/\.zip$/i, '');
        summaryParts.push('3D 模型 (OBJ.zip)');
      } else if (looseObjFile) {
        const handle = await loadLooseObjFiles(looseObjFile.file, looseMtlFile?.file, looseTexFiles);
        nextModelHandle?.dispose();
        nextModelHandle = handle;
        nextModelVersion++;
        nextIsAutoModel = false;
        loadedNewModel = true;
        suggestedAxisMode = detectSuggestedAxisMode(handle.group);
        nextFileStatus.modelFileName = looseObjFile.name;
        nextFileStatus.modelType = 'obj';
        if (!nextProjectName) {
          nextProjectName = looseObjFile.name.replace(/\.obj$/i, '');
        }
        summaryParts.push('3D 模型 (OBJ)');
      } else if (stepFile) {
        nextFileStatus.modelFileName = stepFile.name;
        nextFileStatus.modelType = 'step';
        get().showToast(
          '检测到 STEP 模型：建议优先导出嘉立创 OBJ 压缩包以保留丝印与焊盘贴图（当前已启用虚拟基板预览）',
          'warning'
        );
      }

      if (summaryParts.length === 0 && !stepFile) {
        set({ isLoading: false });
        get().showToast('未识别到有效的 OBJ / BOM / 坐标文件，请检查文件内容', 'error');
        return;
      }

      const { entities, diagnostics } = mergeBomAndCpl(nextBom, nextCpl);
      const bomGroups = buildBomGroups(entities);

      // 若用户尚未上传 3D 模型但已有坐标数据，自动生成带丝印和焊盘的虚拟 PCB
      if ((!nextModelHandle || nextIsAutoModel) && entities.length > 0 && !loadedNewModel) {
        nextModelHandle?.dispose();
        nextModelHandle = buildFallbackBoardMesh(entities, 1.6);
        nextModelVersion++;
        nextIsAutoModel = true;
        suggestedAxisMode = 'XY';
      }

      const projectHash = computeProjectHash(entities, nextProjectName);
      const persistedSoldered = loadPersistedSoldered(projectHash);
      const persistedAlign = loadPersistedAlignment(projectHash);

      const nextAlignment: AlignmentTransform = persistedAlign
        ? persistedAlign
        : {
            ...DEFAULT_ALIGNMENT,
            axisMode: suggestedAxisMode,
          };

      set({
        projectName: nextProjectName || '未命名 PCB 工程',
        projectHash,
        hasProject: true,
        isLoading: false,
        rawBom: nextBom,
        rawCpl: nextCpl,
        components: entities,
        bomGroups,
        diagnostics,
        fileStatus: nextFileStatus,
        modelHandle: nextModelHandle,
        modelVersion: nextModelVersion,
        isAutoModel: nextIsAutoModel,
        alignment: nextAlignment,
        alignmentDirty: Boolean(persistedAlign),
        solderedMap: persistedSoldered,
        selectedDesignator: null,
        hoveredDesignator: null,
        highlightedGroupKey: null,
        calibration: { step: 'idle', point1: null, point2: null },
      });

      get().showToast(`已成功导入：${summaryParts.join(' + ')}`, 'success');
    } catch (err) {
      set({ isLoading: false });
      const msg = err instanceof Error ? err.message : '文件解析失败';
      get().showToast(`导入失败：${msg}`, 'error');
    }
  },

  loadDemoProject: () => {
    const prev = get().modelHandle;
    prev?.dispose();

    const bomRecords = parseBomCsv(DEMO_BOM_CSV);
    const cplRecords = parseCplCsv(DEMO_CPL_TSV);
    const { entities, diagnostics } = mergeBomAndCpl(bomRecords, cplRecords);
    const bomGroups = buildBomGroups(entities);
    const demoModel = buildDemoPcbModel(entities);
    const projectHash = computeProjectHash(entities, DEMO_PROJECT_NAME);
    const persistedSoldered = loadPersistedSoldered(projectHash);

    set({
      projectName: DEMO_PROJECT_NAME,
      projectHash,
      hasProject: true,
      isLoading: false,
      rawBom: bomRecords,
      rawCpl: cplRecords,
      components: entities,
      bomGroups,
      diagnostics,
      fileStatus: {
        modelFileName: 'AudioADC_TLV320_3D.obj.zip (内置示例)',
        modelType: 'demo',
        bomFileName: 'BOM_AudioADC_Rev2.1.csv',
        bomEncoding: 'UTF-8',
        bomCount: bomRecords.length,
        cplFileName: 'PickAndPlace_AudioADC_Rev2.1.csv',
        cplEncoding: 'UTF-16LE',
        cplCount: cplRecords.length,
      },
      modelHandle: demoModel,
      modelVersion: get().modelVersion + 1,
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
      alignmentDirty: true, // Demo 模型坐标已严格对齐原点
      solderedMap: persistedSoldered,
      selectedDesignator: 'U1',
      hoveredDesignator: null,
      highlightedGroupKey: getComponentGroupKey(entities[0]),
      cameraLayer: 'TOP',
      lockedLayer: null,
      showCalibrationBar: false,
      calibration: { step: 'idle', point1: null, point2: null },
    });

    // 默认聚焦到第一组高频阻容（100nF）方便一进来就体验批量高亮，或者选中 U1
    const u1 = entities.find((c) => c.designator === 'U1');
    if (u1) {
      set({
        selectedDesignator: u1.designator,
        highlightedGroupKey: getComponentGroupKey(u1),
      });
    }

    get().showToast('已加载音频 ADC 演示板：支持旋转翻转、点击器件、同货号高亮与焊接打卡', 'success');
  },

  resetProject: () => {
    get().modelHandle?.dispose();
    set({
      projectName: '',
      projectHash: '',
      hasProject: false,
      rawBom: [],
      rawCpl: [],
      components: [],
      bomGroups: [],
      diagnostics: null,
      fileStatus: {
        modelFileName: null,
        modelType: null,
        bomFileName: null,
        bomCount: 0,
        cplFileName: null,
        cplCount: 0,
      },
      modelHandle: null,
      modelVersion: get().modelVersion + 1,
      isAutoModel: false,
      alignment: { ...DEFAULT_ALIGNMENT },
      alignmentDirty: false,
      selectedDesignator: null,
      hoveredDesignator: null,
      highlightedGroupKey: null,
      solderedMap: {},
      showCalibrationBar: false,
      calibration: { step: 'idle', point1: null, point2: null },
    });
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
    const next = { ...get().alignment, ...patch };
    if (persist) {
      savePersistedAlignment(get().projectHash, next);
    }
    set({ alignment: next, alignmentDirty: true });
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
