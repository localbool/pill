// Asks v2, slice 2b. A page an ask brings is drawn where the ask is, on its card and on its reading page, from a
// thread that takes no messages too (a routine's run). Add notes, a paragraph clicked, its words: kept on the page
// (`note.add`), numbered on it in ink (never orange) and listed under it; the main button becomes "Send notes"
// and Approve steps down. The agent's version 2 addresses the note: Version 1 / Version 2 switch between them, and the
// note says "Fixed in v2" with what was done. A note dismissed counts no more. Send notes answers `no`, with the notes
// on the page and nothing stuffed in the answer's comment. At 1440, 834 and 390, in Dark and in Light.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { bareControls } from "./controls.mjs";
import { srOutside } from "./sr-in-card.mjs";
import { load } from "./ts.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const madeId = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;
const J = JSON.stringify;

/** Opens an ask from Needs you's list, as the member does: it fills the column. */
async function inFocus(app, title) {
  const all = rows(app.hub, "ask").filter((x) => x.title === title);
  const a = all.find((x) => x.state === "open") ?? all[0];
  const list = `__pill.go({ project: ${J(a?.project ?? null)}, screen: { kind: "needs" } })`;
  await app.run(list);
  const row = `[...document.querySelectorAll('.main .ar')].find((r) => r.querySelector('.l1 .pal-t')?.textContent === ${J(title)})`;
  // An ask answered a moment ago may still open the next by itself: back to the list until the row is there.
  await app.until(`(() => { if (!document.querySelector('.main.akn')) ${list}; for (const b of document.querySelectorAll('.main .gp h2 .fw[aria-expanded=false]')) b.click(); for (const b of document.querySelectorAll('.main .gp .sa')) b.click(); return !!${row}; })()`, 20_000);
  await app.run(`${row}.scrollIntoView({ block: 'center' }); ${row}.click()`);
  await app.until(`!!${card(title)}`, 15_000);
}

const step = (what) => console.log(`step: ${what}`);
const SHOTS = process.env.PILL_SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (what, get, ms = 15_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(150);
  }
};

