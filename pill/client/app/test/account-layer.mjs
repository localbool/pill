// The account harnesses' sign-ins stood in on a page, for the pictures and the layout lint: OpenCode and Muse Code
// accounts and their sign-in rows, their commands answered on the page (nothing sent anywhere), and the hub's
// `accounts.list` read told of them, as resets.mjs stands in saved resets. Install `LAYER` once a page is up, before any
// page that watches accounts is drawn (a list watched before it never hears of it), and again after a reload;
// `window.__shot` then sets the rows: `account(name, row | null)`, `signIn(account, state, cause)`,
// `clearSignIns(account)`, `auth[harness]`, `patch` (a real account's row patched by name), `tell()`.
// `clear()` takes every stand-in away again.

const J = JSON.stringify;
export const DEVICE_CODE = "WDJB-MJHT";
export const DEVICE_LINK = "https://opencode.ai/auth/device";

/** The layer: account and sign-in rows stood in for OpenCode and Muse Code, their commands answered here. */
export const LAYER = `(() => {
  if (window.__shot) return true;
  const p = __pill.the();
  const S = (window.__shot = { rows: { account: new Map(), sign_in: new Map() }, patch: new Map(), auth: {}, watchers: new Set(), lists: new Set(), sent: [], rev: 1e9 });
  const PROVIDERS = ["opencode", "muse"];
  const row0 = p.row.bind(p), watch0 = p.watchRow.bind(p), list0 = p.list.bind(p), wlist0 = p.watchList.bind(p), read0 = p.read.bind(p), send0 = p.send.bind(p);
  const merge = (kind, key, r) => {
    const f = S.rows[kind]?.get(key);
    if (f) return f;
    const pt = kind === "account" ? (S.patch.get(key) ?? (r ? S.patch.get(r.name) : undefined)) : undefined;
    return r && pt ? { ...r, ...pt } : r;
  };
  p.row = (kind, key) => merge(kind, key, row0(kind, key));
  p.watchRow = (kind, key, fn) => {
    const w = { tell: () => fn(merge(kind, key, row0(kind, key) ?? null)) };
    S.watchers.add(w);
    const stop = watch0(kind, key, (r) => fn(merge(kind, key, r)));
    return () => (S.watchers.delete(w), stop());
  };
  const extra = (spec) => {
    const m = S.rows[spec?.kind];
    if (!m) return [];
    return [...m.keys()].filter((k) => !spec.where || Object.entries(spec.where).every(([f, v]) => m.get(k)[f] === v));
  };
  const withExtra = (spec, keys) => (keys == null ? keys : [...keys, ...extra(spec).filter((k) => !keys.includes(k))]);
  p.list = (spec) => withExtra(spec, list0(spec));
  p.watchList = (spec, fn) => {
    const l = { spec, fn, last: null };
    S.lists.add(l);
    const stop = wlist0(spec, (keys) => ((l.last = keys), fn(withExtra(spec, keys))));
    return () => (S.lists.delete(l), stop());
  };
  S.tell = () => {
    for (const l of S.lists) if (S.rows[l.spec?.kind]) l.fn(withExtra(l.spec, l.last ?? list0(l.spec) ?? []));
    for (const w of S.watchers) w.tell();
    return true;
  };
  p.read = (name, args) => {
    const r = read0(name, args);
    if (name !== "accounts.list") return r;
    return Promise.resolve(r).then((got) => ({
      ...(got ?? {}),
      accounts: [...((got ?? {}).accounts ?? []).filter((a) => !S.rows.account.has(a.name)), ...[...S.rows.account.values()].map((a) => ({ ...a, model_source: "discovered" }))],
      harness_auth: { ...((got ?? {}).harness_auth ?? {}), ...S.auth },
    }));
  };
  const ok = (output) => ({ id: "shot", answer: Promise.resolve({ id: "shot", ok: true, ...(output ? { output } : {}) }) });
  const harnessOf = (provider) => (provider === "muse" ? "muse" : "opencode");
  p.send = (name, args, opts) => {
    S.sent.push({ name, args });
    const prov = String(args?.provider ?? "").toLowerCase();
    const acct = String(args?.account ?? args?.name ?? "");
    if (name === "account.add" && PROVIDERS.includes(prov)) {
      S.rows.account.set(args.name, { name: args.name, kind: "sign_in", provider: prov, state: "sign_in", credential: "", plan: "", format: args.format ?? "", address: args.address ?? "", models: {}, created_rev: ++S.rev });
      S.auth[harnessOf(prov)] = { mode: "account", account: args.name };
      S.tell();
      return ok();
    }
    if (S.rows.account.has(acct)) {
      if (name === "account.sign_in") {
        const key = "shot-si-" + acct + "-" + (++S.rev);
        S.rows.sign_in.set(key, { id: key, account: acct, state: "waiting", shape: "device_code", created_rev: S.rev, lapses_at: Date.now() + 900000 });
        S.tell();
        return ok({ link: ${J(DEVICE_LINK)}, code: ${J(DEVICE_CODE)} });
      }
      if (name === "account.cancel_sign_in") {
        for (const [k, s] of S.rows.sign_in) if (s.account === acct && s.state === "waiting") S.rows.sign_in.set(k, { ...s, state: "failed", cause: "called off" });
        S.tell();
        return ok();
      }
      if (name === "account.remove") {
        S.rows.account.delete(acct);
        S.tell();
        return ok();
      }
      return ok();
    }
    if (name === "harness.set_auth" && ["opencode", "muse"].includes(args?.harness)) {
      const own = [...S.rows.account.values()].find((a) => harnessOf(a.provider) === args.harness);
      S.auth[args.harness] = args.mode === "api" ? { mode: "api", provider: args.provider } : args.mode === "pill_router" ? { mode: "pill_router" } : { mode: "account", ...(own ? { account: own.name } : {}) };
      S.tell();
      return ok();
    }
    return send0(name, args, opts);
  };
  /** Sets the stand-in rows: an account by name (null removes it), and its sign-in's state. */
  S.account = (name, row) => {
    if (row === null) S.rows.account.delete(name);
    else S.rows.account.set(name, { name, kind: "sign_in", created_rev: ++S.rev, models: {}, ...(S.rows.account.get(name) ?? {}), ...row });
    return S.tell();
  };
  S.signIn = (account, state, cause) => {
    let last = null;
    for (const [k, s] of S.rows.sign_in) if (s.account === account && (!last || s.created_rev > last[1].created_rev)) last = [k, s];
    if (last) S.rows.sign_in.set(last[0], { ...last[1], state, ...(cause ? { cause } : {}), created_rev: ++S.rev });
    return S.tell();
  };
  S.clearSignIns = (account) => {
    for (const [k, s] of [...S.rows.sign_in]) if (s.account === account) S.rows.sign_in.delete(k);
    return S.tell();
  };
  S.clear = () => {
    S.rows.account.clear();
    S.rows.sign_in.clear();
    S.patch.clear();
    for (const k of Object.keys(S.auth)) delete S.auth[k];
    return S.tell();
  };
  /** The page's clipboard: taken as written, so Copy's answer shows the same in any headless Chrome. */
  try { Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: (t) => ((S.copied = t), Promise.resolve()), readText: () => Promise.resolve(S.copied ?? "") } }); } catch {}
  return true;
})()`;

