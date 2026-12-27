// The Desk at the composer (owner reports: a phone showed "Thinking", then the running command, both in the thread's
// live end and again beside the owner on the band; then: "Remove pill pal itself on the mobile view").
//
// - Every pane: while a turn thinks, runs a tool or waits for a slot, the thread's live end (Live, SlotWait) says it,
//   so the band says it only once the reader has scrolled away from that end. What stopped likewise when the thread's
//   end already says it (its Stuck line, the last turn's failure notice: `errorAtEnd`); a failure with no turn to say
//   it always shows.
// - A phone, upright (`(max-width: 600px)`) or on its side (a finger on a screen with a phone's short side,
//   `isMobileViewport`): the owner never stands at the composer, not on its edge, beside it or in it at rest. The band
//   comes only to say what is out of sight, with Jump to latest, and no pal.
// - A tablet's or a narrow desktop pane: the owner on the composer's edge while it works, in the composer at rest.
// - A wide pane: the owner beside the composer, no band at the end.
// - Capsules on (`pals` false): no pals, so no band at the end but for its own words (Done, what stopped); an empty row
//   there left 44px between the last line and the background group's on a narrow pane (owner, waves/active #59770).
//
// The pure rules (deskBandStatus, deskPlace, restsIn, isMobileViewport) over every case, then the app as a person meets
// it (a real hub, a stand-in node that plays a turn and holds it open, a headless Chrome) at a phone upright and on its
// side, an iPad and a desktop.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SYNC_FRAMES, load, loadMany } from "./ts.mjs";
import { openAppWithRoom as openApp } from "./browser.mjs";
import { CAPSULES, FOOT_GAP, OWNER_SIDEBAR, PALS, onHub, setSidebar } from "./desk-band-foot.mjs";

const { deskBandStatus, deskCovers, deskOver, deskPlace, restsIn, isMobileViewport, threadErrorAtEnd } = await load("thread/deskState", { "../shell/refusals": "const plainWords = (r, f) => String(r || f);" });

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const STATES = ["new", "rest", "waiting", "thinking", "tool", "needs", "done", "error"];
const LIVE = new Set(["waiting", "thinking", "tool"]);
const ENDED = new Set(["done", "error"]);
const BOOLS = [false, true];

/** What the band says, as the spec words it (#12978, #12995, #13206). */
const said = (state, status, away, errorAtEnd) => (state === "done" ? status : state === "error" ? (!errorAtEnd || away ? status : "") : LIVE.has(state) && away ? status : "");

test("deskBandStatus: every state, at the end and scrolled away, the end saying what stopped or not", () => {
  for (const state of STATES)
    for (const away of BOOLS)
      for (const errorAtEnd of BOOLS)
        for (const status of ["Running cargo test -p hub", ""]) assert.equal(deskBandStatus(state, status, away, errorAtEnd), said(state, status, away, errorAtEnd), J({ state, away, errorAtEnd, status }));
  // Left out, errorAtEnd is false: what stopped always shows.
  assert.equal(deskBandStatus("error", "Stopped", false), "Stopped");
});

test("deskPlace: every state x wide x mobile x away x perched x composer x errorAtEnd", () => {
  let n = 0;
  for (const state of STATES)
    for (const wide of BOOLS)
      for (const mobile of BOOLS)
        for (const away of BOOLS)
          for (const perched of BOOLS)
            for (const composer of BOOLS)
              for (const errorAtEnd of BOOLS)
                for (const status of ["python3 -c '", ""]) {
                  const f = { state, status, wide, mobile, perched, composer, away, errorAtEnd };
                  const got = deskPlace(f);
                  const at = J(f);
                  n++;
                  if (state === "new") {
                    assert.deepEqual(got, { onBand: false, sideOwner: false, status: "", band: false }, at);
                    continue;
                  }
                  const working = LIVE.has(state);
                  if (mobile) {
                    const line = state === "error" ? (!errorAtEnd || away ? status : "") : working && away ? status : "";
                    assert.deepEqual(got, { onBand: false, sideOwner: false, status: line, band: !!line || away }, `a phone: no pal at the composer: ${at}`);
                    continue;
                  }
                  const active = working || ENDED.has(state);
                  const onBand = !wide && (active || (state === "needs" && !perched) || (state === "rest" && !composer));
                  const sideOwner = wide && !(state === "needs" && perched);
                  const line = said(state, status, away, errorAtEnd);
                  assert.deepEqual(got, { onBand, sideOwner, status: line, band: onBand || !!line || away }, at);
                }
  assert.equal(n, 8 * 2 * 2 * 2 * 2 * 2 * 2 * 2);
});

test("deskOver: the band laid over the thread's foot only when it is there because the reader scrolled away, every case", () => {
  let n = 0;
  let over = 0;
  for (const state of STATES)
    for (const wide of BOOLS)
      for (const mobile of BOOLS)
        for (const away of BOOLS)
          for (const perched of BOOLS)
            for (const composer of BOOLS)
              for (const errorAtEnd of BOOLS)
                for (const status of ["python3 -c '", ""]) {
                  const f = { state, status, wide, mobile, perched, composer, away, errorAtEnd };
                  const at = J(f);
                  const got = deskOver(f);
                  n++;
                  // Exactly: drawn now, and not drawn were the reader at the end.
                  assert.equal(got, deskPlace(f).band && !deskPlace({ ...f, away: false }).band, at);
                  // It covers the thread's foot unless it is Jump to latest alone on a wide pane (in the gutter there).
                  assert.equal(deskCovers(f), got && (!wide || deskPlace(f).status !== ""), `covers the foot: ${at}`);
                  // The pane never resizes as the end is let go of or held again: a band in its row (drawn and not laid
                  // over) is one at the end exactly when it is one away, whatever else holds.
                  if (!away) {
                    const back = { ...f, away: true };
                    const row = (x) => deskPlace(x).band && !deskOver(x);
                    assert.equal(row(f), row(back), `the band's row the same at the end and away: ${at}`);
                  }
                  if (!got) continue;
                  over++;
                  // Only ever away, only ever a band that is drawn, and with the way back to the latest on it.
                  assert.ok(away, `never at the end: ${at}`);
                  assert.ok(deskPlace(f).band, `a band drawn: ${at}`);
                  // Never the owner on it (a band the owner stands on is drawn at the end too, its row kept).
                  assert.equal(deskPlace(f).onBand, false, `no owner on a band laid over: ${at}`);
                }
  assert.equal(n, 8 * 2 * 2 * 2 * 2 * 2 * 2 * 2);
  assert.ok(over > 0, "some cases are laid over");
  // A new thread draws no band at all, away or not.
  for (const away of BOOLS) assert.equal(deskOver({ state: "new", status: "", wide: true, mobile: false, perched: false, composer: true, away, errorAtEnd: false }), false);
  // While a turn runs (thinking), scrolled away: laid over on a wide pane and a phone (no band at the end there), kept in
  // its row on a narrow pane (the owner stands on it at the end too).
  const live = { state: "thinking", status: "Reading the module", perched: false, composer: true, away: true, errorAtEnd: false };
  assert.equal(deskOver({ ...live, wide: true, mobile: false }), true, "wide, thinking, away: laid over");
  assert.equal(deskOver({ ...live, wide: false, mobile: true }), true, "a phone, thinking, away: laid over");
  assert.equal(deskOver({ ...live, wide: false, mobile: false }), false, "narrow, thinking, away: in its row");
  assert.equal(deskOver({ ...live, wide: true, mobile: false, away: false }), false, "at the end: nothing laid over");
  // At rest with a composer, scrolled away: laid over on every pane.
  const rest = { state: "rest", status: "", perched: false, composer: true, away: true, errorAtEnd: false };
  for (const [wide, mobile] of [[true, false], [false, false], [false, true]]) assert.equal(deskOver({ ...rest, wide, mobile }), true, J({ wide, mobile }));
  // Its button alone covers the thread's foot on a narrow pane and a phone; on a wide pane it floats in the gutter.
  assert.deepEqual([[true, false], [false, false], [false, true]].map(([wide, mobile]) => deskCovers({ ...rest, wide, mobile })), [false, true, true]);
  assert.equal(deskCovers({ ...live, wide: true, mobile: false }), true, "wide, a line on the band: it covers the foot");
  // Done says Done at the end too: its band keeps its row.
  assert.equal(deskOver({ ...rest, state: "done", status: "Done", wide: true, mobile: false }), false, "Done at the end too: in its row");
});

/** Every case of the Desk's facts, `pals` aside. */
function* cases() {
  for (const state of STATES)
    for (const wide of BOOLS)
      for (const mobile of BOOLS)
        for (const away of BOOLS)
          for (const perched of BOOLS)
            for (const composer of BOOLS)
              for (const errorAtEnd of BOOLS)
                for (const status of ["python3 -c '", ""]) yield { state, status, wide, mobile, perched, composer, away, errorAtEnd };
}

test("deskPlace, pals true or false: true is as left out; false keeps no place for an owner and draws no empty band, every case", () => {
  let n = 0;
  for (const f of cases()) {
    n++;
    const at = J(f);
    const plain = deskPlace(f);
    assert.deepEqual(deskPlace({ ...f, pals: true }), plain, `pals true is as left out: ${at}`);
    assert.deepEqual(deskPlace({ ...f, pals: undefined }), plain, `pals undefined is as left out: ${at}`);
    const got = deskPlace({ ...f, pals: false });
    // A new thread and a phone hold no owner at the composer either way.
    if (f.state === "new" || f.mobile) {
      assert.deepEqual(got, plain, `a new thread or a phone: the same: ${at}`);
      continue;
    }
    const line = said(f.state, f.status, f.away, f.errorAtEnd);
    assert.deepEqual(got, { onBand: false, sideOwner: false, status: line, band: !!line || f.away }, at);
    // The words are the same with pals or none; a band is there only with words or the way back on it.
    assert.equal(got.status, plain.status, `the same words: ${at}`);
    if (got.band) assert.ok(got.status || f.away, `never an empty band: ${at}`);
  }
  assert.equal(n, 8 * 2 * 2 * 2 * 2 * 2 * 2 * 2);
});

