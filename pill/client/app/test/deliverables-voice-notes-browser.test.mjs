// Deliverable voice notes (Deliverables spec Open point 12) in a real headless Chrome, on the page of
// deliverables-voice-harness.mjs: the app's own mic (Dictation's `VoiceButton`) on Notes' new note, a reply and a
// draft's edit (the surface has no field at its foot: what is said about a file is a note, `#38561`), with the recorder
// staged (`stage`, no microphone in a headless Chrome). The words land at the field's cursor with the focus back in it
// and go out through the field's own send (note_add, a queued reply sent as note_update, a draft's note_update), marked
// spoken, never signed; a file of no thread starts its thread from More with no words of its own; words written while
// a send is on its way stay; a mic's status (why nothing came) lies inside Notes wherever Notes is drawn; a mic with
// nothing set up opens Settings; none in a card or where the app handed none in; and every mic, its × and its stop are
// a finger's 44px on a tablet and a phone, the field still roomy, a selection chip too. The pure parts:
// deliverables-voice-notes.test.mjs.

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------------------------------------- in Chrome

const AGENT = { kind: "thread", thread: "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV" };
const ME = { kind: "member", member: "mem_1" };
const T = "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const note = (id, over = {}) => ({ id, deliverable: "del_v", revision: "rev_6", selector: { kind: "whole" }, body: "b", author: ME, batch_state: "draft", status: "open", remap_state: "exact", created_at: 1, updated_at: 1, ...over });
const SENT = note("dnt_sent", { body: "Check this against the ledger.", author: AGENT, batch_state: "sent", sent_at: 1 });

