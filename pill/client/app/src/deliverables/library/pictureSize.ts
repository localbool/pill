// How large a picture says it is, by its first bytes alone. Apart from the Library's other bounds (`bounds.ts`): a
// picture held in low-bandwidth mode says its size too (`md/LocalImage.tsx`), and that comes with the first screen. Pure.

export const ascii = (b: Uint8Array, at: number, s: string): boolean => {
  for (let i = 0; i < s.length; i++) if (b[at + i] !== s.charCodeAt(i)) return false;
  return true;
};

export type Size = { w: number; h: number };
const larger = (a: Size | null, b: Size): Size => (a && a.w * a.h >= b.w * b.h ? a : b);
const PNG = "\x89PNG\r\n\x1a\n";

/** A GIF's size: its screen's, or its largest frame's, which a browser makes room for whatever the screen says. */
function gifSize(b: Uint8Array, v: DataView): Size | null {
  const table = (flags: number): number => (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0);
  /** Past a run of blocks, each its length and then that many bytes, to the empty one that ends it. */
  const past = (at: number): number => {
    while (b[at]) at += b[at]! + 1;
    return at + 1;
  };
  let [w, h, frames] = [v.getUint16(6, true), v.getUint16(8, true), 0];
  for (let at = 13 + table(b[10]!); at < b.length; ) {
    if (b[at] === 0x21) at = past(at + 2);
    else if (b[at] === 0x2c && at + 9 < b.length) {
      w = Math.max(w, v.getUint16(at + 1, true) + v.getUint16(at + 5, true));
      h = Math.max(h, v.getUint16(at + 3, true) + v.getUint16(at + 7, true));
      frames++;
      at = past(at + 11 + table(b[at + 9]!));
    } else break;
  }
  // With no frame read there is nothing to go by: a screen of 1 by 1 says nothing of the frame after it.
  return frames ? { w, h } : null;
}

/** An icon's size: its largest picture's, each a PNG or a bitmap that says its own, whatever the icon's list says of it. */
function iconSize(b: Uint8Array, v: DataView): Size | null {
  let most: Size | null = null;
  const n = v.getUint16(4, true);
  for (let i = 0; i < n; i++) {
    const at = v.getUint32(6 + i * 16 + 12, true);
    const own = ascii(b, at, PNG) ? pictureSize(b.subarray(at)) : { w: Math.abs(v.getInt32(at + 4, true)), h: Math.abs(v.getInt32(at + 8, true)) };
    if (!own) return null;
    most = larger(most, own);
  }
  return most;
}

/** A picture's own size, from its header alone; null for a form not known here, a header that is cut, or one of no size. */
export function pictureSize(b: Uint8Array): Size | null {
  const size = sizeIn(b);
  return size && size.w > 0 && size.h > 0 ? size : null;
}

function sizeIn(b: Uint8Array): Size | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  try {
    // Its size is its first part's, always. Browsers differ on a file with another before it: some read past that to the
    // real one, so what stands here instead is no size.
    if (ascii(b, 0, PNG)) return v.getUint32(8) === 13 && ascii(b, 12, "IHDR") ? { w: v.getUint32(16), h: v.getUint32(20) } : null;
    if (ascii(b, 0, "GIF8")) return gifSize(b, v);
    if (ascii(b, 0, "\0\0\x01\0") || ascii(b, 0, "\0\0\x02\0")) return iconSize(b, v);
    if (ascii(b, 0, "BM")) return v.getUint32(14, true) === 12 ? { w: v.getUint16(18, true), h: v.getUint16(20, true) } : { w: Math.abs(v.getInt32(18, true)), h: Math.abs(v.getInt32(22, true)) };
    if (ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP")) {
      if (ascii(b, 12, "VP8X")) return { w: 1 + (v.getUint32(24, true) & 0xffffff), h: 1 + (v.getUint32(26, true) >>> 8) };
      if (ascii(b, 12, "VP8L")) {
        const bits = v.getUint32(21, true);
        return { w: 1 + (bits & 0x3fff), h: 1 + ((bits >>> 14) & 0x3fff) };
      }
      return { w: v.getUint16(26, true) & 0x3fff, h: v.getUint16(28, true) & 0x3fff };
    }
    if (b[0] === 0xff && b[1] === 0xd8) {
      for (let at = 2; at + 9 < b.length; ) {
        if (b[at] !== 0xff) return null;
        const mark = b[at + 1]!;
        if (mark === 0xff) at++;
        else if (mark >= 0xc0 && mark <= 0xcf && mark !== 0xc4 && mark !== 0xc8 && mark !== 0xcc) return { w: v.getUint16(at + 7), h: v.getUint16(at + 5) };
        else at += 2 + (mark === 0x01 || (mark >= 0xd0 && mark <= 0xd8) ? 0 : Math.max(2, v.getUint16(at + 2)));
      }
      return null;
    }
    if (ascii(b, 4, "ftyp")) {
      // AVIF and HEIC: the largest of the sizes it gives (its whole, among its parts and its thumbnail).
      let most: Size | null = null;
      for (let at = 8; at + 16 <= Math.min(b.length, 262_144); at++) {
        if (b[at] !== 0x69 || !ascii(b, at, "ispe")) continue;
        most = larger(most, { w: v.getUint32(at + 8), h: v.getUint32(at + 12) });
      }
      return most;
    }
  } catch {
    // Cut before its size.
  }
  return null;
}