test("deskOver, pals true or false: with none, a band there only because the reader scrolled away is laid over on every pane, every case", () => {
  for (const f of cases()) {
    const at = J(f);
    assert.equal(deskOver({ ...f, pals: true }), deskOver(f), `pals true is as left out: ${at}`);
    const bare = { ...f, pals: false };
    const got = deskOver(bare);
    // Laid over exactly when away and the band says nothing at the end: Done, and what stopped with no notice of it.
    const atEnd = f.status && (f.state === "done" ? !f.mobile : f.state === "error" && !f.errorAtEnd);
    assert.equal(got, f.state !== "new" && f.away && !atEnd, at);
    // The pane never resizes as the end is let go of or held again.
    const row = (x) => deskPlace(x).band && !deskOver(x);
    assert.equal(row({ ...bare, away: false }), row({ ...bare, away: true }), `the band's row the same at the end and away: ${at}`);
  }
  // The owner's report: a narrow pane while it works, waits on you, failed with its notice, or rests with no composer.
  const narrow = { status: "Reading the module", wide: false, mobile: false, perched: false, composer: true, errorAtEnd: true };
  for (const o of [{ state: "waiting" }, { state: "thinking" }, { state: "tool" }, { state: "needs", status: "" }, { state: "error" }, { state: "rest", status: "", composer: false }]) {
    const f = { ...narrow, ...o };
    assert.deepEqual(deskPlace({ ...f, away: false, pals: false }), { onBand: false, sideOwner: false, status: "", band: false }, `no band at the end: ${J(f)}`);
    assert.equal(deskPlace({ ...f, away: false }).band, true, `with pals, the owner's row: ${J(f)}`);
    assert.equal(deskOver({ ...f, away: true, pals: false }), true, `scrolled away: laid over: ${J(f)}`);
    assert.equal(deskOver({ ...f, away: true }), false, `with pals, its row kept: ${J(f)}`);
  }
});

test("deskPlace: the owner's reports, said plainly", () => {
  const f = (o) => ({ status: "python3 -c '", wide: false, mobile: false, perched: false, composer: true, away: false, ...o });
  // A phone at the live end while it works: no band at all, nothing repeated, no pal.
  for (const state of LIVE) assert.deepEqual(deskPlace(f({ state, mobile: true })), { onBand: false, sideOwner: false, status: "", band: false }, state);
  // A phone scrolled up: the band says it, with no pal.
  assert.deepEqual(deskPlace(f({ state: "tool", mobile: true, away: true })), { onBand: false, sideOwner: false, status: "python3 -c '", band: true });
  // A phone: Done, at rest and waiting on you draw no band.
  for (const state of ["done", "rest", "needs"]) assert.equal(deskPlace(f({ state, mobile: true, status: "Done" })).band, false, state);
  // A phone that is wide on its side (a large phone's landscape): still never beside the composer.
  assert.equal(deskPlace(f({ state: "tool", mobile: true, wide: true })).sideOwner, false);
  // A tablet's narrow pane: the pal on the edge, no second copy at the end; Done beside it.
  assert.deepEqual(deskPlace(f({ state: "thinking", status: "Thinking" })), { onBand: true, sideOwner: false, status: "", band: true });
  assert.equal(deskPlace(f({ state: "done", status: "Done" })).status, "Done");
  // A wide pane at the end while it works: no band.
  assert.deepEqual(deskPlace(f({ state: "tool", wide: true })), { onBand: false, sideOwner: true, status: "", band: false });
});

test("deskPlace: what stopped, said once (Stuck, a failed turn's notice) or always (a failure with no turn to say it)", () => {
  const PANES = { phone: { mobile: true, wide: false }, narrow: { mobile: false, wide: false }, wide: { mobile: false, wide: true } };
  for (const [pane, at] of Object.entries(PANES)) {
    const f = (o) => deskPlace({ state: "error", perched: false, composer: true, ...at, ...o });
    for (const words of ["Stuck", "Ran the migration failed"]) {
      // The thread's end says it (the live end's Stuck line, the last turn's .tfail): never a second copy at the end.
      const end = f({ status: words, errorAtEnd: true, away: false });
      assert.equal(end.status, "", `${pane}: ${words} at the end: said once, by the thread: ${J(end)}`);
      if (pane === "phone") assert.deepEqual(end, { onBand: false, sideOwner: false, status: "", band: false }, `${pane}: no band at all`);
      if (pane === "narrow") assert.deepEqual([end.onBand, end.band], [true, true], `${pane}: the pal still on the edge, saying nothing: ${J(end)}`);
      if (pane === "wide") assert.deepEqual([end.sideOwner, end.band], [true, false], `${pane}: the pal beside the composer, no band: ${J(end)}`);
      // Scrolled up, the end is out of sight: the band says it, with Jump to latest.
      const up = f({ status: words, errorAtEnd: true, away: true });
      assert.deepEqual([up.status, up.band], [words, true], `${pane}: ${words} scrolled up: ${J(up)}`);
      if (pane === "phone") assert.deepEqual([up.onBand, up.sideOwner], [false, false], `${pane}: no pal`);
    }
    // No turn says it: always on the band, at the end too.
    for (const away of BOOLS) {
      const lone = f({ status: "Second Laptop is offline", errorAtEnd: false, away });
      assert.deepEqual([lone.status, lone.band], ["Second Laptop is offline", true], `${pane}: a turn-less failure, away ${away}: ${J(lone)}`);
      if (pane === "phone") assert.deepEqual([lone.onBand, lone.sideOwner], [false, false], `${pane}: no pal`);
    }
  }
});

test("threadErrorAtEnd: the thread's end says what stopped (its Stuck line, the last turn's failure notice), or not", () => {
  const failed = { kind: "ag", live: false, how: "failed", error: "  Second Laptop is offline \n" };
  const row = (reason) => ({ id: "thr_1", last_turn: reason === undefined ? undefined : { reason } });
  const f = (o) => threadErrorAtEnd({ stuck: false, ahead: 0, last: failed, row: row(undefined), ...o });
  // The live end's Stuck line says it, whatever else.
  assert.equal(f({ stuck: true, ahead: 2, last: undefined, row: null }), true, "stuck, with sends ahead and no turn");
  assert.equal(f({ stuck: true, last: { kind: "ag", live: true, how: null, error: null } }), true, "stuck while live");
  // A message of the reader's drawn after the failed turn: the notice is no longer the end.
  assert.equal(f({ ahead: 1 }), false, "a send ahead");
  assert.equal(f({ ahead: 3, row: row("Second Laptop is offline") }), false, "sends ahead, the same words");
  // No failed agent turn at the end: nothing there says it.
  assert.equal(f({ last: undefined }), false, "no turns");
  assert.equal(f({ last: null }), false, "no last turn");
  assert.equal(f({ last: { kind: "me", text: "hi" } }), false, "the reader's message last");
  assert.equal(f({ last: { kind: "sys", live: false, how: "failed", error: "x" } }), false, "not an agent's turn");
  assert.equal(f({ last: { ...failed, live: true } }), false, "a turn still live (a failure said mid-turn is not its end)");
  for (const how of [null, "", "completed", "done", "stopped", "cancelled", "interrupted"]) assert.equal(f({ last: { ...failed, how } }), false, `a turn that ended ${J(how)}`);
  // A failed agent turn last: its notice says it, unless the row says a newer refusal in other words.
  assert.equal(f({ row: row(undefined) }), true, "no last_turn on the row");
  assert.equal(f({ row: null }), true, "no row");
  assert.equal(f({ row: { id: "thr_1", last_turn: null } }), true, "last_turn null");
  assert.equal(f({ row: { id: "thr_1", last_turn: "failed" } }), true, "last_turn not a record");
  assert.equal(f({ row: row("") }), true, "an empty reason");
  assert.equal(f({ row: row("   ") }), true, "a blank reason");
  assert.equal(f({ row: row("Second Laptop is offline") }), true, "the same words as the turn's error, trimmed");
  assert.equal(f({ row: row("\tSecond Laptop is offline  ") }), true, "the same words, spaced differently at the ends");
  assert.equal(f({ row: row("Claude Code's sign-in `work` is switched off") }), false, "a newer refusal in other words: only the Desk says it");
  assert.equal(f({ row: row("second laptop is offline") }), false, "words that differ in case are other words");
  // A failed turn with no error of its own: only a blank reason matches it.
  assert.equal(f({ last: { ...failed, error: null }, row: row(undefined) }), true, "no error, no reason");
  assert.equal(f({ last: { ...failed, error: null }, row: row("Stopped") }), false, "no error, a reason");
  assert.equal(f({ last: { ...failed, error: "" }, row: row("") }), true, "an empty error, an empty reason");
  // A reason that is not text is read as `str` reads it, as Thread did.
  assert.equal(f({ last: { ...failed, error: "42" }, row: row(42) }), true, "a number read as its text");
  assert.equal(f({ row: row(42) }), false, "a number unlike the error");
});

test("threadErrorAtEnd tells a failed turn as turnFailure does", async () => {
  const { turnFailure } = await load("thread/blocks", SYNC_FRAMES);
  for (const live of BOOLS)
    for (const how of [null, "", "failed", "completed", "stopped"])
      for (const error of [null, "", "boom", '{"error":{"message":"rate limited"}}']) {
        const last = { kind: "ag", live, how, error, blocks: [] };
        assert.equal(threadErrorAtEnd({ stuck: false, ahead: 0, last, row: null }), !!turnFailure(last), J(last));
      }
});

// The hub's words when a turn stopped as Antigravity's account could not be leased from pill-router
// (`runner/dispatch.rs` around `grant_broker.rs`'s, the TLS ones `pill_router::tls_refused`'s).
const ROUTER_AT = "https://pill-router.tail:8443";
const leaseFailed = (cause, asked = " (asked 3 times over 6s)") => `Antigravity's account could not be leased: ${cause}${asked}`;
const TRUST = "pill-router's certificate isn't trusted. Add its CA to the system certificates on the hub's machine and restart the hub, or use http:// on a private network.";
const LEASE_FAILURES = [
  [leaseFailed(`pill-router at ${ROUTER_AT}: pill-router's TLS certificate was not trusted (UnknownIssuer): add its CA to the system certificates on the hub's machine and restart the hub, or use http:// on a private network`), TRUST],
  [leaseFailed(`pill-router at ${ROUTER_AT}: pill-router's TLS certificate does not match this address (NotValidForName): use a certificate whose subjectAltName lists this host or IP`), "pill-router's certificate isn't for this address. Use one whose subjectAltName lists this host or IP."],
  [leaseFailed(`pill-router at ${ROUTER_AT}: pill-router's TLS certificate is a CA certificate, not a server certificate (CaUsedAsEndEntity): serve a leaf certificate (CA:FALSE) signed by that CA`), "pill-router shows a CA certificate as its own. Serve a server certificate signed by that CA."],
  [leaseFailed(`pill-router at ${ROUTER_AT}: pill-router's TLS certificate is expired or not yet valid: renew the certificate on pill-router`), "pill-router's certificate has expired or isn't valid yet. Renew it on pill-router."],
  [leaseFailed(`pill-router at ${ROUTER_AT}: pill-router's TLS handshake failed: invalid peer certificate: BadSignature`, ""), "pill-router's TLS handshake failed. Check its certificate, or use http:// on a private network."],
  [leaseFailed(`pill-router at ${ROUTER_AT} cannot be reached: client error (Connect)`), "Nothing answered at pill-router's address"],
  [leaseFailed(`pill-router at ${ROUTER_AT} did not answer within 30 s`), "pill-router didn't answer in time"],
  // A long address: the record keeps the first 300 characters of a cause, the tries cut off with the rest.
  [leaseFailed(`pill-router at https://${"a-long-name.".repeat(8)}pill-router.tail:8443: pill-router's TLS certificate was not trusted (UnknownIssuer): add its CA to the system certificates on the hub's machine and restart the hub, or use http:// on a private network`).slice(0, 300), TRUST],
];

