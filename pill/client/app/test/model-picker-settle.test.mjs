// The one change of rows under an open model picker (`openRows`: the hub's first welcome), in a real browser: the real
// `<ModelPicker>` built by Vite into a page of its own, the hub, the frame and the pictures stood in for, its rows and
// whether they have settled driven by the test. The focus stays where a person put it, and the keys go on from there:
//  - on the strip, by keys or a press, though the harnesses come back in another order: the very same button;
//  - on the dock's harness switch: the very same button;
//  - on a harness that has no row left (on the strip, in the dock), or on a dock that goes: the strip's lit button, and
//    on a phone's sheet never the search, which would bring its keys up.
// And once a person has done anything in it, the view they are on holds, and the box is that view's height: a star
// turned on with no model chosen does not send them to Favourites. A harness picked on the strip that goes gives way to
// the chosen model's. A box grown by a search does not shrink.
// The rows' own focus, against a real hub: multi-source-live.test.mjs.
// CHROME=… node --test test/model-picker-settle.test.mjs

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "./playwright-launch.mjs";
import { SYNC_ALIAS } from "./sync-alias.mjs";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = resolve(APP, "src");
const J = JSON.stringify;

// What stands in for each module, by its path under `src/`.
const STUBS = {
  sync: `
    export const hubSaidFeatures = () => true;
    export const useRow = () => () => null;
    export const status = () => null;
    export const the = () => ({ row: () => undefined, setMemberUiPrefs: () => {} });`,
  route: `export const phone = () => location.search === "?phone"; export const place = () => ""; export const stepInFlight = () => false;`,
  ui: `export const Ic = () => null; export const Pg = () => null; export const markOf = () => null;`,
};
const stubs = {
  name: "model-picker-settle-stubs",
  enforce: "pre",
  async resolveId(source, importer, options) {
    if (!importer || !source.startsWith(".")) return null;
    const path = (await this.resolve(source, importer, { ...options, skipSelf: true }))?.id?.split("?")[0];
    if (!path?.startsWith(SRC + "/")) return null;
    const key = path.slice(SRC.length + 1).replace(/\.(tsx?|jsx?)$/, "");
    return STUBS[key] !== undefined ? `\0mps:${key}` : null;
  },
  load: (id) => (id.startsWith("\0mps:") ? STUBS[id.slice(5)] : null),
};

const ENTRY = `
import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import "../src/design/unified.css";
import { ModelPicker } from "../src/kit/ModelPicker";
import "../src/kit/model-picker.css";

// The frame, as kit/frame.ts writes it: with the tokens above, what gives every control its size.
document.documentElement.dataset.uAt = location.search === "?phone" ? "phone" : "desk";

let stop;
/** A picker on \`rows\`, not yet settled, with \`value\` chosen; what was there is taken away. */
window.__mount = (rows, value) => {
  stop?.();
  document.body.replaceChildren();
  const root = document.body.appendChild(document.createElement("div"));
  const [now, setNow] = createSignal(rows);
  const [settled, setSettled] = createSignal(false);
  const [chosen, setChosen] = createSignal(value);
  const [stars, setStars] = createSignal([]);
  const favs = { has: (k) => stars().includes(k), toggle: (k) => setStars((s) => (s.includes(k) ? s.filter((x) => x !== k) : [...s, k])) };
  window.__chosen = () => chosen();
  window.__settle = (next) => { setNow(() => next); setSettled(true); flush(); };
  stop = render(() => <ModelPicker rows={now()} settled={settled} value={chosen()} onChange={(v) => setChosen(() => v)} favs={favs} label="Model" none="Choose a model" allowSource />, root);
  flush();
};
window.__ready = true;
`;

