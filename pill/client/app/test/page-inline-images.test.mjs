// Pictures the hub keeps, drawn in words read with no thread (`Words` `hubImages`): a page an ask brings (inline and in
// Review's Expanded view), a notice, an ask's context, a Markdown deliverable. Only two kinds are ever drawn there: an
// attachment (`pill-att://att_…`), and a wiki's picture (`pill-wiki-asset://was_…`) with the project the words belong to,
// read with that project alone. Anything remote (http, https, //host, data:, blob:) and any file (a relative or absolute
// path, `file:`) is never an <img>, never read: there is no thread to read a file with. An ask's context, in its ledger
// on the ask's own screen, draws them the same way. Words that do not ask for it
// keep dropping every picture, as before. On a page, Add notes picks a picture whole (never opening it), and Review's
// own page only draws its pictures: opening one there would put it in the page's place.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { load } from "./ts.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const cmd = (hub, name, args, thread) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), ...(thread ? ["--as-thread-id", thread] : []), "--data", hub], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20 }).toString());
  } catch (e) {
    throw new Error(`${name} refused: ${String(e.stdout ?? "").slice(0, 800)} ${String(e.stderr ?? "").slice(0, 400)}`);
  }
};
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub], { maxBuffer: 64 << 20 }).toString()).result.map((r) => r.row);
const madeId = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;
const ASSET = /was_[0-9A-HJKMNP-TV-Z]{26}/;
const ATT = "att_01ARZ3NDEKTSV4RRFFQ69G5FA1";
const WAS = "was_01ARZ3NDEKTSV4RRFFQ69G5FA1";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (what) => console.log(`step: ${what}`);

const R = await load("md/imageRef");