test("deskStatus: a lease pill-router could not be asked for is said in its plain words, never Stopped (real refusals)", async () => {
  // The real modules: the file's own load stands a stub in for `../shell/refusals`.
  const [real, { plainWords }] = await loadMany(["thread/deskState", "shell/refusals"]);
  const failed = (reason) => ({ last_turn: { how: "failed", reason } });
  for (const [reason, words] of LEASE_FAILURES) {
    // As the hub says it, the band would read nothing of it: an address, and more than 240 characters for some.
    assert.equal(plainWords(reason, ""), "", reason);
    assert.equal(real.deskStatus("error", undefined, failed(reason)), words, reason);
    assert.doesNotMatch(words, /pill-router\.tail|https:\/\/[a-z]|asked \d/, reason);
  }
  // The cause alone, with the address before it and no lease around it, as the broker's own error reads.
  assert.equal(real.deskStatus("error", undefined, failed(`pill-router at ${ROUTER_AT} did not answer within 30 s`)), "pill-router didn't answer in time");
  // A cause it doesn't know: pill-router's own words where plain, the address and the tries off.
  assert.equal(real.deskStatus("error", undefined, failed(leaseFailed(`pill-router at ${ROUTER_AT}: the lease went somewhere new`))), "The lease went somewhere new");
  assert.equal(real.deskStatus("error", undefined, failed(leaseFailed(`pill-router at ${ROUTER_AT}: account.lease \`x_y\` {json}`))), "Stopped");
  // Any other reason is read as before, a lease pill-router itself refused among them.
  const refused = leaseFailed("pill-router has no Antigravity account with room now (429 rate limit)");
  assert.equal(real.deskStatus("error", undefined, failed(refused)), plainWords(refused, ""));
  assert.equal(real.deskStatus("error", undefined, failed("Second Laptop is offline.")), "Second Laptop is offline");
  assert.equal(real.deskStatus("error", undefined, failed("The model timed out")), "Stopped");
});

test("restsIn: only a narrow tablet or desktop pane at rest with a composer", () => {
  for (const state of STATES)
    for (const wide of BOOLS)
      for (const mobile of BOOLS)
        for (const composer of BOOLS) assert.equal(restsIn({ state, wide, mobile, composer }), !mobile && !wide && state === "rest" && composer, J({ state, wide, mobile, composer }));
});

test("isMobileViewport: a phone by its width or by its screen's short side, never by a keyboard-shrunk window", () => {
  const m = (phone, coarse, screenW, screenH) => isMobileViewport({ phone, coarse, screenW, screenH });
  // Upright: the app's phone width, whatever else.
  assert.equal(m(true, true, 390, 844), true, "a phone upright");
  assert.equal(m(true, false, 0, 0), true, "a narrow window is the phone layout, finger or not");
  // On its side: a finger on a phone's screen.
  assert.equal(m(false, true, 844, 390), true, "a phone on its side, 844x390");
  assert.equal(m(false, true, 932, 430), true, "a large phone on its side, 932x430");
  assert.equal(m(false, true, 600, 1000), true, "a short side of 600 is a phone's");
  // Tablets: their screen does not change when the keyboard shrinks the window.
  assert.equal(m(false, true, 1280, 800), false, "an Android tablet on its side, keyboard up");
  assert.equal(m(false, true, 1133, 744), false, "an iPad mini on its side");
  assert.equal(m(false, true, 834, 1112), false, "an iPad upright");
  assert.equal(m(false, true, 673, 841), false, "an unfolded foldable");
  // A mouse: a short desktop window stays a desktop.
  assert.equal(m(false, false, 1440, 400), false, "a desktop's short window");
  assert.equal(m(false, false, 390, 844), false, "no finger, not the phone width");
  // No screen to read (a server render, Node): not a phone.
  assert.equal(m(false, true, 0, 0), false, "no screen");
});

/**
 * Every rule's whole selector naming the band laid over (`.desk-band.over`) that holds a :has(): read from the end of the
 * rule before it, or from the `{` it is the first rule in (an at-rule written on one line).
 */
