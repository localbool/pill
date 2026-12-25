// NI-P3's typed parts, driven (NI-P3-A follow-up, Review 2b's Minors 1 and 3, waves/active #33830): the real parts
// (`asks/OutwardDraftPart.tsx`, `asks/SecretLeasePart.tsx`) drawn by the NI-P3 asks lab (test/ni-p3-asks-lab.mjs: the
// app's components and stylesheets, the hub stood in by `globalThis.__nip`) in a headless Chrome, and pressed as the
// member presses them.
//
// Pinned here:
// - Minor 3 (P2-A, in the part itself): Save, then Send while the saved edit is still held (the part not caught up to
//   it), sends exactly one `ask.edit` (at the revision the edit began on), and the answer goes at that save's revision;
// - Minor 1: `data-verifier` is said only where the part is answerable: a lease read alone (settled) leaves it out, so
//   no selector reads a stale "checking" there; a live one says how this device proves its owner.
// - NI-W4 (single-item leases): locked, one borderless field for the vault's credential (Master password, or Unlock
//   token for OpenBao) with Show and Unlock inside it; Unlock waits for a credential; Enter unlocks; the credential
//   goes in `integration.secret_lease_unlock` alone, and the field is empty at once (a refusal too), with nothing left
//   in storage, the address or the page; a native shell still proves its owner (Face ID); approved, `Vault locked`
//   beside the lease's countdown and Revoke; settled, its one word.
// - NI-P3-C: a lease's unlock, Approve and Lock are drawn for the workspace's owner alone (the hub refuses anyone
//   else's); a member who is not the owner reads the lease and who approves it (`Approver`), and may deny it, and a
//   press of Deny is what is sent. Until this member's own row is in, an open vault's Approve keeps its place, disabled:
//   Deny never moves out from under a press as the row comes in.
// - A lab that never draws says why (`openLab`): the page's state, its requests, its server and its browser.
//
//   CHROME=/path/to/chrome node --test test/ni-p3-asks-drive.test.mjs

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "./browser.mjs";
import { labPage, labServer, openLab } from "./ni-p3-asks-lab.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chrome = process.env.CHROME;
if (!chrome) throw new Error("CHROME is not set: the path to a headless Chrome");

let server;
let b;
let base;

/** How long Chrome may take to start listening, and its socket to open. */
const LAUNCH_MS = 60_000;

