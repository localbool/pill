// The vault's typed secrets in the app (VC-3): the `/secret` page's link taken out of the address before anything is
// drawn, and read whole; a `secret` part's kind, label and fields as its card draws them; and guards on the source that
// keep a value out of every place it must never reach (storage, the outbox, a log, a signal).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, "../src");
const src = (p) => readFileSync(resolve(SRC, p), "utf8");
const code = (p) => src(p).replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");

const L = await load("home/relayLink");
const W = await load("asks/secretWords");
const FW = await load("secret-form/words");

const KEY = "A".repeat(42) + "Q";
const HUB = "abcdefghijklmnopqrstuvwxyz234567";

test("the /secret page takes its link out of the address at once, and reads it whole", () => {
  assert.ok(L.isSecretPath("/secret"));
  assert.ok(L.isSecretPath(`/secret/${HUB}`));
  assert.ok(!L.isSecretPath("/secrets"));
  assert.ok(!L.isSecretPath("/pair/x"));
  const replaced = [];
  const got = L.takeSecretLink(
    { pathname: "/secret", search: `?relay=https%3A%2F%2Fpill.link&hub=${HUB}&mode=paper`, hash: `#k=${KEY}&t=sit_0123456789abcdef`, href: "", origin: "https://app.pill.link" },
    (u) => replaced.push(u),
  );
  assert.deepEqual(got, { relay: "https://pill.link", hub: HUB, k: KEY, t: "sit_0123456789abcdef", origin: "https://app.pill.link" });
  assert.deepEqual(replaced, ["https://app.pill.link/secret?mode=paper"], "no fragment, no relay, no hub: any other query kept");
  // Opened straight at the hub's own address, the hub id in the path.
  const direct = L.takeSecretLink({ pathname: `/secret/${HUB}`, search: "", hash: `#k=${KEY}&t=sit_0123456789abcdef`, href: "", origin: "https://relay.example.org" }, () => {});
  assert.equal(direct.hub, HUB);
  // The form's own origin (`secrets.pill.link/<hub>`): pill.link unless the query names another relay; the path stays.
  const own = [];
  const hosted = L.takeSecretLink({ pathname: `/${HUB}`, search: "", hash: `#k=${KEY}&t=sit_0123456789abcdef`, href: "", origin: "https://secrets.pill.link" }, (u) => own.push(u), { defaultRelay: "https://pill.link" });
  assert.deepEqual(hosted, { relay: "https://pill.link", hub: HUB, k: KEY, t: "sit_0123456789abcdef", origin: "https://secrets.pill.link" });
  assert.deepEqual(own, [`https://secrets.pill.link/${HUB}`]);
  const other = L.takeSecretLink({ pathname: `/${HUB}`, search: "?relay=https%3A%2F%2Frelay.example.org", hash: `#k=${KEY}&t=x`, href: "", origin: "https://secrets.pill.link" }, () => {}, { defaultRelay: "https://pill.link" });
  assert.equal(other.relay, "https://relay.example.org", "a named relay is kept, for the form to confirm");
  // No fragment: nothing taken, the address left alone.
  const none = [];
  assert.equal(L.takeSecretLink({ pathname: "/secret", search: "", hash: "", href: "", origin: "https://app.pill.link" }, (u) => none.push(u)), null);
  assert.deepEqual(none, []);
  // A browser refusing the address: the link is still read.
  assert.ok(L.takeSecretLink({ pathname: "/secret", search: "", hash: `#k=${KEY}&t=x`, href: "", origin: "https://app.pill.link" }, () => { throw new Error("refused"); }));
});

test("main.tsx takes a secret link before it looks for a pairing link", () => {
  const main = code("main.tsx");
  const at = main.indexOf("if (isSecretPage(location))");
  assert.ok(at > 0, "main routes /secret");
  assert.ok(at < main.indexOf("const c = await config();"), "before config() reads the fragment as a pairing link");
  assert.ok(main.indexOf("takeSecretLink(location", at) < main.indexOf('await import("./secret-form/SecretForm")', at), "the link leaves the address before the form's chunk is even asked for");
});

