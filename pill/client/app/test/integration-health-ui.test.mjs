// Integration health in the app (IH-2, waves/active #27220 / #29751): Inbox's sign-in part (`asks/ConnectPart.tsx` over
// `asks/connect.ts`) and Settings → Integrations' Health (`Detail.tsx`), Sign-in (`Profile.tsx`), the area's state
// (`catalog.ts`) and the calls they make (`api.ts`). No page: the pure parts are read from their sources (a `.tsx`
// module compiled with its JSX and its imports stood in for), `api.ts` with the hub's line stood in, and what the
// screens send and say is read from the source text.
//
// Pinned here: all seven `ProfileAuthState`s said as themselves everywhere, `missing_binary` and `unreachable` never as
// signed in or connected (P2-6); Last checked and the last error as structured rows; Test connection on every runtime,
// a hosted server's naming no machine; Assistant auto re-sign-in as the member's standing rule
// (`integration.auto_reauth:<id>`), turned on by `rule.add` and off by `rule.remove`; a sign-in part's action, Not now,
// the record's own answer (`through: "integration_health"`) and the parts from before the integrations.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { FEATURES_STUB, load } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (rel) => readFileSync(resolve(SRC, rel), "utf8");
/** A file's source without its comments. */
const code = (rel) => source(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");

/** Anything: callable, any property, iterable. */
const stub = new Proxy(function () {}, {
  get: (_, k) => (k === Symbol.iterator ? function* () { yield stub; } : k === Symbol.toPrimitive ? () => "" : stub),
  apply: () => stub,
  construct: () => stub,
});

/** Imports `src/<rel>.tsx` with no page: its JSX draws nothing, every import is `stub` but those named in `real`. */
async function loadTsx(rel, real = {}) {
  const js = ts.transpileModule(source(`${rel}.tsx`), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React, jsxFactory: "__h", jsxFragmentFactory: "__F" },
  }).outputText;
  const deps = `__ihu_${Math.random().toString(36).slice(2)}`;
  globalThis[deps] = { real, stub };
  const body = js
    .replace(/^import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^import\s+\{([^}]*)\}\s+from\s+["']([^"']+)["'];?\s*$/gm, (_, names, spec) => {
      const list = names.split(",").map((n) => n.trim()).filter(Boolean).map((n) => n.replace(/\s+as\s+/, ": "));
      return `const { ${list.join(", ")} } = new Proxy(globalThis.${deps}.real[${JSON.stringify(spec)}] ?? {}, { get: (t, k) => (k in t ? t[k] : globalThis.${deps}.stub) });`;
    })
    .replace(/^import\s+(\w+)\s+from\s+["']([^"']+)["'];?\s*$/gm, (_, name) => `const ${name} = globalThis.${deps}.stub;`)
    .replace(/^export\s+\{[^}]*\}\s+from\s+["'][^"']+["'];?\s*$/gm, "");
  assert.doesNotMatch(body, /^import\s/m, `an import of ${rel} was not stood in for`);
  const out = join(mkdtempSync(join(tmpdir(), "pill-ihu-")), `${rel.replaceAll("/", "__")}.mjs`);
  writeFileSync(out, `const __h = () => null; const __F = () => null;\n${body}`);
  return import(pathToFileURL(out).href);
}

const str = (v) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const C = await load("settings/integrations/catalog");
const T = await load("settings/integrations/types");
const { BUNDLED_MANIFESTS } = await load("settings/integrations/roster.gen");
const CAT = C.buildCatalog(BUNDLED_MANIFESTS);
const byId = (id) => CAT.find((e) => e.id === id);
const plain = { plainWords: (r, f) => r || f };
const A = await loadTsx("settings/integrations/AccessSheet", { "./catalog": C, "../../ui": { str }, "../../shell/refusals": plain });
// This screen's own tests count as checked (`lastTested`): none here, the record's word alone.
const D = await loadTsx("settings/integrations/Detail", { "./catalog": C, "../../ui": { str }, "./AccessSheet": A, "../../shell/refusals": plain, "./api": { lastTested: (_i, r) => r ?? 0 } });
const P = await loadTsx("settings/integrations/Profile", { "./catalog": C, "../../ui": { str }, "./AccessSheet": A, "./Detail": D });
const K = await load("asks/connect");

const STATES = ["ok", "expired", "locked", "permission_revoked", "unchecked", "missing_binary", "unreachable"];
const mac = (id, name, connected = true) => ({ id, name, os: "macOS", connected, hub: false, sandboxes: false, screen: true });
const conn = (o = {}) => ({ id: "ico_1", integration_id: "github", default_node_id: "n1", ...o });
const prof = (o = {}) => ({ id: "ipr_1", integration_id: "github", name: "Work", slug: "work", capability_tier: "standard", ...o });

// ------------------------------------------------------------------ the seven states (P2-6)

test("every ProfileAuthState has one word and one tone; only ok is ever signed in", () => {
  assert.deepEqual([...T.PROFILE_AUTH_STATES].sort(), [...STATES].sort(), "the record's seven, no more");
  const types = source("settings/integrations/types.ts");
  for (const s of STATES) assert.ok(types.includes(`"${s}"`), `types.ts names ${s}`);
  assert.deepEqual(
    STATES.map((s) => [s, C.AUTH_STATE_WORD[s], C.authTone(s)]),
    [
      ["ok", "Signed in", "ok"],
      ["expired", "Signed out", "fault"],
      ["locked", "Locked", "quiet"],
      ["permission_revoked", "Not allowed", "fault"],
      ["unchecked", "Unchecked", "quiet"],
      ["missing_binary", "Not installed", "fault"],
      ["unreachable", "Unreachable", "quiet"],
    ],
  );
  assert.equal(C.authStateOf({}), "ok", "a row from before the checks");
  assert.equal(C.authStateOf({ auth_state: "a_state_from_later" }), "unchecked", "a word this client does not know is never signed in");
  assert.deepEqual(STATES.filter(C.authUsable), ["ok", "unreachable"], "the record's usable()");
  for (const s of STATES) assert.doesNotMatch(C.AUTH_STATE_WORD[s], /[·•.]/, "a word, never a sentence or a mid-dot");
});

