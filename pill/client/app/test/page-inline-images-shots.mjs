// Layer 3 shots for pictures the hub keeps, drawn in words with no thread: an evidence page an ask brings (inline, and
// Expanded in Review), a notice, and an ask's context in its ledger, at Desktop 1440x900 (mouse), Tablet 834x1194 (coarse) and Phone 390x844 (coarse),
// in Dark and in Light. Each shot is checked: every screenshot drawn (decoded, from a blob: address), each fits the
// width it is drawn in, nothing scrolls sideways, and Review's page draws them with no button to open them.
//
//   CHROME=… [SHOTS=inline,expanded,notice,ledger] node pill/client/app/test/page-inline-images-shots.mjs <out-dir>
//
// SHOTS names the surfaces shot (all four when left out): `SHOTS=ledger` shoots only the ask's ledger.
//
// Needs the release hub (target/release/pill-hub) and the built app. Exits 1 when any check fails.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const OUT = resolve(process.argv[2] || "/tmp/page-inline-images-shots");
const SURFACES = new Set((process.env.SHOTS || "inline,expanded,notice,ledger").split(",").map((x) => x.trim()).filter(Boolean));
const want = (s) => SURFACES.has(s);
mkdirSync(OUT, { recursive: true });
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const cmd = (hub, name, args, thread) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), ...(thread ? ["--as-thread-id", thread] : []), "--data", hub], { maxBuffer: 64 << 20 }).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub], { maxBuffer: 64 << 20 }).toString()).result.map((r) => r.row);
const madeId = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const THEMES = [
  ["dark", "ink"],
  ["light", "paper"],
];

const drawPng = (label, tone) => `(() => {
  const c = document.createElement('canvas'); c.width = 1440; c.height = 900;
  const g = c.getContext('2d');
  g.fillStyle = ${J(tone)}; g.fillRect(0, 0, 1440, 900);
  g.fillStyle = '#1D1E1B'; g.fillRect(0, 0, 1440, 72);
  g.fillStyle = '#F4F4F1'; g.font = '600 34px sans-serif'; g.fillText(${J(label)}, 32, 48);
  g.fillStyle = 'rgba(29,30,27,0.16)';
  g.fillRect(32, 112, 300, 756);
  for (let i = 0; i < 8; i++) g.fillRect(364, 112 + i * 92, 1044 - (i % 3) * 180, 56);
  return c.toDataURL('image/png').split(',')[1];
})()`;

