// Comments, notes and answers in words of any length (#37386, the owner's "as long as they want"): in the real app,
// with the real hub, each place a person writes words beside an ask takes many paragraphs past 25,000 characters
// (long unbroken links and all), keeps the field bounded with its own scroll, never scrolls the page sideways, sends
// the words whole, and reads them back whole:
//
//   - a comment beside a choice, on the ask's own screen (Inbox), sent and read back;
//   - an answer in words to a text part;
//   - a note made in Review on a page an ask brings (the attached CommentBox), sent with the answer;
//   - a message with an attached comment (`thread.send_attached`), drawn in its thread.
//
// At 1440x900 with a mouse and 390x844 with a finger. PILL_SHOTS keeps a picture of each state.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const J = JSON.stringify;
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const cmd = (hub, name, args, thread) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), ...(thread ? ["--as-thread-id", thread] : []), "--data", hub], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20 }).toString());
  } catch (e) {
    throw new Error(`${name} refused: ${String(e.stdout ?? "").slice(0, 800)} ${String(e.stderr ?? "").slice(0, 400)}`);
  }
};
const madeId = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;
const step = (what) => console.log(`step: ${what}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = process.env.PILL_SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const waitFor = async (what, get, ms = 20_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(150);
  }
};

/** Many paragraphs past 25,000 characters, each with a long unbroken link: `tag` names whose they are. */
export const LONG = (tag, n = 160) =>
  Array.from({ length: n }, (_, i) => `Paragraph ${i} (${tag}): keep the launch on Friday, hold the venue, and read https://example.com/${tag}/${"x".repeat(48)}/${i} before you change anything.`).join("\n\n");

const view = (id) => `document.querySelector(${J(`.main.akv[data-ask="${id}"]`)})`;
const pickIn = (id, label) => `(() => { const o = [...(${view(id)}?.querySelectorAll('.aop-o') ?? [])].find((o) => o.textContent.includes(${J(label)})); if (!o) return false; o.querySelector('input').click(); return true; })()`;
const typeInto = (el, text) => `(() => { const f = ${el}; f.focus(); const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(f), 'value').set; set.call(f, ${J(text)}); f.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`;
const click = (scope, sel, text) => `(() => { const all = [...${scope}.querySelectorAll(${J(sel)})]; const b = all.find((b) => b.textContent.trim() === ${J(text)}); if (!b) throw new Error('no ' + ${J(text)} + ': ' + JSON.stringify(all.map((x) => x.textContent.trim().slice(0, 40)))); b.click(); return true; })()`;
/** A field holding long words: bounded in height with a scroll of its own, nothing past its width or the page's. */
const FIELD_FITS = (field) => `(() => { const t = ${field}; if (!t) return { missing: true }; t.scrollTop = t.scrollHeight; const r = t.getBoundingClientRect(); return { scrolls: t.scrollHeight > t.clientHeight + 1, bounded: r.height <= Math.max(360, innerHeight * 0.5), wide: t.scrollWidth <= t.clientWidth + 1, page: document.documentElement.scrollWidth <= innerWidth + 1 }; })()`;
/** Nothing on the page scrolls sideways, and `scope`'s widest child stays within it (a crumb's ground reaches 6px past its words on purpose). */
const WRAPS = (scope) => `(() => { const s = ${scope}; if (!s) return { missing: true }; const out = []; for (const e of s.querySelectorAll('*')) { if (!e.getClientRects().length || e.clientWidth <= 1 || e.closest('.sr') || e.matches('.u-cr-g')) continue; const cs = getComputedStyle(e); if (cs.overflowX === 'auto' || cs.overflowX === 'scroll' || cs.textOverflow === 'ellipsis') continue; if (e.scrollWidth > e.clientWidth + 2 && e.clientWidth > 0 && !['PRE','CODE','svg','path'].includes(e.tagName)) out.push((e.className || e.tagName).toString().slice(0, 60)); } return { page: document.documentElement.scrollWidth <= innerWidth + 1, past: out.slice(0, 6) }; })()`;
const OK_FIELD = { scrolls: true, bounded: true, wide: true, page: true };

/** A picture of the state, with no toast over it (an answer's undo, a send's "Sent"): the toast is not the state. */
async function shoot(app, name) {
  if (!SHOTS) return;
  await app.run(`(async () => { await __pill.toasts.dismissAll(); return true; })()`);
  await app.until(`!document.querySelector('.u-toasts .u-toast-item')`, 5_000);
  await app.shot(join(SHOTS, `${name}.png`));
}
async function finger(app, width, height) {
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width <= 600 });
}

