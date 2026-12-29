// What Settings → Integrations says of the program an integration runs ("What runs": who makes it, and its version), and
// how the setup sheet writes a profile whose way in is changed to one the hub moves no profile to (`provider_switch_ok`).
// Both read what the roster and the hub's catalog say of a manifest (`install.strategy`, `auth.aws_sso`). No page: the
// sheet itself is driven in integrations-wave-b-setup.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load, loadMany } from "./ts.mjs";
import { asEnglish } from "./i18n-english.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const source = (rel) => asEnglish(readFileSync(resolve(here, "../src/settings/integrations", rel), "utf8"));
const manifest = (id) => JSON.parse(readFileSync(resolve(here, `../../../plugins/integrations/${id}/pill-plugin.json`), "utf8"));
const [A, C, R, W] = await loadMany(["settings/integrations/api", "settings/integrations/catalog", "settings/integrations/roster.gen", "settings/integrations/profileWrites"], {
  "../../sync": `const status = () => null; const hubTakesSignInCodes = () => true; const link = () => 0; const send = () => ({ answer: Promise.resolve({ ok: true, output: {} }) }); const read = async () => ({});
const useHealth = () => () => null; const useRow = () => () => null; const useRows = () => () => []; const useRowsLoaded = () => () => true;`,
  "./sync": "const status = () => null;",
  "../shared": "const shared = (f) => f;",
  "@pill/sync": "const keptOffDevice = () => true;",
});
const CAT = C.buildCatalog(R.BUNDLED_MANIFESTS);
const byId = (id) => CAT.find((e) => e.id === id) ?? C.toEntry(R.BUNDLED_MANIFESTS.find((m) => m.folder === id));
const OWN = { value: "Your own install" };
const PINNED = { value: "Pinned", line: "The download is checked before it runs." };
/** An entry as the hub's `integration.catalog` gives it (`catalog_entry`). */
const wire = (id, more = {}) => {
  const m = manifest(id);
  return { id, manifest_id: m.id, name: m.name, display_name: m.display_name ?? null, summary_line: m.summary, category: m.category, subcategory: m.subcategory, is_builtin: true, official_remote_mcp: null, upstream_repo: m.upstream_repo ?? null, auth: m.auth, install: m.install, runtime: { mode: m.runtime.mode, command: m.runtime.command }, ...more };
};
const entry = (more) => C.toEntry({ id: "com.example.tool", folder: "tool", name: "Tool", category: "software_cloud", ...more });

// ------------------------------------------------------------------ who makes it, and its version

test("a helper of Pill's own comes with Pill, a host's program is the member's to install, and neither names a download", () => {
  assert.deepEqual([byId("zoho-cliq").runs.by, C.versionSays(byId("zoho-cliq"))], ["Pill", { value: "Comes with Pill" }]);
  for (const id of ["gcp", "kicad", "tailscale"]) assert.deepEqual(C.versionSays(byId(id)), OWN, id);
  // Every one the roster has, whatever joins it later: Pill's own or the member's, and no download said.
  for (const m of R.BUNDLED_MANIFESTS.filter((x) => x.install?.strategy === "system_binary")) {
    const e = C.toEntry(m);
    assert.deepEqual(C.versionSays(e), e.runs.by === "Pill" ? { value: "Comes with Pill" } : OWN, m.id);
  }
});

test("every program Pill downloads is still pinned and checked, Pill's own among them, and so is one that says nothing", () => {
  for (const strategy of ["github_release", "npm", "uv", "cargo", undefined]) assert.deepEqual(C.versionSays(entry(strategy ? { install: { strategy } } : {})), PINNED, String(strategy));
  for (const id of ["dia", "uk-legislation"]) assert.deepEqual([byId(id).runs.by, C.versionSays(byId(id))], ["Pill", PINNED], id);
});

