// Pictures of a cloud provider's documents in the Deliverable Surface (DL-4), for the 4-layer UI gate's layer 3: a
// Google Sheet with a synced copy (Panel beside its thread with Notes open, in Synced copy and in Live view), Expanded
// on a Google Doc never pulled (the live frame and its honest way out), Compare of two synced revisions, the thread's
// card with its provider badge, an ask's pin and Notice Focus, on a desktop (1440 by 900), a tablet (834 by 1194, a
// finger) and a phone (390 by 844, a finger), in Dark and in Light. The demo hub has no Google account connected, as a
// fresh hub has none: Pull and Push say so. Not a test: a surface that does not open is still shot, and named in
// manifest.json with what was missing.
//
// `provider-thread-card` (PILL_SHOTS_ONLY=provider-thread) shows both of the thread's provider cards, named missing
// unless the Google Doc never pulled is one compact row (no crop, 64px at most) saying its product, the sheet's card says
// its product in its head, and no badge floats and no button is drawn over a crop.
//
// The mode switcher (Synced copy ▾, a menu) is pressed in the real row too: `provider-bar-menu-open-panel` shows its menu
// open, `provider-bar-menu-live-panel` picks Live view from it (named missing unless the switcher then says Live view,
// its menu has closed and the live frame or its panel shows).
//
// The row's six sync states (DL-4B: Synced, Edited with Push on, a whole-file save Push cannot send, Read-only,
// Conflict, Removed) need a connected account the demo hub never has: each is drawn by the app's own ProviderBar,
// rendered on the server with that state, and laid into the open surface's row in Panel and Expanded
// (`provider-bar-<state>-<placement>`), so it is shot in its real place, tokens and breakpoints.
//
//   CHROME=… node test/deliverables-provider-shots.mjs <folder>
//   PILL_SHOTS_ONLY=provider-bar CHROME=… node test/deliverables-provider-shots.mjs <folder>   (the row's states alone)
//
// Each picture's facts say the row's height (rowH), whether any of its controls sat off its line (wrapped: centres more
// than 12px apart, the visually hidden word, the error line and anything laid out of the row's flow, as an open menu,
// aside) and whether it ran past its own width (overflow);
// a last `ROW {…}` line sums them, with any row holding two primaries, the row's middle dots, and (under a finger) the
// painted controls whose fill is not held to their face (`bgClipBad`: background-clip other than padding-box), and any
// Conflict not drawn in the fault's ink (`faultBad`).
//
// Writes <surface>-<device>-<mode>.png and manifest.json; with PILL_SHOTS_SHEETS=1 also one small JPEG contact sheet
// per device (sheet-<device>.jpg), each printed as base64 between `SHEET <device>` and `END SHEET` lines, for a run in
// a sandbox that is gone once it ends.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { openApp } from "./browser.mjs";
import { VERSIONS, cmd, hubRead, rows, workbook } from "./deliverables-seed.mjs";
import { SYNC_ALIAS } from "./sync-alias.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "deliverables-provider-shots");
mkdirSync(out, { recursive: true });

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const SHEET_ID = "1Q4ForecastQ4ForecastQ4ForecastQ4Forecast12";
const DOC_ID = "1BoardMemoBoardMemoBoardMemoBoardMemoBoard1";
const sha = (b) => createHash("sha256").update(b).digest("hex");
const idIn = (v, prefix) => (J(v).match(new RegExp(`"(${prefix}_[0-9A-HJKMNP-TV-Z]{26})"`)) ?? [])[1] ?? null;

/** A Google Sheet linked to a thread, pulled twice (two synced revisions) with a proposal waiting, a note, an ask and a
 * notice pinning it; and a Google Doc linked to the same thread, never pulled. */
