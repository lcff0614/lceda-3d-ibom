export interface DecodedTextResult {
  text: string;
  encoding: 'utf-16le' | 'utf-16be' | 'utf-8-bom' | 'utf-8' | 'gb18030';
}

/**
 * 自动解码 ArrayBuffer：
 * 1. 检查前 4 字节 BOM 头：FF FE -> UTF-16LE, FE FF -> UTF-16BE, EF BB BF -> UTF-8
 * 2. 启发式检测无 BOM 的 UTF-16LE（偶数/奇数位大量 0x00 字节，常见于部分嘉立创坐标导出）
 * 3. 尝试严格 UTF-8 解码
 * 4. 失败时使用 GB18030（兼容 GBK / GB2312）兜底
 */
export function decodeBufferAuto(buffer: ArrayBuffer): DecodedTextResult {
  const bytes = new Uint8Array(buffer);

  if (bytes.length >= 2) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) {
      const text = new TextDecoder('utf-16le').decode(bytes.subarray(2));
      return { text: sanitizeDecodedText(text), encoding: 'utf-16le' };
    }
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      const text = new TextDecoder('utf-16be').decode(bytes.subarray(2));
      return { text: sanitizeDecodedText(text), encoding: 'utf-16be' };
    }
  }

  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    const text = new TextDecoder('utf-8').decode(bytes.subarray(3));
    return { text: sanitizeDecodedText(text), encoding: 'utf-8-bom' };
  }

  // 无 BOM 的 UTF-16LE 启发式检测（检查前 256 字节中奇数索引的 NUL 比例）
  if (bytes.length >= 8) {
    const sampleLen = Math.min(bytes.length, 256);
    let oddNulls = 0;
    let evenNulls = 0;
    let pairs = 0;
    for (let i = 0; i + 1 < sampleLen; i += 2) {
      pairs++;
      if (bytes[i] === 0x00) evenNulls++;
      if (bytes[i + 1] === 0x00) oddNulls++;
    }
    if (pairs > 0 && oddNulls / pairs > 0.35 && evenNulls / pairs < 0.1) {
      const text = new TextDecoder('utf-16le').decode(bytes);
      return { text: sanitizeDecodedText(text), encoding: 'utf-16le' };
    }
    if (pairs > 0 && evenNulls / pairs > 0.35 && oddNulls / pairs < 0.1) {
      const text = new TextDecoder('utf-16be').decode(bytes);
      return { text: sanitizeDecodedText(text), encoding: 'utf-16be' };
    }
  }

  // 尝试严格 UTF-8
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { text: sanitizeDecodedText(text), encoding: 'utf-8' };
  } catch {
    // 兜底 GB18030 (覆盖 GBK / GB2312)
    try {
      const text = new TextDecoder('gb18030').decode(bytes);
      return { text: sanitizeDecodedText(text), encoding: 'gb18030' };
    } catch {
      const text = new TextDecoder('utf-8').decode(bytes);
      return { text: sanitizeDecodedText(text), encoding: 'utf-8' };
    }
  }
}

export async function decodeFileAuto(file: File): Promise<DecodedTextResult> {
  const buffer = await file.arrayBuffer();
  return decodeBufferAuto(buffer);
}

function sanitizeDecodedText(raw: string): string {
  return raw
    .replace(/^\uFEFF/, '')
    .split('\0')
    .join('')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
}
