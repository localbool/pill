// Category 3's forge: a smart-HTTP Git server of the run's own, on
// 127.0.0.1 over TLS (the run's test CA), standing in for a project's
// origin. The hub takes a repository only at an `https://` address on its
// Git account's own forge, and clones and pushes it with that account's key
// (sandbox_git.rs, git_handoff.rs): so the server asks for the key (HTTP
// Basic, 401 first, as a forge does) and counts what came with and without
// it. The sandbox is never given the key: it is sent a clone, and its branch
// goes back through the hub (`branch_publish` + `branch_push`). Nothing here
// reaches any real remote; the bare repositories live in the run's folder.
//
// `git http-backend` (CGI) does the Git side, run by this process with a
// cleared environment.

import { spawn, spawnSync } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { dirname, join } from "node:path";

/** The real git on PATH (never a wrapper of the run's own, whose folder is passed in `not`). */
export function realGit({ path = process.env.PATH ?? "", not = [] } = {}) {
  for (const dir of path.split(":").filter(Boolean)) {
    if (not.includes(dir)) continue;
    const p = join(dir, "git");
    const r = spawnSync(p, ["--exec-path"], { encoding: "utf8" });
    if (r.status === 0) return { git: p, execPath: r.stdout.trim() };
  }
  return null;
}

/**
 * A `git` for the test hub's PATH: the real one, trusting the run's CA
 * beside the system's roots (GIT_SSL_CAINFO: the bundle, else the CA). The hub runs git with a cleared environment but its own
 * PATH (sandbox_git.rs `clone_on_hub`, git-handoff `Git::run`), so this is
 * the one way its clone and push trust the run's forge, and nothing else.
 */
export function writeGitWrapper(dir, { git, ca, bundle = null }) {
  // The system's roots plus the run's CA where a bundle was made (GIT_SSL_CAINFO replaces git's own roots), else the CA alone.
  ca = bundle ?? ca;
  mkdirSync(dir, { recursive: true });
  const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
  const p = join(dir, "git");
  writeFileSync(p, `#!/bin/sh\n# pill-e2e: git trusting the run's own test CA (its forge on 127.0.0.1)\nGIT_SSL_CAINFO=${q(ca)}\nexport GIT_SSL_CAINFO\nexec ${q(git)} "$@"\n`);
  chmodSync(p, 0o755);
  return p;
}