test("page notes, as pure functions: numbers, places in words, how each stands, the main button", async () => {
  const N = await load("asks/pageNotes", { "../sync": "const send = () => ({ answer: Promise.resolve({ ok: true }) });", "./pageCache": "const isPendingNote = () => false, optimisticAddNote = () => \"pending-note-1\", optimisticDismissNote = () => {}, reconcilePageNote = () => {}, rollbackPageNote = () => {};" });
  const el = (extra) => J({ on: "element", name: "Plan", page: "pag_x", version: 1, selector: "div > p:nth-of-type(2)", html: "<p class=\"a\">We ship</p>", ...extra });
  const notes = N.shownOf([
    { id: "not_b", page: "pag_x", version: 2, anchor: "", kind: "text", body: " Whole page ", state: "dismissed", addressed: { by: {}, at: 2, version: 2, how: "Out of scope" }, created_rev: 9 },
    { id: "not_a", page: "pag_x", version: 1, anchor: el({ quote: "We ship in the spring" }), kind: "highlight", body: "Which week?", state: "addressed", addressed: { by: {}, at: 1, version: 2, how: "Week 3 of April." }, created_rev: 4 },
    { id: "not_c", page: "pag_x", version: 2, anchor: J({ on: "image", name: "Plan", shape: { shape: "box", x: 0.1, y: 0.1, w: 0.2, h: 0.2 } }), kind: "draw", body: "", state: "open", created_rev: 11 },
  ]);
  assert.deepEqual(notes.map((n) => [n.id, n.n]), [["not_a", 1], ["not_b", 2], ["not_c", 3]], "numbered oldest first");
  assert.equal(N.placeWords(notes[0]), "“We ship in the spring”");
  assert.equal(N.placeWords({ anchor: N.anchorOf(el({})), kind: "highlight" }), "Paragraph", "an element's kind, never its selector");
  assert.equal(N.placeWords(notes[1]), "Whole deliverable");
  assert.equal(N.placeWords(notes[2]), "Box");
  assert.equal(N.placeWords({ anchor: null, kind: "draw" }), "Drawing", "a drawing the hub cut short");
  assert.equal(N.placeWords({ anchor: N.anchorOf(J({ on: "image", name: "Plan", shape: { shape: "box", x: 0, y: 0, w: 1, h: 1 } })), kind: "draw" }), "Whole deliverable");
  assert.equal(N.placeWords({ anchor: N.anchorOf(el({ quote: "🙂".repeat(60) })), kind: "highlight" }), `“${"🙂".repeat(47)}…”`, "cut on a character's edge, an emoji one character");
  assert.equal(N.standing(notes[0]), "Fixed in v2");
  assert.equal(notes[0].how, "Week 3 of April.");
  assert.equal(N.standing(notes[1]), "Dismissed");
  assert.equal(N.standing(notes[2]), "");
  assert.equal(N.kindFor(null, false), "text");
  assert.equal(N.kindFor(null, true), "voice");
  assert.equal(N.kindFor(N.anchorOf(el({})), false), "highlight");
  assert.equal(N.kindFor(notes[2].anchor, false), "draw");
  assert.equal(N.anchorOf("main > p"), null, "a selector alone is no anchor");
  assert.equal(N.sendBackLabel(1), "Send notes");
  assert.equal(N.sendNotesLabel(1), "Send notes");
  assert.equal(N.sendNotesLabel(0), "Send notes");
  assert.equal(N.sendBackLabel(3), "Send notes (3)");
  const A = await load("asks/askNotes");
  assert.equal(
    A.askNotesText([{ id: "n1", anchor: { on: "image", name: "pill-att://att_01ARZ3NDEKTSV4RRFFQ69G5FAV", shape: { shape: "pin", x: 0.5, y: 0.25 } }, text: " Too dark " }]),
    "A note on what the ask brings:\n1. Picture, a pin at 50% across, 25% down: Too dark",
    "an attachment never by its id",
  );
  assert.equal(
    A.askNotesText([{ id: "n2", anchor: { on: "image", name: "sha256:497790947d4666760ce38f3c00e852c71fdb66cae849bae8e9ede352719e1581", shape: { shape: "box", x: 0, y: 0, w: 1, h: 1 } }, text: "Legend" }]),
    "A note on what the ask brings:\n1. The whole picture: Legend",
    "a picture the hub keeps by its hash is never named by it",
  );
  assert.equal(A.askNotesText([]), "");
});

/** The ask on its own screen (Asks v2, slice 4, Focus): Needs you opens it in the column. */
const card = (title) => `[...document.querySelectorAll('.main.akv')].find((v) => v.querySelector('h1')?.textContent.trim() === ${J(title)})`;
const typeInto = (el, text) => `(() => { const f = ${el}; const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(f), 'value').set; set.call(f, ${J(text)}); f.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`;
const click = (scope, sel, text) => `[...${scope}.querySelectorAll(${J(sel)})].find((b) => b.textContent.trim() === ${J(text)}).click()`;
/** The labels of the answer bar's buttons, the filled one marked: its comment icon (`.akb-cm`, no words) aside. */
const buttons = (scope) => `[...${scope}.querySelectorAll('.akb .acts > button:not(.akb-cm)')].map((b) => (b.classList.contains('pri') ? '*' : '') + b.textContent.trim())`;
/** Whether a colour is the logo's orange (or near it): never a note's. */
const orangeish = `((c) => { const m = c.match(/\\d+(\\.\\d+)?/g)?.map(Number) ?? []; const [r, g, b] = m; return r > 180 && b < 120 && r - b > 90 && g > 60 && g < 200; })`;

const V1 = "# Launch plan\n\nWe ship in the spring, with the whole team.\n\nThe budget is set at the start of the quarter.";
const V2 = "# Launch plan\n\nWe ship in week 3 of April, with the whole team.\n\nThe budget is set at the start of the quarter.";