const H = 3_600_000;
/** OpenCode Go and Free, signed in: Go with its three windows, both with the models the hub found. */
const opencodeModels = (go) => ({
  models: Object.fromEntries(
    (go
      ? [
          ["opencode-go/kimi-k2.5", { supports_tools: true, supports_reasoning: true, context_window: 262_144 }, true],
          ["opencode-go/glm-5", { supports_tools: true, supports_reasoning: true, context_window: 200_000 }, true],
          ["opencode-go/minimax-m2.5", { supports_tools: true, context_window: 1_000_000 }, true],
          ["opencode-go/qwen3.5-coder", { supports_tools: true, supports_vision: true, context_window: 256_000 }, false],
        ]
      : [
          ["opencode/big-pickle", { supports_tools: true, supports_reasoning: true, context_window: 200_000 }, true],
          ["opencode/grok-code-fast", { supports_tools: true, context_window: 256_000, is_small_fast: true }, true],
        ]
    ).map(([name, caps, enabled]) => [name, { id: name.split("/")[1], source: "discovered", enabled, caps }]),
  ),
  discovery: { at: Date.now() - 2 * 60_000, ok: true, found: go ? 4 : 2 },
});
export const signedOpenCode = (go) => ({
  provider: "opencode",
  state: "ok",
  credential: "stored",
  plan: go ? "Go" : "Free",
  cause: "",
  windows: go
    ? [
        { name: "five_hour", kind: { kind: "short" }, used: 0.42, resets_at: Date.now() + 3 * H + 20 * 60_000 },
        { name: "seven_day", kind: { kind: "week" }, used: 0.18, resets_at: Date.now() + 4 * 24 * H },
        { name: "monthly", kind: { kind: "week" }, used: 0.63, resets_at: Date.now() + 20 * 24 * H },
      ]
    : [],
  catalog: opencodeModels(go),
});
export const signedMuse = {
  provider: "muse",
  state: "ok",
  credential: "stored",
  plan: "",
  cause: "",
  windows: [],
  catalog: {
    models: { "muse-spark": { id: "muse-spark", source: "discovered", enabled: true, caps: { supports_tools: true, supports_reasoning: true, context_window: 1_000_000 } } },
    discovery: { at: Date.now() - 5 * 60_000, ok: true, found: 1 },
  },
};
/** Antigravity leased turn by turn from pill-router's grant broker: no sign-in the hub holds, no plan, its one model. */
export const leasedAntigravity = {
  provider: "google-antigravity",
  leased: true,
  state: "ok",
  credential: "",
  plan: "",
  cause: "",
  windows: [],
  catalog: {
    models: { "gemini-3-pro": { id: "gemini-3-pro", source: "discovered", enabled: true, caps: { supports_tools: true, supports_reasoning: true, context_window: 1_000_000 } } },
    discovery: { at: Date.now() - 5 * 60_000, ok: true, found: 1 },
  },
};
