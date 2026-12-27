// A running turn the hub holds until its harness's account is leased (`Thread.lease_wait`, #37110): its live end says
// so in place of a silent Thinking (`Antigravity quota limit`, a live retry countdown, facts each in a column of its own,
// never a `·`), and the Desk band says the same title once the reader scrolls away. The pure parts over every case, then the live end's
// wiring read from the source: its precedence, and one Stop on screen.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const STUB = { "../shell/refusals": "const plainWords = (r, f) => String(r || f);" };
const { parseLeaseWait, leaseWaitTitle, formatCountdown, leaseCountdown, leaseWaitMeta, leaseReasonShown, LEASE_REASON_MOST } = await load("thread/leaseWait", STUB);
const { deskStatus } = await load("thread/deskState", STUB);
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");

const NOW = 1_800_000_000_000;
const raw = (over = {}) => ({ harness: "antigravity", kind: "quota", reason: "pill-router has no Antigravity account with room now (429 rate limit)", since: NOW - 5_000, retry_at: NOW + 14_000, attempt: 1, ...over });

test("parseLeaseWait reads the row's wait, and nothing it cannot read", () => {
  const w = parseLeaseWait(raw({ reset_at: NOW + 900_000 }));
  assert.deepEqual(w, { harness: "antigravity", kind: "quota", reason: "pill-router has no Antigravity account with room now (429 rate limit)", since: NOW - 5_000, retryAt: NOW + 14_000, resetAt: NOW + 900_000, attempt: 1 });
  for (const bad of [null, undefined, "quota", 3, [], {}, raw({ kind: "nope" }), raw({ since: 0 }), raw({ since: "soon" })]) assert.equal(parseLeaseWait(bad), null, JSON.stringify(bad));
  const bare = parseLeaseWait({ kind: "broker", since: NOW });
  assert.deepEqual(bare, { harness: "", kind: "broker", reason: "", since: NOW, retryAt: null, resetAt: null, attempt: 0 });
  // One line, no raw JSON, never longer than the hub keeps it.
  assert.equal(parseLeaseWait(raw({ reason: "failed\n\ta lease (500): {\"error\":{\"token\":\"x\"}}" })).reason, "failed a lease (500)");
  const long = parseLeaseWait(raw({ reason: "busy ".repeat(80) })).reason;
  assert.ok(long.length <= LEASE_REASON_MOST && long.endsWith("…"), long);
});

test("leaseWaitTitle names the harness and the kind in plain words, for any harness: no `·`, no `lease`", () => {
  assert.equal(leaseWaitTitle(parseLeaseWait(raw())), "Antigravity quota limit");
  assert.equal(leaseWaitTitle(parseLeaseWait(raw({ harness: "codex", kind: "broker" }))), "Codex broker unreachable");
  assert.equal(leaseWaitTitle(parseLeaseWait(raw({ harness: "claude-code", kind: "unavailable" }))), "Claude Code account busy");
  assert.equal(leaseWaitTitle(parseLeaseWait(raw({ harness: "zed" }))), "Zed quota limit", "one this client does not know, capitalised");
  assert.equal(leaseWaitTitle(parseLeaseWait(raw({ harness: "" }))), "Account quota limit");
  assert.equal(leaseWaitTitle(parseLeaseWait(raw({ harness: "", kind: "broker" }))), "Account broker unreachable");
  assert.equal(leaseWaitTitle(parseLeaseWait(raw({ harness: "", kind: "unavailable" }))), "Account busy");
  for (const harness of ["antigravity", "codex", ""])
    for (const kind of ["quota", "broker", "unavailable"]) assert.doesNotMatch(leaseWaitTitle(parseLeaseWait(raw({ harness, kind }))), /·|\blease\b/i, `${harness} ${kind}`);
  assert.equal(leaseWaitTitle(null), "");
});

