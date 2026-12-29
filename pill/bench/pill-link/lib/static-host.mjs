// The built app (client/app/dist) as Cloudflare Pages serves https://app.pill.link, on loopback: HTTP/2 over TLS, every
// file under dist/_headers, text compressed with Brotli, an ETag on what may be kept, and `index.html` for a path that
// is no file. And a TLS front for the relay, so the app dials `https://pill.link` as it does there.
//
// Pages' own time to answer is not here (its `no-store` page has been seen to take ~300 ms): `htmlDelayMs` adds one.

import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import http2 from "node:http2";
import net from "node:net";
import { extname, join, relative } from "node:path";
import tls from "node:tls";
import { brotliCompressSync, constants } from "node:zlib";

import { parseHeaders, servedHeaders } from "../../../client/app/demo/pagesHeaders.mjs";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
};
const PACKED = new Set([".html", ".js", ".mjs", ".css", ".json", ".webmanifest", ".svg", ".wasm", ".txt"]);

/**
 * A key and a certificate for the two names, good for a day, and the key's `pin`: what the benchmark's own Chrome is
 * told to trust (`--ignore-certificate-errors-spki-list`). Told to overlook every certificate error instead, Chrome
 * would keep nothing it fetched, and a repeat visit would cost what a first one does.
 */
export function certificate(dir) {
  const key = join(dir, "key.pem");
  const cert = join(dir, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", key, "-out", cert, "-days", "1", "-subj", "/CN=app.pill.link", "-addext", "subjectAltName=DNS:app.pill.link,DNS:pill.link"], { stdio: "ignore" });
  const made = { key: readFileSync(key), cert: readFileSync(cert) };
  const spki = new X509Certificate(made.cert).publicKey.export({ type: "spki", format: "der" });
  return { ...made, pin: createHash("sha256").update(spki).digest("base64") };
}

function filesUnder(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

/** Every file of `dist`, packed once, by the path it is served at. */
export function load(dist) {
  const rules = parseHeaders(existsSync(join(dist, "_headers")) ? readFileSync(join(dist, "_headers"), "utf8") : "");
  const files = new Map();
  for (const path of filesUnder(dist)) {
    const at = `/${relative(dist, path).split("\\").join("/")}`;
    if (at === "/_headers" || at === "/_redirects") continue;
    const raw = readFileSync(path);
    const packed = PACKED.has(extname(path));
    // Quality 4: what a CDN packs at as it serves.
    const body = packed ? brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }) : raw;
    files.set(at, { body, headers: { "content-type": TYPES[extname(path)] ?? "application/octet-stream", etag: `"${createHash("sha256").update(raw).digest("hex").slice(0, 32)}"`, ...(packed ? { "content-encoding": "br" } : {}) } });
  }
  return { rules, files };
}

/** What is answered for `path`: the file there, else (as Pages, with no 404.html) the app's own page. */
export function answer({ rules, files }, path, ifNoneMatch) {
  const file = files.get(path === "/" ? "/index.html" : path) ?? files.get(`${path}.html`) ?? files.get("/index.html");
  const headers = { "cache-control": "public, max-age=0, must-revalidate", ...file.headers, ...servedHeaders(rules, "app.pill.link", path) };
  if (ifNoneMatch === headers.etag && !/no-store/.test(headers["cache-control"])) return { status: 304, headers: { etag: headers.etag, "cache-control": headers["cache-control"] }, body: null };
  return { status: 200, headers, body: file.body };
}

const listen = (server) =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });

/** The app at `appPort`, and the relay's TLS front at `relayPort`. */
export async function serve({ dist, dir, relay, htmlDelayMs = 0 }) {
  const site = load(dist);
  const { pin, ...pair } = certificate(dir);
  const sockets = new Set();
  const keep = (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
    s.on("error", () => {});
  };
  const app = http2.createSecureServer({ ...pair, allowHTTP1: true }, (request, response) => {
    const path = new URL(request.url, "https://app.pill.link").pathname;
    const { status, headers, body } = answer(site, path, request.headers["if-none-match"]);
    const send = () => {
      if (response.destroyed) return;
      response.writeHead(status, { ...headers, ...(body ? { "content-length": body.length } : {}) });
      response.end(request.method === "HEAD" ? undefined : (body ?? undefined));
    };
    if (htmlDelayMs > 0 && headers["content-type"]?.startsWith("text/html")) setTimeout(send, htmlDelayMs);
    else send();
  });
  app.on("connection", keep);
  const front = tls.createServer({ ...pair, ALPNProtocols: ["http/1.1"] }, (from) => {
    const to = net.connect(relay, "127.0.0.1");
    keep(from);
    keep(to);
    to.setNoDelay(true);
    from.setNoDelay(true);
    from.pipe(to).pipe(from);
  });
  front.on("tlsClientError", () => {});
  return {
    pin,
    appPort: await listen(app),
    relayPort: await listen(front),
    stop() {
      for (const s of sockets) s.destroy();
      app.close();
      front.close();
    },
  };
}
