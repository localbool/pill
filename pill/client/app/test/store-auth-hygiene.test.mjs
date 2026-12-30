// Wave M-Store-2 (B1, A9): the client names no provider's internal endpoint (the hub's descriptors alone do,
// `pill/providers/*.json`, sent by `providers.list`, and the hub fills an empty address on `account.add`), Settings
// says nothing of a provider suspending an account, and the bundled phone app never reloads itself into a "newer"
// app. Read from the source, with no page.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const read = (p) => readFileSync(resolve(SRC, p), "utf8");
const auth = read("settings/Auth.tsx");

/** One static subscription's source, by its id. */
const sub = (id) => {
  const at = auth.indexOf(`id: "${id}",`);
  assert.ok(at > 0, id);
  return auth.slice(at, auth.indexOf("\n  },", at));
};

test("the static subscriptions leave Antigravity's and Codex's addresses to the hub", () => {
  assert.doesNotMatch(auth, /daily-cloudcode-pa\.googleapis\.com/);
  assert.doesNotMatch(auth, /chatgpt\.com\/backend-api\/codex/);
  assert.match(sub("google-antigravity"), /address: "",/);
  assert.match(sub("codex"), /address: "",/);
  // Antigravity still signs in through Google, its format and harness kept.
  assert.match(sub("google-antigravity"), /format: "gemini",/);
  assert.match(sub("google-antigravity"), /harness: \["antigravity"\],/);
  assert.match(sub("google-antigravity"), /signIn: "oauth",/);
  // An account is never matched to a subscription by an empty address.
  assert.match(auth, /str\(a\.address\) \? subs\.find\(\(s\) => !!s\.address && s\.address === str\(a\.address\)\) : undefined/);
  // The hub's descriptors still name both.
  const providers = resolve(SRC, "../../../providers");
  assert.equal(JSON.parse(readFileSync(resolve(providers, "google-antigravity.json"), "utf8")).address, "https://daily-cloudcode-pa.googleapis.com");
  assert.equal(JSON.parse(readFileSync(resolve(providers, "codex.json"), "utf8")).address, "https://chatgpt.com/backend-api/codex");
});

test("no warning that a provider may suspend an account", () => {
  assert.doesNotMatch(auth, /may suspend/);
  assert.doesNotMatch(auth, /acx-risk/);
  assert.doesNotMatch(read("design/app.css"), /acx-risk/);
});

test("the phone app never reloads itself into a newer app: Update ready and the reload on coming back are the web's", () => {
  const update = read("shell/Update.tsx");
  const body = update.slice(update.indexOf("export async function reloadIfIdle"));
  assert.match(body.slice(0, body.indexOf("const target")), /if \(screensComeWithApp\(\)\) return false;/);
  assert.match(update, /const ready = \(\) => \(screensComeWithApp\(\) \? null : /);
  assert.match(read("shell/Updating.tsx"), /s\.waiting === 0 && !screensComeWithApp\(\) && !holdNow/);
  assert.match(read("platform/index.ts"), /export function screensComeWithApp[^}]*return isConnectOnly\(kind\) \|\| /, "the phone app always, and the desktop app connected to another device");
  // Nor for a chunk that will not load. An app that could not start is loaded again once there too, as its update counts
  // on (mobile/scripts/ota-contract.test.mjs), its address not asked. Both are told whose screens these are.
  const main = read("main.tsx");
  for (const [name, wired] of [["chunkFailed", "chunkReload"], ["bootAgain", "bootReload"]]) {
    const from = main.indexOf(`const ${name} = ${wired}({`);
    assert.ok(from > 0, `main.tsx makes ${name} with ${wired}`);
    assert.match(main.slice(from, main.indexOf("\n});", from)), /\n  bundled: \(\) => screensComeWithApp\(\),/, wired);
  }
  assert.match(main, /addEventListener\("vite:preloadError", \(e\) => void chunkFailed\(e\.payload\)\);/);
  const failed = main.slice(main.indexOf("function bootFailed(e: unknown): void {"));
  assert.match(failed.slice(0, failed.indexOf("\n}")), /void bootAgain\(\);/);
  // Nor is it asked at the Reload of "Pill couldn't start".
  const said = main.slice(main.indexOf("function sayBootFailed(): void {"));
  assert.match(said.slice(0, said.indexOf("\n}")), /if \(screensComeWithApp\(\) \|\| \(await answers\(\)\)\) location\.reload\(\);/);
});

test("the built app (what ships in the phone's bundle) names neither internal endpoint", (t) => {
  const dist = resolve(SRC, "../dist");
  if (!existsSync(dist)) return t.skip("no build: `npm run build` first (npm test builds before it runs)");
  const found = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = resolve(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(js|mjs|html|json|css|map)$/.test(name)) {
        const text = readFileSync(p, "utf8");
        for (const word of ["daily-cloudcode-pa", "backend-api/codex"]) if (text.includes(word)) found.push(`${word} in ${p.slice(dist.length + 1)}`);
      }
    }
  };
  walk(dist);
  assert.deepEqual(found, []);
});
