// Pictures of what an ask measured (bugs/triage #29519, UI Quality Gate L2): the owner's multi-metric figure and its
// note beside short amounts, in the open ask's ledger (Measured), and the wide table in its context. Desktop 1440x900
// with a mouse, iPad 834x1194 and phone 390x844 by touch, Ink (dark) and Paper (light): two pictures each, the
// Measured row and the context's table (PNG at 1x). What each measured is written to notes.txt beside them. Not a test.
// CHROME=… node test/ask-figures-shots.mjs <folder>
//
// --webkit: instead, the figures in WebKit (Playwright's: `PLAYWRIGHT_DIR` a folder with `node_modules/playwright`, else
// the one `import("playwright")` finds), at 1440 (wide) and 390 by touch (stacked): the ledger's table as the app draws
// it in WebKit, its roles said outright in its markup (`table`, `rowgroup`, `row`, `rowheader`, `cell`), then that markup
// under the app's own CSS and frame marks on a still page, where its accessibility tree is read (#29520 N5: its `table`
// named once by its caption, `row`, `rowheader`, `cell`, kept while a row is drawn as a grid; and the same with the
// roles taken off, for the record), written to webkit-aria.json and webkit-notes.txt, a device that fails noted there
// too. The tree is WebKit's own where this Playwright still has `page.accessibility` (1.50 does), else
// `locator.ariaSnapshot()`'s (1.66 has only that: Playwright's reading of the page's roles and names, the hidden left
// out as WebKit draws it); which one, `tree` in webkit-aria.json says. Exits 1 when any check fails (the markup's roles,
// `marked`; the rows drawn as the width asks, `stacked`; the tree's `table`, its caption as its name, `name`, and as
// no other node's, `nameOnce`; its `row`s, `rowheader`s and `cell`s), or when Playwright, the demo or a device throws.
// WebKit's tree alone would still pass with the markup's roles gone (Linux WebKit 18.2 derives them), so the markup is
// checked for them as well.
// PLAYWRIGHT_DIR=… node test/ask-figures-shots.mjs <folder> --webkit
// (WebKit's own tree: `npm i playwright@1.50.1` in PLAYWRIGHT_DIR; a newer one reads `ariaSnapshot()`, `tree=` says which.)

import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ariaLines, treeLines } from "./aria-lines.mjs";
import { openApp, parseAppPort, PHONE_MAX } from "./browser.mjs";

const J = JSON.stringify;
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const out = resolve(process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "shots/ask-figures");
mkdirSync(out, { recursive: true });
const notes = [];
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));

const TITLE = "Pick the upload relay";
const WIDE =
  "| # | Relay | Region | Upload | Download | Cost per GiB | Verified |\n|---|---|---|---|---|---|---|\n" +
  "| 1 | EU hosted relay | Frankfurt | 1.41–1.79× faster | 1.08–1.09× faster | 17–40% lower than today | 3 rounds per size, SHA-256 |\n" +
  "| 2 | US east relay | Virginia | 1.02–1.10× faster | about the same | 5–9% lower than today | 3 rounds per size, SHA-256 |\n";
const LINK = { kind: "link", at: "https://example.com/relays", title: "The relay measurements" };
const FIGS = [
  { label: "EU Hosted Relay (~20 ms RTT)", value: "1.41–1.79× upload · 1.08–1.09× download · 17–40% lower cost/GiB", note: "3 rounds per size, 100% SHA-256 verified" },
  { label: "Cost this month", value: "$12,345,678.90" },
  { label: "Transfers", value: "$12,345,678.90", note: "Invoice 2026-12" },
];

const measure = `(() => {
  const p = document.querySelector('.main.akv'), t = p.querySelector('.akl .fg');
  const r = (el) => Math.round(el.getBoundingClientRect().width);
  return {
    doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    pane: p.scrollWidth - p.clientWidth,
    rows: [...t.querySelectorAll('tr')].map((tr) => [Math.round(tr.getBoundingClientRect().height), r(tr.querySelector('th')), r(tr.querySelector('.fv2')), r(tr.querySelector('.fn')), getComputedStyle(tr).display].join('/')),
    md: (() => { const w = p.querySelector('.akl .pz-tw'); return w ? w.scrollWidth + '/' + w.clientWidth : null; })(),
  };
})()`;

