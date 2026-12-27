// Archives made by hand for the tests, byte by byte, so each can also lie: a size that is not so, a place outside the
// file, a name that climbs out of its folder. Nothing here is read by the app.

import { crc32, deflateRawSync, deflateSync, gzipSync } from "node:zlib";

const buf = (v) => (Buffer.isBuffer(v) ? v : typeof v === "string" ? Buffer.from(v, "utf8") : Buffer.from(v));
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
export const extra = (id, data) => Buffer.concat([u16(id), u16(data.length), data]);
export const unicodePath = (rawName, name, crc = crc32(buf(rawName))) => extra(0x7075, Buffer.concat([Buffer.from([1]), u32(crc), buf(name)]));

/**
 * A zip of `files`: `{ name, data, method (8), flags (UTF-8), extra, mode, encrypted, claim: { size, packed, crc, at },
 * zip64, local }`. `zip64`: its sizes and place said in the ZIP64 field. `opts`: `comment`, `zip64End`, `prefix` (bytes
 * put before it, its places left as they were), `count` (what the end record claims), `cdSize`, `cdAt`.
 */
export function zip(files, opts = {}) {
  const parts = [];
  const central = [];
  let at = 0;
  for (const f of files) {
    const name = buf(f.name);
    const data = buf(f.data ?? "");
    const method = f.method ?? (data.length ? 8 : 0);
    const packed = f.raw ?? (method === 8 ? deflateRawSync(data) : data);
    const flags = (f.flags ?? 0x800) | (f.encrypted ? 1 : 0);
    const crc = f.claim?.crc ?? crc32(data);
    const size = f.claim?.size ?? data.length;
    const psize = f.claim?.packed ?? packed.length;
    const place = f.claim?.at ?? at;
    const local = Buffer.concat([u32(f.localSig ?? 0x04034b50), u16(20), u16(f.localFlags ?? flags), u16(method), u32(0), u32(crc), u32(psize), u32(size), u16(name.length), u16(0), name]);
    parts.push(local, packed);
    at += local.length + packed.length;
    const x = Buffer.concat([f.zip64 ? extra(1, Buffer.concat([u64(size), u64(psize), u64(place)])) : Buffer.alloc(0), f.extra ?? Buffer.alloc(0)]);
    const w = (n) => u32(f.zip64 ? 0xffffffff : n);
    const attrs = f.mode ? (f.mode << 16) >>> 0 : 0;
    central.push(Buffer.concat([u32(0x02014b50), u16(f.mode ? 0x031e : 20), u16(20), u16(flags), u16(method), u32(0), u32(crc), w(psize), w(size), u16(name.length), u16(x.length), u16(0), u16(0), u16(0), u32(attrs), w(place), name, x]));
  }
  const cd = Buffer.concat(central);
  const count = opts.count ?? files.length;
  const cdSize = opts.cdSize ?? cd.length;
  const cdAt = opts.cdAt ?? at;
  const comment = buf(opts.comment ?? "");
  const end64 = opts.zip64End
    ? Buffer.concat([u32(0x06064b50), u64(44), u16(45), u16(45), u32(0), u32(0), u64(count), u64(count), u64(cdSize), u64(cdAt), u32(0x07064b50), u32(0), u64(at + cd.length), u32(1)])
    : Buffer.alloc(0);
  const c16 = opts.zip64End ? 0xffff : Math.min(count, 0xffff);
  const end = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(c16), u16(c16), u32(opts.zip64End ? 0xffffffff : cdSize), u32(opts.zip64End ? 0xffffffff : cdAt), u16(comment.length), comment]);
  return Buffer.concat([buf(opts.prefix ?? ""), ...parts, cd, end64, end]);
}

const field = (s, n) => { const b = Buffer.alloc(n); buf(s).copy(b, 0, 0, n); return b; };
const octal = (n, len) => field(n.toString(8).padStart(len - 1, "0"), len);
/** One tar header, its checksum right unless `sum` says another. */
export function tarHeader({ name, size = 0, type = "0", link = "", prefix = "", magic = "ustar\0" + "00", sum, sizeField }) {
  const h = Buffer.concat([field(name, 100), octal(0o644, 8), octal(0, 8), octal(0, 8), sizeField ?? octal(size, 12), octal(0, 12), Buffer.alloc(8, 32), buf(type), field(link, 100), field(magic, 8), Buffer.alloc(80), field(prefix, 155), Buffer.alloc(12)]);
  octal(sum ?? h.reduce((a, b) => a + b, 0), 7).copy(h, 148);
  h[155] = 32;
  return h;
}
const padded = (b) => Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)]);
export const paxRecord = (k, v) => {
  const body = ` ${k}=${v}\n`;
  const len = Buffer.byteLength(body);
  let n = len + String(len).length;
  if (n !== len + String(n).length) n = len + String(n).length;
  return `${n}${body}`;
};

/** A tar of `files`: `{ name, data, type, link, prefix, pax, gnuLong, magic }`. `end: false` leaves its end mark off. */
export function tar(files, { end = true, global = null } = {}) {
  const out = [];
  const meta = (type, name, words) => out.push(tarHeader({ name, type, size: Buffer.byteLength(words) }), padded(buf(words)));
  if (global) meta("g", "global", Object.entries(global).map(([k, v]) => paxRecord(k, v)).join(""));
  for (const f of files) {
    const data = buf(f.data ?? "");
    if (f.pax) meta("x", "PaxHeaders/x", Object.entries(f.pax).map(([k, v]) => paxRecord(k, v)).join(""));
    if (f.gnuLong) meta("L", "././@LongLink", `${f.gnuLong}\0`);
    out.push(tarHeader({ ...f, size: f.size ?? data.length }));
    if (data.length) out.push(padded(data));
  }
  if (end) out.push(Buffer.alloc(1024));
  return Buffer.concat(out);
}
export const tgz = (files, opts) => gzipSync(tar(files, opts));

