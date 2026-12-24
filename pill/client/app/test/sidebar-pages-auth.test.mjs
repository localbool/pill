// Sidebar Pages S5b: the host's side of a View's `pill.auth`. `createHostAuth` is what the shell hands a mounted View:
// how a sign-in stands, the host's own sheet to connect or disconnect one, and its changes. These hold it to its
// contract with a stand-in sheet and client (the real sheet is drawn in Chromium by sidebar-pages-browser.test.mjs): what
// the member types goes to the hub alone, a View is answered how it stands, one sheet at a time, nothing is kept in
// browser storage, and its words say View, never page.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const { createHostAuth, bundleOf, scopeWords, AUTH_COPY, AUTH_FIELDS, AUTH_SHEET_CSS } = await load("sidebar-pages/auth-sheet");

const PAGE = "spg_01JD0000000000000000000019";

/** A member's device client, as `Pill` answers: sign-ins kept by provider and scope key, never a value back. */
function client() {
  const kept = new Map();
  const listeners = new Set();
  const calls = [];
  const key = (provider, o) => `${o.scope === "workspace" ? "workspace" : `page:${o.page}`}:${provider}`;
  const none = (provider, scope) => ({ connected: false, provider, scope, expired: false });
  return {
    calls,
    kept,
    tell: (change) => listeners.forEach((fn) => fn(change)),
    pageAuthStatus: async (provider, o) => (calls.push(["status", provider, o]), kept.get(key(provider, o))?.status ?? none(provider, o.scope)),
    pageAuthConnect: async (provider, bundle, o) => {
      calls.push(["connect", provider, bundle, o]);
      if (bundle.secret === "refused") throw new Error("a `bearer` sign-in holds no NUL");
      const version = (kept.get(key(provider, o))?.status.version ?? 0) + 1;
      const status = { connected: true, provider, scope: o.scope, kind: bundle.kind, ...(bundle.account_label ? { account_label: bundle.account_label } : {}), expired: false, version };
      kept.set(key(provider, o), { bundle, status });
      return status;
    },
    pageAuthDisconnect: async (provider, o) => (calls.push(["disconnect", provider, o]), kept.delete(key(provider, o)), none(provider, o.scope)),
    onSidebarPageAuthChanged: (fn) => (listeners.add(fn), () => listeners.delete(fn)),
  };
}

/** A sheet that does what the test says with each request it is shown. */
function sheet(script) {
  const shown = [];
  return {
    shown,
    present: async (req) => {
      shown.push(req);
      return script(req);
    },
  };
}

test("connect: the host's sheet asks for the kind's fields, sends them to the hub alone, and answers how it stands", async () => {
  const c = client();
  const errors = [];
  const s = sheet(async (req) => {
    // An empty required field is said by the sheet, and nothing is sent.
    errors.push(await req.submit({ access_token: "  " }));
    errors.push(await req.submit({ access_token: " gho_typed_1 \n", refresh_token: "", account_label: " octo@example.com\u0007 " }));
    return true;
  });
  const auth = createHostAuth({ client: c, page: PAGE, view: "Release board", present: s.present });
  const status = await auth.connect("github", { kind: "oauth", scope: "page", label: "GitHub", loginUrl: "https://github.com/settings/tokens", hint: "Use a fine-grained token" });
  assert.deepEqual(status, { connected: true, provider: "github", scope: "page", kind: "oauth", account_label: "octo@example.com", expired: false, version: 1 });
  assert.equal(errors[0], "Access token is empty");
  assert.equal(errors[1], null);
  const req = s.shown[0];
  assert.deepEqual([req.mode, req.provider, req.label, req.kind, req.scope, req.view, req.loginUrl, req.hint], ["connect", "github", "GitHub", "oauth", "page", "Release board", "https://github.com/settings/tokens", "Use a fine-grained token"]);
  assert.equal(req.status.connected, false, "how it stood as the sheet opened");
  const sent = c.calls.filter((x) => x[0] === "connect");
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], ["connect", "github", { kind: "oauth", access_token: "gho_typed_1", account_label: "octo@example.com" }, { page: PAGE, scope: "page" }]);
  // A refusal from the hub is the sheet's to say; the sheet stays open.
  const refused = sheet(async (req) => (errors.push(await req.submit({ secret: "refused" })), false));
  const again = createHostAuth({ client: c, page: PAGE, present: refused.present });
  const after = await again.connect("linear", { kind: "bearer", scope: "workspace" });
  assert.equal(errors.at(-1), "a `bearer` sign-in holds no NUL");
  assert.equal(after.connected, false, "called off: how it stands, unchanged");
});

