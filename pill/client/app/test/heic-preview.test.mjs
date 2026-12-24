// A phone's HEIC photo opened from a thread, with no page: where the browser draws HEIC (Safari, every iPhone and iPad
// browser) the photo itself goes to Review; elsewhere the JPEG preview beside its copy on the thread's machine does,
// named as the photo, and the photo is never read; with neither, the photo decoded in the page (libheif, loaded only
// then); failing that, the Deliverable Surface beside the thread names it, with Download. A HEIC the hub keeps falls
// back to the preview the hub made of it, then to decoding it in the page, for a hub with no converter.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";
const IPHONE_CHROME = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0 Mobile/15E148 Safari/604.1";
const WEB_VIEW = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const EDGE = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0";
const FIREFOX = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:127.0) Gecko/20100101 Firefox/127.0";

const DIR = "/Users/me/.pill/node/threads/thr_1/.pill/attachments/att_01";
const PHOTO = `${DIR}/IMG_0454.heic`;
const b64 = (s) => Buffer.from(s).toString("base64");

/** The browser on show: its words for itself, and the types it draws. */
function browser(ua, drawn) {
  Object.defineProperty(globalThis, "navigator", { value: { userAgent: ua }, configurable: true, writable: true });
  globalThis.createImageBitmap = async (blob) => {
    if (!drawn.includes(blob.type)) throw new Error("The source image could not be decoded.");
    return { close() {} };
  };
}

/**
 * A thread's machine holding `files` (path to words), and a hub keeping `kept` (id to file) and `pictures` (id to
 * preview). `decodes`: whether the page's own decoder reads the photo (a JPEG of it), else it finds no picture in it.
 */
function world({ files = {}, kept = {}, pictures = {}, decodes = false }) {
  const asked = [];
  const opened = [];
  const decoded = [];
  globalThis.__beside = {};
  globalThis.__heic = {
    asked,
    opened,
    decode: async (data) => {
      decoded.push(new TextDecoder().decode(data instanceof Uint8Array ? data : new Uint8Array(await data.arrayBuffer())));
      return decodes ? new Blob(["decoded jpeg"], { type: "image/jpeg" }) : null;
    },
    the: () => ({
      row: () => undefined,
      files: async (ask) => {
        asked.push(ask.path);
        const words = files[ask.path];
        return { piece: words === undefined ? { error: "No such file or directory" } : { size: words.length, base64: b64(words) } };
      },
    }),
    read: async (name, args) => {
      asked.push(`${name}:${args.attachment}`);
      const k = kept[args.attachment];
      // A kept file in pieces, as a hub gives one: `offset`, `length`, its whole size and whether it reached the end.
      if (name === "attachment.file" && k?.pieced) {
        const from = args.offset ?? 0;
        const piece = k.words.slice(from, from + (args.length ?? k.words.length));
        return { bytes_b64: b64(piece), media_type: k.mime, name: "IMG_0454.heic", size: k.words.length, offset: from, eof: from + piece.length >= k.words.length };
      }
      if (name === "attachment.file" && k) return { bytes_b64: b64(k.words), media_type: k.mime, name: "IMG_0454.heic" };
      if (name === "attachment.picture" && pictures[args.attachment]) return { bytes_b64: b64(pictures[args.attachment]), media_type: "image/jpeg" };
      throw new Error("no file is kept under that id");
    },
  };
  return { asked, opened, decoded };
}

const T = await load("files/threadFile", {
  "../sync": "const the = () => globalThis.__heic.the(), read = (...a) => globalThis.__heic.read(...a);",
  "../deliverables/overlayStore": "const openDeliverableOverlay = (r) => globalThis.__heic.opened.push(r);",
  "../ui": "const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));",
  "../md/imageRef": "const SVG = 'image/svg+xml', SVG_MOST = 4 << 20, dropUrl = () => {}, fileUrl = (bytes, mime) => `data:${mime};${new TextDecoder().decode(bytes)}`;",
  "../route": "const go = (p) => (globalThis.__went ??= []).push(p), place = () => ({ project: null, screen: { kind: 'none' } }), onLeave = (fn) => ((globalThis.__leave ??= []).push(fn), () => {});",
  "../kit/Toast": "const toast = (w) => (globalThis.__toasts ??= []).push(w), dismissToast = (id) => (globalThis.__dismissed ??= []).push(id);",
  "../thread/besideStore": "const openBeside = (t, b) => ((globalThis.__beside ??= {})[t] = b);",
  "./heicDecode": "const decodeHeic = (...a) => globalThis.__heic.decode(...a);",
});