test("the integration's state: missing_binary and unreachable are never Connected", () => {
  const gh = byId("github");
  const at = (s, extra = {}) => C.health(gh, conn(), [prof({ auth_state: s, ...extra })], [mac("n1", "Studio")]);
  assert.equal(at("ok").word, "Connected");
  assert.deepEqual(pick(at("missing_binary")), { word: "Not installed", fault: true, status: "Not installed" });
  assert.deepEqual(pick(at("unreachable")), { word: "Unreachable", fault: false, status: "Unreachable" });
  assert.deepEqual(pick(at("unchecked")), { word: "Unchecked", fault: false, status: "Unchecked" });
  assert.equal(at("expired").status, "Signed out");
  assert.equal(at("permission_revoked").status, "Not allowed");
  assert.equal(at("locked").status, "Locked");
  for (const s of STATES.filter((x) => x !== "ok")) assert.notEqual(at(s).word, "Connected", s);
  // The worst first: a fault before a quiet state, whichever profile holds it.
  const two = C.health(gh, conn(), [prof({ auth_state: "unreachable" }), prof({ id: "ipr_2", name: "Home", auth_state: "missing_binary" })], [mac("n1", "Studio")]);
  assert.deepEqual([two.word, two.fault, two.why], ["Not installed", true, "Home"], "the profile named, never a sentence");
  // A fault counts toward the sidebar's waiting; a quiet state does not.
  assert.deepEqual(C.areaSays([at("missing_binary"), at("unreachable")]), { waits: 1, says: "Not installed" });
});
const pick = (h) => ({ word: h.word, fault: h.fault, status: h.status });

test("a profile's row and its Sign-in say each state as itself", () => {
  const gh = byId("github");
  const rows = STATES.map((s) => [s, D.profileState(gh, conn(), prof({ auth_state: s }), [mac("n1", "Studio")])]);
  assert.deepEqual(Object.fromEntries(rows.map(([s, v]) => [s, [v.word, v.fault]])), {
    ok: ["Standard", false],
    expired: ["Signed out", true],
    locked: ["Locked", false],
    permission_revoked: ["Not allowed", true],
    unchecked: ["Unchecked", false],
    missing_binary: ["Not installed", true],
    unreachable: ["Unreachable", false],
  });
  const sign = Object.fromEntries(STATES.map((s) => [s, P.signInState(gh, conn(), prof({ auth_state: s }), [mac("n1", "Studio")])]));
  assert.equal(sign.ok.word, "Signed in");
  for (const s of ["missing_binary", "unreachable", "unchecked"]) {
    assert.notEqual(sign[s].word, "Signed in", s);
    assert.equal(sign[s].why, "", `${s}: no sentence under it`);
  }
  for (const s of ["missing_binary", "unreachable"]) assert.equal(sign[s].fix, undefined, `${s}: Test connection is its way on, not a sign-in`);
  // Unchecked (a setup left before it finished): its sign-in is offered, as the integration's Health offers it, with
  // Test connection kept on its Status row (Review 1 note 5).
  assert.deepEqual(sign.unchecked, { word: "Unchecked", why: "", fault: false, fix: "Sign in" });
  assert.match(source("settings/integrations/Profile.tsx"), /const testToo = \(\) => authStateOf\(props\.p\) === "unchecked" && !!s\(\)\.fix && !pair\(\);/);
  // One whose way signs in to nothing has no sign-in to offer.
  assert.equal(P.signInState({ auth: "none", tier: "open_source_cli" }, conn(), prof({ auth_state: "unchecked" }), [mac("n1", "Studio")]).fix, undefined);
  assert.equal(sign.missing_binary.fault, true);
  assert.equal(sign.unreachable.fault, false);
  assert.equal(sign.expired.fix, "Sign in again");
  assert.equal(sign.permission_revoked.fix, "Allow again");
});

// ------------------------------------------------------------------ Last checked, Last error, Test connection

test("Last checked: the newest of a test and a passing check, or Not yet", () => {
  const now = Date.UTC(2026, 11, 19, 12);
  assert.equal(C.checkedAt({}), 0);
  assert.equal(C.checkedAt({ last_tested_at: 5, health_last_ok_at: 9 }), 9);
  assert.equal(C.checkedSays(0, now), "Not yet");
  assert.equal(C.checkedSays(now - 4 * 60_000, now), "4 minutes ago");
  assert.equal(D.lastCheckedOf("github-nothing-tested", conn({ last_tested_at: undefined }), [prof({ health_last_ok_at: now - 2 * 3_600_000 })], now), "2 hours ago");
  assert.equal(D.lastCheckedOf("github-nothing-tested", conn({ last_tested_at: undefined }), [prof()], now), "Not yet");
});

