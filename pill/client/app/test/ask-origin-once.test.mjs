// The line under an ask's title where the thread is called what its role is (`PR review in PR review`): the name once, as
// the link. The real `AskOrigin`, rendered on the server through the app's own Vite and Solid in each language, with the
// route, the hub's rows and the Views stood in for. No browser and no hub.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SYNC_ALIAS } from "./sync-alias.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const APP = resolve(here, "..");
const SRC = resolve(APP, "src");
const J = JSON.stringify;

const STUBS = {
  sync: `export const warm = () => {};`,
  route: `export const go = () => {}, openThread = () => {}, hashOf = (p) => "#/" + p.screen.kind + "/" + p.screen.id;`,
  ui: `
    export const Ic = () => null;
    export const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));
    export const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");`,
  "views/data": `export const useViews = () => () => [], viewPlace = () => null;`,
  "asks/focusQueue": `export const fromChannel = () => false;`,
  // The language with no page, as `ts.mjs` has it: the words and what stands between them follow the one `localeReadBy` sets.
  "i18n/store": `export { localeNow as activeLocale } from ${J(join(SRC, "i18n/current.ts"))};`,
};
const stubs = {
  name: "ask-origin-stubs",
  enforce: "pre",
  async resolveId(source, importer, options) {
    if (!importer || !source.startsWith(".")) return null;
    const path = (await this.resolve(source, importer, { ...options, skipSelf: true }))?.id?.split("?")[0];
    if (!path?.startsWith(`${SRC}/`)) return null;
    const key = path.slice(SRC.length + 1).replace(/\.tsx?$/, "");
    return STUBS[key] === undefined ? null : `\0aso:${key}`;
  },
  load: (id) => (id.startsWith("\0aso:") ? STUBS[id.slice(5)] : null),
};

let src;
let out;
let app;
before(async () => {
  const { build } = await import("vite");
  const solid = (await import("@solidjs/vite-plugin")).default;
  src = mkdtempSync(join(here, ".aso-ssr-src-"));
  out = mkdtempSync(join(APP, "node_modules", ".aso-ssr-"));
  writeFileSync(
    join(src, "entry.tsx"),
    `import { renderToString } from "@solidjs/web";
import { AskOrigin } from ${J(join(SRC, "asks/AskOrigin.tsx"))};
export { localeReadBy } from ${J(join(SRC, "i18n/current.ts"))};
export { loadCatalog } from ${J(join(SRC, "i18n/catalogs.ts"))};
export const origin = (props: any) => renderToString(() => <AskOrigin {...props} />, { manifest: {} as any });
`,
  );
  await build({
    configFile: false,
    root: src,
    logLevel: "warn",
    plugins: [stubs, solid()],
    resolve: { alias: SYNC_ALIAS },
    ssr: { noExternal: [/^@ui-sdk\//] },
    build: { ssr: join(src, "entry.tsx"), outDir: out, emptyOutDir: true, target: "node22", sourcemap: false },
  });
  writeFileSync(join(out, "package.json"), '{"type":"module"}\n');
  const entry = ["entry.mjs", "entry.js"].map((f) => join(out, f)).find((f) => existsSync(f));
  assert.ok(entry, "the server bundle was written");
  app = await import(pathToFileURL(entry).href);
  await Promise.all(["zh-CN", "zh-TW"].map(app.loadCatalog));
});
after(() => {
  for (const dir of [out, src]) if (dir) rmSync(dir, { recursive: true, force: true });
});

/** The line in each language: its words, and the words of its links. */
function drawn({ role, thread, item, inThread }) {
  const props = {
    ask: { thread: "thr_1", project: "prj_1", title: "Merge it?", item: item && "itm_1" },
    thread: { id: "thr_1", project: "prj_1", title: thread },
    role: role && { name: role },
    item: item && { id: "itm_1", project: "prj_1", outcome: "out_1", title: item },
    inThread,
  };
  return ["en", "zh-CN", "zh-TW"].map((locale) => {
    app.localeReadBy(() => locale);
    try {
      const html = app.origin(props).replace(/<!--.*?-->/gs, "");
      const words = (s) => s.replace(/<[^>]*>/g, "").trim();
      return { said: words(html), links: [...html.matchAll(/<a\b[^>]*>(.*?)<\/a>/gs)].map((m) => words(m[1])) };
    } finally {
      app.localeReadBy(() => "en");
    }
  });
}
const said = (f) => drawn(f).map((d) => d.said);

test("one name for who asked and its thread: said once, and it opens the thread", () => {
  for (const [role, thread] of [["PR 审查", "PR 审查"], ["PR review", "PR Review"], ["pr review", " PR review "]]) {
    for (const line of drawn({ role, thread })) assert.deepEqual(line, { said: thread.trim(), links: [thread.trim()] }, `${role} / ${thread}`);
  }
  // Hive, in a thread of that name with no role.
  for (const line of drawn({ thread: "Hive" })) assert.deepEqual(line, { said: "Hive", links: ["Hive"] });
});

test("the task it is about still follows, as a link of its own", () => {
  const lines = drawn({ role: "PR 审查", thread: "PR 审查", item: "Release notes" });
  assert.deepEqual(lines.map((l) => l.said), ["PR 审查, about Release notes", "PR 审查，关于 Release notes", "PR 审查，關於 Release notes"]);
  for (const l of lines) assert.deepEqual(l.links, ["PR 审查", "Release notes"]);
});

test("two names are both said, and inside its own thread who asked is", () => {
  assert.deepEqual(said({ role: "Reviewer", thread: "PR 88" }), ["Reviewer in PR 88", "Reviewer 来自 PR 88", "Reviewer 來自 PR 88"]);
  assert.deepEqual(said({ role: "审查", thread: "审查发布" }), ["审查 in 审查发布", "审查来自审查发布", "审查來自审查发布"]);
  assert.deepEqual(drawn({ role: "PR review", thread: "PR review", inThread: true }).map((l) => [l.said, l.links]), Array(3).fill(["PR review", []]));
});