describe("Open point 12: the mic on a deliverable's note fields, in Chrome", { skip: !process.env.CHROME && "CHROME is not set" }, () => {
  let h;
  let page;
  before(async () => {
    const { harness } = await import("./deliverables-voice-harness.mjs");
    h = await harness();
    page = h.page;
  });
  after(async () => {
    await page?.run(`(window.__m?.dispose(), true)`).catch(() => {});
    await h?.close();
  });
  const mount = (o) => page.run(`(window.__m?.dispose(), window.__m = __t.mount(${J(o)}), true)`);
  /** Speaks `words` into the mic in `scope`: a staged recording on that mic, then its words given as a real one's are. */
  const speak = async (scope, words) => {
    const id = await page.run(`__q(${J(`${scope} [data-mic]`)}).dataset.mic`);
    assert.equal(await page.run(`__t.stage("recording", ${J(id)}, { since: Date.now() - 3000 })`), true);
    await page.until(`!!__q(${J(`${scope} .vb.on`)}) && /^0:0\\d$/.test(__text(${J(`${scope} .vb.on .vbt`)}))`);
    assert.equal(await page.run(`__q(${J(`${scope} .vb.on button[aria-pressed=true]`)}).getAttribute("aria-label")`), "Stop and write it down");
    await page.run(`__t.stage(null, ${J(id)}, { text: ${J(words)} })`);
    await page.until(`!__q(${J(`${scope} .vb.on`)})`);
  };
  const type = (sel, value, at) =>
    page.run(`(() => { const f = __q(${J(sel)}); f.focus(); f.value = ${J(value)}; f.dispatchEvent(new InputEvent("input", { bubbles: true })); const c = ${J(at ?? null)} ?? f.value.length; f.setSelectionRange(c, c); return true; })()`);
  const value = (sel) => page.run(`__q(${J(sel)}).value`);
  const focused = (sel) => page.run(`document.activeElement === __q(${J(sel)})`);
  const calls = (name) => page.run(`__m.log.calls.filter((c) => c.name === ${J(name)}).map((c) => c.args)`);

  test("mounted on every Notes field and nowhere else; never in a card; none where the app handed none in", async () => {
    // A thread to send to (Ask again's line goes there): still no field of the surface's own at its foot.
    await mount({ placement: "fullpage", thread: T, steer: true, notesOpen: true, notes: [SENT, note("dnt_d1")] });
    await page.until(`!!__q(".dlv-notes-field [data-mic]")`);
    assert.equal(await page.run(`__q(".dlv-notes-field .dlv-compose-acts > .vb + button[type=submit]")?.textContent.trim()`), "Add note", "the mic beside Add note");
    assert.equal(await page.run(`__q(".dlv-notes-field [data-mic] > button:last-child").getAttribute("aria-label")`), "Speak");
    // A draft waits: the foot is the tray's alone (what waits, and its one send), never a field.
    assert.equal(await page.run(`__m.el.querySelectorAll(".dlv-steer, .dlv-steer-foot, .dlv-foot input, .dlv-foot textarea").length`), 0, "no field at the foot");
    assert.equal(await page.run(`[...__m.el.querySelectorAll(".dlv-foot")].every((f) => !!f.querySelector(".dlv-tray-foot"))`), true, "any foot is the tray");
    await page.run(`(__btn("Reply").click(), true)`);
    await page.until(`!!__q('.dlv-note[data-note="dnt_sent"] form [data-mic]')`);
    await page.run(`(__q('.dlv-note[data-note="dnt_d1"] .dlv-row-actions .dlv-link').click(), true)`);
    await page.until(`!!__q('.dlv-note[data-note="dnt_d1"] textarea[aria-label="Edit note"]') && !!__q('.dlv-note[data-note="dnt_d1"] [data-mic]')`);
    assert.equal(await page.run(`__m.el.querySelectorAll("[data-mic]").length`), 3, "new note, reply, edit");
    assert.equal(await page.run(`__m.el.querySelectorAll("[data-mic]").length === __m.el.querySelectorAll(".dlv-notes [data-mic]").length`), true, "every mic inside Notes");
    // Each Notes mic is described by its own field's name (M4, m2): three "Speak" buttons, each tied to what it writes
    // into, through a visually hidden span, never the textarea (whose description would be the words in it).
    for (const [scope, field, name] of [
      [".dlv-notes-field", ".dlv-notes-field textarea", "Add a note"],
      ['.dlv-note[data-note="dnt_sent"] form', '.dlv-note[data-note="dnt_sent"] form textarea', "Reply"],
      ['.dlv-note[data-note="dnt_d1"]', '.dlv-note[data-note="dnt_d1"] textarea[aria-label="Edit note"]', "Edit note"],
    ]) {
      const tie = await page.run(`(() => {
        const b = __q(${J(`${scope} [data-mic] > button:last-child`)});
        const f = __q(${J(field)});
        const by = b.getAttribute("aria-describedby");
        const d = by && document.getElementById(by);
        const r = d?.getBoundingClientRect();
        return { label: b.getAttribute("aria-label"), by, id: f.id, tag: d?.tagName, cls: d?.className, text: d?.textContent, w: r?.width, h: r?.height, same: document.querySelectorAll("#" + CSS.escape(by)).length };
      })()`);
      assert.equal(tie.label, "Speak", `${scope}: the label as it was`);
      assert.ok(tie.id && tie.by && tie.by !== tie.id, `${scope}: not described by the textarea (${J(tie)})`);
      assert.deepEqual([tie.tag, tie.cls, tie.text, tie.same], ["SPAN", "dlv-vh", name, 1], `${scope}: described by its field's hidden name (${J(tie)})`);
      assert.ok(tie.w <= 1 && tie.h <= 1, `${scope}: the name is visually hidden (${J(tie)})`);
    }
    assert.equal(await page.run(`new Set([...__m.el.querySelectorAll(".dlv-notes [data-mic] > button:last-child")].map((b) => b.getAttribute("aria-describedby"))).size`), 3, "three fields, three ids");

    await mount({ placement: "inline", thread: T, notesOpen: true, notes: [SENT] });
    await page.until(`!!__q(".t-probe")`);
    assert.equal(await page.run(`__m.el.querySelectorAll("[data-mic]").length`), 0, "a card is a glimpse: nothing to write in");

    await mount({ placement: "fullpage", thread: T, steer: true, notesOpen: true, mic: false });
    await page.until(`!!__q(".dlv-notes-field textarea")`);
    assert.equal(await page.run(`__m.el.querySelectorAll("[data-mic], .vb").length`), 0, "no mic handed in: the fields alone");
    assert.equal(await page.run(`__q(".dlv-notes-field button[type=submit]").textContent.trim()`), "Add note");
    await mount({ placement: "fullpage", thread: T, notesOpen: true, mic: false, notes: [SENT, note("dnt_d1")] });
    await page.until(`!!__btn("Reply")`);
    await page.run(`(__btn("Reply").click(), __q('.dlv-note[data-note="dnt_d1"] .dlv-row-actions .dlv-link').click(), true)`);
    await page.until(`!!__q('.dlv-note[data-note="dnt_sent"] form textarea') && !!__q('textarea[aria-label="Edit note"]')`);
    assert.equal(await page.run(`__m.el.querySelectorAll(".has-mic").length`), 0, "no mic: the rows laid out as without one");
  });

  test("a new note: the words at the cursor, the focus back in the field, Add note sends them as note_add", async () => {
    await mount({ placement: "panel", thread: T, notesOpen: true });
    await page.until(`!!__q(".dlv-notes-field [data-mic]")`);
    await type(".dlv-notes-field textarea", "Check the totals", 5);
    await speak(".dlv-notes-field", "again");
    assert.equal(await value(".dlv-notes-field textarea"), "Check again the totals");
    assert.equal(await focused(".dlv-notes-field textarea"), true, "the focus is back in the field");
    assert.equal(await page.run(`__q(".dlv-notes-field textarea").selectionStart`), 11, "the cursor after the words");
    await page.run(`(__q(".dlv-notes-field button[type=submit]").click(), true)`);
    await page.until(`__m.log.calls.some((c) => c.name === "deliverable.note_add")`);
    const [add] = await calls("deliverable.note_add");
    assert.equal(add.body, "Check again the totals", "the words alone: never signed");
    assert.equal(add.voice, true, "marked spoken instead");
    await page.until(`__q(".dlv-notes-field textarea").value === ""`);

    // Into an empty field the words alone enable Add note.
    await speak(".dlv-notes-field", "Round the tax line");
    assert.equal(await value(".dlv-notes-field textarea"), "Round the tax line");
    assert.equal(await page.run(`__q(".dlv-notes-field button[type=submit]").disabled`), false);
  });

  test("a reply: spoken into its field, queued with Reply inside its card, sent by Send updates to thread in the batch (#36396)", async () => {
    await mount({ placement: "panel", thread: T, notesOpen: true, notes: [SENT] });
    await page.until(`!!__btn("Reply")`);
    await page.run(`(__btn("Reply").click(), true)`);
    const form = `.dlv-note[data-note="dnt_sent"] form`;
    await page.until(`!!__q(${J(`${form} [data-mic]`)})`);
    await speak(form, "Done, matched to the ledger");
    assert.equal(await value(`${form} textarea`), "Done, matched to the ledger");
    assert.equal(await focused(`${form} textarea`), true);
    await page.run(`(__q(${J(`${form} button[type=submit]`)}).click(), true)`);
    // Waiting inside the card it answers (Google Docs–style), never in a list of its own.
    await page.until(`!!__q('.dlv-note[data-note="dnt_sent"] [data-reply="waiting"]')`);
    assert.equal(await page.run(`__text('.dlv-note[data-note="dnt_sent"] [data-reply="waiting"] .dlv-reply > span:not(.dlv-note-by)')`), "Done, matched to the ledger");
    await page.run(`(__btn("Send updates to thread").click(), true)`);
    await page.until(`__m.log.calls.some((c) => c.name === "deliverable.note_send_batch")`);
    const [batch] = await calls("deliverable.note_send_batch");
    assert.deepEqual(batch.replies, [{ note: "dnt_sent", body: "Done, matched to the ledger", voice: true }], "the reply rides in the one batch");
    assert.deepEqual(await calls("deliverable.note_update"), [], "never a note_update of its own");
  });

  test("a draft's edit: the words after its own, Save sends the whole body", async () => {
    await mount({ placement: "panel", thread: T, notesOpen: true, notes: [note("dnt_d1", { body: "Tighten the intro" })] });
    await page.until(`!!__q('.dlv-note[data-note="dnt_d1"] .dlv-row-actions .dlv-link')`);
    await page.run(`(__q('.dlv-note[data-note="dnt_d1"] .dlv-row-actions .dlv-link').click(), true)`);
    const row = `.dlv-note[data-note="dnt_d1"]`;
    await page.until(`!!__q(${J(`${row} [data-mic]`)})`);
    await page.run(`(() => { const f = __q(${J(`${row} textarea`)}); f.setSelectionRange(f.value.length, f.value.length); return true; })()`);
    await speak(row, "and the summary");
    assert.equal(await value(`${row} textarea`), "Tighten the intro and the summary");
    await page.run(`(__btn("Save").click(), true)`);
    await page.until(`__m.log.calls.some((c) => c.name === "deliverable.note_update")`);
    assert.deepEqual(await calls("deliverable.note_update"), [{ note: "dnt_d1", body: "Tighten the intro and the summary", voice: true }]);
  });

  test("dictated mark: a spoken note or reply shows the quiet Dictated mark; a typed one none; waiting ones the waveform", async () => {
    const spokenSent = note("dnt_vs", { body: "make the header bolder", author: ME, batch_state: "sent", sent_at: 1, voice: true, replies: [
      { author: AGENT, body: "Done.", at: 2 },
      { author: ME, body: "actually eight percent", at: 3, voice: true },
    ] });
    await mount({ placement: "panel", thread: T, notesOpen: true, notes: [spokenSent, SENT, note("dnt_vd", { body: "spoken draft", voice: true }), note("dnt_td", { body: "typed draft" })] });
    await page.until(`!!__q('.dlv-note[data-note="dnt_vs"]')`);
    const marks = (sel) => page.run(`[...__m.el.querySelectorAll(${J(sel)})].length`);
    assert.equal(await marks('.dlv-note[data-note="dnt_vs"] > .me-dict, .dlv-note[data-note="dnt_vs"] > [data-slot="popover-trigger"] > .me-dict'), 1, "under the spoken note's words");
    assert.equal(await marks('.dlv-note[data-note="dnt_sent"] .me-dict'), 0, "a typed note: no mark");
    const replyMarks = await page.run(`[...__m.el.querySelectorAll('.dlv-note[data-note="dnt_vs"] .dlv-reply')].map((r) => !!r.querySelector(".me-dict"))`);
    assert.deepEqual(replyMarks, [false, true], "only the spoken reply");
    assert.equal(await page.run(`__text('.dlv-note[data-note="dnt_vs"] > .me-dict, .dlv-note[data-note="dnt_vs"] > [data-slot="popover-trigger"]')`), "Dictated");
    assert.equal(await marks('.dlv-note[data-note="dnt_vd"] .dlv-note-by > .qdict'), 1, "a spoken draft: the waveform beside You, not sent");
    assert.equal(await marks('.dlv-note[data-note="dnt_vd"] .me-dict'), 0, "nothing told yet: no word on it");
    assert.equal(await marks('.dlv-note[data-note="dnt_td"] .qdict'), 0);
    // The mark sits under the words on their start edge, never across the rail.
    const box = await page.run(`(() => { const m = __q('.dlv-note[data-note="dnt_vs"] .me-dict').getBoundingClientRect(); const b = __q('.dlv-note[data-note="dnt_vs"] > .dlv-note-body').getBoundingClientRect(); return { mt: m.top, bb: b.bottom, ml: m.left, bl: b.left, mw: m.width, bw: b.width }; })()`);
    assert.ok(box.mt >= box.bb - 1 && Math.abs(box.ml - box.bl) <= 8 && box.mw < box.bw, J(box));

    // Pressed, it says what it means.
    await page.run(`(__q('.dlv-note[data-note="dnt_vs"] .me-dict').click(), true)`);
    await page.until(`!!document.querySelector(".dict-pop")`);
    assert.match(await page.run(`document.querySelector(".dict-pop").textContent`), /Sent with dictation/);
    await page.run(`(document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })), true)`);
  });

  test("dictated mark: a spoken reply waits marked; a draft rewritten by hand, or a field emptied, goes unmarked", async () => {
    await mount({ placement: "panel", thread: T, notesOpen: true, notes: [SENT, note("dnt_vd", { body: "spoken draft", voice: true })] });
    await page.until(`!!__btn("Reply")`);
    await page.run(`(__btn("Reply").click(), true)`);
    const form = `.dlv-note[data-note="dnt_sent"] form`;
    await page.until(`!!__q(${J(`${form} [data-mic]`)})`);
    await speak(form, "Looks right");
    await page.run(`(__q(${J(`${form} button[type=submit]`)}).click(), true)`);
    await page.until(`!!__q('.dlv-note[data-note="dnt_sent"] [data-reply="waiting"] .dlv-note-by > .qdict')`);

    // The spoken draft, edited by hand (emptied and retyped): saved without its mark.
    const row = `.dlv-note[data-note="dnt_vd"]`;
    await page.run(`(__q(${J(`${row} .dlv-row-actions .dlv-link`)}).click(), true)`);
    await page.until(`!!__q(${J(`${row} textarea`)})`);
    await type(`${row} textarea`, "");
    await type(`${row} textarea`, "typed over");
    await page.run(`(__btn("Save").click(), true)`);
    await page.until(`__m.log.calls.some((c) => c.name === "deliverable.note_update" && c.args.body)`);
    assert.deepEqual((await calls("deliverable.note_update")).filter((a) => a.body), [{ note: "dnt_vd", body: "typed over" }]);
    // Saved: the edit closes once the hub took it (one write at a time: Add note waits for it).
    await page.until(`!__q(${J(`${row} textarea`)})`);

    // Spoken into the new note's field, then emptied and typed: Add note sends it unmarked.
    await speak(".dlv-notes-field", "scratch that");
    await type(".dlv-notes-field textarea", "");
    await type(".dlv-notes-field textarea", "Typed instead");
    await page.until(`!__q(".dlv-notes-field button[type=submit]").disabled`);
    assert.equal(await value(".dlv-notes-field textarea"), "Typed instead");
    await page.run(`(__q(".dlv-notes-field button[type=submit]").click(), true)`);
    await page.until(`__m.log.calls.some((c) => c.name === "deliverable.note_add")`).catch(async (e) => {
      throw new Error(`${e.message}: ${J(await page.run(`({ calls: __m.log.calls, error: __text(".dlv-error"), value: __q(".dlv-notes-field textarea").value })`))}`);
    });
    const [add] = await calls("deliverable.note_add");
    assert.equal(add.body, "Typed instead");
    assert.equal(add.voice, undefined, "typed: the field is left out");

    await page.run(`(__btn("Send updates to thread").click(), true)`);
    await page.until(`__m.log.calls.some((c) => c.name === "deliverable.note_send_batch" && c.args.replies)`);
    assert.deepEqual((await calls("deliverable.note_send_batch")).find((a) => a.replies).replies, [{ note: "dnt_sent", body: "Looks right", voice: true }]);
  });

  test("Start thread from More: a file of no thread starts one with no words of its own; the new draft holds none", async () => {
    await page.run(`(__t.draft.clear(), true)`);
    await mount({ placement: "fullpage", standalone: true });
    await page.until(`!!__q(".dlv [aria-label=More]")`);
    // The waiting replies are kept per file across mounts (replyQueue.ts) and the test before sent one on this same
    // file: its queue empties once that send settles, so the foot it drew is waited out here, never raced.
    await page.until(`__m.el.querySelectorAll(".dlv-foot").length === 0`, 5000).catch(() => {});
    assert.equal(await page.run(`__m.el.querySelectorAll(".dlv-steer, .dlv-steer-foot, .dlv-foot").length`), 0, "no field at the foot to start it from");
    await page.run(`(__q(".dlv [aria-label=More]").click(), true)`);
    await page.until(`[...document.querySelectorAll("[role=menuitem]")].some((m) => m.textContent.trim() === "Start thread")`);
    await page.run(`([...document.querySelectorAll("[role=menuitem]")].find((m) => m.textContent.trim() === "Start thread").click(), true)`);
    await page.until(`__m.log.started.length === 1`);
    assert.deepEqual(await page.run(`__m.log.started`), [""], "started with nothing typed or spoken");
    assert.equal(await page.run(`__t.draft.words()`), "", "the draft holds nothing");
    assert.equal(await page.run(`__t.draft.dictated()`), false, "and no dictated mark");
    await page.run(`(__t.draft.clear(), true)`);
  });

  test("a new note and a draft's edit go at once (M1, Wave E2): the field empty and open at once, words written meanwhile kept", async () => {
    await mount({ placement: "fullpage", thread: T, notesOpen: true, slow: 400, notes: [note("dnt_d1", { body: "Tighten the intro" })] });
    await page.until(`!!__q(".dlv-notes-field textarea")`);
    await type(".dlv-notes-field textarea", "Note one");
    // Added: drawn in Ready to send and the field emptied in the same frame, long before the hub's 400ms answer.
    const at = await page.run(`(async () => {
      __q(".dlv-notes-field button[type=submit]").click();
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
      return { field: __q(".dlv-notes-field textarea").value, drafts: [...__m.el.querySelectorAll(".dlv-ready .dlv-note.is-draft .dlv-note-body")].map((b) => b.textContent.trim()), calls: __m.log.calls.length };
    })()`);
    assert.deepEqual(at, { field: "", drafts: ["Tighten the intro", "Note one"], calls: 1 }, "cleared and drawn at once");
    // Words written while it is on its way are the next note's: kept, the field never locked.
    await type(".dlv-notes-field textarea", "Note two");
    assert.equal(await page.run(`__q(".dlv-notes-field button[type=submit]").disabled`), false, "never locked");
    await sleep(600);
    assert.equal(await value(".dlv-notes-field textarea"), "Note two", "never written over");

    // Anew: a draft's edit closes at once on the words saved, drawn on the draft before the hub answers.
    await mount({ placement: "fullpage", thread: T, notesOpen: true, slow: 400, notes: [note("dnt_d1", { body: "Tighten the intro" })] });
    const row = `.dlv-note[data-note="dnt_d1"]`;
    await page.until(`!!__q(${J(`${row} .dlv-row-actions .dlv-link`)})`);
    await page.run(`(__q(${J(`${row} .dlv-row-actions .dlv-link`)}).click(), true)`);
    await page.until(`!!__q(${J(`${row} textarea`)})`);
    await type(`${row} textarea`, "Tighten the intro, and the end");
    const saved = await page.run(`(async () => {
      __btn("Save").click();
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
      return { open: !!__q(${J(`${row} textarea`)}), body: __q(${J(`${row} .dlv-note-body`)})?.textContent.trim() ?? null, calls: __m.log.calls.filter((c) => c.name === "deliverable.note_update").length };
    })()`);
    assert.deepEqual(saved, { open: false, body: "Tighten the intro, and the end", calls: 1 }, "closed and drawn at once");
  });

  test("a mic's status (why nothing came) lies inside Notes, never cut: Add note, a reply, a draft's edit; Side Panel, Expanded, phone", async () => {
    const WHY = "Choose a transcription model first";
    for (const d of [
      { name: "panel", width: 1200, height: 900, placement: "panel", side: 420 },
      { name: "fullpage", width: 1200, height: 900, placement: "fullpage" },
      { name: "mobile", width: 390, height: 844, mobile: true, touch: true, placement: "mobile" },
    ]) {
      await page.emulate(d);
      await mount({ placement: d.placement, side: d.side, thread: T, steer: d.placement !== "panel", notesOpen: true, notes: [SENT, note("dnt_d1", { body: "Tighten the intro" })] });
      await page.until(`!!__btn("Reply") && !!__q('.dlv-note[data-note="dnt_d1"] .dlv-row-actions .dlv-link')`);
      await page.run(`(__btn("Reply").click(), __q('.dlv-note[data-note="dnt_d1"] .dlv-row-actions .dlv-link').click(), true)`);
      await page.until(`!!__q('.dlv-note[data-note="dnt_sent"] form [data-mic]') && !!__q('.dlv-note[data-note="dnt_d1"] [data-mic]')`);
      // A sheet (the Side Panel's, the phone's) rises into place: measured once it stands in the body, never on its way.
      const settled = `(() => { const n = __q(".dlv-notes").getBoundingClientRect(), b = __q(".dlv-body").getBoundingClientRect(); return !__q(".dlv-notes").getAnimations({ subtree: true }).some((a) => a.playState === "running" && /transform|height|top|translate/.test(a.transitionProperty ?? a.animationName ?? "")) && n.top >= b.top - 0.5 && n.bottom <= b.bottom + 0.5; })()`;
      await page.until(settled, 5000).catch(async (e) => {
        const r = await page.run(`(() => { const r = (s) => { const b = __q(s).getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.right), Math.round(b.bottom)]; }; return { notes: r(".dlv-notes"), body: r(".dlv-body"), anims: __q(".dlv-notes").getAnimations({ subtree: true }).map((a) => (a.transitionProperty ?? a.animationName) + ":" + a.playState) }; })()`);
        throw new Error(`${d.name}: Notes never stood inside the body: ${J(r)}\n${e.message}`);
      });
      for (const [what, scope] of [
        ["Add note", ".dlv-notes-field"],
        ["Reply", '.dlv-note[data-note="dnt_sent"] form'],
        ["Edit", '.dlv-note[data-note="dnt_d1"]'],
      ]) {
        const id = await page.run(`(() => { const s = __q(${J(scope)}); s.scrollIntoView({ block: "center" }); return s.querySelector("[data-mic]").dataset.mic; })()`);
        await page.run(`(__t.stage(null, ${J(id)}, { said: ${J(WHY)} }), true)`);
        await page.until(`__text(${J(`${scope} .vbw`)}) === ${J(WHY)}`);
        // Inside Notes and inside every box on the way up that cuts what overflows it (the list's scroll, the sheet,
        // the body): the whole of the words shows.
        const fit = await page.run(`(() => {
          const w = __q(${J(`${scope} .vbw`)}).getBoundingClientRect();
          const out = [];
          const inside = (el, name) => { const r = el.getBoundingClientRect(); if (w.left < r.left - 0.5 || w.right > r.right + 0.5 || w.top < r.top - 0.5 || w.bottom > r.bottom + 0.5) out.push(name + " " + JSON.stringify([Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)])); };
          inside(__q(".dlv-notes"), ".dlv-notes");
          for (let el = __q(${J(`${scope} .vbw`)}).parentElement; el && el !== document.body; el = el.parentElement) {
            const cs = getComputedStyle(el);
            if (cs.overflowX !== "visible" || cs.overflowY !== "visible") inside(el, el.className || el.tagName);
          }
          if (w.left < 0 || w.right > innerWidth || w.top < 0 || w.bottom > innerHeight) out.push("the screen");
          return { box: [Math.round(w.left), Math.round(w.top), Math.round(w.right), Math.round(w.bottom)], out };
        })()`);
        assert.deepEqual(fit.out, [], `${d.name} ${what}: the status at ${J(fit.box)} is cut by ${fit.out.join(", ")}`);
        // Put away again, as a press of the mic would.
        await page.run(`(__t.stage("recording", ${J(id)}), __t.stage(null, ${J(id)}), true)`);
        await page.until(`!__q(${J(`${scope} .vbw`)})`);
      }
    }
    await page.emulate({ width: 1200, height: 900 });
  });

  test("a mic's status goes as its field is typed in, sent or closed; the mic's own words never put it away (m1)", async () => {
    await mount({ placement: "panel", thread: T, notesOpen: true, notes: [SENT, note("dnt_d1", { body: "Tighten the intro" })] });
    await page.until(`!!__btn("Reply") && !!__q('.dlv-note[data-note="dnt_d1"] .dlv-row-actions .dlv-link')`);
    const micOf = (scope) => page.run(`__q(${J(`${scope} [data-mic]`)}).dataset.mic`);
    const show = async (scope, why = "No microphone access") => {
      await page.run(`(__t.stage(null, ${J(await micOf(scope))}, { said: ${J(why)} }), true)`);
      await page.until(`__text(${J(`${scope} .vbw`)}) === ${J(why)}`);
    };
    const gone = (scope, what) => page.until(`!__q(${J(`${scope} .vbw`)})`, 3000).catch(() => assert.fail(`${scope}: the status stayed after ${what}`));

    // Add note: typed in, then sent.
    const add = ".dlv-notes-field";
    await show(add);
    await type(`${add} textarea`, "Check the totals");
    await gone(add, "typing");
    await show(add);
    await page.run(`(__q(${J(`${add} button[type=submit]`)}).click(), true)`);
    await gone(add, "Add note");
    // The mic's own words come in through the field's input (insertAt): "Kept as spoken", said after them, stays.
    await page.until(`__q(${J(`${add} textarea`)}).value === ""`);
    const id = await micOf(add);
    await page.run(`(__t.stage("recording", ${J(id)}), __t.stage(null, ${J(id)}, { text: "round the tax line", said: "Kept as spoken" }), true)`);
    await page.until(`__q(${J(`${add} textarea`)}).value === "round the tax line"`);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(await page.run(`__text(${J(`${add} .vbw`)})`), "Kept as spoken", "the mic's words are not the member's edit");
    await type(`${add} textarea`, "round the tax line, please");
    await gone(add, "typing after the mic's words");

    // A reply: typed in, then queued; another, closed by Cancel (the mic gone with its field).
    await page.run(`(__btn("Reply").click(), true)`);
    const form = `.dlv-note[data-note="dnt_sent"] form`;
    await page.until(`!!__q(${J(`${form} [data-mic]`)})`);
    await show(form);
    await type(`${form} textarea`, "Matched");
    await gone(form, "typing a reply");
    await show(form);
    await page.run(`(__q(${J(`${form} button[type=submit]`)}).click(), true)`);
    await page.until(`!__q(${J(form)})`);
    assert.equal(await page.run(`[...document.querySelectorAll(".vbw")].length`), 0, "a reply queued: no status left behind");

    // A draft's edit: shown, then Cancel; shown again, then Save.
    const row = `.dlv-note[data-note="dnt_d1"]`;
    const edit = async () => {
      await page.run(`(__q(${J(`${row} .dlv-row-actions .dlv-link`)}).click(), true)`);
      await page.until(`!!__q(${J(`${row} [data-mic]`)})`);
    };
    await edit();
    await show(row);
    await page.run(`([...__q(${J(row)}).querySelectorAll("button")].find((b) => b.textContent.trim() === "Cancel").click(), true)`);
    await page.until(`!__q(${J(`${row} textarea`)})`);
    assert.equal(await page.run(`document.querySelectorAll(".vbw").length`), 0, "an edit cancelled: no status left behind");
    await edit();
    await show(row);
    await page.run(`(__btn("Save").click(), true)`);
    await gone(row, "Save");
    // Unmounted with its status up, nothing else done (Notes torn down): the recorder holds nothing a mic no longer
    // there said.
    await mount({ placement: "panel", thread: T, notesOpen: true });
    await page.until(`!!__q(".dlv-notes-field [data-mic]")`);
    await show(add);
    assert.notEqual(await page.run(`__t.said()`), null);
    await page.run(`(window.__m.dispose(), window.__m = null, true)`);
    assert.equal(await page.run(`__t.said()`), null, "the mic gone: its status with it");
  });

  test("Escape cancels the mic's recording and goes no further; the next Escape is the host's; an overlay over the mic and IME first (M3)", async () => {
    await mount({ placement: "fullpage", thread: T, notesOpen: true, real: true, notes: [SENT] });
    await page.until(`!!__q(".dlv-notes-field [data-mic]") && !!__q(".dla-md, .dla-doc, article")`, 20_000);
    const add = ".dlv-notes-field";
    const id = await page.run(`__q(${J(`${add} [data-mic]`)}).dataset.mic`);
    /** An Escape pressed where the focus is (or on `sel`), as a key's keydown is: whether anything took it. */
    const esc = (sel, init = {}) =>
      page.run(`(() => { const t = ${sel ? `__q(${J(sel)}) ?? document.querySelector(${J(sel)})` : "document.activeElement ?? document.body"}; const e = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...${J(init)} }); t.dispatchEvent(e); return e.defaultPrevented; })()`);
    const recording = () => page.run(`!!__q(${J(`${add} .vb.on`)})`);
    const rec = async () => {
      await page.run(`(__t.stage("recording", ${J(id)}, { since: Date.now() - 2000 }), true)`);
      await page.until(`!!__q(${J(`${add} .vb.on`)})`);
    };

    // Find open, the words typed in the new note, its mic recording: Escape in the field cancels the recording alone.
    // Find from its button in the bar, or ⌘F / Ctrl+F where the bar has no room for it.
    await page.run(`(() => { const b = __q(".dlv-find-btn"); if (b) return (b.click(), true); for (const k of [{ ctrlKey: true }, { metaKey: true }]) __q(".dlv").dispatchEvent(new KeyboardEvent("keydown", { key: "f", bubbles: true, cancelable: true, ...k })); return true; })()`);
    await page.until(`!!__q(".dlv-find")`);
    await type(`${add} textarea`, "Check the totals");
    await rec();
    assert.equal(await esc(`${add} textarea`), true, "taken");
    await page.until(`!__q(${J(`${add} .vb.on`)})`, 3000);
    assert.equal(await value(`${add} textarea`), "Check the totals", "the words kept");
    assert.equal(await page.run(`!!__q(".dlv-find") && !!__q(".dlv-notes")`), true, "Find and Notes still open");
    // At rest (a status shown too), the next Escape is the host's: Find closes.
    await page.run(`(__t.stage(null, ${J(id)}, { said: "Nothing heard" }), true)`);
    await page.until(`!!__q(${J(`${add} .vbw`)})`);
    await esc(`${add} textarea`);
    await page.until(`!__q(".dlv-find")`, 3000);
    assert.equal(await page.run(`!!__q(".dlv-notes")`), true, "Notes still open");

    // The focus on the mic's × (gone as it cancels): kept on the mic's button, never let fall to the page.
    await rec();
    await page.run(`(__q(${J(`${add} .vb.on button[aria-label="Cancel recording"]`)}).focus(), true)`);
    assert.equal(await esc(), true);
    await page.until(`!__q(${J(`${add} .vb.on`)})`, 3000);
    assert.equal(await page.run(`document.activeElement === __q(${J(`${add} [data-mic] > button:last-child`)})`), true, "the focus on the mic");

    // Mid-composition (an IME's Escape): never the recording's.
    await rec();
    assert.equal(await esc(`${add} textarea`, { isComposing: true }), false, "an IME's Escape passes");
    assert.equal(await recording(), true, "still recording");

    // An overlay over the mic (a dialog opened after it): its Escape first, the recording going on.
    await page.run(`(() => { const d = document.createElement("div"); d.setAttribute("role", "dialog"); d.id = "t-over"; d.tabIndex = -1; d.style.cssText = "position:fixed;top:10px;left:10px;width:80px;height:40px;background:red"; document.body.append(d); d.focus(); return true; })()`);
    assert.equal(await esc("#t-over"), false, "the dialog's, not taken");
    assert.equal(await recording(), true, "still recording under the dialog");
    // From the field too, while the dialog is open over it.
    assert.equal(await esc(`${add} textarea`), false);
    assert.equal(await recording(), true);
    await page.run(`(document.getElementById("t-over").remove(), true)`);
    assert.equal(await esc(`${add} textarea`), true, "the dialog gone: the recording's");
    await page.until(`!__q(${J(`${add} .vb.on`)})`, 3000);

    // Starting and writing down are the recording's too.
    for (const p of ["starting", "working"]) {
      await page.run(`(__t.stage(${J(p)}, ${J(id)}), true)`);
      await page.until(`!!__q(${J(`${add} .vb.busy`)})`);
      assert.equal(await esc(`${add} textarea`), true, `${p}: taken`);
      await page.until(`!__q(${J(`${add} .vb.busy`)})`, 3000);
    }
    // At rest, nothing taken.
    assert.equal(await esc(`${add} textarea`), false, "idle: Escape passes");
  });

  test("a mic with nothing set up opens Settings on Dictation, and never reads a hub line that is not there", async () => {
    await mount({ placement: "panel", thread: T, notesOpen: true });
    await page.until(`!!__q(".dlv-notes-field [data-mic]")`);
    const before = await page.run(`__t.setup.opened`);
    await page.run(`(__q(".dlv-notes-field [data-mic] > button:last-child").click(), true)`);
    await page.until(`__t.setup.opened === ${before + 1}`);
    assert.deepEqual(page.said.filter((s) => /not started|Uncaught/.test(s)), [], "no read of a line that is not there");
  });

  test("a finger's mic: 44px on a tablet and a phone, the field still roomy, nothing past its edge, recording too", async () => {
    const { COARSE_FLAGS } = await import("./deliverables-voice-harness.mjs");
    page = await h.open(COARSE_FLAGS);
    const box = (sel) => page.run(`(() => { const r = __q(${J(sel)}).getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) }; })()`);
    for (const d of [
      { name: "tablet", width: 834, height: 1194, touch: true, mobile: false, placement: "fullpage" },
      { name: "phone", width: 390, height: 844, touch: true, mobile: true, placement: "mobile" },
    ]) {
      await page.emulate(d);
      await mount({ placement: d.placement, thread: T, notesOpen: true, edits: true, notes: [note("dnt_d1")] });
      await page.until(`!!__q(".dlv-notes-field [data-mic]")`);
      assert.equal(await page.run(`matchMedia("(pointer: coarse)").matches`), true, `${d.name}: a finger`);
      const scope = ".dlv-notes-field";
      const mic = await box(`${scope} [data-mic] > button:last-child`);
      assert.ok(mic.w >= 44 && mic.h >= 44, `${d.name} ${scope}: the mic is ${mic.w}×${mic.h}`);
      const edge = await box(scope);
      assert.ok(mic.l >= edge.l && mic.r <= edge.r, `${d.name} ${scope}: the mic inside its row (${J(mic)} in ${J(edge)})`);
      const input = await box(`${scope} textarea`);
      assert.ok(input.w >= 80, `${d.name}: the note's field keeps room (${input.w}px)`);
      const add = await box(`${scope} button[type=submit]`);
      assert.ok(add.r <= edge.r + 1, `${d.name}: Add note inside the field's row`);
      // Recording: the timer, its × and the stop, each a finger's, the field still there.
      const id = await page.run(`__q(${J(`${scope} [data-mic]`)}).dataset.mic`);
      await page.run(`__t.stage("recording", ${J(id)}, { since: Date.now() - 4000 })`);
      await page.until(`!!__q(${J(`${scope} .vb.on`)})`);
      const x = await box(`${scope} .vb.on button[aria-label="Cancel recording"]`);
      assert.ok(x.w >= 44 && x.h >= 44, `${d.name}: Cancel recording is ${x.w}×${x.h}`);
      const rec = await box(`${scope} .vb.on`);
      assert.ok(rec.r <= (await box(scope)).r, `${d.name}: the recording mic inside the field's row`);
      assert.ok((await box(`${scope} textarea`)).w >= 40, `${d.name}: the words still in view while recording`);
      await page.run(`(__t.cancel(), true)`);
    }
    // A phone with a selection (M2): the note's target chip on a row of its own above the field, the field, the mic
    // and Add note keep their room, at rest and recording, and nothing runs past the screen.
    await page.emulate({ name: "phone", width: 390, height: 844, touch: true, mobile: true });
    await mount({ placement: "mobile", thread: T, notesOpen: true, edits: true });
    await page.until(`!!__q(".dlv-notes-field [data-mic]")`);
    await page.run(`(__select({ kind: "cells", sheet_name: "Sales", range: "B3:D12" }), true)`);
    await page.until(`!!__q(".dlv-notes-field .dlv-target[data-anchor=cells]")`);
    const row = async (state) => {
      // A phone's Notes is a sheet that rises (`u-up`): measured once it stands, never one box mid-slide and the next
      // after it (a recording mic's breathing loops for good, so a loop is not waited for).
      await page.until(`document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getComputedTiming().iterations === Infinity)`, 5000);
      const chip = await box(".dlv-notes-field .dlv-target");
      const input = await box(".dlv-notes-field textarea");
      const field = await box(".dlv-notes-field");
      assert.ok(input.w >= (state === "rest" ? 80 : 40), `phone, selection, ${state}: the field keeps room (${input.w}px)`);
      assert.ok((await box(".dlv-notes-field button[type=submit]")).r <= field.r + 1 && (await box(".dlv-notes-field .vb")).r <= field.r + 1, `phone, selection, ${state}: the mic and Add note inside`);
      assert.ok(chip.r <= field.r + 1, `phone, selection, ${state}: the chip inside the field`);
      // The chip never lies over the words or squeezes them: apart from them, whether on a row of its own (the phone's
      // grid puts `.dlv-compose-at` on one) or beside them.
      const apart = chip.r <= input.l + 1 || chip.l >= input.r - 1 || chip.b <= input.t + 1 || chip.t >= input.b - 1;
      assert.ok(apart, `phone, selection, ${state}: the chip apart from the words: ${J({ chip, input })}`);
      assert.equal(await page.run(`document.documentElement.scrollWidth <= innerWidth && __m.el.scrollWidth <= __m.el.clientWidth`), true, `phone, selection, ${state}: nothing past the screen`);
    };
    await row("rest");
    const id = await page.run(`__q(".dlv-notes-field [data-mic]").dataset.mic`);
    await page.run(`__t.stage("recording", ${J(id)}, { since: Date.now() - 4000 })`);
    await page.until(`!!__q(".dlv-notes-field .vb.on")`);
    await row("recording");
    await page.run(`(__t.cancel(), true)`);
  });

  test("under a finger the Dictated mark and Reply / Resolve under it each take their own taps (M5)", async () => {
    // Still the finger's page of the test above: `pointer: coarse`, where the mark's tap reaches past it.
    const spoken = note("dnt_vf", { body: "Round the totals", batch_state: "sent", sent_at: 1, voice: true, replies: [{ author: ME, body: "and the tax line", at: 2, voice: true }] });
    for (const d of [
      { name: "tablet", width: 834, height: 1194, touch: true, mobile: false, placement: "fullpage" },
      { name: "phone", width: 390, height: 844, touch: true, mobile: true, placement: "mobile" },
    ]) {
      await page.emulate(d);
      await mount({ placement: d.placement, thread: T, notesOpen: true, notes: [spoken] });
      const row = `.dlv-note[data-note="dnt_vf"]`;
      await page.until(`!!__q(${J(`${row} .dlv-reply .me-dict`)}) && !!__q(${J(`${row} > .dlv-row-actions`)})`);
      assert.equal(await page.run(`matchMedia("(pointer: coarse)").matches`), true, `${d.name}: a finger`);
      await page.run(`(__q(${J(`${row} > .dlv-row-actions`)}).scrollIntoView({ block: "center" }), true)`);
      // Measured once both are on the screen and still: a phone's sheet may still be rising or scrolling them there.
      const inView = `(() => { const m = __q(${J(`${row} .dlv-reply .me-dict`)}).getBoundingClientRect(); const a = __q(${J(`${row} > .dlv-row-actions`)}).getBoundingClientRect(); return m.top >= 0 && a.bottom <= innerHeight && m.left >= 0 && a.right <= innerWidth; })()`;
      await page.until(inView);
      let last = "";
      await page.until(`(() => { const t = JSON.stringify(__q(${J(`${row} > .dlv-row-actions`)}).getBoundingClientRect()); const same = t === window.__lastRow; window.__lastRow = t; return same; })()`).catch(() => (last = "never settled"));
      assert.equal(last, "", `${d.name}: the row settles`);
      assert.equal(await page.run(inView), true, `${d.name}: both on the screen`);
      // What a tap lands on at a few points of each: its middle and the edges that face the other.
      const hits = await page.run(`(() => {
        const at = (x, y) => { const e = document.elementFromPoint(x, y); return e?.closest(".me-dict") ? "mark" : (e?.closest("button")?.textContent.trim() ?? e?.className ?? null); };
        const out = {};
        const mark = __q(${J(`${row} .dlv-reply .me-dict`)}).getBoundingClientRect();
        out.markMid = at(mark.left + mark.width / 2, mark.top + mark.height / 2);
        out.markFoot = at(mark.left + mark.width / 2, mark.bottom - 2);
        for (const b of __q(${J(`${row} > .dlv-row-actions`)}).querySelectorAll("button")) {
          const r = b.getBoundingClientRect();
          out[b.textContent.trim() + "Mid"] = at(r.left + r.width / 2, r.top + r.height / 2);
          out[b.textContent.trim() + "Top"] = at(r.left + r.width / 2, r.top + 1);
        }
        out.gap = Math.round(__q(${J(`${row} > .dlv-row-actions`)}).getBoundingClientRect().top - mark.bottom);
        return out;
      })()`);
      assert.equal(hits.markMid, "mark", `${d.name}: ${J(hits)}`);
      assert.equal(hits.markFoot, "mark", `${d.name}: ${J(hits)}`);
      for (const word of ["Reply", "Resolve"]) {
        assert.equal(hits[`${word}Mid`], word, `${d.name}: ${word} takes its own middle (${J(hits)})`);
        assert.equal(hits[`${word}Top`], word, `${d.name}: ${word} takes its own top edge, under the mark's reach (${J(hits)})`);
      }
      assert.ok(hits.gap >= 4, `${d.name}: air between the mark and the row (${J(hits)})`);
    }
  });

  test("a reply and a draft's edit open on the note's text rail: a breath below its words, one toolbar, Cancel and the send at its end (visual round 2)", async () => {
    const { COARSE_FLAGS } = await import("./deliverables-voice-harness.mjs");
    const box = (sel) => page.run(`(() => { const e = __q(${J(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; })()`);
    const near = (a, b, why) => assert.ok(Math.abs(a - b) <= 1, `${why}: ${a} vs ${b}`);
    for (const d of [
      { name: "desktop", width: 1440, height: 900, touch: false, mobile: false, placement: "fullpage" },
      { name: "panel", width: 1440, height: 900, touch: false, mobile: false, placement: "panel", side: 420 },
      { name: "tablet", width: 834, height: 1194, touch: true, mobile: false, placement: "fullpage" },
      { name: "phone", width: 390, height: 844, touch: true, mobile: true, placement: "mobile" },
    ]) {
      page = await h.open(d.touch ? COARSE_FLAGS : []);
      await page.emulate(d);
      await mount({ placement: d.placement, side: d.side, thread: T, notesOpen: true, notes: [SENT, note("dnt_d1", { body: "Tighten the intro" })] });
      const sent = `.dlv-note[data-note="dnt_sent"]`;
      const draft = `.dlv-note[data-note="dnt_d1"]`;
      await page.until(`!!__btn("Reply") && !!__q(${J(`${draft} .dlv-note-body`)})`);
      // A sheet rises into place: measured once nothing of Notes moves (a recording's breathing loops for good).
      const still = () => page.until(`document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getComputedTiming().iterations === Infinity)`, 5000);
      await still();
      const draftBody = await box(`${draft} .dlv-note-body`);
      await page.run(`(__btn("Reply").click(), __q(${J(`${draft} .dlv-row-actions .dlv-link`)}).click(), true)`);
      const reply = `${sent} form.dlv-reply-compose`;
      const edit = `${draft} .dlv-edit-compose`;
      await page.until(`!!__q(${J(`${reply} [data-mic]`)}) && !!__q(${J(`${edit} [data-mic]`)})`);
      for (const [what, form, field, word, send, under] of [
        ["reply", reply, `${reply} textarea`, "Write a reply…", `${reply} button[type=submit]`, `${sent} > .dlv-note-body`],
        ["edit", edit, `${edit} textarea`, "Edit note", `${edit} .dlv-btn`, null],
      ]) {
        const tag = `${d.name} ${what}`;
        await page.run(`(__q(${J(form)}).scrollIntoView({ block: "center" }), true)`);
        await still();
        const f = await box(form);
        const ta = await box(field);
        // On the note's text rail: the reply under its note's words, the edit where its draft's words stood.
        const rail = under ? await box(under) : draftBody;
        near(f.l, rail.l, `${tag}: the composer on the note's text rail`);
        assert.ok(ta.l >= f.l && ta.r <= f.r + 0.5, `${tag}: the field inside its composer (${J({ ta, f })})`);
        if (under) assert.ok(f.t - rail.b >= 6, `${tag}: a breath below the note's words (${f.t - rail.b}px)`);
        const look = await page.run(`(() => { const t = __q(${J(field)}); const cs = getComputedStyle(t); const c = [...__q(${J(form)}).querySelectorAll(".dlv-link")].find((b) => b.textContent.trim() === "Cancel"); return { resize: cs.resize, placeholder: t.getAttribute("placeholder"), underline: getComputedStyle(c).textDecorationLine }; })()`);
        assert.deepEqual([look.resize, look.placeholder, look.underline], ["none", word, "none"], `${tag}: ${J(look)}`);
        // One toolbar: the mic at its start; Cancel then the send together at its end, all inside the form.
        const row = await page.run(`(() => { const f = __q(${J(form)}).getBoundingClientRect(); const r = (e) => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height }; }; const c = [...__q(${J(form)}).querySelectorAll(".dlv-link")].find((b) => b.textContent.trim() === "Cancel"); return { form: { l: f.left, r: f.right }, mic: r(__q(${J(`${form} [data-mic] > button:last-child`)})), cancel: r(c), send: r(__q(${J(send)})) }; })()`);
        assert.ok(row.mic.l >= row.form.l - 7 && row.mic.r < row.cancel.l, `${tag}: the mic at the start (${J(row)})`);
        // At the end of the composer's toolbar: inside its 8px end padding (round 3).
        assert.ok(row.cancel.r <= row.send.l + 1 && row.send.r <= row.form.r + 1 && row.send.r >= row.form.r - 9, `${tag}: Cancel then the send at the end (${J(row)})`);
        assert.ok(Math.abs(row.cancel.t + row.cancel.h / 2 - (row.send.t + row.send.h / 2)) <= 1, `${tag}: one row (${J(row)})`);
        if (d.touch) for (const k of ["mic", "cancel", "send"]) assert.ok(row[k].w >= 44 && row[k].h >= 44, `${tag}: ${k} is a finger's (${J(row[k])})`);
        assert.equal(await page.run(`(() => { const s = __q(".dlv-notes-scroll") ?? __q(".dlv-notes"); return s.scrollWidth <= s.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth; })()`), true, `${tag}: nothing past the edge`);
        // Why nothing came: on the field's start edge and no wider than it.
        const id = await page.run(`__q(${J(`${form} [data-mic]`)}).dataset.mic`);
        await page.run(`(__t.stage(null, ${J(id)}, { said: "No microphone access" }), true)`);
        await page.until(`!!__q(${J(`${form} .vbw`)})`);
        const w = await box(`${form} .vbw`);
        assert.ok(w.l >= ta.l - 0.5 && w.r <= ta.r + 0.5, `${tag}: the status inside the field's width (${J({ w, ta })})`);
        await page.run(`(__t.stage("recording", ${J(id)}), __t.stage(null, ${J(id)}), true)`);
        await page.until(`!__q(${J(`${form} .vbw`)})`);
        // Recording widens the mic (meter, timer, ×): the toolbar wraps, never past the form or the screen.
        await page.run(`__t.stage("recording", ${J(id)}, { since: Date.now() - 4000 })`);
        await page.until(`!!__q(${J(`${form} .vb.on`)})`);
        const rec = await page.run(`(() => { const f = __q(${J(form)}).getBoundingClientRect(); return [...__q(${J(form)}).querySelectorAll("button")].every((b) => { const r = b.getBoundingClientRect(); return r.left >= f.left - 7 && r.right <= f.right + 1; }); })()`);
        assert.equal(rec, true, `${tag}: recording, every button inside the form`);
        assert.equal(await page.run(`(() => { const s = __q(".dlv-notes-scroll") ?? __q(".dlv-notes"); return s.scrollWidth <= s.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth; })()`), true, `${tag}: recording, nothing past the edge`);
        await page.run(`(__t.cancel(), true)`);
        await page.until(`!__q(${J(`${form} .vb.on`)})`);
      }
    }
  });

  test("round 3 (rul_01MACWFTBZBF11Q0BDW97AMY11): one borderless composer each, pills unringed, a status that covers no button", async () => {
    const { COARSE_FLAGS } = await import("./deliverables-voice-harness.mjs");
    for (const d of [
      { name: "desktop", width: 1440, height: 900, touch: false, mobile: false, placement: "fullpage" },
      { name: "panel", width: 1440, height: 900, touch: false, mobile: false, placement: "panel", side: 420 },
      { name: "tablet", width: 834, height: 1194, touch: true, mobile: false, placement: "fullpage" },
      { name: "phone", width: 390, height: 844, touch: true, mobile: true, placement: "mobile" },
    ]) {
      page = await h.open(d.touch ? COARSE_FLAGS : []);
      await page.emulate(d);
      await mount({ placement: d.placement, side: d.side, thread: T, notesOpen: true, edits: true, notes: [SENT, note("dnt_d1", { body: "Tighten the intro" })] });
      const draft = `.dlv-note[data-note="dnt_d1"]`;
      await page.until(`!!__btn("Reply") && !!__q(${J(`${draft} .dlv-row-actions .dlv-link`)}) && !!__q(".dlv-notes-field .dlv-compose-box")`);
      const picked = {}; // a selected card's fill with nothing open in it, by mode
      // Review 3 (#48750): a selected card stands apart from a resting one, and a card's primary link (Reply) from its
      // card, selected or not, Dark and Light (--u-step can equal the card's own step).
      {
        const sent = '.dlv-note[data-note="dnt_sent"]';
        const tones = (mode) => page.run(`(document.documentElement.dataset.mode = ${J(mode)}, (() => {
          const s = __q(${J(sent)}); const r = __q(${J(draft)}); const p = s.querySelector(".dlv-link.is-primary");
          const ps = p && getComputedStyle(p);
          return { sel: s.classList.contains("is-selected"), card: getComputedStyle(s).backgroundColor, rest: getComputedStyle(r).backgroundColor, link: ps?.backgroundColor ?? null, linkR: ps ? parseFloat(ps.borderTopLeftRadius) : 0, linkH: p?.offsetHeight ?? 0, linkShadow: ps?.boxShadow ?? null };
        })())`);
        for (const mode of ["ink", "paper"]) {
          const t = await tones(mode);
          assert.ok(t.link, `${d.name} ${mode}: the open card's foot has its primary Reply (${J(t)})`);
          assert.notEqual(t.link, t.card, `${d.name} ${mode} at rest: Reply stands apart from its card (${J(t)})`);
          assert.ok((t.linkR >= 999 || t.linkR >= t.linkH / 2 - 0.5) && !/inset/.test(t.linkShadow), `${d.name} ${mode}: Reply a pill, unringed (${J(t)})`);
        }
        await page.run(`(document.documentElement.dataset.mode = "ink", __q(${J(`${sent} > .dlv-note-head`)}).click(), true)`);
        await page.until(`!!__q(${J(`${sent}.is-selected`)})`);
        for (const mode of ["ink", "paper"]) {
          const t = await tones(mode);
          assert.ok(t.sel, `${d.name} ${mode}: the sent note is selected`);
          picked[mode] = t.card;
          assert.notEqual(t.card, t.rest, `${d.name} ${mode}: a selected card stands apart from a resting one (${J(t)})`);
          assert.notEqual(t.link, t.card, `${d.name} ${mode} selected: Reply stands apart from its card (${J(t)})`);
        }
        await page.run(`(document.documentElement.dataset.mode = "ink", true)`);
      }
      await page.run(`(__btn("Reply").click(), __q(${J(`${draft} .dlv-row-actions .dlv-link`)}).click(), true)`);
      await page.until(`!!__q(".dlv-reply-compose [data-mic]") && !!__q(".dlv-edit-compose [data-mic]")`);
      await type(".dlv-notes-field textarea", "Round the totals");
      // The app defines --line (board9a.css); the harness does not: set it, so dictation.css's `.vbw` border shows if it leaks.
      await page.run(`(document.documentElement.style.setProperty("--line", "rgba(128, 128, 128, 0.4)"), true)`);
      await page.until(`document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getComputedTiming().iterations === Infinity)`, 5000);
      const tag = d.name;

      // One borderless soft composer each: the field, the mic and the send inside it, no ring, no grip.
      for (const sel of [".dlv-notes-field .dlv-compose-box", ".dlv-reply-compose", ".dlv-edit-compose"]) {
        await page.run(`(__q(${J(sel)}).scrollIntoView({ block: "center" }), true)`);
        const c = await page.run(`(() => {
          const c = __q(${J(sel)}); const cs = getComputedStyle(c); const r = c.getBoundingClientRect();
          const t = c.querySelector("textarea"); const ts = getComputedStyle(t);
          const rect = (e) => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, w: b.width, h: b.height }; };
          const buttons = [...c.querySelectorAll("button")].filter((b) => b.offsetParent && !b.closest(".dlv-vh")).map((b) => ({ word: b.textContent.trim() || b.getAttribute("aria-label"), ...rect(b) }));
          return {
            shadow: cs.boxShadow, borders: [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth], radius: parseFloat(cs.borderTopLeftRadius),
            box: { l: r.left, r: r.right }, has: { field: !!t, mic: !!c.querySelector("[data-mic]"), send: !!c.querySelector(".dlv-btn") },
            field: { bg: ts.backgroundColor, border: ts.borderTopWidth, shadow: ts.boxShadow, resize: ts.resize, ...rect(t) }, buttons,
          };
        })()`);
        const at = `${tag} ${sel}`;
        assert.deepEqual(c.has, { field: true, mic: true, send: true }, `${at}: the field, the mic and the send in one container`);
        assert.equal(c.shadow, "none", `${at}: no ring (${c.shadow})`);
        assert.deepEqual(c.borders, ["0px", "0px", "0px", "0px"], `${at}: no border`);
        assert.ok(c.radius >= 16, `${at}: soft corners (${c.radius}px)`);
        assert.deepEqual([c.field.bg, c.field.border, c.field.shadow, c.field.resize], ["rgba(0, 0, 0, 0)", "0px", "none", "none"], `${at}: a transparent, borderless field (${J(c.field)})`);
        assert.ok(c.field.l >= c.box.l && c.field.r <= c.box.r + 0.5, `${at}: the field inside`);
        for (const b of c.buttons) {
          assert.ok(b.l >= c.box.l - 0.5 && b.r <= c.box.r + 0.5, `${at}: ${b.word} inside the composer (${J({ b, box: c.box })})`);
          if (d.touch) assert.ok(b.w >= 44 && b.h >= 44, `${at}: ${b.word} a finger's (${J(b)})`);
        }
      }
      assert.equal(await page.run(`(() => { const s = __q(".dlv-notes-scroll") ?? __q(".dlv-notes"); return s.scrollWidth <= s.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth; })()`), true, `${tag}: nothing past the edge`);

      // A selected note with a composer open in it: the note keeps its selected fill, the composer its own step off it
      // (Dark and Light).
      for (const [what, row, sel] of [["reply", '.dlv-note[data-note="dnt_sent"]', ".dlv-reply-compose"], ["edit", '.dlv-note[data-note="dnt_d1"]', ".dlv-edit-compose"]]) {
        // At rest too: the card is a step (threaded notes), its composer the step the other way.
        for (const mode of ["ink", "paper"]) {
          const c = await page.run(`(document.documentElement.dataset.mode = ${J(mode)}, (() => { const li = __q(${J(row)}); return { li: getComputedStyle(li).backgroundColor, box: getComputedStyle(li.querySelector(${J(sel)})).backgroundColor, border: getComputedStyle(li).borderTopWidth }; })())`);
          assert.notEqual(c.box, c.li, `${tag} ${mode} ${what} at rest: the composer stands apart from its card (${J(c)})`);
          assert.equal(c.border, "0px", `${tag} ${mode} ${what}: the card is a step, never a ruled box`);
        }
        await page.run(`(document.documentElement.dataset.mode = "ink", true)`);
        await page.run(`(__q(${J(`${row} > .dlv-note-head`)}).click(), true)`);
        await page.until(`!!__q(${J(`${row}.is-selected ${sel}`)})`);
        for (const mode of ["ink", "paper"]) {
          const c = await page.run(`(document.documentElement.dataset.mode = ${J(mode)}, (() => { const li = __q(${J(row)}); return { li: getComputedStyle(li).backgroundColor, box: getComputedStyle(li.querySelector(${J(sel)})).backgroundColor }; })())`);
          assert.notEqual(c.box, c.li, `${tag} ${mode} ${what}: the composer stands apart from its selected note (${J(c)})`);
          assert.equal(c.li, picked[mode], `${tag} ${mode} ${what}: the note still looks selected while it is answered`);
        }
        await page.run(`(document.documentElement.dataset.mode = "ink", true)`);
      }

      // Pills, never ringed: the revision, Notes pressed, the filter's track and its chosen segment, Notes' and the tray's buttons.
      const pills = await page.run(`(() => {
        const out = [];
        const look = (sel, all, optional) => { const els = all ? [...__m.el.querySelectorAll(sel)] : [__q(sel)]; if (!els[0]) return optional ? undefined : out.push({ sel, missing: true }); for (const e of els) { if (!e.offsetParent) continue; const cs = getComputedStyle(e); const r = parseFloat(cs.borderTopLeftRadius); out.push({ sel, word: e.textContent.trim().slice(0, 24), r, h: e.offsetHeight, shadow: cs.boxShadow }); } };
        look(".dlv-bar .dlv-rev"); look(".dlv-bar .dlv-notes-btn[aria-pressed=true]"); look(".dlv-notes .seg.dlv-seg"); look(".dlv-notes .seg.dlv-seg [aria-checked=true]");
        look(".dlv-notes .dlv-btn", true); look(".dlv-tray-foot .dlv-btn", true);
        // Threaded notes on the rule: every rail action (Cancel, Edit, Discard, Reply, Resolve) and any token a pill, unringed.
        look(".dlv-notes .dlv-link", true); look(".dlv-notes .dlv-tok", true, true);
        return out;
      })()`);
      for (const p of pills) {
        assert.ok(!p.missing, `${tag}: ${p.sel} is drawn`);
        assert.ok(p.r >= 999 || p.r >= p.h / 2 - 0.5, `${tag}: ${p.sel} "${p.word}" is a pill (${J(p)})`);
        assert.ok(!/inset/.test(p.shadow), `${tag}: ${p.sel} "${p.word}" is never ringed (${p.shadow})`);
      }

      // Why nothing came: a borderless pill that lies over no Cancel, Reply, Save or Add note.
      for (const [what, scope] of [["add", ".dlv-notes-field"], ["reply", ".dlv-reply-compose"], ["edit", ".dlv-edit-compose"]]) {
        const id = await page.run(`(() => { const s = __q(${J(scope)}); s.scrollIntoView({ block: "center" }); return s.querySelector("[data-mic]").dataset.mic; })()`);
        await page.run(`(__t.stage(null, ${J(id)}, { said: "No microphone access" }), true)`);
        await page.until(`!!__q(${J(`${scope} .vbw`)})`);
        const hit = await page.run(`(() => {
          const w = __q(${J(`${scope} .vbw`)}); const cs = getComputedStyle(w); const v = w.getBoundingClientRect();
          // Only buttons on the screen count: one scrolled out of Notes' list is cut by it, never under the status.
          const shown = (b) => { const r = b.getBoundingClientRect(); const s = b.closest(".dlv-notes-scroll")?.getBoundingClientRect(); return r.width > 0 && (!s || (r.top >= s.top - 0.5 && r.bottom <= s.bottom + 0.5)); };
          // Nothing under it: no Cancel, Reply, Save or Add note, no field's words, no target chip or its hint.
          const targets = [...[...__m.el.querySelectorAll(".dlv-notes button")].filter((b) => ${J(["Cancel", "Reply", "Save", "Add note"])}.includes(b.textContent.trim())), ...__m.el.querySelectorAll(".dlv-notes textarea, .dlv-notes .dlv-compose-hint, .dlv-notes .dlv-target")];
          const over = targets.filter(shown).filter((b) => { const r = b.getBoundingClientRect(); return Math.min(r.right, v.right) - Math.max(r.left, v.left) > 0.5 && Math.min(r.bottom, v.bottom) - Math.max(r.top, v.top) > 0.5; }).map((b) => b.tagName === "TEXTAREA" ? "the field " + b.getAttribute("aria-label") : b.textContent.trim());
          return { shadow: cs.boxShadow, border: cs.borderTopWidth, r: parseFloat(cs.borderTopLeftRadius), h: v.height, over };
        })()`);
        assert.equal(hit.shadow, "none", `${tag} ${what}: the status is borderless`);
        assert.equal(hit.border, "0px", `${tag} ${what}: no border, --line defined or not`);
        assert.ok(hit.r >= 999 || hit.r >= hit.h / 2 - 0.5, `${tag} ${what}: the status is a pill (${J(hit)})`);
        assert.deepEqual(hit.over, [], `${tag} ${what}: the status lies over ${hit.over.join(", ")}`);
        await page.run(`(__t.stage("recording", ${J(id)}), __t.stage(null, ${J(id)}), true)`);
        await page.until(`!__q(${J(`${scope} .vbw`)})`);
      }

      // Recording widens the mic: Cancel and the send stay one pair on one line at the end (it wraps whole, never apart).
      for (const [what, scope, send] of [["reply", ".dlv-reply-compose", "Reply"], ["edit", ".dlv-edit-compose", "Save"]]) {
        const id = await page.run(`(() => { const s = __q(${J(scope)}); s.scrollIntoView({ block: "center" }); return s.querySelector("[data-mic]").dataset.mic; })()`);
        await page.run(`__t.stage("recording", ${J(id)}, { since: Date.now() - 7000 })`);
        await page.until(`!!__q(${J(`${scope} .vb.on`)})`);
        const pair = await page.run(`(() => {
          const f = __q(${J(scope)}); const b = [...f.querySelectorAll("button")];
          const r = (e) => { const x = e.getBoundingClientRect(); return { l: x.left, r: x.right, t: x.top, b: x.bottom }; };
          return { cancel: r(b.find((e) => e.textContent.trim() === "Cancel")), send: r(b.find((e) => e.textContent.trim() === ${J(send)})), box: r(f) };
        })()`);
        assert.ok(Math.abs(pair.cancel.t - pair.send.t) <= 2, `${tag} ${what} recording: Cancel and ${send} on one line (${J(pair)})`);
        assert.ok(pair.send.l >= pair.cancel.r - 0.5 && pair.send.r <= pair.box.r + 0.5, `${tag} ${what} recording: ${send} after Cancel, inside (${J(pair)})`);
        await page.run(`(__t.cancel(), true)`);
        await page.until(`!__q(${J(`${scope} .vb.on`)})`);
      }
    }
  });

  test("a card under the pointer stands apart from Notes, and its open composer and waiting reply from it, Side Panel and Expanded, Dark and Light", async () => {
    const { HOVER_FLAGS } = await import("./browser.mjs");
    const sent = `.dlv-note[data-note="dnt_sent"]`;
    for (const d of [
      { name: "panel", width: 1440, height: 900, placement: "panel", side: 420 },
      { name: "desktop", width: 1440, height: 900, placement: "fullpage" },
    ]) {
      page = await h.open(HOVER_FLAGS);
      await page.emulate(d);
      await mount({ placement: d.placement, side: d.side, thread: T, notesOpen: true, edits: true, notes: [SENT, note("dnt_d1", { body: "Tighten the intro" })] });
      await page.until(`!!__btn("Reply")`);
      /** The card under the browser's own pointer: its contrast with Notes behind it, and with `inset` in it (WCAG, from the colours as painted). */
      const under = async (inset, what) => {
        // Aimed again until it is on the card: a sheet that rises moves it from under where it was measured.
        let on = null;
        for (let n = 0; n < 40 && !on?.hover; n++) {
          await sleep(100);
          const p = await page.run(`(() => { const b = __q(${J(`${sent} > .dlv-note-body`)}); b.scrollIntoView({ block: "center" }); const r = b.getBoundingClientRect(); return { x: r.left + 4, y: r.top + r.height / 2 }; })()`);
          await page.press(p.x, p.y);
          on = await page.run(`({ hover: __q(${J(sent)}).matches(":hover"), at: ${J(p)}, el: document.elementFromPoint(${p.x}, ${p.y})?.outerHTML.slice(0, 160) })`);
        }
        assert.ok(on.hover, `${d.name} ${what}: the pointer on the card (${J(on)})`);
        for (const mode of ["ink", "paper"]) {
          const c = await page.run(`(document.documentElement.dataset.mode = ${J(mode)}, (() => {
            const x = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
            const lum = (e) => { x.clearRect(0, 0, 1, 1); x.fillStyle = getComputedStyle(e).backgroundColor; x.fillRect(0, 0, 1, 1); const [r, g, b] = [...x.getImageData(0, 0, 1, 1).data].map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
            const li = __q(${J(sent)}); const from = (e) => { const [a, b] = [lum(li), lum(e)].sort((m, n) => n - m); return (a + 0.05) / (b + 0.05); };
            return { hover: matchMedia("(hover:hover)").matches && li.matches(":hover"), selected: li.classList.contains("is-selected"), notes: from(li.closest(".dlv-notes")), ratio: ${J(inset)} && from(li.querySelector(${J(inset)})) };
          })())`);
          assert.ok(c.hover && !c.selected, `${d.name} ${mode} ${what}: hovered, not selected (${J(c)})`);
          assert.ok(c.notes >= 1.1, `${d.name} ${mode} ${what}: the hovered card stands apart from Notes (${J(c)})`);
          if (inset) assert.ok(c.ratio >= 1.1, `${d.name} ${mode} ${what}: stands apart from its hovered card (${J(c)})`);
        }
        await page.run(`(document.documentElement.dataset.mode = "ink", true)`);
      };
      await under(null, "nothing open");
      await page.run(`(__btn("Reply").click(), true)`);
      await page.until(`!!__q(${J(`${sent} .dlv-reply-compose textarea`)})`);
      await under(".dlv-reply-compose", "an open reply");
      await type(`${sent} textarea`, "Matched");
      await page.run(`(__q(${J(`${sent} button[type=submit]`)}).click(), true)`);
      await page.until(`!!__q(${J(`${sent} .dlv-replies.is-queued`)})`);
      await under(".dlv-replies.is-queued", "a waiting reply");
    }
  });

  test("Escape, or Cancel pressed by a key, closes a reply or a draft's edit with the focus back on the button that opened it, in view", async () => {
    page = await h.open([]);
    // A draft longer than the list: its words unfold as the field goes, and its Edit (and the Reply after it) land below.
    await mount({ placement: "panel", side: 420, thread: T, notesOpen: true, edits: true, notes: [SENT, note("dnt_d1", { body: "Tighten the intro. ".repeat(120).trim() })] });
    await page.until(`!!__btn("Reply")`);
    for (const [row, word] of [[`.dlv-note[data-note="dnt_sent"]`, "Reply"], [`.dlv-note[data-note="dnt_d1"]`, "Edit"]]) {
      const opener = `[...__q(${J(row)}).querySelectorAll(".dlv-link")].find((b) => b.textContent.trim() === ${J(word)})`;
      for (const how of ["Escape", "Cancel"]) {
        await page.run(`(${opener}.click(), true)`);
        await page.until(`!!__q(${J(`${row} textarea`)})`);
        await page.run(`(() => {
          const t = __q(${J(`${row} textarea`)}); t.focus();
          if (${J(how)} === "Escape") return t.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
          // A key's press on a button is a click of detail 0, as click() makes.
          const c = [...__q(${J(row)}).querySelectorAll("button")].find((b) => b.textContent.trim() === "Cancel"); c.focus(); c.click(); return true;
        })()`);
        await page.until(`!__q(${J(`${row} textarea`)})`);
        assert.equal(await page.run(`document.activeElement === ${opener}`), true, `${word}, ${how}: the focus back on ${word}`);
        const at = await page.run(`(() => { const s = __q(".dlv-notes-scroll"), l = s.getBoundingClientRect(), b = ${opener}.getBoundingClientRect(); return { top: b.top - l.top, bottom: l.bottom - b.bottom, long: s.scrollHeight > s.clientHeight * 1.5 }; })()`);
        assert.ok(at.long, `${word}, ${how}: a list longer than it shows (${J(at)})`);
        assert.ok(at.top >= 7.5 && at.bottom >= 0, `${word}, ${how}: ${word} in view, clear of the list's fade (${J(at)})`);
        await page.run(`(__q(".dlv-notes-scroll").scrollTop = 0, true)`);
        assert.equal(await page.run(`!!__q(".dlv-notes")`), true, `${word}, ${how}: Notes still open`);
      }
    }
  });

  // ---- by the keyboard alone (waves/active #57264): real keys, read back in the page
  const SENT_ROW = `.dlv-note[data-note="dnt_sent"]`;
  const DRAFT_ROW = `.dlv-note[data-note="dnt_d1"]`;
  /** The button `word` in `row`, as page code. */
  const inRow = (row, word) => `[...(__q(${J(row)})?.querySelectorAll("button") ?? [])].find((b) => b.textContent.trim() === ${J(word)})`;
  const onButton = (row, word) => page.run(`!!document.activeElement && document.activeElement === ${inRow(row, word)}`);
  const focusOn = (row, word) => page.run(`(${inRow(row, word)}.focus(), document.activeElement === ${inRow(row, word)})`);
  /** `word` in `row` pressed by the browser's own mouse (`how`: `tap`, a finger's), once it stands still under it (Notes' sheet rises as it opens). */
  const pointAt = async (row, word, how = "press") => {
    let at = null;
    for (let n = 0, was = null; n < 60 && !at; n++) {
      const now = await page.run(`(() => { const b = ${inRow(row, word)}; b.scrollIntoView({ block: "center" }); const r = b.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2; return { x, y, on: b.contains(document.elementFromPoint(x, y)) }; })()`);
      if (now.on && was && was.x === now.x && was.y === now.y) at = now;
      was = now;
      if (!at) await sleep(100);
    }
    assert.ok(at, `${word}: still, with nothing over it`);
    await page[how](at.x, at.y);
  };
  /** The part of the page wholly in the list's view, clear of its fade. */
  const inView = (code) => page.run(`(() => { const l = __q(".dlv-notes-scroll").getBoundingClientRect(), b = (${code}).getBoundingClientRect(); return b.top - l.top >= 7.5 && l.bottom - b.bottom >= -0.5; })()`);
  /** `word` in `row` opened by `k`: the focus in its field, nothing typed by the key itself, the whole composer in view. */
  const openBy = async (k, row, word, holds) => {
    assert.equal(await focusOn(row, word), true, `${word} takes the focus`);
    await page.key(k);
    await page.until(`!!__q(${J(`${row} textarea`)})`);
    assert.equal(await focused(`${row} textarea`), true, `${word}, ${k}: the focus in the field it opened`);
    assert.deepEqual(await page.run(`(() => { const f = document.activeElement; return [f.value, f.selectionStart]; })()`), [holds, holds.length], `${word}, ${k}: its words, the caret after them`);
    assert.equal(await inView(`__q(${J(`${row} .dlv-compose`)})`), true, `${word}, ${k}: the whole composer in view`);
  };
  /** The field in `row` sent by Ctrl+Enter, or by Enter on its `send` button: closed, the focus on `back`, in view. */
  const sendBy = async (how, row, send, back) => {
    if (how === "keys") await page.key("Enter", { ctrl: true });
    else {
      assert.equal(await focusOn(row, send), true, `${send} takes the focus`);
      await page.key("Enter");
    }
    await page.until(`!__q(${J(`${row} textarea`)})`);
    assert.equal(await onButton(row, back), true, `${send}, ${how}: the focus on ${back}`);
    assert.equal(await inView("document.activeElement"), true, `${send}, ${how}: ${back} in view`);
  };

  test("by the keyboard: Reply and Edit open with the focus in the field; Ctrl+Enter, or Enter on Reply or Save, sends with the focus back on Edit", async () => {
    page = await h.open([]);
    const long = "Tighten the intro. ".repeat(120).trim();
    await mount({ placement: "panel", side: 420, thread: T, notesOpen: true, edits: true, notes: [SENT, note("dnt_d1", { body: long })] });
    await page.until(`!!__btn("Reply")`);
    // A reply, then the reply that waits, edited in its card.
    await openBy("Enter", SENT_ROW, "Reply", "");
    await type(`${SENT_ROW} textarea`, "Matched");
    await sendBy("keys", SENT_ROW, "Reply", "Edit");
    assert.equal(await page.run(`__text(${J(`${SENT_ROW} [data-reply="waiting"] .dlv-reply > span:not(.dlv-note-by)`)})`), "Matched", "the reply waits");
    await openBy("Space", SENT_ROW, "Edit", "Matched");
    await page.key("Escape");
    await page.until(`!__q(${J(`${SENT_ROW} textarea`)})`);
    assert.equal(await onButton(SENT_ROW, "Edit"), true, "Escape: the focus back on the waiting reply's Edit");
    await openBy("Enter", SENT_ROW, "Edit", "Matched");
    await type(`${SENT_ROW} textarea`, "Matched to the ledger");
    await sendBy("button", SENT_ROW, "Reply", "Edit");
    assert.equal(await page.run(`__text(${J(`${SENT_ROW} [data-reply="waiting"] .dlv-reply > span:not(.dlv-note-by)`)})`), "Matched to the ledger", "sent once, by the button's own press");
    // Nothing in the field: the keys send nothing, and the focus stays.
    await openBy("Enter", SENT_ROW, "Edit", "Matched to the ledger");
    await type(`${SENT_ROW} textarea`, "");
    await page.key("Enter", { ctrl: true });
    assert.equal(await focused(`${SENT_ROW} textarea`), true, "an empty reply: still open, the focus where it was");
    await page.key("Escape");
    // A draft longer than the list: its Edit lands below the fold as its words unfold, and is brought into view.
    for (const [how, words] of [["keys", `${long} Twice.`], ["button", `${long} Three times.`]]) {
      await openBy("Enter", DRAFT_ROW, "Edit", how === "keys" ? long : `${long} Twice.`);
      await type(`${DRAFT_ROW} textarea`, words);
      await sendBy(how, DRAFT_ROW, "Save", "Edit");
    }
    await page.until(`__m.log.calls.filter((c) => c.name === "deliverable.note_update").length === 2`);
    assert.deepEqual((await calls("deliverable.note_update")).map((c) => c.body), [`${long} Twice.`, `${long} Three times.`], "each saved once");
  });

  test("by the keyboard, in Ready to send: a waiting reply on a resolved note opens, closes and sends with the focus kept", async () => {
    page = await h.open([]);
    await mount({ placement: "panel", side: 420, thread: T, notesOpen: true, notes: [note("dnt_done", { body: "Round the totals.", author: AGENT, batch_state: "sent", sent_at: 1, status: "resolved" }), SENT] });
    const done = `.dlv-note[data-note="dnt_done"]`;
    const tab = (word) => page.run(`([...__m.el.querySelectorAll(".dlv-seg button, .dlv-seg [role=radio]")].find((b) => b.textContent.trim().startsWith(${J(word)})).click(), true)`);
    await page.until(`!!__q(".dlv-seg")`);
    await tab("Resolved");
    await page.until(`!!${inRow(done, "Reply & reopen")}`);
    await openBy("Enter", done, "Reply & reopen", "");
    await type(`${done} textarea`, "Not yet");
    await sendBy("button", done, "Reply & reopen", "Edit");
    await tab("Open");
    const row = `.dlv-ready ${done}`;
    await page.until(`!!${inRow(row, "Edit")}`);
    for (const close of ["Escape", "Cancel"]) {
      await openBy("Enter", row, "Edit", "Not yet");
      if (close === "Cancel") assert.equal(await focusOn(row, "Cancel"), true);
      await page.key(close === "Cancel" ? "Enter" : "Escape");
      await page.until(`!__q(${J(`${row} textarea`)})`);
      assert.equal(await onButton(row, "Edit"), true, `${close}: the focus back on Edit`);
    }
    await openBy("Enter", row, "Edit", "Not yet");
    await type(`${row} textarea`, "Not yet: one is off");
    await sendBy("keys", row, "Reply & reopen", "Edit");
    assert.equal(await page.run(`__text(${J(`${row} .dlv-note-body`)})`), "Not yet: one is off");
  });

  test("a key held down as it moves the focus does nothing more there, until another press", async () => {
    page = await h.open([]);
    await mount({ placement: "panel", side: 420, thread: T, notesOpen: true, edits: true, notes: [SENT, note("dnt_d1", { body: "Tighten the intro" })] });
    await page.until(`!!__btn("Reply")`);
    const HELD = { held: 6 };
    const waits = () => page.run(`__text(${J(`${SENT_ROW} [data-reply="waiting"] .dlv-reply > span:not(.dlv-note-by)`)})`);
    /** `word` in `row` opened by a held Enter: its field as it was, the focus in it. */
    const openHeld = async (row, word, holds) => {
      assert.equal(await focusOn(row, word), true);
      await page.key("Enter", HELD);
      assert.equal(await focused(`${row} textarea`), true, `${word} held: its field open, with the focus`);
      assert.equal(await value(`${row} textarea`), holds, `${word} held: no blank lines typed`);
    };
    const shut = async (row, back, what) => {
      assert.equal(await page.run(`!!__q(${J(`${row} textarea`)})`), false, `${what}: closed, and not opened again`);
      assert.equal(await onButton(row, back), true, `${what}: the focus on ${back}`);
    };
    await openHeld(SENT_ROW, "Reply", "");
    // The next press is the member's again, and so are its repeats.
    await page.key("Enter", { held: 2 });
    assert.equal(await value(`${SENT_ROW} textarea`), "\n\n\n", "a new press types, held too");
    for (const [what, words, opts] of [["Ctrl+Enter held", "Matched", { ctrl: true, ...HELD }], ["Ctrl+Enter held, Ctrl let go first", "Matched twice", { ctrl: true, loose: true, ...HELD }]]) {
      if (!(await page.run(`!!__q(${J(`${SENT_ROW} textarea`)})`))) await openHeld(SENT_ROW, "Edit", await waits());
      await type(`${SENT_ROW} textarea`, words);
      await page.key("Enter", opts);
      await shut(SENT_ROW, "Edit", what);
      assert.equal(await waits(), words, `${what}: the reply waits`);
    }
    await openHeld(SENT_ROW, "Edit", "Matched twice");
    await focusOn(SENT_ROW, "Reply");
    await page.key("Enter", HELD);
    await shut(SENT_ROW, "Edit", "Reply held");
    for (const [what, press] of [["Cancel held", async () => (await focusOn(DRAFT_ROW, "Cancel"), page.key("Enter", HELD))], ["Escape held", () => page.key("Escape", HELD)]]) {
      await openHeld(DRAFT_ROW, "Edit", "Tighten the intro");
      await press();
      await shut(DRAFT_ROW, "Edit", what);
      assert.equal(await page.run(`!!__q(".dlv-notes")`), true, `${what}: Notes still open`);
    }
    await openHeld(DRAFT_ROW, "Edit", "Tighten the intro");
    await type(`${DRAFT_ROW} textarea`, "Tighten it");
    await focusOn(DRAFT_ROW, "Save");
    await page.key("Enter", HELD);
    await shut(DRAFT_ROW, "Edit", "Save held");
    await sleep(100);
    assert.deepEqual((await calls("deliverable.note_update")).map((c) => c.body), ["Tighten it"], "saved once");
    // Let go, then pressed anew: it opens.
    await page.key("Enter");
    assert.equal(await focused(`${DRAFT_ROW} textarea`), true, "a new press on Edit opens it");
  });

  test("by a mouse, and by a finger on a tablet and a phone: opening, Cancel, Reply and Save move no focus", async () => {
    const { COARSE_FLAGS } = await import("./deliverables-voice-harness.mjs");
    for (const d of [
      { name: "mouse", how: "press", kind: "mouse", flags: [], width: 1200, height: 900, placement: "panel", side: 420 },
      { name: "tablet", how: "tap", kind: "touch", flags: COARSE_FLAGS, width: 834, height: 1194, touch: true, placement: "fullpage" },
      { name: "phone", how: "tap", kind: "touch", flags: COARSE_FLAGS, width: 390, height: 844, touch: true, mobile: true, placement: "mobile" },
    ]) {
      page = await h.open(d.flags);
      await page.emulate(d);
      await mount({ placement: d.placement, side: d.side, thread: T, notesOpen: true, notes: [SENT, note("dnt_d1", { body: "Tighten the intro" })] });
      await page.until(`!!__btn("Reply")`);
      await page.run(`(window.__by = [], addEventListener("click", (e) => __by.push([e.pointerType, e.detail]), true), true)`);
      const idle = async (what) => assert.equal(await page.run(`document.activeElement === document.body`), true, `${d.name}, ${what}: the focus moved nowhere (${await page.run(`document.activeElement?.outerHTML.slice(0, 120)`)})`);
      for (const [row, open, send, words] of [[SENT_ROW, "Reply", "Reply", "Matched"], [DRAFT_ROW, "Edit", "Save", "Tighten it"]]) {
        await pointAt(row, open, d.how);
        await page.until(`!!__q(${J(`${row} textarea`)})`);
        await idle(`${open} pressed`);
        await pointAt(row, "Cancel", d.how);
        await page.until(`!__q(${J(`${row} textarea`)})`);
        await idle(`${open}, Cancel pressed`);
        await pointAt(row, open, d.how);
        await page.until(`!!__q(${J(`${row} textarea`)})`);
        await type(`${row} textarea`, words);
        await pointAt(row, send, d.how);
        await page.until(`!__q(${J(`${row} textarea`)})`);
        await idle(`${send} pressed`);
      }
      assert.deepEqual(await page.run(`__by`), Array(8).fill([d.kind, 1]), `${d.name}: each a real press of its own`);
      assert.equal(await page.run(`__text(${J(`${SENT_ROW} [data-reply="waiting"] .dlv-reply > span:not(.dlv-note-by)`)})`), "Matched", "the reply waits");
      assert.deepEqual((await calls("deliverable.note_update")).map((c) => c.body), ["Tighten it"], "the draft saved once");
    }
  });

  test("the keyboard's focus reads as no button's rest in the rail, on any card; Cancel, the mic and each send step from their own; Side Panel and Expanded, Dark and Light, no ring", async () => {
    const { contrast, paintedButton } = await import("./deliverables-voice-harness.mjs");
    const QUEUED_ROW = `.dlv-note[data-note="dnt_queued"]`;
    const QUIET = [[SENT_ROW, "Reply"], [SENT_ROW, "Resolve"], [QUEUED_ROW, "Edit"], [QUEUED_ROW, "Remove"], [QUEUED_ROW, "Resolve"], [DRAFT_ROW, "Edit"], [DRAFT_ROW, "Discard"]];
    const look = (row, word) => page.run(paintedButton(inRow(row, word)));
    const blur = () => page.run(`(document.activeElement?.blur(), true)`);
    const plain = (on, at) => {
      assert.ok(on.seen, `the focus shows: ${at}`);
      assert.ok(on.outline === "none" && on.shadow === "none", `no ring: ${at}`);
    };
    for (const d of [
      { name: "Side Panel", placement: "panel", side: 420 },
      { name: "Expanded", placement: "fullpage" },
    ]) {
      page = await h.open([]);
      await mount({ placement: d.placement, side: d.side, thread: T, notesOpen: true, notes: [SENT, note("dnt_queued", { body: "Foot the total.", author: AGENT, batch_state: "sent", sent_at: 2 }), note("dnt_d1", { body: "Tighten the intro" })] });
      await page.until(`!!${inRow(QUEUED_ROW, "Reply")}`);
      await openBy("Enter", QUEUED_ROW, "Reply", "");
      await type(`${QUEUED_ROW} textarea`, "Matched");
      await sendBy("keys", QUEUED_ROW, "Reply", "Edit");
      let closest = { ratio: Infinity };
      for (const mode of ["ink", "paper"]) {
        await page.run(`(document.documentElement.dataset.mode = ${J(mode)}, true)`);
        for (const selected of [SENT_ROW, QUEUED_ROW, DRAFT_ROW]) {
          if (!(await page.run(`__q(${J(selected)}).classList.contains("is-selected")`))) await page.run(`(__q(${J(`${selected} .dlv-note-head`)}).click(), true)`);
          await page.until(`__q(${J(selected)}).classList.contains("is-selected") && __m.el.querySelectorAll(".dlv-note.is-selected").length === 1`);
          await blur();
          assert.equal(await page.run(`__m.el.querySelectorAll(".dlv-note .dlv-link").length`), QUIET.length, "every quiet button in the rail is one of these");
          const rests = [];
          for (const [row, word] of QUIET) rests.push({ row, word, ...(await look(row, word)) });
          for (const [row, word] of QUIET) {
            assert.equal(await focusOn(row, word), true);
            const on = await look(row, word);
            const at = `${d.name}, ${mode}, ${selected} selected, ${word} in ${row}`;
            plain(on, at);
            assert.ok(on.words >= 4.5, `its words read: ${at} (${on.words})`);
            for (const r of rests) {
              const ratio = contrast(on.fill, r.fill);
              if (ratio < closest.ratio) closest = { ratio, at, to: `${r.word} in ${r.row}` };
              assert.ok(ratio >= 1.25, `never taken for ${r.word} in ${r.row} at rest: ${at} (${ratio})`);
            }
          }
        }
        // The composers' own: a reply, a draft's edit, a new note, each with something to send.
        await openBy("Enter", SENT_ROW, "Reply", "");
        await type(`${SENT_ROW} textarea`, "Matched");
        await openBy("Enter", DRAFT_ROW, "Edit", "Tighten the intro");
        await type(".dlv-notes-field textarea", "Check the totals");
        for (const [scope, words] of [[`${SENT_ROW} form`, ["Cancel", "Reply"]], [`${DRAFT_ROW} form`, ["Cancel", "Save"]], [".dlv-notes-field", ["Add note"]]]) {
          for (const [word, code] of [...words.map((w) => [w, inRow(scope, w)]), ["the mic", `__q(${J(`${scope} [data-mic] > button:last-child`)})`]]) {
            await blur();
            const rest = await page.run(paintedButton(code));
            assert.equal(await page.run(`(${code}.focus(), document.activeElement === ${code})`), true);
            const on = await page.run(paintedButton(code));
            const at = `${d.name}, ${mode}, ${word} in ${scope}: ${J({ rest, on })}`;
            plain(on, at);
            assert.ok(contrast(rest.fill, on.fill) >= 1.1, `it steps from its rest: ${at}`);
            assert.ok(on.words >= 4.5, `its words read: ${at}`);
          }
        }
        for (const row of [SENT_ROW, DRAFT_ROW]) {
          await page.run(`(__q(${J(`${row} textarea`)}).focus(), true)`);
          await page.key("Escape");
          await page.until(`!__q(${J(`${row} textarea`)})`);
        }
      }
      console.log(`${d.name}: the closest a focused button comes to one at rest: ${J(closest)}`);
    }
    await page.run(`(document.documentElement.dataset.mode = "ink", true)`);
  });

  test("the keyboard's focus shows the same with the mouse resting on the button", async () => {
    const { HOVER_FLAGS } = await import("./browser.mjs");
    const { contrast, paintedButton } = await import("./deliverables-voice-harness.mjs");
    page = await h.open(HOVER_FLAGS);
    await mount({ placement: "panel", side: 420, thread: T, notesOpen: true, notes: [SENT, note("dnt_d1", { body: "Tighten the intro" })] });
    await page.until(`!!__btn("Reply")`);
    await openBy("Enter", DRAFT_ROW, "Edit", "Tighten the intro");
    const mic = `__q(${J(`${DRAFT_ROW} [data-mic] > button:last-child`)})`;
    for (const mode of ["ink", "paper"]) {
      await page.run(`(document.documentElement.dataset.mode = ${J(mode)}, true)`);
      for (const [what, code] of [["Reply", inRow(SENT_ROW, "Reply")], ["Resolve", inRow(SENT_ROW, "Resolve")], ["Cancel", inRow(DRAFT_ROW, "Cancel")], ["Save", inRow(DRAFT_ROW, "Save")], ["the mic", mic]]) {
        await page.point(4, 4);
        await page.run(`(${code}.scrollIntoView({ block: "center" }), ${code}.focus(), true)`);
        const away = await page.run(paintedButton(code));
        let over = false;
        for (let n = 0; n < 40 && !over; n++) {
          const at = await page.run(`(() => { const r = ${code}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
          await page.point(at.x, at.y);
          over = await page.run(`matchMedia("(hover:hover)").matches && ${code}.matches(":hover")`);
          if (!over) await sleep(50);
        }
        assert.ok(over, `${mode}, ${what}: the mouse on it`);
        const on = await page.run(paintedButton(code));
        assert.ok(away.seen && on.seen && contrast(away.fill, on.fill) < 1.005, `${mode}, ${what}: the focus's own tone, the mouse on it or not (${J({ away, on })})`);
      }
    }
    await page.run(`(document.documentElement.dataset.mode = "ink", true)`);
  });
});