test("Last error: short, one line, named by its profile where there are several", () => {
  assert.equal(C.healthError({}), "");
  assert.equal(C.healthError({ last_health_error: "  HTTP 503\n  from api.example.com  " }), "HTTP 503 from api.example.com");
  const long = C.healthError({ last_health_error: "x".repeat(400) });
  assert.equal(long.length, C.HEALTH_ERROR_MOST);
  assert.ok(long.endsWith("\u2026"));
  assert.equal(D.lastErrorOf([prof()]), null, "no error, no row");
  assert.deepEqual(D.lastErrorOf([prof({ auth_state: "missing_binary", last_health_error: "gh: not found" })]), { name: "Last error", text: "gh: not found", details: "" });
  const two = [prof({ auth_state: "unreachable", last_health_error: "timeout" }), prof({ id: "ipr_2", name: "Home", auth_state: "expired", last_health_error: "HTTP 401 Unauthorized" })];
  assert.deepEqual(D.lastErrorOf(two), { name: "Last error: Home", text: "HTTP 401 Unauthorized", details: "" }, "the worst state's error first");
  // Wave 2C: a tool's terminal hint is never the line, and what it said in full is under Details.
  const hinted = D.lastErrorOf([prof({ auth_state: "expired", last_health_error: "You are not logged into any GitHub hosts. To log in, run: gh auth login" })]);
  assert.equal(hinted.text, "You are not logged into any GitHub hosts");
  assert.match(hinted.details, /gh auth login/);
  assert.equal(C.healthError({ last_health_error: "To get started with GitHub CLI, please run:  gh auth login" }), C.HEALTH_ERROR_FALLBACK, "nothing plain left: said as a failed check");
});

test("Last error never shows the node's raw HTTP body, docs link, ids or code (itm_01MAD0VGE81JJTW3RSH5FKSFTF)", () => {
  const t401 = 'its test failed: gh: Bad credentials (HTTP 401) {"message":"Bad credentials","documentation_url":"https://docs.github.com/rest","status":"401"}';
  const p = prof({ auth_state: "expired", last_health_error: t401 });
  assert.equal(C.healthError(p), "gh: Bad credentials (HTTP 401)");
  // The row's line stays plain; the body the tool printed after it is Details' alone (Wave 2C).
  const { details, ...row } = D.lastErrorOf([p]);
  assert.deepEqual(row, { name: "Last error", text: "gh: Bad credentials (HTTP 401)" });
  assert.match(details, /documentation_url/);
  // A docs link outside the JSON is taken off too; a lead-in with only JSON after it is never left dangling.
  assert.equal(C.healthError({ last_health_error: "its test failed: gh: Bad credentials (HTTP 401) https://docs.github.com/rest" }), "gh: Bad credentials (HTTP 401)");
  assert.equal(C.healthError({ last_health_error: 'its test failed: gh: {"message":"Bad credentials"}' }), C.HEALTH_ERROR_FALLBACK);
  // A tool's own test timeout is said as the tool's, never as the hub out of reach.
  assert.equal(C.healthError({ last_health_error: "its test timed out after 30s" }), "Check timed out after 30s");
  // Nothing plain left: the row still says the check failed, and the profile is still the failing one.
  for (const raw of ['{"message":"Bad credentials"}', "pill_node::integrations::probe failed", "failed for ipr_01JQ4ZK3G5M8N2P6R9S7T1V3W5"]) {
    assert.equal(C.healthError({ last_health_error: raw }), C.HEALTH_ERROR_FALLBACK, raw);
    assert.equal(D.lastErrorOf([prof({ auth_state: "expired", last_health_error: raw })])?.text, "Check did not pass", raw);
  }
  // Every Last error row reads it through healthError: Health, Sign-in and Inbox's sign-in part.
  assert.match(source("settings/integrations/Detail.tsx"), /text: healthError\(p\)/);
  assert.match(source("settings/integrations/Profile.tsx"), /const err = \(\) => healthError\(props\.p\);/);
  assert.match(source("asks/ConnectPart.tsx"), /const err = p \? healthError\(p\) : "";/);
});

test("Test connection's toast: passed, the profiles that failed, or the hub's reason", () => {
  const a = prof();
  const b = prof({ id: "ipr_2", name: "Home" });
  assert.deepEqual(D.testedSays([a], []), { text: "Test passed", fault: false });
  assert.deepEqual(D.testedSays([a], [{ profile: a, reason: "gh auth login" }]), { text: "gh auth login", fault: true });
  assert.deepEqual(D.testedSays([a], [{ profile: a, reason: "" }]), { text: "Test failed", fault: true });
  assert.deepEqual(D.testedSays([a, b], [{ profile: b, reason: "x" }]), { text: "Test failed: Home", fault: true });
});

test("Health's action: the fix where there is one, else Test connection on every runtime", () => {
  const detail = code("settings/integrations/Detail.tsx");
  const health = detail.slice(detail.indexOf("function HealthSection("), detail.indexOf("function AutoReauthSwitch("));
  assert.ok(health.includes('label: "Test connection"'), "Test connection");
  assert.ok(health.includes("testProfiles(props.entry, props.k, tried)"), "through api.ts");
  assert.ok(health.includes('<LRow name="Last checked"'), "Last checked row");
  assert.ok(health.includes("lastErrorOf(props.profiles)"), "Last error row");
  assert.ok(!/tier\s*===\s*"remote"/.test(health), "no runtime is left out, a hosted server's included");
  const profile = code("settings/integrations/Profile.tsx");
  const signIn = profile.slice(profile.indexOf("function SignIn("), profile.indexOf("function CanDo("));
  assert.ok(signIn.includes('label: "Test connection"') && signIn.includes("testProfiles(props.entry, props.k, [props.p])"));
  assert.ok(signIn.includes('<LRow name="Last checked"') && signIn.includes('name="Last error"'));
  assert.equal(C.hostedByHub({ tier: "remote" }), true, "an Official Remote MCP");
  assert.equal(C.hostedByHub({ tier: "plugin", raw: { runtime: { mode: "remote_mcp" } } }), true, "a plugin of a hosted server");
  assert.equal(C.hostedByHub({ tier: "open", raw: { runtime: { mode: "cli" } } }), false);
});