function seedProviders(hub) {
  const project = rows(hub, "project")[0]?.id ?? null;
  const title = `Forecast sync ${Date.now().toString(36)}`;
  cmd(hub, "thread.create", { ...(project ? { project } : { project: null }), title, harness: "claude-code" });
  const thread = rows(hub, "thread").find((t) => t.title === title)?.id;
  if (!thread) throw new Error("the thread was not made");
  const link = (name, media_type, kind, id) =>
    idIn(cmd(hub, "deliverable.register", { ...(project ? { project } : {}), thread, name, media_type, source: { kind: "provider", provider: "google_workspace", external_id: id, url: `https://docs.google.com/${kind}/d/${id}/edit` }, external_version: '"v1"' }, thread), "del");
  const sheet = link("Q4 forecast.xlsx", XLSX, "spreadsheets", SHEET_ID);
  const doc = link("Board memo.docx", DOCX, "document", DOC_ID);
  if (!sheet || !doc) throw new Error("the provider deliverables were not registered");

  const bytes = VERSIONS.map((v) => workbook(v));
  const keep = (b) => {
    const o = cmd(hub, "attachment.upload", { name: "Q4 forecast.xlsx", mime: XLSX, data: b.toString("base64") });
    return o?.output?.id ?? o?.result?.id ?? idIn(o, "att");
  };
  let head = null;
  const revs = [];
  for (let i = 0; i < bytes.length; i++) {
    const proposed = i === bytes.length - 1;
    cmd(
      hub,
      "deliverable.commit_revision",
      {
        deliverable: sheet,
        ...(proposed ? { state: "proposed" } : {}),
        content_ref: { kind: "attachment", attachment: keep(bytes[i]) },
        sha256: sha(bytes[i]),
        byte_size: bytes[i].length,
        summary: ["Pulled from Google Sheets", "Pulled from Google Sheets", "Moved 2,000 from Levant to Maghreb"][i],
        // As a pull sets it: the provider's version and the bytes pulled (`<version>@<sha256>`).
        ...(proposed ? {} : { external_version: `"v${i + 1}"@${sha(bytes[i])}` }),
        ...(head ? { expect_head: head } : {}),
      },
      thread,
    );
    const d = hubRead(hub, "deliverables.get", { deliverable: sheet });
    const rev = proposed ? (d.proposed ?? []).map((r) => r.id).find((id) => !revs.includes(id)) : d.head?.id;
    revs.push(rev);
    if (!proposed) head = rev;
  }
  try {
    cmd(hub, "deliverable.note_add", { deliverable: sheet, revision: head, selector: { kind: "whole" }, body: "Check Levant against the October actuals before pushing.", send: true }, thread);
  } catch (e) {
    console.log(`note: ${e.message.slice(0, 300)}`);
  }
  const askTitle = `Push the Q4 forecast ${Date.now().toString(36)}`;
  cmd(hub, "ask.raise", { thread, title: askTitle, context: "The synced copy is ready to go back to Google Sheets.", parts: [{ id: "ok", kind: "approve", action: "Push it to Google", does: "Sends the changed cells to Google Sheets.", where: "Q4 forecast", undo: "Pull the latest version." }] }, thread);
  const ask = rows(hub, "ask").find((a) => a.title === askTitle)?.id ?? null;
  if (ask) cmd(hub, "deliverable.pin", { ask, deliverables: [{ deliverable: sheet, revision: head }] });
  const key = `dl-4-${Date.now().toString(36)}`;
  const posted = cmd(hub, "notice.post", { text: "The Q4 forecast is synced with Google Sheets.", key, ...(project ? { project } : {}), thread }, thread);
  const notice = idIn(posted, "ntc") ?? rows(hub, "notice").find((n) => n.key === key)?.id ?? null;
  if (notice) cmd(hub, "deliverable.pin", { notice, deliverables: [{ deliverable: sheet, revision: head }] });
  return { project, thread, sheet, doc, revs, head, ask, notice };
}

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
  // PILL_SHOTS_SMALL=1: a small phone too (360 by 780, a finger), for the row's tightest width.
  ...(process.env.PILL_SHOTS_SMALL === "1" ? [{ name: "phone-360", width: 360, height: 780, touch: true, mobile: true }] : []),
];
const MODES = [
  { name: "dark", theme: "dark" },
  { name: "light", theme: "light" },
];

