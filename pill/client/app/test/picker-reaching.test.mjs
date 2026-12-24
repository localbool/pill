// `#12889` N-1, drawn: the real `useTargets` (settings/PlaceTargetPicker.tsx) and the real `<Picker>`
// (thread/Picker.tsx), built by Vite into a page of their own and run in a headless Chrome, with the hub (`read`),
// the device's rows and the model stood in for. `useTargets` never shows one work's answer (its targets, its
// `reaching`) for another's, not even within the flush that moves to it, keeps its answer while it reads the same
// work again, and reads again when a compartment is sealed or a project moves between compartments. The picker
// offers the models the device's own reach serves while it is whole, and those the hub's `reaching` serves while the
// device's is incomplete (a parent not come yet, removed, or past what it watches); a hub that says none leaves the
// device's. CHROME=… node --test test/picker-reaching.test.mjs

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SYNC_ALIAS } from "./sync-alias.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const APP = resolve(here, "..");
const SRC = resolve(APP, "src");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// What stands in for each module, by its path under `src/`: the hub, the device's rows, the model, and the parts of
// the picker that read accounts and harnesses. Each stand-in keeps a handle (`ctl`) the page drives.
const STUBS = {
  sync: `
    import { createSignal } from "solid-js";
    const [link] = createSignal(0);
    export { link };
    let answer = () => ({ groups: [] });
    const rows = new Map();
    const rowsOf = (kind) => (rows.has(kind) ? rows : rows.set(kind, createSignal([]))).get(kind);
    export const ctl = { reads: [], answer: (f) => (answer = f), setRows: (kind, r) => rowsOf(kind)[1](() => r) };
    export const read = (name, args) => (ctl.reads.push([name, args]), Promise.resolve(answer(name, args)));
    export const useHealth = () => () => null;
    export const useRows = (kind) => rowsOf(kind)[0];
    export const useRow = () => () => null;
    export const status = () => null;
    export const the = () => ({ row: () => undefined, setMemberUiPrefs: () => {} });`,
  model: `
    import { createSignal } from "solid-js";
    const [projects, setProjects] = createSignal([]);
    const [models, setModels] = createSignal([]);
    export const ctlM = { setProjects: (p) => setProjects(() => p), setModels: (m) => setModels(() => m) };
    const M = { projects, models, places: () => [], workspace: () => ({}) };
    export const useModel = () => M;`,
  route: `export const phone = () => false; export const place = () => ""; export const stepInFlight = () => false;`,
  ui: `
    export const Ic = () => null;
    export const Pg = () => null;
    export const markOf = () => null;
    export const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));
    export const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");`,
  Select: `export const Select = () => null;`,
  "thread/ExecBadge": `export const useExecEnv = () => ({ nodes: () => [], workspace: () => ({}), offline: () => false }); export const AgentManagedPill = () => null;`,
  // The pickers' shared reads (`usePickerData`), with the real catalogue (`makeCatalogue`) worked out over them, once.
  "thread/pickerData": `
    import { createRoot, createSignal } from "solid-js";
    import { makeCatalogue } from ${J(join(SRC, "thread/pickRows.ts"))};
    const [accounts, setAccounts] = createSignal([]);
    export const ctlD = { setAccounts: (a) => setAccounts(() => a) };
    let data;
    export const usePickerData = (m) =>
      (data ??= createRoot(() => {
        const added = () => ["claude-code"];
        const authOf = () => ({ mode: "none" });
        const pillRouter = () => null;
        const cat = makeCatalogue({ models: m.models, added, accounts, authOf, pillRouter });
        const favs = { has: () => false, toggle: () => {} };
        return { accounts, added, iconOf: () => null, authOf, pillRouter, running: () => [], placing: () => {}, baseRows: cat.rows, index: cat.index, builds: cat.builds, favs };
      }));`,
  // Whether a model is served, and by which account, as the app reads it; each model one row under the one harness,
  // faced as `faceRows` faces it for the catalogue (`pickRows.ts`, `kitRows`).
  "thread/modelHarnesses": `
    export { serves, isOn, modelState, splitKey, pickedRow, findRows, effortHarness } from ${J(join(SRC, "thread/modelHarnesses.ts"))};
    export const pickerRows = (models, added) => models.map((model) => ({ harness: added[0], model }));
    export const faceRows = (rows) => rows.map(({ harness, model }) => ({ key: harness + "\\u0001" + model.name, harness, model, name: model.name, lower: model.name.toLowerCase(), face: { name: "Claude Code", provider: null }, state: "" }));`,
};