let out;
let server;
let browser;
before(async () => {
  out = mkdtempSync(join(tmpdir(), "pill-picker-settle-"));
  const dir = mkdtempSync(join(APP, ".picker-settle-"));
  try {
    writeFileSync(join(dir, "index.html"), `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>picker settle</title></head><body><script type="module" src="./entry.tsx"></script></body></html>`);
    writeFileSync(join(dir, "entry.tsx"), ENTRY.replaceAll('"../src/', `"${relative(dir, SRC).split("\\").join("/")}/`));
    const { build } = await import("vite");
    const solid = (await import("@solidjs/vite-plugin")).default;
    await build({
      root: dir,
      configFile: false,
      logLevel: "warn",
      plugins: [stubs, solid()],
      define: { __PILL_APP_VERSION__: J("") },
      resolve: { alias: SYNC_ALIAS },
      worker: { format: "es" },
      build: { outDir: out, emptyOutDir: true, target: "es2022", minify: false },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
  server = createServer((req, res) => {
    const path = new URL(req.url, "http://x").pathname;
    try {
      const body = readFileSync(join(out, path === "/" ? "index.html" : path));
      res.writeHead(200, { "content-type": types[extname(path === "/" ? "index.html" : path)] ?? "application/octet-stream" }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  server?.close();
  if (out) rmSync(out, { recursive: true, force: true });
});

const NAMES = { "claude-code": "Claude Code", opencode: "OpenCode", pi: "Pi" };
const row = (harness, model, more = {}) => ({ harness, harnessName: NAMES[harness], model, name: model, efforts: ["low", "medium", "high"], ...more });
/** As this device kept them: each model on one source. */
const KEPT = [row("claude-code", "Opus"), row("claude-code", "Sonnet"), row("claude-code", "Haiku"), row("opencode", "Sonnet"), row("opencode", "Kimi"), row("pi", "Sonnet"), row("pi", "Glm")];
/** As the hub has them: OpenCode's Sonnet on two sources. */
const on = (source, provider) => ({ source, provider, doubled: true });
const FULL = [...KEPT.filter((r) => r.harness === "claude-code"), row("opencode", "Sonnet", on("pill_router", "pill-router")), row("opencode", "Sonnet", on("api:OpenRouter", "OpenRouter")), row("opencode", "Kimi"), ...KEPT.filter((r) => r.harness === "pi")];
const without = (harness) => FULL.filter((r) => r.harness !== harness);
const SONNET = (harness) => ({ model: "Sonnet", harness, effort: null });
const NONE = { model: null, harness: null, effort: null };

/** Runs `body` with the picker open on `KEPT` (or `rows`), `value` chosen. */
async function opened(value, body, { phone = false, rows = KEPT } = {}) {
  const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1200, height: 900 } });
  const said = [];
  page.on("pageerror", (e) => said.push(String(e)));
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/${phone ? "?phone" : ""}`);
    await page.waitForFunction(() => window.__ready);
    await page.evaluate(([r, v]) => window.__mount(r, v), [rows, value]);
    await page.click(".u-mp-chip");
    await page.waitForSelector(".u-mp .u-mp-row");
    if (!phone) await page.waitForFunction(() => document.activeElement?.classList.contains("u-mp-q"));
    const rest = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 30)))));
    await rest();
    const at = {
      page,
      rest,
      /** Where the focus is, in words. */
      focus: () =>
        page.evaluate(() => {
          const e = document.activeElement;
          if (!e || e === document.body) return "the page";
          if (e.classList.contains("u-mp-q")) return "search";
          if (e.dataset.view) return `strip ${e.dataset.view}`;
          if (e.classList.contains("u-mp-h")) return `switch ${e.getAttribute("aria-label")}`;
          return e.getAttribute("role") ?? e.className;
        }),
      /** The view lit on the strip, and the box's rows. */
      view: () => page.evaluate(() => document.querySelector(".u-mp-view[aria-checked=true]").dataset.view),
      size: () => page.evaluate(() => Number(document.querySelector(".u-mp").style.getPropertyValue("--u-mp-rows"))),
      keys: () => page.evaluate(() => [...document.querySelectorAll(".u-mp-row")].map((r) => r.dataset.k.split("\u0001").slice(0, 2).join(" "))),
      /** Tab until the focus is on `sel`. */
      tabTo: async (sel) => {
        for (let i = 0; i < 12; i++) {
          await page.keyboard.press("Tab");
          if (await page.evaluate((s) => !!document.activeElement?.matches(s), sel)) return;
        }
        assert.fail(`Tab never came to ${sel}`);
      },
      key: async (k) => {
        await page.keyboard.press(k);
        await rest();
      },
      /** The hub's welcome: the rows as it has them. Says whether the focused button is the one that had it. */
      settle: async (next) => {
        await page.evaluate(() => (window.__had = document.activeElement));
        await page.evaluate((r) => window.__settle(r), next);
        await rest();
        return page.evaluate(() => window.__had === document.activeElement);
      },
    };
    await body(at);
    assert.deepEqual(said, [], "no error on the page");
  } finally {
    await page.close();
  }
}

test("the focus on the strip stays on its button, by keys and by a press, and the arrows go on from it", async () => {
  const reordered = [...FULL].reverse();
  for (const [how, next] of [["keys", FULL], ["press", FULL], ["keys", reordered]]) {
    await opened(SONNET("opencode"), async (p) => {
      if (how === "keys") await p.tabTo(".u-mp-view");
      else await p.page.click('.u-mp-view[data-view="opencode"]');
      assert.equal(await p.focus(), "strip opencode");
      assert.equal(await p.settle(next), true, `${how}: the same button`);
      assert.deepEqual([await p.focus(), await p.view(), (await p.keys()).length], ["strip opencode", "opencode", 3], how);
      const [back, on] = next === FULL ? ["claude-code", "pi"] : ["pi", "claude-code"];
      await p.key("ArrowRight");
      assert.deepEqual([await p.focus(), await p.view()], [`strip ${on}`, on], how);
      await p.key("ArrowLeft");
      await p.key("ArrowLeft");
      assert.deepEqual([await p.focus(), await p.view()], [`strip ${back}`, back], how);
    });
  }
});

test("the focus on the dock's harness switch stays on its button, and the arrows go on from it", async () => {
  await opened(SONNET("opencode"), async (p) => {
    await p.tabTo(".u-mp-h");
    assert.equal(await p.focus(), "switch OpenCode");
    assert.equal(await p.settle(FULL), true, "the same button");
    assert.equal(await p.focus(), "switch OpenCode");
    await p.key("ArrowRight");
    assert.deepEqual([await p.focus(), await p.page.evaluate(() => window.__chosen().harness)], ["switch Pi", "pi"]);
  });
});

test("the focus on a harness that goes, or on a dock that goes with its model, is the strip's lit button's", async () => {
  const lit = async (p, what) => {
    const view = await p.view();
    assert.equal(await p.focus(), `strip ${view}`, what);
    await p.key("ArrowRight");
    assert.notEqual(await p.view(), view, `${what}: the arrows go on`);
    return view;
  };
  await opened({ model: "Opus", harness: "claude-code", effort: null }, async (p) => {
    await p.tabTo(".u-mp-view");
    await p.key("ArrowRight");
    assert.equal(await p.focus(), "strip opencode");
    await p.settle(without("opencode"));
    assert.equal(await lit(p, "a harness on the strip"), "claude-code");
  });
  await opened(SONNET("pi"), async (p) => {
    await p.tabTo(".u-mp-h");
    assert.equal(await p.focus(), "switch Pi");
    await p.settle(without("pi"));
    await lit(p, "the chosen harness in the switch");
  });
  await opened(SONNET("opencode"), async (p) => {
    await p.tabTo(".u-mp-h");
    await p.settle(FULL.filter((r) => r.harness === "opencode" || r.model !== "Sonnet"));
    assert.equal(await p.page.evaluate(() => document.querySelectorAll(".u-mp-h").length), 0, "no switch for one harness");
    assert.equal(await lit(p, "a switch no longer needed"), "opencode");
  });
  await opened(SONNET("opencode"), async (p) => {
    await p.tabTo("[role=slider]");
    await p.settle(FULL.filter((r) => r.model !== "Sonnet"));
    assert.equal(await lit(p, "the effort of a model that goes"), "opencode");
  });
  await opened(
    { model: "Opus", harness: "claude-code", effort: null },
    async (p) => {
      await p.page.click('.u-mp-view[data-view="opencode"]');
      assert.equal(await p.focus(), "strip opencode");
      await p.settle(without("opencode"));
      assert.equal(await p.focus(), "strip claude-code", "on a phone, never the search");
    },
    { phone: true },
  );
});

test("the view a person is on holds once they have done anything in it, and the box is its height", async () => {
  const opus = '.u-mp-row[data-k="claude-code\u0001Opus"]';
  await opened(NONE, async (p) => {
    assert.equal(await p.view(), "claude-code");
    await p.page.hover(opus);
    await p.page.click(`${opus} .u-mp-star`);
    await p.settle(FULL);
    assert.deepEqual([await p.view(), (await p.keys()).length, await p.size()], ["claude-code", 3, 3], "a star turned on");
  });
  // The chosen model is not among the rows kept: untouched, it goes to that model as it comes; touched, it stays.
  const kept = KEPT.filter((r) => r.harness !== "pi");
  await opened(SONNET("pi"), async (p) => {
    assert.equal(await p.view(), "claude-code");
    await p.settle(FULL);
    assert.deepEqual([await p.view(), await p.size()], ["pi", 2], "untouched");
  }, { rows: kept });
  await opened(SONNET("pi"), async (p) => {
    await p.key("ArrowDown");
    await p.settle(FULL);
    assert.deepEqual([await p.view(), await p.size()], ["claude-code", 3], "touched");
  }, { rows: kept });
});

test("a harness picked on the strip that goes gives way to the chosen model's, not to the view it opened on", async () => {
  const find = async (p, model) => {
    await p.page.fill(".u-mp-q", model);
    await p.rest();
    await p.page.click(".u-mp-row .u-mp-pick");
    await p.rest();
    assert.equal(await p.page.evaluate(() => window.__chosen().model), model);
  };
  const clear = async (p) => {
    await p.page.fill(".u-mp-q", "");
    await p.rest();
  };
  await opened({ model: "Opus", harness: "claude-code", effort: null }, async (p) => {
    await p.page.click('.u-mp-view[data-view="opencode"]');
    await find(p, "Glm");
    assert.equal(await p.view(), "opencode", "a model chosen moves no one");
    await p.settle(without("opencode"));
    assert.equal(await p.view(), "pi", "the chosen model's harness");
    await clear(p);
    assert.deepEqual([await p.keys(), await p.size()], [["pi Sonnet", "pi Glm"], 2], "its rows, and the box their height");
    // The harness picked is still gone: a model chosen from here on moves no one either.
    await find(p, "Haiku");
    await clear(p);
    assert.equal(await p.view(), "pi", "chosen once the rows have settled");
  });
  // The chosen model goes, its harness does not: its harness's view all the same.
  await opened({ model: "Opus", harness: "claude-code", effort: null }, async (p) => {
    await p.page.click('.u-mp-view[data-view="opencode"]');
    await find(p, "Glm");
    await p.settle(without("opencode").filter((r) => r.model !== "Glm"));
    assert.equal(await p.view(), "pi", "the chosen model gone, its harness left");
  });
  // The chosen model's harness goes too: the view it opened on.
  await opened({ model: "Opus", harness: "claude-code", effort: null }, async (p) => {
    await p.page.click('.u-mp-view[data-view="opencode"]');
    await find(p, "Kimi");
    await p.settle(without("opencode"));
    assert.equal(await p.view(), "claude-code", "neither is left");
  });
});

test("a box grown by a search does not shrink as the rows settle, though the view alone and its matches are fewer", async () => {
  await opened(NONE, async (p) => {
    // The first letter finds four (three rows are the most it grows to), the word one: the box stays as it grew.
    await p.page.keyboard.type("Opus", { delay: 30 });
    await p.rest();
    assert.deepEqual([await p.size(), await p.keys()], [3, ["claude-code Opus"]], "narrowed");
    await p.settle([row("claude-code", "Opus"), row("opencode", "Sonnet"), row("opencode", "Kimi"), row("opencode", "Glm")]);
    assert.deepEqual([await p.size(), await p.keys()], [3, ["claude-code Opus"]], "settled");
  });
});
