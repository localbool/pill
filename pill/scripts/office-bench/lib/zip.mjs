// Deterministic OOXML packaging helpers (no Office dependency). Parts are written in the given order with a fixed
// timestamp so the generator emits byte-identical fixtures on every run.
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";

const FIXED_MTIME = new Date(Date.UTC(2026, 0, 1, 0, 0, 0));

/** @param {Array<[string, string|Uint8Array]>} parts */
export function packParts(parts) {
  const files = {};
  for (const [name, body] of parts) {
    const data = typeof body === "string" ? strToU8(body) : body;
    const store = /\.(png|jpe?g|xlsx|bin)$/i.test(name);
    files[name] = [data, { level: store ? 0 : 6, mtime: FIXED_MTIME }];
  }
  return zipSync(files);
}

/** @returns {Map<string, Uint8Array>} parts in archive order */
export function unpack(bytes) {
  const out = unzipSync(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  return new Map(Object.entries(out));
}

export { strToU8, strFromU8 };

export const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

export function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// --- tiny PNG encoder (RGB, deterministic) -------------------------------------------------------------------------
import { deflateSync } from "node:zlib";

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** A w×h gradient PNG with a diagonal band, so renderers have something visible to draw. */
export function makePng(w, h, [r0, g0, b0], [r1, g1, b1]) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const t = x / Math.max(1, w - 1);
      const band = Math.abs(x - y * (w / h)) < w / 10;
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = band ? 255 : Math.round(r0 + (r1 - r0) * t);
      raw[o + 1] = band ? 255 : Math.round(g0 + (g1 - g0) * t);
      raw[o + 2] = band ? 255 : Math.round(b0 + (b1 - b0) * t);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return new Uint8Array(Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]));
}