test("Homebrew's is neither pinned nor checked: its current release, else the machine's own copy", () => {
  assert.deepEqual(C.versionSays(entry({ install: { strategy: "brew_fallback" } })), { value: "Homebrew or your own install" });
  const brewed = R.BUNDLED_MANIFESTS.filter((m) => m.install.strategy === "brew_fallback");
  assert.ok(brewed.some((m) => m.folder === "ffmpeg"));
  for (const m of brewed) assert.deepEqual(C.versionSays(C.toEntry(m)), { value: "Homebrew or your own install" }, m.folder);
});

test("a member's own plugin never comes with Pill nor is made by it, whatever source it names", () => {
  const own = entry({ plugin: true, install: { strategy: "system_binary" }, upstream_repo: "https://github.com/pill-tech/pill" });
  assert.deepEqual([own.plugin, own.runs.by], [true, "pill-tech"]);
  assert.deepEqual(C.versionSays(own), OWN);
  assert.equal(entry({ tier: "custom", upstream_repo: "https://github.com/pill-tech/pill" }).runs.by, "pill-tech");
});

test("pill-tech on GitHub reads as Pill, in any case; every other owner as it is", () => {
  const by = (upstream_repo) => entry({ upstream_repo }).runs.by;
  for (const url of ["https://github.com/pill-tech/pill", "https://github.com/Pill-Tech/pill-dia-mcp", "https://github.com/pill-tech"]) assert.equal(by(url), "Pill", url);
  assert.equal(by("https://github.com/pill-technology/x"), "pill-technology");
  assert.equal(by("https://gitlab.com/pill-tech/x"), "pill-tech", "another host's owner of that name is not Pill");
  assert.equal(by("https://github.com/tailscale/tailscale"), "tailscale");
  assert.equal(by(undefined), "");
  assert.ok(!CAT.some((e) => /^pill-tech$/i.test(e.runs.by ?? "")), "no built-in reads \"By pill-tech\"");
});

test("a maker that is the integration's own name but for its capitals is spelled as the name is; any other is credited as it is", () => {
  for (const [id, by] of [["tailscale", "Tailscale"], ["kicad", "KiCad"], ["docker", "Docker"], ["aws", "AWS"], ["ffmpeg", "FFmpeg"], ["telegram", "chigwell"]]) assert.equal(byId(id).runs.by, by, id);
  assert.equal(entry({ name: "Tool", display_name: "Tool Kit", upstream_repo: "https://gitlab.com/tool/kit" }).runs.by, "Tool", "its own name, where it goes by another here");
  assert.equal(entry({ name: "Tools", upstream_repo: "https://github.com/tool/kit" }).runs.by, "tool", "a name that only begins alike is another");
  // One of the member's own goes by the account alone.
  assert.equal(entry({ plugin: true, name: "Tailscale", upstream_repo: "https://github.com/tailscale/tailscale" }).runs.by, "tailscale");
});

test("both places that say the version draw what versionSays says, and no line where it has none", () => {
  assert.match(source("Detail.tsx"), /const ver = \(\) => versionSays\(e\(\)\);/);
  assert.match(source("Detail.tsx"), /<LRow name="Version" line=\{ver\(\)\.line\} value=\{ver\(\)\.value\} \/>/);
  assert.match(source("SetupKinds.tsx"), /const ver = versionSays\(x\.entry\);/);
  assert.match(source("SetupKinds.tsx"), /\{ k: "Version", v: ver\.value, \.\.\.\(ver\.line \? \{ help: ver\.line \} : \{\}\) \}/);
  for (const f of ["Detail.tsx", "SetupKinds.tsx"]) assert.doesNotMatch(source(f), /The download is checked before it runs/, `${f} has no word of its own on it`);
});

