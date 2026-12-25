// The Mac Pill runs on, stood in on a page: a demo's hub runs on Linux, whose machine looks at no permissions. The page
// says it is on a Mac (`MacIntel`, no touch), the hub's own machine is a made-up one whose row says its permissions as
// its node does (`node/src/cua/os_permissions`), and what is pressed is written down instead of sent. The app is the
// real one, of any build, and the hub too; as account-layer.mjs does for sign-ins.
//
// `standIn(app, how)` before the page is loaded, then reload it; `window.__mac` then changes the machine.

const J = JSON.stringify;
export const MAC_NODE = "nod_01J0000000000000000000MACS";

/** A Mac's row as its node reports it. `items`: a permission's name to its state, or to its fields. `starting`: its node
 *  has just started, and says nothing of its permissions until its first look ends. */
export const macRow = ({ items = {}, macos = "27.2", some = false, app = "Pill", bundle = "dev.pill.app", enabled = true, available = true, checked = 1, starting = false, os = "macOS 27" } = {}) => {
  const required = ["accessibility", "screen_recording"];
  const one = (name) => {
    const given = typeof items[name] === "object" ? items[name] : { state: items[name] ?? "denied" };
    const ask = required.includes(name) && given.state !== "granted" ? { can_request: true, asked: false } : {};
    return { name, required: required.includes(name), can_open_settings: true, ...ask, ...given };
  };
  return {
    id: MAC_NODE,
    name: "MacBook Pro",
    os,
    cua: { enabled },
    computer_use: { available, running: false, host_app_name: app, host_bundle_id: bundle, permissions: starting ? {} : { items: [...required, "full_disk_access"].map(one), source: "native", ...(checked ? { checked_at: checked } : {}), extra: { macos, ...(some ? { accessibility: "some_apps" } : {}) } } },
  };
};

const script = ({ row, push, platform, touch, node }) => `(() => {
  Object.defineProperty(Navigator.prototype, "platform", { configurable: true, get: () => ${J(platform)} });
  Object.defineProperty(Navigator.prototype, "maxTouchPoints", { configurable: true, get: () => ${touch} });
  // what a test left for the next load (nextLoad), else as it was stood in
  let next = null;
  try { next = JSON.parse(sessionStorage.getItem("mac-row")); } catch {}
  const M = (window.__mac = { row: next ?? ${J(row)}, up: true, push: ${J(push)}, over: ${node !== MAC_NODE}, sent: [], looks: 0, asks: 0, refuse: null, watchers: new Set() });
  if (M.push) window.__PILL_DESKTOP__ = {
    version: 2,
    notifyPermission: async () => M.push,
    // answered only when the person answers macOS
    notifyRequestPermission: () => (M.asks++, new Promise((r) => (M.answer = (v) => ((M.push = v), r(v))))),
  };
  const merge = (kind, key, r) => {
    if (kind === "node" && key === ${J(node)}) return M.over && r ? { ...r, ...M.row, id: r.id, name: r.name } : M.row;
    if (kind === "workspace" && r) return { ...r, local_node: ${J(node)} };
    if (kind === "health" && r) return { ...r, places: [...(r.places ?? []), { kind: "node", id: ${J(node)}, up: M.up }] };
    return r;
  };
  M.tell = () => { for (const w of M.watchers) w(); return true; };
  /** Changes the machine: its row whole, or whether it is connected. */
  M.set = (to) => (Object.assign(M, to), M.tell());
  const wait = setInterval(() => {
    const p = window.__pill?.the?.();
    if (!p) return;
    clearInterval(wait);
    const row0 = p.row.bind(p), watch0 = p.watchRow.bind(p), send0 = p.send.bind(p);
    p.row = (kind, key) => merge(kind, key, row0(kind, key));
    p.watchRow = (kind, key, fn) => {
      const w = () => fn(merge(kind, key, row0(kind, key) ?? null));
      M.watchers.add(w);
      const stop = watch0(kind, key, (r) => fn(merge(kind, key, r)));
      return () => (M.watchers.delete(w), stop());
    };
    p.send = (name, args, opts) => {
      if (args?.node !== ${J(node)}) return send0(name, args, opts);
      if (name === "node.cua_refresh") M.looks++;
      else M.sent.push([name, args.permission]);
      return { id: "mac", answer: Promise.resolve(M.refuse && name !== "node.cua_refresh" ? { ok: false, reason: M.refuse } : { ok: true, output: {} }) };
    };
    M.on = true;
  }, 1);
})()`;

/** Every page loaded from now on is on that Mac. `push`: this app's notification permission, null in a browser. `node`:
 *  one of the demo's own machines, which says what `row` says from then on, its name kept. */
export const standIn = (app, { row = macRow(), push = null, platform = "MacIntel", touch = 0, node = MAC_NODE } = {}) => app.send("Page.addScriptToEvaluateOnNewDocument", { source: script({ row, push, platform, touch, node }) });
/** The page loaded again, the Mac in place before any screen that reads it is drawn: `hash` is gone to after. */
export async function reload(app, { hash = "", query = "" } = {}) {
  await app.send("Page.navigate", { url: "about:blank" });
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${query}` });
  await app.until(`!!window.__mac?.on && !!__pill.onboarding`, 30_000);
  if (hash) await app.run(`(location.hash = ${J(hash)}, true)`);
}
/** The row the next load of the page begins with. */
export const nextLoad = (app, how) => app.run(`(sessionStorage.setItem("mac-row", ${J(J(macRow(how)))}), true)`);
export const setRow = (app, how) => app.run(`window.__mac.set({ row: ${J(macRow(how))} })`);