const app = await openApp({ width: 1440, height: 900 });
await app.listen();
const manifest = { shots: [], failures: [] };
let failed = 0;
try {
  const project = app.world.projects[0];
  const up = async (label, tone, filename, alt) => {
    const r = cmd(app.hub, "wiki.asset_upload", { project, data_base64: await app.run(drawPng(label, tone)), filename, alt, caption: "" });
    const id = J(r).match(/was_[0-9A-HJKMNP-TV-Z]{26}/)?.[0];
    assert.ok(id, J(r).slice(0, 400));
    return id;
  };
  const before = await up("Before: Order Types guide", "#E7E7E2", "before.png", "Before");
  const after = await up("After: Order Types guide", "#D8DCCF", "after.png", "After");
  const thread = madeId(cmd(app.hub, "thread.create", { project, title: "Evidence run" }));
  const page = madeId(
    cmd(app.hub, "page.create", {
      project,
      title: "Order Types guide: prototype parity, before and after",
      kind: "markdown",
      content: ["# Order Types guide: before and after", "", "The prototype, before the change. The type list ran past the frame.", "", `![Before](pill-wiki-asset://${before})`, "", "After it: the list wraps inside the frame, the spacing matches #450.", "", `![After](pill-wiki-asset://${after})`, "", "Both at 1440, Dark."].join("\n"),
    }),
  );
  const TITLE = "Check the Order Types guide";
  cmd(app.hub, "ask.raise", { thread, title: TITLE, context: "Before and after, for you to check.", parts: [{ kind: "page", page }] });
  const key = "order-types-shots";
  const posted = cmd(app.hub, "notice.post", { project, thread, key, text: `The Order Types guide is fixed\n\nBefore and after, at 1440:\n\n![Before](pill-wiki-asset://${before})\n\n![After](pill-wiki-asset://${after})` }, thread);
  const notice = { id: J(posted).match(/ntc_[0-9A-HJKMNP-TV-Z]{26}/)?.[0] ?? rows(app.hub, "notice").find((n) => n.key === key)?.id };
  assert.ok(notice.id, `the notice: ${J(posted).slice(0, 600)}`);
  const ask = rows(app.hub, "ask").find((a) => a.title === TITLE);
  assert.ok(ask, "the ask");
  // An ask whose own context carries the screenshots: Why (with a remote picture, dropped) and a part it named.
  const CONTEXT_TITLE = "Check the Order Types guide's context";
  cmd(app.hub, "ask.raise", {
    thread,
    title: CONTEXT_TITLE,
    context: [
      "The type list ran past the frame on the prototype. Before the change:",
      "",
      `![Before](pill-wiki-asset://${before})`,
      "",
      "![Remote](https://example.invalid/ctx.png)",
      "",
      "## After the change",
      "",
      `![After](pill-wiki-asset://${after})`,
      "",
      "The list wraps inside the frame, the spacing matches #450.",
    ].join("\n"),
    parts: [{ kind: "text", question: "Does the list sit right now?" }],
  });
  const contextAsk = rows(app.hub, "ask").find((a) => a.title === CONTEXT_TITLE);
  assert.ok(contextAsk, "the context ask");

  const check = async (shot, scope, { still = false, n = 2, ledger = false } = {}) => {
    const m = await app.run(`(() => {
      const s = ${scope};
      if (!s) return { missing: true };
      const imgs = [...s.querySelectorAll('img.limg-i')];
      const fits = imgs.map((i) => { const r = i.getBoundingClientRect(), p = i.closest('.pz-w').getBoundingClientRect(); return r.width <= p.width + 0.5 && r.right <= innerWidth + 0.5; });
      return {
        drawn: imgs.filter((i) => i.complete && i.naturalWidth > 0 && i.getAttribute('src').startsWith('blob:')).length,
        fits: fits.every(Boolean),
        buttons: s.querySelectorAll('button.limg-b').length,
        sideways: document.scrollingElement.scrollWidth > innerWidth + 1,
        pointer: matchMedia('(pointer: coarse)').matches ? 'coarse' : 'fine',
        mode: document.documentElement.dataset.mode,
        sizes: imgs.map((i) => { const r = i.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }),
        ...(${J(ledger)} ? {
          dl: s.tagName === 'DL' && s.classList.contains('akl'),
          inRows: imgs.every((i) => { const d = i.closest('.akl-r > dd'), r = i.getBoundingClientRect(), b = d?.getBoundingClientRect(); return !!d && r.left >= b.left - 0.5 && r.right <= b.right + 0.5; }),
          ddOver: [...s.querySelectorAll('.akl-r > dd')].some((d) => d.scrollWidth > d.clientWidth + 1),
          remote: s.querySelectorAll('img[src*="example.invalid"], [data-alt="Remote"]').length,
          // Each row's label against its words: [label, dt top - dd top, the row picture-first]. Side by side (a 112px
          // label column) a picture-first row's label stands at its top; stacked (phone), the label is above anyway.
          rows: [...s.querySelectorAll(':scope > .akl-r')].map((r) => { const dt = r.querySelector('dt').getBoundingClientRect(), dd = r.querySelector('dd').getBoundingClientRect(); return [r.querySelector('dt').textContent, Math.round(dt.top - dd.top), !!r.querySelector(':scope > dd > .akl-w > :first-child > .limg:first-child'), Math.round(dt.left) < Math.round(dd.left)]; }),
        } : {}),
      };
    })()`);
    const bad = [];
    if (m.missing) bad.push("surface missing");
    else {
      if (m.drawn !== n) bad.push(`drawn ${m.drawn}/${n}`);
      if (!m.fits) bad.push("a picture wider than its column");
      if (m.sideways) bad.push("sideways scroll");
      if (still && m.buttons) bad.push(`${m.buttons} open buttons in Review's page`);
      if (!still && m.buttons !== n) bad.push(`buttons ${m.buttons}/${n}`);
      if (ledger) {
        if (!m.dl) bad.push("not in <dl class=akl>");
        if (!m.inRows) bad.push("a picture outside its row's <dd>");
        if (m.ddOver) bad.push("a row's <dd> overflows");
        if (m.remote) bad.push("the remote picture is there");
        const after = (m.rows ?? []).find(([l]) => l === "After the change");
        if (!after || !after[2]) bad.push("the After row is not picture-first");
        else if (after[3] && Math.abs(after[1]) > 12) bad.push(`the After row's label is ${after[1]}px off its picture's top`);
        const why = (m.rows ?? []).find(([l]) => l === "Why");
        if (!why || why[2]) bad.push("the Why row is not text-first");
        else if (why[3] && Math.abs(why[1]) > 12) bad.push(`the Why label is ${why[1]}px off its first line`);
      }
    }
    manifest.shots.push({ shot, ...m, bad });
    if (bad.length) {
      failed++;
      manifest.failures.push({ shot, bad });
    }
    console.log(`${bad.length ? "FAIL" : "ok  "} ${shot} ${J(m)}`);
  };

  let touched = false;
  for (const f of FRAMES) {
    for (const [theme, mode] of THEMES) {
      if (!f.finger && touched) {
        await app.renew();
        touched = false;
      }
      await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 2, mobile: f.finger });
      if (f.finger) {
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        touched = true;
      }
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .main')`, 30_000);
      const tag = `${f.name}-${theme}`;

      // The ask, on its own screen: the page inline, scrolled to its first screenshot.
      const pgr = `document.querySelector('.main .pgr')`;
      if (want("inline") || want("expanded")) {
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs", ask: ${J(ask.id)} } })`);
        await app.until(`!!${pgr} && [...${pgr}.querySelectorAll('img.limg-i')].filter((i) => i.complete && i.naturalWidth > 0).length === 2`, 30_000);
      }
      if (want("inline")) {
        await app.run(`(() => { const i = ${pgr}.querySelector('.limg'); i.scrollIntoView({ block: 'start' }); ${pgr}.querySelector('.pgr-c').scrollTop = Math.max(0, i.offsetTop - 48); ${pgr}.scrollIntoView({ block: 'start' }); return true; })()`);
        await sleep(500);
        await app.shot(join(OUT, `page-inline-${tag}.png`));
        await check(`page-inline-${tag}`, pgr);
      }

      // Expanded: Review's own page, full size.
      if (want("expanded")) {
        await app.run(`[...${pgr}.querySelectorAll('.pgr-a button')].find((b) => b.textContent.includes('Expand')).click()`);
        await app.until(`[...(document.querySelector('.rvx .rvpg')?.querySelectorAll('img.limg-i') ?? [])].filter((i) => i.complete && i.naturalWidth > 0).length === 2`, 30_000);
        await sleep(500);
        await app.shot(join(OUT, `page-expanded-${tag}.png`));
        await check(`page-expanded-${tag}`, `document.querySelector('.rvx .rvpg')`, { still: true });
        await app.run(`document.querySelector('.rvh button[aria-label="Close"]').click()`);
        await app.until(`!document.querySelector('.rvx')`);
      }

      // The notice.
      if (want("notice")) {
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs", notice: ${J(notice.id)} } })`);
        const words = `document.querySelector('.akn-words')`;
        await app.until(`!!${words} && [...${words}.querySelectorAll('img.limg-i')].filter((i) => i.complete && i.naturalWidth > 0).length === 2`, 30_000);
        await app.run(`${words}.scrollIntoView({ block: 'start' })`);
        await sleep(500);
        await app.shot(join(OUT, `notice-${tag}.png`));
        await check(`notice-${tag}`, words);
      }

      // The ask whose own context carries the screenshots: its ledger, scrolled to the first one.
      if (want("ledger")) {
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs", ask: ${J(contextAsk.id)} } })`);
        const akl = `document.querySelector('.main .akl')`;
        await app.until(`!!${akl} && [...${akl}.querySelectorAll('img.limg-i')].filter((i) => i.complete && i.naturalWidth > 0).length === 2`, 30_000);
        await app.run(`${akl}.scrollIntoView({ block: 'start' })`);
        await sleep(500);
        await app.shot(join(OUT, `ledger-${tag}.png`));
        await check(`ledger-${tag}`, akl, { ledger: true });
      }
    }
  }
} catch (e) {
  failed++;
  manifest.failures.push({ shot: "run", bad: [String(e?.stack ?? e).slice(0, 1200)] });
  console.error(e);
} finally {
  writeFileSync(join(OUT, "manifest.json"), J(manifest, null, 2));
  await app.close();
}
console.log(`${manifest.shots.length} shots, ${failed} failing`);
process.exit(failed ? 1 : 0);