const run = (git, args, opts = {}) => {
  const r = spawnSync(git, args, { encoding: "utf8", ...opts, env: { PATH: process.env.PATH ?? "", HOME: opts.cwd ?? "/", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", LANG: "C" } });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${(r.stderr || r.stdout).trim().slice(-300)}`);
  return r.stdout.trim();
};

/**
 * Starts the forge. `repo` is `owner/name`; it is made bare under
 * `<root>/<base>/` with one commit on `main` (a README holding `marker`).
 * Returns its address, the repository's, a way to read a branch's commit
 * and a file at it, what was asked, and `stop()`.
 */
export async function startGitServer({ root, cert, key, token, repo = "e2e/sandbox-suite", base = "git", marker = "pill-e2e", git: gitBin = null }) {
  const found = gitBin ? { git: gitBin, execPath: spawnSync(gitBin, ["--exec-path"], { encoding: "utf8" }).stdout.trim() } : realGit();
  if (!found) throw new Error("no git on PATH");
  const { git, execPath } = found;
  const backend = join(execPath, "git-http-backend");
  if (!execPath || !existsSync(backend)) {
    const e = new Error(`no git-http-backend in git's exec path (${execPath || "unknown"}): the run's forge cannot serve smart HTTP`);
    e.code = "no_git_http_backend";
    throw e;
  }
  const projects = join(root, base);
  const bare = join(projects, `${repo}.git`);
  mkdirSync(dirname(bare), { recursive: true });
  run(git, ["init", "-q", "--bare", "-b", "main", bare]);
  run(git, ["config", "http.receivepack", "true"], { cwd: bare });
  // Its first commit, made in a scratch checkout of the run's.
  const work = join(root, "seed-work");
  mkdirSync(work, { recursive: true });
  run(git, ["init", "-q", "-b", "main"], { cwd: work });
  writeFileSync(join(work, "README.md"), `# ${marker}\n\nThe sandbox suite's own repository (category 3): never a real remote.\n`);
  run(git, ["add", "README.md"], { cwd: work });
  run(git, ["-c", "user.name=pill-e2e", "-c", "user.email=pill-e2e@example.invalid", "commit", "-q", "-m", "pill-e2e: the first commit"], { cwd: work });
  run(git, ["push", "-q", bare, "main"], { cwd: work });

  const seen = { authorized: 0, refused: 0, wrongKey: 0, requests: [] };
  const want = Buffer.from(String(token));
  const authorized = (header) => {
    const m = /^Basic\s+(.+)$/i.exec(header ?? "");
    if (!m) return null;
    const pass = Buffer.from(Buffer.from(m[1], "base64").toString("utf8").split(":").slice(1).join(":"));
    return pass.length === want.length && timingSafeEqual(pass, want);
  };
  const server = createServer({ cert: readFileSync(cert), key: readFileSync(key) }, (req, res) => {
    // A request line no URL can be made of (`//`, a bare `http://`): refused as a bad request, never a throw that
    // takes the server's whole process down.
    let url;
    try {
      url = new URL(req.url, "https://127.0.0.1");
    } catch {
      seen.requests.push({ method: req.method, path: null, service: null, auth: "malformed" });
      res.writeHead(400, { "Content-Length": 0 });
      return res.end();
    }
    const service = url.searchParams.get("service") ?? url.pathname.split("/").pop();
    const ok = authorized(req.headers.authorization);
    seen.requests.push({ method: req.method, path: url.pathname, service, auth: ok === null ? "none" : ok ? "ok" : "wrong" });
    if (!ok) {
      if (ok === null) seen.refused++;
      else seen.wrongKey++;
      res.writeHead(401, { "WWW-Authenticate": 'Basic realm="pill-e2e forge"', "Content-Length": 0 });
      return res.end();
    }
    seen.authorized++;
    if (!url.pathname.startsWith(`/${base}/`)) {
      res.writeHead(404, { "Content-Length": 0 });
      return res.end();
    }
    let pathInfo;
    try {
      pathInfo = decodeURIComponent(url.pathname.slice(base.length + 1));
    } catch {
      res.writeHead(400, { "Content-Length": 0 });
      return res.end();
    }
    const env = {
      PATH: process.env.PATH ?? "",
      GIT_PROJECT_ROOT: projects,
      GIT_HTTP_EXPORT_ALL: "1",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      HOME: root,
      REQUEST_METHOD: req.method,
      PATH_INFO: pathInfo,
      QUERY_STRING: url.search.slice(1),
      CONTENT_TYPE: req.headers["content-type"] ?? "",
      REMOTE_USER: "pill-e2e",
      REMOTE_ADDR: "127.0.0.1",
      ...(req.headers["content-length"] ? { CONTENT_LENGTH: req.headers["content-length"] } : {}),
      ...(req.headers["content-encoding"] ? { HTTP_CONTENT_ENCODING: req.headers["content-encoding"] } : {}),
      ...(req.headers["git-protocol"] ? { GIT_PROTOCOL: req.headers["git-protocol"] } : {}),
    };
    const cgi = spawn(backend, [], { env, stdio: ["pipe", "pipe", "pipe"] });
    let started = false;
    // A backend that cannot start is a 500 for this request, never a crash of the run.
    cgi.on("error", () => {
      if (!started && !res.headersSent) {
        started = true;
        res.writeHead(500, { "Content-Length": 0 });
      }
      res.end();
    });
    req.pipe(cgi.stdin);
    cgi.stdin.on("error", () => {});
    let head = Buffer.alloc(0);
    cgi.stdout.on("data", (d) => {
      if (started) return res.write(d);
      head = Buffer.concat([head, d]);
      const crlf = head.indexOf("\r\n\r\n");
      const lf = head.indexOf("\n\n");
      const at = crlf >= 0 && (lf < 0 || crlf < lf) ? crlf : lf;
      if (at < 0) return;
      const sep = at === crlf ? 4 : 2;
      const headers = {};
      let status = 200;
      for (const line of head.subarray(0, at).toString("latin1").split(/\r?\n/)) {
        const i = line.indexOf(":");
        if (i < 0) continue;
        const k = line.slice(0, i).trim();
        const v = line.slice(i + 1).trim();
        if (/^status$/i.test(k)) status = Number(v.split(" ")[0]) || 200;
        else headers[k] = v;
      }
      started = true;
      res.writeHead(status, headers);
      res.write(head.subarray(at + sep));
    });
    cgi.stderr.on("data", () => {});
    cgi.on("close", () => {
      if (!started) {
        res.writeHead(500, { "Content-Length": 0 });
      }
      res.end();
    });
  });
  server.on("tlsClientError", () => {});
  // A listener's own error (after it listens) is said once, never an uncaught crash of the run.
  let listening = false;
  server.on("error", (e) => {
    if (listening) process.stderr.write(`sandbox-suite: the run's forge: ${e?.message ?? e}\n`);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      listening = true;
      resolve();
    });
  });
  const port = server.address().port;
  const origin = `https://127.0.0.1:${port}`;
  return {
    origin,
    baseUrl: `${origin}/${base}`,
    repo,
    url: `${origin}/${base}/${repo}.git`,
    bare,
    seen,
    /** A branch's commit in the bare repository, or null. */
    commitOf(branch) {
      const r = spawnSync(git, ["rev-parse", "--verify", "-q", `refs/heads/${branch}`], { cwd: bare, encoding: "utf8" });
      return r.status === 0 ? r.stdout.trim() : null;
    },
    /** A file's text at a branch, or null. */
    fileAt(branch, path) {
      const r = spawnSync(git, ["show", `refs/heads/${branch}:${path}`], { cwd: bare, encoding: "utf8" });
      return r.status === 0 ? r.stdout : null;
    },
    branches() {
      return spawnSync(git, ["for-each-ref", "--format=%(refname:short)", "refs/heads"], { cwd: bare, encoding: "utf8" }).stdout.trim().split("\n").filter(Boolean);
    },
    stop: () =>
      new Promise((r) => {
        server.close(() => r());
        server.closeAllConnections?.();
      }),
  };
}