/** What the Deliverable Overlay shows: what its notes are on, the type and words of its bytes, and where notes go. */
const shownAs = async (r) =>
  r && {
    name: r.noteSink?.subjectName ?? r.target.name,
    type: r.target.blob?.type ?? r.target.mime ?? null,
    bytes: r.target.blob ? await r.target.blob.text() : null,
    to: !r.noteSink ? null : r.noteSink.kind === "draft" ? r.noteSink.thread : r.noteSink,
  };

test("a HEIC's preview is looked for beside its copy, under the name the node and the hub give it", () => {
  assert.deepEqual(T.previewsBeside(PHOTO), [`${DIR}/IMG_0454-preview.jpg`]);
  assert.deepEqual(T.previewsBeside("C:\\pill\\att_01\\ylKU_IMG.HEIC"), ["C:\\pill\\att_01\\ylKU_IMG-preview.jpg"]);
  assert.deepEqual(T.previewsBeside("burst.heif"), ["burst-preview.jpg"]);
});

test("a long name is cut as the hub and the node cut it: at 120 bytes, its extension kept", () => {
  const L = (n) => "a".repeat(n);
  assert.equal(T.capName(`${L(116)}.jpg`), `${L(116)}.jpg`, "120 bytes: as it is");
  assert.equal(T.capName(`${L(130)}.heic`), `${L(115)}.heic`);
  // A copy kept under a cut name: its preview's name is cut too, to `<stem>-.jpg`.
  assert.deepEqual(T.previewsBeside(`${DIR}/${L(115)}.heic`), [`${DIR}/${L(115)}-.jpg`]);
  assert.deepEqual(T.previewsBeside(`${DIR}/${L(100)}.heic`), [`${DIR}/${L(100)}-preview.jpg`], "116 bytes: not cut");
  // Cut on a character, never inside one; dots and spaces it ends on dropped.
  assert.equal(T.capName(`${"é".repeat(70)}.jpg`), `${"é".repeat(58)}.jpg`);
  assert.equal(T.capName(`${L(114)}. x.y.jpg`), `${L(114)}.jpg`);
  assert.equal(T.capName(`${L(115)} . ${L(20)}.jpg`), `${L(115)}.jpg`);
  assert.equal(T.capName(L(130)), L(120), "no extension: cut whole");
});

test("only WebKit is asked to draw a HEIC itself", () => {
  for (const ua of [SAFARI, IPHONE_CHROME, WEB_VIEW]) assert.equal(T.mayDrawHeic(ua), true, ua);
  for (const ua of [CHROME, EDGE, FIREFOX, ""]) assert.equal(T.mayDrawHeic(ua), false, ua);
});

test("in Chrome a HEIC opens as the JPEG preview beside it, named as the photo, and the photo is never read", async () => {
  browser(CHROME, ["image/jpeg"]);
  const { asked, opened } = world({ files: { [PHOTO]: "heic bytes", [`${DIR}/IMG_0454-preview.jpg`]: "jpeg bytes" } });
  await T.openThreadFile("thr_1", PHOTO);
  assert.deepEqual(asked, [`${DIR}/IMG_0454-preview.jpg`]);
  assert.equal(opened.length, 1);
  assert.deepEqual(await shownAs(opened[0]), { name: PHOTO, type: "image/jpeg", bytes: "jpeg bytes", to: "thr_1" });
  assert.equal(T.sheet, undefined, "no popup: the overlay alone");
});

test("in Safari a HEIC opens as itself, and an older Safari that cannot draw it gets the preview", async () => {
  browser(SAFARI, ["image/heic", "image/jpeg"]);
  let { asked, opened } = world({ files: { [PHOTO]: "heic bytes", [`${DIR}/IMG_0454-preview.jpg`]: "jpeg bytes" } });
  await T.openThreadFile("thr_1", PHOTO, false);
  assert.deepEqual(asked, [PHOTO]);
  assert.deepEqual(await shownAs(opened[0]), { name: "IMG_0454.heic", type: "image/heic", bytes: "heic bytes", to: null }, "only shown: the thread takes no messages");

  browser(SAFARI, ["image/jpeg"]);
  ({ asked, opened } = world({ files: { [PHOTO]: "heic bytes", [`${DIR}/IMG_0454-preview.jpg`]: "jpeg bytes" } }));
  await T.openThreadFile("thr_1", PHOTO);
  assert.deepEqual(asked, [PHOTO, `${DIR}/IMG_0454-preview.jpg`]);
  assert.equal((await shownAs(opened[0])).bytes, "jpeg bytes");
});

