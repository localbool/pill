// What Settings, the secret form and an HTML view say of a failure in two sentences keeps its last full stop, as the
// hub's own two do (`endStop`, shell/refusals.ts): read off the functions that say it, and off the source of the
// screens that write it in place, whose every two-sentence text is read so a new one is held to the same.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { SECRET_FORM, asEnglish } from "./i18n-english.mjs";
import { load } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const H = await load("settings/harnessAuth");
const A = await load("settings/authModel");
const { endStop } = await load("shell/refusals");

/** Every fixed text a source writes (its strings, its templates with nothing put in, its JSX words), comments left out. */
function texts(path) {
  const file = ts.createSourceFile(path, asEnglish(readFileSync(resolve(SRC, path), "utf8"), path.startsWith("secret-form/") ? SECRET_FORM : {}), ts.ScriptTarget.ES2022, true, path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out = [];
  const walk = (n) => {
    if (ts.isStringLiteralLike(n) || ts.isJsxText(n)) out.push(n.text.trim().replace(/\s+/g, " "));
    ts.forEachChild(n, walk);
  };
  walk(file);
  return out;
}
const TWO = /[a-z)]\. [A-Z]/;
const count = (path, words) => texts(path).filter((t) => t === words).length;

test("pill-router's two-sentence refusals end with their full stop, on every screen that says them", () => {
  const said = [
    ["pill-router's TLS certificate was not trusted (UnknownIssuer)", "pill-router's certificate isn't trusted. Add its CA to the system certificates on the hub's machine and restart the hub, or use http:// on a private network."],
    ["pill-router's TLS certificate does not match this address (NotValidForName)", "pill-router's certificate isn't for this address. Use one whose subjectAltName lists this host or IP."],
    ["pill-router's TLS certificate is a CA certificate (CaUsedAsEndEntity)", "pill-router shows a CA certificate as its own. Serve a server certificate signed by that CA."],
    ["pill-router's TLS certificate is expired or not yet valid", "pill-router's certificate has expired or isn't valid yet. Renew it on pill-router."],
    ["pill-router did not speak TLS at this https:// address", "Nothing speaks TLS at this https:// address. Use http:// on this machine, your private network or your tailnet."],
    ["pill-router's TLS handshake failed: BadSignature", "pill-router's TLS handshake failed. Check its certificate, or use http:// on a private network."],
    ["pill-router answered 302 with a redirect", "pill-router sent a redirect. Give the address it answers at."],
  ];
  for (const [hub, words] of said) {
    assert.equal(H.routerWords(hub), words, hub);
    assert.equal(H.routerRefusal(hub, "Fallback"), words, hub);
    assert.equal(H.probeWords({ status: { ok: false, cause: hub } }).words, words, hub);
    // The rule a hub's own words are held to leaves it as it is.
    assert.equal(endStop(words), words, words);
  }
  // One sentence is said without a stop, as every short line is.
  assert.equal(H.routerWords("pill-router did not answer in time"), "pill-router didn't answer in time");
});

test("a sign-in's and a provider's two-sentence refusals end with their full stop", () => {
  assert.equal(A.deviceWords("lapsed"), "The code expired. Start again.");
  assert.deepEqual(A.providerRefusal({ rejected: { why: "signed_out" } }), { field: "form", words: "Couldn't reach your hub. Try again." });
  assert.deepEqual(A.providerRefusal({ rejected: { why: "key_refused", retry_later: true } }), { field: "address", words: "Couldn't reach it. Try again in a moment." });
});

test("the screens that write a two-sentence refusal in place give it its full stop", () => {
  // [source, its words, how many times it writes them]
  for (const [path, words, times] of [
    ["settings/Auth.tsx", "Couldn't reach your hub. Try again.", 3],
    ["settings/VaultAdd.tsx", "Not sent. Enter it again.", 1],
    ["settings/VaultEntry.tsx", "Not sent. Enter it again.", 2],
    ["secret-form/SecretForm.tsx", "Not sent. Enter it again.", 1],
    ["settings/PillRouter.tsx", "Couldn't test it. Check the address.", 1],
    ["viz/HtmlView.tsx", "Not sent. Try again.", 2],
  ]) {
    assert.equal(count(path, words), times, `${path}: ${words}`);
    assert.equal(count(path, words.slice(0, -1)), 0, `${path}: ${words} without its stop`);
  }
  // And no other two-sentence text in them is left without one.
  for (const path of ["settings/Auth.tsx", "settings/authModel.ts", "settings/harnessAuth.ts", "settings/PillRouter.tsx", "settings/VaultAdd.tsx", "settings/VaultEntry.tsx", "secret-form/SecretForm.tsx", "viz/HtmlView.tsx"]) {
    const all = texts(path);
    assert.ok(all.length > 20, `${path}: its texts read (${all.length})`);
    assert.deepEqual(all.filter((t) => TWO.test(t) && !/[.!?…:]$/.test(t)), [], path);
  }
});
