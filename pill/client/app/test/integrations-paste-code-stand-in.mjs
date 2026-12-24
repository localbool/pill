// The page's stand-in for a sign-in finished with a pasted code (Google Cloud, Firebase), for its browser test
// (integrations-paste-code-e2e.test.mjs) and its pictures (integrations-paste-code-shots.mjs). Put in the page after
// integrations-stand-in.mjs's own, whose Worker it wraps: this one answers the sign-in's calls as Track 1's node does,
// that one the rest (install, test); the record's own commands still go to the real hub.
//
// Google Cloud's program waits with its page shown until `integration.owner_step_input`, then ends: 0 for the code
// `GOOD`, else 1. Firebase's prints its page and session ID and ends 0 at once; `integration.owner_step` with `step:
// "login_complete"` is its second step. `__pasteSent` keeps each of these calls with its arguments, `__pasteOpened`
// every address the page opened, and `__pasteRefuse` a reason to refuse the next input with. The code `OFFLINE` ends
// Google Cloud's program as one whose machine lost its network, with a reason of its own. With `OLD_HUB` in the tab's
// session storage as the page loads, the hub's welcome is read as one from before the command
// (`integration_owner_step_input` not said).

const J = JSON.stringify;

export const GOOD = "4/0AbCdEfGh-zz9_PluralZAlpha";
export const OFFLINE = "4/offline";
export const OFFLINE_SAYS = "The network connection was lost while signing in";
export const SESSION = "9F3A1";
export const OLD_HUB = "pasteOldHub";
export const PAGES = {
  gcp: "https://accounts.google.com/o/oauth2/auth?response_type=code&client_id=32555940559.apps.googleusercontent.com&state=e2e",
  firebase: "https://auth.firebase.tools/login?code_challenge=e2e&session=9f3a1c2d-1111-4222-8333-444455556666",
};

export const PASTE = `(() => {
  const PAGES = ${J(PAGES)};
  const sent = (globalThis.__pasteSent = []);
  const opened = (globalThis.__pasteOpened = []);
  globalThis.__pasteRefuse = "";
  window.open = (url) => (opened.push(String(url)), null);
  const runs = new Map();
  let n = 0;
  const events = (id, state, seq, parsed, more = {}) => ({ ok: true, output: { kind: "integration_owner_step_events", session_id: id, state, seq, chunks: [], parsed: { qr_seq: 0, ...parsed }, ...more } });
  const answer = (name, args) => {
    switch (name) {
      case "integration.owner_step_start": {
        const id = "ostep_paste_" + ++n;
        runs.set(id, { integration: args.integration_id, code: null });
        return { ok: true, output: { kind: "integration_owner_step_started", session_id: id } };
      }
      case "integration.owner_step_poll": {
        const run = runs.get(args.session_id);
        if (!run) return { ok: false, reason: "that sign-in session is not running: start it again" };
        if (run.integration === "firebase") return events(args.session_id, "done", 1, { verification_uri: PAGES.firebase, session_hint: ${J(SESSION)} }, { exit_code: 0 });
        const page = { verification_uri: PAGES.gcp };
        if (run.code === null) return { ...events(args.session_id, "running", 1, page), delay: args.after_seq ? 250 : 40 };
        if (run.code === ${J(OFFLINE)}) return events(args.session_id, "failed", 2, page, { exit_code: 1, error: ${J(OFFLINE_SAYS)} });
        return run.code === ${J(GOOD)} ? events(args.session_id, "done", 2, page, { exit_code: 0 }) : events(args.session_id, "failed", 2, page, { exit_code: 1, error: "gcloud ended with exit code 1" });
      }
      case "integration.owner_step_input": {
        const no = globalThis.__pasteRefuse;
        globalThis.__pasteRefuse = "";
        if (no) return { ok: false, reason: no };
        runs.get(args.session_id).code = args.code;
        return { ok: true, output: { kind: "integration_owner_step_input_accepted", session_id: args.session_id } };
      }
      case "integration.owner_step_cancel":
        runs.delete(args.session_id);
        return { ok: true, output: { kind: "integration_owner_step_cancelled", session_id: args.session_id, cancelled: true } };
      case "integration.owner_step": {
        if (args.step !== "login_complete") return null;
        const ok = args.code === ${J(GOOD)};
        return { ok: true, output: { kind: "integration_owner_step", ok, stdout: "", stderr: ok ? "" : "Error: Login failed", exit_code: ok ? 0 : 1 }, delay: 300 };
      }
    }
    return null;
  };
  let oldHub = false;
  try {
    oldHub = sessionStorage.getItem(${J(OLD_HUB)}) === "1";
  } catch {}
  const Real = globalThis.Worker;
  globalThis.Worker = class extends Real {
    constructor(...made) {
      super(...made);
      // The first to hear each message: the app then reads the same one, its feature gone.
      if (oldHub) this.addEventListener("message", (ev) => {
        const s = ev.data?.op === "status" ? ev.data.status : null;
        if (Array.isArray(s?.features)) s.features = s.features.filter((f) => f !== "integration_owner_step_input");
      });
    }
    postMessage(m, ...rest) {
      if (m && m.op === "cmd" && typeof m.name === "string") {
        const a = answer(m.name, m.args || {});
        if (a) {
          sent.push({ name: m.name, args: JSON.parse(JSON.stringify(m.args || {})) });
          const data = { op: "answer", answer: a.ok ? { id: m.id, ok: true, rev: 0, output: a.output } : { id: m.id, ok: false, reason: a.reason, rejected: { kind: "invalid", why: a.reason } } };
          setTimeout(() => this.dispatchEvent(new MessageEvent("message", { data })), a.delay ?? 40);
          return;
        }
      }
      return super.postMessage(m, ...rest);
    }
  };
})();`;
