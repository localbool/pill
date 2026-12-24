// Telegram's sign-in in the app is drawn only on a hub that says it offers it (`#54672`): never on an older hub, which
// refuses both of its ways' ids, nor on a newer one told to leave it out, nor before a hub has said anything. There
// Telegram has the one way in from before, and no way's id is sent. And what the sheet writes when the way is changed
// after a failed try, or an update is refused, against a hub that keeps the real one's rules. No page.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { saidAt } from "./product-features.mjs";
import { load, loadMany } from "./ts.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const source = (rel) => readFileSync(resolve(here, "../src", rel), "utf8");
const OFFERED = "feat:telegram_in_app_login";
const STUBS = {
  "../../sync": `const status = () => globalThis.__tgGate.status; const hubTakesSignInCodes = () => true; const link = () => 0; const send = () => ({ answer: Promise.resolve({ ok: true, output: {} }) }); const read = async (name, args) => ((globalThis.__tgGate.asked ??= []).push([name, args]), globalThis.__tgGate.catalog);
const useHealth = () => () => null; const useRow = () => () => null; const useRows = () => () => []; const useRowsLoaded = () => () => true;`,
  // The app's own table of what a hub offers (`features.ts`), on the same line.
  "./sync": "const status = () => globalThis.__tgGate.status;",
  "../areaPage": "const shared = (f) => { let v; let made = false; return () => (made ? v : ((made = true), (v = f()))); };",
  "@pill/sync": "const keptOffDevice = () => true;",
};
globalThis.__tgGate = { status: null, catalog: {} };
const [A, C, R, F] = await loadMany(["settings/integrations/api", "settings/integrations/catalog", "settings/integrations/roster.gen", "features"], STUBS);
const W = await load("settings/integrations/profileWrites");

/** The manifest shipped before the sign-in in the app (`d3c6f14`), and the one shipped now, as a hub's catalog gives each. */
const OLD = JSON.parse(readFileSync(resolve(here, "fixtures/telegram-before-in-app-login.json"), "utf8"));
const NEW = JSON.parse(readFileSync(resolve(here, "../../../plugins/integrations/telegram/pill-plugin.json"), "utf8"));
const wire = (m) => ({ id: "telegram", manifest_id: m.id, name: m.name, summary_line: m.summary, category: m.category, subcategory: m.subcategory, is_builtin: true, official_remote_mcp: null, auth: m.auth, runtime: { mode: m.runtime.mode, command: m.runtime.command, tiers: m.runtime.capability_tiers, os_support: m.runtime.os_support }, setup_note: m.setup_note, setup_steps: m.setup_steps });
const hubs = (m) => A.readCatalogAnswer({ entries: [wire(m)], node_capabilities: {} }).manifests;
const telegram = (list) => list.find((e) => e.id === "telegram");
const secrets = (way) => way.secrets.map((s) => s.name);

/** One way in, as it was before: a pasted session string, with no choice of ways and so no id to send. */
function asBefore(setup, where) {
  assert.equal(setup.flow, "api_key_guided", where);
  assert.deepEqual([setup.providers, setup.providers_label, setup.legacy_provider, setup.telegram_auth, setup.id], [undefined, undefined, undefined, undefined, undefined], where);
  assert.deepEqual([setup.fields.map((f) => f.name), secrets(setup)], [["api_id"], ["api_hash", "session_string"]], where);
  assert.ok(setup.secrets.every((s) => s.required !== false) && setup.fields.every((f) => f.required !== false), `${where}: each is needed`);
}

test("an older hub's one way in is never laid over with the bundled choice of ways", () => {
  assert.equal(OLD.auth.flow, "api_key_guided");
  const [merged] = A.mergeManifests(R.BUNDLED_MANIFESTS, hubs(OLD));
  asBefore(merged.auth, "merged");
  assert.deepEqual(merged.auth, OLD.auth, "the older hub's own words for it");
  // Of any integration, not Telegram alone: AWS on a hub from before its second way.
  const aws = R.BUNDLED_MANIFESTS.find((m) => m.folder === "aws");
  assert.ok(aws.auth.providers.length > 1 && aws.auth.legacy_provider);
  const { id, name, note, ...key } = aws.auth.providers.find((w) => w.id === aws.auth.legacy_provider);
  const [older] = A.mergeManifests(R.BUNDLED_MANIFESTS, [{ ...aws, auth: key }]);
  assert.deepEqual([older.auth.flow, older.auth.providers, older.auth.legacy_provider], [key.flow, undefined, undefined]);
  // A hub that gives the ways keeps them, and one that says nothing of the sign-in leaves the roster's word.
  assert.deepEqual(A.mergeManifests(R.BUNDLED_MANIFESTS, hubs(NEW))[0].auth.providers.map((w) => w.id), ["telegram_login", "session_string"]);
  const [silent] = A.mergeManifests(R.BUNDLED_MANIFESTS, [{ ...aws, auth: undefined }]);
  assert.equal(silent.auth.providers.length, aws.auth.providers.length);
});

