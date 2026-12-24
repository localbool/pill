// Deliverable voice notes (Deliverables spec Open point 12, "dictation in the note field"): the app's own mic
// (Dictation's `VoiceButton`) on every field a deliverable is written about — Notes' new note, a reply and a draft's
// edit (the surface has no field of its own at its foot: what is said about a file is a note, `#38561`) — handed to the
// surface at startup (`registerDeliverableMic`), so the surface still draws with no mic on the server. Here pure and by
// source, with no page: the words at the field's cursor, spoken words signed as dictated where they are sent as a
// message (`signedIf`; Start thread's seed reads the signature off and keeps the mark, `seedNewDraft`,
// no-auto-send-thread.test.mjs), and the surface kept free of the recorder. In a real Chrome:
// deliverables-voice-notes-browser.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { load } from "./ts.mjs";

const src = (f) => readFileSync(resolve(import.meta.dirname, "../src", f), "utf8");
const { insertAt } = await load("dictation/insert");
const { DICTATION_SIGNATURE: SIG, signedIf } = await load("dictation/signature");

/** A field as `insertAt` reads one: its value, its selection, and what it was told. */
const field = (value, at = value.length, to = at) => {
  const f = {
    value,
    selectionStart: at,
    selectionEnd: to,
    events: [],
    setSelectionRange(a, b) {
      f.selectionStart = a;
      f.selectionEnd = b;
    },
    dispatchEvent(e) {
      f.events.push(e.type);
      return true;
    },
  };
  return f;
};

// ------------------------------------------------------------------------------------------------------ pure

test("insertAt: the words at the cursor, spaced from what is around them, the cursor after them, the field told", () => {
  const f = field("Check the totals", 5);
  assert.equal(insertAt(f, "again"), "Check again the totals");
  assert.equal(f.value, "Check again the totals");
  assert.deepEqual([f.selectionStart, f.selectionEnd], [11, 11]);
  assert.deepEqual(f.events, ["input"], "the field's own input handler hears it");
  assert.equal(insertAt(field(""), "Hello"), "Hello", "an empty field: the words alone");
  assert.equal(insertAt(field("ab cd", 2, 5), "XY"), "ab XY", "a selection is replaced");
  assert.equal(insertAt(field("Tighten"), "the totals"), "Tighten the totals");
});

test("signedIf: spoken words go signed (to a thread or Start thread's seed); typed words as written", () => {
  assert.equal(signedIf("Tighten the totals", true), `Tighten the totals\n\n${SIG}`);
  assert.equal(signedIf("Tighten the totals", false), "Tighten the totals");
  assert.equal(signedIf("About this file", true), `About this file\n\n${SIG}`, "the seed reads it off and keeps the mark");
  assert.equal(signedIf("", true), "", "nothing typed: nothing signed (Send updates to thread, or a bare Start thread)");
  assert.equal(signedIf("   ", true), "   ", "blank words stay blank");
});

/** A source with its whitespace taken out: the checks below hold whatever the formatter makes of a line. */
const flat = (f) => src(f).replace(/\s+/g, "");
const has = (f, code, why) => assert.ok(flat(f).includes(code.replace(/\s+/g, "")), `${f}: ${why ?? code}`);

