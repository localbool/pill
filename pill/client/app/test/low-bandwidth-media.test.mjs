// What an ask shows, in low-bandwidth mode (`asks/askMedia.ts` `spares`, `lowBandwidth.ts`): drawn before the first line
// opened it is decided once the hub has said what it offers, never before; a phone's photo is asked for once, as the hub
// draws it, and not at all once Cancel was pressed; and a load stopped before its one answer came leaves no address and
// no bytes behind it. The same of a reply's pictures, on the real app: low-bandwidth-browser.test.mjs. And Settings' search
// says nothing of the mode where the hub does not offer it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { load, loadMany } from "./ts.mjs";

// The browser's Solid, so effects run (Node's export is the server build).
const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const solid = await import(SOLID);
const links = await load("files/fileLinks");
const frames = await load("md/imageRef");

const stubs = {
  "solid-js": `import { createEffect, createSignal, onCleanup, untrack } from ${JSON.stringify(SOLID)};`,
  "../pictures": "const { awaitPicture, detectPictureMediaType, loadPicture, pictureInMemory, pictureOnDevice, picturesOnline } = globalThis.__spared;",
  "../sync": "const { link, read } = globalThis.__spared;",
  "../files/threadFile": "const { readKept, readStart, readWhole, readWholeBlob, nodeFor, extOf, PICTURE, MEDIA, safeMediaType, KEPT_PROBE } = globalThis.__spared;",
  "../md/imageRef": "const { SVG, SVG_MOST, blobUrl, dropUrl, fileUrl, pictureType } = globalThis.__spared;",
  "../deliverables/overlayStore": "const blobOfDataUrl = () => null;",
};

const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle(n = 20) {
  for (let i = 0; i < n; i++) {
    solid.flush();
    await tick();
  }
}
async function until(check, what, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    solid.flush();
    if (check()) return;
    if (Date.now() > end) throw new Error(`not in time: ${what}`);
    await tick();
  }
}

const ATT = (n) => `att_01ARZ3NDEKTSV4RRFFQ69G5FA${n}`;
const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const png = (n) => Uint8Array.from({ length: n }, (_, i) => PNG_HEAD[i] ?? i % 251);
const heic = (n) => Uint8Array.from({ length: n }, (_, i) => [0, 0, 0, 24, 102, 116, 121, 112, 104, 101, 105, 99][i] ?? 1);

/**
 * A client on a line as `say` puts it (`Status`), the mode on. Each file and kept file comes in one answer, held back while
 * `gate` names it; `live` holds every address made and not let go of.
 */
async function client(status = { line: "dialling" }) {
  const [link, setLink] = solid.createSignal(0, { ownedWrite: true });
  const [line, setLine] = solid.createSignal(status, { ownedWrite: true });
  const up = () => line().line === "open";
  const files = {};
  const kept = {};
  const calls = [];
  const live = new Map();
  const gates = new Map();
  let made = 0;
  const held = async (name) => void (gates.has(name) && (await gates.get(name).wait));
  const answer = async (name, how) => {
    calls.push([name, how]);
    if (!solid.untrack(up)) throw new Error("offline");
    await held(`${name}:${how}`);
  };
  const address = (blob, mime) => {
    const url = `blob:test-${++made}`;
    live.set(url, { blob, mime });
    return url;
  };
  globalThis.__spared = {
    link,
    picturesOnline: up,
    pictureInMemory: () => null,
    pictureOnDevice: async () => null,
    loadPicture: async () => null,
    awaitPicture: () => () => {},
    detectPictureMediaType: () => "image/jpeg",
    read: async (name, { attachment }) => {
      await answer(attachment, name);
      return { media_type: "image/jpeg", bytes_b64: Buffer.from(png(900)).toString("base64") };
    },
    readStart: async (_thread, path, { probe, most }) => {
      await answer(path, "start");
      const f = files[path];
      return { size: f.length, head: f.slice(0, probe), all: f.length <= most ? f : null };
    },
    readWhole: async (_thread, path) => (await answer(path, "whole"), { data: files[path] }),
    readWholeBlob: async (_thread, path) => (await answer(path, "whole"), { blob: new Blob([files[path]]), size: files[path].length }),
    readKept: async (_thread, id, opts = {}) => {
      const { bytes, mime } = kept[id];
      await answer(id, opts.probeLength ? "start" : "whole");
      const head = { mime, name: "", size: bytes.length };
      const first = opts.probeLength ?? 128 << 10;
      if (bytes.length > first && !opts.more(head)) return { ...head, blob: new Blob([bytes.slice(0, first)], { type: mime }), complete: false };
      return { ...head, blob: new Blob([bytes], { type: mime }), complete: true };
    },
    nodeFor: () => null,
    extOf: links.extOf,
    PICTURE: links.PICTURE,
    MEDIA: links.MEDIA,
    safeMediaType: links.safeMediaType,
    KEPT_PROBE: 64 << 10,
    SVG: "image/svg+xml",
    SVG_MOST: 4 << 20,
    blobUrl: address,
    fileUrl: (bytes, mime) => (mime === "image/svg+xml" ? `data:${mime};n=${bytes.length}` : address(bytes, mime)),
    dropUrl: (url) => void live.delete(url),
    pictureType: frames.pictureType,
  };
  const [media, low] = await loadMany(["asks/askMedia", "lowBandwidth"], stubs);
  low.lowBandwidthReadBy(() => {
    const s = line();
    const open = s.line === "open";
    return { offered: s.features?.includes("feat:low_bandwidth_mode") === true, known: !!s.features, waiting: open && !s.features, open, slow: true, mode: "on", rttMs: 918 };
  });
  media.flushAskMedia();
  const spares = low.decideLowBandwidth;
  const mount = (src, kind = "image") => {
    let m;
    const dispose = solid.createRoot((d) => {
      m = media.useAskMedia(() => "thr_test", () => src, () => kind, () => undefined, () => null, () => "high", spares());
      return d;
    });
    return { ...m, dispose };
  };
  const gate = (name) => {
    let go;
    gates.set(name, { wait: new Promise((r) => (go = r)) });
    return () => (gates.delete(name), go());
  };
  return { media, low, made: () => made, files, kept, calls, live, mount, gate, say: setLine, opened: () => setLink((n) => n + 1), of: (name) => calls.filter((c) => c[0] === name).map((c) => c[1]) };
}
const SAID = { line: "open", features: ["feat:low_bandwidth_mode"] };

