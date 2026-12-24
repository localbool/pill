// A program's own OAuth sign-in run by the hub (`oauth_pkce` with `auth.oauth.token_env`): Email's Google and
// Microsoft ways and Zoho Cliq. Which ways the sheet signs in through the hub (`hubSignIn`, the roster's `hub_signin`),
// that the sheet runs the hub's sign-in with the program added first and tested after, that the member's own client is
// shown the addresses to allow, and that lowering such a profile's level asks first (it signs it out). No page.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, "../src");
const PLUGINS = resolve(HERE, "../../../plugins/integrations");
const source = (rel) => readFileSync(resolve(SRC, rel), "utf8");
const KINDS = source("settings/integrations/SetupKinds.tsx");
const PROFILE = source("settings/integrations/Profile.tsx");
const ROSTER = source("settings/integrations/roster.gen.ts");

const types = await load("settings/integrations/catalog");
const manifest = (folder) => JSON.parse(readFileSync(resolve(PLUGINS, folder, "pill-plugin.json"), "utf8"));
const rosterOf = (id) => {
  const line = ROSTER.split("\n").find((l) => l.includes(`"id":"${id}"`));
  assert.ok(line, id);
  return JSON.parse(line.trim().replace(/,$/, ""));
};

test("Google Cloud and Firebase sign in one way, with a pasted code; the roster says it as their manifests do", () => {
  for (const id of ["gcp", "firebase"]) {
    const [m, own] = [rosterOf(`dev.pill.${id}`), manifest(id).auth];
    assert.deepEqual([m.auth.providers, m.auth.secrets, m.auth.fields], [undefined, undefined, undefined], `${id}: one way, no key and no field`);
    assert.ok(types.pastesCode(m.auth) && types.pastesCode(own), id);
    assert.deepEqual([m.auth.login_stdin_code, m.auth.login_complete_args], [own.login_stdin_code, own.login_complete_args], id);
    assert.equal(types.withoutCodeWays(m), null, `${id}: its one way left out, there is none, so it is not listed`);
  }
});

test("on a hub from before pasted codes, a way that needs one is left out where there are others", () => {
  const code = { id: "b", name: "Account", flow: "oauth_pkce", login_stdin_code: true };
  const key = { id: "a", name: "Key", note: "A key", flow: "api_key_guided", secrets: [{ name: "key" }] };
  const two = { id: "x", name: "X", auth: { providers_label: "How to connect", legacy_provider: "a", providers: [code, key] } };
  const old = types.withoutCodeWays(two);
  assert.deepEqual(old.auth, { flow: "api_key_guided", secrets: key.secrets }, "one way, naming no provider");
  // Laid over that hub's own manifest (its flow beside the roster's providers): the same one way.
  assert.deepEqual(types.withoutCodeWays({ ...two, auth: { ...two.auth, flow: "api_key_guided", secrets: key.secrets } }).auth, old.auth);
  assert.equal(two.auth.providers.length, 2, "the manifest given is left as it was");
  const aws = rosterOf("dev.pill.aws");
  assert.equal(types.withoutCodeWays(aws), aws, "no way of its needs one");
  const three = types.withoutCodeWays({ id: "x", name: "X", auth: { providers_label: "How to connect", legacy_provider: "a", providers: [{ id: "a", flow: "api_key_guided" }, { id: "b", flow: "oauth_pkce", login_stdin_code: true }, { id: "c", flow: "device_code" }] } });
  assert.deepEqual([three.auth.providers.map((p) => p.id), three.auth.legacy_provider], [["a", "c"], "a"]);
  const only = { id: "x", name: "X", auth: { providers_label: "How to connect", providers: [code, { ...code, id: "c", login_stdin_code: undefined, login_complete_args: ["login", "{code}"] }] } };
  assert.equal(types.withoutCodeWays(only), null, "every way needs one: no way in");
  const none = { id: "x", name: "X" };
  assert.equal(types.withoutCodeWays(none), none, "a manifest that signs in no way is as it is");
});

test("the hub signs in oauth_pkce ways with a token_env and no login of the program's own", () => {
  const hub = { flow: "oauth_pkce", oauth: { authorize_url: "https://accounts.example.com/auth", token_env: "EX_ACCESS_TOKEN" } };
  assert.equal(types.hubSignIn(hub), true);
  assert.equal(types.hubSignIn({ flow: "oauth_pkce", hub_signin: true }), true, "the roster's own word");
  assert.equal(types.hubSignIn({ ...hub, login_args: ["auth", "login"] }), false, "a program that signs itself in");
  // One finished with a pasted code: as the roster says it (no login_args) and as the hub's catalog does.
  for (const way of [{ flow: "oauth_pkce", login_stdin_code: true }, { flow: "oauth_pkce", login_args: ["login"], login_complete_args: ["login", "{code}"] }]) {
    assert.equal(types.pastesCode(way), true);
    assert.equal(types.hubSignIn(way), false);
  }
  for (const way of [hub, undefined, { flow: "oauth_pkce", login_args: ["login"] }, { flow: "oauth_pkce", login_stdin_code: false, login_complete_args: [] }, { flow: "device_code", login_stdin_code: true }]) assert.equal(types.pastesCode(way), false);
  assert.equal(types.hubSignIn({ flow: "oauth_pkce", oauth: { authorize_url: "https://accounts.example.com/auth" } }), false, "no token_env");
  assert.equal(types.hubSignIn({ ...hub, flow: "device_code" }), false);
  assert.equal(types.hubSignIn({ flow: "api_key_guided", hub_signin: true }), false, "only oauth_pkce");
  assert.equal(types.hubSignIn(undefined), false);
});