test("the hub's welcome alone says it is offered", () => {
  for (const status of [null, undefined, {}, { features: null }, { features: [] }, { features: ["telegram_in_app_login", "app_version", "feat:telegram"] }]) assert.equal(F.hasFeatureIn(status, "telegram_in_app_login"), false, JSON.stringify(status));
  assert.equal(F.hasFeatureIn({ features: ["app_version", OFFERED] }, "telegram_in_app_login"), true);
  assert.match(source("settings/integrations/api.ts"), /createMemo\(\(\) => hasFeature\("telegram_in_app_login"\)\)/, "read as it draws, off the app's one table");
  // The hub's own table: said by every hub, unless it is told to leave it out.
  assert.ok(saidAt("Stable").includes(OFFERED));
  assert.doesNotMatch(readFileSync(resolve(here, "../../sync/src/frames.ts"), "utf8"), /"feat:/, "never a feature of the frames");
});

test("without it Telegram has the one way in from before, whichever hub answers; with it, both", () => {
  for (const [where, hub] of [["no answer yet", null], ["an older hub", hubs(OLD)], ["a hub told to leave it out that gives both ways", hubs(NEW)]]) {
    const list = A.catalogOf(R.BUNDLED_MANIFESTS, hub, false, true);
    asBefore(telegram(list).setup, where);
    // No other integration's ways are touched.
    if (!hub) for (const e of C.buildCatalog(R.BUNDLED_MANIFESTS)) if (e.id !== "telegram") assert.deepEqual(list.find((x) => x.id === e.id).setup, e.setup, e.id);
  }
  const both = telegram(A.catalogOf(R.BUNDLED_MANIFESTS, hubs(NEW), true, true)).setup;
  assert.deepEqual(both.providers.map((w) => w.id), ["telegram_login", "session_string"]);
  assert.deepEqual([both.legacy_provider, both.providers[0].telegram_auth], ["session_string", { modes: ["qr", "phone"] }]);
  // Said to be offered by a hub whose own entry has one way all the same: that hub's word on its ways stands.
  asBefore(telegram(A.catalogOf(R.BUNDLED_MANIFESTS, hubs(OLD), true, true)).setup, "one way, whatever is said");
});

test("what the screens read waits for the welcome and for the catalog, both", async () => {
  const drawn = async (status, catalog) => {
    globalThis.__tgGate = { status, catalog };
    const [api] = await loadMany(["settings/integrations/api"], STUBS);
    const entries = api.useCatalog();
    const first = telegram(entries()).setup;
    await new Promise((r) => setTimeout(r, 20));
    return [first, telegram(entries()).setup];
  };
  const now = { entries: [wire(NEW)], node_capabilities: {} };
  for (const setup of await drawn(null, now)) asBefore(setup, "before a welcome");
  for (const setup of await drawn({ features: ["app_version"] }, now)) asBefore(setup, "a hub that does not say it");
  const [before, after] = await drawn({ features: [OFFERED] }, now);
  asBefore(before, "said, and the catalog not in yet");
  assert.equal(after.providers.length, 2);
  // It says it draws the sign-in, in the hub's own word for it: a hub gives an app that does not say so the old way in.
  assert.deepEqual(globalThis.__tgGate.asked[0], ["integration.catalog", { draws: ["telegram_auth"] }]);
  assert.match(readFileSync(resolve(here, "../../../crates/hub/src/integrations.rs"), "utf8"), /CATALOG_DRAWS_TELEGRAM_AUTH: &str = "telegram_auth";/);
});

test("the sheet sends no way's id where there is one way in", () => {
  const SHEET = source("settings/integrations/SetupSheet.tsx");
  assert.match(SHEET, /const ways: readonly RawWay\[\] \| null = \(e\.setup\.providers\?\.length \?\? 0\) > 1 \? e\.setup\.providers! : null;/);
  assert.match(SHEET, /const startWay = ways \? .* : "";/);
  assert.match(SHEET, /\.\.\.\(way \? \{ provider: way \} : \{\}\)/);
});

// ------------------------------------------------------------------ what the sheet writes over a profile kept

/**
 * A hub and its machine as far as one Telegram profile goes, by the real ones' rules: a value or a secret only of the
 * profile's own way (`check_profile_fields`, `named_secrets`), and every required value given. `fail`: the next call of
 * that name is refused.
 */
function hub(profile) {
  const way = () => NEW.auth.providers.find((w) => w.id === (profile.provider ?? NEW.auth.legacy_provider));
  const sent = [];
  const h = { profile, sent, fail: "" };
  const answer = (name, args, run) => {
    sent.push([name, args]);
    const reason = h.fail === name ? "the hub is away" : run();
    if (h.fail === name) h.fail = "";
    return Promise.resolve(reason ? { ok: false, reason } : { ok: true, output: {} });
  };
  h.update = ({ profile: _, ...a }) =>
    answer("update", a, () => {
      const next = { ...profile, ...a };
      const to = NEW.auth.providers.find((w) => w.id === next.provider);
      const asks = to.fields ?? [];
      const odd = Object.keys(next.fields).find((k) => !asks.some((f) => f.name === k));
      if (odd) return `${odd} is not a field`;
      const lacks = asks.find((f) => f.required !== false && !next.fields[f.name]);
      if (lacks) return `${lacks.name} is required`;
      Object.assign(profile, a);
    });
  h.forget = () => answer("forget", {}, () => void (profile.secrets = {}));
  h.keep = (values) => {
    const odd = Object.keys(values).find((k) => !(way().secrets ?? []).some((s) => s.name === k));
    if (odd) return `"${odd}" is not a secret Telegram keeps`;
    Object.assign(profile.secrets, values);
    return "";
  };
  return h;
}

const HASH = "0123456789abcdef0123456789abcdef";
const pasted = { way: "session_string", name: "Session string", fields: { api_id: "12345" } };
const login = { way: "telegram_login", name: "Personal", fields: {} };

test("a bad session string, then the QR: the same profile moves to it with nothing of the old way left", async () => {
  const h = hub({ provider: "session_string", name: pasted.name, fields: pasted.fields, secrets: { api_hash: HASH, session_string: "1bad" } });
  const { written, refused } = await W.mendMade(h, "ipf_1", pasted, login);
  assert.equal(refused, null);
  assert.deepEqual(written, login);
  assert.deepEqual(h.profile, { provider: "telegram_login", name: "Personal", fields: {}, secrets: {} });
  // Its secrets go first, while they are still ones its way keeps.
  assert.deepEqual(h.sent, [["forget", {}], ["update", { name: "Personal", provider: "telegram_login", fields: {} }]]);
  // Tried again as it is, nothing more is written.
  assert.equal((await W.mendMade(h, "ipf_1", written, login)).refused, null);
  assert.equal(h.sent.length, 2);
});

test("the QR refused, then a session string: it takes both of its secrets, which the QR's way takes neither of", async () => {
  const h = hub({ provider: "telegram_login", name: login.name, fields: {}, secrets: {} });
  for (const stray of [{ api_hash: HASH }, { session_string: "1good" }]) assert.match(h.keep(stray), /is not a secret Telegram keeps/);
  assert.deepEqual(await h.update({ profile: "ipf_1", fields: { api_id: "12345" } }), { ok: false, reason: "api_id is not a field" });
  const { written, refused } = await W.mendMade(h, "ipf_1", login, pasted);
  assert.equal(refused, null);
  assert.deepEqual(written, pasted);
  assert.equal(h.keep({ api_hash: HASH, session_string: "1good" }), "");
  assert.deepEqual(h.profile, { provider: "session_string", name: "Session string", fields: { api_id: "12345" }, secrets: { api_hash: HASH, session_string: "1good" } });
});

test("a move refused half way starts over on the next try", async () => {
  for (const at of ["forget", "update"]) {
    const h = hub({ provider: "session_string", name: pasted.name, fields: pasted.fields, secrets: { api_hash: HASH, session_string: "1bad" } });
    h.fail = at;
    const first = await W.mendMade(h, "ipf_1", pasted, login);
    assert.deepEqual([first.refused, first.written], [{ reason: "the hub is away" }, pasted], at);
    assert.equal(h.profile.provider, "session_string", `${at}: nothing after it was sent`);
    assert.equal((await W.mendMade(h, "ipf_1", first.written, login)).refused, null, at);
    assert.deepEqual([h.profile.provider, h.profile.secrets], ["telegram_login", {}], at);
  }
  // The same way with other values: the values alone, no secret touched and no name changed under the member.
  const h = hub({ provider: "session_string", name: pasted.name, fields: pasted.fields, secrets: { api_hash: HASH, session_string: "1bad" } });
  const kept = await W.mendMade(h, "ipf_1", pasted, { ...pasted, fields: { api_id: "54321" }, name: "Work" });
  assert.deepEqual(h.sent, [["update", { fields: { api_id: "54321" } }]]);
  assert.equal(kept.written.name, pasted.name);
});

test("signing in again ends where its update is refused, before any secret is touched", async () => {
  const h = hub({ provider: "session_string", name: pasted.name, fields: pasted.fields, secrets: { api_hash: HASH, session_string: "1good" } });
  h.fail = "update";
  const other = { api_id: "54321" };
  assert.deepEqual(await W.writeAgain(h, "ipf_1", { fields: other }), { reason: "the hub is away" });
  assert.deepEqual([h.profile.fields, h.profile.secrets], [{ api_id: "12345" }, { api_hash: HASH, session_string: "1good" }], "it works as it did");
  assert.equal(await W.writeAgain(h, "ipf_1", { fields: other, account: "sam" }), null);
  assert.deepEqual(h.sent.at(-1), ["update", { fields: other, account_label: "sam" }]);
  const sent = h.sent.length;
  assert.equal(await W.writeAgain(h, "ipf_1", {}), null);
  assert.equal(h.sent.length, sent, "nothing to write, nothing sent");
  // The sheet stops there: `run` hands over a secret only past `profile`'s answer.
  const SHEET = source("settings/integrations/SetupSheet.tsx");
  const run = SHEET.slice(SHEET.indexOf("  const run = async (f: Flow)"), SHEET.indexOf("  const answer = async (kind: PromptKind"));
  const at = (s) => (assert.ok(run.includes(s), s), run.indexOf(s));
  assert.ok(at('if ("reason" in p) return void fail(p.reason);') < at("await profileSecretSet("));
  // What it sent may be kept though no answer came: noted before each is sent, so a change of way forgets it.
  assert.match(run, /handed = true;\n\s*const s = await profileSecretSet\(/);
  assert.match(run, /handed = true;\n\s*f\.phase\?\.\("import"\);\n\s*const s = await profileSecretImport\(/);
  assert.match(SHEET, /forget: \(id\) => \(handed \? profileSecretClear\(/);
  assert.match(SHEET, /const no = await writeAgain\(writes, again\.id, .*\);\n\s*return no \? \{ reason: words\(no\.reason, /);
});

test("the password's field keeps its spaces, no other does, and nothing opens a login address", () => {
  const KINDS = source("settings/integrations/SetupKinds.tsx");
  assert.equal(KINDS.match(/^\s*preserveWhitespace$/gm)?.length, 1);
  assert.match(KINDS, /<SealedSecretField\s+name=\{`Cloud password for \$\{app\}`\}\s+placeholder="Type your password"\s+preserveWhitespace\n/);
  assert.doesNotMatch(source("settings/integrations/SetupFields.tsx"), /preserveWhitespace/);
  const FIELD = source("kit/SealedSecretField.tsx");
  assert.match(FIELD, /const clean = \(raw: unknown\): string => \(props\.preserveWhitespace \? exactSecretValue\(raw\) : cleanSecretValue\(raw\)\);/);
  assert.match(FIELD, /read: \(\) => clean\(ta\?\.value \?\? ""\)/);
  assert.match(FIELD, /let t = props\.preserveWhitespace \? clean\(raw\) : normalizeBreaks\(raw\);/);
  assert.doesNotMatch(KINDS, /Open in Telegram|or open it in|telegramLogin|tg:/);
  assert.doesNotMatch(readFileSync(resolve(here, "../../../desktop/src/main.rs"), "utf8"), /telegram|"tg"/i);
});