test("nothing is decided before the hub has first said what it offers; what is drawn by then stays drawn", async () => {
  const L = await load("lowBandwidth");
  let r = { offered: false, known: false, waiting: false, open: false, slow: true, mode: "on", rttMs: null };
  L.lowBandwidthReadBy(() => r);
  const [early, drawn] = [L.decideLowBandwidth(), L.decideLowBandwidth()];
  assert.deepEqual([early(), drawn()], [false, false], "no line yet: only what the device keeps can be drawn");
  drawn.keep();
  r = { ...r, open: true, waiting: true };
  assert.deepEqual([early(), drawn()], [null, false], "open, and not said: nothing is read");
  r = { ...r, waiting: false, known: true, offered: true };
  assert.deepEqual([early(), drawn()], [true, false]);
  early.keep();
  assert.equal(early(), true, "one decided is never undone");
});

test("on a cold start, media an ask drew before the line opened is held once the hub has said so, and read no further", async () => {
  const c = await client();
  c.files["shots/pricing.png"] = png(3 << 20);
  c.files["shots/walkthrough.mp4"] = new Uint8Array(3 << 20);
  c.kept[ATT(1)] = { mime: "image/png", bytes: png(2 << 20) };
  const drawn = [c.mount("shots/pricing.png"), c.mount("shots/walkthrough.mp4", "video"), c.mount(`pill-att://${ATT(1)}`)];
  await until(() => drawn.every((m) => m.why() !== ""), "no line to read on");
  c.calls.length = 0;
  // The line opens, a moment before its welcome.
  c.say({ line: "open" });
  c.opened();
  await settle();
  assert.deepEqual(c.calls, [], "nothing is read before the hub has said what it offers");
  c.say(SAID);
  await until(() => drawn.every((m) => m.held.facts()?.size > 0), "held, with what is known of it");
  await settle();
  assert.deepEqual(c.calls.map((x) => x[1]), ["start", "start", "start"], "the first piece of each, and no more");
  assert.ok(drawn.every((m) => m.url() === null && m.why() === ""));
  for (const m of drawn) m.dispose();
});

test("on a cold start with a hub that does not offer the mode, the same media is read as ever", async () => {
  const c = await client();
  c.files["shots/pricing.png"] = png(3 << 20);
  const m = c.mount("shots/pricing.png");
  await until(() => m.why() !== "", "no line to read on");
  c.say({ line: "open", features: [] });
  c.opened();
  await until(() => m.url(), "drawn");
  assert.equal(m.held.facts(), null);
  assert.deepEqual(c.of("shots/pricing.png"), ["whole", "whole"], "once with no line, once on it");
  m.dispose();
});