const hasOver = (css) => [...css.matchAll(/(?:^|[{}])([^{}]*\.desk-band\.over[^{]*)\{/gm)].map((m) => m[1].trim()).filter((sel) => /:has\(/.test(sel));

test("Desk and Thread are wired to the rules", () => {
  // The behaviour is held by the pure rules above and the app below; this only checks the wiring is there.
  const src = readFileSync(resolve(SRC, "thread/Desk.tsx"), "utf8");
  for (const name of ["deskBandStatus", "deskPlace", "restsIn", "isMobileViewport", "threadErrorAtEnd"]) assert.match(src, new RegExp(`export \\{[^}]*\\b${name}\\b[^}]*\\} from "\\./deskState"`), `Desk re-exports ${name}`);
  assert.match(src, /deskPlace\(/, "Desk places the owner by deskPlace");
  assert.match(src, /export \{[^}]*\bdeskOver\b[^}]*\} from "\.\/deskState"/, "Desk re-exports deskOver");
  assert.match(src, /const over = \(\) => !props\.terminal && deskOver\(facts\(\)\)/, "the band laid over by deskOver, never over an open Terminal");
  assert.match(src, /<Show when=\{status\(\)\}>/, "no empty status line in the DOM");
  const th = readFileSync(resolve(SRC, "thread/Thread.tsx"), "utf8");
  assert.match(th, /isMobileViewport\(/, "Thread tells a phone by isMobileViewport");
  assert.match(th, /restsIn\(/, "the composer's resting pal by restsIn");
  assert.match(th, /mobile=\{mobile\(\)\}/);
  assert.match(th, /errorAtEnd=\{errorAtEnd\(\)\}/);
  assert.match(th, /terminal=\{termOpen\(\)\}/, "the Desk told of an open Terminal");
  assert.match(th, /pals=\{!crafted\(\)\}/, "the Desk told whether pals are drawn");
  assert.match(th, /deskCovers\(\{[^\n]*\bpals: !crafted\(\) \}\)/, "and the thread's scroll padding by the same");
  assert.match(th, /"msgs-over-up": [^\n]*&& !mobile\(\) && !crafted\(\) \}/, "the taller padding only for a pal's taller band");
  assert.match(th, /deskCovers\(\{/, "the thread's scroll padding by deskCovers");
  assert.match(th, /const deskOverFoot = createMemo\(deskOverAt\);/, "worked out once an update, however often the thread's class reads it");
  // Made after everything it reads (a memo is worked out as it is made): after the window's `detached`, the last of them.
  assert.ok(th.indexOf("const deskOverFoot = createMemo") > th.indexOf("const detached = createMemo"), "the memo made after what it reads");
  assert.match(th, /"msgs-over": deskOverFoot\(\)/, "the thread's scroll keeps clear of the band laid over its foot");
  const css = readFileSync(resolve(SRC, "design/thread-unified.css"), "utf8");
  assert.match(css, /\.msgs\.msgs-over\{scroll-padding-bottom:44px\}/, "a scroll padding as tall as the band");
  assert.match(css, /\.msgs\.msgs-over\.msgs-over-up\{scroll-padding-bottom:50px\}/, "and as tall as the band with an ask in it");
  assert.deepEqual(hasOver(css), [], "no :has() in any rule for the band laid over");
  // The guard reads whole selectors: a :has() before the band's own class (a pane told apart by what it holds) is said.
  assert.equal(hasOver(".th:not(:has(>.term))>.desk>.desk-band.over{bottom:100%}").length, 1, "a :has() earlier in the selector is said");
  assert.equal(hasOver("a{color:red}.th>.desk:has(.desk-st)>.desk-band.over,.x{top:0}").length, 1, "in a selector list after another rule");
  assert.equal(hasOver("@media (pointer:coarse){.th:has(>.term)>.desk>.desk-band.over{bottom:100%}}").length, 1, "first in a one-line @media");
  assert.deepEqual(hasOver("@media (pointer:coarse){.th:has(>.term)>.cmp{padding:0}.th>.desk>.desk-band.over{bottom:0}}"), [], "a :has() in the rule before it, in one too");
  assert.deepEqual(hasOver(".th:has(>.term)>.cmp{padding:0}.th>.desk>.desk-band.over{bottom:0}"), [], "a :has() in another rule is not this one's");
  assert.match(th, /threadErrorAtEnd\(\{/, "the thread's end told by threadErrorAtEnd");
  // Jump to latest: the reader's flick just before no longer counts, and the band is gone before the end is read.
  const jump = th.match(/\n( *)onJump=\{\(\) => \{([\s\S]*?)\n\1\}\}/)?.[2] ?? "";
  assert.ok(jump, "Thread.tsx gives the Desk an onJump={() => {…}}");
  assert.match(jump, /^\s*follow\.intent = -Infinity;/m, "onJump drops the reader's last flick");
  assert.match(jump, /^\s*setAway\(false\);[\s\S]*^\s*flush\(\);[\s\S]*^\s*glideToEnd\(\{/m, "onJump flushes the band away before reading the end");
  assert.doesNotMatch(th, /max-height: 500px/, "never the window's height: the keyboard shrinks it");
});

// ---- In the app ----

/** What asks the stand-in node for a turn played piece by piece and held open (demo/seed.mjs `LIVE_ASK`). */
const LIVE_ASK = "show me live work";
const MSGS = `document.querySelector('.th .msgs')`;
const GAP = `(${MSGS}.scrollHeight - ${MSGS}.scrollTop - ${MSGS}.clientHeight)`;
const frames = `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`;
/** The Desk and the composer as the reader sees them. */
const DESK = `(() => {
  const d = document.querySelector('.th .desk');
  const st = d?.querySelector('.desk-band .desk-st');
  const dn = d?.querySelector('.desk-band .desk-dn')?.getBoundingClientRect();
  return {
    state: d?.dataset.desk ?? null,
    wide: d ? d.hasAttribute('data-wide') : null,
    band: !!d?.querySelector('.desk-band'),
    own: !!d?.querySelector('.desk-band .desk-own'),
    side: !!d?.querySelector('.desk-side'),
    st: st ? st.textContent : null,
    dn: dn ? { w: Math.round(dn.width), h: Math.round(dn.height) } : null,
    restIn: !!document.querySelector('.th form.comp.desk-in'),
    rest: !!document.querySelector('.th form.comp .desk-rest'),
    // The live end's one sentence: Live's, or, while a subagent or a background call holds the turn (U2-A
    // \`liveEndSays\`/\`trayWaitsOn\`), the background group's waiting line, which Live gives way to.
    live: (document.querySelector('.th .live')?.textContent ?? '').trim() || (document.querySelector('.th .th-foot .tray[data-waiting] .tray-h')?.textContent ?? '').trim(),
    coarse: matchMedia('(pointer: coarse)').matches,
    gap: Math.round(${GAP}),
  };
})()`;
/** The band as laid out (over the thread's foot or in its row), the thread's scroll padding, and the mini pill. */
const OVER = `(() => {
  const s = ${MSGS}, b = document.querySelector('.th .desk-band');
  const dn = document.querySelector('.th .desk-dn')?.getBoundingClientRect();
  const m = document.querySelector('.map')?.getBoundingClientRect();
  const box = (r) => r && { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom) };
  return {
    band: !!b,
    over: !!b?.classList.contains('over'),
    pos: b ? getComputedStyle(b).position : null,
    bandH: b ? Math.round(b.getBoundingClientRect().height) : null,
    spb: getComputedStyle(s).scrollPaddingBottom,
    dn: box(dn),
    map: box(m),
    covers: !!(dn && m && m.left < dn.right && m.right > dn.left && m.top < dn.bottom && m.bottom > dn.top),
    gap: Math.round(${GAP}),
  };
})()`;
const working = (s) => LIVE.has(s.state);

/**
 * From now on, every moment the Desk drew a status line while its turn was live and the reader held at the end (the
 * duplicate the owner saw), and every pal drawn at the composer (`.desk-own`, `.desk-side`, `.desk-rest`). Kept on
 * `window.__dup`, `window.__pals`; the Desk's states seen on `window.__states`.
 */
const WATCH = `(() => {
  window.__dupObs?.disconnect();
  const dup = (window.__dup = []);
  const pals = (window.__pals = []);
  const states = (window.__states = []);
  const note = () => {
    const d = document.querySelector('.th .desk');
    if (!d) return;
    const s = d.dataset.desk;
    if (s && !states.includes(s)) states.push(s);
    const st = d.querySelector('.desk-band .desk-st');
    if (st && ['waiting', 'thinking', 'tool'].includes(s) && !d.querySelector('.desk-dn')) dup.push({ state: s, text: st.textContent });
    for (const sel of ['.th .desk .desk-own', '.th .desk .desk-side', '.th form.comp .desk-rest']) if (document.querySelector(sel) && !pals.some((p) => p.sel === sel)) pals.push({ sel, state: s });
  };
  window.__dupObs = new MutationObserver(note);
  window.__dupObs.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-desk', 'class'] });
  note();
  return true;
})()`;

/** The stand-in's replies to a plain message come in (demo/seed.mjs `reply`), read from the thread's pieces. */
const replies = (id) => `(__pill.the().thread(${J(id)})?.pieces ?? []).filter((p) => p.entry?.kind === 'text' && String(p.entry?.text ?? '').startsWith('Done. The gateway')).length`;
/**
 * From now until read (`window.__jump`), every scroll of the thread and every change of the Desk's band: how far from
 * the end, whether Jump to latest shows, what the band says. Read when the end is not held after Jump to latest.
 */
const JUMP_LOG = `(() => {
  const s = ${MSGS};
  const log = (window.__jump = []);
  const t0 = performance.now();
  const note = (why) => log.push({ why, t: Math.round(performance.now() - t0), top: Math.round(s.scrollTop), h: s.scrollHeight, c: s.clientHeight, gap: Math.round(${GAP}), dn: !!document.querySelector('.th .desk-dn'), st: document.querySelector('.th .desk-st')?.textContent ?? null });
  s.addEventListener('scroll', () => note('scroll'));
  new MutationObserver(() => note('desk')).observe(document.querySelector('.th .desk'), { childList: true, subtree: true });
  new ResizeObserver(() => note('resize')).observe(s);
  note('start');
  return true;
})()`;
const turnOver = (id) => `(() => { const r = __pill.the().row('thread', ${J(id)}); return !!r && !r.turn && r.state !== 'running'; })()`;

async function send(app, thread, text) {
  const sent = await app.run(`__pill.the().send("thread.send", { thread: ${J(thread)}, text: ${J(text)} }).answer`);
  assert.equal(sent.ok, true, J(sent));
}

/** A wheel turned over the thread, as a reader scrolls up; a pane that took no wheel is scrolled up by script. */
async function scrollUp(app) {
  const at = await app.run(`(() => { const r = ${MSGS}.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 3) }; })()`);
  for (let i = 0; i < 6; i++) {
    await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: at.x, y: at.y, deltaX: 0, deltaY: -600 });
    await sleep(60);
  }
  await app.until(`!!document.querySelector('.th .desk-dn')`, 5_000).catch(async () => {
    await app.run(`(${MSGS}.scrollTop = 0, ${MSGS}.dispatchEvent(new Event('scroll')), true)`);
    await app.until(`!!document.querySelector('.th .desk-dn')`, 5_000);
  });
  await app.run(frames);
}

/**
 * A flick up over the thread and, at once, Jump to latest: the reader's own input is still fresh (Thread's `own()`,
 * 1.2s) when the band goes and the thread grows into its room. How long after the last wheel the tap came, in ms.
 */
async function flickThenJump(app) {
  // Counted on the thread as they land: every wheel (and its scroll) a flick turns, so none is still in flight at the tap.
  await app.run(`(() => { const s = ${MSGS}; if (!s.__flickSeen) { s.__flickSeen = true; for (const e of ['wheel', 'touchmove']) s.addEventListener(e, () => (window.__flickAt = performance.now()), { passive: true }); s.addEventListener('wheel', () => window.__flickWheels++, { passive: true }); s.addEventListener('scroll', () => window.__flickScrolls++, { passive: true }); } window.__flickAt = -Infinity; window.__flickWheels = 0; window.__flickScrolls = 0; return true; })()`);
  const at = await app.run(`(() => { const r = ${MSGS}.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 3) }; })()`);
  const shown = `!!document.querySelector('.th .desk-dn')`;
  // One wheel at a time, each landed and its scroll drawn before the next, and none once Jump to latest shows: a wheel
  // still in flight at the tap would land after it and let go of the end (a phone on its side, #50454).
  let wheels = true;
  for (let i = 0; i < 3; i++) {
    const before = await app.run(`({ wheels: window.__flickWheels, scrolls: window.__flickScrolls })`);
    await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: at.x, y: at.y, deltaX: 0, deltaY: -600 });
    const turned = `window.__flickWheels > ${before.wheels}`;
    // Only the first wheel tells a finger's screen that takes none (the drawn finger below). Once one has landed the
    // screen takes wheels, so a later one is late (a stalled renderer), never lost: waited for, never left in flight.
    const landed = await app.until(turned, 400).then(() => true, () => false);
    if (!landed && i === 0) {
      wheels = false;
      break;
    }
    if (!landed) await app.until(turned, 5_000).catch(() => assert.fail(`wheel ${i + 1} of the flick never landed (wheels: ${before.wheels})`));
    await app.until(`window.__flickScrolls > ${before.scrolls}`, 400).catch(() => {});
    await app.run(frames);
    if (await app.run(shown)) break;
  }
  // A screen that took no wheel goes straight to the finger: nothing turned, so nothing to wait 600ms for.
  const shownByWheel = wheels && (await app.until(shown, 600).then(() => true, () => false));
  if (!shownByWheel) {
    // A finger drawn down the thread, which scrolls it up.
    const touch = (type, y) => app.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: at.x, y }] });
    await touch("touchStart", at.y);
    for (let d = 40; d <= 320; d += 40) await touch("touchMove", at.y + d);
    await touch("touchEnd", at.y + 320);
    await app.run(frames);
    await app.until(shown, 1_000);
    // The finger's fling coasted out before the tap: no scroll across a pair of frames. A fling still coasting at the
    // tap scrolls after onJump with no input of the reader's and lets go of the end. Bounded at 800ms after the last
    // touch, well inside the reader's own 1.2s (Thread's `own()`).
    const settle = await app.run(`(async () => { const t0 = performance.now(); const end = window.__flickAt + 800; let n = window.__flickScrolls; for (;;) { await ${frames}; const still = window.__flickScrolls === n; if (still || performance.now() > end) return { settled: still, ms: Math.round(performance.now() - t0), scrolls: window.__flickScrolls }; n = window.__flickScrolls; } })()`);
    console.log(`measured: the finger's fling before the tap: ${J(settle)}`);
  }
  // Watched from the moment before the tap (`window.__jump`), in the same task as the tap.
  return app.run(`(() => { ${JUMP_LOG}; const since = performance.now() - window.__flickAt; document.querySelector('.th .desk-dn').click(); return Math.round(since); })()`);
}

/**
 * One size: `kind` is "phone" (no pal at the composer, ever), "narrow" (a tablet: the pal on the edge, in the composer
 * at rest) or "wide" (the pal beside the composer). `finger`: touch emulated, so `(pointer: coarse)` holds.
 */
async function deskAt(t, { width, height, kind, finger }) {
  const app = await onHub(PALS, () => openApp({ width, height, signal: t.signal }));
  const where = `${width}x${height}${finger ? " finger" : ""}`;
  const phone = kind === "phone";
  try {
    if (finger) {
      // The screen as the device's: window.screen is what tells a phone on its side (isMobileViewport).
      await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: phone, screenWidth: width, screenHeight: height });
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.until(`screen.width === ${width} && screen.height === ${height}`, 5_000);
      await app.until(`matchMedia('(pointer: coarse)').matches`, 5_000);
    }
    const made = await app.run(`__pill.the().send("thread.create", { project: null, title: ${J(`Desk ${where}`)}, harness: "claude-code" }).answer`);
    assert.equal(made.ok, true, J(made));
    const thread = made.output.row.id;
    await app.until(`!!__pill.the().row('thread', ${J(thread)})`);
    await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)} } })`);
    await app.until(`!!document.querySelector('#th-title')`, 15_000);

    step(`${where}: earlier turns, so the thread has somewhere to scroll up to`);
    for (let i = 1; i <= 3; i++) {
      await send(app, thread, `Check the gateway logs, pass ${i}`);
      // Counted from the thread's pieces, never its drawn turns: only the turns near the screen are drawn.
      await app.until(`${replies(thread)} >= ${i} && ${turnOver(thread)} && !!document.querySelector('.th .desk')`, 60_000);
      await sleep(300);
    }

    step(`${where}: at rest after a turn`);
    await app.until(`document.querySelector('.th .desk')?.dataset.desk === 'rest'`, 20_000);
    if (kind === "narrow") await app.until(`!!document.querySelector('.th form.comp.desk-in .desk-rest')`, 5_000).catch(() => {});
    else await sleep(1_500);
    const rest = await app.run(DESK);
    console.log(`measured: ${where} at rest: ${J(rest)}`);
    if (phone) assert.deepEqual([rest.band, rest.own, rest.side, rest.restIn, rest.rest], [false, false, false, false, false], `${where}: a phone at rest: no pal at or in the composer, no band: ${J(rest)}`);
    if (kind === "narrow") assert.deepEqual([rest.restIn, rest.rest], [true, true], `${where}: a tablet at rest: the pal steps into the composer: ${J(rest)}`);
    if (kind === "wide") assert.deepEqual([rest.side, rest.restIn], [true, false], `${where}: a wide pane at rest: the pal beside the composer: ${J(rest)}`);

    step(`${where}: a turn that thinks and runs tools, held open`);
    await app.run(WATCH);
    await send(app, thread, LIVE_ASK);
    // The held part of the turn: its subagent runs for the whole hold (demo/seed.mjs `liveWork`), so the group's waiting
    // line stands as the live end from here to the turn's end, never the short-lived lines before it.
    await app.until(`(() => { const s = (${DESK}); return s.state === 'tool' && !!document.querySelector('.th .th-foot .tray[data-waiting] .tray-h') && s.live.length > 0; })()`, 30_000);
    await app.run(frames);
    if ((await app.run(`${GAP}`)) > 1 && (await app.run(`!!document.querySelector('.th .desk-dn')`))) await app.run(`document.querySelector('.th .desk-dn').click()`);
    await app.until(`${GAP} <= 1 && !document.querySelector('.th .desk-dn')`, 5_000);
    await sleep(800);
    const atEnd = await app.run(DESK);
    console.log(`measured: ${where} at the end, working: ${J(atEnd)}`);
    assert.ok(working(atEnd), `${where}: the turn is live: ${J(atEnd)}`);
    assert.ok(atEnd.live.length > 0, `${where}: the thread's live end says what runs: ${J(atEnd)}`);
    assert.equal(atEnd.st, null, `${where}: no second copy of the live end on the band: ${J(atEnd)}`);
    if (phone) {
      assert.deepEqual([atEnd.band, atEnd.own, atEnd.side, atEnd.restIn], [false, false, false, false], `${where}: a phone at the end: no band, no pal: ${J(atEnd)}`);
    } else if (kind === "narrow") {
      assert.equal(atEnd.wide, false, `${where}: a narrow pane: ${J(atEnd)}`);
      assert.equal(atEnd.own, true, `${where}: a tablet: the pal still stands on the composer's edge: ${J(atEnd)}`);
    } else {
      assert.equal(atEnd.wide, true, `${where}: a wide pane: ${J(atEnd)}`);
      assert.deepEqual([atEnd.side, atEnd.band], [true, false], `${where}: a wide pane at the end: the pal beside the composer, no band: ${J(atEnd)}`);
    }

    step(`${where}: a flick up, then Jump to latest at once (within the reader's own 1.2s): the end holds, the band does not come back`);
    const bandAtEnd = atEnd.band;
    const since = await flickThenJump(app);
    assert.ok(since < 1_000, `${where}: Jump to latest tapped while the flick is still the reader's own: ${since}ms after it`);
    await app.run(frames);
    await app.run(frames);
    await sleep(400);
    const quick = await app.run(DESK);
    const quickLog = await app.run(`window.__jump`);
    console.log(`measured: ${where} Jump to latest ${since}ms after a flick: ${J(quick)}`);
    console.log(`measured: ${where} after the quick Jump to latest: ${J(quickLog)}`);
    // Held at the end (within the one pixel the thread never writes for: Thread's `endNow`), Jump to latest gone and
    // never back at any scroll or change of the band since the tap, the band as it was at the end.
    assert.ok(quick.gap <= 1, `${where}: pinned at the end, not short by the band's height: ${J(quick)} ${J(quickLog)}`);
    assert.equal(quick.dn, null, `${where}: Jump to latest stays gone: ${J(quick)}`);
    assert.equal(quick.band, bandAtEnd, `${where}: the band as it is at the end: ${J(quick)} ${J(atEnd)}`);
    assert.equal(quickLog[0]?.dn, true, `${where}: Jump to latest was there to tap: ${J(quickLog)}`);
    // (A scroll short of the end is the thread let go of; a change of the band alone may come a frame before the end
    // catches up with a piece streamed in.)
    // The screen glides there (thread/follow.ts `glide`): down at each scroll, never back up (the end may move off below it
    // meanwhile, a piece streamed in), then at the end for good.
    const scrolls = quickLog.slice(1).filter((e) => e.why === "scroll");
    const there = scrolls.findIndex((e) => e.gap <= 1);
    const undone = scrolls.filter((e, i) => i > 0 && (there >= 0 && i > there ? e.gap > 1 : e.top < scrolls[i - 1].top - 1));
    assert.deepEqual([quickLog.slice(1).filter((e) => e.dn), undone], [[], []], `${where}: never let go of the end again after the tap: ${J(quickLog)}`);

    step(`${where}: scrolled up, the band says what runs, beside Jump to latest`);
    await scrollUp(app);
    // A reader reads a moment before going back: the wheel's own input is long done (Thread's `own()`, 1.2s).
    await sleep(1_500);
    const away = await app.run(DESK);
    console.log(`measured: ${where} scrolled up: ${J(away)}`);
    assert.ok(away.gap > 40, `${where}: scrolled away from the end: ${J(away)}`);
    assert.ok(away.dn, `${where}: Jump to latest: ${J(away)}`);
    assert.ok(working(away), `${where}: the turn was still live when scrolled up (the hold is long enough): ${J(away)}`);
    assert.ok(away.st && away.st.length > 0, `${where}: the band says what runs once the live end is out of sight: ${J(away)}`);
    if (phone) {
      assert.deepEqual([away.own, away.side], [false, false], `${where}: a phone scrolled up: still no pal: ${J(away)}`);
      assert.ok(away.dn.w >= 44 && away.dn.h >= 44, `${where}: Jump to latest a finger's size: ${J(away)}`);
    }
    // The band there only because the reader scrolled away is laid over the thread's foot (no 44px taken from the pane);
    // one the owner stands on at the end too (a narrow pane while it works) keeps its row. The thread's scroll keeps
    // clear of a band laid over it.
    const laid = await app.run(OVER);
    console.log(`measured: ${where} scrolled up while it works: ${J(laid)}`);
    assert.equal(laid.over, kind !== "narrow", `${where}: ${kind === "narrow" ? "a narrow pane's band, the owner on it, keeps its row" : "the band laid over the thread's foot"}: ${J(laid)}`);
    if (laid.over) assert.deepEqual([laid.pos, laid.spb], ["absolute", `${laid.bandH}px`], `${where}: laid over, and the scroll padded by its height: ${J(laid)}`);
    else assert.deepEqual([laid.pos, laid.spb], ["relative", "auto"], `${where}: in its row, no scroll padding: ${J(laid)}`);

    step(`${where}: Jump to latest goes back to the end and the band's words go with it`);
    await app.run(JUMP_LOG);
    await app.run(`document.querySelector('.th .desk-dn').click()`);
    await app.until(`${GAP} <= 1 && !document.querySelector('.th .desk-dn')`, 5_000);
    await app.run(frames);
    await sleep(800);
    const back = await app.run(DESK);
    const jumped = await app.run(`window.__jump`);
    console.log(`measured: ${where} back at the end: ${J(back)}`);
    console.log(`measured: ${where} after Jump to latest: ${J(jumped)}`);
    assert.ok(back.gap <= 1 && !back.dn, `${where}: Jump to latest holds the end: ${J(back)} ${J(jumped)}`);
    if (working(back)) {
      assert.equal(back.st, null, `${where}: back at the end: the band says nothing the live end says: ${J(back)}`);
      if (phone) assert.equal(back.band, false, `${where}: a phone back at the end: no band: ${J(back)}`);
    }

    step(`${where}: through the whole turn, never a duplicate at the end${phone ? ", never a pal at the composer" : ""}`);
    await app.until(turnOver(thread), 60_000);
    await sleep(1_500);
    const dup = await app.run(`window.__dup`);
    const pals = await app.run(`window.__pals`);
    const states = await app.run(`window.__states`);
    console.log(`measured: ${where} states seen: ${J(states)}; pals drawn: ${J(pals)}`);
    assert.deepEqual(dup, [], `${where}: the band never repeated the live end: ${J(dup)}`);
    assert.ok(states.includes("tool"), `${where}: ${J(states)}`);
    if (phone) assert.deepEqual(pals, [], `${where}: a phone: no pal at the composer at any point: ${J(pals)}`);
    const ended = await app.run(DESK);
    console.log(`measured: ${where} ended: ${J(ended)}`);
    if (phone) assert.deepEqual([ended.band, ended.own, ended.restIn, ended.rest], [false, false, false, false], `${where}: a phone after the turn: ${J(ended)}`);
    else if (ended.state === "done") assert.equal(ended.st, "Done", `${where}: Done shows beside the pal: ${J(ended)}`);
    step(`${where}: at rest, scrolled up: the band laid over the thread's foot, the keyboard's focus brought above it, the mini pill clear of Jump to latest`);
    // A thread of the world's in the mini pill, put in the bottom corner beside Jump to latest while the reader is at the
    // end (no band there at rest): the band then comes with the scroll up, and the pill is lifted clear of it.
    // At rest (Done gives way to it): Done is said at the end too, so its band keeps its row; at rest the band is there
    // only once the reader scrolls away.
    await app.until(`document.querySelector('.th .desk')?.dataset.desk === 'rest'`, 30_000);
    await sleep(500);
    const other = app.world.threads[0];
    await app.run(`(__pill.split.detach(${J(other)}, null), __pill.split.collapse(false), __pill.split.corner('bottom-end'), true)`);
    await app.until(`!!document.querySelector('.map')`, 10_000);
    await sleep(700);
    const pillAtEnd = await app.run(OVER);
    assert.equal(pillAtEnd.band, false, `${where}: at rest at the end, no band: ${J(pillAtEnd)}`);
    assert.equal(pillAtEnd.spb, "auto", `${where}: at the end, no scroll padding: ${J(pillAtEnd)}`);
    await scrollUp(app);
    await sleep(1_500);
    const rested = await app.run(OVER);
    console.log(`measured: ${where} at rest, scrolled up, the mini pill in the bottom corner: ${J(rested)}`);
    assert.ok(rested.dn && rested.map, `${where}: Jump to latest and the mini pill both drawn: ${J(rested)}`);
    assert.deepEqual([rested.over, rested.pos], [true, "absolute"], `${where}: at rest the band is there only because the reader scrolled away: laid over: ${J(rested)}`);
    // On a wide pane the button is alone in the gutter, over none of the thread: no padding for it.
    if (kind === "wide") assert.equal(rested.spb, "auto", `${where}: the button alone in the gutter, no scroll padding: ${J(rested)}`);
    else assert.equal(rested.spb, `${rested.bandH}px`, `${where}: the scroll padded by the band's height: ${J(rested)}`);
    assert.equal(rested.covers, false, `${where}: the mini pill never covers Jump to latest: ${J(rested)}`);
    // The keyboard's focus moved to a control under the band (two buttons put in the turn there, Tab from one to the next):
    // the thread scrolls it into view above the band, never leaves it under it (WCAG 2.2 SC 2.4.11). On a wide pane, whole
    // in the thread's pane and beside the button in the gutter.
    const put = await app.run(`(() => {
      const s = ${MSGS}, band = document.querySelector('.th .desk-band').getBoundingClientRect();
      // The turn drawn across the band, and in it the last of its parts that reaches under the band: the buttons go right
      // after it, so the second lands under the band (or below the screen), never above it.
      const turn = [...s.querySelectorAll(':scope > [data-k]')].find((t) => { const r = t.getBoundingClientRect(); return r.top < band.bottom && r.bottom > band.top; });
      if (!turn) return null;
      const parts = [...turn.querySelectorAll('p, li, pre, h1, h2, h3, h4, table, blockquote, div')].filter((e) => { const r = e.getBoundingClientRect(); return r.height > 0 && r.bottom > band.top && r.top < band.bottom; });
      const at = parts[parts.length - 1] ?? turn.lastElementChild;
      if (!at) return null;
      const make = (n) => Object.assign(document.createElement('button'), { type: 'button', textContent: 'probe ' + n, className: 't-probe t-probe-' + n });
      const a = make('a'), b = make('b');
      at.after(a, b);
      a.focus({ preventScroll: true });
      const r = b.getBoundingClientRect();
      return { under: r.bottom > band.top + 1, focus: document.activeElement === a };
    })()`);
    assert.ok(put, `${where}: a turn's words under the band to put the buttons in`);
    assert.deepEqual([put.under, put.focus], [true, true], `${where}: the second button starts under the band, the focus on the first: ${J(put)}`);
    await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
    await app.run(frames);
    await sleep(300);
    const tabbed = await app.run(`(() => {
      const b = document.querySelector('.th .t-probe-b'), band = document.querySelector('.th .desk-band');
      const r = b.getBoundingClientRect(), br = band?.getBoundingClientRect();
      return { focus: document.activeElement === b, right: Math.round(r.right), bottom: Math.round(r.bottom), foot: Math.round(${MSGS}.getBoundingClientRect().bottom), bandTop: br ? Math.round(br.top) : null, bandLeft: br ? Math.round(br.left) : null, over: !!band?.classList.contains('over') };
    })()`);
    console.log(`measured: ${where} Tab to a control under the band: ${J(tabbed)}`);
    assert.equal(tabbed.focus, true, `${where}: Tab moved the focus to the second button: ${J(tabbed)}`);
    assert.ok(tabbed.bandTop !== null && tabbed.over, `${where}: still scrolled away, the band laid over: ${J(tabbed)}`);
    if (kind === "wide") assert.ok(tabbed.bottom <= tabbed.foot + 1 && tabbed.right <= tabbed.bandLeft, `${where}: the focused control whole in the pane, clear of the button in the gutter: ${J(tabbed)}`);
    else assert.ok(tabbed.bottom <= tabbed.bandTop + 1, `${where}: the focused control brought into view above the band: ${J(tabbed)}`);
    await app.run(`(document.querySelectorAll('.th .t-probe').forEach((e) => e.remove()), __pill.split.dismiss(), true)`);
    await app.until(`!document.querySelector('.map')`, 5_000);
    if (process.env.PILL_SHOTS) await app.shot(`${process.env.PILL_SHOTS}/desk-${width}x${height}.png`);
  } finally {
    await app.close();
  }
}