function stubs() {
  return {
    name: "picker-reaching-stubs",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!importer || !source.startsWith(".")) return null;
      const r = await this.resolve(source, importer, { ...options, skipSelf: true });
      const path = r?.id?.split("?")[0];
      if (!path?.startsWith(SRC + "/")) return null;
      const key = path.slice(SRC.length + 1).replace(/\.(tsx?|jsx?)$/, "");
      return STUBS[key] !== undefined ? `\0prs:${key}` : null;
    },
    load(id) {
      return id.startsWith("\0prs:") ? STUBS[id.slice(5)] : null;
    },
  };
}

// The page: the real hook and the real picker, and what the test runs in it.
const ENTRY = `
import { createEffect, createRoot, createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { reachingWork } from "@pill/sync";
import { useTargets } from "../src/settings/PlaceTargetPicker";
import { Picker } from "../src/thread/Picker";
import { ctl } from "../src/sync";
import { ctlM } from "../src/model";
import { ctlD } from "../src/thread/pickerData";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const side = (project, compartment, sealed, root) => ({ project, compartment, sealed, root, line: null });
const work = (s) => ({ own: s, root: s, between: [] });
const SETTLE = 120;

window.__targets = async () => {
  const out = {};
  ctl.reads.length = 0;
  // Each thread's answer names it as its root, so an answer shown for the wrong work is seen at once.
  ctl.answer((name, args) => ({ groups: [], reaching: work(side(null, null, false, args.thread)) }));
  let t;
  let setScope;
  // Whatever reads the targets with the scope, in the very flush that moves the scope: the pairs it ever saw.
  const pairs = [];
  const dispose = createRoot((d) => {
    const [scope, set] = createSignal({ thread: "thr_a" });
    setScope = set;
    t = useTargets(scope);
    createEffect(() => [scope().thread, t()?.reaching?.own.root ?? null], (pair) => void pairs.push(pair));
    return d;
  });
  flush();
  out.before = t();
  await sleep(SETTLE);
  out.a = t()?.reaching?.own.root ?? null;
  out.readsA = ctl.reads.length;
  // (a) Another thread: nothing of the first one's, from the flush that moves to it, before its own read starts.
  setScope({ thread: "thr_b" });
  flush();
  out.atSwitch = t();
  out.readsAtSwitch = ctl.reads.length;
  await sleep(SETTLE);
  out.b = t()?.reaching?.own.root ?? null;
  out.readsB = ctl.reads.length;
  out.lastScope = ctl.reads.at(-1)?.[1] ?? null;
  // (b) The same thread read again (a node came): its answer kept while the read goes, then the new one.
  const held = t();
  ctl.setRows("node", [{ id: "nod_1", name: "Mac", state: "running" }]);
  flush();
  out.keptAtRefresh = t() === held;
  await sleep(10);
  out.keptMidRefresh = t() === held;
  await sleep(SETTLE);
  out.readsRefresh = ctl.reads.length;
  out.refreshScope = ctl.reads.at(-1)?.[1] ?? null;
  out.afterRefresh = t()?.reaching?.own.root ?? null;
  // (c) A compartment sealed, then unsealed, then renamed (nothing a reach reads); a project moved into one, then out.
  const step = async (what, change) => {
    const n = ctl.reads.length;
    change();
    flush();
    await sleep(SETTLE);
    out[what] = ctl.reads.length - n;
  };
  await step("compartmentAdded", () => ctl.setRows("compartment", [{ id: "cmp_x", sealed: false, name: "Vault" }]));
  await step("sealed", () => ctl.setRows("compartment", [{ id: "cmp_x", sealed: true, name: "Vault" }]));
  await step("unsealed", () => ctl.setRows("compartment", [{ id: "cmp_x", sealed: false, name: "Vault" }]));
  await step("renamed", () => ctl.setRows("compartment", [{ id: "cmp_x", sealed: false, name: "Vault 2" }]));
  await step("projectAdded", () => ctlM.setProjects([{ id: "prj_1", name: "Launch", compartment: null }]));
  await step("movedIn", () => ctlM.setProjects([{ id: "prj_1", name: "Launch", compartment: "cmp_x" }]));
  await step("movedOut", () => ctlM.setProjects([{ id: "prj_1", name: "Launch", compartment: null }]));
  await step("projectRenamed", () => ctlM.setProjects([{ id: "prj_1", name: "Launch 2", compartment: null }]));
  out.pairs = pairs;
  dispose();
  ctl.setRows("node", []);
  ctl.setRows("compartment", []);
  ctlM.setProjects([]);
  return out;
};

// The picker, drawn: the device's reach (Home work, open) and the hub's (sealed V), each read while it is the one.
const SEALED = side("prj_vault", "cmp_sealed", true, "thr_swept");
window.__picker = async () => {
  ctlM.setModels([{ name: "Open model" }, { name: "Vault model" }, { name: "Free model" }]);
  ctlD.setAccounts([
    { id: "acc_open", name: "Open key", state: "on", models: { "Open model": "" } },
    { id: "acc_vault", name: "Vault key", state: "on", models: { "Vault model": "" }, reach: { projects: { kind: "compartments", compartments: ["cmp_sealed"] }, threads: { kind: "none" } } },
  ]);
  // The hub tells the handoff's reach through its swept parent; an older hub says none.
  ctl.answer((name, args) => (args.thread === "thr_hand" ? { groups: [], reaching: work(SEALED) } : { groups: [] }));
  ctl.reads.length = 0;
  const local = reachingWork(null, { project: () => undefined, compartment: () => undefined });
  const offered = () => [...document.querySelectorAll(".u-mp .u-mp-row .u-mp-n")].map((e) => e.textContent);
  const open = async () => {
    document.querySelector(".u-mp-chip").click();
    for (let i = 0; i < 100 && !offered().length; i++) await sleep(20);
  };
  // Shut, and gone: Escape where the focus is, else a press on the chip again.
  const close = async () => {
    for (let i = 0; i < 3 && document.querySelector(".u-mp"); i++) {
      (document.activeElement ?? document).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await sleep(50);
    }
    if (document.querySelector(".u-mp")) document.querySelector(".u-mp-chip").click();
    for (let i = 0; i < 100 && document.querySelector(".u-mp"); i++) await sleep(20);
    if (document.querySelector(".u-mp")) throw new Error("the picker did not close");
  };
  const out = {};
  for (const thread of ["thr_hand", "thr_old"]) {
    const root = document.body.appendChild(document.createElement("div"));
    const [incomplete, setIncomplete] = createSignal(false);
    const stop = render(() => <Picker value={{ model: null, harness: null, effort: null, place: null }} onChange={() => {}} reaching={local} reachingIncomplete={incomplete()} where={{ project: null, thread }} />, root);
    flush();
    await sleep(SETTLE);
    await open();
    // The kit's picker keeps the rows it opened on (a row never moves under the pointer): each reach is read as the
    // picker opens again under it.
    const seen = { whole: offered() };
    await close();
    setIncomplete(true);
    flush();
    await sleep(30);
    await open();
    seen.incomplete = offered();
    await close();
    setIncomplete(false);
    flush();
    await sleep(30);
    await open();
    seen.wholeAgain = offered();
    out[thread] = seen;
    await close();
    stop();
    root.remove();
  }
  // No device reach at all (\`reaching\` left out) while its copy is incomplete: the hub's still filters the models
  // offered (\`reaching()\`, not the prop, says whether the picker offers the whole catalogue).
  for (const thread of ["thr_hand", "thr_old"]) {
    const root = document.body.appendChild(document.createElement("div"));
    const stop = render(() => <Picker value={{ model: null, harness: null, effort: null, place: null }} onChange={() => {}} reachingIncomplete={true} where={{ project: null, thread }} />, root);
    flush();
    await sleep(SETTLE);
    await open();
    out[thread + ":noLocal"] = offered();
    await close();
    stop();
    root.remove();
  }
  out.reads = ctl.reads.map(([name, args]) => [name, args.thread ?? null]);
  return out;
};
window.__ready = true;
`;