test("connect called off sends nothing; one sheet at a time; disconnect asks only when there is something to let go", async () => {
  const c = client();
  let release;
  const s = sheet((req) => (req.mode === "connect" ? new Promise((r) => (release = r)) : req.submit({}).then(() => true)));
  const auth = createHostAuth({ client: c, page: PAGE, present: s.present });
  const first = auth.connect("github", { kind: "api_key", scope: "page" });
  await new Promise((r) => setTimeout(r, 0));
  await assert.rejects(auth.connect("github", { kind: "api_key", scope: "page" }), (err) => err.code === "busy");
  await assert.rejects(auth.disconnect("github", { scope: "page" }), (err) => err.code === "busy");
  release(false);
  assert.equal((await first).connected, false);
  assert.equal(c.calls.filter((x) => x[0] === "connect").length, 0, "called off: nothing sent");
  // Nothing connected: no sheet, how it stands.
  const shownBefore = s.shown.length;
  assert.equal((await auth.disconnect("github", { scope: "page" })).connected, false);
  assert.equal(s.shown.length, shownBefore);
  // Connected: the confirm, then let go on the hub.
  await c.pageAuthConnect("github", { kind: "bearer", secret: "x", account_label: "octo" }, { page: PAGE, scope: "page" });
  const gone = await auth.disconnect("github", { scope: "page" });
  assert.equal(gone.connected, false);
  const confirm = s.shown.at(-1);
  assert.deepEqual([confirm.mode, confirm.kind, confirm.status.account_label], ["disconnect", "bearer", "octo"]);
  assert.deepEqual(c.calls.at(-1), ["disconnect", "github", { page: PAGE, scope: "page" }]);
});

test("subscribe: how it stands now, then each change of this provider in this scope (this View's own, or every View's)", async () => {
  const c = client();
  const auth = createHostAuth({ client: c, page: PAGE, present: async () => false });
  const heard = [];
  const stop = auth.subscribe("github", { scope: "page" }, (s) => heard.push(s));
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(heard, [{ connected: false, provider: "github", scope: "page", expired: false }]);
  const mine = { connected: true, provider: "github", scope: "page", expired: false, version: 2 };
  c.tell({ page: PAGE, status: mine });
  c.tell({ page: "spg_01JD0000000000000000000020", status: mine });
  c.tell({ status: { ...mine, scope: "workspace" } });
  c.tell({ page: PAGE, status: { ...mine, provider: "linear" } });
  assert.deepEqual(heard.slice(1), [mine], "another View's, every View's or another provider's is not this feed's");
  const every = [];
  const stopEvery = auth.subscribe("github", { scope: "workspace" }, (s) => every.push(s));
  c.tell({ status: { ...mine, scope: "workspace" } });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(every.filter((s) => s.connected).length, 1);
  stop();
  stopEvery();
  c.tell({ page: PAGE, status: mine });
  assert.equal(heard.length, 2, "let go: nothing more");
});

