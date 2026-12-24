// A notice's setext heading, drawn in the app against a real hub (waves/active #38740 m1–m3, itm_01MADT9RVS7BPP267EM4SCY9S2):
// a heading underlined in a quote (`> Title` over `> ===`), in a list item (`- Title` over `  ---`) or over several lines
// (`Title` / `continued` / `===`) is the notice's title, and neither the Inbox row's preview nor the sheet's body opens on
// its underline's marks or draws a line of it as a heading of its own. A notice with no words that carries links only is
// "Open notice" on the phone's attachment line, never "Open notice: Notice". On a desktop (1200: from 1240 a notice opens
// beside the list, not in its sheet, `shell/inboxSplit.ts`), a tablet and a phone (coarse pointer), dark and light. `SHOTS_DIR=<folder>` also writes the pictures the 4-layer UI gate's Step 3 looks at. The pure
// rules are held by `notice-title-markdown.test.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const canDrive =
  !!process.env.CHROME &&
  (() => {
    try {
      return statSync(HUB).isFile();
    } catch {
      return false;
    }
  })();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const NOTICES = {
  quoted: { text: "> Release 4.2 is out\n> ===\nEvery node updated overnight, with no restarts needed.", title: "Release 4.2 is out", body: "Every node updated overnight, with no restarts needed." },
  listed: { text: "- Build green on main\n  ---\nAll 1,250 views pass layout-lint.", title: "Build green on main", body: "All 1,250 views pass layout-lint." },
  multi: { text: "Merged to main\nWiki overflow fix\n===\nThe history rows line up again.", title: "Merged to main Wiki overflow fix", body: "The history rows line up again." },
};
const LINKS = [
  { url: "https://example.com/launch/checklist", title: "Launch checklist" },
  { url: "https://status.example.com", title: "Status page" },
];
/** An underline's marks left standing as words. */
const MARKS = /(^|\s)(?:={2,}|-{3,})(\s|$)/;

const DEVICES = [
  { name: "desktop", width: 1200, height: 900, touch: false },
  { name: "tablet", width: 834, height: 1194, touch: true },
  { name: "phone", width: 390, height: 844, touch: true },
];

/** A notice's row in either Inbox: its title's and preview's words, and the phone's attachment line's name. */
const ROW = (id) => `(() => {
  const li = document.querySelector('.main li[data-notice-id=${J(id)}]');
  if (!li) return null;
  // The words as seen: a screen reader's own words (", new") left out.
  const t = (s) => { const e = li.querySelector(s)?.cloneNode(true); if (!e) return null; e.querySelectorAll('.sr').forEach((x) => x.remove()); return e.textContent.replace(/\\s+/g, ' ').trim(); };
  return { title: t('.akno-t, .mbi-t'), preview: t('.akno-pv, .mbi-pv'), att: li.querySelector('.mbi-att')?.getAttribute('aria-label') ?? null };
})()`;

/** The open sheet: its head's words, its body's words, and the headings its body draws. */
const SHEET = `(() => {
  const s = document.querySelector('.u-sheet.mbi-sheet');
  if (!s) return null;
  const head = document.getElementById(s.getAttribute('aria-labelledby') ?? '') ?? s.querySelector('h2');
  const w = s.querySelector('.mbi-words');
  return {
    title: head ? head.textContent.replace(/\\s+/g, ' ').trim() : null,
    body: w ? w.textContent.replace(/\\s+/g, ' ').trim() : '',
    headings: w ? [...w.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((h) => h.textContent.trim()) : [],
    rules: w ? w.querySelectorAll('hr').length : 0,
    sideways: document.documentElement.scrollWidth > innerWidth + 1,
  };
})()`;