test("a phone upright (390x844, a finger): no pal at the composer, the live end's words said once", async (t) => {
  await deskAt(t, { width: 390, height: 844, kind: "phone", finger: true });
});

test("a phone on its side (844x390, a finger): no pal at the composer, the live end's words said once", async (t) => {
  await deskAt(t, { width: 844, height: 390, kind: "phone", finger: true });
});

test("an iPad upright (834x1112): the pal on the composer's edge and in it at rest, the live end's words said once", async (t) => {
  await deskAt(t, { width: 834, height: 1112, kind: "narrow", finger: false });
});

test("a desktop (1920x1080): the pal beside the composer, the band only when scrolled away", async (t) => {
  await deskAt(t, { width: 1920, height: 1080, kind: "wide", finger: false });
});

// Beside the 768 column (#52462) a 1440 window with its sidebar out leaves the pane a gutter wide enough for the pal and
// its gaps again (Desk.tsx `onWide`): the pal stands beside the composer, as at Full HD.
test("a desktop (1440x900) with its sidebar out: the pal beside the composer, the band only when scrolled away", async (t) => {
  await deskAt(t, { width: 1440, height: 900, kind: "wide", finger: false });
});

// ---- Scrolled away, at rest: the mini pill, and the keyboard's focus ----

const DESKTOP = { name: "desktop", width: 1440, height: 900, finger: false, phone: false };
const TABLET = { name: "ipad-portrait", width: 834, height: 1194, finger: true, phone: false };
const PHONE = { name: "phone", width: 390, height: 844, finger: true, phone: true };

