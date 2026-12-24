// Saved resets for the tests. Only the hub writes them (`hub.account_read`,
// from what it read of each provider), and a test speaks to the hub as a
// member; so the page's copy of an account's row is given them here, as the
// hub's read would, and the reset commands are answered here, as the record
// would, so nothing is spent anywhere. Everything else is the real hub's.

/** Installs the layer once a page is up; again after a reload. Rows already watched are told at once. */
export const LAYER = `(() => {
  if (window.__resets) return true;
  const p = __pill.the();
  const extra = (window.__resets = {});
  const watching = new Set();
  const merge = (kind, row) => (kind === "account" && row && extra[row.name] ? { ...row, saved_resets: extra[row.name] } : row);
  const row = p.row.bind(p), watch = p.watchRow.bind(p);
  p.row = (kind, key) => merge(kind, row(kind, key));
  p.watchRow = (kind, key, fn) => {
    const w = { kind, tell: () => fn(merge(kind, row(kind, key) ?? null)) };
    watching.add(w);
    const stop = watch(kind, key, (r) => fn(merge(kind, r)));
    return () => { watching.delete(w); stop(); };
  };
  window.__setResets = (name, list) => {
    if (list) extra[name] = list; else delete extra[name];
    for (const w of watching) if (w.kind === "account") w.tell();
    return true;
  };
  window.__sent = [];
  const send = p.send.bind(p);
  p.send = (name, args, opts) => {
    if (/^account\\.(spend_reset|spend_when_best)$/.test(name)) {
      window.__sent.push({ name, args });
      return { id: "stub", answer: Promise.resolve({ id: "stub", ok: true }) };
    }
    return send(name, args, opts);
  };
  return true;
})()`;

/**
 * Four resets on one sign-in, one of each kind its page shows: one the plan spends now, one below its threshold that
 * lapses in 16 h, one below its threshold for a week, and one cooling down.
 */
export const FOUR = (account) => `(() => {
  const H = 3600000, t = Date.now();
  return window.__setResets(${JSON.stringify(account)}, [
    { id: "now", label: "Weekly reset", clears: "seven_day", clears_windows: ["seven_day", "five_hour"], scope: "all", left: 2, usable: true, expires_at: t + 200 * H,
      advice: { kind: "spend", at: t, restores: 0.78, hours: 12, natural_reset_at: t + 50 * H, restarts_week: false } },
    { id: "lapsing", label: "Gemini reset", clears: "gemini-week", scope: "gemini", left: 1, usable: false, ineligible_reason: "usage_below_threshold", min_usage_to_claim: 0.2,
      expires_at: t + 16 * H, advice: { kind: "unlock" } },
    { id: "week", label: "Fable reset", clears: "fable-week", scope: "fable", left: 1, usable: false, ineligible_reason: "usage_below_threshold", min_usage_to_claim: 0.2,
      expires_at: t + 150 * H, advice: { kind: "unlock" } },
    { id: "cool", label: "3P reset", clears: "3p-week", scope: "3p", left: 1, usable: false, ineligible_reason: "cooldown", cooldown_until: t + 2 * H,
      expires_at: t + 300 * H, advice: { kind: "hold" } },
  ]);
})()`;