test("a phone's photo asked for is the hub's picture of it alone: its own bytes are not begun again", async () => {
  const c = await client(SAID);
  c.kept[ATT(2)] = { mime: "image/heic", bytes: heic(2 << 20) };
  const m = c.mount(`pill-att://${ATT(2)}`);
  await until(() => m.held.facts()?.size > 0, "held");
  assert.equal(m.held.facts().heic, true);
  m.held.load();
  await until(() => m.url(), "drawn");
  assert.deepEqual(c.of(ATT(2)), ["start", "attachment.picture"]);
  m.dispose();
});

test("Cancel on a phone's photo asks for nothing more", async () => {
  const c = await client(SAID);
  c.kept[ATT(3)] = { mime: "image/heic", bytes: heic(2 << 20) };
  const start = c.gate(`${ATT(3)}:start`);
  const own = c.gate(`${ATT(3)}:whole`);
  const m = c.mount(`pill-att://${ATT(3)}`);
  await until(() => c.of(ATT(3)).length === 1, "its first bytes asked for");
  // Pressed before its first bytes said what it is: its own bytes are begun, and Cancel comes before they do.
  m.held.load();
  await until(() => c.of(ATT(3)).includes("whole"), "read as asked");
  m.held.cancel();
  await settle();
  own();
  start();
  await settle();
  assert.deepEqual(c.of(ATT(3)), ["start", "whole"], "the hub's picture of it is never asked for");
  assert.equal(c.live.size, 0);
  assert.equal(m.held.progress(), undefined);
  m.dispose();
});

test("a load stopped before its one answer came leaves no address and no bytes: a file, an SVG, a clip, a kept picture, a phone's photo", async () => {
  for (const how of ["cancel", "leave"]) {
    const c = await client(SAID);
    c.files["shots/pricing.png"] = png(900 << 10);
    c.files["shots/plan.svg"] = new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg">${" ".repeat(60 << 10)}</svg>`);
    c.kept[ATT(4)] = { mime: "image/png", bytes: png(100 << 10) };
    c.kept[ATT(5)] = { mime: "video/mp4", bytes: new Uint8Array(100 << 10) };
    c.kept[ATT(6)] = { mime: "image/heic", bytes: heic(2 << 20) };
    for (const [src, kind, name, read] of [
      ["shots/pricing.png", "image", "shots/pricing.png", "whole"],
      ["shots/plan.svg", "image", "shots/plan.svg", "whole"],
      [`pill-att://${ATT(4)}`, "image", ATT(4), "whole"],
      [`pill-att://${ATT(5)}`, "video", ATT(5), "whole"],
      [`pill-att://${ATT(6)}`, "image", ATT(6), "attachment.picture"],
    ]) {
      const what = `${how}: ${src}`;
      const m = c.mount(src, kind);
      await until(() => m.held.facts()?.size > 0, `held, ${what}`);
      const go = c.gate(`${name}:${read}`);
      m.held.load();
      await until(() => c.of(name).includes(read), `asked for, ${what}`);
      if (how === "cancel") m.held.cancel();
      else (m.dispose(), c.low.stopAskedLoads());
      await settle();
      go();
      await settle();
      c.media.flushAskMedia();
      assert.deepEqual([...c.live.keys()], [], what);
      assert.equal(c.media.heldUrls(), 0, what);
      for (let n = 1; n <= c.made(); n++) assert.equal(c.media.askMediaBytes(`blob:test-${n}`), null, `${what}: its bytes`);
      // Asked for again, it is read and drawn.
      if (how === "cancel") {
        m.held.load();
        await until(() => m.url(), `drawn, ${what}`);
        m.dispose();
        c.media.flushAskMedia();
        assert.equal(c.live.size, 0, `let go, ${what}`);
      }
    }
  }
});

test("Settings' search says nothing of the mode where the hub does not offer it", () => {
  const src = readFileSync(new URL("../src/settings/Devices.tsx", import.meta.url), "utf8");
  assert.match(src, /const lowBandwidthOffered = \(\): boolean => hasFeature\("low_bandwidth_mode"\);/);
  const [fn] = /export function devicesIndex\(\)[\s\S]*?\n\}/.exec(src);
  const js = ts.transpileModule(fn.replace("export ", ""), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const finds = (on) => new Function("activityKept", "lowBandwidthOffered", "deviceNames", `${js}; return devicesIndex();`)(() => false, () => on, () => []);
  const words = (on) => finds(on).map((f) => `${f.name} ${f.words}`).join("\n");
  assert.doesNotMatch(words(false), /bandwidth|slow|\bdata\b/);
  assert.match(finds(true).find((f) => f.name === "Connections").words, / low bandwidth slow data$/);
});