/** A thread of the app's own at one of these frames, a few turns told, at rest at its end. `long`: a long run of work first. */
async function threadFor(app, f, title, { long = false } = {}) {
  if (f.finger) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 2, mobile: f.phone, screenWidth: f.width, screenHeight: f.height });
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.until(`screen.width === ${f.width} && matchMedia('(pointer: coarse)').matches`, 5_000);
  }
  const made = await app.run(`__pill.the().send("thread.create", { project: null, title: ${J(title)}, harness: "claude-code" }).answer`);
  assert.equal(made.ok, true, J(made));
  const thread = made.output.row.id;
  await app.until(`!!__pill.the().row('thread', ${J(thread)})`);
  await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)} } })`);
  await app.until(`!!document.querySelector('#th-title')`, 15_000);
  if (long) {
    await send(app, thread, "show me a long run of work 210 tall");
    await app.until(`(__pill.the().thread(${J(thread)})?.pieces ?? []).filter((p) => p.entry?.kind === 'compaction').length >= 1 && ${turnOver(thread)}`, 60_000);
    await sleep(300);
  }
  for (let i = 1; i <= 3; i++) {
    await send(app, thread, `Check the gateway logs, pass ${i}`);
    await app.until(`${replies(thread)} >= ${i} && ${turnOver(thread)} && !!document.querySelector('.th .desk')`, 60_000);
    await sleep(300);
  }
  await app.until(`document.querySelector('.th .desk')?.dataset.desk === 'rest'`, 20_000);
  return thread;
}

test(`the open mini pill while the thread waits on its background group, scrolled away, phone (${PHONE.width}x${PHONE.height}): never over the group's line, Jump to latest or the composer (waves/reviews #55569 m1)`, async (t) => {
  const f = PHONE;
  const app = await onHub(PALS, () => openApp({ width: f.width, height: f.height, signal: t.signal }));
  try {
    const thread = await threadFor(app, f, "Mini pill over a background group");
    await app.run(`(__pill.split.detach(${J(app.world.threads[2])}, null), __pill.split.collapse(false), __pill.split.corner('bottom-end'), true)`);
    await app.until(`!!document.querySelector('.map')`, 10_000);
    // Held for 25s on its sub-agent (demo/seed.mjs `backgroundWait`): the group's line stands all through what follows.
    await send(app, thread, "show me a background wait");
    await app.until(`(document.querySelector('.th .th-foot .tray .tray-h .tray-n')?.textContent ?? '').trim() === 'Waiting on 2 in the background'`, 30_000);
    await scrollUp(app);
    await sleep(700);
    const g = await app.run(`(() => {
      const box = (sel) => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r && r.height ? { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom) } : null; };
      return { pill: box('.map'), group: box('.app.r27>.th>.th-foot'), dn: box('.th .desk-dn'), cmp: box('.app.r27>.th>.cmp') };
    })()`);
    console.log(`measured: the pill over a background group: ${J(g)}`);
    assert.ok(g.pill && g.group && g.dn && g.cmp, `the pill, the group's line, Jump to latest and the composer all drawn: ${J(g)}`);
    const meet = (a, c) => a.l < c.r && a.r > c.l && a.t < c.b && a.b > c.t;
    assert.deepEqual([meet(g.pill, g.group), meet(g.pill, g.dn), meet(g.pill, g.cmp)], [false, false, false], `clear of the group's line, Jump to latest and the composer: ${J(g)}`);
  } finally {
    await app.close();
  }
});

// ---- The keyboard's focus at the thread's end, under the band (WCAG 2.2 SC 2.4.11, waves/active #54679) ----

/** Where the keyboard's focus is, and whether it is seen: in its scroller's own box, and nothing drawn over its middle. */
const FOCUS = `(() => {
  const e = document.activeElement, s = ${MSGS}, b = document.querySelector('.th .desk-band.over')?.getBoundingClientRect();
  if (!e || e === document.body) return { in: false, what: 'nothing' };
  const r = e.getBoundingClientRect(), sr = s.getBoundingClientRect();
  const h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return {
    in: s.contains(e) && e !== s,
    last: !!e.closest('[data-k]') && e.closest('[data-k]') === [...s.querySelectorAll(':scope > [data-k]')].pop(),
    what: e.getAttribute('aria-label') || e.textContent.trim().slice(0, 40) || e.className,
    top: Math.round(r.top), bottom: Math.round(r.bottom), band: b ? [Math.round(b.top), Math.round(b.bottom)] : null,
    under: !!b && r.bottom > b.top + 1 && r.top < b.bottom - 1 && r.right > b.left + 1 && r.left < b.right - 1,
    seen: !!h && (h === e || e.contains(h) || h.contains(e) && s.contains(h)) && r.top >= sr.top - 1 && r.bottom <= sr.bottom + 1,
    gap: Math.round(${GAP}), dn: !!document.querySelector('.th .desk-dn'), y: Math.round(s.scrollTop),
  };
})()`;
const tab = async (app, back = false) => {
  const key = { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9, modifiers: back ? 8 : 0 };
  await app.send("Input.dispatchKeyEvent", { type: "keyDown", ...key });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
  await app.run(frames);
  await sleep(120);
};

