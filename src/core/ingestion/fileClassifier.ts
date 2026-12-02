import JSZip from 'jszip';
import Papa from 'papaparse';
import {
  isGerberOrDrillExtension,
  isLikelyExcellonContent,
  isLikelyGerberContent,
} from '../gerber/layerIdentifier';
import { decodeBufferAuto, type DecodedTextResult } from './encoding';
import { normalizeHeader } from './bomParser';

export type ClassifiedFileKind =
  | 'model-obj-zip'
  | 'model-obj'
  | 'model-mtl'
  | 'model-texture'
  | 'model-gerber-zip'
  | 'model-gerber'
  | 'model-step'
  | 'bom'
  | 'cpl'
  | 'unknown';

export interface ClassifiedFile {
  kind: ClassifiedFileKind;
  file: File;
  name: string;
  decoded?: DecodedTextResult;
  reason?: string;
}

const TEXTURE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tga'];

function hasCoordinateHeaders(rows: string[][]): boolean {
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const norm = (rows[i] ?? []).map(normalizeHeader);
    const hasX = norm.some(
      (h) => h === 'x' || h.includes('mid x') || h.includes('center-x') || h.includes('posx') || h.includes('中心x')
    );
    const hasY = norm.some(
      (h) => h === 'y' || h.includes('mid y') || h.includes('center-y') || h.includes('posy') || h.includes('中心y')
    );
    const hasDes = norm.some(
      (h) => h.includes('designator') || h.includes('位号') || h === 'ref' || h === 'name'
    );
    if (hasX && hasY && hasDes) return true;
  }
  return false;
}

function hasBomHeaders(rows: string[][]): boolean {
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const norm = (rows[i] ?? []).map(normalizeHeader);
    const hasDes = norm.some(
      (h) => h.includes('designator') || h.includes('位号') || h === 'ref' || h.includes('标号')
    );
    const hasBomField = norm.some(
      (h) =>
        h.includes('comment') ||
        h.includes('value') ||
        h.includes('lcsc') ||
        h.includes('supplier') ||
        h.includes('立创') ||
        h.includes('货号') ||
        h.includes('quantity') ||
        h.includes('数量') ||
        h.includes('manufacturer') ||
        h.includes('封装') ||
        h.includes('footprint')
    );
    if (hasDes && hasBomField) return true;
  }
  return false;
}

/**
 * 嗅探并分类用户拖拽进来的所有文件（不依赖文件名，按扩展名 + ZIP 内容 + CSV 表头特征自动识别）
 * 支持 Gerber.zip、OBJ.zip、散落 Gerber/OBJ 文件，以及包含全部文件的综合 ZIP！
 */