for (const [width, height] of [
  [1440, 900],
  [834, 1112],
  [390, 844],
]) {
  test(`a page in an ask at ${width}: inline, noted, sent back, fixed in v2`, async (t) => {
    const app = await openApp({ width, height, signal: t.signal });
    await app.listen();
    try {
      const project = app.world.projects[0];
      const routines = rows(app.hub, "routine");
      const routine = routines.find((r) => r.scope?.project === project) ?? routines[0];
      assert.ok(routine, "the seed has a routine");
      // A routine's run: a thread that takes no messages.
      const ran = madeId(cmd(app.hub, "thread.create", { project, title: `Routine run with a page ${width}`, origin: { kind: "routine", routine: routine.id } }));
      assert.ok(ran, "the run");

      for (const mode of ["ink", "paper"]) {
        const tag = `(${width} ${mode})`;
        if (mode === "paper") {
          await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=paper` });
          await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === 'paper' && !!document.querySelector('.col, .main')`, 30_000);
        }
        const page = madeId(cmd(app.hub, "page.create", { project, title: `launch-plan ${tag}.md`, kind: "markdown", content: V1 }));
        assert.ok(page, "the page");
        const TITLE = `Sign off the launch plan ${tag}`;
        const raised = cmd(app.hub, "ask.raise", { thread: ran, title: TITLE, context: "The plan for the spring launch, for you to read before it goes to the team.", parts: [{ kind: "page", page }] });
        assert.ok(rows(app.hub, "ask").some((a) => a.title === TITLE && a.state === "open"), J(raised).slice(0, 600));
        const ask = rows(app.hub, "ask").find((a) => a.title === TITLE);
        const part = ask.parts[0];

        step(`${tag} Needs you: the page is drawn on the ask's own screen`);
        await inFocus(app, TITLE);
        const c = card(TITLE);
        await app.until(`(${c}?.querySelector('.pgr .pgc [data-markdown=h1]')?.textContent ?? '').startsWith('Launch plan')`, 20_000);
        assert.deepEqual(await app.run(buttons(c)), ["*Approve", "Request changes", "Answer in words"], "nothing noted: Approve leads");
        assert.equal(await app.run(`${c}.querySelector('.pgr .pgr-b')?.textContent.trim()`), "v1");
        assert.equal(await app.run(`!!${c}.querySelector('.pgr .pgr-vs')`), false, "one version: no switch");

        step(`${tag} Add notes, a paragraph, its words: a note on the page, numbered in ink`);
        await app.run(click(`${c}.querySelector('.pgr-a')`, "button", "Add notes"));
        await app.until(`${c}.querySelector('.pgr .rvpg')?.classList.contains('on')`);
        await app.run(`${c}.querySelector('.pgr .rvpg [data-markdown=p], .pgr .rvpg p').scrollIntoView({ block: 'center' })`);
        await app.run(`${c}.querySelector('.pgr .rvpg p').click()`);
        await app.until(`!!${c}.querySelector('.pgr .cmb textarea')`);
        assert.equal(await app.run(`${c}.querySelector('.pgr .cmb textarea').getAttribute('aria-label')`), "Note");
        await app.run(typeInto(`${c}.querySelector('.pgr .cmb textarea')`, "Say which week."));
        await app.run(click(`${c}.querySelector('.pgr .cmb')`, "button", "Add note"));
        await app.until(`${c}.querySelectorAll('.pgr .pgn li').length === 1 && !!${c}.querySelector('.pgr .rvpg .rvn.el')`, 15_000);
        const mark = await app.run(`(() => { const m = ${c}.querySelector('.pgr .rvpg .rvn.el'); const s = getComputedStyle(m); return { text: m.textContent.trim(), bg: s.backgroundColor, color: s.color, ring: s.boxShadow }; })()`);
        assert.equal(mark.text, "1");
        assert.equal(await app.run(`${orangeish}(${J(mark.bg)})`), false, `a note's mark is never orange: ${J(mark)}`);
        assert.ok(/2px/.test(mark.ring), `a hard 2px ring: ${J(mark)}`);
        const listed = await app.run(`${c}.querySelector('.pgr .pgn li').textContent`);
        assert.ok(listed.includes("We ship in the spring") && listed.includes("Say which week.") && listed.includes("v1"), listed);
        assert.ok(!/pag_|not_|nth-of-type|>/.test(listed), `no ids or selectors in the list: ${listed}`);
        await app.until(`${J(J(["*Send notes", "Approve", "Answer in words"]))} === JSON.stringify(${buttons(c)})`, 10_000);
        if (SHOTS) await app.shot(join(SHOTS, `ask-page-noted-${width}-${mode}.png`));
        // Drawn at once, before the hub has it (Wave Instant-Client, #33256): the hub's read follows.
        let read1;
        for (const end = Date.now() + 15_000; ; await sleep(150)) {
          read1 = await app.run(`__pill.the().page(${J(page)})`);
          if (read1.open_notes === 1 || Date.now() > end) break;
        }
        assert.equal(read1.open_notes, 1);
        const note1 = read1.notes[0];
        assert.deepEqual([note1.kind, note1.state, note1.version, note1.body], ["highlight", "open", 1, "Say which week."]);
        const anchor1 = JSON.parse(note1.anchor);
        assert.equal(anchor1.on, "element");
        assert.ok(!anchor1.selector.includes("#"), anchor1.selector);

        step(`${tag} the agent's version 2 addresses it: Version 1 / Version 2, Fixed in v2, Approve leads again`);
        const v2 = cmd(app.hub, "page.add_version", { page, content: V2 });
        assert.ok(v2.ok !== false, J(v2).slice(0, 300));
        const addressed = cmd(app.hub, "note.address", { note: note1.id, version: 2, how: "Week 3 of April." });
        assert.ok(addressed.ok !== false, J(addressed).slice(0, 300));
        // Coming back to the app reads the page again.
        await app.run(`window.dispatchEvent(new Event('focus'))`);
        await app.until(`${c}.querySelector('.pgr .pgr-b')?.textContent.trim() === 'v2'`, 15_000);
        await app.until(`(${c}.querySelector('.pgr .pgc')?.textContent ?? '').includes('week 3 of April')`);
        const vs = await app.run(`[...${c}.querySelectorAll('.pgr .pgr-vs button')].map((b) => [b.textContent.trim(), b.getAttribute('aria-pressed')])`);
        assert.deepEqual(vs, [["Version 1", "false"], ["Version 2", "true"]]);
        const fixed = await app.run(`${c}.querySelector('.pgr .pgn li').textContent`);
        assert.ok(fixed.includes("Fixed in v2") && fixed.includes("Week 3 of April."), fixed);
        await app.until(`${J(J(["*Approve", "Request changes", "Answer in words"]))} === JSON.stringify(${buttons(c)})`, 10_000);
        assert.equal(await app.run(`!!${c}.querySelector('.pgr .rvpg .rvn.el')`), false, "a v1 note is not marked on v2");
        await app.run(click(`${c}.querySelector('.pgr .pgr-vs')`, "button", "Version 1"));
        await app.until(`(${c}.querySelector('.pgr .pgc')?.textContent ?? '').includes('in the spring') && !!${c}.querySelector('.pgr .rvpg .rvn.el.done')`, 15_000);
        assert.equal(await app.run(`!!${c}.querySelector('.pgr .pgr-a button[aria-pressed]')`), false, "an earlier version is read, never noted");
        if (SHOTS) await app.shot(join(SHOTS, `ask-page-v1-${width}-${mode}.png`));
        await app.run(click(`${c}.querySelector('.pgr .pgr-vs')`, "button", "Version 2"));
        await app.until(`(${c}.querySelector('.pgr .pgc')?.textContent ?? '').includes('week 3 of April')`);

        step(`${tag} a note dismissed counts no more`);
        await app.run(click(`${c}.querySelector('.pgr-a')`, "button", "Add notes"));
        await app.until(`${c}.querySelector('.pgr .rvpg')?.classList.contains('on')`);
        await app.run(`${c}.querySelectorAll('.pgr .rvpg p')[1].click()`);
        await app.until(`!!${c}.querySelector('.pgr .cmb textarea')`);
        await app.run(typeInto(`${c}.querySelector('.pgr .cmb textarea')`, "Name the budget's owner."));
        await app.run(click(`${c}.querySelector('.pgr .cmb')`, "button", "Add note"));
        await app.until(`${c}.querySelectorAll('.pgr .pgn li').length === 2`, 15_000);
        await app.until(`JSON.stringify(${buttons(c)}).includes('*Send notes')`);
        // Drawn at once, it can be dismissed once the hub has named it (Wave Instant-Client, #33256).
        await app.until(`!!${c}.querySelector('.pgr .pgn button[aria-label="Dismiss note 2"]')`, 15_000);
        await app.run(`${c}.querySelector('.pgr .pgn button[aria-label="Dismiss note 2"]').click()`);
        await app.until(`(${c}.querySelectorAll('.pgr .pgn li')[1]?.textContent ?? '').includes('Dismissed')`, 15_000);
        await app.until(`${J(J(["*Approve", "Request changes", "Answer in words"]))} === JSON.stringify(${buttons(c)})`, 10_000);
        // Drawn dismissed at once, before the hub has it (Wave Instant-Client, #33256): the hub's read follows.
        let read2;
        for (const end = Date.now() + 15_000; ; await sleep(150)) {
          read2 = await app.run(`__pill.the().page(${J(page)})`);
          if (read2.notes[1]?.state !== "open" || Date.now() > end) break;
        }
        assert.deepEqual(read2.notes.map((n) => n.state), ["addressed", "dismissed"]);
        assert.equal(read2.open_notes, 0);

        step(`${tag} one more note, and Send back: the answer is no, its comment free of the notes`);
        await app.run(`${c}.querySelector('.pgr .rvpg h1').click()`);
        await app.until(`!!${c}.querySelector('.pgr .cmb textarea')`);
        await app.run(typeInto(`${c}.querySelector('.pgr .cmb textarea')`, "A shorter title."));
        await app.run(click(`${c}.querySelector('.pgr .cmb')`, "button", "Add note"));
        await app.until(`JSON.stringify(${buttons(c)}).includes('*Send notes')`, 15_000);
        const overflow = await app.run(`(() => { const out = []; const r = ${c}.getBoundingClientRect(); for (const e of ${c}.querySelectorAll('*')) { const b = e.getBoundingClientRect(); if (b.width && (b.right > r.right + 0.5 || b.left < r.left - 0.5) && !e.closest('.pgr-c, .pgr-vs')) { const o = e.offsetParent; out.push(e.tagName + '.' + (e.getAttribute('class') ?? '') + ' ' + b.left + '..' + b.right + ' (card ' + r.left + '..' + r.right + '; placed by ' + (o ? o.tagName + '.' + (o.getAttribute('class') ?? '') : 'none') + ')'); } } return out; })()`);
        assert.deepEqual(overflow, [], `${tag}: nothing runs past the card`);
        assert.deepEqual(await app.run(srOutside(c)), [], `${tag}: every screen reader's words placed on the card`);
        assert.deepEqual(await app.run(bareControls), [], `${tag}: a bare control`);
        if (SHOTS) await app.shot(join(SHOTS, `ask-page-sendback-${width}-${mode}.png`));
        await app.run(click(`${c}.querySelector('.akb .acts')`, "button", "Send notes"));
        const answer = await waitFor("sent back", () => rows(app.hub, "ask").find((a) => a.title === TITLE)?.parts?.[0]?.answer ?? null);
        assert.deepEqual(answer.value, { kind: "no" });
        assert.equal(answer.note ?? "", "", "the page's notes are on the page, not in the comment");
        assert.equal(part.spec.page, page);

        step(`${tag} read in full: the same page, its notes and versions, on a large ask`);
        const page2 = madeId(cmd(app.hub, "page.create", { project, title: `release-notes ${tag}.md`, kind: "markdown", content: V1 }));
        const BIG = `Ship the plan and its notes ${tag}`;
        cmd(app.hub, "ask.raise", {
          thread: ran,
          title: BIG,
          context: "Two things to settle before Friday.",
          parts: [
            { id: "page", kind: "page", page: page2 },
            { id: "go", kind: "approve", action: "Send it to the team", does: "Posts it in the team channel.", where: "The team channel", undo: "Delete the post." },
          ],
        });
        await inFocus(app, BIG);
        const pane = card(BIG);
        await app.until(`(${pane}?.querySelector('[data-part="page"] .pgr.full .pgc [data-markdown=h1]')?.textContent ?? '').startsWith('Launch plan')`, 20_000);
        await app.run(click(`${pane}.querySelector('[data-part="page"] .pgr.full .pgr-a')`, "button", "Add notes"));
        await app.until(`${pane}.querySelector('[data-part="page"] .pgr.full .rvpg')?.classList.contains('on')`);
        await app.run(`${pane}.querySelector('[data-part="page"] .pgr.full .rvpg p').click()`);
        await app.until(`!!${pane}.querySelector('[data-part="page"] .pgr.full .cmb textarea')`);
        await app.run(typeInto(`${pane}.querySelector('[data-part="page"] .pgr.full .cmb textarea')`, "Read in full, noted here."));
        await app.run(click(`${pane}.querySelector('[data-part="page"] .pgr.full .cmb')`, "button", "Add note"));
        await app.until(`[...${pane}.querySelectorAll('[data-part="page"] .pgr.full .pgn li')].some((li) => li.textContent.includes('Read in full, noted here.'))`, 15_000);
        // On a page among several questions, its verdict rows count the same note.
        await app.until(`[...${pane}.querySelectorAll('[data-part="page"] .aop-o')].some((o) => o.textContent.includes('Send notes'))`, 15_000);
      }
      const errors = app.said.filter((s) => (s.level === "error" && !s.text.startsWith("[network]")) || /PRIMITIVE_IN_EFFECT_CALLBACK|CLEANUP_IN_FORBIDDEN_SCOPE/.test(s.text));
      assert.deepEqual(errors, [], "no errors on the console");
    } finally {
      await app.close();
    }
  });
}