function seed(hub, tag) {
  const project = madeId(cmd(hub, "project.create", { name: `Long words ${tag}` }));
  assert.ok(project, "the project");
  // On Opus 5.5, which nothing in the demo serves: what it is told waits in its queue whatever room This Mac has.
  const thread = madeId(cmd(hub, "thread.create", { project, title: `Spring launch ${tag}`, harness: "claude-code", model: "Opus 5.5" }));
  assert.ok(thread, "the thread");
  const raise = (args) => {
    const out = cmd(hub, "ask.raise", args, thread);
    const id = madeId(out) ?? rows(hub, "ask").find((a) => a.title === args.title)?.id;
    assert.ok(id, J(out).slice(0, 400));
    return id;
  };
  const venue = raise({
    title: `Which venue ${tag}`,
    context: "Both places are free the week of the launch. The events team needs our pick by Friday to hold the date.",
    parts: [{ id: "v", kind: "choice", question: "Where should the launch be?", options: [{ id: "hall", label: "The old hall", consequence: "Seats 200." }, { id: "roof", label: "The roof terrace", consequence: "Weather permitting." }], recommended: "hall" }],
  });
  const caption = raise({ title: `Write the caption ${tag}`, context: "The launch post goes out at noon and needs a caption under the hero shot.", parts: [{ id: "c", kind: "text", question: "What should the caption say?", multiline: true }] });
  const V1 = "# Launch plan\n\nWe ship in the spring, with the whole team.\n\nThe budget is set at the start of the quarter.";
  const page = J(cmd(hub, "page.create", { project, title: `launch-plan-${tag}.md`, kind: "markdown", content: V1 }, thread)).match(/"(pag_[0-9A-HJKMNP-TV-Z]{26})"/)?.[1];
  assert.ok(page, "the page");
  const signTitle = `Sign off the plan ${tag}`;
  const sign = raise({ title: signTitle, context: "The plan, for you to sign off before the launch.", blocks: [{ kind: "page", page }], parts: [{ kind: "sign_off", what: "The launch plan", proofs: [{ what: "The plan's review", version: "v1" }] }] });
  return { project, thread, venue, caption, sign, signTitle };
}
const askRow = (hub, id) => rows(hub, "ask").find((a) => a.id === id);
const answerOf = (hub, id, part = 0) => askRow(hub, id)?.parts?.[part]?.answer ?? null;

// Every cell of the UI gate's pictures (PILL_UNCAP_ALL=1: desktop, tablet and phone, Dark and Light); else the
// desktop in Dark and the phone in Light.
const CELLS = process.env.PILL_UNCAP_ALL
  ? [["desktop", 1440, 900, false], ["tablet", 834, 1194, true], ["phone", 390, 844, true]].flatMap((d) => [[...d, "ink"], [...d, "paper"]])
  : [["desktop", 1440, 900, false, "ink"], ["phone", 390, 844, true, "paper"]];