/** Bytes that squeeze to next to nothing, `mib` MiB of them. */
export const zeros = (mib) => Buffer.alloc(mib << 20);

const PNG = (w, h, rgb) => {
  // A plain picture, its rows written by hand.
  const chunk = (t, d) => { const b = Buffer.concat([buf(t), d]); const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(b)); return Buffer.concat([len, b, c]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  const row = (y) => { const r = Buffer.alloc(1 + w * 3); for (let x = 0; x < w; x++) { const [a, b, c] = rgb(x / w, y / h); r[1 + x * 3] = a; r[2 + x * 3] = b; r[3 + x * 3] = c; } return r; };
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: h }, (_, y) => row(y))))), chunk("IEND", Buffer.alloc(0))]);
};

const pdf = (title, lines) => {
  const text = [`BT /F1 26 Tf 72 700 Td (${title}) Tj ET`, ...lines.map((l, i) => `BT /F1 13 Tf 72 ${656 - i * 24} Td (${l}) Tj ET`)].join("\n");
  const objs = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>", "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>", `<</Length ${text.length}>>stream\n${text}\nendstream`, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];
  let out = "%PDF-1.4\n";
  const places = objs.map((o, i) => { const at = out.length; out += `${i + 1} 0 obj${o}endobj\n`; return at; });
  const xref = out.length;
  return Buffer.from(`${out}xref\n0 6\n0000000000 65535 f \n${places.map((p) => `${String(p).padStart(10, "0")} 00000 n \n`).join("")}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`);
};

const README = `# Launch kit

Everything the Harbor launch needs, in one place.

| Folder | What is in it |
| --- | --- |
| brand | The mark and the hero picture |
| docs | The brief, the budget and the signed terms |
| site | The landing page and its data |

## Before Thursday

1. Check the prices in \`site/data/pricing.csv\`
2. Read the brief with the partners
3. Send the hero picture to print
`;
const TS = `import { readFile } from "node:fs/promises";

export interface Plan {
  name: string;
  monthly: number;
  seats: number;
}

/** The plans on the page, cheapest first. */
export async function plans(path: string): Promise<Plan[]> {
  const text = await readFile(path, "utf8");
  const [, ...rows] = text.trim().split("\\n");
  return rows
    .map((row) => row.split(","))
    .map(([name, monthly, seats]) => ({ name, monthly: Number(monthly), seats: Number(seats) }))
    .sort((a, b) => a.monthly - b.monthly);
}
`;
export const LONG_NAME = "harbor-launch-partner-announcement-final-copy-approved-v3.txt";

/** The kit the pictures are taken of: 14 files in 4 folders, and what macOS leaves beside them. */
export function launchKit({ docx = null, xlsx = null } = {}) {
  const hero = PNG(720, 420, (x, y) => [40 + 120 * y, 90 + 70 * x, 150 - 60 * y + 40 * Math.sin(x * 9)].map((v) => Math.max(0, Math.min(255, Math.round(v)))));
  return [
    { name: "README.md", data: README },
    { name: "brand/hero.png", data: hero },
    { name: "brand/mark.svg", data: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" rx="28" fill="#1d5c63"/><path d="M24 60c8-10 16-10 24 0s16 10 24 0M24 42c8-10 16-10 24 0s16 10 24 0" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round"/></svg>' },
    { name: "docs/brief.pdf", data: pdf("Harbor launch brief", ["Ships Thursday, 9:00", "Two regions first, the rest by the end of the month", "One landing page, one price list, one announcement"]) },
    { name: "docs/launch-plan.docx", data: docx ?? "PK", ...(docx ? {} : { method: 0 }) },
    { name: "docs/budget.xlsx", data: xlsx ?? "PK", ...(xlsx ? {} : { method: 0 }) },
    { name: "docs/signed-terms.pdf", data: "sealed, sealed, sealed", encrypted: true, claim: { size: 1_258_291 } },
    { name: `docs/${LONG_NAME}`, data: "Harbor opens on Thursday.\n" },
    { name: "site/index.html", data: '<!doctype html><title>Harbor</title><style>body{font:16px system-ui;margin:48px;background:#f4f7f6;color:#12302f}h1{font-size:40px}</style><h1>Harbor opens Thursday</h1><p>One place for every arrival.</p>' },
    { name: "site/plans.ts", data: TS },
    { name: "site/data/pricing.csv", data: "Plan,Monthly,Seats\nDock,12,3\nPier,29,10\nHarbor,79,50\nPort,199,250\n" },
    { name: "site/data/regions.json", data: JSON.stringify({ first: ["Lisbon", "Tallinn"], then: ["Dubai", "Oslo", "Porto"] }, null, 2) },
    { name: "firmware.bin", data: Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 73) & 255)) },
    { name: "old-assets.zip", data: zip([{ name: "logo-2019.txt", data: "An older mark" }]), method: 0 },
    { name: "__MACOSX/._README.md", data: "resource fork" },
    { name: "__MACOSX/brand/._hero.png", data: "resource fork" },
    { name: "brand/.DS_Store", data: "folder view" },
  ];
}
