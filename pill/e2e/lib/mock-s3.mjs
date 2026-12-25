// A stand-in S3 bucket on 127.0.0.1, in memory, for trying a client of one
// (sccache: pill/e2e/test/boat-rust.test.mjs) with no cloud account: GET,
// HEAD and PUT of an object by path (/<bucket>/<key>), PUT's `If-None-Match: *`
// (412 when the object is there, as R2 and S3 answer), and S3's own XML
// errors. It says whose key each request was signed with, so a test can
// tell, and checks the signature (AWS SigV4) of a key whose secret it was
// given in MOCK_S3_KEYS, a JSON object of ID to secret: a wrong one is
// answered 403 SignatureDoesNotMatch. A process of its own, as its clients
// are run with spawnSync:
//
//   node pill/e2e/lib/mock-s3.mjs [--port <n>]    # prints its port
//
//   GET  /_stats            {"objects", "requests": {"GET 200": n, ...}, "keys": [...], "tokens", "refused": [<object of each PUT refused>]}
//   POST /_mode?put=403     PUT answers 403 AccessDenied, as to a read-only
//        /_mode?get=403     token; the same for GET and HEAD; 200 undoes it.
//                           404 finds nothing, 503 fails; with &times=<n>, for
//                           that many requests alone. Each also sets the
//                           counts back to nothing.
import { createHash, createHmac } from "node:crypto";
import { createServer } from "node:http";

const at = process.argv.indexOf("--port");
const port = at > 0 ? Number(process.argv[at + 1]) : 0;
const secrets = JSON.parse(process.env.MOCK_S3_KEYS || "{}");
const objects = new Map();
const mode = { get: "200", put: "200" };
let times = Infinity;
let requests = {};
let keys = new Set();
let tokens = 0;
let refused = [];

const error = (code, message) => `<?xml version="1.0" encoding="UTF-8"?>\n<Error><Code>${code}</Code><Message>${message}</Message></Error>`;

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();

// Is `req` signed with `secret`: worked out from the request as it came, by the
// header's own list of signed headers.
function signed(req, url, body, secret) {
  const m = /^AWS4-HMAC-SHA256 Credential=[^/]+\/(\d{8})\/([^/]+)\/s3\/aws4_request, ?SignedHeaders=([^,]+), ?Signature=([0-9a-f]{64})$/.exec(req.headers.authorization);
  if (!m) return false;
  const [, day, region, names, signature] = m;
  const said = req.headers["x-amz-content-sha256"];
  if (said !== "UNSIGNED-PAYLOAD" && said !== sha256(body)) return false;
  const query = [...url.searchParams].map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).sort().join("&");
  const headers = names.split(";").map((n) => `${n}:${String(req.headers[n] ?? "").trim()}\n`).join("");
  const canonical = [req.method, url.pathname, query, headers, names, said].join("\n");
  const scope = `${day}/${region}/s3/aws4_request`;
  const key = [day, region, "s3", "aws4_request"].reduce(hmac, `AWS4${secret}`);
  return hmac(key, `AWS4-HMAC-SHA256\n${req.headers["x-amz-date"]}\n${scope}\n${sha256(canonical)}`).toString("hex") === signature;
}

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
      times = Number(url.searchParams.get("times") ?? Infinity);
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
    if (secrets[key] !== undefined && !signed(req, url, Buffer.concat(body), secrets[key])) return answer(403, error("SignatureDoesNotMatch", "The request signature we calculated does not match the signature you provided."));
    const write = req.method === "PUT";
    if (!write && req.method !== "GET" && req.method !== "HEAD") return answer(501, error("NotImplemented", req.method));
    const as = mode[write ? "put" : "get"];
    if (as !== "200" && times > 0) {
      times -= 1;
      if (write) refused.push(url.pathname);
      return answer(Number(as), error({ 403: "AccessDenied", 404: "NoSuchKey", 503: "SlowDown" }[as], "As /_mode was told."));
    }
    if (write && req.headers["if-none-match"] === "*" && objects.has(url.pathname)) return answer(412, error("PreconditionFailed", "At least one of the pre-conditions you specified did not hold."));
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