test("a setext heading in a quote, a list item or over several lines is the title alone; a wordless notice's links open 'Open notice'", { skip: canDrive ? false : "needs CHROME and a built pill-hub" }, async (t) => {
  const { openApp } = await import("./browser.mjs");
  const { cmd, rows, seedDeliverables } = await import("./deliverables-seed.mjs");
  const shots = process.env.SHOTS_DIR ? resolve(process.env.SHOTS_DIR) : null;
  if (shots) mkdirSync(shots, { recursive: true });
  const app = await openApp({ width: 1200, height: 900, signal: t.signal });
  await app.listen();
  try {
    const world = seedDeliverables(app.hub);
    const post = (text, tag, extra = {}) => {
      const out = cmd(app.hub, "notice.post", { text, key: `nse-${tag}-${Date.now().toString(36)}`, ...(world.project ? { project: world.project } : {}), thread: world.thread, ...extra }, world.thread);
      const id = J(out).match(/ntc_[0-9A-HJKMNP-TV-Z]{26}/)?.[0] ?? rows(app.hub, "notice").find((n) => n.text === text)?.id;
      assert.ok(id, `the ${tag} notice posted: ${J(out).slice(0, 300)}`);
      return id;
    };
    // Posted oldest first: the newest stands at the Inbox's top, so all four are on the first screen.
    const ids = {};
    for (const [k, n] of Object.entries(NOTICES)) ids[k] = post(n.text, k);
    ids.wordless = post("---", "wordless", { links: LINKS });

    const shot = async (name) => {
      if (!shots) return;
      await sleep(400);
      const g = await app.send("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(shots, `${name}.png`), Buffer.from(g.data, "base64"));
    };
    const device = async ({ width, height, touch }, theme) => {
      await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width <= 600 });
      await app.send("Emulation.setTouchEmulationEnabled", touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
      await app.send("Emulation.setEmulatedMedia", { features: touch ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [] });
      await app.run(`(localStorage.setItem("pill.theme", ${J(theme)}), true)`);
      await app.send("Page.reload", { ignoreCache: false });
      await sleep(500);
      await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
      await sleep(300);
    };
    const inbox = async (phone) => {
      await app.run(`(window.__pill.go({ project: null, screen: { kind: "needs" } }), true)`);
      await sleep(400);
      if (phone) {
        await app.until(`!!document.querySelector('.main.mbi #mbi-tab-notices')`, 15_000);
        await app.run(`(document.querySelector('.main.mbi #mbi-tab-notices').click(), true)`);
      }
      const all = Object.values(ids).map((id) => `!!document.querySelector('.main li[data-notice-id=${J(id)}] :is(.akno-face, .mbi-face)')`).join(" && ");
      // The desktop's Notices fold may show its first few: "Show all" opens the rest.
      // Pressed once only: a second press may fold them again.
      await app.until(`(${all}) || (!window.__nseAll && document.querySelector('.main.akn .gp[data-group=notices] .lk.sa') && (window.__nseAll = true, document.querySelector('.main.akn .gp[data-group=notices] .lk.sa').click()), false)`, 20_000);
      await app.run(`(() => { for (const b of document.querySelectorAll('.main .u-body, .main, .main .mbi-scroll')) b.scrollTop = 0; document.querySelector('.main li[data-notice-id=${J(ids.quoted)}]')?.scrollIntoView({ block: 'nearest' }); return true; })()`);
      await sleep(300);
    };
    const openSheet = async (id) => {
      await app.run(`(document.querySelector('.main li[data-notice-id=${J(id)}] :is(.akno-face, .mbi-face)').click(), true)`);
      await app.until(`!!document.querySelector('.u-sheet.mbi-sheet .mbi-words')`, 10_000);
      // Drawn once it has come in (the sheet slides up): the picture shows it, not its way in.
      await app.until(`(() => { const s = document.querySelector('.u-sheet.mbi-sheet'); return !!s && !s.getAnimations({ subtree: true }).some((a) => a.playState === 'running'); })()`, 5_000);
    };
    const closeSheet = async () => {
      await app.run(`(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true)`);
      await app.until(`!document.querySelector('.u-sheet.mbi-sheet')`, 5_000).catch(() => {});
      await sleep(200);
    };

    for (const theme of ["dark", "light"]) {
      for (const d of DEVICES) {
        const tag = `${d.name} ${theme}`;
        const phone = d.name === "phone";
        await device(d, theme);
        await inbox(phone);
        for (const [k, n] of Object.entries(NOTICES)) {
          const r = await app.run(ROW(ids[k]));
          assert.ok(r, `${tag} ${k}: the row is drawn`);
          assert.equal(r.title, n.title, `${tag} ${k}: the row's title is the heading's words: ${J(r)}`);
          assert.equal(r.preview, n.body, `${tag} ${k}: the preview never opens on the underline: ${J(r)}`);
          assert.doesNotMatch(`${r.title} ${r.preview}`, MARKS, `${tag} ${k}: no underline marks in the row: ${J(r)}`);
        }
        const w = await app.run(ROW(ids.wordless));
        assert.ok(w, `${tag} wordless: the row is drawn`);
        assert.equal(w.title, "Notice", `${tag} wordless: a notice with no words is "Notice": ${J(w)}`);
        if (phone) assert.equal(w.att, "Open notice", `${tag} wordless: its links' line is "Open notice", never "Open notice: Notice": ${J(w)}`);
        await shot(`notice-setext-inbox-${d.name}-${theme}`);

        for (const [k, n] of Object.entries(NOTICES)) {
          await openSheet(ids[k]);
          const s = await app.run(SHEET);
          assert.ok(s, `${tag} ${k}: the sheet is open`);
          assert.equal(s.title, n.title, `${tag} ${k}: the sheet's head is the heading's words: ${J(s)}`);
          assert.equal(s.body, n.body, `${tag} ${k}: the body is the rest, never the underline: ${J(s)}`);
          assert.deepEqual(s.headings, [], `${tag} ${k}: no line of the heading drawn as a heading of its own in the body: ${J(s)}`);
          assert.equal(s.rules, 0, `${tag} ${k}: no underline drawn as a rule in the body: ${J(s)}`);
          assert.equal(s.sideways, false, `${tag} ${k}: the page never scrolls sideways`);
          if (k !== "listed") await shot(`notice-setext-sheet-${k}-${d.name}-${theme}`);
          await closeSheet();
        }
      }
    }

    const errors = app.said.filter((s) => (s.level === "error" && !s.text.startsWith("[network]")) || /PRIMITIVE_IN_EFFECT_CALLBACK|CLEANUP_IN_FORBIDDEN_SCOPE/.test(s.text));
    assert.deepEqual(errors, [], "no errors on the console");
  } finally {
    await app.close();
  }
});