test("source: the app hands its own mic in; the surface stays free of the recorder and speaks from the file", () => {
  const app = flat("App.tsx");
  const boot = app.indexOf("bootDeliverables();");
  const reg = app.indexOf("registerDeliverableMic(VoiceButton);");
  assert.ok(boot >= 0 && reg > boot, "registered at startup, after the adapters boot");
  const mic = src("deliverables/mic.tsx");
  assert.doesNotMatch(mic, /from\s*["']\.\.\/(dictation|sync|route)/, "the surface's mic module imports none of the app");
  has("deliverables/mic.tsx", "scoped describedBy={props.describedBy}", "spoken from the file's thread and project, never the screen's");
  const f = "deliverables/notes/NotesOverlay.tsx";
  assert.match(src(f), /from\s*["'](\.\.\/)+dictation\/insert["']/, `${f}: insertAt from the pure module`);
  assert.doesNotMatch(src(f), /dictation\/(record|VoiceButton)["']/, `${f}: no recorder, no hub line (drawn on the server too)`);
  has("deliverables/DeliverableSurface.tsx", "const spokenFrom = () => ({ thread: targetThread(), project: props.deliverable.project });");
  assert.equal(flat("deliverables/DeliverableSurface.tsx").split("spokenFrom={spokenFrom()}").length - 1, 1, "Notes alone: the foot has no field of its own");
  has("dictation/record.ts", 'export { insertAt } from "./insert";', "every other mic's import still works");
  has("dictation/VoiceButton.tsx", 'useRow("dictation", () => (link() > 0 ? "dictation" : null))', "no read before the hub's line");
});

test("source: Notes lays a row out for the mic only where one was handed in, and ties each mic to its field", () => {
  const notes = flat("deliverables/notes/NotesOverlay.tsx");
  assert.ok(!notes.includes('class="dlv-row-actionshas-mic"'), "never a fixed has-mic");
  has("deliverables/notes/NotesOverlay.tsx", '{ "has-mic": hasDeliverableMic() }');
  for (const k of ["add", "reply", "edit"]) has("deliverables/notes/NotesOverlay.tsx", `id={ids.${k}}`, `the ${k} field keeps its id`);
  has("dictation/VoiceButton.tsx", "aria-describedby={props.describedBy}");
});

test("source: each Speak is described by its field's name, a visually hidden span, never the field's words (m2)", () => {
  const f = "deliverables/notes/NotesOverlay.tsx";
  has(f, 'const NAMES: Record<Field, string> = { add: "Add a note", reply: "Reply", edit: "Edit note" };');
  has(f, '<span class="dlv-vh" id={`${ids[k]}-name`}>{NAMES[k]}</span>', "the name, hidden, with an id of its own");
  has(f, "describedBy={`${ids[k]}-name`}", "the mic described by the name, not the textarea");
  assert.doesNotMatch(src(f), /describedBy=\{ids\.(add|reply|edit)\}/, `${f}: never described by the field itself`);
  assert.match(src("deliverables/deliverables.css"), /\.dlv-vh\{position:absolute;inset-inline-start:0;width:1px;height:1px;overflow:hidden;clip-path:inset\(50%\);white-space:nowrap\}/, "the hidden span's rule is the surface's own");
});

test("source: a mic's status goes as its field is typed in, sent or closed, never on a timer (m1)", () => {
  const f = "deliverables/notes/NotesOverlay.tsx";
  has("deliverables/mic.tsx", "dismiss={props.dismiss}", "the field's count reaches the app's mic");
  has("deliverables/mic.tsx", "dismiss?: number;");
  has("dictation/VoiceButton.tsx", "createEffect(() => props.dismiss ?? 0, (n) => { if (n > 0) clearSaid(me); }", "each rise puts the status away");
  has("dictation/VoiceButton.tsx", "if (mine()) cancel(); // Its field gone (a reply or an edit closed): nothing it said stays behind it. clearSaid(me);", "and so does the mic going");
  has(f, "dismiss={hush()[k]}");
  for (const k of ["add", "reply", "edit"]) has(f, `typed(e.currentTarget.value, ${k === "add" ? "setAddSpoken" : k === "reply" ? "setReplySpoken" : "setEditSpoken"}), edited("${k}"))`, `typing in the ${k} field`);
  has(f, 'const sending = body(); moved("add");', "Add note");
  has(f, 'props.onReply?.(n, replyBody(), replySpoken(), replyReopens() && n.status === "resolved", queued); moved("reply");', "a reply queued");
  has(f, 'const saving = editBody(); moved("edit");', "a draft's edit saved");
  // Cancelled: what the field carries goes too (closeEdit, closeReply: deliverables-note-attach.test.mjs).
  has(f, 'onClick={(e) => (moved("edit"), e.detail ? closeEdit(n) : closeBack(e.currentTarget, () => closeEdit(n)))}', "an edit cancelled: by a key, the focus back on its Edit");
  has(f, 'onClick={(e) => (moved("reply"), e.detail ? closeReply(n.id) : closeBack(e.currentTarget, () => closeReply(n.id)))}', "a reply cancelled: by a key, the focus back on its Reply");
  // The mic's own words come in through the field's input handler (`insertAt`): never the member's edit, so "Kept as
  // spoken" said right after them stays.
  has(f, "fromMic = true; try { set(insertAt(f, w)); } finally { fromMic = false; }");
  has(f, "const edited = (k: Field) => !fromMic && moved(k);");
  for (const g of [f, "dictation/VoiceButton.tsx", "deliverables/mic.tsx"]) assert.doesNotMatch(src(g), /setTimeout\([^)]*clearSaid|clearSaid[^;]*setTimeout/, `${g}: no timer puts the status away`);
  // m3: no local `sent` hides the sent notes' list.
  assert.doesNotMatch(src(f), /const sent = (body|editBody)\(\)/, `${f}: no local sent shadows sent()`);
  assert.doesNotMatch(src(f), /SteerBar/, `${f}: no word of the Steer bar left`);
});

test("source: Escape is an inline mic's while it records, through the bar's own overlay guard (M3)", () => {
  const vb = flat("dictation/VoiceButton.tsx");
  const bar = flat("dictation/VoiceComposerBar.tsx");
  const esc = flat("dictation/escape.ts");
  assert.ok(esc.includes("exportfunctionescapeIsBars(bar:HTMLElement,at:Element|null):boolean{"), "one guard, shared");
  assert.ok(bar.includes('import{escapeIsBars}from"./escape";') && !bar.includes("functionescapeIsBars("), "the bar asks it, holds no copy");
  assert.ok(vb.includes('import{escapeIsBars}from"./escape";') && !vb.includes("functionescapeIsBars("), "the mic asks it too");
  assert.match(src("dictation/VoiceButton.tsx"), /\nif \(typeof window !== "undefined"\) window\.addEventListener\("keydown", heard, true\);/, "heard on the window, added as the module loads");
  assert.ok(vb.includes('if(e.key!=="Escape"||e.isComposing||e.keyCode===229||phase()==="idle")return;'), "Escape alone, never mid-composition (keyCode 229: WebKit's IME), never at rest");
  assert.ok(vb.includes("if(!escapeIsBars(mic.el,at))return;e.preventDefault();e.stopImmediatePropagation();"), "an overlay over the mic first; else the recording's, and no further");
  assert.ok(vb.includes("if(!props.quiet)inline.set(me,"), "a composer's (quiet) mic leaves Escape to its bar");
  assert.ok(vb.includes("cancel();flush();"), "cancelled, then drawn, before the focus is looked at");
  assert.ok(vb.includes("mic.button()?.focus({preventScroll:true})"), "the focus kept on the mic");
});

test("source: Notes' three composers are each one borderless soft container (round 3, rul_01MACWFTBZBF11Q0BDW97AMY11)", () => {
  const f = "deliverables/notes/NotesOverlay.tsx";
  // Each composer also takes its mic's recording state and drops (the waveform bar, attachments: #32206, #38963).
  has(f, '<form class={["dlv-compose", "dlv-reply-compose", rec(replyVoice)]}');
  has(f, 'placeholder={replyReopens() && n.status === "resolved" ? "Reply and reopen…" : "Write a reply…"}', "threaded notes' placeholder, on our composer");
  has(f, '<form class={["dlv-compose", "dlv-edit-compose", rec(editVoice)]}');
  has(f, '<textarea class="dlv-input" id={ids.edit} aria-label="Edit note" aria-keyshortcuts={SUBMIT_KEYS} placeholder="Edit note"');
  has(f, '<div class="dlv-compose-box"><textarea class="dlv-input" id={ids.add}', "Add note: the field and its actions in one box");
  const rail = src("deliverables/notes/notes-rail.css");
  const C = String.raw`\.dlv-notes-list :is\(\.dlv-compose-box,\.dlv-reply-compose,\.dlv-edit-compose\)`;
  assert.match(rail, new RegExp(`${C}\\{[^}]*padding:8px 8px 6px 12px;border:0;border-radius:var\\(--u-r-window,16px\\);background-color:var\\(--u-panel\\);box-shadow:none\\}`), "one soft container, a tone step, no ring");
  assert.match(rail, new RegExp(`${C} \\.dlv-input\\{[^}]*border:0;border-radius:0;background:transparent;box-shadow:none;resize:none;scrollbar-width:none\\}`), "a transparent field, no grip");
  assert.match(rail, /\.dlv-notes-list \.dlv-compose:is\(\.dlv-reply-compose,\.dlv-edit-compose\)\{margin-block:10px 2px;margin-inline-start:0;background-color:var\(--u-ground\)\}/, "on the card's one inner edge, a step the other way from its card");
  assert.match(rail, /\.dlv-compose-end\{display:inline-flex;align-items:center;gap:6px;margin-inline-start:auto;flex:none\}/, "Cancel and the send: one pair at the end");
  assert.match(rail, /\.dlv-compose-end>\.dlv-link\{[^}]*border-radius:var\(--u-r-pill\);background-color:transparent;[^}]*text-decoration:none\}/, "Cancel: a quiet pill");
  for (const [send, k] of [["Save", "edit"], ["Reply", "reply"]]) assert.match(src(f), new RegExp(`<span class="dlv-compose-end">\\s*<button type="button" class="dlv-link" onClick=\\{\\(e\\) => \\(moved\\("${k}"\\)[\\s\\S]{0,1500}?${send}[^<]*</button>\\s*</span>`), `${k}: Cancel and ${send} in one pair`);
  assert.match(rail, new RegExp(`${C} \\.dlv-btn\\{flex:0 0 auto;padding:0 14px;border-radius:var\\(--u-r-pill\\)\\}`), "the send: a compact pill");
  assert.match(rail, /@container dlv \(max-width:719px\)\{\s*\.dlv-notes-list :is\(\.dlv-compose-box,\.dlv-reply-compose,\.dlv-edit-compose\)\{background-color:var\(--u-ground\)\}/, "the ground on the sheet's panel");
  // Why nothing came: inside its own composer, in a band it opens at its foot (round 3 audit), never over a word or a button.
  assert.match(rail, new RegExp(`${C}>:is\\(\\.dlv-row-actions\\.has-mic,\\.dlv-compose-acts\\)\\{position:static\\}`), "the composer is the status's box");
  assert.match(rail, new RegExp(`${C}:has\\(\\.vbw\\)\\{padding-bottom:38px\\}`), "a band at its foot while there is a status");
  assert.match(rail, new RegExp(`${C} \\.vb>\\.vbw\\{top:auto;bottom:8px;inset-inline:12px auto;max-width:calc\\(100% - 20px\\);z-index:4\\}`), "on the field's start edge");
  assert.doesNotMatch(rail, /box-shadow:inset/, "no rings in the rail");
  // The band at a composer's foot may lie past the end of Notes' list: the status is brought into view as it shows.
  has("dictation/VoiceButton.tsx", '<span class="vbw" role="status" ref={(el: HTMLSpanElement) => queueMicrotask(() => el.isConnected && el.scrollIntoView?.({ block: "nearest", inline: "nearest" }))}>');
  // Review 3: a send pressed darkens; a send with nothing to send is still a visible quiet pill; a selected note with a
  // composer open in it keeps its fill, as one with a reply waiting does (no rule of its own to let it go).
  assert.match(rail, new RegExp(`${C} \\.dlv-btn:not\\(:disabled\\):active\\{background-color:color-mix\\(in srgb,var\\(--u-button\\) 80%,var\\(--u-ground\\)\\);color:var\\(--u-on-button\\)\\}`));
  assert.match(rail, new RegExp(`${C} \\.dlv-btn:disabled\\{background-color:color-mix\\(in srgb,var\\(--u-text\\) 8%,transparent\\);color:var\\(--u-text-2\\)\\}`));
  assert.doesNotMatch(rail, /\.dlv-note[^{}]*:has\([^{}]*\{background:/, "a card's fill never turns on what is open in it");
  // Threaded notes on the anti-boxy rule: cards and the queued reply are tone steps, actions and tokens pills, no rings.
  assert.doesNotMatch(rail, /border:1px|dashed|--dlv-r-ctl|--dlv-r-micro/, "no ruled or dashed boxes, no square controls in the rail");
  assert.match(rail, /\.dlv-notes-list \.dlv-note-rows>\.dlv-note:not\(\.is-edits\)\{padding:10px 12px;border:0;border-radius:var\(--u-r-panel,12px\);background:var\(--u-panel\)\}/, "a card: a flat step");
  assert.match(rail, /\.dlv-notes-list \.dlv-link\{[^}]*border-radius:var\(--u-r-pill\);/, "every rail action a pill");
  assert.match(rail, /\.dlv-notes-list \.dlv-tok\{[^}]*border-radius:var\(--u-r-pill\);/, "every token a pill");
  // Review 3 (#48750): --u-step can equal the card's own step (the rail's panel, the Light sheet's ground), so a selected
  // card and a primary link take a tint of the ink instead. A selected card is the tint over the panel on the sheet too:
  // over the ground it came out the sheet's own colour (#36396 polish).
  assert.match(rail, /\.dlv-notes-list \.dlv-note-rows>\.dlv-note\.is-selected:not\(\.is-edits\)\{background:color-mix\(in srgb,var\(--u-text\) 8%,var\(--u-panel\)\)\}/);
  assert.match(rail, /@container dlv \(max-width:719px\)\{[^]*\.dlv-notes-list \.dlv-note-rows>\.dlv-note\.is-selected:not\(\.is-edits\)\{background:color-mix\(in srgb,var\(--u-text\) 8%,var\(--u-panel\)\)\}/);
  // On the sheet no card takes a hover tint: it nears the sheet's own colour, the inset's too. Its head's place says it.
  assert.match(rail, /@container dlv \(max-width:719px\)\{[^]*@media \(hover:hover\)\{\s*\.dlv-notes-list \.dlv-note-rows>\.dlv-note:not\(\.is-edits,\.is-selected\):hover\{background:var\(--u-ground\)\}\s*\.dlv-notes-list \.dlv-note-rows>\.dlv-note>\.dlv-note-head:hover>\.dlv-place\{color:var\(--u-text\)\}\s*\}/);
  assert.match(rail, /\.dlv-notes-list \.dlv-link\.is-primary\{background-color:color-mix\(in srgb,var\(--u-text\) 8%,transparent\);color:var\(--u-text\);box-shadow:none\}/);
  assert.doesNotMatch(rail, /\.dlv-link\.is-primary\{background(?:-color)?:var\(--u-(step|control)\)/, "never a step that can equal the card's");
  const surf = src("deliverables/deliverables.css");
  assert.match(surf, /\.dlv\[data-placement=mobile\] \.dlv-notes-field \.dlv-compose-box\{display:flex;align-items:flex-end;gap:4px;padding:4px 4px 4px 14px;border-radius:24px;background-color:var\(--u-ground\);box-shadow:none\}/, "a phone's capsule");
  assert.match(surf, /\.dlv\[data-placement=mobile\] \.dlv-notes-field \.dlv-compose-box:has\(\.vbw\)\{padding-bottom:38px\}/, "the capsule's band outweighs its own padding");
  assert.match(surf, /\.dlv-notes \.vb>\.vbw\{[^}]*border:0;border-radius:var\(--u-r-pill\);background:var\(--dlv-on\);box-shadow:none;color:var\(--u-text\)\}/, "the status: a borderless pill (dictation.css's --line border off), its words in the text's ink (AA on the sheet)");
  assert.doesNotMatch(surf, /\.dlv\[data-placement=mobile\] \.dlv-notes-field\{position:relative\}/, "never anchored to the whole field (it lay over the reply's buttons)");
});

test("source: the mic lives on in Notes alone (new note, reply, draft edit); no Steer bar is left to hold one (#38561)", () => {
  const notes = flat("deliverables/notes/NotesOverlay.tsx");
  assert.ok(notes.includes('import{DeliverableMic,DeliverableVoiceBar,DeliverableVoiceNotice,hasDeliverableMic,useDeliverableVoice,typeDeliverableVoiceHost,typeSpokenFromFile}from"../mic";'), "Notes draws the app's mic");
  assert.ok(notes.includes("<DeliverableMicfrom={props.spokenFrom}"), "spoken from the file's thread and project");
  for (const [field, set, id, spoken] of [["addField", "setBody", "add", "setAddSpoken"], ["replyField", "setReplyBody", "reply", "setReplySpoken"], ["editField", "setEditBody", "edit", "setEditSpoken"]])
    assert.ok(notes.includes(`{mic("${id}",()=>${field},${set},${spoken})}`), `a mic beside the ${id} field`);
  // Each mic takes its own field's voice host, so its waveform bar is that field's (#32206).
  assert.ok(notes.includes("host={voices[k]}"), "each mic its field's voice host");
  assert.ok(notes.includes("constvoices:Record<Field,DeliverableVoiceHost>={add:addVoice,reply:replyVoice,edit:editVoice};"), "one host per field");
  assert.ok(!existsSync(resolve(import.meta.dirname, "../src/deliverables/SteerBar.tsx")), "no SteerBar file");
  for (const f of ["deliverables/DeliverableSurface.tsx", "deliverables/index.ts", "deliverables/surfaceModel.ts"]) assert.doesNotMatch(src(f), /SteerBar|steerText|STEER_FOLD_MAX/, `${f}: nothing of the Steer bar`);
});

test("source: every Notes field takes spoken words as the composer does (#32206), the bar handed in with the mic", () => {
  // Handed in at startup beside the mic: the surface's modules import none of the recorder, the hub's line or the router.
  const app = flat("App.tsx");
  const mic = app.indexOf("registerDeliverableMic(VoiceButton);");
  const host = app.indexOf("registerDeliverableVoiceHost({useVoiceHost,VoiceBar,VoiceNotice});");
  assert.ok(mic > app.indexOf("bootDeliverables();") && host > mic && host - mic < 120, "the composer's parts registered right after the mic");
  for (const f of ["deliverables/mic.tsx", "deliverables/notes/NotesOverlay.tsx", "deliverables/notes/NoteAttach.tsx", "deliverables/notes/noteAttach.ts"]) {
    assert.doesNotMatch(src(f), /from\s*["'](\.\.\/)+(dictation\/(record|VoiceButton|voiceHost)|sync|route)["']/, `${f}: no recorder, no hub line, no router`);
  }
  has("deliverables/mic.tsx", "export function registerDeliverableVoiceHost(k: DeliverableVoiceKit | null): void");
  // The mic takes the host's id and is quiet only where the bar was handed in: a page with a mic alone keeps the bare one.
  has("deliverables/mic.tsx", "id={voiced ? props.host!.mic : undefined}");
  has("deliverables/mic.tsx", "quiet={voiced || undefined}");
  // Each of Notes' three fields: its own host, the bar over the field while it records, nothing sent from under it.
  const notes = "deliverables/notes/NotesOverlay.tsx";
  for (const v of ["addVoice", "replyVoice", "editVoice"]) {
    has(notes, `const ${v} = useDeliverableVoice();`);
    has(notes, `rec(${v})`, `${v}: the field takes .vcb-rec`);
    has(notes, `data-voice-phase={phaseOf(${v})}`);
    has(notes, `<DeliverableVoiceBar host={${v}}`);
    has(notes, `<DeliverableVoiceNotice host={${v}}`);
  }
  has(notes, 'const rec = (host: DeliverableVoiceHost) => ({ "vcb-rec": host.on() });');
  has(notes, "if (addVoice.on() ||", "Add note waits while its mic records");
  has(notes, "if (editVoice.on() ||", "Save waits");
  has(notes, "if (replyVoice.on() ||", "Reply waits");
  has(notes, "const canSend = (words: string, a: AttachKit, host: DeliverableVoiceHost) => !host.on() &&");
  // The bar has the row; the field kept, unseen, under it (notes-rail.css), never deliverables.css.
  const rail = flat("deliverables/notes/notes-rail.css");
  assert.ok(rail.includes(".dlv-notes-list.dlv-compose.vcb-rec.vcb-rec>:not(.vcb,.dlv-compose-at,.dlv-compose-box){display:none}"), "the field, chips and buttons folded away (still mounted); what it is on stays");
  // A new note's words, chips and buttons sit in its one borderless composer (#49152): the bar takes the row inside it.
  assert.ok(rail.includes(".dlv-notes-list.dlv-compose.vcb-rec.vcb-rec>.dlv-compose-box>:not(.vcb){display:none}"), "Add note's composer keeps its box, the bar inside it");
  assert.ok(rail.includes(".dlv-notes-list.dlv-compose.vcb-rec.vcb-rec>.vcb.vcb,.dlv-notes-list.dlv-compose.vcb-rec.vcb-rec>.dlv-compose-box>.vcb.vcb{grid-column:1/-1;"), "the bar has the row");
  has(notes, '<DeliverableVoiceBar host={addVoice} field={() => addField} />\n          </div>', "Add note's bar inside its composer box");
  assert.ok(rail.includes("min-height:58px"), "one even row, over a finger's 44");
  assert.doesNotMatch(src("deliverables/deliverables.css"), /vcb-rec|dlv-att/, "another wave's sheet is left alone");
});
