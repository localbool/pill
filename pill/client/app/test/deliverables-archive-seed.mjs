// The archives the browser test and the pictures open, in a demo hub: a kit pinned by an ask and one brought by a
// notice, and one for each thing an archive may do instead of listing (deliverables-archive-browser.test.mjs,
// deliverables-archive-shots.mjs).

import { randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { showcaseFiles } from "../demo/deliverables-showcase.mjs";
import { launchKit, tar, tgz, zip } from "./archive-fixtures.mjs";
import { cmd, hubRead, registerKept, rows, uploadKept } from "./deliverables-seed.mjs";

const ZIP = "application/zip";
const GZ = "application/gzip";
/** Bytes no gzip makes smaller, so its size is what is said of it. */
const noise = (mib) => randomBytes(mib << 20);

/** Seeds them all: the thread, the ask, the notice and each file by its key. */
export async function seedArchives(hub, { log = () => undefined } = {}) {
  const shown = await showcaseFiles();
  const of = (key) => shown.find((f) => f.key === key).revisions[0].bytes;
  const kit = launchKit({ docx: of("docx"), xlsx: of("xlsx") });
  const project = rows(hub, "project")[0]?.id ?? null;
  const title = "Harbor launch kit";
  cmd(hub, "thread.create", { ...(project ? { project } : { project: null }), title, harness: "claude-code" });
  const thread = rows(hub, "thread").find((t) => t.title === title).id;
  const kitZip = zip(kit);
  const files = {
    kit: { name: "launch-kit.zip", mime: ZIP, bytes: kitZip },
    tgz: { name: "launch-kit.tar.gz", mime: GZ, bytes: tgz(kit.filter((f) => !f.encrypted).map(({ name, data }) => ({ name, data: name === "firmware.bin" ? noise(3) : data }))) },
    one: { name: "one-file.zip", mime: ZIP, bytes: zip([kit[0]]) },
    empty: { name: "empty.zip", mime: ZIP, bytes: zip([]) },
    corrupt: { name: "cut-short.zip", mime: ZIP, bytes: kitZip.subarray(0, 20_000) },
    many: { name: "photo-index.zip", mime: ZIP, bytes: zip(Array.from({ length: 12_000 }, (_, i) => ({ name: `shoot-${1 + Math.floor(i / 400)}/frame-${String(i + 1).padStart(5, "0")}.txt`, method: 0 }))) },
    few: { name: "handover.zip", mime: ZIP, bytes: zip([kit[0], kit[9], kit[10], kit[14]]) },
    unpacked: { name: "disk-image.tar.gz", mime: GZ, bytes: gzipSync(tar([{ name: "disk.img", data: Buffer.alloc(101 << 20) }])) },
    // Files past the first 64 KB read, so each download asks for parts of its own; the last is not the bytes it says.
    slow: { name: "field-kit.zip", mime: ZIP, bytes: zip([{ name: "pad.bin", data: noise(1), method: 0 }, ...["one.bin", "two.bin"].map((name) => ({ name, data: noise(1), method: 0 })), { name: "bad.bin", data: noise(1), method: 0, claim: { crc: 1 } }]) },
    over: { name: "launch-film.zip", mime: ZIP, bytes: zip([kit[0], { name: "film.mp4", data: "a film", claim: { size: 214 << 20 } }, kit[9]]) },
    squeezed: { name: "drawings.zip", mime: ZIP, bytes: zip([{ name: "a-drawing.svg", data: gzipSync(kit[2].data) }, { name: "notes.txt", data: "Drawn for the launch.\n" }]) },
    docx: { name: "Launch plan.docx", mime: ZIP, bytes: of("docx") },
    gz: { name: "orders.sql.gz", mime: GZ, bytes: gzipSync("insert into orders values (1);\n".repeat(400)) },
  };
  for (const f of Object.values(files)) {
    f.id = registerKept(hub, { project, thread, name: f.name, mime: f.mime, bytes: f.bytes });
    log(`${f.name}: ${f.bytes.length} bytes, ${f.id}`);
  }
  // Past the most read of a tar: its record says how large it is, and that is all that is ever asked of it.
  {
    const bytes = noise(51);
    files.large = { name: "site-backup.tar.gz", mime: GZ, bytes, id: registerKept(hub, { project, thread, name: "site-backup.tar.gz", mime: GZ, bytes }) };
    log(`site-backup.tar.gz: ${bytes.length} bytes, ${files.large.id}`);
  }
  // The kit's second revision, for Compare: one file more.
  const next = zip([...kit, { name: "docs/changes.md", data: "# Changed since the first kit\n\n- The price list\n" }]);
  const head = () => hubRead(hub, "deliverables.get", { deliverable: files.kit.id }).head.id;
  const first = head();
  cmd(hub, "deliverable.commit_revision", { deliverable: files.kit.id, content_ref: { kind: "attachment", attachment: uploadKept(hub, files.kit.name, ZIP, next) }, sha256: (await import("node:crypto")).createHash("sha256").update(next).digest("hex"), byte_size: next.length, summary: "Added what changed", expect_head: first }, thread);
  files.kit.bytes = next;

  const askTitle = "Send the launch kit to partners";
  cmd(hub, "ask.raise", { thread, title: askTitle, context: "The kit is whole and checked. Partners get it as it is here.", parts: [{ id: "ok", kind: "approve", action: "Send the kit", does: "Sends launch-kit.zip to the four partners.", where: "launch-kit.zip", undo: "Ask for changes before Thursday." }] }, thread);
  const ask = rows(hub, "ask").find((a) => a.title === askTitle).id;
  // As many files as a real project has: 1,204 in 88 folders, 312 of macOS's own beside them.
  const each = Math.floor((214 << 20) / 1203);
  const site = zip([kit[0], ...Array.from({ length: 1203 }, (_, i) => ({ name: `part-${String(1 + (i % 88)).padStart(2, "0")}/page-${i + 1}.html`, data: "x", claim: { size: each } })), ...Array.from({ length: 312 }, (_, i) => ({ name: `part-${String(1 + (i % 88)).padStart(2, "0")}/._page-${i + 1}.html`, data: "x" }))]);
  files.site = { name: "harbor-site.zip", mime: ZIP, bytes: site, id: registerKept(hub, { project, thread, name: "harbor-site.zip", mime: ZIP, bytes: site }) };
  const siteTitle = "Publish the Harbor site";
  cmd(hub, "ask.raise", { thread, title: siteTitle, context: "Every page is in and checked.", parts: [{ id: "ok", kind: "approve", action: "Publish the site", does: "Puts the pages live.", where: "harbor-site.zip", undo: "Take it down again." }] }, thread);
  const siteAsk = rows(hub, "ask").find((a) => a.title === siteTitle).id;
  cmd(hub, "deliverable.pin", { ask: siteAsk, deliverables: [{ deliverable: files.site.id, revision: hubRead(hub, "deliverables.get", { deliverable: files.site.id }).head.id }] });
  cmd(hub, "deliverable.pin", { ask, deliverables: [{ deliverable: files.kit.id, revision: head() }] });
  const posted = cmd(hub, "notice.post", { text: "The launch kit is packed. Everything the partners need is in it.", key: "archive-kit", ...(project ? { project } : {}), thread }, thread);
  const notice = /ntc_[0-9A-HJKMNP-TV-Z]{26}/.exec(JSON.stringify(posted))?.[0];
  if (!notice) throw new Error(`notice.post gave no id: ${JSON.stringify(posted).slice(0, 600)}`);
  cmd(hub, "deliverable.pin", { notice, deliverables: [{ deliverable: files.tgz.id, revision: hubRead(hub, "deliverables.get", { deliverable: files.tgz.id }).head.id }] });
  return { project, thread, ask, siteAsk, notice, files, firstRevision: first };
}