test("the roster marks Email's Google and Outlook ways, Zendesk, Zoho Cliq and QuickBooks, and no other way", () => {
  const email = rosterOf("dev.pill.emails");
  const marked = email.auth.providers.filter((w) => w.hub_signin).map((w) => w.id);
  assert.deepEqual(marked, ["google_oauth", "outlook_oauth"]);
  assert.deepEqual(email.auth.providers.map((w) => w.id), ["gmail", "google_oauth", "outlook_oauth", "outlook", "icloud", "fastmail", "custom"], "every app-password way kept, in its place");
  const cliq = rosterOf("dev.pill.zoho-cliq");
  assert.equal(cliq.auth.hub_signin, true);
  assert.equal(cliq.runtime.mode, "cli");
  assert.deepEqual(cliq.runtime.capability_tiers, ["read_only", "standard"]);
  assert.deepEqual(cliq.auth.fields[0].options.map((o) => o.value), ["us", "eu", "in", "au", "ca", "sa", "jp", "ae", "uk"]);
  assert.deepEqual(cliq.triggers, [{ id: "messages.new", name: "New message", kind: "poll", poll_interval_secs: 30, description: "A new message in a chat or channel you are in." }]);
  const zendesk = rosterOf("dev.pill.zendesk");
  assert.equal(zendesk.auth.hub_signin, true);
  assert.deepEqual(zendesk.auth.fields.map((f) => f.name), ["subdomain", "client_id"], "a public client: no secret to type");
  // Every other built-in way is drawn as it was.
  const all = ROSTER.split("\n").filter((l) => l.trim().startsWith('{"id":"')).map((l) => JSON.parse(l.trim().replace(/,$/, "")));
  const others = all.flatMap((m) => [m.auth, ...(m.auth.providers ?? [])].filter((w) => w.hub_signin).map((w) => `${m.id}:${w.id ?? ""}`));
  assert.deepEqual(others.sort(), ["dev.pill.emails:google_oauth", "dev.pill.emails:outlook_oauth", "dev.pill.quickbooks:", "dev.pill.zendesk:", "dev.pill.zoho-cliq:"].sort());
  // A program that runs its own browser sign-in (vdirsyncer's Google) is not one.
  assert.ok(!rosterOf("dev.pill.vdirsyncer").auth.providers.find((w) => w.id === "google").hub_signin);
});

test("a way signed in with Pill's own client gives the member no address to allow", () => {
  const books = rosterOf("dev.pill.quickbooks").auth;
  assert.equal(books.oauth_redirect, "broker");
  assert.equal(types.brokered(books), true);
  assert.equal(types.hubSignIn(books), true);
  assert.deepEqual([books.fields.map((f) => f.name), books.secrets], [["environment"], undefined], "no client ID or secret is asked for");
  // A plugin's own manifest, as the hub answers it.
  assert.equal(types.brokered({ flow: "oauth_pkce", oauth: { broker_url: "https://broker.example.com/x" } }), true);
  assert.equal(types.hubSignIn({ flow: "oauth_pkce", oauth: { discovery_url: "https://x.example.com/d", token_env: "X" } }), true);
  for (const w of [undefined, rosterOf("dev.pill.zoho-cliq").auth, rosterOf("dev.pill.emails").auth.providers.find((p) => p.id === "google_oauth")]) assert.equal(types.brokered(w), false);
});

test("no secret or token variable reaches the sheet, and the manifests agree with the roster", () => {
  for (const [folder, id] of [["emails", "dev.pill.emails"], ["zoho-cliq", "dev.pill.zoho-cliq"]]) {
    const line = ROSTER.split("\n").find((l) => l.includes(`"id":"${id}"`));
    for (const word of ["token_env", "ZOHO_CLIQ_ACCESS_TOKEN", "HIMALAYA_OAUTH_CLIENT_SECRET", "ZOHO_CLIQ_CLIENT_SECRET", "token_url", "authorize_url"]) {
      assert.ok(!line.includes(word), `${id} carries ${word}`);
    }
    const m = manifest(folder);
    const ways = m.auth.providers ?? [m.auth];
    for (const w of ways.filter((w) => w.flow === "oauth_pkce")) assert.ok(w.oauth.token_env && w.oauth.client_secret === "{client_secret}", `${folder}:${w.id}`);
  }
});