test("the roster and the hub's answer both say how a program is installed, by its strategy alone", () => {
  for (const m of R.BUNDLED_MANIFESTS) assert.deepEqual(m.install, { strategy: manifest(m.folder).install.strategy }, m.folder);
  const read = (id, more) => A.readCatalogAnswer({ entries: [wire(id, more)], node_capabilities: {} }).manifests;
  assert.deepEqual(read("dia")[0].install, { strategy: "github_release" }, "no address, no checksum");
  for (const install of [undefined, null, {}, { strategy: "" }, { strategy: 3 }, "system_binary"]) assert.equal(read("gcp", { install })[0].install, undefined, JSON.stringify(install));
  // An older hub that leaves it out: the roster's word stands. One that says it: the hub's.
  assert.deepEqual(A.mergeManifests(R.BUNDLED_MANIFESTS, read("gcp", { install: undefined }))[0].install, { strategy: "system_binary" });
  assert.deepEqual(A.mergeManifests(R.BUNDLED_MANIFESTS, read("gcp", { install: { strategy: "github_release" } }))[0].install, { strategy: "github_release" });
  // A plugin only the hub has.
  const [own] = A.mergeManifests(R.BUNDLED_MANIFESTS, read("gcp", { id: "com.example.mine", manifest_id: "com.example.mine", is_builtin: false }));
  assert.deepEqual(C.versionSays(C.toEntry(own)), OWN);
});

// ------------------------------------------------------------------ a way in no profile moves to

const waysOf = (m) => Object.fromEntries(m.auth.providers.map((w) => [w.id, w]));
const microsoft = { id: "microsoft", flow: "device_code", azure_device_code: { allowed_resources: [] } };
const pasted = { id: "account", flow: "oauth_pkce", login_complete_args: ["login", "{code}"] };
const key = { id: "key", flow: "api_key_guided" };