async function chromeShots() {
  for (const [device, width, height, touch] of [
    ["desktop", 1440, 900, false],
    ["tablet", 834, 1194, true],
    ["phone", 390, 844, true],
  ]) {
    const app = await openApp({ width, height, hover: !touch, scale: 1 });
    try {
      const project = app.world.projects[0];
      const made = await app.run(`__pill.the().send("thread.create", { project: ${J(project)}, title: "Relays", harness: "claude-code" }).answer`);
      const thread = made.output.row.id;
      // A page it brings makes it one to read in full: its card in the thread offers Read it all.
      const args = { thread, title: TITLE, context: `Three relays were measured against the current one.\n\n${WIDE}`, figures: FIGS, attachments: [LINK], parts: [{ kind: "approve", action: "Move uploads to the EU relay", does: "Routes uploads through the EU hosted relay.", where: "prod", undo: "Route them back." }] };
      execFileSync(HUB, ["cmd", "ask.raise", J(args), "--as-thread-id", thread, "--data", app.hub]);
      const ask = JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind: "ask" }), "--data", app.hub]).toString()).result.map((x) => x.row).find((x) => x.title === TITLE).id;
      await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width <= PHONE_MAX });
      if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      for (const mode of ["ink", "paper"]) {
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
        // The pointer is the launch flags' mouse (`hover`) or the emulated touch: `setEmulatedMedia` takes no hover or
        // pointer in Chrome, so none is asked of it.
        await app.run(`__pill.go({ project: null, screen: { kind: "needs", ask: ${J(ask)} } })`);
        await app.until(`!!document.querySelector('.main.akv .akl .fg') && !!document.querySelector('.main.akv .akl .pz-tw')`, 30_000);
        for (const [part, sel] of [
          ["measured", ".main.akv .akl-bk"],
          ["context-table", ".main.akv .akl .pz-tw"],
        ]) {
          await app.run(`(document.querySelector(${J(sel)}).scrollIntoView({ block: "center" }), true)`);
          await wait(450);
          const m = await app.run(measure);
          const name = `${device}-${width}x${height}${touch ? "-coarse" : "-mouse"}-${mode === "ink" ? "dark" : "light"}-${part}.png`;
          const g = await app.send("Page.captureScreenshot", { format: "png" });
          writeFileSync(join(out, name), Buffer.from(g.data, "base64"));
          notes.push(`${name}: doc=${m.doc} pane=${m.pane} rows(h/th/value/note/display)=${J(m.rows)} md=${m.md}`);
        }
        await app.run(`(document.querySelector(${J(`${pane} button[aria-label="Close"]`)})?.click(), true)`);
      }
    } catch (e) {
      notes.push(`${device} ${width}x${height}: ${String(e.message ?? e).slice(0, 300)}`);
      process.exitCode = 1;
    } finally {
      await app.close();
    }
  }
}

/** Playwright's WebKit and its version, from `PLAYWRIGHT_DIR` (a folder with `node_modules/playwright`) or wherever `import` finds it. */
async function playwright() {
  const dir = process.env.PLAYWRIGHT_DIR;
  const require = createRequire(dir ? join(resolve(dir), "package.json") : import.meta.url);
  let mod;
  try {
    mod = dir ? require("playwright") : await import("playwright");
  } catch (cause) {
    throw new Error(dir ? `Playwright is not in PLAYWRIGHT_DIR (${dir}): run \`npm i playwright\` there` : "Playwright is not installed here: set PLAYWRIGHT_DIR to a folder where `npm i playwright` ran", { cause });
  }
  let version = null;
  try {
    version = require("playwright/package.json").version;
  } catch {}
  return { webkit: mod.webkit, version };
}

/** Where a record's throw happened, for a note: its stack's first frame, or nothing. */
const thrownAt = (f) => {
  const at = f.stack?.split("\n").find((l) => l.trim().startsWith("at "));
  return at ? ` (${at.trim()})` : "";
};