// ------------------------------------------------------------------ api.ts: what goes to the hub

/** `api.ts` with the hub's line stood in: every command it sends is kept in `sent`, answered by `answers`. */
async function api() {
  const sent = [];
  const answers = {};
  globalThis.__ihApi = { sent, answers };
  const stubs = {
    ...FEATURES_STUB,
    "../../sync": `const send = (n, a) => { globalThis.__ihApi.sent.push([n, a]); const r = globalThis.__ihApi.answers[n]; return { answer: Promise.resolve(typeof r === "function" ? r(a) : (r ?? { ok: true, output: { ok: true } })) }; };
const read = () => Promise.reject(new Error("no hub")); const link = () => 0; const hubTakesSignInCodes = () => true; const useHealth = () => () => null; const useRow = () => () => null; const useRows = () => () => []; const useRowsLoaded = () => ({ rows: () => [], loaded: () => true });`,
    "../areaPage": "const shared = (f) => { let v; return () => (v ??= f()); };",
    "../../files/stream": 'const directOrigin = () => "";',
    "@pill/sync": "const keptOffDevice = () => true;",
  };
  const mod = await load("settings/integrations/api", stubs);
  return { mod, sent, answers };
}

/** An active standing approval for `gate`, for the workspace, as the record keeps one; `more` changes any of it. */
const standing = (id, gate, more = {}, limits = {}) => ({ id, state: "active", scope: { kind: "workspace" }, kind: { kind: "standing", standing: { gate, limits } }, ...more });

test("Assistant auto re-sign-in: rule.add with the member's standing approval; Off removes every approval for it (P2-2)", async () => {
  const { mod, sent, answers } = await api();
  const uber = { id: "uber", name: "Uber" };
  assert.equal((await mod.setAutoReauth(uber, true, [])).ok, true);
  assert.deepEqual(sent.pop(), [
    "rule.add",
    {
      scope: { kind: "workspace" },
      text: "My assistant may sign Uber in again.",
      kind: { kind: "standing", standing: { gate: "integration.auto_reauth:uber", limits: {}, per_thing: false, never: [], notice_after_use: true } },
      private: false,
    },
  ]);
  const rules = [
    standing("rul_1", "integration.auto_reauth:uber"),
    standing("rul_2", "integration.auto_reauth:uber:work"),
    standing("rul_3", "integration.auto_reauth:uber", { state: "removed" }),
    standing("rul_4", "outside"),
    standing("rul_5", "integration.auto_reauth:uberx"),
    standing("rul_6", "integration.auto_reauth:uber", { scope: { kind: "project", project: "prj_1" } }),
  ];
  assert.equal((await mod.setAutoReauth(uber, true, rules)).ok, true);
  assert.equal(sent.length, 0, "on for all of it already: nothing sent");
  assert.equal((await mod.setAutoReauth(uber, false, rules)).ok, true);
  assert.deepEqual(
    sent.splice(0),
    [
      ["rule.remove", { rule: "rul_1" }],
      ["rule.remove", { rule: "rul_2" }],
      ["rule.remove", { rule: "rul_6" }],
    ],
    "every active approval for it, a profile's and a project's too; never another integration's (uberx) or a removed one",
  );
  // On with a profile's approval alone adds the whole integration's.
  assert.equal((await mod.setAutoReauth(uber, true, [standing("rul_2", "integration.auto_reauth:uber:work")])).ok, true);
  assert.equal(sent.splice(0)[0][0], "rule.add");
  // M2: before the rules have come nothing is sent, so no second approval is ever added beside one already there.
  assert.deepEqual(await mod.setAutoReauth(uber, true, [], false), { ok: false, reason: "Still loading" });
  assert.deepEqual(await mod.setAutoReauth(uber, false, rules, false), { ok: false, reason: "Still loading" });
  assert.equal(sent.length, 0, "nothing sent before the rules have come");
  answers["rule.add"] = { ok: false, reason: "members only" };
  assert.deepEqual(await mod.setAutoReauth(uber, true, []), { ok: false, reason: "members only" }, "a refusal comes back to the switch");
});