for (const f of [DESKTOP, TABLET])
  test(`the keyboard's focus taken back into the thread from Jump to latest, ${f.name} (${f.width}x${f.height}): the last reply's buttons are seen, not under the band; a control higher up never takes the reader to the end`, async (t) => {
    const app = await onHub(PALS, () => openApp({ width: f.width, height: f.height, signal: t.signal }));
    const where = `${f.name} ${f.width}x${f.height}`;
    // A wide pane at rest: Jump to latest is alone in the gutter, over none of the thread, so nothing there is hidden.
    const gutter = f === DESKTOP;
    try {
      await threadFor(app, f, `Focus ${where}`, { long: true });
      await scrollUp(app);
      await sleep(1_500);
      const laid = await app.run(`({ wide: document.querySelector('.th .desk').hasAttribute('data-wide'), spb: getComputedStyle(${MSGS}).scrollPaddingBottom })`);
      assert.deepEqual(laid, { wide: gutter, spb: gutter ? "auto" : "44px" }, `${where}: the thread's scroll keeps clear of a band over its foot only: ${J(laid)}`);
      const far = await app.run(GAP);
      assert.ok(far > 600, `${where}: scrolled far up: ${far}`);

      step(`${where}: Tab from one control to the next far above the end`);
      const put = await app.run(`(() => {
        const s = ${MSGS}, sr = s.getBoundingClientRect(), band = document.querySelector('.th .desk-band.over').getBoundingClientRect();
        const e = [...s.querySelectorAll('button, a[href], summary, [tabindex="0"]')].find((e) => { const r = e.getBoundingClientRect(); return r.height > 0 && r.top >= sr.top && r.bottom < band.top; });
        e?.focus({ preventScroll: true });
        return !!e && document.activeElement === e;
      })()`);
      assert.ok(put, `${where}: a control on screen up there to start from`);
      for (let i = 0; i < 4; i++) {
        await tab(app);
        const at = await app.run(FOCUS);
        console.log(`measured: ${where} Tab ${i + 1}, far up: ${J(at)}`);
        if (!at.in) break;
        assert.ok(at.gap > 300 && at.dn, `${where}: never taken to the end: ${J(at)}`);
        assert.equal(at.under, false, `${where}: brought above the band: ${J(at)}`);
      }

      // Back down by the wheel to a few lines above the end: only the turns near the screen are drawn, and the last reply's
      // buttons are the thread's last controls once it is one of them.
      step(`${where}: Shift+Tab from Jump to latest, a few lines above the end`);
      const over = await app.run(`(() => { const r = ${MSGS}.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 3) }; })()`);
      for (let i = 0; i < 80; i++) {
        const gap = await app.run(GAP);
        if (gap <= 220) break;
        await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...over, deltaX: 0, deltaY: Math.min(400, gap - 160) });
        await app.run(frames);
        await sleep(60);
      }
      await sleep(1_500);
      const near = await app.run(`({ gap: Math.round(${GAP}), dn: !!document.querySelector('.th .desk-dn') })`);
      assert.ok(near.gap > 60 && near.gap <= 260 && near.dn, `${where}: a few lines above the end, still let go of: ${J(near)}`);
      await app.run(`(document.querySelector('.th .desk-dn').focus({ preventScroll: true }), true)`);
      const seen = [];
      for (let i = 0; i < 24 && seen.length < 4; i++) {
        await tab(app, true);
        const at = await app.run(FOCUS);
        assert.ok(at.in, `${where}: the focus goes into the thread and stays there: ${J(at)}`);
        seen.push(at);
        console.log(`measured: ${where} Shift+Tab ${i + 1}: ${J(at)}`);
        assert.deepEqual([at.under, at.seen], [false, true], `${where}: the focused control is seen, not under the band: ${J(at)}`);
      }
      const names = seen.filter((x) => x.last).map((x) => x.what);
      assert.ok(names.includes("Fork thread from here") && names.includes("Copy reply"), `${where}: the last reply's Fork and Copy each took the focus: ${J(seen)}`);
      if (gutter) assert.ok(seen.every((x) => x.dn), `${where}: nothing hidden, so the end is never taken back: ${J(seen)}`);
      else assert.ok(seen[0].gap <= 1 && !seen[0].dn, `${where}: held at the end, the band gone: ${J(seen[0])}`);

      // Let go of within a few pixels of the end (waves/reviews #55569 m2): the keyboard's focus on a control in plain
      // sight leaves the reader where they are; on one under the band it still takes the end back. With the button in the
      // gutter none is under it: the last control of all leaves them there too (waves/reviews #57217 m1).
      step(`${where}: let go of 5px from the end, the focus on a control in sight, then on ${gutter ? "the last one of all" : "one under the band"}`);
      const nudge = async () => {
        await app.run(`(document.activeElement?.blur(), true)`);
        await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...over, deltaX: 0, deltaY: -5 });
        await app.until(`!!document.querySelector('.th .desk-dn')`, 5_000);
        // Past the 1.2s a scroll up of the reader's is remembered.
        await sleep(1_500);
        const at = await app.run(`({ gap: Math.round(${GAP}), dn: !!document.querySelector('.th .desk-dn') })`);
        assert.ok(at.gap > 1 && at.gap <= 8 && at.dn, `${where}: a few pixels from the end, let go of: ${J(at)}`);
      };
      /** Puts the keyboard's focus on the first control in sight clear of the thread's last 44px, or the last one in them. */
      const focusOn = (hidden) => app.run(`(async () => {
        const s = ${MSGS}, sr = s.getBoundingClientRect(), foot = sr.bottom - 44;
        const all = [...s.querySelectorAll('button, a[href], summary, [tabindex="0"]')].filter((e) => e.getClientRects().length && !e.closest('[inert]'));
        const e = ${hidden} ? all.filter((e) => e.getBoundingClientRect().bottom > foot + 12).pop() : all.find((e) => { const r = e.getBoundingClientRect(); return r.top >= sr.top && r.bottom < foot - 8; });
        if (!e) return null;
        e.focus({ preventScroll: true });
        const shown = document.activeElement === e && e.matches(':focus-visible');
        await ${frames};
        await ${frames};
        return { what: e.getAttribute('aria-label') || e.textContent.trim().slice(0, 40), shown, gap: Math.round(${GAP}), dn: !!document.querySelector('.th .desk-dn') };
      })()`);
      await nudge();
      const plain = await focusOn(false);
      console.log(`measured: ${where} 5px from the end, a control in sight: ${J(plain)}`);
      assert.ok(plain?.shown, `${where}: the keyboard's focus on a control in sight: ${J(plain)}`);
      assert.ok(plain.gap > 1 && plain.dn, `${where}: the end is not taken back: ${J(plain)}`);
      const under = await focusOn(true);
      console.log(`measured: ${where} 5px from the end, a control in the thread's last 44px: ${J(under)}`);
      assert.ok(under?.shown, `${where}: the keyboard's focus on a control in the thread's last 44px: ${J(under)}`);
      if (gutter) assert.ok(under.gap > 1 && under.dn, `${where}: nothing covers it, the end is not taken back: ${J(under)}`);
      else assert.ok(under.gap <= 1 && !under.dn, `${where}: under the band: held at the end again, the band gone: ${J(under)}`);
    } finally {
      await app.close();
    }
  });

// ---- One reading rail (owner, waves/active #30693: "I think will be better if thinking was aligned with other actions") ----
//
// Scrolled up while a turn waits on its background group (demo/seed.mjs `backgroundWait`), after a long run of work
// (`longRun`: folded steps and two Compacted lines): the band's words ("Thinking", what runs, Done) start where the
// transcript's lines and the background group's line do, and the band, the group's hairline and the composer share
// both edges. A desktop, an iPad on its side (the owner's) and upright, and a phone. With PILL_SHOTS, each is shot in
// Dark (Ink) and Light (Paper): `rail-<frame>-<theme>.png`.

const RAIL_FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false, phone: false },
  { name: "ipad-landscape", width: 1376, height: 1032, finger: true, phone: false },
  { name: "ipad-portrait", width: 834, height: 1194, finger: true, phone: false },
  { name: "phone", width: 390, height: 844, finger: true, phone: true },
];

