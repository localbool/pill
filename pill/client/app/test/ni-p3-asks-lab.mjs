// The NI-P3 asks lab: the real components of Inbox's typed pre-flight parts (`asks/OutwardDraftPart.tsx`,
// `asks/PreflightApprovalPart.tsx`, `asks/SecretLeasePart.tsx`), drawn through Vite with the app's own stylesheets,
// inside the markup of an ask's page in Inbox and of its card in a thread. Only the hub's line (`sync.ts`), the model
// and the picture store are stood in; every export of `sync.ts` the parts import is answered from `globalThis.__nip`
// (the `@pill/sync` package itself is the real one): `{ rows: { kind: { id: row } }, list: { kind: [rows] }, output:
// { command: answer }, reply: { command: { field: value } }, refuse: { command: reason }, sent: [] }`, where `reply` is
// what the hub's answer carries beside its output (an edit's `rev`). Read by the screenshot sheet
// (test/ni-p3-asks-shots.mjs) and by the driven test (test/ni-p3-asks-drive.test.mjs).
// Runs with no hub and no machine, so every state the parts draw is reached at once.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import solid from "@solidjs/vite-plugin";
import { SYNC_ALIAS } from "./sync-alias.mjs";

export const APP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const SRC = resolve(APP, "src");

/** The names a module exports, read from its source: functions, consts, classes and `export { a, b as c }`. */
function exportsOf(rel) {
  const text = readFileSync(resolve(SRC, rel), "utf8");
  const names = new Set([...text.matchAll(/^export (?:async function|function|const|let|class) ([A-Za-z0-9_$]+)/gm)].map((m) => m[1]));
  for (const m of text.matchAll(/^export \{([^}]*)\};?/gm)) for (const part of m[1].split(",")) {
    const name = part.trim().split(/\s+as\s+/).pop();
    if (name && !/^type\s/.test(part.trim())) names.add(name);
  }
  return [...names];
}

// What answers in place of the hub: every export of `sync.ts`, those the screens read answered from the lab's world.
const SYNC_KNOWN = `
  const w = () => globalThis.__nip;
  const answer = (name, args) => { w().sent.push([name, args]); if (w().hold?.includes(name)) return { answer: new Promise(() => {}) }; const r = w().refuse?.[name]; return { answer: Promise.resolve(r ? { ok: false, reason: r } : { ok: true, ...(w().reply?.[name] ?? {}), output: w().output?.[name] ?? {} }) }; };
  const known = {
    send: answer,
    read: () => Promise.reject(new Error("no hub")),
    asked: () => Promise.reject(new Error("no hub")),
    status: () => ({ member: "mem_lab", line: "open", features: "features" in w() ? w().features : ["feat:vault_lease"] }),
    link: () => 1,
    lineReady: () => true,
    useHealth: () => () => w().health ?? null,
    useRow: (kind, key) => () => { const k = key(); return k ? (w().rows[kind]?.[k] ?? null) : null; },
    useRows: (kind) => () => w().list[kind] ?? [],
    useRowsOf: (kind) => () => w().list[kind] ?? [],
    useRowsLoaded: (kind) => ({ rows: () => w().list[kind] ?? [], loaded: () => true }),
    useList: () => () => [],
    useListLoaded: () => ({ rows: () => [], loaded: () => true }),
    usePage: () => ({ rows: () => [], loaded: () => true, more: () => false, next: () => {} }),
    useThread: () => () => null,
    the: () => ({ row: (kind, id) => w().rows[kind]?.[id], send: answer, rows: () => [] }),
    hubConfig: () => null,
  };
  const quiet = () => () => undefined;
`;
function syncStub() {
  const lines = [SYNC_KNOWN];
  for (const name of exportsOf("sync.ts")) lines.push(`export const ${name} = known.${name} ?? quiet;`);
  return lines.join("\n");
}

/** A stand-in for `src/<rel>`: every name it exports, those in `known` (a JS object literal) answered, the rest quiet. */
function stubOf(rel, known) {
  const lines = [`const known = ${known};`, "const quiet = () => () => undefined;"];
  for (const name of exportsOf(rel)) lines.push(`export const ${name} = known.${name} ?? quiet;`);
  return lines.join("\n");
}

const STUBS = {
  sync: syncStub,
  model: () =>
    stubOf(
      "model.ts",
      `{
    asksMember: (a) => !a.for_hive && !a.held,
    makeModel: () => ({}),
    pastClaimsOf: () => [],
    pastCountOf: () => 0,
    ModelContext: {},
    useModel: () => ({ projects: () => globalThis.__nip.list.project ?? [], asks: () => [], places: () => [], roles: () => [], workspace: () => ({ local_node: "" }) }),
  }`,
    ),
  // The device's picture store (IndexedDB), read by \`ui.tsx\`'s pictures: none here.
  pictures: () =>
    stubOf(
      "pictures.ts",
      `{
    usePicture: () => () => null,
    isPictureSrc: () => false,
    loadPicture: () => Promise.resolve(null),
    awaitPicture: () => () => {},
    pictureInMemory: () => null,
    picturesOnline: () => true,
    warmPicture: () => {},
    seedPicture: () => {},
    picturesIdle: () => Promise.resolve(),
    detectPictureMediaType: () => null,
    PICTURE_ACCEPT: "image/png",
  }`,
    ),
};

/** Every stylesheet the app loads, in its own order (`src/main.tsx`), then those of the ask's page and the part. */
function appCss() {
  const main = readFileSync(resolve(SRC, "main.tsx"), "utf8");
  const sheets = [...main.matchAll(/^import\s+"(\.\/[^"]+\.css)";/gm)].map((m) => resolve(SRC, m[1]));
  const late = ["design/thread-unified.css", "asks/ask-view.css", "asks/ask-origin.css", "design/asks-focus.css", "design/connect-part.css", "design/ni-p3-asks.css"].map((p) => resolve(SRC, p));
  const last = sheets.filter((p) => p.endsWith("no-focus-outline.css"));
  const all = [...new Set([...sheets.filter((p) => !last.includes(p)), ...late, ...last])];
  return all.map((p) => `import ${JSON.stringify(p)};`).join("\n");
}

function labStubs() {
  return {
    name: "nip-lab-stubs",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (source === "virtual:nip-lab-css") return "\0nip:css";
      if (!importer || !source.startsWith(".")) return null;
      const r = await this.resolve(source, importer, { ...options, skipSelf: true });
      const path = r?.id?.split("?")[0];
      if (!path?.startsWith(SRC + "/")) return null;
      const key = path.slice(SRC.length + 1).replace(/\.(tsx?|jsx?)$/, "");
      return STUBS[key] !== undefined ? `\0nip:${key}` : null;
    },
    load(id) {
      if (!id.startsWith("\0nip:")) return null;
      const key = id.slice(5);
      if (key === "css") return appCss();
      return STUBS[key]();
    },
  };
}

/** The lab's Vite server, served on `port` for a browser. */
export async function labServer({ port = 0 } = {}) {
  return createServer({
    configFile: false,
    root: APP,
    logLevel: "error",
    appType: "spa",
    server: { port, strictPort: !!port, host: "127.0.0.1", hmr: false, fs: { allow: [resolve(APP, "../..")] } },
    resolve: { alias: SYNC_ALIAS },
    plugins: [labStubs(), solid()],
    css: { postcss: { plugins: [] } },
  });
}