let server;
let chrome;
let out;
before(async () => {
  out = mkdtempSync(join(tmpdir(), "pill-picker-reaching-"));
  const dir = mkdtempSync(join(APP, ".picker-reaching-"));
  try {
    writeFileSync(join(dir, "index.html"), `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>picker reaching</title></head><body><script type="module" src="./entry.tsx"></script></body></html>`);
    const src = relative(dir, SRC).split("\\").join("/");
    writeFileSync(join(dir, "entry.tsx"), ENTRY.replaceAll('"../src/', `"${src}/`));
    const { build } = await import("vite");
    const solid = (await import("@solidjs/vite-plugin")).default;
    await build({
      root: dir,
      configFile: false,
      logLevel: "warn",
      plugins: [stubs(), solid()],
      define: { __PILL_APP_VERSION__: J("") },
      resolve: { alias: SYNC_ALIAS },
      worker: { format: "es" },
      build: { outDir: out, emptyOutDir: true, target: "es2022", sourcemap: false, minify: false },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  server = await serve(out);
  chrome = await openChrome(`http://127.0.0.1:${server.address().port}/`);
  await chrome.until("window.__ready === true", 20_000);
});
after(async () => {
  await chrome?.close();
  server?.close();
  if (out) rmSync(out, { recursive: true, force: true });
});

test("useTargets never shows one work's answer for another's, keeps its own while reading again, and reads again when a wall moves", async () => {
  const t = await chrome.run("window.__targets()");
  assert.equal(t.before, null, "null until the first answer");
  assert.deepEqual([t.a, t.readsA], ["thr_a", 1]);
  // (a) Moved to another thread: nothing, from that very flush, while its read waits out the 40 ms.
  assert.equal(t.atSwitch, null, "the first thread's answer is never shown for the second");
  assert.equal(t.readsAtSwitch, 1, "its own read not started yet");
  assert.deepEqual([t.b, t.readsB, t.lastScope], ["thr_b", 2, { thread: "thr_b" }]);
  for (const [thread, root] of t.pairs) assert.ok(root === null || root === thread, `a thread paired with another's answer: ${J(t.pairs)}`);
  assert.ok(t.pairs.some(([thread, root]) => thread === "thr_b" && root === null), `the switch seen with nothing: ${J(t.pairs)}`);
  // (b) The same thread read again: its answer stays while the read goes.
  assert.equal(t.keptAtRefresh, true, "kept in the flush that asks again");
  assert.equal(t.keptMidRefresh, true, "kept while the read waits");
  assert.deepEqual([t.readsRefresh, t.refreshScope, t.afterRefresh], [3, { thread: "thr_b" }, "thr_b"]);
  // (c) A wall that moves reads again; a name that changes does not.
  assert.equal(t.compartmentAdded, 1);
  assert.equal(t.sealed, 1, "a compartment sealed: read again");
  assert.equal(t.unsealed, 1, "and unsealed");
  assert.equal(t.renamed, 0, "a compartment renamed: nothing to read");
  assert.equal(t.projectAdded, 1);
  assert.equal(t.movedIn, 1, "a project moved into a compartment: read again");
  assert.equal(t.movedOut, 1, "and out of it");
  assert.equal(t.projectRenamed, 0, "a project renamed: nothing to read");
});

test("the picker offers what the device's reach serves while it is whole, and what the hub's serves while it is not", async () => {
  const p = await chrome.run("window.__picker()");
  // The device reads Home work (open): the open account's model, and the one no account serves.
  assert.deepEqual(p.thr_hand.whole, ["Open model", "Free model"]);
  // Incomplete (a swept parent): the hub's sealed V, so only what names V, and the one no account serves.
  assert.deepEqual(p.thr_hand.incomplete, ["Vault model", "Free model"], "the hub's reaching wins while the device's is incomplete");
  assert.deepEqual(p.thr_hand.wholeAgain, ["Open model", "Free model"], "the device's again once whole");
  // An older hub says no reaching: the device's own, whole or not.
  assert.deepEqual(p.thr_old.whole, ["Open model", "Free model"]);
  assert.deepEqual(p.thr_old.incomplete, ["Open model", "Free model"], "no hub reaching: the device's");
  // No device reach given at all, incomplete: the hub's sealed V still filters (not the whole catalogue).
  assert.deepEqual(p["thr_hand:noLocal"], ["Vault model", "Free model"], "the hub's reaching filters even with no reaching prop");
  // Neither says a reach: every model is offered.
  assert.deepEqual(p["thr_old:noLocal"], ["Open model", "Vault model", "Free model"], "no reach anywhere: the whole catalogue");
  assert.ok(p.reads.some(([name, thread]) => name === "places.targets" && thread === "thr_hand"), J(p.reads));
});

// ------------------------------------------------------------------------------------------------ the page

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json" };
function serve(root) {
  const s = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const file = join(root, path === "/" ? "index.html" : path);
    if (!file.startsWith(root)) return res.writeHead(403).end();
    try {
      const body = await readFile(file);
      res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((r) => s.listen(0, "127.0.0.1", () => r(s)));
}

/** A headless Chrome on the page, spoken to over its debugging protocol: run, until and close. */
async function openChrome(url) {
  const bin = process.env.CHROME;
  if (!bin) throw new Error("CHROME is not set: the path to a headless Chrome");
  const profile = await mkdtemp(join(tmpdir(), "pill-chrome-"));
  const browser = spawn(bin, ["--headless", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--window-size=1440,900", ...(process.env.PILL_CHROME_SANDBOX === "1" ? [] : ["--no-sandbox"]), "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const close = async () => {
    browser.kill("SIGKILL");
    await sleep(200);
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  };
  try {
    const wsUrl = await new Promise((res, rej) => {
      let text = "";
      browser.stderr.on("data", (d) => {
        text += d;
        const m = text.match(/DevTools listening on (ws:\/\/\S+)/);
        if (m) res(m[1]);
      });
      browser.on("exit", (c) => rej(new Error(`the browser stopped (${c}): ${text.slice(-2000)}`)));
    });
    const ws = new WebSocket(wsUrl);
    await new Promise((r) => (ws.onopen = r));
    let n = 0;
    const waiting = new Map();
    const said = [];
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.method === "Runtime.exceptionThrown") said.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text ?? "exception");
      if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") said.push((m.params.args ?? []).map((a) => a.value ?? a.description ?? "").join(" "));
      const w = waiting.get(m.id);
      if (!w) return;
      waiting.delete(m.id);
      m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result);
    };
    const send = (method, params = {}, sessionId) =>
      new Promise((res, rej) => {
        const id = ++n;
        waiting.set(id, { resolve: res, reject: rej });
        ws.send(J({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      });
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    await send("Runtime.enable", {}, sessionId);
    await send("Page.enable", {}, sessionId);
    await send("Page.navigate", { url }, sessionId);
    const run = async (expression) => {
      const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (r.exceptionDetails) throw new Error(`${J(r.exceptionDetails).slice(0, 1500)}\nthe page said: ${said.join("\n")}`);
      return r.result.value;
    };
    const until = async (expression, ms = 10_000) => {
      const end = Date.now() + ms;
      for (;;) {
        const v = await run(expression).catch(() => null);
        if (v) return v;
        if (Date.now() > end) throw new Error(`not in time: ${expression}\nthe page said: ${said.join("\n")}`);
        await sleep(50);
      }
    };
    return {
      run,
      until,
      close: async () => {
        try {
          ws.close();
        } catch {}
        await close();
      },
    };
  } catch (e) {
    await close();
    throw e;
  }
}