async function railAt(t, f) {
  const { RAIL, railFaults } = await import("./thread-rail.mjs");
  const { FOOT } = await import("./background-tray-foot.mjs");
  const app = await onHub(PALS, () => openApp({ width: f.width, height: f.height, signal: t.signal }));
  const where = `${f.name} ${f.width}x${f.height}${f.finger ? " finger" : ""}`;
  try {
    if (f.finger) {
      await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 2, mobile: f.phone, screenWidth: f.width, screenHeight: f.height });
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.until(`screen.width === ${f.width} && matchMedia('(pointer: coarse)').matches`, 5_000);
    }
    const made = await app.run(`__pill.the().send("thread.create", { project: null, title: ${J(`Rail ${where}`)}, harness: "claude-code" }).answer`);
    assert.equal(made.ok, true, J(made));
    const thread = made.output.row.id;
    await app.until(`!!__pill.the().row('thread', ${J(thread)})`);
    await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)} } })`);
    await app.until(`!!document.querySelector('#th-title')`, 15_000);

    step(`${where}: a long run of work (folded steps, Compacted), then a turn that waits on its background group`);
    // Two, so the thread is taller than any of these panes and has somewhere to scroll up to.
    for (const n of [120, 210]) {
      await send(app, thread, `show me a long run of work ${n} tall`);
      await app.until(`(__pill.the().thread(${J(thread)})?.pieces ?? []).filter((p) => p.entry?.kind === 'compaction').length >= ${n === 120 ? 1 : 3} && ${turnOver(thread)}`, 60_000);
      await sleep(300);
    }
    await sleep(500);
    await send(app, thread, "show me a background wait");
    // "1 in the background" while the turn thinks on (the owner's moment): after "Waiting on 2", since the group says
    // "1 in the background" for a moment before the sub-agent that holds the turn comes in.
    await app.until(`(${FOOT}).line === 'Waiting on 2 in the background'`, 30_000);
    await app.until(`(${FOOT}).line === '1 in the background'`, 45_000);

    step(`${where}: scrolled up a little (the long run's last lines in sight), the band says what runs, beside Jump to latest`);
    const at = await app.run(`(() => { const r = ${MSGS}.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 3) }; })()`);
    for (let i = 0; i < 8 && !(await app.run(`!!document.querySelector('.th .desk-dn')`)); i++) {
      await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: at.x, y: at.y, deltaX: 0, deltaY: -240 });
      await sleep(250);
    }
    if (!(await app.run(`!!document.querySelector('.th .desk-dn')`))) await scrollUp(app);
    // The long run's last folded steps and Compacted in sight (a phone's pane can hold only the last word's paragraphs).
    await app.run(`(() => { const s = ${MSGS}; const l = [...s.querySelectorAll('.fold.wk, .tnote')].pop(); if (l) { s.scrollTop += l.getBoundingClientRect().top - s.getBoundingClientRect().top - s.clientHeight / 3; s.dispatchEvent(new Event('scroll')); } return true; })()`);
    await app.run(frames);
    await app.until(`!!document.querySelector('.th .desk-dn')`, 5_000);
    await app.until(`!!document.querySelector('.th .desk-band .desk-st')`, 5_000).catch(() => {});
    await sleep(400);
    const g = await app.run(RAIL);
    const foot = await app.run(FOOT);
    console.log(`measured: ${where} rail: ${J(g)} foot: ${J(foot.line)}`);
    assert.equal(g.phone, f.phone, `${where}: ${f.phone ? "a phone's" : "not a phone's"} frame: ${J(g)}`);
    assert.deepEqual(railFaults(g, ["band", "st", "tray", "trayH", "comp"]), [], `${where}: one rail: ${J(g)}`);
    assert.ok(g.lines.some((x) => x.k.startsWith("tnote") || x.k.startsWith("fold")), `${where}: a folded step or a note in sight to line up with: ${J(g.lines)}`);

    if (process.env.PILL_SHOTS) {
      // The theme as the app's own switch leaves it: the root and every frame (`.scr`, the app's among them) carry it,
      // as amn3-visual-qa does; then checked, so a frame that kept the other theme never passes as this one.
      const setMode = (m) => app.run(`(() => { document.documentElement.dataset.mode = ${J(m)}; document.querySelectorAll('.scr').forEach((s) => (s.dataset.mode = ${J(m)})); return true; })()`);
      const ground = `(() => { for (const e of [document.querySelector('.th'), document.querySelector('.app'), document.body]) { const c = e && getComputedStyle(e).backgroundColor; if (c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') return c; } return null; })()`;
      const grounds = {};
      const themed = async (mode, theme, name) => {
        await setMode(mode);
        await app.run(frames);
        await sleep(300);
        assert.equal(await app.run(`document.querySelector('.app')?.dataset.mode ?? null`), mode, `${where} ${theme}: the app's frame is in ${mode}`);
        grounds[theme] = await app.run(ground);
        await app.shot(`${process.env.PILL_SHOTS}/${name}-${theme}.png`);
      };
      const both = async (name) => {
        for (const [mode, theme] of [["ink", "dark"], ["paper", "light"]]) {
          await themed(mode, theme, name);
          // The rail is the same in either theme.
          assert.deepEqual(railFaults(await app.run(RAIL), ["band", "tray", "comp"]), [], `${where} ${theme}: one rail`);
        }
        console.log(`measured: ${where} ${name} grounds: ${J(grounds)}`);
        assert.ok(grounds.dark && grounds.light && grounds.dark !== grounds.light, `${where}: Light is drawn on another ground than Dark: ${J(grounds)}`);
      };
      await both(`rail-${f.name}`);
      // The background group open on a desktop and a phone: its rows' hover fill (.tray-r, 4px 8px) inside the rail.
      if (f.name === "desktop" || f.name === "phone") {
        await app.run(`(document.querySelector('.th .th-foot .tray .tray-h')?.click(), true)`);
        await app.until(`!!document.querySelector('.th .th-foot .tray .tray-l .tray-r')`, 5_000);
        const rows = await app.run(`[...document.querySelectorAll('.th .th-foot .tray .tray-r')].map((r) => { const b = r.getBoundingClientRect(); const i = r.firstElementChild?.getBoundingClientRect(); return { l: Math.round(b.left * 10) / 10, r: Math.round(b.right * 10) / 10, icon: i ? Math.round(i.left * 10) / 10 : null }; })`);
        const open = await app.run(RAIL);
        console.log(`measured: ${where} tray open: rows ${J(rows)} rail ${open.rail} comp ${J(open.comp)}`);
        // On the rail, never past the composer's end (a list that scrolls may keep its scrollbar's width at that end).
        assert.ok(rows.length > 0, `${where}: the open group has rows`);
        for (const r of rows) assert.ok(Math.abs(r.l - open.rail) <= 1 && r.r <= open.comp.r + 1, `${where}: an open row's fill starts on the rail and ends by the composer's end: ${J(r)} ${J(open.comp)}`);
        await both(`rail-${f.name}-tray-open`);
      }
    }
  } finally {
    await app.close();
  }
}

for (const f of RAIL_FRAMES)
  test(`one reading rail, ${f.name} (${f.width}x${f.height}${f.finger ? ", a finger" : ""}): the band's words, the transcript's lines and the background group's line start together; the band, the group and the composer share both edges`, async (t) => {
    await railAt(t, f);
  });

// ---- Capsules on: no pals, so no empty row over the thread's foot (owner, waves/active #59770) ----
//
// A hub told to offer capsules (`PILL_HUB_FEATURES` "capsules": `feat:capsules`), a turn that waits on its background group
// ("Waiting on 1 in the background") at the end of a long thread. The Desk's band kept its 44px row on a narrow pane
// with nothing in it to see. Held at the end there is no band and the Desk is 0px tall; scrolled up the band is laid
// over the foot and the pane keeps its height. The tests above tell their hub "-capsules", where the pals' band stays.

/** `wide`: what the pane is, as the Desk tells it with its sidebar out (null: a phone, where it does not matter). `sidebar`: its width, else the default. */
const CAPSULE_FRAMES = [
  { name: "ipad-13-landscape", width: 1376, height: 1032, finger: true, phone: false, wide: false, sidebar: OWNER_SIDEBAR },
  { name: "ipad-11-landscape", width: 1194, height: 834, finger: true, phone: false, wide: false },
  { name: "ipad-portrait", width: 834, height: 1194, finger: true, phone: false, wide: false },
  { name: "desktop-narrow", width: 1000, height: 800, finger: false, phone: false, wide: false },
  { name: "desktop-wide", width: 1440, height: 900, finger: false, phone: false, wide: true },
  { name: "phone", width: 390, height: 844, finger: true, phone: true, wide: null },
];

/** From now on, every band drawn with nothing in it to see (`window.__empty`): read as each change is drawn. */
const WATCH_EMPTY = `(() => {
  const empty = (window.__empty = []);
  const note = () => {
    const g = ${FOOT_GAP};
    if (g.empty) empty.push({ state: g.state, bandH: g.bandH });
  };
  new MutationObserver(note).observe(document.querySelector('.th'), { childList: true, subtree: true, attributes: true, attributeFilter: ['data-desk', 'data-wide', 'class'] });
  note();
  return true;
})()`;

for (const f of CAPSULE_FRAMES)
  test(`capsules on, ${f.name} (${f.width}x${f.height}${f.finger ? ", a finger" : ""}): no empty band over the background group's line at the end; scrolled up it is laid over and the pane keeps its height`, async (t) => {
    const where = `capsules ${f.name} ${f.width}x${f.height}`;
    const app = await onHub(CAPSULES, () => openApp({ width: f.width, height: f.height, signal: t.signal }));
    try {
      await app.until(`document.documentElement.hasAttribute('data-capsule')`, 30_000);
      if (f.sidebar) await setSidebar(app, f.sidebar);
      const thread = await threadFor(app, f, `Foot ${where}`, { long: true });
      await app.run(WATCH_EMPTY);
      await send(app, thread, LIVE_ASK);
      await app.until(`(() => { const g = ${FOOT_GAP}; return g.state === 'tool' && g.waiting && g.line === 'Waiting on 1 in the background'; })()`, 30_000);
      await app.until(`${GAP} <= 1 && !document.querySelector('.th .desk-dn')`, 5_000);
      await sleep(500);

      step(`${where}: at the end, the turn waiting on its background group`);
      const end = await app.run(FOOT_GAP);
      console.log(`measured: ${where} at the end: ${J(end)}`);
      assert.deepEqual([end.capsules, end.coarse, end.waiting], [true, f.finger, true], `${where}: the frame asked for, its turn still live: ${J(end)}`);
      if (f.wide !== null) assert.equal(end.wide, f.wide, `${where}: a ${f.wide ? "wide" : "narrow"} pane: ${J(end)}`);
      assert.deepEqual([end.bands, end.deskH], [0, 0], `${where}: no band, and the Desk takes nothing: ${J(end)}`);
      assert.equal(end.paneToNext, 0, `${where}: the group's hairline right under the thread's pane: ${J(end)}`);
      assert.ok(end.turnToNext <= end.padB + 1, `${where}: the last line only the pane's own padding above it: ${J(end)}`);

      step(`${where}: scrolled up, the band laid over the foot`);
      await scrollUp(app);
      await sleep(300);
      const away = await app.run(FOOT_GAP);
      console.log(`measured: ${where} scrolled up: ${J(away)}`);
      assert.ok(away.waiting && away.st, `${where}: the turn still live, the band says what runs: ${J(away)}`);
      assert.deepEqual([away.bands, away.over, away.up, away.pos, away.jump], [1, true, false, "absolute", true], `${where}: laid over, with Jump to latest: ${J(away)}`);
      assert.deepEqual([away.paneH, away.deskH], [end.paneH, 0], `${where}: the pane never resized: ${J(away)} ${J(end)}`);
      assert.equal(away.spb, `${away.bandH}px`, `${where}: the scroll padded by the band's height: ${J(away)}`);

      step(`${where}: Jump to latest, then the turn ends: never an empty band`);
      await app.run(`(document.querySelector('.th .desk-dn').click(), true)`);
      await app.until(`${GAP} <= 1 && !document.querySelector('.th .desk-dn')`, 5_000);
      await app.until(turnOver(thread), 60_000);
      await app.until(`document.querySelector('.th .desk')?.dataset.desk === 'rest'`, 30_000);
      const rest = await app.run(FOOT_GAP);
      assert.deepEqual([rest.bands, rest.deskH], [0, 0], `${where}: at rest, no band: ${J(rest)}`);
      assert.deepEqual(await app.run(`window.__empty`), [], `${where}: no band without anything in it, at any moment of the turn`);
    } finally {
      await app.close();
    }
  });