/** A throw as a record: its message, its stack (where it threw, inside `fromApp` or `still`) and what caused it. */
const failure = (e, max = 300) => ({
  error: String(e?.message ?? e).slice(0, max),
  ...(e?.stack ? { stack: String(e.stack).slice(0, 4000) } : {}),
  ...(e?.cause ? { cause: String(e.cause?.message ?? e.cause).slice(0, 1000) } : {}),
});

/** The roles WebKit's accessibility tree gives the ledger's figures, wide and stacked. */
async function webkitAria() {
  const report = { webkit: null, playwright: null, tree: null, runs: [] };
  // Found and made in the try, so a demo that stops early still takes its folder with it, and the report is written
  // whatever ends it.
  let webkit, dir, demo, port;
  let failed = false;
  const n = FIGS.length;
  // WebKit's tree hangs a table's rows on the table itself (no rowgroup level, with or without role="rowgroup"), and
  // lists the caption's own text under the table as any captioned table's. Its cells: every one wide; stacked, a
  // figure with no note has no note cell (`.fn:empty { display: none }`, by design).
  const filled = FIGS.filter((f) => f.value).length + FIGS.filter((f) => f.note).length;
  // `ariaSnapshot()` keeps the rowgroup level and may give the caption a node of its own (its text beneath it); neither
  // is counted.
  const count = (role, list) => list.filter((r) => r.trim().split(" ")[0] === role).length;
  /**
   * The figures' table's tree as lines (`aria-lines.mjs`): WebKit's own (`page.accessibility.snapshot`, read from the
   * engine, every node kept) where this Playwright has it, else `locator.ariaSnapshot()` (Playwright 1.66+).
   */
  const treeOf = async (page) => {
    const table = page.locator("table.fg").first();
    if (page.accessibility?.snapshot) {
      report.tree = "webkit (page.accessibility)";
      return treeLines(await page.accessibility.snapshot({ root: await table.elementHandle(), interestingOnly: false }));
    }
    report.tree = "playwright (locator.ariaSnapshot)";
    return ariaLines(await table.ariaSnapshot());
  };

  // 1. The real app in WebKit: the ledger's table as `<Figures>` draws it, its boxes, and the page's own CSS (the built
  // app's, every sheet), the frame's marks (`html[data-u-at]`, `.pd.phn`) and the table's markup, taken to step 2.
  const fromApp = async (device, width, height, touch) => {
    const browser = await webkit.launch();
    report.webkit = browser.version();
    try {
      const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, deviceScaleFactor: 1 });
      await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
      const page = await ctx.newPage();
      page.on("crash", () => notes.push(`webkit ${device}: the app's page crashed`));
      await page.goto(`http://127.0.0.1:${port}/?mode=ink#/`);
      await page.waitForFunction(() => typeof __pill !== "undefined" && !!document.querySelector(".col, .main") && __pill.the().status.caughtUp, null, { timeout: 60_000 });
      const project = JSON.parse(readFileSync(join(dir, "seeded.json"), "utf8")).projects[0];
      const made = await page.evaluate(`__pill.the().send("thread.create", { project: ${J(project)}, title: "Relays ${device}", harness: "claude-code" }).answer`);
      const thread = made.output.row.id;
      const title = `${TITLE} (${device})`;
      execFileSync(HUB, ["cmd", "ask.raise", J({ thread, title, context: "Three relays were measured against the current one.", figures: FIGS, parts: [{ kind: "approve", action: "Move uploads to the EU relay", does: "Routes uploads through the EU hosted relay.", where: "prod", undo: "Route them back." }] }), "--as-thread-id", thread, "--data", join(dir, "hub")]);
      const ask = JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind: "ask" }), "--data", join(dir, "hub")]).toString()).result.map((x) => x.row).find((x) => x.title === title).id;
      await page.evaluate(`__pill.go({ project: null, screen: { kind: "needs", ask: ${J(ask)} } })`);
      const table = page.locator(".main.akv .akl .fg-w > table.fg").first();
      await table.waitFor({ timeout: 30_000 });
      await page.waitForTimeout(300);
      const app = await table.evaluate((t) => ({
        caption: t.querySelector("caption")?.textContent,
        rows: [...t.querySelectorAll("tr")].map((tr) => getComputedStyle(tr).display),
        cells: getComputedStyle(t.querySelector("td")).display,
        // The roles said in the markup itself, not WebKit's reading of it (#29520 N5).
        roles: {
          table: t.getAttribute("role"),
          tbody: [...t.tBodies].map((b) => b.getAttribute("role")),
          tr: [...t.rows].map((r) => r.getAttribute("role")),
          th: [...t.querySelectorAll("th")].map((c) => c.getAttribute("role")),
          td: [...t.querySelectorAll("td")].map((c) => c.getAttribute("role")),
        },
        box: t.closest(".fg-w").outerHTML,
        html: [...document.documentElement.attributes].map((a) => [a.name, a.value]),
        pd: document.querySelector(".pd")?.className ?? "pd",
        css: [...document.styleSheets].map((sh) => { try { return [...sh.cssRules].map((r) => r.cssText).join("\n"); } catch { return ""; } }).join("\n"),
      }));
      await page.screenshot({ path: join(out, `webkit-${device}-${width}x${height}${touch ? "-touch" : "-mouse"}-dark-measured.png`) });
      // The live page's own tree too, where WebKit gives it (it has closed the page under this read on boat.dev).
      let live = null;
      try {
        live = await treeOf(page);
      } catch (e) {
        live = { ...failure(e), error: String(e?.message ?? e).split("\n")[0].slice(0, 200) };
      }
      await ctx.close().catch(() => {});
      return { ...app, live };
    } finally {
      await browser.close().catch(() => {});
    }
  };

  // 2. The same markup under the same CSS and frame marks, still, in a fresh WebKit: its tree, then with the roles taken
  // off (as before #29520 N5), for the record.
  const still = async (device, width, height, touch, app) => {
    const browser = await webkit.launch();
    try {
      const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, deviceScaleFactor: 1 });
      const page = await ctx.newPage();
      const attrs = app.html.map(([k, v]) => `${k}="${v.replace(/"/g, "&quot;")}"`).join(" ");
      await page.setContent(`<!doctype html><html ${attrs}><head><meta name="viewport" content="width=device-width"><style>${app.css.replace(/<\/style/gi, "<\\/style")}</style></head><body><div class="bd"><div class="${app.pd}"><main class="main akv"><section class="akl" style="padding:16px">${app.box}</section></main></div></div></body></html>`);
      const drawn = await page.locator("table.fg").first().evaluate((t) => ({ rows: [...t.querySelectorAll("tr")].map((tr) => getComputedStyle(tr).display), cells: getComputedStyle(t.querySelector("td")).display }));
      const tree = await treeOf(page);
      await page.locator("table.fg").first().evaluate((t) => { for (const el of [t, ...t.querySelectorAll("[role]")]) el.removeAttribute("role"); });
      await page.waitForTimeout(200);
      let bare;
      try {
        bare = await treeOf(page);
      } catch (e) {
        bare = [`(error: ${String(e.message ?? e).split("\n")[0].slice(0, 200)})`];
      }
      return { drawn, tree, bare };
    } finally {
      await browser.close().catch(() => {});
    }
  };

  try {
    ({ webkit, version: report.playwright } = await playwright());
    dir = mkdtempSync(join(tmpdir(), "pill-fg-webkit-"));
    demo = spawn(process.execPath, [resolve(dirname(fileURLToPath(import.meta.url)), "../demo/run.mjs"), "--port", "0", "--dir", dir, "--quiet"], { stdio: ["ignore", "pipe", "pipe"] });
    let said = "";
    demo.stderr.on("data", (d) => (said += d));
    port = await new Promise((res, rej) => {
      let text = "";
      demo.stdout.on("data", (d) => {
        text += d;
        const p = parseAppPort(text);
        if (p) res(p);
      });
      demo.on("error", rej);
      demo.on("exit", (c) => rej(new Error(`the demo stopped (${c}): ${said.slice(-2000)}`)));
    });
    for (const [device, width, height, touch] of [
      ["desktop", 1440, 900, false],
      ["phone", 390, 844, true],
    ]) {
      try {
        const app = await fromApp(device, width, height, touch);
        const st = await still(device, width, height, touch, app);
        const t = st.tree;
        const roles = app.roles;
        const checks = {
          // The markup says every role itself (WebKit's tree alone would still pass without them).
          marked:
            roles.table === "table" &&
            roles.tbody.length > 0 &&
            roles.tbody.every((x) => x === "rowgroup") &&
            roles.tr.length === n &&
            roles.tr.every((x) => x === "row") &&
            roles.th.length === n &&
            roles.th.every((x) => x === "rowheader") &&
            roles.td.length === 2 * n &&
            roles.td.every((x) => x === "cell"),
          stacked: touch ? app.rows.every((d) => d === "grid") && app.cells === "block" && st.drawn.rows.every((d) => d === "grid") : app.rows.every((d) => d === "table-row") && st.drawn.rows.every((d) => d === "table-row"),
          table: t[0]?.startsWith("table"),
          name: t[0] === `table "${app.caption}"`,
          // Named once: the table's name, no other node named by the caption (its text node aside).
          nameOnce: t.filter((r) => r.includes(`"${app.caption}"`) && !r.trim().startsWith("text ")).length === 1,
          row: count("row", t) === n,
          rowheader: count("rowheader", t) === n,
          cell: count("cell", t) === (touch ? filled : 2 * n),
        };
        const ok = Object.values(checks).every(Boolean);
        failed ||= !ok;
        const seen = { rowgroup: count("rowgroup", t), cells: count("cell", t), want: touch ? filled : 2 * n };
        const bare = { table: st.bare[0]?.trim().split(" ")[0] ?? null, rows: count("row", st.bare), rowheaders: count("rowheader", st.bare), cells: count("cell", st.bare) };
        // A failed read: its message and first frame here, its whole stack in webkit-aria.json.
        const live = Array.isArray(app.live) ? { same: J(app.live) === J(t), rows: count("row", app.live), cells: count("cell", app.live) } : `${app.live.error}${thrownAt(app.live)}`;
        report.runs.push({ device, width, height, touch, drawn: { app: { rows: app.rows, cells: app.cells }, still: st.drawn }, roles, checks, seen, ok, tree: t, bare: st.bare, live: app.live });
        notes.push(`webkit ${device} ${width}x${height}${touch ? " touch" : ""}: ${ok ? "PASS" : "FAIL"} tree=${J(report.tree)} ${J(checks)} seen=${J(seen)} rows=${J(app.rows)} live=${J(live)} without-roles=${J(bare)}\n${t.map((r) => "  " + r).join("\n")}\nwithout roles:\n${st.bare.map((r) => "  " + r).join("\n")}`);
      } catch (e) {
        // One device failing still leaves the other's reading, and both files, written; where it threw, kept.
        const f = failure(e);
        failed = true;
        report.runs.push({ device, width, height, touch, ok: false, ...f });
        notes.push(`webkit ${device} ${width}x${height}${touch ? " touch" : ""}: FAIL ${f.error}${thrownAt(f)}`);
      }
    }
  } catch (e) {
    failed = true;
    Object.assign(report, failure(e, 2000));
    notes.push(`webkit: FAIL ${report.error}${report.cause ? ` (${report.cause})` : ""}${thrownAt(report)}`);
  } finally {
    if (failed) process.exitCode = 1;
    if (demo && demo.exitCode === null) {
      demo.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 1500));
    }
    // Both files before the demo's folder goes: a hub still writing in it after its stop fails the removal, never them.
    const flush = () => {
      writeFileSync(join(out, "webkit-aria.json"), J(report, null, 2) + "\n");
      writeFileSync(join(out, "webkit-notes.txt"), notes.join("\n") + "\n");
    };
    // The folder goes even when the files cannot be written (an output folder that refuses them).
    try {
      flush();
    } finally {
      if (dir) {
        try {
          rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
        } catch (e) {
          report.cleanup = { dir, ...failure(e) };
          notes.push(`webkit: the demo's folder was left behind (${dir}): ${report.cleanup.error}`);
          flush();
        }
      }
    }
  }
}

if (process.argv.includes("--webkit")) await webkitAria();
else {
  await chromeShots();
  writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
}
console.log(notes.join("\n"));