/** A headless Chrome at desktop size, spoken to over its own protocol. One that does not start is stopped. */
async function browser() {
  const profile = await mkdtemp(join(tmpdir(), "pill-nip-drive-"));
  const proc = spawn(chrome, ["--headless", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--hide-scrollbars", ...(process.env.PILL_CHROME_SANDBOX === "1" ? [] : ["--no-sandbox"]), "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  let late;
  try {
    const started = (async () => {
      const url = await new Promise((res, rej) => {
        let text = "";
        proc.stderr.on("data", (d) => {
          text += d;
          const m = text.match(/DevTools listening on (ws:\/\/\S+)/);
          if (m) res(m[1]);
        });
        proc.on("error", rej);
        proc.on("exit", (c, signal) => rej(new Error(`the browser stopped (${c ?? signal})`)));
      });
      const ws = new WebSocket(url);
      await new Promise((res, rej) => {
        ws.addEventListener("open", res, { once: true });
        ws.addEventListener("error", () => rej(new Error(`the browser's debugging socket ${url} did not open`)), { once: true });
      });
      return ws;
    })();
    const ws = await Promise.race([started, new Promise((_, rej) => (late = setTimeout(() => rej(new Error(`the browser did not start in ${LAUNCH_MS} ms`)), LAUNCH_MS)))]);
    const page = await labPage(ws);
    proc.on("exit", (c, signal) => (page.watch.ended ??= `the browser stopped (${c ?? signal})`));
    return { ...page, close: (signal) => proc.kill(signal) };
  } catch (e) {
    proc.kill("SIGKILL");
    throw e;
  } finally {
    clearTimeout(late);
  }
}

/** Opens the lab at `params` and waits for it to draw (and to make any edit its state makes). */
const open = (params) => openLab(b, `${base}?${new URLSearchParams({ mode: "ink", ...params })}`, { what: J(params) });

/** Waits until `expr` is true in the page. */
async function until(expr, ms = 10_000) {
  const t0 = Date.now();
  const left = () => Math.max(1, ms - (Date.now() - t0));
  while (!(await b.run(`!!(${expr})`, { timeoutMs: left() }).catch(() => false))) {
    if (b.gone() || Date.now() - t0 >= ms) throw new Error(`timed out waiting for ${expr}: ${[b.gone(), ...b.said].filter(Boolean).join(" | ").slice(0, 800)}`);
    await sleep(50);
  }
}

/** Presses the part's button that reads `words`. */
const press = (words) => b.run(`(() => { const x = [...document.querySelectorAll(".nip .nip-acts button")].find((x) => x.textContent.trim() === ${J(words)}); if (!x) throw new Error("no " + ${J(words)}); if (x.disabled) throw new Error(${J(words)} + " is disabled"); x.click(); return true; })()`);
/** The commands the part sent the hub stand-in, in order: `[name, args]`. */
const sent = () => b.run("globalThis.__nip.sent");
const buttons = () => b.run(`[...document.querySelectorAll(".nip .nip-acts button")].map((x) => x.textContent.trim())`);

before(async () => {
  const port = await freePort();
  server = await labServer({ port });
  await server.listen();
  base = `http://127.0.0.1:${port}/test/fixtures/ni-p3-asks-lab/index.html`;
  b = await browser();
});

after(async () => {
  b?.close();
  await server?.close();
});

test("Minor 3 (P2-A): Save, then Send while the saved edit is held, sends one ask.edit and answers at the save's revision", async () => {
  for (const surface of ["inbox", "card"]) {
    // The lab's edit, made as the member makes it: an attachment taken off, a recipient added, the subject changed.
    await open({ surface, state: "od-edited" });
    assert.deepEqual(await sent(), [], `${surface}: nothing sent before a press`);
    assert.ok((await buttons()).includes("Save edits"), `${surface}: unsaved edits offer Save`);

    await press("Save edits");
    await until(`globalThis.__nip.sent.some(([c]) => c === "ask.edit")`);
    // Held: the hub took the edit (rev 41), the part still reads the draft from before (the lab's row never moves), so
    // the saved edit is drawn and held, nothing in it editable, until the part catches up.
    await until(`document.querySelector(".nip-f input[type=text]")?.disabled === true`);
    assert.equal(await b.run(`document.querySelector(".nip-f input[type=text]").value`), "Q4 renewal: signed order form", `${surface}: the saved edit is what is drawn`);
    assert.ok(!(await buttons()).includes("Save edits"), `${surface}: nothing left to save while held`);
    assert.equal(await b.run(`document.querySelector(".nip-od").hasAttribute("data-dirty")`), false, `${surface}: not dirty while held`);

    await press("Send email");
    await until(`globalThis.__nip.sent.some(([c]) => c === "ask.answer")`);
    await sleep(200);
    const all = await sent();
    const edits = all.filter(([c]) => c === "ask.edit");
    const answers = all.filter(([c]) => c === "ask.answer");
    assert.equal(edits.length, 1, `${surface}: exactly one ask.edit: ${J(all)}`);
    assert.equal(answers.length, 1, `${surface}: one answer: ${J(all)}`);
    // The edit goes at the revision it began on; only what changed, attachments by their 0-based place.
    const [, edit] = edits[0];
    assert.equal(edit.ask, "ask_lab");
    assert.equal(edit.part, "p1");
    assert.equal(edit.expect_rev, 40, `${surface}: the edit at the revision it was made over`);
    assert.deepEqual(edit.patch.remove_attachments, [0], `${surface}: the attachment taken off`);
    assert.equal(edit.patch.subject, "Q4 renewal: signed order form");
    // answerOnce: the answer at the save's revision (41), never the part's stale one (40) nor none.
    const [, answer] = answers[0];
    assert.deepEqual({ ask: answer.ask, part: answer.part, value: answer.value, through: answer.through, expect_rev: answer.expect_rev }, { ask: "ask_lab", part: "p1", value: { kind: "yes" }, through: "web", expect_rev: 41 }, surface);
    assert.ok(all.findIndex(([c]) => c === "ask.edit") < all.findIndex(([c]) => c === "ask.answer"), `${surface}: saved before it is answered`);
    assert.equal(await b.run(`document.querySelector(".nip .nip-why")?.textContent.trim() ?? ""`), "", `${surface}: no refusal said`);
    assert.deepEqual(b.said, [], `${surface}: nothing went wrong on the page`);
  }
});

test("Minor 3: Send with unsaved edits (no Save first) also sends one ask.edit, and answers at its revision", async () => {
  await open({ surface: "inbox", state: "od-edited" });
  await press("Send email");
  await until(`globalThis.__nip.sent.some(([c]) => c === "ask.answer")`);
  await sleep(200);
  const all = await sent();
  assert.deepEqual(
    all.map(([c, a]) => [c, a.expect_rev]),
    [
      ["ask.edit", 40],
      ["ask.answer", 41],
    ],
  );
  assert.deepEqual(b.said, []);
});

test("Minor 1: data-verifier only where the lease is answerable; a lease read alone never reads \"checking\"", async () => {
  for (const surface of ["inbox", "card"]) {
    // Live: how this device proves its owner, once read (Face ID on the iOS shell; the session on the web).
    await open({ surface, state: "sl-locked", bio: "face" });
    await until(`document.querySelector(".nip-sl")?.dataset.verifier === "biometric"`);
    await open({ surface, state: "sl-locked" });
    await until(`document.querySelector(".nip-sl")?.dataset.verifier === "session"`);
    // Answered (read alone): the device is never asked, and the attribute is left out rather than stuck on "checking".
    for (const state of ["sl-active", "sl-denied", "sl-expired"]) {
      await open({ surface, state, bio: "face" });
      await sleep(150);
      assert.equal(await b.run(`document.querySelectorAll(".nip-sl").length`), 1, `${surface} ${state}: drawn`);
      assert.equal(await b.run(`document.querySelector(".nip-sl").hasAttribute("data-verifier")`), false, `${surface} ${state}: no data-verifier`);
      assert.deepEqual(b.said, [], `${surface} ${state}: nothing went wrong on the page`);
    }
  }
});

// ── NI-W4: the single-item lease's credential ────────────────────────────────────────────────────────────────────

const CRED = "correct horse battery staple 42";
/** Types into the lease's credential field as the member types: the value set, then the input event. */
const typeCred = (text) =>
  b.run(`(() => { const f = document.querySelector(".nip-cred-in"); if (!f) throw new Error("no credential field"); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(f, ${J(text)}); f.dispatchEvent(new InputEvent("input", { bubbles: true })); return true; })()`);
const unlockBtn = `document.querySelector(".nip-cred .nip-cred-go")`;
/** Where the credential could have been left behind on the page: its storage, its address, its words. */
const leftBehind = (text) =>
  b.run(`(() => {
    const t = ${J(text)};
    const all = (s) => { const out = []; for (let i = 0; i < s.length; i++) out.push(s.key(i) + "=" + s.getItem(s.key(i))); return out.join("\\n"); };
    return [all(localStorage).includes(t) && "localStorage", all(sessionStorage).includes(t) && "sessionStorage", location.href.includes(t) && "the address", document.body.innerText.includes(t) && "the page's words", [...document.querySelectorAll("input, textarea")].some((i) => i.value.includes(t)) && "a field"].filter(Boolean);
  })()`);

test("NI-W4: locked, the part asks for the vault's credential in one field; Unlock waits for it, and it is sent once, then gone", async () => {
  for (const surface of ["inbox", "card"]) {
    await open({ surface, state: "sl-locked" });
    await until(`document.querySelector(".nip-sl")?.dataset.verifier === "session"`);
    // One field: its label, a password that is never offered for saving, Show and Unlock inside the same container.
    const f = await b.run(`(() => { const i = document.querySelector(".nip-cred-in"); const box = i.closest(".nip-cred"); return { label: box.querySelector("label").textContent.trim(), for: box.querySelector("label").htmlFor === i.id, type: i.type, ac: i.getAttribute("autocomplete"), inside: !!box.querySelector(".nip-cred-eye") && !!box.querySelector(".nip-cred-go"), radius: getComputedStyle(box).borderRadius, border: getComputedStyle(box).borderTopWidth, shadow: getComputedStyle(box).boxShadow, inBorder: getComputedStyle(i).borderTopWidth, inBg: getComputedStyle(i).backgroundColor }; })()`);
    assert.deepEqual({ label: f.label, for: f.for, type: f.type, ac: f.ac, inside: f.inside }, { label: "Master password", for: true, type: "password", ac: "off", inside: true }, surface);
    assert.equal(f.border, "0px", `${surface}: no border on the container`);
    assert.equal(f.shadow, "none", `${surface}: no ring, no shadow`);
    assert.equal(f.inBorder, "0px", `${surface}: the field has no box of its own`);
    assert.match(f.inBg, /rgba\(0, 0, 0, 0\)|transparent/, `${surface}: the field is transparent`);
    assert.notEqual(f.radius, "0px", `${surface}: the container is rounded`);
    assert.ok((await b.run(`document.querySelector(".nip-sl .nip-who").textContent`)).includes("Auto-locks after approval"), `${surface}: the auto-lock chip`);
    assert.equal(await b.run(`${unlockBtn}.disabled`), true, `${surface}: Unlock waits for a credential`);
    assert.equal(await b.run(`${unlockBtn}.textContent.trim()`), "Unlock");

    await typeCred(CRED);
    assert.equal(await b.run(`${unlockBtn}.disabled`), false, `${surface}: typed, Unlock can go`);
    // Show and Hide: the one field's type, nothing else.
    await b.run(`document.querySelector(".nip-cred-eye").click()`);
    await until(`document.querySelector(".nip-cred-in").type === "text"`);
    await b.run(`document.querySelector(".nip-cred-eye").click()`);
    await until(`document.querySelector(".nip-cred-in").type === "password"`);

    // Enter unlocks.
    await b.run(`document.querySelector(".nip-cred-in").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))`);
    await until(`globalThis.__nip.sent.some(([c]) => c === "integration.secret_lease_unlock")`);
    const unlocks = (await sent()).filter(([c]) => c === "integration.secret_lease_unlock");
    assert.equal(unlocks.length, 1, `${surface}: one unlock`);
    assert.deepEqual(unlocks[0][1], { ask: "ask_lab", part: "p1", credential: CRED }, `${surface}: the credential in the unlock alone, no verified_via on the web`);
    assert.ok((await sent()).every(([c, a]) => c === "integration.secret_lease_unlock" || !JSON.stringify(a).includes(CRED)), `${surface}: in no other command`);
    // Unlocked: the field is gone with its value, the countdown runs, and the lease can be approved.
    await until(`document.querySelector(".nip-sl")?.dataset.phase === "unlocked"`);
    assert.equal(await b.run(`!!document.querySelector(".nip-cred")`), false);
    assert.deepEqual((await buttons()).slice(0, 3), ["Approve lease", "Deny", "Lock"], `${surface}: Approve lease, Deny, Lock`);
    assert.match(await b.run(`document.querySelector(".nip-sl .nip-clock")?.textContent.trim() ?? ""`), /^\d+:\d\d$/, `${surface}: a live countdown`);
    assert.deepEqual(await leftBehind(CRED), [], `${surface}: the credential left nothing behind`);
    assert.deepEqual(b.said, [], `${surface}: nothing went wrong on the page`);
  }
});

/** A colour as Chrome computes it, as its channels: `rgb()`, `rgba()` or `color(srgb …)` (a mix). */
const channels = (v) => {
  const n = v.match(/-?[\d.]+(?:e-?\d+)?/g).map(Number);
  return v.startsWith("color(") ? n.slice(0, 3).map((x) => Math.round(x * 255)) : n.slice(0, 3);
};
const apart = (a, b) => Math.max(...channels(a).map((x, i) => Math.abs(x - channels(b)[i])));

test("NI-W4: while it unlocks, Unlock keeps its size and holds one spinner in its own ink, never dimmed", async () => {
  for (const surface of ["inbox", "card"]) {
    for (const mode of ["ink", "paper"]) {
      await open({ surface, mode, state: "sl-locked", hold: "unlock" });
      await until(`document.querySelector(".nip-sl")?.dataset.verifier === "session"`);
      await typeCred(CRED);
      const at = `(() => { const r = ${unlockBtn}.getBoundingClientRect(); return [r.width, r.height, r.left].map((x) => Math.round(x * 10) / 10); })()`;
      const before = await b.run(at);
      await b.run(`${unlockBtn}.click()`);
      await until(`!!document.querySelector(".nip-cred-go .u-spin")`);
      // The kit eases a button's opacity as it is enabled: read once that has run.
      await sleep(200);
      assert.deepEqual(await b.run(at), before, `${surface} ${mode}: the same place and size`);
      const seen = await b.run(`(() => { const x = ${unlockBtn}; const ring = x.querySelector(".u-spin > i"); const s = x.querySelector(".u-spin").getBoundingClientRect(); const r = x.getBoundingClientRect(); return { opacity: getComputedStyle(x).opacity, bg: getComputedStyle(x).backgroundColor, ink: getComputedStyle(ring).borderTopColor, icon: getComputedStyle(x.querySelector(":scope > svg")).visibility, words: getComputedStyle(x.querySelector(":scope > span")).visibility, ring: getComputedStyle(ring).visibility, size: s.width, off: Math.abs(s.left + s.width / 2 - r.left - r.width / 2), busy: x.getAttribute("aria-busy"), head: document.querySelector(".nip-states .u-chip").textContent.trim() }; })()`);
      assert.deepEqual({ opacity: seen.opacity, icon: seen.icon, words: seen.words, ring: seen.ring, busy: seen.busy, head: seen.head }, { opacity: "1", icon: "hidden", words: "hidden", ring: "visible", busy: "true", head: "Unlocking" }, `${surface} ${mode}`);
      assert.ok(seen.size >= 16 && seen.off < 1, `${surface} ${mode}: in its middle`);
      assert.ok(apart(seen.ink, seen.bg) > 120, `${surface} ${mode}: the spinner shows on the button: ${seen.ink} on ${seen.bg}`);
    }
  }
});

test("NI-W4: the credential's container takes a tone while the focus is in it: no ring, no border, no shadow", async () => {
  for (const surface of ["inbox", "card"]) {
    for (const mode of ["ink", "paper"]) {
      await open({ surface, mode, state: "sl-locked" });
      await until(`document.querySelector(".nip-sl")?.dataset.verifier === "session"`);
      const look = `(() => { const x = document.querySelector(".nip-cred"); let under = x.parentElement; while (under && /rgba\\(0, 0, 0, 0\\)|transparent/.test(getComputedStyle(under).backgroundColor)) under = under.parentElement; const c = getComputedStyle(x); const i = getComputedStyle(x.querySelector("input")); return { bg: c.backgroundColor, under: getComputedStyle(under ?? document.body).backgroundColor, flat: [c.borderTopWidth, c.boxShadow, c.outlineStyle, i.outlineStyle, i.boxShadow] }; })()`;
      const rest = await b.run(look);
      await b.run(`document.querySelector(".nip-cred-in").focus()`);
      await sleep(250);
      const on = await b.run(look);
      assert.ok(apart(on.bg, rest.bg) >= 8, `${surface} ${mode}: a step you can see: ${rest.bg} to ${on.bg}`);
      assert.ok(apart(on.bg, on.under) >= 8, `${surface} ${mode}: never the tone it sits on: ${on.bg} on ${on.under}`);
      assert.deepEqual(on.flat, ["0px", "none", "none", "none", "none"], `${surface} ${mode}: flat`);
    }
  }
});

test("NI-W4: on a phone the countdown stands beside its state, each fact on one line with its label, the credential on one line", async () => {
  await b.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  try {
    for (const surface of ["inbox", "card"]) {
      for (const state of ["sl-unlocked", "sl-active"]) {
        await open({ surface, state });
        await until(`!!document.querySelector(".nip-sl .nip-clock")`);
        const [state0, clock] = await b.run(`[document.querySelector(".nip-states > .u-chip"), document.querySelector(".nip-clock")].map((x) => Math.round(x.getBoundingClientRect().top))`);
        assert.equal(clock, state0, `${surface} ${state}: the clock is on its state's line`);
      }
      await open({ surface, state: "sl-locked" });
      await until(`!!document.querySelector(".nip-cred")`);
      const rows = await b.run(`[...document.querySelectorAll(".nip-kv > div")].map((d) => [d.querySelector("dt"), d.querySelector("dd")].map((x) => Math.round(x.getBoundingClientRect().top)))`);
      assert.ok(rows.length >= 5 && rows.every(([k, v]) => k === v), `${surface}: ${J(rows)}`);
      const line = await b.run(`[...document.querySelectorAll(".nip-cred-r > *")].map((x) => { const r = x.getBoundingClientRect(); return Math.round(r.top + r.height / 2); })`);
      assert.equal(new Set(line).size, 1, `${surface}: the field, Show and Unlock on one line: ${J(line)}`);
      assert.ok(await b.run(`document.querySelector(".nip-cred-in").getBoundingClientRect().width >= 96`), `${surface}: room to type`);
      assert.equal(await b.run(`document.querySelector(".nip-cred-eye").getAttribute("aria-label")`), "Show master password", `${surface}: Show keeps its name`);
      assert.equal(await b.run(`document.documentElement.scrollWidth <= innerWidth`), true, `${surface}: nothing sideways`);
    }
  } finally {
    await b.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  }
});

test("NI-W4: a refused unlock empties the field too, and says so; OpenBao asks for its unlock token", async () => {
  await open({ surface: "inbox", state: "sl-locked", refuse: "unlock" });
  await until(`document.querySelector(".nip-sl")?.dataset.verifier === "session"`);
  await typeCred(CRED);
  await b.run(`${unlockBtn}.click()`);
  await until(`!!document.querySelector(".nip-sl .nip-why[role=alert]")`);
  assert.equal(await b.run(`document.querySelector(".nip-cred-in").value`), "", "emptied on a refusal");
  assert.equal(await b.run(`${unlockBtn}.disabled`), true, "Unlock waits for the credential again");
  assert.equal(await b.run(`document.querySelector(".nip-sl").dataset.phase`), "locked");
  assert.deepEqual(await leftBehind(CRED), []);
  // Said with the field it is about, which names it; typed again, it goes.
  assert.equal(await b.run(`(() => { const w = document.querySelector(".nip-cred > .nip-why[role=alert]"); const i = document.querySelector(".nip-cred-in"); return !!w && i.getAttribute("aria-describedby") === w.id && i.getAttribute("aria-invalid") === "true"; })()`), true);
  await typeCred(CRED);
  await until(`!document.querySelector(".nip-sl .nip-why")`);
  assert.equal(await b.run(`document.querySelector(".nip-cred-in").hasAttribute("aria-invalid")`), false);

  await open({ surface: "inbox", state: "sl-openbao" });
  await until(`!!document.querySelector(".nip-cred label")`);
  assert.equal(await b.run(`document.querySelector(".nip-cred label").textContent.trim()`), "Unlock token");
  assert.deepEqual(b.said, []);
});

test("NI-W4: a hub that does not offer the unlock per lease is never asked for one: no field, Cannot unlock yet, nothing sent", async () => {
  for (const surface of ["inbox", "card"]) {
    await open({ surface, state: "sl-locked", hub: "hidden" });
    await until(`!!document.querySelector(".nip-sl .nip-who")`);
    assert.equal(await b.run(`!!document.querySelector(".nip-cred")`), false, `${surface}: no credential is asked for`);
    const words = await b.run(`document.querySelector(".nip-sl .nip-who").textContent`);
    assert.ok(words.includes("Cannot unlock yet") && !words.includes("Auto-locks after approval"), `${surface}: ${words}`);
    assert.equal(await b.run(`[...document.querySelectorAll(".nip-sl .nip-acts button")].find((x) => x.textContent.trim() === "Approve lease")?.disabled`), true, `${surface}: nothing to approve`);
    assert.ok((await buttons()).includes("Deny"), `${surface}: still deniable`);
    assert.ok((await sent()).every(([c]) => c !== "integration.secret_lease_unlock"), `${surface}: nothing sent`);
    // Before a hub has said anything: no field yet, and nothing said of a hub that may well offer it.
    await open({ surface, state: "sl-locked", hub: "silent" });
    await until(`!!document.querySelector(".nip-sl .nip-who")`);
    assert.equal(await b.run(`!!document.querySelector(".nip-cred")`), false, `${surface}: none before a welcome`);
    assert.ok(!(await b.run(`document.querySelector(".nip-sl .nip-who").textContent`)).includes("Cannot unlock yet"), surface);
  }
});

test("NI-W4: on an ask answered already the vault's credential is never asked for: no field, no Approve; one half typed goes with its field", async () => {
  const late = `document.querySelector(".nip-sl").textContent.includes("The vault can't be unlocked once an ask is answered.")`;
  for (const surface of ["inbox", "card"]) {
    await open({ surface, state: "sl-locked", ask: "answered" });
    await until(late);
    assert.equal(await b.run(`!!document.querySelector(".nip-cred")`), false, `${surface}: no credential is asked for`);
    assert.ok(!(await b.run(`document.querySelector(".nip-sl .nip-who").textContent`)).includes("Auto-locks after approval"), `${surface}: no approval is promised`);
    const said = await buttons();
    assert.ok(said.includes("Deny") && !said.includes("Approve lease"), `${surface}: ${said}`);

    // Answered elsewhere while it is typed: the field goes, and what was in it; back open, it is empty.
    await open({ surface, state: "sl-locked" });
    await until(`!!document.querySelector(".nip-cred-in")`);
    await typeCred(CRED);
    assert.equal(await b.run(`${unlockBtn}.disabled`), false, surface);
    await b.run(`(globalThis.__nipAsk("answered"), true)`);
    await until(`!document.querySelector(".nip-cred") && ${late}`);
    assert.deepEqual(await leftBehind(CRED), [], `${surface}: nothing of it left`);
    await b.run(`(globalThis.__nipAsk("open"), true)`);
    await until(`!!document.querySelector(".nip-cred-in")`);
    assert.equal(await b.run(`document.querySelector(".nip-cred-in").value`), "", `${surface}: never put back`);
    assert.equal(await b.run(`${unlockBtn}.disabled`), true, surface);
    assert.ok((await sent()).every(([c]) => c !== "integration.secret_lease_unlock"), `${surface}: nothing sent`);
  }
  assert.deepEqual(b.said, []);
});

test("NI-W4: a native shell still proves its owner (Face ID) before the credential goes", async () => {
  await open({ surface: "inbox", state: "sl-locked", bio: "face" });
  await until(`document.querySelector(".nip-sl")?.dataset.verifier === "biometric"`);
  assert.ok((await b.run(`document.querySelector(".nip-cred").textContent`)).includes("Face ID"), "the device's check, as a chip");
  assert.equal(await b.run(`${unlockBtn}.getAttribute("aria-label")`), "Unlock with Face ID");
  await typeCred(CRED);
  await b.run(`${unlockBtn}.click()`);
  await until(`globalThis.__nip.sent.some(([c]) => c === "integration.secret_lease_unlock")`);
  const [, args] = (await sent()).find(([c]) => c === "integration.secret_lease_unlock");
  assert.deepEqual(args, { ask: "ask_lab", part: "p1", credential: CRED, verified_via: "face_id" });
  assert.deepEqual(await leftBehind(CRED), []);
});

test("NI-W4: approved, the vault reads locked again beside the lease's countdown and Revoke; settled, its one word", async () => {
  for (const surface of ["inbox", "card"]) {
    await open({ surface, state: "sl-active" });
    await until(`document.querySelector(".nip-sl")?.dataset.phase === "active"`);
    const who = await b.run(`document.querySelector(".nip-sl .nip-who").textContent`);
    assert.ok(who.includes("Vault locked"), `${surface}: Vault locked`);
    assert.ok(!who.includes("Auto-locks after approval"), `${surface}: no auto-lock chip once answered`);
    assert.match(await b.run(`document.querySelector(".nip-sl .nip-clock")?.textContent.trim() ?? ""`), /^\d+:\d\d$/, `${surface}: the lease's countdown`);
    const bs = await buttons();
    assert.ok(bs.includes("Revoke"), `${surface}: Revoke`);
    assert.ok(!bs.includes("Lock") && !bs.includes("Lock vault"), `${surface}: nothing to lock: the vault locked itself`);
    assert.equal(await b.run(`!!document.querySelector(".nip-cred")`), false, `${surface}: no credential field once answered`);
    for (const [state, word] of [["sl-used", "Used"], ["sl-expired", "Expired"], ["sl-revoked", "Revoked"], ["sl-denied", "Denied"]]) {
      await open({ surface, state });
      await until(`!!document.querySelector(".nip-sl .nip-done .u-chip")`);
      assert.equal(await b.run(`document.querySelector(".nip-sl .nip-done .u-chip").textContent.trim()`), word, `${surface} ${state}`);
    }
    assert.deepEqual(b.said, [], `${surface}: nothing went wrong on the page`);
  }
});

test("NI-P3-C: a lease's unlock, Approve and Lock are the owner's alone; any member may deny it", async () => {
  // The part's own actions (a card's Discuss and Dismiss stand in the same row, after them), and the credential's field.
  const own = () => b.run(`[...document.querySelectorAll(".nip-sl .nip-acts > button")].map((x) => x.textContent.trim())`);
  const trail = () => b.run(`[...document.querySelectorAll(".nip-sl .nip-acts > .ask-trail button")].map((x) => x.textContent.trim())`);
  // The last of the facts, over the answers, and whether the head promises the vault locks again.
  const last = () => b.run(`[...(document.querySelector(".nip-sl .nip-kv > div:last-child")?.children ?? [])].map((x) => x.textContent.trim())`);
  const auto = () => b.run(`!!document.querySelector(".nip-sl .nip-auto")`);
  for (const surface of ["inbox", "card"]) {
    const after = surface === "card" ? ["Discuss", "Dismiss"] : [];
    const drawn = async (state, role, actions, field, hub = "") => {
      const at = `${surface} ${state} ${role} ${hub}`;
      await open({ surface, state, role, ...(hub ? { hub } : {}) });
      await until(`document.querySelector(".nip-sl")?.dataset.verifier === "session"`);
      assert.deepEqual(await own(), actions, at);
      assert.deepEqual(await trail(), after, `${at}: the row's ways out`);
      assert.equal(await b.run(`!!document.querySelector(".nip-cred")`), field, `${at}: the credential's field`);
      if (role === "member") assert.deepEqual(await last(), ["Approver", "Bea"], `${at}: who approves`);
      else assert.equal((await last())[0], "Reason", `${at}: the owner is not told who approves`);
      assert.equal(await auto(), role === "owner" && !hub, `${at}: the auto-lock chip is the owner's`);
      assert.deepEqual(b.said, [], `${at}: nothing went wrong on the page`);
    };
    await drawn("sl-locked", "owner", ["Deny"], true);
    await drawn("sl-unlocked", "owner", ["Approve lease", "Deny", "Lock"], false);
    await drawn("sl-locked", "member", ["Deny"], false);
    // A hub that offers no unlock: the owner's Approve waits, disabled; nobody else reads one.
    await drawn("sl-locked", "owner", ["Approve lease", "Deny"], false, "hidden");
    await drawn("sl-locked", "member", ["Deny"], false, "hidden");
    // An unlock the owner made does not open Approve to anyone else.
    await drawn("sl-unlocked", "member", ["Deny"], false);
    await press("Deny");
    await until(`globalThis.__nip.sent.length > 0`);
    await sleep(200);
    const all = await sent();
    assert.deepEqual(all.map(([c, a]) => [c, a.ask, a.part, a.value]), [["ask.answer", "ask_lab", "p1", { kind: "no" }]], `${surface}: the member's no, alone`);
  }
  // On a phone's card Deny is alone on its line, and Discuss and Dismiss end it, for the owner and for anyone else.
  await b.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  try {
    for (const [state, role] of [["sl-locked", "owner"], ["sl-locked", "member"], ["sl-unlocked", "member"]]) {
      await open({ surface: "card", state, role });
      await until(`document.querySelector(".nip-sl")?.dataset.verifier === "session"`);
      const mids = await b.run(`[...document.querySelectorAll(".nip-sl .nip-acts button")].map((x) => { const r = x.getBoundingClientRect(); return Math.round(r.top + r.height / 2); })`);
      assert.equal(mids.length, 3, `${state} ${role}: Deny, Discuss, Dismiss`);
      assert.ok(Math.max(...mids) - Math.min(...mids) <= 1, `${state} ${role}: on one line: ${J(mids)}`);
      assert.equal(await b.run(`document.documentElement.scrollWidth <= innerWidth`), true, `${state} ${role}: nothing sideways`);
    }
  } finally {
    await b.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  }
});

test("NI-P3-C: while this member's own row is still unread, an open vault's Approve keeps its place, disabled, and Deny never moves", async () => {
  const row = () => b.run(`[...document.querySelectorAll(".nip-sl .nip-acts > button")].map((x) => { const r = x.getBoundingClientRect(); return { says: x.textContent.trim(), off: x.disabled, left: Math.round(r.left), top: Math.round(r.top) }; })`);
  const deny = (r) => r.find((x) => x.says === "Deny");
  for (const width of [1440, 390]) {
    await b.send("Emulation.setDeviceMetricsOverride", { width, height: width === 390 ? 844 : 900, deviceScaleFactor: 1, mobile: false });
    try {
      for (const surface of ["inbox", "card"]) {
        const at = `${surface} ${width}`;
        const unread = async (state) => {
          await open({ surface, state, role: "unread" });
          await until(`document.querySelector(".nip-sl")?.dataset.verifier === "session"`);
          return row();
        };
        const before = await unread("sl-unlocked");
        assert.deepEqual(before.map((x) => [x.says, x.off]), [["Approve lease", true], ["Deny", false]], `${at}: held, disabled`);
        await b.run(`(globalThis.__nipRole("owner"), true)`);
        await until(`document.querySelector(".nip-sl .nip-acts > button")?.disabled === false`);
        const owner = await row();
        assert.deepEqual(owner.map((x) => x.says), ["Approve lease", "Deny", "Lock"], at);
        assert.deepEqual([deny(owner).left, deny(owner).top], [deny(before).left, deny(before).top], `${at}: Deny stays where it was`);

        // Not the owner after all: Approve goes, and who approves is said.
        await unread("sl-unlocked");
        await b.run(`(globalThis.__nipRole("member"), true)`);
        await until(`document.querySelector(".nip-sl .nip-kv > div:last-child")?.textContent.includes("Bea")`);
        assert.deepEqual((await row()).map((x) => x.says), ["Deny"], at);

        // Locked, nothing is held: the credential's field is what comes, over Deny.
        assert.deepEqual((await unread("sl-locked")).map((x) => x.says), ["Deny"], `${at}: locked`);
        assert.deepEqual(b.said, [], `${at}: nothing went wrong on the page`);
      }
    } finally {
      await b.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    }
  }
});

test("a lab that never draws says why: the page's state, its pending and failed requests, its server and its browser", async () => {
  // A page as the lab's, whose module never comes, beside one that is refused and an error said.
  const held = createServer((req, res) => {
    if (req.url.startsWith("/never.js")) return;
    if (req.url.startsWith("/gone.js")) return res.writeHead(504).end();
    res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><div id="root"></div><script>console.error("said by the page")</script><script src="/gone.js"></script><script src="/never.js"></script>`);
  });
  await new Promise((r) => held.listen(0, "127.0.0.1", r));
  const at = `http://127.0.0.1:${held.address().port}`;
  let own;
  try {
    own = await browser();
    const { watch } = own;
    // Each step ends on what the browser has told of, never on a time a busy machine would miss. The two waits for
    // the lab and the launch before them (LAUNCH_MS) add up to under the runner's 180 s, so slow ones still say why.
    const held504 = () => !!watch.loader && watch.asked.size === 1 && watch.failed.length > 0 && watch.said.length > 0 && watch.logs.length > 0;
    const stuck = await openLab(own, `${at}/`, { what: "the held page", ms: 40_000, lookMs: 15_000, enough: held504 }).then(() => null, (e) => e.message);
    assert.match(stuck, /^the lab did not draw the held page in \d+ ms\n/);
    assert.match(stuck, /page: document\.readyState loading, children of #root 0, at http/);
    assert.match(stuck, /pending requests \(1\): GET \S+\/never\.js \[no response, \d+ ms\]/);
    assert.match(stuck, /failed requests \(1\): GET \S+\/gone\.js \[HTTP 504\]/);
    assert.match(stuck, /lab server: HTTP 200 in \d+ ms/);
    assert.match(stuck, /page errors \(1\): said by the page/);
    assert.match(stuck, /browser log \(\d+\): .*504/);
    assert.match(stuck, /browser: connected/);

    // The page's process gone as it loads: said then, not after the wait.
    let over = false;
    const opening = openLab(own, `${at}/`, { ms: 40_000 }).then(() => null, (e) => e.message).finally(() => (over = true));
    while (!held504() && !over) await sleep(20);
    await own.send("Page.crash", {}, { timeoutMs: 1_000 }).catch(() => {});
    const crashed = await opening;
    assert.match(crashed, /browser: the page crashed/);
    assert.match(crashed, /document\.readyState not read: the page crashed/);
    assert.ok(Number(crashed.match(/ in (\d+) ms\n/)[1]) < 40_000, crashed);

    // The browser killed: a command it had not answered (a crashed page answers none) is rejected, as is one sent after.
    const asked = assert.rejects(own.send("Runtime.evaluate", { expression: "1" }, { timeoutMs: 60_000 }), /^Error: Runtime\.evaluate \(id \d+\): the browser's debugging socket (closed|failed)/);
    own.close("SIGKILL");
    await asked;
    await assert.rejects(own.send("Runtime.evaluate", { expression: "1" }), /the browser's debugging socket (closed|failed)/);
    assert.equal(own.pending(), 0);
  } finally {
    own?.close();
    held.closeAllConnections();
    await new Promise((r) => held.close(r));
  }
});
