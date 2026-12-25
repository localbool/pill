// A stand-in S3 bucket on 127.0.0.1, in memory, for trying a client of one
// (sccache: pill/e2e/test/boat-rust.test.mjs) with no cloud account: GET,
// HEAD and PUT of an object by path (/<bucket>/<key>), and S3's own XML
// errors. It checks no signature; it says whose key each request was signed
// with, so a test can tell. A process of its own, as its clients are run
// with spawnSync:
//
//   node pill/e2e/lib/mock-s3.mjs [--port <n>]    # prints its port
//
//   GET  /_stats            {"objects", "requests": {"GET 200": n, ...}, "keys": [...], "tokens", "refused": [<object of each PUT refused>]}
//   POST /_mode?put=403     PUT answers 403 AccessDenied, as to a read-only
//        /_mode?get=403     token; the same for GET and HEAD; 200 undoes it.
//                           Either also sets the counts back to nothing.
import { createServer } from "node:http";

const at = process.argv.indexOf("--port");
const port = at > 0 ? Number(process.argv[at + 1]) : 0;
const objects = new Map();
const mode = { get: "200", put: "200" };
let requests = {};
let keys = new Set();
let tokens = 0;
let refused = [];

const error = (code, message) => `<?xml version="1.0" encoding="UTF-8"?>\n<Error><Code>${code}</Code><Message>${message}</Message></Error>`;

createServer((req, res) => {
  const url = new URL(req.url, "http://mock");
  const body = [];
  req.on("data", (c) => body.push(c));
  req.on("end", () => {
    if (url.pathname === "/_stats") {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ objects: objects.size, requests, keys: [...keys], tokens, refused }));
    }
    if (url.pathname === "/_mode") {
      for (const k of ["get", "put"]) if (url.searchParams.has(k)) mode[k] = url.searchParams.get(k);
      requests = {};
      keys = new Set();
      tokens = 0;
      refused = [];
      return res.end();
    }
    // No object: whatever looks at a port that opened (pill-node does), not a client of the bucket. Not counted.
    if (url.pathname.split("/").filter(Boolean).length < 2) {
      res.statusCode = 404;
      return res.end();
    }
    const answer = (status, content = "", type = "application/xml") => {
      const said = `${req.method} ${status}`;
      requests[said] = (requests[said] ?? 0) + 1;
      res.writeHead(status, { "content-type": type, "content-length": Buffer.byteLength(content), etag: '"mock"', "last-modified": "Fri, 25 Dec 2026 00:00:00 GMT" });
      res.end(req.method === "HEAD" ? undefined : content);
    };
    const key = /Credential=([^/,]+)\//.exec(req.headers.authorization ?? "")?.[1];
    keys.add(key ?? "anonymous");
    if (req.headers["x-amz-security-token"]) tokens += 1;
    const write = req.method === "PUT";
    if (!write && req.method !== "GET" && req.method !== "HEAD") return answer(501, error("NotImplemented", req.method));
    if (mode[write ? "put" : "get"] === "403") {
      if (write) refused.push(url.pathname);
      return answer(403, error("AccessDenied", "Access Denied"));
    }
    if (write) {
      objects.set(url.pathname, Buffer.concat(body));
      return answer(200);
    }
    const found = objects.get(url.pathname);
    return found ? answer(200, found, "application/octet-stream") : answer(404, error("NoSuchKey", "The specified key does not exist."));
  });
}).listen(port, "127.0.0.1", function () {
  console.log(this.address().port);
});
