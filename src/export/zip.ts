// A minimal ZIP writer for .docx and .epub, which are ZIP files. Compression
// uses the platform's own CompressionStream, so no library is needed.

export type ZipEntry = {
  name: string;
  data: Uint8Array | string;
  /** Kept uncompressed, as EPUB requires for its `mimetype` entry. */
  store?: boolean;
};

let table: Uint32Array | undefined;
export function crc32(bytes: Uint8Array): number {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of bytes) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

async function deflate(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === "undefined") return null;
  try {
    const stream = new Blob([bytes as BlobPart])
      .stream()
      .pipeThrough(new CompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

function dosTime(date: Date) {
  return {
    time:
      (date.getHours() << 11) |
      (date.getMinutes() << 5) |
      Math.floor(date.getSeconds() / 2),
    date:
      ((Math.max(date.getFullYear(), 1980) - 1980) << 9) |
      ((date.getMonth() + 1) << 5) |
      date.getDate(),
  };
}

export async function zip(entries: ZipEntry[], now = new Date()) {
  const encoder = new TextEncoder();
  const { time, date } = dosTime(now);
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const data =
      typeof entry.data === "string" ? encoder.encode(entry.data) : entry.data;
    const packed = entry.store ? null : await deflate(data);
    const method = packed && packed.length < data.length ? 8 : 0;
    const body = method ? packed! : data;
    const crc = crc32(data);
    const header = (signature: number, size: number) => {
      const bytes = new Uint8Array(size);
      const view = new DataView(bytes.buffer);
      view.setUint32(0, signature, true);
      return { bytes, view };
    };
    const local = header(0x04034b50, 30 + name.length);
    // version 2.0, UTF-8 names, method, time, date, crc, sizes, name length
    [20, 0x0800, method, time, date].forEach((v, i) =>
      local.view.setUint16(4 + i * 2, v, true),
    );
    local.view.setUint32(14, crc, true);
    local.view.setUint32(18, body.length, true);
    local.view.setUint32(22, data.length, true);
    local.view.setUint16(26, name.length, true);
    local.bytes.set(name, 30);
    const record = header(0x02014b50, 46 + name.length);
    [20, 20, 0x0800, method, time, date].forEach((v, i) =>
      record.view.setUint16(4 + i * 2, v, true),
    );
    record.view.setUint32(16, crc, true);
    record.view.setUint32(20, body.length, true);
    record.view.setUint32(24, data.length, true);
    record.view.setUint16(28, name.length, true);
    record.view.setUint32(42, offset, true);
    record.bytes.set(name, 46);
    parts.push(local.bytes, body);
    central.push(record.bytes);
    offset += local.bytes.length + body.length;
  }
  const centralSize = central.reduce((sum, c) => sum + c.length, 0);
  const end = new Uint8Array(22);
  const view = new DataView(end.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(8, entries.length, true);
  view.setUint16(10, entries.length, true);
  view.setUint32(12, centralSize, true);
  view.setUint32(16, offset, true);
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const part of all) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