test("formatCountdown and leaseCountdown: compact, tabular, Retrying once the time is past", () => {
  assert.equal(formatCountdown(14_000), "14s");
  assert.equal(formatCountdown(13_200), "14s", "rounded up: never says 0s early");
  assert.equal(formatCountdown(80_000), "1m 20s");
  assert.equal(formatCountdown(120_000), "2m");
  assert.equal(formatCountdown(3_600_000 + 5 * 60_000), "1h 5m");
  assert.equal(formatCountdown(0), "1s");
  const w = parseLeaseWait(raw());
  assert.equal(leaseCountdown(w, NOW), "Retry in 14s");
  assert.equal(leaseCountdown(w, NOW + 14_000), "Retrying…");
  assert.equal(leaseCountdown(parseLeaseWait(raw({ retry_at: undefined })), NOW), "");
  assert.equal(leaseCountdown(null, NOW), "");
});

test("leaseWaitMeta: only the tokens that carry signal, never a sentence", () => {
  // First attempt, just begun, a reason that says no more than the title: nothing under it.
  assert.deepEqual(leaseWaitMeta(parseLeaseWait(raw({ reason: "429 rate limit" })), NOW), []);
  const w = parseLeaseWait(raw({ attempt: 3, since: NOW - 4 * 60_000, reset_at: NOW + 14 * 60_000 + 5_000, reason: "pill-router has no Antigravity account it can lease (503): every pooled account is at its quota" }));
  // What to act on first: the reset, then the wait, then the attempt; the broker's words last.
  assert.deepEqual(leaseWaitMeta(w, NOW), ["Reset in 14m", "Waited 4m", "Attempt 3", "Every pooled account is at its quota"]);
  assert.equal(leaseReasonShown(w), "Every pooled account is at its quota");
  // The hub's envelope alone says what the title says: left off.
  assert.deepEqual(leaseWaitMeta(parseLeaseWait(raw({ attempt: 3 })), NOW), ["Attempt 3"]);
  // A reset no later than the retry, or past, says nothing.
  assert.deepEqual(leaseWaitMeta(parseLeaseWait(raw({ reason: "", reset_at: NOW + 10_000 })), NOW), []);
  assert.deepEqual(leaseWaitMeta(parseLeaseWait(raw({ reason: "", reset_at: NOW - 1 })), NOW), []);
  // Waited from a minute on, in hours past sixty minutes.
  assert.deepEqual(leaseWaitMeta(parseLeaseWait(raw({ reason: "", since: NOW - 59_000 })), NOW), []);
  assert.deepEqual(leaseWaitMeta(parseLeaseWait(raw({ reason: "", since: NOW - 75 * 60_000 })), NOW), ["Waited 1h 15m"]);
  // A broker's bare status is the title's already.
  assert.deepEqual(leaseWaitMeta(parseLeaseWait(raw({ kind: "broker", reason: "502" })), NOW), []);
  for (const token of leaseWaitMeta(w, NOW).slice(0, 3)) assert.doesNotMatch(token, /\.$|\b(?:is|are|was|will|your)\b/i, `a token, not prose: ${token}`);
  assert.deepEqual(leaseWaitMeta(null, NOW), []);
});

