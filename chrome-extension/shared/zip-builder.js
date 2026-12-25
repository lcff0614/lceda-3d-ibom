/**
 * 零依赖标准 PKZIP (Store 模式 + CRC32 + UTF-8) 打包器
 * 专为 Chrome 扩展打包 Gerber.zip + 3D.zip/.step + BOM.csv + PickAndPlace.csv 设计，
 * 100% 兼容 JSZip、Windows 资源管理器、macOS 归档实用工具与 PCB 3D 焊接助手。
 */
(function (root) {
  'use strict';

  const CRC_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    CRC_TABLE[i] = c >>> 0;
  }

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function toDosTimeDate(date) {
    const d = date instanceof Date ? date : new Date();
    const year = Math.max(1980, d.getFullYear());
    const dosTime =
      ((d.getHours() & 0x1f) << 11) |
      ((d.getMinutes() & 0x3f) << 5) |
      ((d.getSeconds() >> 1) & 0x1f);
    const dosDate =
      (((year - 1980) & 0x7f) << 9) |
      (((d.getMonth() + 1) & 0x0f) << 5) |
      (d.getDate() & 0x1f);
    return { dosTime, dosDate };
  }

  function normalizeEntryName(name, usedNames) {
    let clean = String(name || 'file.bin')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
      .replace(/\.\.\//g, '');
    if (!clean) clean = 'file.bin';
    if (!usedNames.has(clean.toLowerCase())) {
      usedNames.add(clean.toLowerCase());
      return clean;
    }
    const dotIdx = clean.lastIndexOf('.');
    const base = dotIdx > 0 ? clean.slice(0, dotIdx) : clean;
    const ext = dotIdx > 0 ? clean.slice(dotIdx) : '';
    let seq = 2;
    while (usedNames.has(`${base}_${seq}${ext}`.toLowerCase())) {
      seq++;
    }
    const unique = `${base}_${seq}${ext}`;
    usedNames.add(unique.toLowerCase());
    return unique;
  }

  /**
   * @param {Array<{ name: string, data: Uint8Array | ArrayBuffer, modifiedAt?: Date }>} entries
   * @returns {Uint8Array}
   */
  function buildZipArchive(entries) {
    const encoder = new TextEncoder();
    const usedNames = new Set();
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const item of entries) {
      if (!item || !item.data) continue;
      const rawBytes = item.data instanceof Uint8Array
        ? item.data
        : new Uint8Array(item.data);
      const entryName = normalizeEntryName(item.name, usedNames);
      const nameBytes = encoder.encode(entryName);
      const checksum = crc32(rawBytes);
      const { dosTime, dosDate } = toDosTimeDate(item.modifiedAt);
      const size = rawBytes.length;

      // Local File Header (30 bytes + filename)
      const localHeader = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(localHeader.buffer);
      lv.setUint32(0, 0x04034b50, true); // Local file header signature
      lv.setUint16(4, 20, true);         // Version needed (2.0)
      lv.setUint16(6, 0x0800, true);     // UTF-8 filename flag
      lv.setUint16(8, 0, true);          // Compression method: 0 (STORE)
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, checksum, true);
      lv.setUint32(18, size, true);      // Compressed size
      lv.setUint32(22, size, true);      // Uncompressed size
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);         // Extra field length
      localHeader.set(nameBytes, 30);

      localParts.push(localHeader, rawBytes);

      // Central Directory Header (46 bytes + filename)
      const centralHeader = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(centralHeader.buffer);
      cv.setUint32(0, 0x02014b50, true); // Central directory signature
      cv.setUint16(4, 20, true);         // Version made by
      cv.setUint16(6, 20, true);         // Version needed
      cv.setUint16(8, 0x0800, true);     // UTF-8 filename flag
      cv.setUint16(10, 0, true);         // STORE
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, checksum, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);         // Extra length
      cv.setUint16(32, 0, true);         // Comment length
      cv.setUint16(34, 0, true);         // Disk number start
      cv.setUint16(36, 0, true);         // Internal attributes
      cv.setUint32(38, 0, true);         // External attributes
      cv.setUint32(42, offset, true);    // Relative offset of local header
      centralHeader.set(nameBytes, 46);

      centralParts.push(centralHeader);
      offset += localHeader.length + rawBytes.length;
    }

    const centralOffset = offset;
    let centralSize = 0;
    for (const c of centralParts) centralSize += c.length;

    // End of Central Directory Record (22 bytes)
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, centralParts.length, true);
    ev.setUint16(10, centralParts.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, centralOffset, true);
    ev.setUint16(20, 0, true);

    const totalLen = offset + centralSize + eocd.length;
    const output = new Uint8Array(totalLen);
    let pos = 0;
    for (const p of localParts) {
      output.set(p, pos);
      pos += p.length;
    }
    for (const c of centralParts) {
      output.set(c, pos);
      pos += c.length;
    }
    output.set(eocd, pos);
    return output;
  }

  const ns = (root.LCEDA3DExt = root.LCEDA3DExt || {});
  ns.crc32 = crc32;
  ns.buildZipArchive = buildZipArchive;
})(typeof globalThis !== 'undefined' ? globalThis : self);