test("the sheet runs the hub's sign-in for such a way, the program added first and tested after", () => {
  assert.match(KINDS, /function OauthKind\(p: \{ x: Setup \}\): JSX\.Element \{\n(\s*\/\/.*\n)*\s*if \(hubSignIn\(p\.x\.way\)\) return <RemoteKind x=\{p\.x\} cli \/>;/);
  const kind = KINDS.slice(KINDS.indexOf("function RemoteKind("), KINDS.indexOf("// ------------------------------------------------------------------ browser_session"));
  const install = kind.indexOf("await x.install()");
  const connection = kind.indexOf("await x.connection()");
  const start = kind.indexOf("remoteMcpOauthStart(");
  const tested = kind.indexOf("profileTest(x.entry.id, made.id, x.host())");
  assert.ok(install > 0 && install < connection && connection < start && start < tested, "install, connection, sign-in, test");
  assert.match(kind, /if \(cli\) \{\n\s+const added = await x\.install\(\);/, "the program put on its machine at every sign-in, a sign-in again too");
  assert.match(kind, /if \(cli && !x\.conn\(\)\?\.default_node_id && x\.host\(\)\) \{\n\s+const placed = await updateConnection\(\{ connection: k\.id, default_node: x\.host\(\) \}\);/, "a profile moved from a hosted sign-in gets its machine");
  assert.match(kind, /if \(cli\) return brokered\(x\.way\) \? \[\] : \[cliRedirect\(x\.way, hubCallbackOrigin\(\), REMOTE_MCP_CALLBACK_PATH\)\];/, "the one address the hub sends, alone");
  assert.match(kind, /redirects\(\)\.length === 1 \? "Redirect URI" : "Redirect URIs"/, "one address, said as one");
  assert.match(kind, /<Show when=\{!cli\}>\s*<div class="um-int-f" data-k="whose">/, "no closed-server line for Pill's own program");
});

test("the redirect shown is the one the hub sends: loopback where pinned or where no vendor takes the hub's name", () => {
  const PATH = "/oauth/remote-mcp/callback";
  const google = rosterOf("dev.pill.emails").auth.providers.find((w) => w.id === "google_oauth");
  const outlook = rosterOf("dev.pill.emails").auth.providers.find((w) => w.id === "outlook_oauth");
  assert.equal(google.oauth_redirect, "loopback", "Google's Desktop clients take loopback alone");
  assert.equal(types.cliRedirect(google, "https://hub.example.com", PATH), "http://127.0.0.1:51180/");
  assert.equal(types.cliRedirect(outlook, "https://hub.example.com", PATH), "https://hub.example.com/oauth/remote-mcp/callback");
  for (const origin of ["https://hub.tail", "https://hub.local", "https://box.internal", "https://single"]) assert.equal(types.cliRedirect(outlook, origin, PATH), "http://127.0.0.1:51180/", origin);
  assert.equal(types.cliRedirect(outlook, "http://127.0.0.1:8790", PATH), "http://127.0.0.1:8790/oauth/remote-mcp/callback", "on this machine");
  assert.equal(types.cliRedirect(outlook, undefined, PATH), "http://127.0.0.1:51180/");
  assert.equal(types.cliRedirect(outlook, "http://192.168.1.4:8790", PATH), "http://127.0.0.1:51180/", "a screen the callback cannot sit on: pasted back");
  for (const origin of ["https://192.168.1.4", "https://10.0.0.1:8443", "https://pill.example.com.", "https://pill..example.com", "https://-bad.example.com", "https://user@hub.example.com", "https://hub.example.com/path"]) {
    assert.equal(types.cliRedirect(outlook, origin, PATH), "http://127.0.0.1:51180/", `${origin}: the hub's callback cannot sit there`);
  }
  assert.equal(types.cliRedirect(outlook, "https://hub.example.com:8443", PATH), "https://hub.example.com:8443/oauth/remote-mcp/callback", "a port of its own");
});

test("an expired program sign-in shows the hub's own reason alone, never a test's output", () => {
  assert.match(PROFILE, /HUB_SIGN_OUT_REASONS = \["Sign-in ended, sign in again", "Level lowered, sign in again"\]/);
  assert.match(PROFILE, /hubSignIn\(wayOf\(\{ setup: e\.setup \}, p\)\) && HUB_SIGN_OUT_REASONS\.includes\(reason\) \? reason : ""/);
});

test("lowering such a profile's level asks first: it signs it out", () => {
  assert.match(PROFILE, /=== "remote_mcp_oauth" \|\| hubSignIn\(wayOf\(e, p\)\)/);
});
