import JSZip from 'jszip';
import Papa from 'papaparse';
import { decodeBufferAuto, type DecodedTextResult } from './encoding';
import { normalizeHeader } from './bomParser';

export type ClassifiedFileKind =
  | 'model-obj-zip'
  | 'model-obj'
  | 'model-mtl'
  | 'model-texture'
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
 * 若用户把 OBJ.zip、BOM.csv、CPL.csv 全部打包进同一个总 ZIP，也会自动拆包展开分类！
 */
export async function classifyDroppedFiles(inputFiles: File[]): Promise<ClassifiedFile[]> {
  const results: ClassifiedFile[] = [];

  for (const file of inputFiles) {
    const lowerName = file.name.toLowerCase();

    if (lowerName.endsWith('.zip')) {
      try {
        const zip = await JSZip.loadAsync(file);
        const entryNames = Object.keys(zip.files).filter((k) => !zip.files[k].dir);
        const hasObj = entryNames.some((n) => n.toLowerCase().endsWith('.obj'));
        const csvEntries = entryNames.filter((n) => /\.(csv|tsv|txt)$/i.test(n));

        if (hasObj && csvEntries.length === 0) {
          results.push({
            kind: 'model-obj-zip',
            file,
            name: file.name,
            reason: '检测到内含 OBJ 3D 模型的压缩包',
          });
          continue;
        }

        // 如果 ZIP 同时打包了模型与 CSV 或只打包了多个文件，自动解包递归分类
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
            results.push(classifyTextBuffer(innerFile, innerBuf));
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

    if (lowerName.endsWith('.step') || lowerName.endsWith('.stp')) {
      results.push({ kind: 'model-step', file, name: file.name, reason: 'STEP 3D 模型' });
      continue;
    }

    if (/\.(csv|tsv|txt)$/i.test(lowerName) || file.type.startsWith('text/')) {
      const buffer = await file.arrayBuffer();
      results.push(classifyTextBuffer(file, buffer));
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
