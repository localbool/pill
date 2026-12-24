// Two layout faults the owner caught on hub.tail, held against coming back:
//
// 1. An approval's Does / Where / Undo values squeezed into a 52px strip. `.kv div` (a descendant selector) also
//    made the markdown root inside each <dd> a 52px | 1fr grid, so the words sat in its first track and broke
//    mid-word ("Restart / s one"). Every value must use its column: as wide as its <dd> (or the prose measure),
//    and a short value on one line.
// 2. "Part ofCompanion app v1": with a task open, `.lh>.q{display:flex}` turned the "Part of" line into a flex
//    row, which dropped the space before the link and lined the label up with the top of the 32px button, not its
//    words. The label and the link must have a gap and share a baseline, on desktop and phone, in every layout,
//    and a tap in the padding band above or below the link's words (its ::before hit area) must land on the link.
// 3. The same approval facts on a large ask (one that brings a link), on its own screen (Asks v2
//    Focus, `.main.akv`), opened from Needs you and by its thread card's "Read it all", with its link listed under
//    Attached inside the column and nothing running past the screen or the column. One track each, as wide as their column.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());

/** Every visible approval value: its <dd>'s width, its words' block width, and how many lines its words take. */
const VALUES = (root = "") => `[...document.querySelectorAll('${root} .kv > div > dd')].filter((dd) => dd.getBoundingClientRect().width).map((dd) => {
  const words = dd.querySelector('p') || dd;
  const range = document.createRange();
  range.selectNodeContents(words);
  const lines = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size;
  const inner = dd.firstElementChild;
  return { text: dd.textContent.trim(), dd: dd.getBoundingClientRect().width, words: words.getBoundingClientRect().width, lines, tracks: inner && getComputedStyle(inner).display.includes('grid') ? getComputedStyle(inner).gridTemplateColumns.split(' ').length : 1 };
})`;

/** The "Part of" line: the gap between the label's last glyph and the link's words, and how far their baselines differ. */
const PART_OF = `(() => {
  const p = [...document.querySelectorAll('.pto')].find((e) => e.getBoundingClientRect().width);
  if (!p) return null;
  const link = p.querySelector('.ln');
  link.scrollIntoView({ block: 'center' });
  const label = p.firstChild;
  const lr = document.createRange();
  lr.setStart(label, 0);
  lr.setEnd(label, label.textContent.trimEnd().length);
  const l = [...lr.getClientRects()].filter((r) => r.width).pop();
  const kr = document.createRange();
  kr.selectNodeContents(link);
  const k = [...kr.getClientRects()].filter((r) => r.width)[0];
  const hit = link.getBoundingClientRect();
  const before = getComputedStyle(link, '::before');
  const up = before.content === 'none' ? 0 : -parseFloat(before.top);
  const down = before.content === 'none' ? 0 : -parseFloat(before.bottom);
  // A real tap in the band the ::before adds, outside the link's own text box: what the page hands the tap to.
  const x = hit.left + Math.min(hit.width / 2, 24);
  const lands = (y) => { const at = document.elementFromPoint(x, y); return !!at && (at === link || link.contains(at)); };
  return { gap: k.left - l.right, drop: k.bottom - l.bottom, display: getComputedStyle(p).display, target: hit.height + up + down, up, down, above: up > 1 && lands(hit.top - up / 2), below: down > 1 && lands(hit.bottom - 0.5 + down / 2) };
})()`;

function checkValues(values, where) {
  assert.ok(values.length >= 3, `${where}: the approval's values: ${JSON.stringify(values)}`);
  for (const v of values) {
    assert.equal(v.tracks, 1, `${where}: "${v.text}" sits in one track of a ${v.tracks}-column grid inside its <dd>`);
    assert.ok(v.words >= Math.min(v.dd, 400) - 1, `${where}: "${v.text}" is ${Math.round(v.words)}px wide in a ${Math.round(v.dd)}px column`);
  }
  const short = values.find((v) => v.text === "dev on Studio server");
  assert.ok(short && short.lines === 1, `${where}: a short value on one line: ${JSON.stringify(short)}`);
}