test("Assistant auto re-sign-in: eligible flows, the gate, and where a profile stands", () => {
  assert.equal(C.autoReauthEligible({ auth: "browser_session" }), true);
  assert.equal(C.autoReauthEligible({ auth: "device_code" }), true);
  for (const auth of ["oauth_pkce", "qr_code", "local_permission", "remote_mcp_oauth", "api_key_guided", "extension_pair", "session_vault", "none"]) assert.equal(C.autoReauthEligible({ auth }), false, auth);
  assert.equal(C.autoReauthGate("uber"), "integration.auto_reauth:uber");
  assert.equal(C.autoReauthGate("uber", "work"), "integration.auto_reauth:uber:work");
  const rule = (gate, more, limits) => standing("rul", gate, more, limits);
  assert.equal(C.autoReauthOf([], "uber", "work"), "off");
  assert.equal(C.autoReauthOf([rule("integration.auto_reauth:uber")], "uber", "work"), "integration");
  assert.equal(C.autoReauthOf([rule("integration.auto_reauth:uber:work")], "uber", "work"), "profile");
  assert.equal(C.autoReauthOf([rule("integration.auto_reauth:uber:home")], "uber", "work"), "off");
  assert.equal(C.autoReauthOf([{ state: "active", scope: { kind: "workspace" }, kind: { kind: "way" }, text: "integration.auto_reauth:uber" }], "uber"), "off", "only a standing approval");
  // Only what the hub honours for the assistant counts (P2-2): for the workspace, for no role, not ended.
  const now = 1_000_000;
  assert.equal(C.autoReauthOf([rule("integration.auto_reauth:uber", { role: "rol_1" })], "uber", "work", now), "off", "a role's approval");
  assert.equal(C.autoReauthOf([rule("integration.auto_reauth:uber", { scope: { kind: "project", project: "prj_1" } })], "uber", "work", now), "off", "a project's approval");
  assert.equal(C.autoReauthOf([rule("integration.auto_reauth:uber", {}, { ends_at: now - 1 })], "uber", "work", now), "off", "an ended approval");
  assert.equal(C.autoReauthOf([rule("integration.auto_reauth:uber", {}, { ends_at: now + 60_000 })], "uber", "work", now), "integration", "one not ended yet");
  // The integration's page: all of it, some profiles alone, or off.
  assert.equal(C.autoReauthState([], "uber"), "off");
  assert.equal(C.autoReauthState([rule("integration.auto_reauth:uber")], "uber"), "all");
  assert.equal(C.autoReauthState([rule("integration.auto_reauth:uber:work")], "uber"), "some", "a profile's own approval never reads Off");
  assert.equal(C.autoReauthState([rule("integration.auto_reauth:uber:work"), rule("integration.auto_reauth:uber")], "uber"), "all");
  assert.equal(C.autoReauthState([rule("integration.auto_reauth:uberx")], "uber"), "off", "another integration's");
  assert.equal(C.autoReauthState([rule("integration.auto_reauth:uber:work", { role: "rol_1" })], "uber", now), "off");
  assert.equal(D.autoReauthLine("all"), "Workspace standing rule");
  assert.equal(D.autoReauthLine("some"), "Some profiles");
  assert.equal(D.autoReauthLine("off"), undefined);
  assert.deepEqual(P.autoReauthSays("integration"), { value: "On", line: "All profiles" });
  assert.deepEqual(P.autoReauthSays("profile"), { value: "On", line: "This profile" });
  assert.deepEqual(P.autoReauthSays("off"), { value: "Off" });
  // Drawn on the integration's page as the member's switch, on a profile's as a row that opens it.
  const detail = code("settings/integrations/Detail.tsx");
  assert.ok(detail.includes("<Show when={autoReauthEligible(props.entry)}>") && detail.includes("<AutoReauthSwitch entry={props.entry} />"));
  assert.ok(detail.includes("setAutoReauth(props.entry, v, rules.rows(), rules.loaded())"), "never before the rules have come (M2)");
  assert.ok(detail.includes("disabled={!rules.loaded()}"));
  assert.equal(D.AUTO_REAUTH.name, "Assistant auto re-sign-in");
});

test("Test connection: each profile on its machine; a hosted server's by the hub, naming no machine", async () => {
  const { mod, sent, answers } = await api();
  const local = { id: "github", tier: "open", raw: { runtime: { mode: "cli" } } };
  const hosted = { id: "notion", tier: "remote", raw: { runtime: { mode: "remote_mcp" } } };
  const plugin = { id: "my-docs", tier: "plugin", raw: { runtime: { mode: "remote_mcp" } } };
  assert.deepEqual(await mod.testProfiles(local, { default_node_id: "n1" }, [prof(), prof({ id: "ipr_2", node_id: "n2" })]), []);
  assert.deepEqual(sent.splice(0), [
    ["integration.profile_test", { integration_id: "github", profile_id: "ipr_1", node_id: "n1" }],
    ["integration.profile_test", { integration_id: "github", profile_id: "ipr_2", node_id: "n2" }],
  ]);
  await mod.testProfiles(hosted, { default_node_id: "n1" }, [prof({ integration_id: "notion" })]);
  await mod.testProfiles(plugin, undefined, [prof({ integration_id: "my-docs", node_id: "n3" })]);
  assert.deepEqual(sent.splice(0), [
    ["integration.profile_test", { integration_id: "notion", profile_id: "ipr_1" }],
    ["integration.profile_test", { integration_id: "my-docs", profile_id: "ipr_1" }],
  ]);
  answers["integration.profile_test"] = (a) => (a.profile_id === "ipr_2" ? { ok: true, output: { ok: false, error: "gh auth login" } } : { ok: true, output: { ok: true } });
  const failed = await mod.testProfiles(local, { default_node_id: "n1" }, [prof(), prof({ id: "ipr_2", name: "Home" })]);
  assert.deepEqual(failed.map((f) => [f.profile.name, f.reason]), [["Home", "gh auth login"]]);
});

test("M7: a profile counts as checked only where the hub ran its test, passed or not", async () => {
  const { mod } = await api();
  const read = mod.testedOf([
    { profile: "passed", answer: { ok: true, output: { kind: "integration_tested", ok: true } } },
    { profile: "failed", answer: { ok: true, output: { kind: "integration_tested", ok: false, error: "gh auth login" } } },
    { profile: "refused", answer: { ok: false, reason: "not allowed" } },
    { profile: "lost", answer: { ok: false, reason: "" } },
    { profile: "older hub", answer: { ok: true, output: { ok: true } } },
  ]);
  assert.deepEqual(read.ran, ["passed", "failed"], "a refusal, a lost line or an answer of no test checked nothing");
  assert.deepEqual(read.failed, [
    { profile: "failed", reason: "gh auth login" },
    { profile: "refused", reason: "not allowed" },
    { profile: "lost", reason: "" },
  ]);
  const apiSrc = code("settings/integrations/api.ts");
  assert.ok(apiSrc.includes("if (ran.length) noteTested(e.id, [], at, []);") && apiSrc.includes("for (const p of ran) noteTested("), "only what ran is stamped");
});

