// The device's own bridge for a sign-in's return, stood in for in the page before the app loads: the desktop's
// (`window.__PILL_DESKTOP__`), or, with an iPhone's or an iPad's user agent, the iOS app's (Capacitor's global and a
// `PillNative` that opens the page itself). `?nobridge` leaves both out, as in a browser. `window.__oac` drives it: a port
// taken (`taken`), a return (`end`), the minute before "Not working?" (`late`), a command held on its way. Shared by
// oauth-capture-shots.mjs and oauth-capture-fallback-shots.mjs.

export const DEVICE = `(() => {
  const heard = new Set(), open = new Map();
  let n = 0;
  const minute = new Map(), set = globalThis.setTimeout.bind(globalThis), unset = globalThis.clearTimeout.bind(globalThis);
  globalThis.setTimeout = (fn, ms, ...a) => { if (ms !== 60000) return set(fn, ms, ...a); const run = () => (minute.delete(id), fn(...a)); const id = set(run, ms); minute.set(id, run); return id; };
  globalThis.clearTimeout = (id) => (minute.delete(id), unset(id));
  const T = (globalThis.__oac = {
    taken: [], starts: [], cmds: [], windows: [], hold: false, slow: 0, refuse: "", mode: "paste",
    late: () => { const all = [...minute.entries()]; minute.clear(); for (const [id, fn] of all) (unset(id), fn()); return all.length; },
    open: () => [...open.values()],
    end: (e) => { const id = [...open.keys()].at(-1); const at = open.get(id); open.delete(id); heard.forEach((fn) => fn({ id, ...e, ...(e.query ? { query: e.query.replace('$STATE', at.state) } : {}) })); return !!at; },
  });
  const start = async (r) => { T.starts.push(r); if (T.taken.includes(r.port) || [...open.values()].some((o) => o.port === r.port)) return { status: 'port_in_use' }; const id = 'c' + ++n; open.set(id, r); return { status: 'listening', id, port: r.port || 60001 }; };
  const phone = /iPhone|iPad/.test(navigator.userAgent), bare = /[?&]nobridge/.test(location.search);
  if (!bare && !phone) globalThis.__PILL_DESKTOP__ = {
    oauthCaptureStart: start,
    oauthCaptureCancel: async (id) => ({ cancelled: open.delete(id) }),
    onOauthCapture: (fn) => (heard.add(fn), () => heard.delete(fn)),
  };
  if (!bare && phone) {
    const plugin = {
      oauthCaptureStart: start,
      oauthCaptureCancel: async ({ id }) => ({ cancelled: open.delete(id) }),
      addListener: async (event, fn) => { if (event === 'oauthCapture') heard.add(fn); return { remove: async () => void heard.delete(fn) }; },
    };
    window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'ios', registerPlugin: () => plugin };
  }
  // No line straight to the hub, as through a relay: a client the member made comes back to its loopback address.
  const listen = Worker.prototype.addEventListener;
  Worker.prototype.addEventListener = function (type, fn, ...rest) {
    return listen.call(this, type, type === 'message' && typeof fn === 'function' ? (e) => fn(e.data?.op === 'status' && e.data.status?.directHttpOrigin ? new MessageEvent('message', { data: { ...e.data, status: { ...e.data.status, directHttpOrigin: null } } }) : e) : fn, ...rest);
  };
  window.open = (u) => (T.windows.push(u), null);
  const Real = globalThis.Worker;
  globalThis.Worker = class extends Real {
    constructor(...a) { super(...a); T.hub = (said) => void this.dispatchEvent(new MessageEvent('message', { data: { op: 'oauth_capture', said } })); }
    postMessage(m, ...rest) {
      if (m && m.op === 'cmd') T.cmds.push([m.name, m.args]);
      // On its way to the provider for as long as it is held.
      if (T.hold && m && m.op === 'cmd' && /finish(_sign_in)?$/.test(m.name)) return;
      // A program's install, on its way for as long as it is held; done once let go.
      if (T.install && m && m.op === 'cmd' && m.name === 'integration.install') {
        const done = () => this.dispatchEvent(new MessageEvent('message', { data: { op: 'answer', answer: { id: m.id, ok: true, rev: 0, output: { kind: 'integration_installed', ok: true, installed: true } } } }));
        return void T.install.push(done);
      }
      if (T.slow && m && m.op === 'cmd' && m.name === 'account.finish_sign_in') return void set(() => super.postMessage(m, ...rest), T.slow);
      const name = m && m.op === 'cmd' && typeof m.name === 'string' && m.name.startsWith('integration.remote_mcp_oauth_') ? m.name.slice(29) : '';
      if (!name) return super.postMessage(m, ...rest);
      const answer = (a) => setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: { op: 'answer', answer: { id: m.id, ...a } } })), 30);
      if (name === 'finish' && T.refuse) return answer({ ok: false, reason: T.refuse, rejected: { why: 'invalid' } });
      const pinned = { paste: 'http://localhost:51130/callback', hub: 'https://hub.example.com/oauth/remote-mcp/callback', bounce: 'https://app.pill.link/oauth/callback' }[T.mode];
      const output = name === 'start' ? { flow_id: 'rmo_shots', authorize_url: 'https://auth.example.com/authorize?state=shots', redirect_uri: pinned, callback_mode: T.mode, expires_in_secs: 600 }
        : name === 'cancel' ? { flow_id: 'rmo_shots', cancelled: true } : { flow_id: 'rmo_shots', state: 'pending', ...(T.capture ? { capture: T.capture } : {}) };
      answer({ ok: true, rev: 0, output });
    }
  };
})();`;