test("a HEIC with no preview beside it, or one that is not a picture, is named with Download", async () => {
  browser(FIREFOX, ["image/jpeg"]);
  let { opened } = world({ files: { [PHOTO]: "heic bytes" } });
  await T.openThreadFile("thr_1", "/var/lib/pill-hub/uploads/67/6797/IMG_0454.HEIC");
  assert.equal(opened.length, 0);
  // Named in the Deliverable Surface beside the thread, with Download (2.5): never a popup.
  assert.deepEqual(globalThis.__beside.thr_1.target, { kind: "node", node: null, path: "/var/lib/pill-hub/uploads/67/6797/IMG_0454.HEIC", thread: "thr_1" });

  browser(CHROME, []);
  ({ opened } = world({ files: { [PHOTO]: "heic bytes", [`${DIR}/IMG_0454-preview.jpg`]: "not a jpeg" } }));
  await T.openThreadFile("thr_1", PHOTO);
  assert.equal(opened.length, 0);
  assert.equal(globalThis.__beside.thr_1.target.path, PHOTO);
  // Other files no browser draws open in the surface too, which names them with Download.
  await T.openThreadFile("thr_1", `${DIR}/scan.tiff`);
  assert.equal(globalThis.__beside.thr_1.target.path, `${DIR}/scan.tiff`);
});

test("a HEIC the hub keeps opens as itself where it is drawn, else as the hub's preview, else named with Download", async () => {
  const kept = { att_heic: { words: "heic bytes", mime: "image/heic" } };
  browser(SAFARI, ["image/heic", "image/jpeg"]);
  let { asked, opened } = world({ kept, pictures: { att_heic: "jpeg bytes" } });
  await T.openKeptFile("thr_1", "att_heic", "IMG_0454.heic");
  assert.deepEqual(asked, ["attachment.file:att_heic"]);
  assert.deepEqual(await shownAs(opened[0]), { name: "IMG_0454.heic", type: "image/heic", bytes: "heic bytes", to: "thr_1" }, "the photo itself, read whole as a Blob");

  browser(CHROME, ["image/jpeg"]);
  ({ asked, opened } = world({ kept, pictures: { att_heic: "jpeg bytes" } }));
  await T.openKeptFile("thr_1", "att_heic", "IMG_0454.heic");
  // Only its first piece read in Chrome: never the whole photo, which it cannot draw.
  assert.deepEqual(asked, ["attachment.file:att_heic", "attachment.picture:att_heic"]);
  assert.deepEqual(await shownAs(opened[0]), { name: "IMG_0454.heic", type: "image/jpeg", bytes: "jpeg bytes", to: "thr_1" });

  ({ opened } = world({ kept }));
  await T.openKeptFile("thr_1", "att_heic", "IMG_0454.heic");
  assert.equal(opened.length, 0);
  assert.deepEqual(globalThis.__beside.thr_1.target, { kind: "artifact", attachment: "att_heic", name: "IMG_0454.heic", thread: "thr_1" }, "Download still reads it from the hub");
});

