// How a page is connected to its hub, as a sign-in's sheet reads it, for pictures of the real app on a real hub: the
// address the hub is reached at by a line straight to it (`Status.directHttpOrigin`, said by the app's own worker), set
// before the page loads; and the app at https://app.pill.link itself, a proxy with a certificate of its own in front of
// the demo, which the browser is told that name leads to.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:https";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const APP = "https://app.pill.link";

/** Run in a page before the app: the worker's word on the hub's address is `hub` (null: no line straight to one). */
export const routeScript = (hub) => `(() => {
  const listen = Worker.prototype.addEventListener;
  Worker.prototype.addEventListener = function (type, fn, ...rest) {
    if (type !== 'message' || typeof fn !== 'function') return listen.call(this, type, fn, ...rest);
    return listen.call(this, type, (e) => fn(e.data?.op === 'status' && e.data.status?.directHttpOrigin !== undefined ? new MessageEvent('message', { data: { ...e.data, status: { ...e.data.status, directHttpOrigin: ${JSON.stringify(hub)} } } }) : e), ...rest);
  };
})();`;

/** `APP` in front of the demo at `upstream()`: `flags` for the browser, and `close`. */
export async function appOrigin(upstream) {
  const dir = mkdtempSync(join(tmpdir(), "pill-app-origin-"));
  const [key, cert] = ["key.pem", "cert.pem"].map((f) => join(dir, f));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=app.pill.link", "-keyout", key, "-out", cert], { stdio: "ignore" });
  const own = (headers) => ({ ...headers, host: `127.0.0.1:${upstream()}`, ...(headers.origin ? { origin: `http://127.0.0.1:${upstream()}` } : {}) });
  const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
    const to = request({ host: "127.0.0.1", port: upstream(), method: req.method, path: req.url, headers: own(req.headers) }, (r) => (res.writeHead(r.statusCode, r.headers), r.pipe(res)));
    to.on("error", () => res.destroy());
    req.pipe(to);
  });
  server.on("upgrade", (req, socket, head) => {
    const to = connect(upstream(), "127.0.0.1", () => {
      to.write(`${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(own(req.headers)).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n`);
      to.write(head);
      to.pipe(socket).pipe(to);
    });
    for (const [a, b] of [[to, socket], [socket, to]]) a.on("error", () => b.destroy());
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  rmSync(dir, { recursive: true, force: true });
  return {
    flags: [`--host-resolver-rules=MAP app.pill.link 127.0.0.1:${server.address().port}`, "--ignore-certificate-errors"],
    close: () => (server.closeAllConnections(), new Promise((r) => server.close(r))),
  };
}