test("the ways no profile moves between are the hub's own rule, from the roster and from the hub's catalog alike", () => {
  const no = W.providerSwitchForbidden;
  const [live] = A.mergeManifests(R.BUNDLED_MANIFESTS, A.readCatalogAnswer({ entries: [wire("aws")], node_capabilities: {} }).manifests);
  assert.equal(typeof waysOf(live).sso.aws_sso, "object", "the hub gives the manifest's own object");
  for (const m of [R.BUNDLED_MANIFESTS.find((x) => x.folder === "aws"), live]) {
    const w = waysOf(m);
    assert.deepEqual([no(w.access_key, w.sso), no(w.sso, w.access_key), no(w.sso, w.sso)], [true, true, false]);
  }
  for (const w of [microsoft, pasted, { ...pasted, login_complete_args: undefined, login_stdin_code: true }]) assert.deepEqual([no(w, key), no(key, w), no(w, w)], [true, true, false], w.id);
  // A pasted code is a browser sign-in's alone, and Telegram's ways keep moving in place.
  assert.equal(no({ ...pasted, flow: "device_code" }, key), false);
  const t = waysOf(R.BUNDLED_MANIFESTS.find((x) => x.folder === "telegram"));
  assert.equal(no(t.session_string, t.telegram_login), false);
  assert.equal(no(undefined, undefined), false);
  // The hub's own words for it, each of them.
  const hub = readFileSync(resolve(here, "../../../crates/hub/src/integrations.rs"), "utf8");
  const rule = hub.slice(hub.indexOf("pub fn provider_switch_ok("), hub.indexOf("\n}\n", hub.indexOf("pub fn provider_switch_ok(")));
  const says = [...rule.matchAll(/Err\(format!\("([^"]+)"/g)].map((m) => m[1]);
  assert.ok(says.length >= 2);
  for (const s of says) assert.equal(W.isProviderSwitchRefusal(s), true, s);
  // Its other word for it: a profile with files of its own written for the way it has.
  const seeded = hub.slice(hub.indexOf("pub fn seeded_profile_update_ok("), hub.indexOf("\n}\n", hub.indexOf("pub fn seeded_profile_update_ok(")));
  const files = /Err\("(Add a new profile to switch providers[^"]+)"/.exec(seeded)?.[1];
  assert.ok(files, "the hub still says so");
  assert.equal(W.isProviderSwitchRefusal(files), true);
  for (const s of ["the hub is away", "api_id is required", "Add a new profile to connect a different account; changing this profile in place would mix local data from the previous account.", ""]) assert.equal(W.isProviderSwitchRefusal(s), false, s);
});

test("only what the chosen way asks for is sent, its ports with it", () => {
  const { sso, access_key } = waysOf(R.BUNDLED_MANIFESTS.find((x) => x.folder === "aws"));
  const typed = { access_key_id: "AKIA", region: "eu-west-1", sso_region: "eu-central-1" };
  assert.deepEqual(W.valuesFor(access_key, typed), { access_key_id: "AKIA" });
  assert.deepEqual(W.valuesFor(sso, typed), { region: "eu-west-1", sso_region: "eu-central-1" });
  assert.deepEqual(W.valuesFor({ fields: [{ name: "host", port: { name: "port" } }] }, { host: "h", port: "993", other: "x" }), { host: "h", port: "993" });
  assert.deepEqual(W.valuesFor({}, typed), {});
});

test("what is typed is sent one way everywhere: only the chosen way's of a new profile, all of it of one signed in again", () => {
  const { sso } = waysOf(R.BUNDLED_MANIFESTS.find((x) => x.folder === "aws"));
  const typed = { access_key_id: "AKIA", region: "eu-west-1", sso_region: "" };
  assert.deepEqual(W.valuesSent({ ways: [sso], again: undefined, way: sso }, typed), { region: "eu-west-1" });
  const all = { access_key_id: "AKIA", region: "eu-west-1" };
  assert.deepEqual(W.valuesSent({ ways: [sso], again: { id: "ipr_1" }, way: sso }, typed), all);
  assert.deepEqual(W.valuesSent({ ways: null, again: undefined, way: {} }, typed), all, "one way in: as typed");
  // The profile and the hub's own sign-in are given it by the same words.
  assert.match(source("SetupSheet.tsx"), /const valuesNow = \(\): Record<string, string> => valuesSent\(\{ ways, again, way: wayOf\(provider\(\)\) \}, values\(\)\);/);
  assert.match(source("SetupKinds.tsx"), /const fields = valuesSent\(x, x\.values\(\)\);/);
});

test("every step of a mend is one call on its way, the hub's refusal and what follows it too", async () => {
  const { inFlight } = await load("settings/integrations/inFlight");
  const was = { way: "a", name: "A", fields: {} };
  const now = { way: "b", name: "B", fields: {} };
  const ok = { ok: true, output: {} };
  for (const recreate of [false, true]) {
    const on = inFlight();
    const seen = [];
    const step = (name, answer) => async () => {
      seen.push([name, on.count()]);
      await new Promise((r) => setTimeout(r, 1));
      return answer;
    };
    const d = { forget: step("forget", ok), update: step("update", { ok: false, reason: "X's profile A keeps the way it signs in" }), remove: step("remove", ok), add: step("add", { ok: true, output: { id: "ipr_2" } }), track: on.track };
    let landed = false;
    const mended = W.mendMade(d, "ipr_1", was, now, { recreate });
    const waits = on.landed().then(() => (landed = true));
    assert.equal(on.count(), 1, "counted before its first step has answered");
    assert.deepEqual(await mended, { written: now, refused: null, profile: "ipr_2" });
    assert.equal(landed, false, "a take-back that waits is let go only after the last step");
    await waits;
    assert.equal(on.count(), 0);
    assert.deepEqual(seen.map(([n]) => n), recreate ? ["remove", "add"] : ["forget", "update", "remove", "add"]);
    // The first step begins as it is counted; every later one is under way with the count held.
    assert.ok(seen.slice(1).every(([, n]) => n === 1), JSON.stringify(seen));
  }
});

test("a caller with no way to make it again keeps the profile and says the hub's refusal, as before", async () => {
  const was = { way: "access_key", name: "Access key", fields: {} };
  const reason = "AWS's profile Access key keeps the way it signs in: add another profile for the other way";
  const d = { forget: async () => ({ ok: true, output: {} }), update: async () => ({ ok: false, reason }) };
  assert.deepEqual(await W.mendMade(d, "ipr_1", was, { ...was, way: "sso" }, { recreate: true }), { written: was, refused: { reason }, profile: "ipr_1" });
});