function checkPartOf(m, where, minTarget) {
  assert.ok(m, `${where}: no "Part of" line`);
  assert.ok(m.gap >= 3, `${where}: "Part of" and its link are ${m.gap.toFixed(2)}px apart`);
  assert.ok(Math.abs(m.drop) <= 1, `${where}: the link sits ${m.drop.toFixed(2)}px off the label's baseline`);
  assert.ok(m.target >= minTarget, `${where}: the link's target is ${m.target}px tall`);
  assert.ok(m.above, `${where}: a tap ${(m.up / 2).toFixed(1)}px above the link's words (in its ::before band) does not land on the link`);
  assert.ok(m.below, `${where}: a tap ${(m.down / 2).toFixed(1)}px below the link's words (in its ::before band) does not land on the link`);
}

/** Needs you's row for `title`, opened: since Asks v2 Focus (de8c935bc) the ask fills the column on its own screen. */
async function inFocus(app, project, title) {
  await app.run(`__pill.go({ project: ${JSON.stringify(project)}, screen: { kind: "needs" } })`);
  await app.until(`[...document.querySelectorAll('.ar .l1 .pal-t')].some(e => e.textContent === ${JSON.stringify(title)})`);
  await app.run(`[...document.querySelectorAll('.ar')].find(e => e.querySelector('.l1 .pal-t')?.textContent === ${JSON.stringify(title)})?.click()`);
  // This ask's screen (its title, on desktop in the article, on a phone in the header), its facts drawn.
  await app.until(`(() => { const v = document.querySelector('.main.akv'); return !!v && [...v.querySelectorAll('.akv-t')].some((h) => h.textContent === ${JSON.stringify(title)}) && v.querySelectorAll('.kv > div > dd').length >= 3; })()`);
  return app.run(VALUES(".main.akv"));
}

/** A compact approval (no attachments), opened from Needs you. */
const inNeedsYou = (app, project) => inFocus(app, project, "Restart the dashboard proxy on dev");

/** A large approval (it brings a link), opened from Needs you: its facts, and its link under Attached. */
const LARGE = "Reload trusted proxies on the dev gateway";
const RUNBOOK = "https://example.com/runbooks/gateway";
async function inLarge(app, project) {
  const values = await inFocus(app, project, LARGE);
  const link = await app.run(`(() => {
    const a = document.querySelector('.main.akv .akl-at a.ln[href=${JSON.stringify(RUNBOOK)}]');
    if (!a) return null;
    const r = a.getBoundingClientRect();
    const dd = a.closest('dd')?.getBoundingClientRect();
    const colEl = document.querySelector('.main.akv');
    const col = colEl.getBoundingClientRect();
    // .main scrolls on its own inside a clipped .app, so a too-wide column never reaches the document's scrollWidth.
    return { text: a.textContent.trim(), w: r.width, inside: !!dd && r.left >= dd.left - 1 && r.right <= dd.right + 1 && r.right <= col.right + 1, label: a.closest('.akl-r')?.querySelector('dt')?.textContent ?? null, overflow: document.documentElement.scrollWidth > innerWidth + 1 || colEl.scrollWidth > colEl.clientWidth + 1 };
  })()`);
  return { values, link };
}

function checkLink(link, where) {
  assert.ok(link, `${where}: the runbook link under Attached`);
  assert.equal(link.label, "Attached", `${where}: the link sits under Attached`);
  assert.equal(link.text, "Gateway runbook", `${where}: the link reads its title`);
  assert.ok(link.w > 0 && link.inside, `${where}: the link is drawn inside its column: ${JSON.stringify(link)}`);
  assert.equal(link.overflow, false, `${where}: nothing runs past the screen or the column: ${JSON.stringify(link)}`);
}