test("leaseReasonShown: the broker's own words, never its address, markup, transport errors or the hub's envelope", () => {
  const shown = (reason, kind = "broker") => leaseReasonShown(parseLeaseWait(raw({ kind, reason })));
  // Unreachable: no address (stripped by the hub, or not), never hyper's `client error (Connect)`; the title says it.
  for (const reason of ["pill-router cannot be reached: client error (Connect)", "pill-router at https://router.tail.ts.net cannot be reached: client error (Connect)"]) {
    assert.equal(shown(reason), "", reason);
    assert.equal(shown(reason, "unavailable"), "Nothing answered at pill-router's address", reason);
    assert.deepEqual(leaseWaitMeta(parseLeaseWait(raw({ kind: "broker", reason })), NOW), [], reason);
  }
  // A timeout says so, in pill-router's words.
  assert.equal(shown("pill-router at https://router.tail.ts.net did not answer within 30 s"), "pill-router didn't answer in time");
  assert.equal(shown("pill-router did not answer within 30 s"), "pill-router didn't answer in time");
  // TLS: the first sentence of its help alone, no address.
  const tls = shown("pill-router: its certificate was not trusted (UnknownIssuer)");
  assert.equal(tls, "pill-router's certificate isn't trusted");
  // A proxy's HTML error page: cut by the hub at its first tag, so the bare status is left, which the title says.
  assert.equal(shown("pill-router failed a lease (502)"), "");
  // From a hub before that cut: the whole reason dropped, never half a tag.
  assert.equal(parseLeaseWait(raw({ kind: "broker", reason: "pill-router failed a lease (502): <html><head><title>502 Bad Gateway</title></head>" })).reason, "");
  assert.equal(shown("pill-router failed a lease (502): <html><head><title>502 Bad Gateway</title>"), "");
  assert.equal(shown("upstream > limit"), "");
  // The hub's envelope off what the broker said; nothing left once it is only the envelope.
  assert.equal(shown("pill-router has no Antigravity account it can lease (503): every pooled account is at its quota", "quota"), "Every pooled account is at its quota");
  assert.equal(shown("pill-router has no Antigravity account it can lease (503)", "quota"), "");
  assert.equal(shown("pill-router has no Antigravity account with room now (429 rate limit): slow down", "quota"), "Slow down");
  assert.equal(shown("pill-router held the hub's key to its rate limit (429)", "quota"), "");
  assert.equal(shown("pill-router failed a lease (500): pool store is down"), "Pool store is down");
  assert.equal(shown("pill-router at https://router.tail.ts.net: pool store is down"), "Pool store is down");
  // The envelope comes off first, and what the broker answered under it stays its own: words a transport failure
  // would use (`refused`, `could not be reached at its address`, `TLS handshake failed`) are never read as the hub's.
  assert.equal(shown("pill-router failed a lease (502): upstream connection refused, could not be reached at its address"), "Upstream connection refused, could not be reached at its address");
  assert.equal(shown("pill-router has no Codex account it can lease (503): TLS handshake failed upstream", "quota"), "TLS handshake failed upstream", "an acronym as it is");
  assert.equal(shown("pill-router failed a lease (500): pill-router's pool store is down"), "pill-router's pool store is down", "the brand as it is");
  // Moved while the lease was asked for (`grants::stale_lease`): every cause it may be, never only "off".
  assert.equal(shown("pill-router was changed, switched off or disconnected while the lease was asked for", "unavailable"), "pill-router was changed, switched off or disconnected");
  // A credential the hub took out stays said as taken out; raw JSON after it is still cut.
  assert.equal(parseLeaseWait(raw({ reason: "pill-router failed a lease (401): bearer [redacted] was refused" })).reason, "pill-router failed a lease (401): bearer [redacted] was refused");
  assert.equal(shown("pill-router failed a lease (401): bearer [redacted] was refused"), "Bearer [redacted] was refused");
  assert.equal(shown("pill-router failed a lease (500): key [redacted] failed: {\"error\":\"x\"}"), "Key [redacted] failed");
  assert.equal(shown("pill-router failed a lease (500): pool store is down [code 7]"), "Pool store is down");
  // Bare statuses and words the title has already.
  for (const reason of ["503", "502", "cannot be reached", "Nothing answered at pill-router's address", "broker unreachable"]) assert.equal(shown(reason), "", reason);
});

test("the Desk band says the lease wait's title where it would say Thinking", () => {
  const thinking = { live: true, blocks: [] };
  assert.equal(deskStatus("thinking", thinking, { id: "thr_a", state: "running", lease_wait: raw({ harness: "codex" }) }), "Codex quota limit");
  assert.equal(deskStatus("thinking", thinking, { id: "thr_a", state: "running" }), "Thinking");
  assert.equal(deskStatus("thinking", thinking, { id: "thr_a", state: "running", lease_wait: { kind: "odd" } }), "Thinking", "one it cannot read: Thinking");
  // A thought on the way wins: the turn streams.
  const streaming = { live: true, blocks: [{ kind: "work", items: [{ kind: "thought", text: "Reading the spec" }] }] };
  assert.equal(deskStatus("thinking", streaming, { id: "thr_a", state: "running", lease_wait: raw() }), "Reading the spec");
});

