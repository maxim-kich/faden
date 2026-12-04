// Images to embed in a Word file or e-book. Pictures pasted into the
// document (data: addresses) always come along; web images are fetched when
// the server allows it. Anything else is shown as its description instead.

export type LoadedImage = {
  bytes: Uint8Array;
  mime: "image/png" | "image/jpeg" | "image/gif";
  extension: "png" | "jpeg" | "gif";
  width: number;
  height: number;
};

const TYPES = {
  png: "image/png",
  jpeg: "image/jpeg",
  gif: "image/gif",
} as const;

/** Pixel size from the file header, or null if it isn't PNG, JPEG or GIF. */
export function imageInfo(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length > 24 && view.getUint32(0) === 0x89504e47)
    return {
      extension: "png" as const,
      width: view.getUint32(16),
      height: view.getUint32(20),
    };
  if (bytes.length > 10 && view.getUint32(0) >>> 8 === 0x474946)
    return {
      extension: "gif" as const,
      width: view.getUint16(6, true),
      height: view.getUint16(8, true),
    };
  if (bytes.length > 4 && view.getUint16(0) === 0xffd8) {
    let at = 2;
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) return null;
      const marker = bytes[at + 1];
      const size = view.getUint16(at + 2);
      // Start-of-frame markers carry the size; C4, C8 and CC are not frames.
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        ![0xc4, 0xc8, 0xcc].includes(marker)
      )
        return {
          extension: "jpeg" as const,
          height: view.getUint16(at + 5),
          width: view.getUint16(at + 7),
        };
      at += 2 + size;
    }
  }
  return null;
}

function fromDataUrl(src: string): Uint8Array | null {
  const match = /^data:([^,]*?),(.*)$/s.exec(src);
  if (!match) return null;
  try {
    if (/;base64$/i.test(match[1])) {
      const binary = atob(match[2].replace(/\s/g, ""));
      return Uint8Array.from(binary, (c) => c.charCodeAt(0));
    }
    return new TextEncoder().encode(decodeURIComponent(match[2]));
  } catch {
    return null;
  }
}

export async function loadImage(src: string): Promise<LoadedImage | null> {
  let bytes: Uint8Array | null = null;
  if (src.startsWith("data:")) bytes = fromDataUrl(src);
  else if (/^https?:\/\//i.test(src)) {
    try {
      const response = await fetch(src, { credentials: "omit" });
      if (response.ok) bytes = new Uint8Array(await response.arrayBuffer());
    } catch {
      /* Blocked by the server or offline: the description stands in. */
    }
  }
  const info = bytes && imageInfo(bytes);
  if (!bytes || !info || !info.width || !info.height) return null;
  return { bytes, mime: TYPES[info.extension], ...info };
}

/** Web images are fetched only when `web` is set; see imageKind(). */
export async function loadImages(sources: string[], web = false) {
  const loaded = await Promise.all(
    sources.map((src) =>
      web || !/^https?:/i.test(src) ? loadImage(src) : null,
    ),
  );
  return new Map(sources.map((src, i) => [src, loaded[i]]));
}