for (const [width, height, minTarget] of [[1440, 900, 32], [390, 844, 44]]) {
  test(`approval values use their column and "Part of" keeps its gap and baseline, at ${width}px`, async (t) => {
    const app = await openApp({ width, height, signal: t.signal });
    try {
      const project = app.world.projects[0];
      const caller = rows(app.hub, "thread").find((t) => t.title === "Client address in the dashboard").id;
      const raised = cmd(app.hub, "ask.raise", {
        thread: caller,
        title: LARGE,
        // Blocking, so it shows under Blocking, the group Needs you opens with.
        blocking: true,
        attachments: [{ kind: "link", at: RUNBOOK, title: "Gateway runbook" }],
        parts: [{ kind: "approve", action: "Restart the gateway", does: "Restarts the dashboard proxy so it reads the new trusted proxy ranges; requests in flight are retried by the load balancer.", where: "dev on Studio server", undo: "Put the old gateway.yaml back and restart it again" }],
      });
      assert.ok(rows(app.hub, "ask").some((a) => a.title === LARGE && a.state === "open"), JSON.stringify(raised).slice(0, 600));
      for (const mode of ["ink", "paper"]) {
        if (mode === "paper") {
          await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=paper` });
          await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === 'paper' && !!document.querySelector('.col, .main')`, 30_000);
        }
        // Needs you: a compact approval on its own screen.
        checkValues(await inNeedsYou(app, project), `${mode} ${width} Needs you`);
        // The large ask on its own screen: the same facts, and its link under Attached.
        const large = await inLarge(app, project);
        checkValues(large.values, `${mode} ${width} large ask`);
        checkLink(large.link, `${mode} ${width} large ask`);
        // The same ask inline in its thread.
        await app.run(`__pill.go({ project: ${JSON.stringify(project)}, screen: { kind: "thread", id: ${JSON.stringify(caller)} } })`);
        await app.until(`document.querySelectorAll('.th .kv > div > dd').length >= 3`, 20_000);
        checkValues(await app.run(VALUES(".th")), `${mode} ${width} thread`);
        // The thread's header keeps its height whatever the transcript holds: its words (the way back up, the title,
        // the outcome) all end above the first message, never under it (a phone's header shrank to 50 and its last
        // line slid under the transcript).
        const head = await app.run(`(() => { const h = document.querySelector('.th>.thh'); const m = document.querySelector('.th>.msgs'); const r = document.createRange(); r.selectNodeContents(h); const words = [...r.getClientRects()].filter((x) => x.width > 0 && x.height > 0); return { shrink: getComputedStyle(h).flexShrink, wordsEnd: Math.max(...words.map((x) => x.bottom)), msgsTop: m.getBoundingClientRect().top }; })()`);
        assert.equal(head.shrink, "0", `${mode} ${width}: the header never shrinks`);
        assert.ok(head.wordsEnd <= head.msgsTop + 0.5, `${mode} ${width}: the header's words end above the transcript: ${JSON.stringify(head)}`);
        // The large ask's card in its thread leaves its facts off and offers "Read it all": its own screen
        // draws them.
        const big = `[...document.querySelectorAll('.th article.ask')].find((a) => a.querySelector('h3 span')?.textContent === ${JSON.stringify(LARGE)})`;
        await app.until(`(() => { const c = ${big}; c?.scrollIntoView({ block: 'center' }); return !!c?.querySelector('.rdl .lk'); })()`, 20_000);
        await app.run(`${big}.querySelector('.rdl .lk').click()`);
        await app.until(`document.querySelector('.main.akv h1')?.textContent.trim() === ${JSON.stringify(LARGE)} && document.querySelectorAll('.main.akv .kv > div > dd').length >= 3`);
        checkValues(await app.run(VALUES(".main.akv")), `${mode} ${width} read in full`);
        // The outcome a part belongs to, and (wide) with one of its tasks open: the layout that broke.
        const part = rows(app.hub, "outcome").find((o) => o.title === "Dashboard ingress and client IP");
        const task = rows(app.hub, "item").find((i) => i.title === "Confirm the office address ranges");
        await app.run(`__pill.go({ project: ${JSON.stringify(project)}, screen: { kind: "outcome", id: ${JSON.stringify(part.id)} } })`);
        await app.until(`!!document.querySelector('.pto .ln')`);
        checkPartOf(await app.run(PART_OF), `${mode} ${width} outcome`, minTarget);
        if (width > 600) {
          await app.run(`__pill.go({ project: ${JSON.stringify(project)}, screen: { kind: "outcome", id: ${JSON.stringify(part.id)}, item: ${JSON.stringify(task.id)} } })`);
          await app.until(`!!document.querySelector('.main .mh.lh .pto .ln') && !!document.querySelector('.main .itm')`);
          const open = await app.run(PART_OF);
          checkPartOf(open, `${mode} ${width} outcome with a task open`, minTarget);
          assert.equal(open.display, "block", "the line is a sentence, not a flex row");
        }
        // The link still goes to the parent.
        await app.run(`document.querySelector('.pto .ln').click()`);
        await app.until(`document.querySelector('.main h1')?.textContent.includes('Companion app v1')`);
      }
    } finally {
      await app.close();
    }
  });
}