// ------------------------------------------------------------------ Inbox: the sign-in part

test("a sign-in part's target: a profile, a connection, or an account in words", () => {
  assert.deepEqual(K.connectTargetOf({ kind: "connect", integration_id: "uber", integration_profile: "ipr_1" }), { kind: "profile", integration: "uber", profile: "ipr_1" });
  assert.deepEqual(K.connectTargetOf({ kind: "connect", connection: "con_1", account: "work mail" }), { kind: "connection", connection: "con_1", account: "work mail" });
  assert.deepEqual(K.connectTargetOf({ kind: "connect", account: "work mail" }), { kind: "account", account: "work mail" });
  assert.deepEqual(K.connectTargetOf({ kind: "connect", integration_id: "uber" }), { kind: "account", account: "" }, "a profile needs both");
  assert.deepEqual(K.connectTargetOf(null), { kind: "account", account: "" });
});

test("its one action, in Settings' own words: sign, allow or pair again; open the integration; test; a connection's page", () => {
  const p = { kind: "profile", integration: "uber", profile: "ipr_1" };
  assert.equal(K.connectFix(p, "expired", "browser_session"), "Sign in again");
  assert.equal(K.connectFix(p, "unreachable", "device_code"), "Sign in again");
  assert.equal(K.connectFix(p, "expired", "session_vault"), "Sign in again", "a vault is signed in to again, never unlocked here");
  assert.equal(K.connectFix(p, "permission_revoked", "local_permission"), "Allow again");
  assert.equal(K.connectFix(p, "expired", "local_permission"), "Allow again", "M1: a machine's permission is always allowed again");
  assert.equal(K.connectFix(p, "missing_binary", "local_permission"), "Allow again", "a machine's own setup installs as it allows");
  assert.equal(K.connectFix(p, "permission_revoked", "oauth_pkce"), "Allow again");
  assert.equal(K.connectFix(p, "expired", "extension_pair"), "Pair again");
  // P2-3: a tool gone from its machine is installed again on the integration's page; signing in again skips the install.
  for (const auth of ["browser_session", "device_code", "oauth_pkce", "api_key_guided", "qr_code", "extension_pair", "providers", ""]) assert.equal(K.connectFix(p, "missing_binary", auth), "Open integration", auth);
  // M5: signed in by now, the test runs the passing check that answers the ask.
  for (const auth of ["browser_session", "local_permission", "extension_pair"]) assert.equal(K.connectFix(p, "ok", auth), "Test connection", auth);
  assert.equal(K.connectFix({ kind: "connection", connection: "con_1", account: "" }, "sign_in"), "Open connection");
  assert.equal(K.connectFix({ kind: "account", account: "x" }, ""), "", "nothing to open: Not now and words alone");
  assert.deepEqual(["Sign in again", "Allow again", "Pair again"].map(K.opensSheet), [true, true, true]);
  assert.deepEqual(["Open integration", "Test connection", "Open connection", ""].map(K.opensSheet), [false, false, false, false]);
  assert.deepEqual(["Allow again", "Pair again", "Sign in again", "Open integration", ""].map(K.connectHeading), ["Allow again", "Pair again", "Sign in again", "Set up again", "Sign in again"]);
  // M1: the chip says what Settings says for how it signs in.
  assert.deepEqual(["local_permission", "extension_pair", "session_vault", "browser_session", ""].map((a) => C.stateWordFor(a, "expired")), ["Not allowed", "Not paired", "Signed out", "Signed out", "Signed out"]);
  assert.equal(C.stateWordFor("local_permission", "missing_binary"), "Not installed");
  const part = code("asks/ConnectPart.tsx");
  assert.ok(part.includes("openSetup({ integration: t.integration, again: t.profile })"), "signs in over the page it is on");
  assert.ok(part.includes("openIntegrations(t.integration, profile()?.slug || t.profile)"), "the integration's own page for its profile");
  assert.ok(part.includes("openIntegrations(t.connection)"), "a connection's own page");
});

test("Not now: one ask.answer of its own, no, with the revision read and the rewrite guard", () => {
  const part = code("asks/ConnectPart.tsx");
  // One `ask.answer` of its own, felt as it goes (`answerFelt`, #51394 n4).
  assert.ok(part.includes('answerFelt(ask, part, { kind: "no" }, expectRev(ask, part))'));
  assert.ok(part.includes("isRewrittenRefusal(reason)") && part.includes("refusedAsRewritten(ask, part, REWRITTEN)"));
  assert.ok(part.includes("if (props.beforeSend && !props.beforeSend(e)) return;"), "the ask's hold");
  assert.ok(part.includes('data-hold=""'), "a held key never repeats it");
});

test("the record's own answer: Signed in and Verified; Not now; words", () => {
  assert.deepEqual(K.connectAnswer({ value: { kind: "given" }, through: "integration_health" }), { word: "Signed in", verified: true, no: false });
  assert.deepEqual(K.connectAnswer({ value: { kind: "yes" }, through: "integration_health" }), { word: "Signed in", verified: true, no: false });
  assert.deepEqual(K.connectAnswer({ value: { kind: "given" }, through: "web" }), { word: "Signed in", verified: false, no: false });
  assert.deepEqual(K.connectAnswer({ value: { kind: "no" }, through: "web" }), { word: "Not now", verified: false, no: true });
  assert.equal(K.connectAnswer({ value: { kind: "text", text: "\n Use the shared mailbox.\nThanks" } }).word, "Use the shared mailbox.");
  assert.equal(K.connectAnswerLine({ value: { kind: "given" }, through: "integration_health" }), "Signed in, verified");
  assert.equal(K.HEALTH_THROUGH, "integration_health");
  // Answered in words, it reads as any answer in words does (the decision's own words).
  assert.equal(K.drawsAsConnect({ spec: { kind: "connect" } }), true);
  assert.equal(K.drawsAsConnect({ spec: { kind: "connect" }, answer: { value: { kind: "no" } } }), true);
  assert.equal(K.drawsAsConnect({ spec: { kind: "connect" }, answer: { value: { kind: "text", text: "x" } } }), false);
  assert.equal(K.drawsAsConnect({ spec: { kind: "approve" } }), false);
});

