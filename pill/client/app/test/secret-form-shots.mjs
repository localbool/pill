#!/usr/bin/env node
// The secret form's contact sheet, from the bundle that ships (`dist-secrets/`, vite.secrets.config.ts), never the lab:
// served with its own `_headers`, opened at a link as `https://secrets.pill.link/<hub>#k=&t=` is, and answered through
// the real end-to-end handshake (sync/src/pill_link/tunnel.ts, version 2) by a hub made up in the page, behind the one
// socket the form dials. Filled and sent by its own fields and button. Desktop (1440x900, mouse), Tablet (834x1194,
// finger) and Phone (390x844, finger), Dark (ink) and Light (paper); `narrow` (360x740, finger) when asked for. Each
// frame is measured: no sideways scroll, no control under 44px on a finger, nothing said by the page, whom it goes to the
// largest words on it (the assistant its hub names, with its picture where it has one and no mark where it has none; the
// hub, where it names none), the hub's id always shown; the findings go to `audit.json`, any is a failure (exit 1).
//
//   npx vite build -c vite.secrets.config.ts && CHROME=/path/to/chrome node test/secret-form-shots.mjs --out /tmp/shots
//     [--frames desk,tablet,phone,narrow] [--modes ink,paper] [--only card,card-filled,card-done]

import { spawn } from "node:child_process";
import { webcrypto as crypto } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { HOVER_FLAGS } from "./browser.mjs";

const DIST = resolve(dirname(fileURLToPath(import.meta.url)), "../dist-secrets");
const argv = process.argv.slice(2);
const flag = (name, fallback) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);
const list = (name, fallback) => flag(name, fallback).split(",").filter(Boolean);
const OUT = flag("out", "/tmp/secret-form-shots");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!process.env.CHROME) throw new Error("CHROME is not set: the path to a headless Chrome");
if (!existsSync(join(DIST, "index.html"))) throw new Error("no dist-secrets/: npx vite build -c vite.secrets.config.ts");
mkdirSync(OUT, { recursive: true });

