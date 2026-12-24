// The frame a Mermaid diagram is drawn in: a hidden page written into the app's sandbox host page
// (`shell/sandboxFrame.ts`, served with a `sandbox` policy of its own), `sandbox="allow-scripts"` with no same-origin or forms, so
// it has an opaque origin of its own (no reach into the app's page, cookies or storage, none of its own) and a policy
// of its own that lets nothing load from anywhere: no address, no font, no frame, no worker, no connection; pictures
// only from `data:`; and only its own two scripts run, each with the frame's nonce, so no markup put in its page (an
// `onerror=`, a `<script>` of a diagram's) ever runs. Mermaid itself may still try to load things a diagram names (a
// picture shape, a participant's icon, a stylesheet); in this frame every such attempt is blocked by the browser
// before it leaves the device, whether or not the page around it sends a policy of its own (a desktop hub serves the
// app with none). The frame says it is ready on the window, handing the app a port of its own (a `MessageChannel`'s);
// every diagram, and every drawing back, goes over that port alone, so a page the frame has left for never receives
// one nor answers one. It also says when it leaves. Only messages carrying the frame's own token are read. Its guard
// (`shell/frameGuard.ts`) vouches for the frame's second load over that port when asked (`vouch`), and says `reset` as it
// sees its document wiped (`document.open()`, which takes the leave guard with it).
// Pure: the page's text and the messages read.

import { guardSource } from "../shell/frameGuard";

/** The frame's own policy: nothing in or out but its two scripts (with `nonce`), inline style, and `data:` pictures. */
export function framePolicy(nonce: string): string {
  if (!/^[0-9a-f]{32}$/.test(nonce)) throw new Error("A frame's nonce is 128 bits, as hex");
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    "style-src 'unsafe-inline'",
    "img-src data:",
    "font-src 'none'",
    "connect-src 'none'",
    "media-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "manifest-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

/** Where the frame sits: off screen, unseen, untouchable, but laid out at a real size so Mermaid can measure text. */
export const FRAME_STYLE = "position:fixed;left:-9999px;top:-9999px;width:1200px;height:800px;border:0;visibility:hidden;pointer-events:none";

/** The most an SVG sent back may run to; anything longer is not a drawing the app shows. */
export const SVG_MOST = 8 << 20;

/**
 * Script text as it may sit inside an inline `<script>`: every `</script` (any case) written `<\/script`, which reads
 * the same in a string, a regular expression, a template or a comment, so nothing ends the element early. The only
 * other way the HTML parser misreads a script is `<!--` followed later by `<script` (its escaped states); a script
 * holding both is refused rather than guessed at (Mermaid's bundle holds `<!--` and no `<script`).
 */
export function inlineScript(js: string): string {
  const out = js.replace(/<\/(script)/gi, "<\\/$1");
  if (out.includes("<!--") && /<script/i.test(out)) throw new Error("This script can't be put inline");
  return out;
}

/** JSON that cannot end the script it sits in. */
function inScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * The frame's page: its policy first, then Mermaid (`mermaid`, its standalone bundle's text, which sets
 * `window.mermaid`), then the bridge, both scripts with `nonce`. The bridge runs once Mermaid's bundle has (before any
 * diagram is drawn): it takes the parent and its `postMessage` first, then says `{ token, t: "ready", ok }` on the
 * window, handing over a port; it reads only `draw` messages with `token` on that port, draws one diagram at a time,
 * takes out what Mermaid leaves in the page while it draws, and answers on the port `{ token, t: "drawn", id, ok, svg? }`
 * (with Mermaid's `why` when it didn't). As the page goes, by any way, it says `{ token, t: "leave" }` on the window.
 * Asked `vouch` on the port, its guard answers `{ token, t: "loaded" }` for its own finished, never-wiped document, else
 * `{ token, t: "reset" }`, which it also says unasked as it sees a wipe. It also keeps what the policy blocked (`securitypolicyviolation`), sent with each answer and when asked (`t: "csp"`), for
 * the tests to see what was tried.
 */