for (const [where, width, height, touch, mode] of CELLS) {
  const device = `${where}-${width}x${height}${touch ? "-coarse" : ""}-${mode === "ink" ? "dark" : "light"}`;
  test(`words of any length at ${device}: a comment, an answer in words, a page's note and an attached comment go whole`, { skip: !existsSync(HUB) && "needs target/release/pill-hub" }, async (t) => {
    const app = await openApp({ width, height, hover: !touch, signal: t.signal });
    await app.listen();
    try {
      if (touch) await finger(app, width, height);
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .main')`, 30_000);
      const s = seed(app.hub, device);

      step("a comment beside a choice: 25,000+ characters typed, bounded, sent whole and read back");
      const COMMENT = LONG(`comment-${device}`);
      assert.ok(COMMENT.length > 25_000, String(COMMENT.length));
      await app.run(`location.hash = ${J(`#/p/${s.project}/inbox/${s.venue}`)}`);
      await app.until(`!!${view(s.venue)}?.querySelector('.aop-o')`, 20_000);
      await app.until(pickIn(s.venue, "The roof terrace"), 10_000);
      const bar = `${view(s.venue)}.querySelector('.akb')`;
      await app.until(`!!${bar}.querySelector('.akf-w textarea')`, 10_000);
      const field = `${bar}.querySelector('.akf-w textarea')`;
      await app.run(typeInto(field, COMMENT));
      await app.until(`${field}.value.length === ${COMMENT.length}`, 10_000);
      await sleep(200);
      assert.deepEqual(await app.run(FIELD_FITS(field)), OK_FIELD, "the comment field");
      assert.equal(await app.run(`!!${view(s.venue)}.querySelector('.ask-err')`), false, "never Too long");
      assert.equal(await app.run(`[...${bar}.querySelectorAll('.akb-acts .btn')].some((b) => b.disabled)`), false, "nothing held for its length");
      // The choice's button ("The roof terrace") in view with the field (on a phone it sits below the fold).
      await app.run(`(${bar}.querySelector('.akb-acts .btn.pri').scrollIntoView({ block: 'nearest' }), true)`);
      assert.match(await app.run(`${bar}.querySelector('.akb-acts .btn.pri').textContent`), /The roof terrace/, "the button says the choice");
      assert.equal(await app.run(`(() => { const r = ${bar}.querySelector('.akb-acts .btn.pri').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })()`), true, "the button in view");
      await shoot(app, `long-ask-comment-${device}`);
      await app.run(`${bar}.querySelector('.akb-acts .btn.pri').click()`);
      const given = await waitFor("the venue answered", () => answerOf(app.hub, s.venue));
      assert.deepEqual(given.value, { kind: "chosen", options: ["roof"] });
      assert.equal(given.note, COMMENT, "kept whole");
      await app.run(`location.hash = ${J(`#/p/${s.project}/inbox/${s.venue}`)}`);
      await app.until(`!!${view(s.venue)}?.querySelector('.anote-s')`, 20_000);
      const back = await app.run(`${view(s.venue)}.querySelector('.anote-s').textContent`);
      assert.ok(back.includes(`Paragraph 159 (comment-${device})`), "read back whole");
      assert.deepEqual(await app.run(WRAPS(view(s.venue))), { page: true, past: [] }, "the comment read back wraps");
      await shoot(app, `long-ask-comment-answered-${device}`);

      step("an answer in words: 25,000+ characters, sent whole");
      const WORDS = LONG(`words-${device}`);
      await app.run(`location.hash = ${J(`#/p/${s.project}/inbox/${s.caption}`)}`);
      const cbar = `${view(s.caption)}?.querySelector('.akb')`;
      await app.until(`!!${cbar}?.querySelector('.akf-w textarea')`, 20_000);
      const words = `${cbar}.querySelector('.akf-w textarea')`;
      await app.run(typeInto(words, WORDS));
      await app.until(`${words}.value.length === ${WORDS.length}`, 10_000);
      await sleep(200);
      assert.deepEqual(await app.run(FIELD_FITS(words)), OK_FIELD, "the words' field");
      await shoot(app, `long-ask-words-${device}`);
      await app.run(`${cbar}.querySelector('.akb-acts .btn.pri').click()`);
      const said = await waitFor("the caption answered", () => answerOf(app.hub, s.caption));
      assert.deepEqual(said.value, { kind: "text", text: WORDS }, "kept whole");
      await app.run(`location.hash = ${J(`#/p/${s.project}/inbox/${s.caption}`)}`);
      await app.until(`${view(s.caption)}?.textContent.includes(${J(`Paragraph 159 (words-${device})`)})`, 20_000);
      assert.deepEqual(await app.run(WRAPS(view(s.caption))), { page: true, past: [] }, "the words read back wrap");
      await shoot(app, `long-ask-words-answered-${device}`);

      step("a note on the page an ask brings (the attached comment box): 25,000+ characters, sent with the answer");
      const NOTE = LONG(`page-note-${device}`, 140);
      await app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "needs", ask: ${J(s.sign)} } })`);
      const scope = `[...document.querySelectorAll('.main.akv')].find((v) => v.querySelector('h1')?.textContent.trim() === ${J(s.signTitle)})`;
      await app.until(`!!${scope}?.querySelector('.pgr .rvpg p, .pgr .pgc p')`, 20_000);
      await app.run(click(`${scope}.querySelector('.pgr-a')`, "button", "Add notes"));
      await app.until(`${scope}.querySelector('.pgr .rvpg')?.classList.contains('on')`, 10_000);
      let open = false;
      for (let i = 0; i < 4 && !open; i++) {
        await app.run(`(${scope}.querySelector('.pgr .rvpg p').scrollIntoView({ block: 'center' }), ${scope}.querySelector('.pgr .rvpg p').click(), true)`);
        open = await app.until(`!!${scope}.querySelector('.pgr .cmb textarea')`, 4_000).then(() => true, () => false);
      }
      assert.ok(open, "the note's field opened");
      const box = `${scope}.querySelector('.pgr .cmb textarea')`;
      await app.run(typeInto(box, NOTE));
      await app.until(`${box}.value.length === ${NOTE.length}`, 10_000);
      await sleep(200);
      assert.deepEqual(await app.run(FIELD_FITS(box)), OK_FIELD, "the attached comment box");
      await shoot(app, `long-attached-comment-box-${device}`);
      await app.run(click(`${scope}.querySelector('.pgr .cmb')`, "button", "Add note"));
      await app.until(`[...${scope}.querySelectorAll('.akb .acts button')].some((b) => b.textContent.trim() === 'Send notes')`, 10_000);
      await app.run(click(`${scope}.querySelector('.akb .acts')`, "button", "Send notes"));
      await waitFor("the sign-off answered", () => answerOf(app.hub, s.sign));
      // The note is kept on the page (`note.add`), whole.
      const kept = await waitFor("the page's note kept", () => rows(app.hub, "note").find((n) => (n.body ?? "").includes(`Paragraph 0 (page-note-${device})`)));
      assert.equal(kept.body, NOTE, "the page's note kept whole");
      // The asking thread is told the note whole with the answer, its last paragraph and all, never cut.
      const LAST = NOTE.split("\n\n").at(-1);
      const toldNote = await waitFor("the asker told the page's note", () => (rows(app.hub, "thread").find((t) => t.id === s.thread)?.queued ?? []).find((m) => (m.text ?? "").includes(`Paragraph 0 (page-note-${device})`)));
      assert.ok(toldNote.text.includes(LAST), "the note's last paragraph told whole");
      assert.equal(toldNote.text.split(`(page-note-${device})`).length - 1, 140, "every paragraph told");

      step("a message with an attached comment: 25,000+ characters, taken and drawn in its thread");
      const ATTACHED = LONG(`attached-${device}`);
      const out = await app.run(`(async () => { const r = await __pill.the().send("thread.send_attached", { thread: ${J(s.thread)}, text: ${J(LONG(`words-with-${device}`, 40))}, notes: [{ anchor: { on: "diff", path: "src/plan.md", line: 3, side: "new" }, text: ${J(ATTACHED)} }] }).answer; return { ok: r.ok, reason: r.reason ?? null }; })()`);
      assert.deepEqual(out, { ok: true, reason: null }, "taken");
      const queued = await waitFor("the message queued", () => (rows(app.hub, "thread").find((t) => t.id === s.thread)?.queued ?? []).find((m) => (m.text ?? "").includes(`Paragraph 159 (attached-${device})`)));
      assert.ok(queued.text.includes(`Paragraph 0 (attached-${device})`), "the comment whole");
      await app.run(`__pill.go({ project: ${J(s.project)}, screen: { kind: "thread", id: ${J(s.thread)} } })`);
      // It waits in the thread's queue (nothing serves its model, so no turn runs it): the thread opens with it queued.
      await app.until(`!!document.querySelector('.th') && /Queued/.test(document.querySelector('.th').innerText)`, 20_000);
      await sleep(400);
      assert.equal(await app.run(`document.documentElement.scrollWidth <= innerWidth + 1`), true, "no sideways scroll in the thread");
      await shoot(app, `long-attached-thread-${device}`);

      const errors = app.said.filter((m) => m.level === "error" && !/favicon|ERR_|net::/i.test(m.text));
      assert.deepEqual(errors, [], "nothing went wrong on the page");
    } finally {
      await app.close();
    }
  });
}