test("in words with no thread, only what the hub keeps: an attachment, and a wiki's picture with its project", () => {
  const hub = (u, project = false) => R.imageSrc(u, "hub", project);
  assert.match(hub(`pill-att://${ATT}`), /^#pill-img:/);
  assert.match(hub(ATT), /^#pill-img:/);
  assert.match(hub(`pill-att://${ATT}`, true), /^#pill-img:/);
  assert.equal(hub(`pill-wiki-asset://${WAS}`), null, "a wiki's picture needs the project it belongs to");
  assert.equal(hub(WAS), null);
  assert.match(hub(`pill-wiki-asset://${WAS}`, true), /^#pill-img:/);
  assert.match(hub(`PILL-WIKI-ASSET://${WAS}/`, true), /^#pill-img:/, "the scheme in any case, a trailing slash, as the hub reads it");
  // A file names nothing with no thread to read it with; anything remote is never fetched.
  for (const u of [
    "chart.png",
    "./foo.png",
    "../up.png",
    "/tmp/chart.png",
    "file:///tmp/chart.png",
    "file://localhost/tmp/x.gif",
    "C:\\work\\chart.png",
    "http://example.invalid/t.png",
    "https://example.invalid/pixel.gif",
    "//example.invalid/x.png",
    "data:image/png;base64,iVBORw0KGgo=",
    "blob:http://example.invalid/1b2c",
    "javascript:alert(1)",
    "pill-wiki-asset://was_bad",
    "pill-att://att_bad",
    "pill-att://example.invalid/x.png",
    `#pill-img:${encodeURIComponent("https://example.invalid/x.png")}`,
    "",
  ]) {
    assert.equal(hub(u), null, u);
    assert.equal(hub(u, true), null, u);
  }
  // The other modes are as they were.
  assert.match(R.imageSrc("chart.png"), /^#pill-img:/);
  assert.match(R.imageSrc(`pill-att://${ATT}`, "thread"), /^#pill-img:/);
  assert.equal(R.imageSrc(`pill-wiki-asset://${WAS}`, "thread", true), null, "a reply never draws a wiki's picture");
  assert.match(R.imageSrc(`pill-wiki-asset://${WAS}`, true), /^#pill-img:/);
  assert.equal(R.imageSrc(`pill-att://${ATT}`, "wiki"), null);
  assert.equal(R.imageSrc("chart.png", true), null);
  // `mayDraw` is the one rule, whatever drew the placeholder.
  assert.equal(R.mayDraw({ kind: "file", path: "a.png", name: "a.png", picture: true }, "hub", true), false);
  assert.equal(R.mayDraw({ kind: "att", id: ATT, name: ATT }, "hub"), true);
  assert.equal(R.mayDraw({ kind: "wikiAsset", asset: WAS }, "hub"), false);
  assert.equal(R.mayDraw({ kind: "wikiAsset", asset: WAS }, "hub", true), true);
});

test("every surface that reads words with no thread asks for the hub's pictures, with its project", async () => {
  const { readFileSync } = await import("node:fs");
  const src = (p) => readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../src", p), "utf8");
  // Only the hub's pictures and their project are held here; where notes on a picture go (`noteTo`) is held by
  // inline-image-notes.test.mjs.
  assert.match(src("review/Review.tsx"), /<Words text=\{props\.content\} id=\{props\.id\} class="rp-p pgc" hubImages project=\{props\.project\} stillImages=\{props\.still\}[^>]* \/>/);
  assert.equal((src("review/Review.tsx").match(/project=\{s\(\)\.project\} still \/>/g) ?? []).length, 2, "both of Review's page views: still");
  assert.match(src("asks/PageReview.tsx"), /marks=\{here\(\)\} project=\{project\(\)\}[^>]* \/>/);
  assert.match(src("asks/PageReview.tsx"), /content: r\.content, project: project\(\)(, pageKind: [^}]+)? \}/, "Expand carries the project (and what the page is written in)");
  // A page named in words opens as the Markdown deliverable it is: the surface reads the page, its project with it.
  assert.match(src("attach/entities.ts"), /openDeliverableOverlay\(\{ target: \{ kind: "page", page: id \}/);
  assert.match(src("deliverables/DeliverableView.tsx"), /const project = typeof read\.page\.project === "string" && read\.page\.project \? read\.page\.project : undefined;/);
  assert.match(src("deliverables/adapters/CodeAndDocsAdapter.tsx"), /<Words text=\{p\.text\} hubImages project=\{props\.deliverable\.project \?\? undefined\}[^>]* \/>/);
  assert.match(src("asks/NoticeView.tsx"), /<Words text=\{body\(\)\} id=\{`akn-\$\{props\.id\}-w`\} class="akm" hubImages project=\{str\(n\(\)\.project\) \|\| undefined\}[^>]* \/>/);
  // The ask's own screen: its context in the ledger, Why and each part the agent named, with the ask's project.
  const ledger = src("asks/Ledger.tsx");
  assert.match(ledger, /const project = \(\) => str\(props\.ask\.project\) \|\| undefined;/);
  assert.match(ledger, /<Words text=\{s\.text\} id=\{`\$\{props\.id\}-why-\$\{i\(\)\}`\} class="akm akl-w" hubImages project=\{project\(\)\}[^>]* \/>/);
  assert.match(ledger, /<Words text=\{s\.text\} id=\{`\$\{props\.id\}-s-\$\{i\(\)\}`\} class="akm akl-w" hubImages project=\{project\(\)\}[^>]* \/>/);
  assert.equal((ledger.match(/<Words /g) ?? []).length, (ledger.match(/<Words [^>]*hubImages project=\{project\(\)\}/g) ?? []).length, "every <Words> in the ledger draws the hub's pictures");
  // A page opened as the deliverable it is (`#/page/<id>`, a thread's Expanded page) keeps its project, so
  // CodeAndDocsAdapter draws that project's wiki pictures.
  const view = src("deliverables/DeliverableView.tsx");
  assert.match(view, /const project = typeof read\.page\.project === "string" && read\.page\.project \? read\.page\.project : undefined;/);
  assert.match(view, /id: `page:\$\{t\.page\}`,[^\n]* \.\.\.\(project \? \{ project \} : \{\}\) \}\);/);
});

// ------------------------------------------------------------------ in the app, against a real hub

let app;
let project;
let other;
/** Two pictures in the project's wiki, and one in another project's. */
let before1;
let after1;
let theirs;

/** A picture drawn in the page, as a screenshot in an evidence page would be: its PNG's base64. */
const drawPng = (label, tone) => `(() => {
  const c = document.createElement('canvas'); c.width = 960; c.height = 600;
  const g = c.getContext('2d');
  g.fillStyle = ${J(tone)}; g.fillRect(0, 0, 960, 600);
  g.fillStyle = '#1D1E1B'; g.fillRect(0, 0, 960, 56);
  g.fillStyle = '#F4F4F1'; g.font = '600 28px sans-serif'; g.fillText(${J(label)}, 24, 38);
  g.fillStyle = 'rgba(29,30,27,0.18)';
  for (let i = 0; i < 6; i++) g.fillRect(24, 96 + i * 72, 912 - i * 96, 40);
  return c.toDataURL('image/png').split(',')[1];
})()`;

function upload(hub, project, data, filename, alt) {
  const r = cmd(hub, "wiki.asset_upload", { project, data_base64: data, filename, alt, caption: "" });
  assert.equal(r.ok, true, J(r).slice(0, 600));
  const id = J(r).match(ASSET)?.[0];
  assert.ok(id, `an asset id: ${J(r).slice(0, 600)}`);
  return id;
}

// The app outlives `before`, whose own `t.signal` node:test never aborts, not even as the hook times out: the launch takes
// this one, aborted by `after`, which runs even then (browser-launch-cleanup.test.mjs).
const stop = new AbortController();
before(async () => {
  app = await openApp({ width: 1440, height: 900, signal: stop.signal });
  await app.listen();
  [project, other] = app.world.projects;
  assert.ok(project && other, "two projects");
  before1 = upload(app.hub, project, await app.run(drawPng("Before: Order Types guide", "#E7E7E2")), "before.png", "Before");
  after1 = upload(app.hub, project, await app.run(drawPng("After: Order Types guide", "#D8DCCF")), "after.png", "After");
  theirs = upload(app.hub, other, PNG, "theirs.png", "Theirs");
  await app.until(`typeof __pillWords !== 'undefined'`);
  // Every picture element ever added (even for a moment) inside a test's own host, every attachment read, every wiki
  // picture read (with the wiki it was read with).
  await app.run(`(() => {
    const W = (window.__hw = { imgs: [], att: [], mounts: [] });
    new MutationObserver((ms) => {
      for (const m of ms) for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        for (const i of [n, ...n.querySelectorAll('img')]) if (i.tagName === 'IMG' && i.closest('.hw-host')) W.imgs.push(i.getAttribute('src'));
      }
    }).observe(document.body, { childList: true, subtree: true });
    __pillWords.watchWikiAssets();
    __pillWords.setAttachmentReader(async (thread, id) => { W.att.push({ thread, id }); return Uint8Array.from(atob(${J(PNG)}), (c) => c.charCodeAt(0)); });
    W.mount = (text, opts = {}) => {
      const host = document.createElement('div');
      host.className = 'hw-host';
      host.style.cssText = 'position:fixed;inset:0;overflow:auto;z-index:5;background:var(--u-ground)';
      (document.querySelector('.pd') ?? document.body).append(host);
      const m = __pillWords.mount(host, { text, ...opts });
      W.mounts.push({ host, ...m, close() { m.stop(); host.remove(); } });
      return host;
    };
    W.clear = () => { for (const m of W.mounts) m.close(); W.mounts = []; __pillWords.resetImageCache(); W.imgs.length = 0; W.att.length = 0; window.__wikiAsked.length = 0; };
    return true;
  })()`);
});
after(async () => {
  await app?.run(`(__pillWords.setAttachmentReader(null), __pillWords.resetImageCache(), true)`).catch(() => {});
  await app?.close();
  stop.abort();
});

const host = `__hw.mounts[__hw.mounts.length - 1].host`;
const drawnIn = (scope) => `[...${scope}.querySelectorAll('img.limg-i')].filter((i) => i.complete && i.naturalWidth > 0)`;
/** Every picture said to be unavailable: its tile (`.limg-err`), or only its words inside a link or drawn still (`.limg-x`). */
const REFUSED = ".limg-err, .limg-x";
/** What each tile says: the picture's name, why it is not shown, and what can be done. */
const refusedIn = (scope) => `[...${scope}.querySelectorAll('${REFUSED}')].map((t) => [t.querySelector('.limg-err-n')?.textContent, t.querySelector('.limg-err-s')?.textContent, [...t.querySelectorAll('button')].map((b) => b.textContent)])`;
const MIXED = (wiki, foreign) =>
  [
    `![Before](pill-wiki-asset://${wiki})`,
    `![Foreign](pill-wiki-asset://${foreign})`,
    `![Kept](pill-att://${ATT})`,
    "![Local](chart.png)",
    "![Relative](./foo.png)",
    "![Absolute](file:///tmp/chart.png)",
    "![Remote](https://example.invalid/pixel.gif)",
    "![Data](data:image/png;base64,iVBORw0KGgo=)",
    "![Blob](blob:http://example.invalid/1b2c)",
    '<img src="https://example.invalid/raw.gif">',
    "",
    "end.",
  ].join("\n\n");

test("words with hubImages draw the project's wiki pictures and kept attachments, and nothing else", async () => {
  await app.run(`(__hw.clear(), __hw.mount(${J(MIXED(before1, theirs))}, { hubImages: true, project: ${J(project)} }), true)`);
  await app.until(`${drawnIn(host)}.length === 2 && ${host}.querySelectorAll('${REFUSED}').length === 1`, 20_000);
  await sleep(500);
  const got = await app.run(`(() => ({
    drawn: ${drawnIn(host)}.map((i) => [i.alt, i.getAttribute('src').slice(0, 5)]),
    holders: [...${host}.querySelectorAll('[data-limg]')].map((h) => h.dataset.alt),
    refused: ${refusedIn(host)},
    buttons: [...${host}.querySelectorAll('button.limg-b')].map((b) => b.getAttribute('aria-label')),
    imgs: __hw.imgs.filter((s) => !s.startsWith('blob:')),
    att: __hw.att,
    wiki: window.__wikiAsked,
    remote: performance.getEntriesByType('resource').filter((e) => /example\\.invalid/.test(e.name)).map((e) => e.name),
    root: ${host}.querySelector('.pz-w').className,
  }))()`);
  assert.deepEqual(got.drawn, [["Before", "blob:"], ["Kept", "blob:"]]);
  assert.deepEqual(got.holders, ["Before", "Foreign", "Kept"], "no placeholder for a file or anything remote");
  assert.deepEqual(got.refused, [["Foreign", "Preview unavailable", ["Retry"]]], "another project's picture: the hub refuses it, said by its tile, never why in the hub's words");
  assert.deepEqual(got.buttons, ["Open Before", "Open Kept"]);
  assert.deepEqual(got.imgs, [], "every <img> from a blob: address, never remote, not even for a moment");
  assert.deepEqual(got.att, [{ thread: "", id: ATT }], "an attachment read with no thread: as the member may see it");
  assert.ok(got.wiki.length >= 2 && got.wiki.every(([w]) => w === project), `every wiki read names the words' project: ${J(got.wiki)}`);
  assert.deepEqual(new Set(got.wiki.map(([, a]) => a)), new Set([before1, theirs]));
  assert.deepEqual(got.remote, [], "nothing remote fetched");
  assert.match(got.root, /\bpz-hi\b/);
  // A picture wider than the column fits it, as in a reply.
  const [img, col] = await app.run(`[${host}.querySelector('img.limg-i').getBoundingClientRect().width, ${host}.querySelector('.pz-w').getBoundingClientRect().width]`);
  assert.ok(img <= col + 0.5, `${img} in ${col}`);
});

test("with no project, a wiki's picture is dropped and never read; an attachment is still drawn", async () => {
  await app.run(`(__hw.clear(), __hw.mount(${J(MIXED(before1, theirs))}, { hubImages: true }), true)`);
  await app.until(`${drawnIn(host)}.length === 1`, 20_000);
  await sleep(500);
  const got = await app.run(`({ drawn: ${drawnIn(host)}.map((i) => i.alt), holders: ${host}.querySelectorAll('[data-limg]').length, refused: ${host}.querySelectorAll('${REFUSED}').length, wiki: window.__wikiAsked.length, text: ${host}.textContent.includes('unavailable') })`);
  assert.deepEqual(got, { drawn: ["Kept"], holders: 1, refused: 0, wiki: 0, text: false });
});

test("words that do not ask for the hub's pictures still draw none (a notice in the list, a board post)", async () => {
  await app.run(`(__hw.clear(), __hw.mount(${J(MIXED(before1, theirs))}, { project: ${J(project)} }), true)`);
  await app.until(`${host}.textContent.includes('end.')`, 15_000);
  await sleep(600);
  assert.deepEqual(await app.run(`({ imgs: __hw.imgs, holders: ${host}.querySelectorAll('[data-limg], ${REFUSED}').length, att: __hw.att.length, wiki: window.__wikiAsked.length, cls: ${host}.querySelector('.pz-w').classList.contains('pz-hi') })`), {
    imgs: [],
    holders: 0,
    att: 0,
    wiki: 0,
    cls: false,
  });
});

test("stillImages: each picture only drawn, framed, with no button to open it", async () => {
  await app.run(`(__hw.clear(), __hw.mount(${J(`![Before](pill-wiki-asset://${before1})\n\n![Kept](pill-att://${ATT})`)}, { hubImages: true, project: ${J(project)}, stillImages: true }), true)`);
  await app.until(`${drawnIn(host)}.length === 2`, 20_000);
  const got = await app.run(`({ buttons: ${host}.querySelectorAll('button').length, framed: [...${host}.querySelectorAll('.limg-l img.limg-i')].map((i) => [i.alt, getComputedStyle(i).borderTopWidth]), captions: [...${host}.querySelectorAll('.limg-c')].map((c) => [c.textContent, c.getAttribute('aria-hidden')]) })`);
  assert.deepEqual({ buttons: got.buttons, framed: got.framed }, { buttons: 0, framed: [["Before", "1px"], ["Kept", "1px"]] });
  assert.ok(got.captions.some(([t]) => t === "Before"), J(got.captions));
  assert.ok(got.captions.every(([, hidden]) => hidden === "true"), `a caption that only repeats the picture's alt is read once: ${J(got.captions)}`);
});

// ------------------------------------------------------------------ a page an ask brings, inline and Expanded

/** Opens an ask from the Inbox's list, as the member does. */
async function inFocus(title, ready = ".main.akv .pgr") {
  const all = rows(app.hub, "ask").filter((x) => x.title === title);
  const a = all.find((x) => x.state === "open") ?? all[0];
  const list = `__pill.go({ project: ${J(a?.project ?? null)}, screen: { kind: "needs" } })`;
  await app.run(list);
  const row = `[...document.querySelectorAll('.main .ar')].find((r) => r.querySelector('.l1 .pal-t')?.textContent === ${J(title)})`;
  await app.until(`(() => { if (!document.querySelector('.main.akn')) ${list}; for (const b of document.querySelectorAll('.main .gp h2 .fw[aria-expanded=false]')) b.click(); for (const b of document.querySelectorAll('.main .gp .sa')) b.click(); return !!${row}; })()`, 20_000);
  await app.run(`${row}.scrollIntoView({ block: 'center' }); ${row}.click()`);
  await app.until(`!!document.querySelector(${J(ready)})`, 15_000);
}

const PAGE = (a, b) => ["# Order Types guide: before and after", "", "The prototype, before the change:", "", `![Before](pill-wiki-asset://${a})`, "", "And after it:", "", `![After](pill-wiki-asset://${b})`, "", "Both at 1440."].join("\n");

test("a page an ask brings draws its screenshots inline and Expanded; Add notes picks one whole and never opens it", async () => {
  await app.run(`(__hw.clear(), true)`);
  const thread = madeId(cmd(app.hub, "thread.create", { project, title: "Evidence run" }));
  assert.ok(thread, "the thread");
  const page = madeId(cmd(app.hub, "page.create", { project, title: "Order Types guide", kind: "markdown", content: PAGE(before1, after1) }));
  assert.ok(page, "the page");
  const TITLE = "Check the Order Types guide";
  cmd(app.hub, "ask.raise", { thread, title: TITLE, context: "Before and after, for you to check.", parts: [{ kind: "page", page }] });
  assert.ok(rows(app.hub, "ask").some((a) => a.title === TITLE && a.state === "open"), "the ask");

  step("inline: both screenshots drawn in the page's frame, each a button that opens it");
  await inFocus(TITLE);
  const pgr = `document.querySelector('.main.akv .pgr')`;
  await app.until(`${drawnIn(pgr)}.length === 2`, 20_000);
  assert.deepEqual(await app.run(`${drawnIn(pgr)}.map((i) => i.alt)`), ["Before", "After"]);
  assert.deepEqual(await app.run(`[...${pgr}.querySelectorAll('button.limg-b')].map((b) => b.getAttribute('aria-label'))`), ["Open Before", "Open After"]);
  assert.ok(
    await app.run(`(() => { const f = ${pgr}.querySelector('.pgr-c'), i = ${pgr}.querySelector('img.limg-i'); return i.getBoundingClientRect().width <= f.clientWidth + 0.5; })()`),
    "a screenshot fits the page's frame",
  );

  step("Add notes, then the picture: a note on the picture whole, and no Review opened");
  await app.run(`[...${pgr}.querySelectorAll('.pgr-a button')].find((b) => b.textContent.includes('Add notes')).click()`);
  await app.until(`${pgr}.querySelector('.pgr-c.on')`);
  assert.equal(await app.run(`getComputedStyle(${pgr}.querySelector('button.limg-b')).cursor`), "crosshair", "picking, a picture shows the page's crosshair, not the open-picture cursor");
  await app.run(`${pgr}.querySelector('img.limg-i').scrollIntoView({ block: 'center' })`);
  await app.run(`${pgr}.querySelector('img.limg-i').click()`);
  await app.until(`!!${pgr}.querySelector('.pgr-cb')`, 5_000);
  await sleep(300);
  // The note box open, picking is paused (PickPage off) and a picture opens again: zoom-in, not the crosshair.
  assert.equal(await app.run(`getComputedStyle(${pgr}.querySelector('button.limg-b')).cursor`), "zoom-in", "a note box open: the picture's own cursor");
  const picked = await app.run(`({ where: ${pgr}.querySelector('.pgr-cb')?.innerText ?? '', review: !!document.querySelector('.rvx') })`);
  assert.equal(picked.review, false, "picking a picture never opens it");
  assert.match(picked.where, /picture, “Before”/, picked.where);
  // Written and kept: the note is on the picture's placeholder, found again where it is drawn.
  await app.run(`(() => { const f = ${pgr}.querySelector('.pgr-cb textarea'); const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(f), 'value').set; set.call(f, 'Spacing is off here'); f.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`);
  await app.run(`[...${pgr}.querySelectorAll('.pgr-cb button')].find((b) => b.textContent.trim() === 'Add note').click()`);
  await app.until(`!${pgr}.querySelector('.pgr-cb') && ${pgr}.querySelectorAll('.pgn li').length === 1`, 10_000);
  // Kept on the page: on the picture's placeholder, never the <img> drawn inside it, so it is found again however the
  // picture is drawn (still loading, drawn, or unavailable).
  const notes = await app.run(`__pill.the().page(${J(page)}).then((g) => g.notes ?? [])`);
  const anchor = notes.map((n) => (typeof n.anchor === "string" ? JSON.parse(n.anchor || "null") : n.anchor)).find(Boolean);
  assert.ok(anchor, J(notes).slice(0, 400));
  assert.equal(anchor.on, "element");
  assert.match(anchor.selector, /(^|> )span(:nth-of-type\(\d+\))?$/, `the placeholder: ${anchor.selector}`);
  assert.match(anchor.html, /^<span class="limg"/);
  assert.equal(anchor.quote, "Before");
  await app.run(`[...${pgr}.querySelectorAll('.pgr-a button')].find((b) => b.textContent.includes('Finish notes')).click()`);
  await app.until(`!${pgr}.querySelector('.pgr-c.on')`);
  assert.equal(await app.run(`getComputedStyle(${pgr}.querySelector('button.limg-b')).cursor`), "zoom-in", "not noting, a picture opens: zoom-in");

  step("not noting, a tap opens the screenshot in the Deliverable Overlay; closed, the ask is where it was");
  await app.run(`${pgr}.querySelector('button.limg-b').click()`);
  await app.until(`(() => { const i = document.querySelector('.dlo img.dla-img'); return !!i && i.complete && i.naturalWidth > 0; })()`, 10_000);
  assert.match(await app.run(`document.querySelector('.dlo .dlv-title')?.textContent ?? ''`), /^Before(\.[a-z]+)?$/);
  assert.equal(await app.run(`!!document.querySelector('.rvx')`), false, "never the legacy Review");
  await app.run(`document.querySelector('.dlo .dlo-done').click()`);
  await app.until(`!document.querySelector('.dlo') && !!document.querySelector('.main.akv .pgr')`);

  step("Expanded: the page full size, its screenshots drawn still (opening one would replace the page)");
  await app.run(`[...${pgr}.querySelectorAll('.pgr-a button')].find((b) => b.textContent.includes('Expand')).click()`);
  await app.until(`${drawnIn("document.querySelector('.rvx .rvpg')")}.length === 2`, 20_000);
  const full = await app.run(`(() => { const r = document.querySelector('.rvx'); return { buttons: r.querySelectorAll('.rvpg button.limg-b').length, alts: [...r.querySelectorAll('.rvpg img.limg-i')].map((i) => i.alt), max: getComputedStyle(r.querySelector('.rvpg img.limg-i')).maxHeight }; })()`);
  assert.deepEqual(full.alts, ["Before", "After"]);
  assert.equal(full.buttons, 0);
  assert.notEqual(full.max, "480px", "full size, taller than inline");
  await app.run(`document.querySelector('.rvx .rvpg img.limg-i').click()`);
  await sleep(300);
  assert.equal(await app.run(`!!document.querySelector('.rvx .rvpg') && !document.querySelector('.rvx img.rvi')`), true, "a tap keeps the page in Review");
  step("Expanded, Add notes picks the picture whole there too");
  assert.equal(await app.run(`[...document.querySelectorAll('.rvx .rvh button')].filter((b) => b.textContent.includes('Add notes')).length`), 1, "Review's page offers Add notes");
  await app.run(`[...document.querySelectorAll('.rvx .rvh button')].find((b) => b.textContent.includes('Add notes')).click()`);
  await app.until(`!!document.querySelector('.rvx .rvpg.on')`, 5_000);
  assert.equal(await app.run(`getComputedStyle(document.querySelector('.rvx .rvpg.on img.limg-i')).cursor`), "crosshair");
  await app.run(`document.querySelectorAll('.rvx .rvpg img.limg-i')[1].click()`);
  await app.until(`/picture, “After”/.test(document.querySelector('.rvx')?.innerText ?? '')`, 5_000);
  assert.equal(await app.run(`!document.querySelector('.rvx img.rvi')`), true, "picking a picture in Review keeps the page");
  await app.run(`document.querySelector('.rvh button[aria-label="Close"]').click()`);
  await app.until(`!document.querySelector('.rvx')`);
});

test("an ask's context, in its ledger, draws the project's screenshots and drops a remote picture", async () => {
  await app.run(`(__hw.clear(), true)`);
  const thread = madeId(cmd(app.hub, "thread.create", { project, title: "Context run" }));
  assert.ok(thread, "the thread");
  const TITLE = "Check the context screenshots";
  const context = [
    "The list ran past the frame; here it is before the change.",
    "",
    `![Before](pill-wiki-asset://${before1})`,
    "",
    "![Remote](https://example.invalid/ctx.png)",
    "",
    `![Theirs](pill-wiki-asset://${theirs})`,
    "",
    "## After the change",
    "",
    `![After](pill-wiki-asset://${after1})`,
  ].join("\n");
  cmd(app.hub, "ask.raise", { thread, title: TITLE, context, parts: [{ kind: "text", question: "Does it look right?" }] });
  await inFocus(TITLE, ".main.akv .akl");
  const akl = `document.querySelector('.main.akv .akl')`;
  await app.until(`${drawnIn(akl)}.length === 2 && ${akl}.querySelectorAll('${REFUSED}').length === 1`, 20_000);
  await sleep(500);
  const got = await app.run(`(() => {
    const dl = ${akl};
    return {
      rows: [...dl.querySelectorAll(':scope > .akl-r')].map((r) => [r.querySelector('dt').textContent, ${drawnIn("r")}.map((i) => i.alt)]),
      srcs: ${drawnIn("dl")}.map((i) => i.getAttribute('src').slice(0, 5)),
      holders: [...dl.querySelectorAll('[data-limg]')].map((h) => h.dataset.alt),
      refused: ${refusedIn("dl")},
      remote: dl.querySelectorAll('img[src*="example.invalid"], [data-alt="Remote"]').length + performance.getEntriesByType('resource').filter((e) => /example\\.invalid\\/ctx/.test(e.name)).length,
      fits: ${drawnIn("dl")}.every((i) => { const r = i.getBoundingClientRect(), d = i.closest('dd').getBoundingClientRect(); return r.left >= d.left - 0.5 && r.right <= d.right + 0.5; }),
      sideways: document.scrollingElement.scrollWidth > innerWidth + 1 || [...dl.querySelectorAll('dd')].some((d) => d.scrollWidth > d.clientWidth + 1),
      wiki: window.__wikiAsked,
      tag: dl.tagName,
    };
  })()`);
  assert.equal(got.tag, "DL");
  assert.deepEqual(got.rows, [["Why", ["Before"]], ["After the change", ["After"]]], "Why and the named part each draw their own screenshot");
  assert.deepEqual(got.srcs, ["blob:", "blob:"]);
  assert.deepEqual(got.holders, ["Before", "Theirs", "After"], "no placeholder for the remote picture");
  assert.deepEqual(got.refused, [["Theirs", "Preview unavailable", ["Retry"]]], "another project's picture: refused by the hub");
  assert.equal(got.remote, 0, "the remote picture is dropped, never fetched");
  assert.equal(got.fits, true, "each screenshot inside its row");
  assert.equal(got.sideways, false, "nothing scrolls sideways");
  assert.ok(got.wiki.length >= 3 && got.wiki.every(([w]) => w === project), `every wiki read names the ask's project: ${J(got.wiki)}`);
  assert.deepEqual(await app.run(`[...${akl}.querySelectorAll('button.limg-b')].map((b) => b.getAttribute('aria-label'))`), ["Open Before", "Open After"]);
  // Each label stands over its own words, on their left edge, at every width: close above them, never over them or
  // beside them. The same whether the words open with text (Why) or with a picture (After the change).
  const align = await app.run(`(() => {
    const at = (label) => { const r = [...${akl}.querySelectorAll(':scope > .akl-r')].find((x) => x.querySelector('dt').textContent === label); const dt = r.querySelector('dt').getBoundingClientRect(), dd = r.querySelector('dd').getBoundingClientRect(), pic = ${drawnIn("r")}[0].getBoundingClientRect(); return { gap: dd.top - dt.bottom, left: dd.left - dt.left, pic: pic.top - dt.bottom }; };
    return { width: innerWidth, why: at('Why'), after: at('After the change') };
  })()`);
  assert.ok(align.width > 620, `desktop: ${align.width}`);
  for (const row of [align.why, align.after]) {
    assert.ok(row.gap >= 0 && row.gap <= 12, `the label just over its words: ${J(align)}`);
    assert.ok(Math.abs(row.left) <= 0.5, `the label on its words' left edge: ${J(align)}`);
  }
  assert.ok(align.after.pic >= 0 && align.after.pic <= 16, `a picture-first row: the label just over its picture: ${J(align)}`);
});

test("a notice draws the screenshots it names from its project's wiki", async () => {
  const thread = madeId(cmd(app.hub, "thread.create", { project, title: "Notice run" }));
  const key = `shots-${Date.now()}`;
  const posted = cmd(app.hub, "notice.post", { project, thread, key, text: `The guide is fixed\n\nBefore and after:\n\n![Before](pill-wiki-asset://${before1})\n\n![Remote](https://example.invalid/n.png)` }, thread);
  const notice = { id: J(posted).match(/ntc_[0-9A-HJKMNP-TV-Z]{26}/)?.[0] ?? rows(app.hub, "notice").find((n) => n.key === key)?.id };
  assert.ok(notice.id, `the notice: ${J(posted).slice(0, 600)}`);
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs", notice: ${J(notice.id)} } })`);
  const words = `document.querySelector('.akn-words')`;
  await app.until(`!!${words} && ${drawnIn(words)}.length === 1`, 20_000);
  assert.deepEqual(await app.run(`${drawnIn(words)}.map((i) => i.alt)`), ["Before"]);
  assert.equal(await app.run(`${words}.querySelectorAll('img[src*="example.invalid"], [data-alt="Remote"]').length`), 0);
});

test("drawing the pictures said nothing wrong: no error from the page, none about an owner", async () => {
  const bad = app.said.filter((s) => s.level === "error" && /PRIMITIVE_IN|owner|LocalImage|limg|imageRef|PickPage|Words/i.test(s.text));
  assert.deepEqual(bad, []);
});