test("a secret part's kind, label and fields", () => {
  const s = W.secretSpec({ name: "TRAVEL_CARD", secret_kind: "card", label: "Travel card", fields: [] });
  assert.equal(s.kind, "card");
  assert.equal(s.label, "Travel card");
  assert.ok(W.isTypedSecret(s));
  assert.equal(W.secretQuestion(s), "Add a card: Travel card");
  const plain = W.secretSpec({ name: "github-token" });
  assert.equal(plain.kind, "generic");
  assert.ok(!W.isTypedSecret(plain));
  assert.equal(W.secretQuestion(plain), "Add the secret github-token");
  assert.ok(!W.isTypedSecret(W.secretSpec({ name: "k", secret_kind: "api_key" })), "an API key stays one sealed field");
  assert.equal(W.secretSpec({ name: "x", secret_kind: "nonsense" }).kind, "generic");
  assert.equal(FW.saveWord("card"), "Save card");
  assert.equal(FW.expiresWords(Date.now() + 14 * 60_000 + 5_000), "14 min left");
  assert.equal(FW.expiresWords(Date.now() - 1), "Expired");
});

test("no value is kept: no storage, no console, no outbox, no value in a signal", () => {
  const files = [...readdirSync(resolve(SRC, "secret-form")).map((f) => `secret-form/${f}`), "settings/VaultAdd.tsx", "settings/VaultEntry.tsx", "settings/VaultAccess.tsx", "settings/VaultList.tsx", "settings/VaultSection.tsx", "settings/vaultParts.tsx"];
  for (const f of files) {
    const text = code(f);
    for (const bad of ["localStorage", "sessionStorage", "indexedDB", "console.", "disk", "drafts", "held("]) assert.ok(!text.includes(bad), `${f} names ${bad}`);
  }
  // The typed fields keep their values in the DOM alone: no signal is ever set from a field's value.
  const fields = code("secret-form/TypedSecretFields.tsx");
  assert.ok(!/set\w*\([^)]*\.value\)/.test(fields.replace(/el\.value = |other\.value = /g, "")), "a field's value is never put in a signal");
  assert.match(fields, /wipe\(\) \{[\s\S]*?el\.value = ""/, "wipe empties every field");
  assert.match(fields, /onCleanup\(\(\) => \{\s*for \(const el of els\.values\(\)\) el\.value = ""/, "a field gone from the page is emptied");
  // The form empties its fields as the press is taken, before it waits for the hub.
  const form = code("secret-form/SecretForm.tsx");
  const sendAt = form.indexOf("const send = async");
  assert.ok(sendAt > 0 && form.indexOf("fields?.wipe();", sendAt) < form.indexOf("await intake.submit(", sendAt), "fields wiped before the send is awaited");
  // A card's fields carry the browser's own card autofill names.
  for (const ac of ['"cc-number"', '"cc-exp"', '"cc-csc"', '"cc-name"']) assert.ok(fields.includes(ac), `card autofill ${ac}`);
});

test("the vault's owner-only commands are sent as the wiki names them", () => {
  const v = ["VaultAdd", "VaultEntry", "VaultAccess", "VaultList", "VaultSection"].map((f) => code(`settings/${f}.tsx`)).concat(code("settings/vaultWrites.ts")).join("\n");
  for (const c of ['"secret.save"', '"secret.delete"', '"secret.set_policy"']) assert.ok(v.includes(c), c);
  assert.ok(!v.includes('read("secret.'), "a value is never read back");
  // Statuses as chips and rows, never a sentence fragment like "Used by".
  for (const bad of ["Used by", "Not used yet", "·"]) assert.ok(!v.includes(bad), bad);
});

test("the static host never caches the secret form", () => {
  const h = readFileSync(resolve(HERE, "../public/_headers"), "utf8");
  assert.match(h, /^\/secret\n  Cache-Control: no-store/m);
  assert.match(h, /^\/secret\/\*\n  Cache-Control: no-store/m);
});

test("a secret link never enters the pairing flow: opened, pasted or scanned, in every shape (Review 1 P2-1, P2-2)", async () => {
  const SIT = "sit_" + "0123456789abcdef".repeat(4);
  const PD = "pd_0123456789abcdef";
  const secretHash = `#k=${KEY}&t=${SIT}`;
  const pairHash = `#k=${KEY}&t=${PD}`;
  const D = await load("platform/deepLink");
  const here = { href: "https://app.pill.link/", origin: "https://app.pill.link" };
  // Every shape of a secret link: the app's own /secret (any case), a relay's /secret/<hub>, the form's own origin, and
  // any address at all whose fragment holds an intake token.
  const shapes = [
    `https://app.pill.link/secret?relay=https%3A%2F%2Fpill.link&hub=${HUB}${secretHash}`,
    `https://app.pill.link/Secret?relay=https%3A%2F%2Fpill.link&hub=${HUB}${pairHash}`,
    `https://pill.link/secret/${HUB}${pairHash}`,
    `https://secrets.pill.link/${HUB}${pairHash}`,
    `https://app.pill.link/connect?relay=https%3A%2F%2Fpill.link&hub=${HUB}${secretHash}`,
    `https://pill.link/pair/${HUB}${secretHash}`,
    `https://hub.example.com/${secretHash}`,
    `https://hub.example.com/secret#k=hpk_0123456789abcdef0123&t=${PD}`,
  ];
  for (const text of shapes) {
    assert.ok(L.secretAddress(text), `secretAddress: ${text}`);
    assert.equal(L.pastedRelayLink(text), null, `pastedRelayLink: ${text}`);
    assert.equal(L.pairingLinkIn(text, here), null, `linkIn (Sign-in paste): ${text}`);
    assert.equal(D.parsePairingText(text), null, `parsePairingText (scanned): ${text}`);
    const u = new URL(text);
    const replaced = [];
    assert.equal(L.takeOpenedLink({ pathname: u.pathname, search: u.search, hash: u.hash, href: text, origin: u.origin }, (x) => replaced.push(x)), null, `takeOpenedLink: ${text}`);
    assert.deepEqual(replaced, [], `the pairing reader never rewrites a secret link's address: ${text}`);
    assert.ok(L.isSecretPage({ pathname: u.pathname, hash: u.hash, origin: u.origin }), `main.tsx routes it to the form: ${text}`);
  }
  // A pairing link is still one, opened, pasted or scanned.
  const pair = `https://pill.link/pair/${HUB}${pairHash}`;
  assert.ok(!L.secretAddress(pair));
  assert.ok(L.pairingLinkIn(pair, here));
  assert.ok(L.takeOpenedLink({ pathname: "/", search: `?relay=https%3A%2F%2Fpill.link&hub=${HUB}`, hash: pairHash, href: "", origin: "https://app.pill.link" }, () => {}), "the root's /#k=… still pairs");
  assert.equal(L.pastedRelayLink(`https://app.pill.link/connect?relay=https%3A%2F%2Fpill.link&hub=${HUB}${pairHash}`), `https://pill.link/pair/${HUB}${pairHash}`);
  assert.equal(D.parsePairingText(`https://hub.example.com/#k=hpk_0123456789abcdef0123&t=${PD}`)?.kind, "pair");
  // The sign-in page's paste is that same reader.
  assert.match(code("home/SignIn.tsx"), /return pairingLinkIn\(typed, location, withScheme\);/);
});

test("a secret link cut short still leaves the address (Review 1 M2)", () => {
  for (const hash of [`#t=sit_${"0".repeat(64)}`, `#k=${KEY}`, "#garbage"]) {
    const replaced = [];
    assert.equal(L.takeSecretLink({ pathname: "/secret", search: "?mode=paper", hash, href: "", origin: "https://app.pill.link" }, (u) => replaced.push(u)), null, hash);
    assert.deepEqual(replaced, ["https://app.pill.link/secret?mode=paper"], `${hash}: stripped all the same`);
  }
  const none = [];
  L.takeSecretLink({ pathname: "/secret", search: "", hash: "", href: "", origin: "https://app.pill.link" }, (u) => none.push(u));
  assert.deepEqual(none, [], "no fragment, nothing to strip");
});

test("validation is the form's own, never the browser's popup (Visual Audit, card errors)", () => {
  const fields = code("secret-form/TypedSecretFields.tsx");
  assert.ok(!/^\s*required:\s*f\.required,\s*$/m.test(fields), "no native required on an input: the browser's popup would stand over the form");
  assert.match(fields, /"aria-required": f\.required/);
  assert.ok(!/type=\{?["'](password|url|email)["']/.test(fields), "no field type the browser validates or offers to keep");
  for (const f of ["secret-form/SecretForm.tsx", "settings/VaultAdd.tsx"]) assert.match(code(f), /<form\s+class="v[ft][-\w]*"\s+novalidate/, `${f}: novalidate`);
});
