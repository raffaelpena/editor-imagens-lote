// Pure-JS ZIP Builder (STORE method, UTF-8 filenames, CRC-32)
// Extracted 1:1 from the original monolithic index.html (commit 80be796)

import { splitFilename } from './rules.js';

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function buildZipBlob(entries) {
  // entries: [{ name: string, data: Uint8Array }]
  const encoder = new TextEncoder();
  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((now.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = entry.data;
    const crc = crc32(data);
    const size = data.length;

    // Local File Header (30 bytes + name)
    const lfh = new ArrayBuffer(30 + nameBytes.length);
    const lv = new DataView(lfh);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);        // version needed
    lv.setUint16(6, 0x0800, true);    // UTF-8 filename flag
    lv.setUint16(8, 0, true);         // compression: STORE (0)
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    new Uint8Array(lfh, 30).set(nameBytes);

    localParts.push(new Uint8Array(lfh));
    localParts.push(data);

    // Central Directory Header (46 bytes + name)
    const cdh = new ArrayBuffer(46 + nameBytes.length);
    const cv = new DataView(cdh);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);        // version made by
    cv.setUint16(6, 20, true);        // version needed
    cv.setUint16(8, 0x0800, true);    // UTF-8
    cv.setUint16(10, 0, true);        // STORE
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    new Uint8Array(cdh, 46).set(nameBytes);

    centralParts.push(new Uint8Array(cdh));
    offset += 30 + nameBytes.length + size;
  }

  const cdSize = centralParts.reduce((acc, p) => acc + p.length, 0);

  // End of Central Directory (22 bytes)
  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return new Blob([...localParts, ...centralParts, new Uint8Array(eocd)], {
    type: 'application/zip',
  });
}

export function deduplicateName(name, usedNames) {
  const lower = name.toLowerCase();
  if (!usedNames.has(lower)) {
    usedNames.add(lower);
    return name;
  }
  const { base, ext } = splitFilename(name);
  let n = 2;
  while (usedNames.has(`${base}_${n}${ext}`.toLowerCase())) {
    n++;
  }
  const unique = `${base}_${n}${ext}`;
  usedNames.add(unique.toLowerCase());
  return unique;
}

async function inflateRawBytes(compressed) {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('Navegador sem suporte a descompressão DEFLATE nativa.');
  }
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

/**
 * Lê entradas de um arquivo ZIP (STORE=0 e DEFLATE=8) em JS puro.
 * Retorna [{ name: basename, data: Uint8Array }] ignorando diretórios e metadados __MACOSX.
 */
export async function readZipEntries(input) {
  let bytes;
  if (input instanceof Uint8Array) {
    bytes = input;
  } else if (input instanceof ArrayBuffer) {
    bytes = new Uint8Array(input);
  } else if (input && typeof input.arrayBuffer === 'function') {
    bytes = new Uint8Array(await input.arrayBuffer());
  } else {
    throw new Error('Entrada ZIP inválida.');
  }

  if (bytes.length < 22) {
    throw new Error('Arquivo ZIP muito pequeno ou corrompido.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Cabeçalho ZIP (EOCD) não encontrado.');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder('utf-8');
  const entries = [];
  let cursor = cdOffset;

  for (let idx = 0; idx < totalEntries; idx++) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50) {
      break;
    }
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);

    const rawName = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
    cursor += 46 + nameLen + extraLen + commentLen;

    if (!rawName || rawName.endsWith('/') || rawName.startsWith('__MACOSX/')) continue;
    const baseName = rawName.split('/').pop();
    if (!baseName || baseName.startsWith('._')) continue;

    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) {
      continue;
    }
    const lfhNameLen = view.getUint16(localOffset + 26, true);
    const lfhExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > bytes.length) continue;

    const compressed = bytes.subarray(dataStart, dataEnd);
    let data;
    if (method === 0) {
      data = new Uint8Array(compressed);
    } else if (method === 8) {
      data = await inflateRawBytes(compressed);
    } else {
      continue;
    }

    entries.push({ name: baseName, data });
  }

  return entries;
}

/**
 * Mescla entradas de um ZIP base com novas imagens.
 * - preferNew = false (padrão): mantém as fotos do ZIP base e só acrescenta nomes novos.
 * - preferNew = true: novas fotos da Ficha têm prioridade (substituem logos/fotos antigas de mesmo COD_SIG no ZIP base).
 */
export function mergeZipEntries(baseEntries = [], newEntries = [], { preferNew = false } = {}) {
  const seen = new Set();
  const entries = [];
  let baseCount = 0;
  let addedCount = 0;
  let replacedCount = 0;

  if (preferNew) {
    const baseNames = new Set(baseEntries.filter((e) => e?.name).map((e) => e.name.toLowerCase()));
    for (const entry of newEntries) {
      if (!entry?.name || !entry?.data) continue;
      const key = entry.name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({ name: entry.name, data: entry.data });
      if (baseNames.has(key)) replacedCount++;
      else addedCount++;
    }
    for (const entry of baseEntries) {
      if (!entry?.name || !entry?.data) continue;
      const key = entry.name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({ name: entry.name, data: entry.data });
      baseCount++;
    }
    return { entries, baseCount, addedCount, replacedCount };
  }

  for (const entry of baseEntries) {
    if (!entry?.name || !entry?.data) continue;
    const key = entry.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ name: entry.name, data: entry.data });
    baseCount++;
  }

  for (const entry of newEntries) {
    if (!entry?.name || !entry?.data) continue;
    const key = entry.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ name: entry.name, data: entry.data });
    addedCount++;
  }

  return { entries, baseCount, addedCount, replacedCount };
}