test("the scope it touches: names alone, never ids", () => {
  assert.deepEqual(K.affectedOf({ affected_scope: ["Personal", "Home", "Atlas"] }), ["Personal", "Home", "Atlas"]);
  assert.deepEqual(K.affectedOf({ scope: "Personal, Atlas" }), ["Personal", "Atlas"]);
  assert.deepEqual(K.affectedOf({ affected_scope: ["prj_01M97EWDP5QCEZDEZM20FGYDE0", "Atlas"] }), ["Atlas"]);
  assert.deepEqual(K.affectedOf({}), []);
});

test("wired where every other part of its own is: the ask's page, a card, the row, the heading", () => {
  const view = code("asks/AskView.tsx");
  assert.ok(view.includes("when={!drawsAsConnect(p())}") && view.includes("<ConnectPart ask={ask()!} part={p()} heading={false} live={partLive(p())} beforeSend={ownSend} ensureActive={(value) => ensureActive(str(p().id), value)} />"));
  // P2-1: the part brings its own host once its action is pressed; the ask's page mounts none of its own.
  assert.equal((view.match(/<SetupHost \/>/g) ?? []).length, 0, "no host of the page's own");
  const part = code("asks/ConnectPart.tsx");
  assert.ok(part.includes("<Show when={hosting()}>") && part.includes("<SetupHost />") && part.includes("setHosting(true);"), "a host of the part's own once pressed");
  const card = code("asks/AskCard.tsx");
  assert.ok(card.includes("when={!drawsAsConnect(props.part) || props.pending}") && card.includes("<ConnectPart ask={props.askRow ?? { id: props.ask }} part={props.part} inline heading={false} live={props.live} ensureActive={props.ensureActive} trail={props.trail?.()} />"));
  assert.ok(card.includes('s === "connect"') && card.includes("connectAnswerLine(p.answer)"));
  const rows = code("asks/rowAnswer.ts");
  assert.ok(rows.includes('export const CONNECT_ROW = "Account";') && rows.includes('if (k === "connect") return CONNECT_ROW;'));
  assert.ok(code("asks/NeedsYou.tsx").includes("r.why === CONNECT_ROW") && code("asks/MobileInbox.tsx").includes("why() === CONNECT_ROW"));
  const q = code("asks/Questions.tsx");
  assert.ok(q.includes('"Sign in again"') && q.includes("`Sign in to ${str(s.account)}`"), "a legacy account keeps its own heading");
});