test("a note the hub refuses keeps its words, and notes on a picture go with a choice", async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const project = app.world.projects[0];
    const routines = rows(app.hub, "routine");
    const routine = routines.find((r) => r.scope?.project === project) ?? routines[0];
    const ran = madeId(cmd(app.hub, "thread.create", { project, title: "Routine run, refusals and pictures", origin: { kind: "routine", routine: routine.id } }));
    assert.ok(ran, "the run");

    step("a page at its open notes' limit: a note refused keeps its words, and says why");
    const page = madeId(cmd(app.hub, "page.create", { project, title: "full-page.md", kind: "markdown", content: V1 }));
    for (let n = 0; n < 200; n++) {
      const out = cmd(app.hub, "note.add", { page, kind: "text", body: `Note ${n}` });
      assert.ok(out.ok !== false, J(out).slice(0, 200));
    }
    const FULL = "Sign off the full page";
    cmd(app.hub, "ask.raise", { thread: ran, title: FULL, context: "A page with many notes already.", parts: [{ kind: "page", page }] });
    const row = (title) => `[...document.querySelectorAll('.main .ar')].find((r) => r.querySelector('.l1 .pal-t')?.textContent === ${J(title)})`;
    const openRow = async (title) => {
      await inFocus(app, title);
    };
    await openRow(FULL);
    const c = card(FULL);
    await app.until(`!!${c}?.querySelector('.pgr .rvpg p')`, 20_000);
    await app.until(`JSON.stringify(${buttons(c)}).includes('*Send notes (200)')`, 15_000);
    await app.run(click(`${c}.querySelector('.pgr-a')`, "button", "Add notes"));
    await app.until(`${c}.querySelector('.pgr .rvpg')?.classList.contains('on')`);
    await app.run(`${c}.querySelector('.pgr .rvpg p').click()`);
    await app.until(`!!${c}.querySelector('.pgr .cmb textarea')`);
    await app.run(typeInto(`${c}.querySelector('.pgr .cmb textarea')`, "Kept after a refusal."));
    await app.run(click(`${c}.querySelector('.pgr .cmb')`, "button", "Add note"));
    await app.until(`(${c}.querySelector('.pgr .ask-err')?.textContent ?? '').includes('too many open notes')`, 15_000);
    assert.equal(await app.run(`${c}.querySelector('.pgr .cmb textarea')?.value`), "Kept after a refusal.", "the words are still there to send again");
    assert.equal(await app.run(`${c}.querySelectorAll('.pgr .pgn li').length`), 200, "nothing added");

    step("a choice, and two notes on the picture it brings: chips on the ask, one removed");
    const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    const kept = cmd(app.hub, "picture.upload", { data: PNG });
    const at = kept?.result?.output?.at ?? kept?.output?.at ?? kept?.result?.at ?? null;
    assert.ok(at, J(kept).slice(0, 300));
    const PICK = "Which chart goes on the dashboard";
    const raisedPick = cmd(app.hub, "ask.raise", {
      thread: ran,
      title: PICK,
      context: "Two charts of the same week, for the dashboard's front page.",
      attachments: [{ kind: "picture", at }],
      parts: [{ kind: "choice", question: "Which chart?", options: [{ id: "bars", label: "Bars", consequence: "Shows each week." }, { id: "line", label: "Line", consequence: "Shows the trend." }] }],
    });
    const ask = rows(app.hub, "ask").find((a) => a.title === PICK && a.state === "open");
    assert.ok(ask, J(raisedPick).slice(0, 600));
    await openRow(PICK);
    const k = card(PICK);
    // The ask's own screen is the whole of it: what it brings is listed under Attached.
    const pane = k;
    const picture = `[...${pane}.querySelectorAll('.lge li button.ln')].find((b) => b.textContent.trim() === 'Picture')`;
    await app.until(`!!${picture}`, 20_000);
    for (const [i, words] of ["Label the axes.", "Drop the gridlines."].entries()) {
      await app.run(`${picture}.click()`);
      await app.until(`(() => { const i = document.querySelector('.dlo img.dla-img'); return !!i && i.complete && i.naturalWidth > 0; })()`, 15_000);
      const field = `document.querySelector('.dlo .dlv-notes-field textarea')`;
      if (!(await app.run(`!!${field}`))) await app.run(`document.querySelector('.dlo .dlv-notes-btn').click()`);
      await app.until(`!!${field}`);
      await app.run(typeInto(field, words));
      await app.run(`document.querySelector('.dlo .dlv-notes-field button[type=submit]').click()`);
      await app.until(`(document.querySelector('.dlo .dlo-count')?.textContent ?? '').trim() === ${J(i === 0 ? "1 note" : `${i + 1} notes`)}`);
      await app.run(`document.querySelector('.dlo .dlo-done').click()`);
      await app.until(`!document.querySelector('.dlo')`);
    }
    // Once, under the question the notes go with.
    await app.until(`${k}.querySelectorAll('.akq .ank .ankc').length === 2`, 10_000);
    assert.equal(await app.run(`${k}.querySelectorAll('.ank').length`), 1, "one list of chips on the ask");
    // The chip names the picture and says all of it, as tokens; the answer's words say it as a sentence.
    assert.equal(await app.run(`${k}.querySelector('.ank .ankc .ankw').textContent.endsWith('Whole image')`), true);
    await app.run(`${k}.querySelector('.ank button[aria-label="Remove note 2"]').click()`);
    await app.until(`${k}.querySelectorAll('.akq .ank .ankc').length === 1`);

    step("Choose: the choice, and the note left, in its comment");
    await app.run(`${k}.querySelector('.aop-o input[value="bars"]').click()`);
    await app.until(`${k}.querySelector('.akb .btn.pri')?.textContent.trim() === 'Bars'`);
    await app.run(`${k}.querySelector('.akb .btn.pri').click()`);
    const answer = await waitFor("chosen", () => rows(app.hub, "ask").find((a) => a.title === PICK)?.parts?.[0]?.answer ?? null);
    assert.deepEqual(answer.value, { kind: "chosen", options: ["bars"] });
    assert.match(answer.note ?? "", /1\. The whole picture: Label the axes\./, J(answer));
    assert.ok(!(answer.note ?? "").includes("gridlines"), "the note removed is not sent");
  } finally {
    await app.close();
  }
});