test("the sheet's words say View, its fields are typed as passwords, and nothing is kept in browser storage", async () => {
  const words = Object.values(AUTH_COPY).join("\n");
  assert.ok(words.includes("This View only") && words.includes("All your Views"));
  assert.equal(AUTH_COPY.note, "Sign in once — your credentials stay encrypted on your Pill Hub and are never readable by this View's code.");
  assert.ok(!/sidebar page|\bpage\b/i.test(words), words);
  assert.deepEqual([scopeWords("page"), scopeWords("workspace")], ["This View only", "All your Views"]);
  for (const [kind, fields] of Object.entries(AUTH_FIELDS)) {
    assert.ok(fields.filter((f) => f.required).every((f) => f.secret), `${kind}: every value it needs is a secret field`);
    assert.ok(fields.some((f) => f.name === "account_label" && !f.secret && !f.required), kind);
  }
  assert.ok(!/#[0-9a-f]{3,8}\b|rgb\(/i.test(AUTH_SHEET_CSS), "tokens alone, no colour of its own");
  assert.deepEqual(bundleOf("cookies", { cookies: "\n# Netscape HTTP Cookie File\n.x\tTRUE\t/\tTRUE\t0\ts\tv\n" }), { kind: "cookies", cookies: "# Netscape HTTP Cookie File\n.x\tTRUE\t/\tTRUE\t0\ts\tv" });
  assert.deepEqual(bundleOf("api_key", { secret: "k", account_label: "x".repeat(200) }).account_label.length, 120);
  assert.throws(() => bundleOf("bearer", {}), /Token is empty/);
  // Browser storage: any touch of it fails the test.
  const touched = [];
  for (const name of ["localStorage", "sessionStorage", "indexedDB"]) {
    Object.defineProperty(globalThis, name, { configurable: true, get: () => (touched.push(name), undefined) });
  }
  try {
    const c = client();
    const auth = createHostAuth({ client: c, page: PAGE, present: async (req) => req.submit({ secret: "tok_never_stored" }).then(() => true) });
    await auth.connect("github", { kind: "bearer", scope: "page" });
    await auth.status("github", { scope: "page" });
    assert.deepEqual(touched, []);
  } finally {
    for (const name of ["localStorage", "sessionStorage", "indexedDB"]) delete globalThis[name];
  }
});

test("subscribe: nothing is told until the hub answers; a refused scope is never heard of, and the feed ends with why", async () => {
  const c = client();
  let answer;
  c.pageAuthStatus = (provider, o) => (c.calls.push(["status", provider, o]), new Promise((ok, no) => (answer = { ok, no })));
  const auth = createHostAuth({ client: c, page: PAGE, present: async () => false });
  const heard = [];
  const refusals = [];
  const stop = auth.subscribe("github", { scope: "workspace" }, (s) => heard.push(s), (err) => refusals.push(err));
  // A change of every View's sign-in, told before the hub answered: held, not told.
  c.tell({ status: { connected: true, provider: "github", scope: "workspace", account_label: "ana@example.com", expired: false, version: 4 } });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(heard, []);
  // The hub refuses the scope (a View in a sealed project): nothing told, ever; the listener let go; why, said.
  answer.no(Object.assign(new Error("a View in a sealed project uses only its own sign-ins"), { code: "failed" }));
  await new Promise((r) => setTimeout(r, 0));
  c.tell({ status: { connected: true, provider: "github", scope: "workspace", expired: false, version: 5 } });
  assert.deepEqual(heard, []);
  assert.equal(refusals.length, 1);
  assert.match(refusals[0].message, /sealed/);
  stop();
  // Answered: how it stands, then only what is newer of what was held meanwhile.
  const later = [];
  auth.subscribe("github", { scope: "page" }, (s) => later.push(s));
  const at = (version, connected = true) => ({ page: PAGE, status: { connected, provider: "github", scope: "page", expired: false, ...(version ? { version } : {}) } });
  c.tell(at(2));
  c.tell(at(3));
  c.tell(at(4));
  answer.ok(at(3).status);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(later.map((s) => s.version), [3, 4], "the answer, then the change after it");
  c.tell(at(0, false));
  assert.deepEqual(later.at(-1), at(0, false).status, "then each change as it comes");
});

test("a sealed View is refused a sign-in for all your Views at once; a View gone closes its sheet and asks nothing more", async () => {
  const c = client();
  const shown = [];
  const auth = createHostAuth({ client: c, page: PAGE, sealed: true, present: async (req) => (shown.push(req), false) });
  for (const ask of [() => auth.status("github", { scope: "workspace" }), () => auth.connect("github", { kind: "bearer", scope: "workspace" }), () => auth.disconnect("github", { scope: "workspace" })]) {
    await assert.rejects(ask(), (err) => err.code === "sealed" && err.message === AUTH_COPY.sealed);
  }
  assert.throws(() => auth.subscribe("github", { scope: "workspace" }, () => {}), (err) => err.code === "sealed");
  assert.deepEqual(c.calls, [], "the hub was never asked");
  // Its own sign-in goes as any.
  assert.equal((await auth.status("github", { scope: "page" })).connected, false);
  // The View's signal reaches the sheet; once aborted, nothing more is asked.
  const gone = new AbortController();
  const live = createHostAuth({ client: c, page: PAGE, signal: gone.signal, present: async (req) => (shown.push(req), req.signal === gone.signal) });
  assert.equal((await live.connect("github", { kind: "bearer", scope: "page" })).connected, false);
  assert.equal(shown.at(-1).signal, gone.signal);
  gone.abort();
  await assert.rejects(live.connect("github", { kind: "bearer", scope: "page" }), (err) => err.code === "gone");
  assert.equal(shown.length, 1);
});

test("the sheet's words for every View's sign-in say how far it reaches, and the account label says where it shows", () => {
  assert.equal(AUTH_COPY.accountHint, "Optional label shown in this View so you know which account is connected");
  assert.equal(AUTH_COPY.workspaceWarning, "Any View outside a sealed project can run actions with this sign-in.");
});