const FRAMES = [
  { name: "desktop", key: "desk", width: 1440, height: 900, finger: false },
  { name: "tablet", key: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", key: "phone", width: 390, height: 844, finger: true },
  { name: "narrow", key: "narrow", width: 360, height: 740, finger: true },
].filter((f) => list("frames", "desk,tablet,phone").includes(f.key));
const MODES = list("modes", "ink,paper");

/** A picture as a member might upload one: a planet over a warm sky, 256px square, as a PNG. */
function avatar() {
  const n = 256;
  const rows = Buffer.alloc(n * (n * 3 + 1));
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * Math.min(1, Math.max(0, t)));
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    let c = mix([255, 176, 84], [214, 62, 108], y / n);
    const [dx, dy] = [x - 128, y - 136];
    const r = Math.hypot(dx, dy);
    // The planet, lit from its upper left, with two bands; a ring before it below, behind it above.
    const ball = mix(Math.abs(((dy + dx * 0.35) % 46) + (dy + dx * 0.35 < 0 ? 46 : 0) - 23) < 8 ? [122, 226, 214] : [38, 132, 196], [16, 30, 84], Math.hypot(dx + 34, dy + 38) / 120);
    c = mix(ball, c, r - 72);
    const ring = Math.hypot(dx * 0.94 - dy * 0.34, (dy * 0.94 + dx * 0.34) * 3.4);
    if (dy * 0.94 + dx * 0.34 > 0 || r > 72) c = mix([255, 240, 214], c, Math.abs(ring - 104) - 9);
    rows.set(c.map(Math.round), y * (n * 3 + 1) + 1 + x * 3);
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(n, 0);
  head.writeUInt32BE(n, 4);
  head.set([8, 2], 8);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
const dataUrl = (type, bytes) => `data:${type};base64,${bytes.toString("base64")}`;
const AVATAR = avatar();
const PICTURE = dataUrl("image/png", AVATAR);
const ATLAS = { assistant_name: "Atlas", assistant_picture: PICTURE };
// Its requester is the hub's own word for a link its assistant made (`secret_intake_link`, hub/src/vault.rs).
const CARD = { spec: { ...ATLAS, title: "Add a card", what: "The card for the Lisbon offsite bookings", requester: "Your assistant", name: "TRAVEL_CARD", secret_kind: "card", label: "Travel card", fields: [], scope: "workspace" }, kept: { name: "TRAVEL_CARD", kind: "card", label: "Travel card", meta: { brand: "visa", last4: "4242", exp_month: 12, exp_year: 2028, cardholder: "Alex Member" } } };
// The networks' published test number, put together here.
const FILL = { cardholder: "Alex Member", number: ["4242", "4242", "4242", "4242"].join(""), expiry: "1228", cvv: "123" };
const SHOTS = [
  { name: "card", ...CARD },
  { name: "card-filled", ...CARD, fill: FILL },
  { name: "card-done", ...CARD, fill: FILL, send: true },
  { name: "password", spec: { ...CARD.spec, title: "Add a password", what: "", name: "GITHUB_LOGIN", secret_kind: "password", label: "GitHub" } },
  { name: "api-key", spec: { ...CARD.spec, title: "Add an API key", what: "", name: "STRIPE_SECRET_KEY", secret_kind: "api_key", label: "" } },
  { name: "password-done", spec: { ...CARD.spec, title: "Add a password", what: "", name: "GITHUB_LOGIN", secret_kind: "password", label: "GitHub" }, kept: { name: "GITHUB_LOGIN", kind: "password", label: "GitHub" }, fill: { username: "alex", password: "not a real one" }, send: true },
  // No picture set: no mark at all. An older hub names no assistant: the form names the hub.
  { name: "no-icon", spec: { ...CARD.spec, assistant_picture: undefined } },
  { name: "no-icon-done", ...CARD, spec: { ...CARD.spec, assistant_picture: undefined }, fill: FILL, send: true },
  { name: "older-hub", spec: { ...CARD.spec, assistant_name: undefined, assistant_picture: undefined } },
  { name: "older-hub-done", ...CARD, spec: { ...CARD.spec, assistant_name: undefined, assistant_picture: undefined }, fill: FILL, send: true },
  // What a hub writes is its own: nothing but a name, or far too much.
  { name: "bare", spec: { title: "", what: "", requester: "", name: "DEPLOY_TOKEN", secret_kind: "generic", label: "", fields: [] } },
  { name: "long", spec: { ...CARD.spec, assistant_name: "Lisbon Offsite Travel and Expenses Assistant", title: "Add the corporate card for the whole of the Lisbon offsite in the spring", what: "Flights, the hotel on Rua Augusta and the train to Sintra are all booked from the same card, so it is asked for once", requester: "Travel and Expenses Coordinator for the Lisbon Offsite", name: "LISBON_OFFSITE_SPRING_TRAVEL_AND_EXPENSES_CORPORATE_CARD_PRIMARY" } },
  { name: "unbroken", spec: { ...CARD.spec, assistant_name: "Lisbon_Offsite_Travel_and_Expenses_Assistant", title: "LISBON_OFFSITE_SPRING_TRAVEL_AND_EXPENSES_CORPORATE_CARD_PRIMARY" } },
  // The largest picture a hub sends, whole through the tunnel; and what is no picture, whatever it says it is.
  { name: "largest-picture", spec: { ...CARD.spec, assistant_picture: dataUrl("image/png", Buffer.concat([AVATAR, Buffer.alloc(512 * 1024 - AVATAR.length)])) } },
  { name: "not-a-picture", bad: true, spec: { ...CARD.spec, assistant_picture: dataUrl("image/svg+xml", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")) } },
  { name: "broken-picture", bad: true, spec: { ...CARD.spec, assistant_picture: dataUrl("image/png", AVATAR.subarray(0, 24)) } },
  { name: "expired", refuse: "the link expired" },
  { name: "confirm-relay", relay: "https://relay.example.org" },
].filter((s) => !flag("only", "") || list("only", "").includes(s.name));

// ── The bundle, as Pages serves it: its own headers, index.html for any path that is no file. ──
const policy = Object.fromEntries(
  readFileSync(join(DIST, "_headers"), "utf8").split(/^\/assets/m)[0].split("\n").filter((l) => /^  [\w-]+: /.test(l)).map((l) => [l.trim().split(": ")[0], l.trim().split(": ").slice(1).join(": ")]),
);
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const server = createServer((req, res) => {
  const path = normalize(new URL(req.url, "http://x").pathname);
  const file = extname(path) && existsSync(join(DIST, path)) ? join(DIST, path) : join(DIST, "index.html");
  res.writeHead(200, { ...policy, "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));

// ── The hub's key, and its id as `hubIdFromKey` gives it. ──
const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const pub = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", Buffer.concat([Buffer.from("pill-link/v1/hub-id"), pub])));
const bits = [...digest.subarray(0, 20)].map((b) => b.toString(2).padStart(8, "0")).join("");
const hubId = bits.match(/.{5}/g).map((b) => "abcdefghijklmnopqrstuvwxyz234567"[parseInt(b, 2)]).join("");
const link = (mode, relay) => `http://127.0.0.1:${server.address().port}/${hubId}?mode=${mode}${relay ? `&relay=${encodeURIComponent(relay)}` : ""}#k=${Buffer.from(pub).toString("base64url")}&t=sit_${"0123456789abcdef".repeat(4)}`;

/** Run in the page before its own script: the relay's socket, whose far end is a hub (test/relay-v2.test.ts's, in sync). */
function hubInPage({ jwk, pub, shot }) {
  const enc = new TextEncoder();
  const cat = (...p) => {
    const out = new Uint8Array(p.reduce((n, x) => n + x.length, 0));
    p.reduce((n, x) => (out.set(x, n), n + x.length), 0);
    return out;
  };
  const u32 = (n) => new Uint8Array([n >>> 24, n >>> 16, n >>> 8, n]);
  const sha = async (...p) => new Uint8Array(await crypto.subtle.digest("SHA-256", cat(...p)));
  const MAGIC = enc.encode("PLK2");
  const key = async (ikm, salt, info, use) => {
    const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info: enc.encode(info) }, k, 256);
    return crypto.subtle.importKey("raw", bits, "AES-GCM", false, [use]);
  };
  const said = (window.__hub = { dialled: [], ops: [] });
  window.WebSocket = class {
    static OPEN = 1;
    readyState = 0;
    #chain = Promise.resolve();
    #line = null;
    #in = [];
    constructor(url) {
      said.dialled.push(String(url));
      setTimeout(() => ((this.readyState = 1), this.onopen?.({ type: "open" })), 1);
    }
    send(data) {
      const bytes = new Uint8Array(data instanceof ArrayBuffer ? data : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
      this.#chain = this.#chain.then(() => (this.#line ? this.#frame(bytes) : this.#hello(bytes)));
    }
    close(code = 1000, reason = "") {
      if (this.readyState >= 2) return;
      this.readyState = 3;
      setTimeout(() => this.onclose?.({ type: "close", code, reason }), 0);
    }
    #give(bytes) {
      if (this.readyState === 1) this.onmessage?.({ type: "message", data: bytes.buffer });
    }
    async #hello(hello) {
      const eph = await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
      const ephPub = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey));
      const size = hello.slice(37, 41);
      const th = await sha(enc.encode("pill-link/v2/e2e-transcript"), pub, hello, ephPub, size);
      const own = await crypto.subtle.importKey("jwk", jwk, { name: "Ed25519" }, false, ["sign"]);
      const sig = new Uint8Array(await crypto.subtle.sign("Ed25519", own, cat(enc.encode("pill-link/v2/e2e-signature"), th)));
      const peer = await crypto.subtle.importKey("raw", hello.slice(5, 37), { name: "X25519" }, false, []);
      const shared = await crypto.subtle.deriveBits({ name: "X25519", public: peer }, eph.privateKey, 256);
      this.#line = { open: await key(shared, th, "pill-link/v2 c2h", "decrypt"), seal: await key(shared, th, "pill-link/v2 h2c", "encrypt"), size: new DataView(size.buffer).getUint32(0), read: 0, sent: 0 };
      this.#give(cat(MAGIC, [2], ephPub, size, sig));
    }
    async #frame(sealed) {
      const l = this.#line;
      const at = (n) => ({ name: "AES-GCM", iv: cat(new Uint8Array(8), u32(n)), additionalData: MAGIC, tagLength: 128 });
      const plain = new Uint8Array(await crypto.subtle.decrypt(at(l.read++), l.open, sealed));
      if (plain[0] === 2) return;
      this.#in.push(...plain.subarray(1));
      if (plain[0] !== 0) return;
      const ask = JSON.parse(new TextDecoder().decode(new Uint8Array(this.#in.splice(0)).subarray(2)));
      said.ops.push(ask.op);
      const reply = shot.refuse ? { ok: false, error: shot.refuse } : ask.op === "submit" ? { ok: true, kept: shot.kept } : { ok: true, spec: { ...shot.spec, expires_at: Date.now() + 14.5 * 60_000 } };
      // In pieces of the size agreed, each marked 1 while more follow, as the hub sends a long reply.
      const body = cat([1, 0], enc.encode(JSON.stringify({ t: "secret_intake_reply", ...reply })));
      for (let from = 0; from < body.length; from += l.size) {
        const last = from + l.size >= body.length;
        this.#give(new Uint8Array(await crypto.subtle.encrypt(at(l.sent++), l.seal, cat([last ? 0 : 1], body.subarray(from, from + l.size)))));
      }
    }
  };
}

const MEASURE = `(() => {
  const out = [];
  if (document.documentElement.scrollWidth > innerWidth + 1) out.push("sideways scroll");
  const shown = (el) => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
  if (matchMedia("(pointer: coarse)").matches) for (const c of document.querySelectorAll("button, input, textarea")) if (shown(c) && c.getBoundingClientRect().height < 43.5) out.push("target under 44px: " + (c.id || c.textContent));
  for (const el of document.querySelectorAll(".vf-page *")) if (shown(el) && !el.closest("svg, input") && el.scrollWidth > el.clientWidth + 1 && el.clientWidth && getComputedStyle(el).overflowX !== "visible") out.push("cut: " + el.className);
  for (const b of document.querySelectorAll(".u-btn, .u-chip, .vf-hub")) if (shown(b) && [...b.children].some((c) => !c.closest("svg") && c.getBoundingClientRect().height > 2 * parseFloat(getComputedStyle(c).fontSize))) out.push("wrapped: " + b.textContent);
  // The hub's band stands off the card under it and the page behind it, in Dark and in Light.
  const ink = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const tone = (el) => { ink.fillStyle = getComputedStyle(el).backgroundColor; ink.fillRect(0, 0, 1, 1); const [r, g, b] = [...ink.getImageData(0, 0, 1, 1).data].map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05; };
  const step = (a, b) => Math.max(tone(a) / tone(b), tone(b) / tone(a));
  const band = document.querySelector(".vf-band");
  if (band) for (const by of [".vf-card", ".vf-page"]) { const x = step(band, document.querySelector(by)); if (x < 1.12) out.push("the hub's band is lost on " + by + ": " + x.toFixed(2)); }
  if (!band) out.push("no hub at the card's head");
  // Whom it goes to is the page's largest: never under the title the hub wrote for itself.
  const size = (el) => parseFloat(getComputedStyle(el).fontSize);
  const name = band?.querySelector(".vf-band-t");
  if (name) for (const t of document.querySelectorAll(".vf-card *")) if (shown(t) && size(t) >= size(name)) { out.push("larger than whom it goes to: " + t.className); break; }
  // Its two chips on one line; every row's words on its label's baseline; the brand's chip seen on its field.
  const chips = [...document.querySelectorAll(".vf-band-c > .u-chip")].map((c) => c.getBoundingClientRect().top);
  if (new Set(chips).size > 1) out.push("the band's chips wrap");
  // Both read in one layout: a mark put in a long name wraps it again, and the page may move as it grows.
  const apart = (...els) => { const marks = els.map((el) => { const s = document.createElement("span"); s.style.cssText = "display:inline-block;width:0;height:0"; el.prepend(s); return s; }); const [a, b] = marks.map((s) => s.getBoundingClientRect().bottom); for (const s of marks) s.remove(); return Math.abs(a - b); };
  for (const r of document.querySelectorAll(".vf-r")) { const v = r.querySelector("dd > :first-child:not(.u-chip)"); if (v && apart(r.querySelector("dt"), v) > 1) out.push("off its label's line: " + r.textContent); }
  const mid = (el) => { const b = el.getBoundingClientRect(); return (b.top + b.bottom) / 2; };
  for (const c of document.querySelectorAll(".vf-r > dd > .u-chip")) { const r = c.closest(".vf-r"); if (r.getBoundingClientRect().height < 48 && Math.abs(mid(c) - mid(r.querySelector("dt"))) > 1) out.push("a chip off its row's line: " + r.textContent); }
  const brand = document.querySelector(".vf-brand");
  if (brand && step(brand, brand.closest(".vf-box").querySelector(".vf-in")) < 1.1) out.push("the brand's chip is lost on its field");
  if (/saved|hub vault|claims/i.test(document.body.innerText)) out.push("says saved");
  return out;
})()`;

const audit = [];
for (const finger of [false, true]) {
  const frames = FRAMES.filter((f) => f.finger === finger);
  if (!frames.length) continue;
  const profile = await mkdtemp(join(tmpdir(), "pill-secret-form-"));
  // Launched at the shots' own scale: at 1, text is laid out on whole pixels (hinted) and its letters stand unevenly.
  const drawn = ["--force-device-scale-factor=2", "--font-render-hinting=none"];
  const pointer = finger ? ["--blink-settings=primaryHoverType=1,availableHoverTypes=1,primaryPointerType=2,availablePointerTypes=2"] : HOVER_FLAGS;
  const proc = spawn(process.env.CHROME, ["--headless", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--hide-scrollbars", ...drawn, ...pointer, ...(process.env.PILL_CHROME_SANDBOX === "1" ? [] : ["--no-sandbox"]), "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const url = await new Promise((res, rej) => {
    let text = "";
    proc.stderr.on("data", (d) => {
      const m = (text += d).match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) res(m[1]);
    });
    proc.on("exit", (c) => rej(new Error(`the browser stopped (${c})`)));
  });
  const ws = new WebSocket(url);
  await new Promise((r) => (ws.onopen = r));
  let n = 0;
  const waiting = new Map();
  const said = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.method === "Runtime.exceptionThrown") said.push(m.params.exceptionDetails?.exception?.description ?? "exception");
    if (m.method === "Log.entryAdded" && m.params.entry.level === "error") said.push(m.params.entry.text);
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if (w) m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result);
  };
  const raw = (method, params = {}, sessionId) => new Promise((resolve, reject) => (waiting.set(++n, { resolve, reject }), ws.send(J({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }))));
  for (const f of frames) for (const mode of MODES) for (const shot of SHOTS) {
    // A tab each: a fresh page, as a link opened is.
    const { targetId } = await raw("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await raw("Target.attachToTarget", { targetId, flatten: true });
    const send = (method, params) => raw(method, params, sessionId);
    const run = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.value;
    const until = async (state) => {
      const t0 = Date.now();
      while (!(await run(`!!document.querySelector('[data-state="${state}"]')`))) {
        if (Date.now() - t0 > 20_000) throw new Error(`${shot.name}: never ${state}: ${await run("document.body.innerText + JSON.stringify(window.__hub)")} ${said.join(" | ")}`);
        await sleep(50);
      }
    };
    said.length = 0;
    for (const d of ["Page", "Runtime", "Log"]) await send(`${d}.enable`);
    await send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 2, mobile: f.finger });
    if (f.finger) await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `(${hubInPage})({ jwk: ${J(jwk)}, pub: new Uint8Array(${J([...pub])}), shot: ${J(shot)} })` });
    await send("Page.navigate", { url: link(mode, shot.relay) });
    await until(shot.relay ? "confirm" : shot.refuse ? "fault" : "form");
    for (const [key, text] of Object.entries(shot.fill ?? {})) {
      await run(`document.querySelector('.vf-f[data-key="${key}"] .vf-in').focus()`);
      await send("Input.insertText", { text });
    }
    if (shot.fill) await run("document.activeElement.blur()");
    // Sent, the band stays as it was, wherever the page is scrolled: its edges, its chips and what stands under it.
    const stands = () => run(`[".vf-band", ".vf-band-b", ".vf-band-c", ".vf-card"].flatMap((s) => { const b = document.querySelector(s).getBoundingClientRect(); const y = document.querySelector(".vf-page").scrollTop; return s === ".vf-band" ? [b.top + y, b.bottom + y] : [b.top + y]; }).map(Math.round)`);
    let moved = "";
    if (shot.send) {
      const before = await stands();
      await run(`document.querySelector(".vf-send button").click()`);
      await until("done");
      const after = await stands();
      if (J(before) !== J(after)) moved = `the band moved as it was sent: ${before} to ${after}`;
    }
    await run("document.fonts.ready.then(() => true)");
    await sleep(400);
    const findings = [...(moved ? [moved] : []), ...((await run(MEASURE)) ?? ["not measured"]), ...said.map((s) => `page error: ${s.slice(0, 300)}`)];
    // Whom it goes to: the assistant the hub names, else the hub; its picture where there is one, and no mark where not.
    const band = await run(`(() => {
      const [t, img, av, b, n, w] = [".vf-band-t", ".vf-band-av > img", ".vf-band-av", ".vf-band-b", ".vf-band", ".vf-send .u-btn"].map((s) => document.querySelector(s));
      const box = (e) => e.getBoundingClientRect();
      const left = box(n).left + parseFloat(getComputedStyle(n).paddingLeft);
      const mark = n.querySelector(":scope > .vf-band-av, :scope > .vf-done-mk");
      return { title: t.textContent.replace(/\\s+/g, " ").trim(), drawn: !!img && img.complete && img.naturalWidth > 0, round: !!av && getComputedStyle(av).borderRadius === "50%" && av.offsetWidth === av.offsetHeight, side: av?.offsetWidth ?? 0, marks: n.children.length - 2, beside: !mark || (mark.offsetHeight === 44 && Math.abs(box(mark).top + box(mark).bottom - box(b).top - box(b).bottom) < 1), edge: Math.abs(box(n.querySelector(".vf-band-c")).left - left) < 0.5, check: !!n.querySelector(".vf-done-mk"), flush: Math.abs(box(b).left - left) < 0.5, send: w?.textContent.trim() };
    })()`);
    const named = !shot.relay && !shot.refuse && shot.spec.assistant_name;
    const whom = named || `Hub ${hubId.slice(0, 8)}`;
    if (band.title !== (shot.send ? `Sent to ${whom}` : whom)) findings.push(`goes to: ${band.title}`);
    if (shot.send ? !band.check || band.marks !== 1 : named && shot.spec.assistant_picture && !shot.bad ? !band.drawn || !band.round || band.marks !== 1 : band.marks || !band.flush) findings.push(`its mark: ${J(band)}`);
    if (!band.beside || !band.edge) findings.push(`its mark or chips are off their line: ${J(band)}`);
    if (shot.name === "long" && band.send !== "Send card") findings.push(`its button: ${band.send}`);
    if (shot.name === "card" && band.send !== "Send card to Atlas") findings.push(`its button: ${band.send}`);
    // Every id the page names is the link's hub; the address holds no key and no token.
    const seen = await run(`({ hubs: [...document.querySelectorAll(".vf-hub")].map((e) => [e.textContent, e.title]), href: location.href, dialled: window.__hub.dialled, ops: window.__hub.ops })`);
    if (!seen.hubs.length || seen.hubs.some(([t, id]) => t !== `Hub ${hubId.slice(0, 8)}` || id !== hubId)) findings.push(`hub named: ${J(seen.hubs)}`);
    if (seen.href.includes("#")) findings.push("the link is still in the address");
    // A relay other than pill.link: nothing is dialled, and nothing asked, before it is confirmed.
    if (shot.relay ? seen.dialled.length : !seen.dialled.length || seen.dialled.some((u) => !u.startsWith("wss://pill.link/"))) findings.push(`dialled: ${seen.dialled}`);
    if (J(seen.ops) !== J(shot.relay ? [] : shot.send ? ["get_spec", "submit"] : ["get_spec"])) findings.push(`asked: ${seen.ops}`);
    // The page scrolls inside itself (`.vf-page`): drawn at its whole height, so nothing under the fold is left out.
    const fold = await run(`document.querySelector(".vf-page").scrollHeight`);
    if (fold > f.height) await send("Emulation.setDeviceMetricsOverride", { width: f.width, height: fold, deviceScaleFactor: 2, mobile: f.finger });
    if (await run(`(() => { const p = document.querySelector(".vf-page"); return p.scrollHeight > p.clientHeight + 1; })()`)) findings.push("cut at its foot, at its whole height");
    const file = join(OUT, `${f.name}-${mode === "ink" ? "dark" : "light"}-${shot.name}.png`);
    writeFileSync(file, Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64"));
    audit.push({ file, frame: f.name, mode, shot: shot.name, height: fold, band, findings });
    console.log(`shot: ${file} (${fold}px)${findings.length ? `  FINDINGS: ${findings.join("; ")}` : ""}`);
    await raw("Target.closeTarget", { targetId });
  }
  ws.close();
  proc.kill();
  await new Promise((r) => proc.on("exit", r));
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
server.close();
const issues = audit.reduce((sum, a) => sum + a.findings.length, 0);
writeFileSync(join(OUT, "audit.json"), J({ shots: audit.length, issues, frames: audit }, null, 2));
console.log(`secret form shots: ${audit.length} shots, ${issues} issues`);
process.exit(issues ? 1 : 0);