export async function classifyDroppedFiles(inputFiles: File[]): Promise<ClassifiedFile[]> {
  const results: ClassifiedFile[] = [];

  for (const file of inputFiles) {
    const lowerName = file.name.toLowerCase();

    if (lowerName.endsWith('.zip')) {
      try {
        const zip = await JSZip.loadAsync(file);
        const entryNames = Object.keys(zip.files).filter(
          (k) => !zip.files[k].dir && !k.startsWith('__MACOSX/') && !k.includes('/._')
        );
        const hasObj = entryNames.some((n) => n.toLowerCase().endsWith('.obj'));
        const gerberEntries = entryNames.filter((n) => isGerberOrDrillExtension(n));
        const hasGerber = gerberEntries.length > 0;
        const csvEntries = entryNames.filter((n) => /\.(csv|tsv)$/i.test(n));
        const nestedZips = entryNames.filter((n) => n.toLowerCase().endsWith('.zip'));

        // 纯 Gerber.zip（嘉立创导出里常带 "PCB下单必读.txt"，忽略无害 txt）
        if (hasGerber && !hasObj && csvEntries.length === 0 && nestedZips.length === 0) {
          results.push({
            kind: 'model-gerber-zip',
            file,
            name: file.name,
            reason: `检测到 Gerber 制板压缩包 (${gerberEntries.length} 个图层/钻孔文件)`,
          });
          continue;
        }

        // 纯 OBJ.zip
        if (hasObj && !hasGerber && csvEntries.length === 0 && nestedZips.length === 0) {
          results.push({
            kind: 'model-obj-zip',
            file,
            name: file.name,
            reason: '检测到内含 OBJ 3D 模型的压缩包',
          });
          continue;
        }

        // 综合压缩包：同时打包了 Gerber / OBJ / BOM / CPL 或嵌套 ZIP
        if (hasGerber) {
          results.push({
            kind: 'model-gerber-zip',
            file,
            name: file.name,
            reason: `从综合压缩包中提取 Gerber 图层 (${gerberEntries.length} 个文件)`,
          });
        }
        if (hasObj) {
          results.push({
            kind: 'model-obj-zip',
            file,
            name: file.name,
            reason: '从综合压缩包中提取 OBJ 3D 模型',
          });
        }

        for (const entryPath of entryNames) {
          const entry = zip.files[entryPath];
          if (entry.dir) continue;
          const baseName = entryPath.split('/').pop() || entryPath;
          const baseLower = baseName.toLowerCase();

          if (baseLower.endsWith('.zip')) {
            const innerBlob = await entry.async('blob');
            const innerFile = new File([innerBlob], baseName, { type: 'application/zip' });
            const nested = await classifyDroppedFiles([innerFile]);
            results.push(...nested);
          } else if (/\.(csv|tsv|txt)$/i.test(baseLower)) {
            const innerBuf = await entry.async('arraybuffer');
            const innerFile = new File([innerBuf], baseName, { type: 'text/csv' });
            const classified = classifyTextBuffer(innerFile, innerBuf);
            if (classified.kind !== 'unknown') {
              results.push(classified);
            }
          } else if (/\.(step|stp)$/i.test(baseLower)) {
            const innerBlob = await entry.async('blob');
            results.push({
              kind: 'model-step',
              file: new File([innerBlob], baseName),
              name: baseName,
              reason: 'STEP 3D 模型',
            });
          }
        }
        continue;
      } catch {
        results.push({
          kind: 'unknown',
          file,
          name: file.name,
          reason: 'ZIP 文件读取失败',
        });
        continue;
      }
    }

    if (lowerName.endsWith('.obj')) {
      results.push({ kind: 'model-obj', file, name: file.name, reason: 'OBJ 3D 模型' });
      continue;
    }

    if (lowerName.endsWith('.mtl')) {
      results.push({ kind: 'model-mtl', file, name: file.name, reason: 'MTL 材质文件' });
      continue;
    }

    if (TEXTURE_EXTS.some((ext) => lowerName.endsWith(ext))) {
      results.push({ kind: 'model-texture', file, name: file.name, reason: '3D 模型贴图' });
      continue;
    }

    if (isGerberOrDrillExtension(lowerName)) {
      results.push({ kind: 'model-gerber', file, name: file.name, reason: 'Gerber / 钻孔图层文件' });
      continue;
    }

    if (lowerName.endsWith('.step') || lowerName.endsWith('.stp')) {
      results.push({ kind: 'model-step', file, name: file.name, reason: 'STEP 3D 模型' });
      continue;
    }

    if (/\.(csv|tsv|txt)$/i.test(lowerName) || file.type.startsWith('text/')) {
      const buffer = await file.arrayBuffer();
      const textClassified = classifyTextBuffer(file, buffer);
      if (
        textClassified.kind === 'unknown' &&
        textClassified.decoded &&
        (isLikelyGerberContent(textClassified.decoded.text) ||
          isLikelyExcellonContent(textClassified.decoded.text))
      ) {
        results.push({
          kind: 'model-gerber',
          file,
          name: file.name,
          reason: '识别为 Gerber / Excellon 钻孔文件',
        });
      } else {
        results.push(textClassified);
      }
      continue;
    }

    results.push({
      kind: 'unknown',
      file,
      name: file.name,
      reason: '未识别的文件格式',
    });
  }

  return results;
}

function classifyTextBuffer(file: File, buffer: ArrayBuffer): ClassifiedFile {
  const decoded = decodeBufferAuto(buffer);
  const preview = Papa.parse<string[]>(decoded.text, {
    header: false,
    preview: 12,
    skipEmptyLines: 'greedy',
    delimitersToGuess: [',', '\t', ';'],
  });

  const rows = preview.data ?? [];
  if (hasCoordinateHeaders(rows)) {
    return {
      kind: 'cpl',
      file,
      name: file.name,
      decoded,
      reason: `识别为坐标文件 (${decoded.encoding.toUpperCase()})`,
    };
  }

  if (hasBomHeaders(rows)) {
    return {
      kind: 'bom',
      file,
      name: file.name,
      decoded,
      reason: `识别为 BOM 清单 (${decoded.encoding.toUpperCase()})`,
    };
  }

  return {
    kind: 'unknown',
    file,
    name: file.name,
    decoded,
    reason: '未在表头中检测到 BOM 或坐标列特征',
  };
}