test("the live end: Stopping, then the stream, then the lease wait, then the sandbox, then Thinking; one Stop", () => {
  const thread = readFileSync(resolve(SRC, "thread/Thread.tsx"), "utf8");
  const live = thread.slice(thread.indexOf("function Live("), thread.indexOf("/** The thread's title as a field"));
  assert.match(live, /const leaseHeld = \(\) => \(props\.running && !props\.stopping && !work\(\) && !action\(\) && !agentWorks\(\) \? \(props\.leaseWait \?\? null\) : null\);/, "Stopping and the stream come first");
  assert.match(live, /const readying = \(\) => \(props\.running && !props\.stopping && !work\(\) && !action\(\) && !agentWorks\(\) && !leaseHeld\(\) \?/, "the lease wait before the sandbox");
  assert.match(live, /<Show when=\{!leaseHeld\(\)\} fallback=\{<LeaseWait [^>]*stop=\{props\.stop\}/);
  assert.match(thread, /<Live turn=\{liveAg\(\)\} running=\{live\(\)\} thread=\{props\.id\} [^>]*leaseWait=\{parseLeaseWait\(row\(\)\?\.lease_wait\)\} stop=\{!messageable\(\)\}/, "Stop here only where there is no composer");
  const comp = readFileSync(resolve(SRC, "thread/LeaseWait.tsx"), "utf8");
  assert.match(comp, /<Show when=\{props\.stop\}>\s*<button type="button" class="btn lsw-stop"/, "its single Stop, only with no composer");
  assert.match(comp, /visibilitychange/, "its clock rests while the page is hidden");
  assert.match(comp, /whileShown\(useParked\(\), \(\) => \{\s*document\.addEventListener\("visibilitychange", follow\);\s*follow\(\);\s*return \(\) => \{\s*document\.removeEventListener\("visibilitychange", follow\);\s*halt\(\);/, "and stops once it is gone, or its thread is out of sight");
  assert.doesNotMatch(comp, /class="[^"]*\bpls\b/, "no pulse");
  const css = readFileSync(resolve(SRC, "design/thread-unified.css"), "utf8");
  const lsw = css.slice(css.indexOf("/* ================= .lsw:"), css.indexOf("/* ================= .tray:"));
  // One of the thread's cards (board9a `.chg,.hb,.ask`): --panel, one radius, padded, its buttons a --control step (as
  // board9a's panels set: else Stop's --step is the card's own fill and its pill vanishes); never a border, shadow,
  // fade or pulse.
  assert.match(lsw, /\.th \.lsw\{--step:var\(--control\);--surf:var\(--panel\);display:grid;grid-template-columns:minmax\(0,1fr\);min-width:0;padding:14px 16px;border-radius:12px;background:var\(--panel\);color:var\(--text-2\)\}/);
  assert.match(lsw, /\.th \.lsw\[data-stop\]\{grid-template-columns:minmax\(0,1fr\) auto;column-gap:12px;align-items:start\}/);
  assert.match(lsw, /\.th \.lsw-b\{display:grid;gap:4px;min-width:0\}/);
  assert.match(lsw, /\.phn \.th \.lsw\{padding:12px 14px\}/);
  assert.doesNotMatch(lsw.replace(/\/\*[\s\S]*?\*\//g, ""), /opacity|animation|box-shadow|border:|·/, "no fade, no pulse, no border, no `·`");
  assert.doesNotMatch(comp, /·|lsw-d/, "no `·` between the facts, nor anywhere on the card");
  assert.doesNotMatch(comp, /class="[^"]*\bone\b/, "the broker's words wrap to two lines, never cut on one");
  // The title row: clock, title, countdown at --text (no button chrome); Stop a column of its own beside the words, a
  // 32px one centred on the 20px title with a mouse, a 44px one with a finger (the tablet too) that never makes the
  // title row taller nor hangs outside the card.
  assert.match(lsw, /\.th \.lsw-top\{display:grid;grid-template-columns:16px minmax\(0,1fr\) auto;column-gap:8px;align-items:center;min-width:0\}/);
  assert.match(lsw, /\.th \.lsw-t\{grid-column:3;grid-row:1;justify-self:end;font:var\(--t-time\);color:var\(--text\);font-variant-numeric:tabular-nums;white-space:nowrap\}/);
  assert.match(lsw, /\.th \.lsw-stop\{grid-column:2;align-self:start;margin:-4px 0 0\}/);
  assert.match(lsw, /@media \(pointer:coarse\)\{\.th \.lsw-stop\{min-height:44px;min-width:44px;margin:0\}\}/);
  // A phone (and a column of 460px or less): the countdown on the text rail under the title, Stop 44px.
  for (const scope of [/\.phn \.th \.lsw-top/, /@container \(max-width:460px\)\{/]) {
    const at = lsw.search(scope);
    assert.ok(at >= 0, String(scope));
    const rules = lsw.slice(at);
    assert.match(rules, /\.lsw-top\{grid-template-columns:16px minmax\(0,1fr\);row-gap:2px;align-items:start\}/, String(scope));
    assert.match(rules, /\.lsw-t\{grid-column:2;grid-row:2;justify-self:start\}/, String(scope));
    assert.match(rules, /\.lsw-stop\{min-height:44px;min-width:44px;margin:0\}/, String(scope));
  }
  // The broker's words on the 24px text rail, two lines at most; the facts under them in columns 16px apart.
  assert.match(lsw, /\.th \.lsw-why\{margin:0;padding-inline-start:24px;[^}]*-webkit-line-clamp:2;[^}]*text-wrap:pretty\}/);
  assert.match(lsw, /\.th \.lsw-f\{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 16px;min-width:0;margin:4px 0 0;padding-inline-start:24px;/);
  // One countdown in the DOM, in the title row; the reason, then the facts, after it, all in the words' column; Stop
  // beside that column, never inside the title row.
  assert.equal(comp.match(/countdown\(\)\}<\/span>/g)?.length, 1, "one countdown node");
  const top = comp.slice(comp.indexOf('<div class="lsw-top">'), comp.indexOf("</div>", comp.indexOf('<div class="lsw-top">')));
  for (const part of ['class="lsw-i"', 'class="lsw-r"', 'class="lsw-t num"']) assert.ok(top.includes(part), part);
  assert.ok(!top.includes("lsw-stop"), "Stop is not in the title row");
  const words = comp.slice(comp.indexOf('<div class="lsw-b">'), comp.lastIndexOf("</div>"));
  for (const part of ['<div class="lsw-top">', '<p class="lsw-why"', '<p class="lsw-f">']) assert.ok(words.includes(part), part);
  assert.ok(!words.includes("lsw-stop"), "Stop is beside the words' column, not in it");
  assert.ok(comp.indexOf('class="btn lsw-stop"') > comp.lastIndexOf("</div>"), "Stop after the words' column, a direct child of the card");
  const topEnd = comp.indexOf("</div>", comp.indexOf('<div class="lsw-top">'));
  assert.ok(comp.indexOf('<p class="lsw-why"') > topEnd && comp.indexOf('<p class="lsw-why"') < comp.indexOf('<p class="lsw-f">'), "the reason under the title row, above the facts");
  assert.match(comp, /<Show when=\{facts\(\)\.length > 0\}>\s*<p class="lsw-f">/, "the facts row only with facts");
  const facts = comp.slice(comp.indexOf('<p class="lsw-f">'), comp.indexOf("</p>", comp.indexOf('<p class="lsw-f">')));
  assert.doesNotMatch(facts, /lsw-why|reason\(\)/, "never inside the facts row");
});
