// https://app.pill.link stood in for, in a test's own Chrome: a page there is the demo's (`openApp`, `pages`), so what is
// done at that address alone (the app offered on a phone, `home/storeApps.ts`) is met with nothing sent to the real one.
// And a hub behind pill.link made up here, so a relay link opened there is paired with and what it was sent is read. For
// `app-offer-browser.test.mjs` and the sign-in page's pictures (`mobile-signin-shots.mjs`).

import { load } from "./ts.mjs";

const { APP_ORIGIN } = await load("home/relayLink");
const T = await load("../../sync/src/pill_link/tunnel");
export { APP_ORIGIN };

/** What `openApp` is given for it: served as Pages serves it, and no name of pill.link's ever looked up. */
export const AT_APP_ORIGIN = { gate: true, pages: true, chrome: ["--host-resolver-rules=MAP pill.link ~NOTFOUND, MAP *.pill.link ~NOTFOUND"] };

/** Every request of the page's to `APP_ORIGIN` answered from the demo, as it answers it. */
export async function atAppOrigin(app) {
  app.on("Fetch.requestPaused", async ({ requestId, request }) => {
    const u = new URL(request.url);
    try {
      const r = await fetch(`http://127.0.0.1:${app.port}${u.pathname}${u.search}`, { method: request.method, headers: request.headers, redirect: "manual" });
      const body = Buffer.from(await r.arrayBuffer()).toString("base64");
      const responseHeaders = [...r.headers].filter(([k]) => !/^(content-encoding|content-length|transfer-encoding)$/i.test(k)).map(([name, value]) => ({ name, value }));
      await app.send("Fetch.fulfillRequest", { requestId, responseCode: r.status, responseHeaders, body });
    } catch {
      await app.send("Fetch.failRequest", { requestId, errorReason: "Failed" }).catch(() => {});
    }
  });
  await app.send("Fetch.enable", { patterns: [{ urlPattern: `${APP_ORIGIN}/*`, requestStage: "Request" }] });
}

/**
 * The page's lines, kept and never dialled (`__lines`): each opens by itself and answers nothing until it is told to
 * (`hear`). With `?still` in the address its waits of seconds never end, so a picture of one is not of its giving up.
 */
export const LINES = `(() => {
  const lines = (window.__lines = []);
  const b64 = (b) => btoa(String.fromCharCode(...(b instanceof ArrayBuffer ? new Uint8Array(b) : new Uint8Array(b.buffer, b.byteOffset, b.byteLength))));
  window.WebSocket = class {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    constructor(url) { this.url = String(url); this.readyState = 0; this.bufferedAmount = 0; this.sent = []; this.closed = 0; lines.push(this); setTimeout(() => { if (!this.readyState) { this.readyState = 1; this.onopen?.({ type: "open" }); } }, 5); }
    send(b) { this.sent.push(b64(b)); }
    close() { this.closed++; this.readyState = 3; }
    hear(text) { this.onmessage?.({ data: Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer }); }
  };
  if (new URLSearchParams(location.search).has("still")) {
    const next = window.setTimeout.bind(window);
    window.setTimeout = (f, ms, ...a) => (ms >= 5000 ? 0 : next(f, ms, ...a));
  }
})();`;

const enc = new TextEncoder();
const sha256 = async (...parts) => new Uint8Array(await crypto.subtle.digest("SHA-256", T.concat(...parts)));
async function hkdf(shared, salt, info) {
  const key = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info: enc.encode(info) }, key, 256));
}

/** A hub behind pill.link: its pairing links as pill.link redirects them, and its side of a line of `LINES`. */
export async function relayHub() {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const key = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const k = T.base64urlEncode(key);
  const id = await T.hubIdFromKey(k);
  return {
    key: k,
    id,
    /** What follows `/?` in the address a link of its is opened at. */
    link: (token, relay = "https://pill.link") => ({ q: `relay=${encodeURIComponent(relay)}&hub=${id}`, hash: `#k=${k}&t=${token}` }),
    /** Answers line `n`'s hello, and reads what the page asks to pair with: that message, and how to answer it. */
    async take(app, n) {
      const sent = async (i) => Buffer.from(await app.until(`__lines[${n}]?.sent[${i}]`), "base64");
      const hear = (bytes) => app.run(`(__lines[${n}].hear(${JSON.stringify(Buffer.from(bytes).toString("base64"))}), true)`);
      // The hello, answered as version 1 (docs/protocol.md): the device's key, this hub's own and its signature.
      const device = new Uint8Array(await sent(0)).slice(5, 37);
      const own = await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
      const ownPublic = new Uint8Array(await crypto.subtle.exportKey("raw", own.publicKey));
      const th = await sha256(enc.encode("pill-link/v1/e2e-transcript"), key, device, ownPublic);
      const signature = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, T.concat(enc.encode("pill-link/v1/e2e-signature"), th)));
      const peer = await crypto.subtle.importKey("raw", device, { name: "X25519" }, false, []);
      const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "X25519", public: peer }, own.privateKey, 256));
      const opener = new T.Opener(await hkdf(shared, th, "pill-link/v1 c2h"));
      const sealer = new T.Sealer(await hkdf(shared, th, "pill-link/v1 h2c"));
      await hear(T.concat(T.MAGIC, new Uint8Array([2]), ownPublic, signature));
      const { data } = opener.open(new Uint8Array(await sent(1)));
      const say = (frame) => hear(sealer.seal(T.KIND_FINAL, T.concat(new Uint8Array([1, 0]), enc.encode(JSON.stringify(frame)))));
      return { asked: JSON.parse(new TextDecoder().decode(data.subarray(2))), say };
    },
  };
}