/** The row's six sync states (DL-4B), as the hub's status read says them. */
const BAR_STATES = [
  { name: "synced", status: {} },
  { name: "edited-push", status: { local_changes: true, can_push: true } },
  { name: "whole-file", status: { local_changes: true, can_push: false, push_blocked_reason: "Whole-file save" } },
  { name: "read-only", status: { connection: "read_only", connected: false, can_pull: true, local_changes: true, can_push: false, push_blocked_reason: "Read-only grant" } },
  // As the hub says it: can_push still true beside the conflict (the row keeps Push off and Pull leading alone).
  { name: "conflict", status: { local_changes: true, can_push: true, last_sync: { direction: "push", outcome: "error", at: 1, code: "conflict" } } },
  { name: "removed", status: { snapshot: "purged" }, mode: "live" },
];

/** Each state's row, rendered on the server by the app's own ProviderBar: `{ name: html }`. */
async function barStates() {
  const here = dirname(fileURLToPath(import.meta.url));
  const APP = resolve(here, "..");
  const SRC = resolve(APP, "src/deliverables");
  const { build } = await import("vite");
  const solid = (await import("@solidjs/vite-plugin")).default;
  const src = mkdtempSync(join(here, ".dlv-prov-shots-src-"));
  const out = mkdtempSync(join(APP, "node_modules", ".dlv-prov-shots-"));
  try {
    writeFileSync(join(src, "sync-stub.ts"), "export function read() { return Promise.reject(new Error('no hub in a server render')); }\n");
    writeFileSync(
      join(src, "entry.tsx"),
      `import { renderToString } from "@solidjs/web";
import { ProviderBar } from ${J(resolve(SRC, "adapters/ProviderAdapter.tsx"))};
import { parseProviderUrl } from ${J(resolve(SRC, "providerUrl.ts"))};
export function bar(props: any) {
  return renderToString(() => <ProviderBar doc={parseProviderUrl(props.url)} onMode={() => {}} onPull={() => {}} onPush={() => {}} busy={null} canSync={true} mode="synced" {...props} />, { manifest: {} as any });
}
`,
    );
    await build({
      configFile: false,
      root: src,
      logLevel: "warn",
      plugins: [solid()],
      define: { __PILL_APP_VERSION__: J("") },
      resolve: { alias: [{ find: /^\.\.\/\.\.\/sync$/, replacement: join(src, "sync-stub.ts") }, ...SYNC_ALIAS] },
      ssr: { noExternal: [/^@ui-sdk\//] },
      build: { ssr: join(src, "entry.tsx"), outDir: out, emptyOutDir: true, target: "node22", sourcemap: false },
    });
    writeFileSync(join(out, "package.json"), '{"type":"module"}\n');
    const entry = ["entry.mjs", "entry.js"].map((f) => join(out, f)).find((f) => existsSync(f));
    const mod = await import(pathToFileURL(entry).href);
    const url = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit`;
    const base = { deliverable: "del_shots", provider: "google_workspace", provider_name: "Google Sheets", syncs: true, connection: "connected", connected: true, local_changes: false, snapshot: "kept", last_sync: null, hint: "" };
    return Object.fromEntries(BAR_STATES.map((st) => [st.name, mod.bar({ url, status: { ...base, ...st.status }, mode: st.mode ?? "synced" })]));
  } finally {
    for (const dir of [out, src]) rmSync(dir, { recursive: true, force: true });
  }
}

const bars = await barStates().catch((e) => {
  console.log(`the row's states were not rendered: ${String(e?.message ?? e).slice(0, 300)}`);
  return {};
});

const manifest = [];
const app = await openApp({ width: 1440, height: 900 });
await app.listen();
try {
  const w = seedProviders(app.hub);
  console.log(`seeded ${J(w)}`);
  await sleep(500);
  const go = (screen, project = w.project) => app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
  const wait = (sel, ms = 20_000) => app.until(`!!document.querySelector(${J(sel)})`, ms).then(() => true, () => false);
  const SURFACE = "section.dlv:not([data-placement=inline])";
  const openNotes = async () => {
    const open = await app.run(`document.querySelector(${J(SURFACE)})?.dataset.notes === "open"`).catch(() => false);
    if (!open) await app.run(`document.querySelector(${J(SURFACE + " .dlv-notes-btn")})?.click()`).catch(() => {});
    await sleep(400);
  };
  /** A press where the selector's middle is, as a pointer sends it (the menu opens on the press, not on a click()). */
  const pressAt = async (sel) => {
    const at = await app.run(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`).catch(() => null);
    if (!at) return false;
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1 });
    return true;
  };
  const MODE_MENU = ".dlv-prov-mode-menu [role=menuitemradio]";
  /** Opens the row's mode switcher (Synced copy ▾): a press, else a click, as the person would. */
  const openModeMenu = async () => {
    if (!(await pressAt(`${SURFACE} .dlv-prov-mode`))) return false;
    if (await app.until(`!!document.querySelector(${J(MODE_MENU)})`, 3_000).then(() => true, () => false)) return true;
    await app.run(`document.querySelector(${J(SURFACE + " .dlv-prov-mode")})?.click()`).catch(() => {});
    return app.until(`!!document.querySelector(${J(MODE_MENU)})`, 3_000).then(() => true, () => false);
  };
  /** Picks a mode from the switcher's menu; true once the switcher says it and its menu has closed. */
  const pickMode = async (word) => {
    if (!(await openModeMenu())) return false;
    const found = await app.run(`(() => { const b = [...document.querySelectorAll(${J(MODE_MENU)})].find((x) => x.textContent.trim() === ${J(word)}); b?.setAttribute("data-t", "pick"); return !!b; })()`).catch(() => false);
    if (!found) return false;
    await pressAt(`.dlv-prov-mode-menu [data-t=pick]`);
    if (await app.until(`!!document.querySelector(${J(MODE_MENU)})`, 800).then(() => true, () => false)) await app.run(`document.querySelector(".dlv-prov-mode-menu [data-t=pick]")?.click()`).catch(() => {});
    await sleep(900);
    return app.run(`document.querySelector(${J(SURFACE + " .dlv-prov-mode")})?.textContent.trim() === ${J(word)} && !document.querySelector(${J(MODE_MENU)})`).catch(() => false);
  };
  const reload = async () => {
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(500);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    await sleep(300);
  };
  const openFromCard = async () => {
    await go({ kind: "thread", id: w.thread });
    const card = `.dlc[data-deliverable="${w.sheet}"]`;
    if (!(await wait(card))) return "no card in the thread";
    await sleep(1000);
    await app.run(`(() => { const c = document.querySelector(${J(card)}); c.scrollIntoView({ block: "center" }); (c.querySelector(".dlc-crop") ?? c.querySelector(".dlc-act") ?? c).click(); return true; })()`);
    if (!(await wait(SURFACE))) return "the file did not open from its card";
    await sleep(800);
    return null;
  };

  const SURFACES = [
    {
      name: "provider-panel-synced",
      async open() {
        const missing = await openFromCard();
        if (missing) return missing;
        await wait(`${SURFACE} .dlv-prov-row`, 10_000);
        await openNotes();
        return null;
      },
    },
    {
      name: "provider-panel-live",
      async open() {
        const missing = await openFromCard();
        if (missing) return missing;
        await openNotes();
        if (!(await pickMode("Live view"))) return "Live view was not picked from the switcher's menu";
        await wait(`${SURFACE} .dlv-prov`, 10_000);
        await sleep(2500);
        return null;
      },
    },
    {
      name: "provider-expanded-unpulled",
      async open() {
        await go({ kind: "deliverable", id: w.doc });
        if (!(await wait(SURFACE))) return "no surface";
        await wait(`${SURFACE} .dlv-prov`, 10_000);
        // Long enough for a frame the browser keeps out to give way to the panel.
        await sleep(9000);
        return null;
      },
    },
    {
      name: "provider-compare",
      async open() {
        await go({ kind: "deliverable", id: w.sheet, view: "compare" });
        if (!(await wait("section.dlv[data-placement=compare]"))) return "no Compare";
        if (!(await wait("section.dlv .dlv-compare"))) return "Compare drew one side only";
        await sleep(1500);
        return null;
      },
    },
    {
      name: "provider-thread-card",
      async open() {
        await go({ kind: "thread", id: w.thread });
        const card = `.dlc[data-deliverable="${w.sheet}"]`;
        const docCard = `.dlc[data-deliverable="${w.doc}"]`;
        if (!(await wait(card))) return "no card in the thread";
        if (!(await wait(docCard))) return "no card for the Google Doc never pulled";
        // Both in sight: the doc's compact row and the sheet's card under or over it.
        await app.run(`(document.querySelector(${J(docCard)}).scrollIntoView({ block: "center" }), document.querySelector(${J(card)}).scrollIntoView({ block: "nearest" }), true)`).catch(() => {});
        // The sheet's crop opens once it comes near the screen: wait for its file, never shoot its Opening bars.
        await app.until(`!document.querySelector(${J(card + " .dlc-crop .dlv-state")})`, 8_000).catch(() => {});
        await sleep(400);
        // The doc never pulled is one compact row saying its product; the sheet's card says its product in its head, and
        // nothing floats over either crop.
        const why = await app
          .run(
            `(() => { const d = document.querySelector(${J(docCard)}), s = document.querySelector(${J(card)}); const out = []; if (!d.matches("[data-compact]")) out.push("the doc's card is not compact"); if (d.querySelector(".dlc-crop")) out.push("the doc's card draws a crop"); if (d.getBoundingClientRect().height > 64) out.push("the doc's card is " + Math.round(d.getBoundingClientRect().height) + "px tall"); if (!d.querySelector(".dlc-head>.dlc-prov")?.textContent.trim()) out.push("the doc's card says no product"); if (!s.querySelector(".dlc-head>.dlc-prov")?.textContent.trim()) out.push("the sheet's card says no product in its head"); if (document.querySelector(".dlv-prov-badge-card")) out.push("a badge floats over a crop"); if (document.querySelector(".dlc-crop .dlv-prov-panel-actions")) out.push("a crop draws a button"); return out.join("; "); })()`,
          )
          .catch((e) => `failed: ${String(e?.message ?? e).slice(0, 200)}`);
        return why || null;
      },
    },
    {
      name: "provider-ask-pin",
      async open() {
        if (!w.ask) return "no ask was raised";
        await go({ kind: "needs", ask: w.ask });
        if (!(await wait(SURFACE))) return "the ask shows no pinned file";
        await sleep(900);
        return null;
      },
    },
    {
      name: "provider-notice-focus",
      async open() {
        if (!w.notice) return "no notice was posted";
        await go({ kind: "needs", notice: w.notice });
        if (!(await wait(SURFACE))) return "Notice Focus shows no file";
        await sleep(900);
        return null;
      },
    },
  ];

  /** Back to the synced copy: Live view picked from the switcher stays picked for the file, so every shot after it would
   * show the live frame under its row. */
  const ensureSynced = async () => {
    const live = await app.run(`document.querySelector(${J(SURFACE + " .dlv-prov-mode")})?.textContent.trim() === "Live view"`).catch(() => false);
    if (live) await pickMode("Synced copy");
  };
  /** The open surface's row put in a state's place: the app's own markup for it, drawn with the page's own styles. */
  const layBar = async (state) => {
    const html = bars[state];
    if (!html) return `the ${state} row was not rendered`;
    const laid = await app.run(`(() => { const row = document.querySelector(${J(SURFACE + " .dlv-prov-row")}); if (!row) return false; const t = document.createElement("template"); t.innerHTML = ${J(html)}; const next = t.content.firstElementChild; if (!next) return false; row.replaceWith(next); return true; })()`).catch(() => false);
    await sleep(300);
    return laid ? null : "no provider row to lay the state in";
  };
  // The switcher itself, in the real row the view draws (not a laid state): its menu open, then Live view picked from it.
  SURFACES.push(
    {
      name: "provider-bar-menu-open-panel",
      async open() {
        const missing = await openFromCard();
        if (missing) return missing;
        if (!(await wait(`${SURFACE} .dlv-prov-mode`, 10_000))) return "no mode switcher";
        await ensureSynced();
        return (await openModeMenu()) ? null : "the mode switcher's menu did not open";
      },
    },
    {
      name: "provider-bar-menu-live-panel",
      async open() {
        const missing = await openFromCard();
        if (missing) return missing;
        if (!(await wait(`${SURFACE} .dlv-prov-mode`, 10_000))) return "no mode switcher";
        await ensureSynced();
        if (!(await pickMode("Live view"))) return "Live view was not picked from the switcher's menu";
        if (!(await wait(`${SURFACE} .dlv-prov`, 10_000))) return "Live view shows no live frame or panel";
        return null;
      },
    },
  );
  for (const st of BAR_STATES) {
    SURFACES.push(
      {
        name: `provider-bar-${st.name}-panel`,
        async open() {
          const missing = await openFromCard();
          if (missing) return missing;
          if (!(await wait(`${SURFACE} .dlv-prov-row`, 10_000))) return "no provider row";
          await ensureSynced();
          return layBar(st.name);
        },
      },
      {
        name: `provider-bar-${st.name}-expanded`,
        async open() {
          await go({ kind: "deliverable", id: w.sheet });
          if (!(await wait(SURFACE))) return "no surface";
          if (!(await wait(`${SURFACE} .dlv-prov-row`, 10_000))) return "no provider row";
          await sleep(600);
          await ensureSynced();
          return layBar(st.name);
        },
      },
    );
  }
  const only = process.env.PILL_SHOTS_ONLY ?? "";
  const shooting = only ? SURFACES.filter((s) => s.name.startsWith(only)) : SURFACES;

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 0, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const mode of MODES) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode.theme)}), true)`);
      await reload();
      for (const s of shooting) {
        const file = `${s.name}-${device.name}-${mode.name}.png`;
        let missing = null;
        try {
          missing = await s.open();
        } catch (e) {
          missing = `failed: ${String(e?.message ?? e).slice(0, 300)}`;
        }
        await app.run(`document.querySelector(${J(SURFACE)})?.scrollIntoView({ block: "nearest" })`).catch(() => {});
        await sleep(200);
        const facts = await app
          .run(
            `(() => { const s = document.querySelector(${J(SURFACE)}) ?? document.querySelector("section.dlv"); if (!s) return null; const r = s.getBoundingClientRect(); const row = s.querySelector(".dlv-prov-row"); return { placement: s.dataset.placement, adapter: s.dataset.adapter, notes: s.dataset.notes, w: Math.round(r.width), h: Math.round(r.height), badge: s.querySelector(".dlv-prov-badge")?.textContent ?? null, row: row ? [...row.querySelectorAll("button, a, [role=radio], .dlv-prov-word")].map((b) => b.textContent.trim()) : null, frame: s.querySelector(".dlv-prov-frame")?.getAttribute("src") ?? null, panel: s.querySelector(".dlv-prov-panel-title")?.textContent ?? null, small: [...s.querySelectorAll(".dlv-prov-row button, .dlv-prov-row a, .dlv-prov-panel button, .dlv-prov-panel a")].filter((b) => { const q = b.getBoundingClientRect(); return q.width > 0 && q.height < 44; }).length, alerts: [...s.querySelectorAll("[role=alert]")].map((a) => a.textContent.trim().slice(0, 160)), middot: row ? row.textContent.includes("\\u00b7") : false, primaries: row ? row.querySelectorAll(".is-primary").length : null, mode: row?.querySelector(".dlv-prov-mode")?.textContent.trim() ?? null, faultBad: (() => { const c = row?.querySelector(".dlv-prov-conflict, .dlv-prov-word.is-conflict"); if (!c) return 0; const probe = document.createElement("span"); probe.style.color = "var(--u-fault)"; row.appendChild(probe); const want = getComputedStyle(probe).color; probe.remove(); return getComputedStyle(c).color === want ? 0 : 1; })(), menuOpen: !!document.querySelector(".dlv-prov-mode-menu [role=menuitemradio]"), bgClipBad: row && matchMedia("(pointer: coarse)").matches ? [...row.querySelectorAll("button, a, .dlv-prov-conflict")].filter((el) => el.getBoundingClientRect().width > 0 && getComputedStyle(el).backgroundClip !== "padding-box").length : 0, rowH: row ? Math.round(row.getBoundingClientRect().height) : null, wrapped: row ? (() => { const els = [...row.querySelectorAll(":scope > *, .dlv-prov-actions > *")].filter((el) => el.getBoundingClientRect().width > 1 && !el.matches(".dlv-prov-error") && !/^(absolute|fixed)$/.test(getComputedStyle(el).position)); const mid = (el) => { const q = el.getBoundingClientRect(); return q.top + q.height / 2; }; return els.some((el) => Math.abs(mid(el) - mid(els[0])) > 12); })() : false, overflow: row ? row.scrollWidth > row.clientWidth + 1 : false }; })()`,
          )
          .catch(() => null);
        if (facts) facts.said = app.said.splice(0).filter((x) => x.level === "error" || x.level === "warning").slice(-8).map((x) => x.text.slice(0, 300));
        await app.shot(join(out, file));
        manifest.push({ file, surface: s.name, device: device.name, mode: mode.name, missing, facts });
        console.log(`${missing ? "SHOT (missing)" : "SHOT"} ${file}${missing ? `: ${missing}` : ""} ${J(facts)}`);
        await app.run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`).catch(() => {});
      }
    }
  }

  if (process.env.PILL_SHOTS_SHEETS === "1") {
    // One sheet per device: every surface's Dark and Light side by side, small, labelled, drawn at 1x (the clip's scale:
    // the browser keeps its launch scale, browser.mjs).
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1000, height: 800, deviceScaleFactor: 0, mobile: false });
    for (const device of DEVICES) {
      const cells = manifest
        .filter((m) => m.device === device.name)
        .map((m) => ({ label: `${m.surface} ${m.mode}${m.missing ? " (missing)" : ""}`, src: `data:image/png;base64,${readFileSync(join(out, m.file)).toString("base64")}` }));
      const size = await app.run(`(() => {
        const cells = ${J(cells)};
        document.documentElement.innerHTML = '<body style="margin:0;background:#888;font:11px sans-serif"><div id="g" style="display:grid;grid-template-columns:repeat(4,240px);gap:6px;padding:6px;width:max-content"></div></body>';
        const g = document.getElementById("g");
        for (const c of cells) { const f = document.createElement("figure"); f.style.cssText = "margin:0;background:#fff"; f.innerHTML = '<img style="display:block;width:240px">' + '<figcaption style="padding:2px 4px"></figcaption>'; f.querySelector("img").src = c.src; f.querySelector("figcaption").textContent = c.label; g.appendChild(f); }
        return new Promise((res) => setTimeout(() => res({ w: g.scrollWidth, h: g.scrollHeight }), 800));
      })()`);
      const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 45, captureBeyondViewport: true, clip: { x: 0, y: 0, width: size.w, height: size.h, scale: 1 / app.scale } });
      writeFileSync(join(out, `sheet-${device.name}.jpg`), Buffer.from(g.data, "base64"));
      console.log(`SHEET ${device.name}\n${g.data}\nEND SHEET`);
    }
  }
} finally {
  writeFileSync(join(out, "manifest.json"), J(manifest, null, 1));
  await app.close();
}
const missed = manifest.filter((m) => m.missing);
console.log(`${manifest.length} pictures in ${out}; ${missed.length} with something missing`);
// The row's one-line promise, over every picture with a row: never wrapped, never overflowing, 44px under a finger.
const withRow = manifest.filter((m) => m.facts?.rowH != null);
const touch = withRow.filter((m) => m.device !== "desktop");
console.log(
  `ROW ${J({ shots: withRow.length, wrapped: withRow.filter((m) => m.facts.wrapped).map((m) => m.file), overflow: withRow.filter((m) => m.facts.overflow).map((m) => m.file), twoPrimaries: withRow.filter((m) => m.facts.primaries > 1).map((m) => m.file), bgClipBad: withRow.reduce((n, m) => n + (m.facts.bgClipBad ?? 0), 0), faultBad: withRow.filter((m) => m.facts.faultBad).map((m) => m.file), maxRowH: Math.max(0, ...withRow.map((m) => m.facts.rowH)), smallOnTouch: touch.reduce((n, m) => n + (m.facts.small ?? 0), 0), alerts: withRow.filter((m) => m.facts.alerts?.length).length, middot: withRow.filter((m) => m.facts.middot).length, missing: missed.length })}`,
);
process.exit(0);