export function framePage(mermaid: string, token: string, nonce: string): string {
  const policy = framePolicy(nonce);
  const bridge = `(() => {
  const token = ${inScript(token)};
  const up = window.parent;
  const say = up.postMessage.bind(up);
  // Leaving for another page, by any way: the app is told as this page goes, and takes the frame down.
  const leave = () => say({ token, t: "leave" }, "*");
  addEventListener("pagehide", leave);
  addEventListener("beforeunload", leave);
  const blocked = [];
  document.addEventListener("securitypolicyviolation", (e) => { if (blocked.length < 64) blocked.push(String(e.effectiveDirective) + " " + String(e.blockedURI).slice(0, 200)); });
  const m = window.mermaid;
  if (!m || typeof m.render !== "function") { say({ token, t: "ready", ok: false }, "*"); return; }
  try { m.initialize({ startOnLoad: false }); } catch {}
  // The app's only way in and out, held by this page alone: it goes with the page.
  const line = new MessageChannel();
  const port = line.port1;
  // Its own document, vouched for when the app asks; a wipe told at once.
  const vouch = (${guardSource()})((t) => port.postMessage({ token, t }));
  let turn = Promise.resolve();
  port.onmessage = (e) => {
    if (!e.data || e.data.token !== token) return;
    const d = e.data;
    if (d.t === "vouch") { vouch(); return; }
    if (d.t === "csp") { port.postMessage({ token, t: "csp", csp: blocked.splice(0) }); return; }
    if (d.t !== "draw" || typeof d.id !== "string" || typeof d.source !== "string") return;
    turn = turn.then(async () => {
      let svg = null;
      let why = "";
      try {
        m.initialize(d.config || {});
        const r = await m.render(d.id, d.source);
        if (r && typeof r.svg === "string") svg = r.svg;
      } catch (err) { why = String((err && err.message) || err).slice(0, 300); }
      for (const id of [d.id, "d" + d.id, "i" + d.id]) document.getElementById(id)?.remove();
      port.postMessage(svg === null ? { token, t: "drawn", id: d.id, ok: false, why, csp: blocked.splice(0) } : { token, t: "drawn", id: d.id, ok: true, svg, csp: blocked.splice(0) });
    });
  };
  say({ token, t: "ready", ok: true }, "*", [line.port2]);
})();`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><style>html,body{margin:0;width:1200px;height:800px;overflow:hidden}</style></head><body><script nonce="${nonce}">${inlineScript(mermaid)}</script><script nonce="${nonce}">${bridge}</script></body></html>`;
}

export type FrameReply =
  | { t: "ready"; ok: boolean }
  | { t: "leave" }
  | { t: "loaded" }
  | { t: "reset" }
  | { t: "drawn"; id: string; ok: true; svg: string; csp: string[] }
  | { t: "drawn"; id: string; ok: false; why: string; csp: string[] }
  | { t: "csp"; csp: string[] };

const cspOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string").slice(0, 64) : []);

/** A message from the frame, if it is one: with its token, of a known kind, an SVG no longer than `SVG_MOST`. */
export function readReply(data: unknown, token: string): FrameReply | null {
  if (!data || typeof data !== "object") return null;
  const m = data as Record<string, unknown>;
  if (m.token !== token) return null;
  if (m.t === "ready") return { t: "ready", ok: m.ok === true };
  if (m.t === "leave") return { t: "leave" };
  if (m.t === "loaded" || m.t === "reset") return { t: m.t };
  if (m.t === "csp") return { t: "csp", csp: cspOf(m.csp) };
  if (m.t !== "drawn" || typeof m.id !== "string") return null;
  if (m.ok === true && typeof m.svg === "string" && m.svg.length <= SVG_MOST) return { t: "drawn", id: m.id, ok: true, svg: m.svg, csp: cspOf(m.csp) };
  return { t: "drawn", id: m.id, ok: false, why: typeof m.why === "string" ? m.why.slice(0, 300) : "", csp: cspOf(m.csp) };
}

/** A frame's token, or its scripts' nonce: 128 random bits, as hex. */
export function frameToken(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}