test("the surface's own rules: no mid-dot, no status dot, no prose for a state, every hub call through api.ts", () => {
  for (const f of ["asks/ConnectPart.tsx", "asks/connect.ts", "design/connect-part.css"]) {
    const text = source(f);
    assert.doesNotMatch(text, /[·•]|&middot;/, `${f}: no mid-dot`);
    assert.doesNotMatch(text, /class="[^"]*dot/, `${f}: no status dot`);
    assert.doesNotMatch(text, /Needs you|webhook|\bNodes?\b/, `${f}: the glossary`);
  }
  const css = source("design/connect-part.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i, "tokens only");
  assert.doesNotMatch(css, /subgrid/, "a flat ledger: no subgrid (iOS WebKit voids)");
  for (const f of ["settings/integrations/Detail.tsx", "settings/integrations/Profile.tsx"]) {
    const text = source(f);
    assert.doesNotMatch(text, /\bsend\(|\bread\(|"integration\.[a-z_]+"|"rule\.[a-z_]+"/, `${f}: every hub call goes through api.ts`);
    assert.doesNotMatch(text, /[·•]/, `${f}: no mid-dot`);
  }
  // Disjoint files (IH-2 Lane A): the dismissal notice and the setup kinds stay as they are.
  for (const f of ["asks/noticeDismiss.ts", "settings/integrations/SetupKinds.tsx"]) assert.doesNotMatch(source(f), /IH-2|ConnectPart|auto_reauth/, `${f} untouched`);
});

// ------------------------------------------------------------------ no phantom "Connected" (itm_01MA7KBN3MNKNZXSTJW38FBPSA)

test("a connection with nothing signed in yet is never Added or Connected, and an unchecked one is never counted as connected", () => {
  const wa = byId("wacli");
  const studio = [mac("n1", "Studio")];
  const k = (id) => conn({ integration_id: id });
  // No profile on a way that signs in: its own words, by how it signs in, with the sign-in that starts it.
  assert.deepEqual(pick(C.health(wa, k("wacli"), [], studio)), { word: "Not signed in", fault: false, status: "Not signed in" });
  assert.equal(C.health(wa, k("wacli"), [], studio).fix, "Sign in");
  assert.deepEqual(C.notYetWords("extension_pair"), { word: "Not paired", fix: "Pair" });
  assert.deepEqual(C.notYetWords("local_permission"), { word: "Not allowed", fix: "Allow" });
  assert.deepEqual(C.notYetWords("qr_code"), { word: "Not signed in", fix: "Sign in" });
  // Nothing to sign in to: Added, as before.
  const none = CAT.find((e) => e.auth === "none");
  assert.ok(none, "an entry with nothing to sign in to");
  assert.equal(C.health(none, k(none.id), [], studio).word, "Added");
  assert.equal(C.signsIn(none), false);
  assert.equal(C.signsIn(wa), true);
  // Several ways: the connection's own way decides; one that names none counts only where every way signs in.
  const ways = { auth: "providers", setup: { providers: [{ id: "key", flow: "api_key_guided" }, { id: "open", flow: "none" }] } };
  assert.equal(C.signsIn(ways, { way: "key" }), true);
  assert.equal(C.signsIn(ways, { way: "open" }), false);
  assert.equal(C.signsIn(ways, {}), false);
  assert.equal(C.signsIn({ auth: "providers", setup: { providers: [{ id: "a", flow: "device_code" }, { id: "b", flow: "oauth_pkce" }] } }), true);
  // An unchecked profile (a setup left before it finished): Unchecked, never Connected, with Sign in offered.
  const left = C.health(wa, k("wacli"), [prof({ integration_id: "wacli", auth_state: "unchecked", name: "Phone" })], studio);
  assert.deepEqual(pick(left), { word: "Unchecked", fault: false, status: "Unchecked" });
  assert.equal(left.fix, "Sign in");
  // The sidebar's count: only a ready connection is connected.
  const ready = C.health(wa, k("wacli"), [prof({ integration_id: "wacli", auth_state: "ok" })], studio);
  assert.equal(ready.word, "Connected");
  assert.deepEqual(C.areaSays([ready, left, C.health(wa, k("wacli"), [], studio)]), { waits: 0, says: "1 of 3 connected" });
  assert.deepEqual(C.areaSays([left]), { waits: 0, says: "0 of 1 connected" });
  assert.deepEqual(C.areaSays([ready, ready]), { waits: 0, says: "2 connected" });
  assert.deepEqual(C.areaSays([]), { waits: 0, says: "Nothing connected" });
  // A plugin not approved yet is In test: agents cannot use it, so never counted as connected (Review 1 P2-3).
  // Read off the state's own flag (`notYet`), never its word (Review 2 minor 1): a permission never allowed yet and one
  // taken back are both "Not allowed", but only the first is not ready; the second is a fault.
  const im = byId("imessage");
  const notAllowedYet = C.health(im, k("imessage"), [], studio);
  const revoked = C.health(im, k("imessage"), [prof({ integration_id: "imessage", auth_state: "permission_revoked", name: "Mac" })], studio);
  assert.deepEqual([notAllowedYet.word, notAllowedYet.fault, revoked.word, revoked.fault], ["Not allowed", false, "Not allowed", true]);
  const inTest = C.pluginHealth({ state: "test" }, []);
  for (const [h, is] of [[left, false], [C.health(wa, k("wacli"), [], studio), false], [notAllowedYet, false], [inTest, false], [ready, true], [revoked, true]]) {
    assert.equal(C.readyHealth(h), is, `${h.word}${h.fault ? " (fault)" : ""}`);
  }
  assert.equal(C.readyHealth({ word: "Unchecked" }), true, "a word alone says nothing: only the flag does");
  // The Connected tab lists an abandoned WhatsApp setup and a plugin in test with their honest word, and its pill counts
  // every row listed (itm_01MAESWGCG1G3ZN7BWCZR627RA); the sidebar counts the ready ones alone (Review 1 P2-3).
  const rows = [ready, left, C.health(wa, k("wacli"), [], studio), inTest];
  assert.deepEqual(rows.map(C.readyHealth), [true, false, false, false]);
  assert.equal(C.areaSays(rows).says, "1 of 4 connected");
  assert.equal(C.areaSays([left]).says, "0 of 1 connected");
  assert.equal("connectedCount" in C, false, "no ready-only tab count");
  const area = source("settings/integrations/Area.tsx");
  assert.match(area, /name: "Connected", n: props\.rows\.length \}/, "the tab's pill is every row listed");
});

test("Health's action for an unchecked profile is its sign-in (Test connection stays on the Status row); none yet starts one", () => {
  const wa = byId("wacli");
  const studio = [mac("n1", "Studio")];
  const phone = prof({ id: "ipr_p", integration_id: "wacli", auth_state: "unchecked", name: "Phone" });
  const ipad = prof({ id: "ipr_i", integration_id: "wacli", auth_state: "unchecked", name: "iPad" });
  const k = conn({ integration_id: "wacli" });
  const one = D.healthFix(wa, C.health(wa, k, [phone], studio), [phone]);
  assert.equal(one.label, "Sign in");
  assert.equal(one.profile.id, "ipr_p", "signs in again as itself");
  assert.equal(D.healthFix(wa, C.health(wa, k, [phone, ipad], studio), [phone, ipad]).label, "Sign in: Phone");
  const fresh = D.healthFix(wa, C.health(wa, k, [], studio), []);
  assert.equal(fresh.label, "Sign in");
  assert.equal(fresh.profile, undefined, "a first sign-in");
  // A connected one still offers Test connection alone.
  const ok = prof({ integration_id: "wacli", auth_state: "ok" });
  assert.equal(D.healthFix(wa, C.health(wa, k, [ok], studio), [ok]), null);
  const detail = source("settings/integrations/Detail.tsx");
  assert.match(detail, /const testToo = \(\) => props\.h\.word === AUTH_STATE_WORD\.unchecked && !!fix\(\) && props\.profiles\.length > 0;/);
  assert.match(detail, /testToo\(\) && !testing\(\) \? \(\n\s*<button type="button" class="u-btn" onClick=\{\(\) => void test\(\)\}>\n\s*Test connection/);
});
