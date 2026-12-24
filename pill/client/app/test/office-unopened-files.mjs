// Office files that never open, and a signed one that opens to be read: what `office-built-in.test.mjs` (the engine),
// `office-unopened-browser.test.mjs` (the page) and `office-shots.mjs` (the pictures) all open. Stand-ins with the
// markers the engine reads, not files saved by Excel. `book` is a real workbook's bytes. Imports no hub or browser helper, so
// the unit test that uses it stays browser-free (`tools/list-unit-tests.mjs`).

import { randomBytes } from "node:crypto";
import { zipEntries, zipOf } from "./zip.mjs";

const OLE = Buffer.from("d0cf11e0a1b11ae1", "hex");

/** Locked with a password, as Office writes one: an OLE file holding an `EncryptedPackage` stream. */
export const locked = () => Buffer.concat([OLE, Buffer.alloc(504), Buffer.from("EncryptedPackage", "utf16le"), Buffer.alloc(512)]);

/** A real workbook whose sheets alone are flagged encrypted: the engine still tells its kind, and it never opens (#56074). */
export function lockedInside(book) {
  const b = Buffer.from(book);
  for (const { sign, flags, name } of [{ sign: "504b0304", flags: 6, name: 30 }, { sign: "504b0102", flags: 8, name: 46 }]) {
    const mark = Buffer.from(sign, "hex");
    for (let at = b.indexOf(mark); at >= 0; at = b.indexOf(mark, at + 4)) {
      if (b.toString("utf8", at + name, at + name + 14) === "xl/worksheets/") b.writeUInt16LE(b.readUInt16LE(at + flags) | 1, at + flags);
    }
  }
  return b;
}

/** A zip of something else under an Office name. */
export const foreign = () => zipOf([{ name: "Index/Document.iwa", data: Buffer.from("not Office") }, { name: "Metadata/Properties.plist", data: Buffer.from("<plist/>") }]);

/** No zip at all under an Office name: a table saved as text. */
export const text = () => Buffer.from("Region,Budget\nGulf,42000\n");

/** An old `.xls` renamed: an OLE file with no `EncryptedPackage`. */
export const legacy = () => Buffer.concat([OLE, Buffer.alloc(2048)]);

/** A workbook with a digital signature: it opens, to be read only. */
export const signed = (book) => zipOf([...zipEntries(book), { name: "_xmlsignatures/origin.sigs", data: Buffer.alloc(0) }, { name: "_xmlsignatures/sig1.xml", data: Buffer.from("<Signature/>") }]);

/** A workbook made `bytes` heavier by a picture no sheet shows: it opens as any other. */
export const padded = (book, bytes) => zipOf([...zipEntries(book), { name: "xl/media/image1.bin", data: randomBytes(bytes) }]);

// ---- Files past the engine's own limits (`crates/office` `PackageLimits`): nothing is wrong with them, they are only
// too large to open here. The engine refuses each with the code it gives a damaged file, told apart by its words alone.

const SHEET = "xl/worksheets/sheet1.xml";
/** `book` with its first sheet's cells replaced by `data`, `attrs` on its `<sheetData>`. */
const withSheet = (book, data, attrs = "") =>
  zipOf(
    zipEntries(book).map((e) =>
      e.name === SHEET ? { name: SHEET, data: Buffer.from(e.data.toString("utf8").replace(/<dimension[^>]*\/>/, "").replace(/<sheetData\s*\/>|<sheetData>[\s\S]*?<\/sheetData>/, () => `<sheetData${attrs}>${data}</sheetData>`)) } : e,
    ),
  );

/** A valid workbook of `rows` by `cols` numbers: 50,000 by 10 (2.6 MB) is past the node limit, 50,000 by 5 is not. */
export const large = (book, rows = 50_000, cols = 10) => {
  const at = Array.from({ length: cols }, (_, c) => String.fromCharCode(65 + c));
  const row = (r) => `<row r="${r}">${at.map((c, k) => `<c r="${c}${r}"><v>${(r * 7919 + k * 104_729) % 99_991}</v></c>`).join("")}</row>`;
  return withSheet(book, Array.from({ length: rows }, (_, r) => row(r + 1)).join(""));
};

/** A stored .zip entry list whose sizes are only declared, over bytes that never inflate: the size limits are read off the directory. */
function declared(count, size) {
  const body = Buffer.alloc(700_000, 0x5a);
  const b = zipOf(Array.from({ length: count }, (_, k) => ({ name: `part${k}.bin`, data: Buffer.from("x") })));
  const parts = [];
  const central = [];
  let offset = 0;
  for (const e of zipEntries(b)) {
    const n = Buffer.from(e.name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(8, 8);
    head.writeUInt32LE(body.length, 18);
    head.writeUInt32LE(size, 22);
    head.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(body.length, 20);
    c.writeUInt32LE(size, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);
    parts.push(head, n, body);
    central.push(c, n);
    offset += 30 + n.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

/** One file past each limit, by the limit's name. */
export const pastLimits = (book) => ({
  max_entries: zipOf(Array.from({ length: 4_097 }, (_, k) => ({ name: `p${k}`, data: Buffer.from("x") }))),
  max_entry_uncompressed: declared(1, 65 * 1024 * 1024),
  max_total_uncompressed: declared(5, 60 * 1024 * 1024),
  max_compression_ratio: zipOf([{ name: "zeros.bin", data: Buffer.alloc(4 * 1024 * 1024) }]),
  max_xml_nodes: large(book),
  max_xml_attributes: withSheet(book, "", Array.from({ length: 1_025 }, (_, k) => ` a${k}="1"`).join("")),
  max_xml_depth: withSheet(book, `${"<row>".repeat(140)}${"</row>".repeat(140)}`),
});