test("in Chrome a HEIC with no preview beside it is decoded in the page, named as the photo; one that is not, in the surface", async () => {
  browser(CHROME, ["image/jpeg"]);
  let { asked, opened, decoded } = world({ files: { [PHOTO]: "heic bytes" }, decodes: true });
  await T.openThreadFile("thr_1", PHOTO);
  // The preview is looked for first; only then is the photo read, and decoded.
  assert.deepEqual(asked, [`${DIR}/IMG_0454-preview.jpg`, PHOTO]);
  assert.deepEqual(decoded, ["heic bytes"]);
  const shown = await shownAs(opened[0]);
  assert.deepEqual([shown.name, shown.type, shown.to], [PHOTO, "image/jpeg", "thr_1"], "the decoded JPEG, as a Blob of its own");
  assert.deepEqual(globalThis.__beside, {}, "the overlay alone, nothing beside the thread");

  // A preview beside it is shown, and nothing is decoded.
  ({ opened, decoded } = world({ files: { [PHOTO]: "heic bytes", [`${DIR}/IMG_0454-preview.jpg`]: "jpeg bytes" }, decodes: true }));
  await T.openThreadFile("thr_1", PHOTO);
  assert.deepEqual([decoded, (await shownAs(opened[0]))?.bytes], [[], "jpeg bytes"]);

  // Safari draws it itself: nothing is decoded, and the photo is read once.
  browser(SAFARI, ["image/heic", "image/jpeg"]);
  ({ asked, opened, decoded } = world({ files: { [PHOTO]: "heic bytes" }, decodes: true }));
  await T.openThreadFile("thr_1", PHOTO);
  assert.deepEqual([asked, decoded, (await shownAs(opened[0]))?.type], [[PHOTO], [], "image/heic"]);

  // An older Safari that draws neither: the photo it read already is decoded, never read again.
  browser(SAFARI, ["image/jpeg"]);
  ({ asked, decoded } = world({ files: { [PHOTO]: "heic bytes" }, decodes: true }));
  await T.openThreadFile("thr_1", PHOTO);
  assert.deepEqual([asked, decoded], [[PHOTO, `${DIR}/IMG_0454-preview.jpg`], ["heic bytes"]]);

  // Damaged: decoded to nothing, so the Deliverable Surface beside the thread names it, with Download.
  browser(CHROME, ["image/jpeg"]);
  ({ opened, decoded } = world({ files: { [PHOTO]: "not a photo" } }));
  await T.openThreadFile("thr_1", PHOTO);
  assert.deepEqual([opened.length, decoded], [0, ["not a photo"]]);
  assert.deepEqual(globalThis.__beside.thr_1.target, { kind: "node", node: null, path: PHOTO, thread: "thr_1" });
  assert.equal(T.sheet, undefined, "no popup");
});

test("a HEIC the hub keeps with no preview (no converter on the hub) is read whole and decoded in the page", async () => {
  // Larger than the first piece read (64 KiB), so Chrome reads it whole only once no preview is found.
  const photo = `heic ${"x".repeat(100 * 1024)}`;
  const kept = { att_heic: { words: photo, mime: "image/heic", pieced: true } };
  browser(CHROME, ["image/jpeg"]);
  let { asked, opened, decoded } = world({ kept, decodes: true });
  await T.openKeptFile("thr_1", "att_heic", "IMG_0454.heic");
  // Its first piece, then the hub's preview (none), then the photo read whole: in that order, and only then decoded.
  assert.deepEqual(asked, ["attachment.file:att_heic", "attachment.picture:att_heic", "attachment.file:att_heic"]);
  assert.deepEqual(decoded, [photo]);
  const kept1 = await shownAs(opened[0]);
  assert.deepEqual([kept1.name, kept1.type, kept1.to], ["IMG_0454.heic", "image/jpeg", "thr_1"]);
  assert.deepEqual(globalThis.__beside, {}, "the overlay alone, nothing beside the thread");

  // The hub's preview, where it made one, comes first: nothing decoded, and the photo is never read whole.
  ({ asked, opened, decoded } = world({ kept, pictures: { att_heic: "jpeg bytes" }, decodes: true }));
  await T.openKeptFile("thr_1", "att_heic", "IMG_0454.heic");
  assert.deepEqual([asked, decoded, (await shownAs(opened[0]))?.bytes], [["attachment.file:att_heic", "attachment.picture:att_heic"], [], "jpeg bytes"]);

  // A small one the first read held whole is decoded from that read, never read again.
  ({ asked, decoded } = world({ kept: { att_heic: { words: "heic bytes", mime: "image/heic" } }, decodes: true }));
  await T.openKeptFile("thr_1", "att_heic", "IMG_0454.heic");
  assert.deepEqual([asked, decoded], [["attachment.file:att_heic", "attachment.picture:att_heic"], ["heic bytes"]]);

  // Damaged: beside the thread in the Deliverable Surface, with Download from the hub.
  ({ opened, decoded } = world({ kept: { att_heic: { words: "not a photo", mime: "image/heic" } } }));
  await T.openKeptFile("thr_1", "att_heic", "IMG_0454.heic");
  assert.deepEqual([opened.length, decoded], [0, ["not a photo"]]);
  assert.deepEqual(globalThis.__beside.thr_1.target, { kind: "artifact", attachment: "att_heic", name: "IMG_0454.heic", thread: "thr_1" });
});
