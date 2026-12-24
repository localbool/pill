// A run's own test certificate authority, for category 3's hub thread on the
// bundled mock. The hub dials a thread's sandbox only at an `https://`
// endpoint (sandboxes.rs `private_endpoint`), and trusts the system's roots
// as rustls-native-certs reads them, which honours SSL_CERT_FILE. So the
// test hub alone is started with SSL_CERT_FILE naming a bundle of the
// system's roots plus this run's CA, and the mock's edge serves TLS with a
// certificate the CA signed for 127.0.0.1 (`endpoint_tls`). No Rust test
// switch, nothing trusted outside the run: the CA's key is removed as soon
// as the edge's certificate is signed, and every file lives in the run's
// 0700 folder, removed at cleanup.

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Where a Linux or macOS system keeps its bundle of roots (the first that exists is taken). */
export const SYSTEM_BUNDLES = ["/etc/ssl/certs/ca-certificates.crt", "/etc/pki/tls/certs/ca-bundle.crt", "/etc/ssl/ca-bundle.pem", "/etc/ssl/cert.pem"];

/**
 * Makes the CA and the edge's certificate in `dir`. Returns `{ cert, key,
 * ca, bundle, system }`: the edge's certificate and key (for the mock's
 * `endpoint_tls`), the CA alone, and the bundle for the hub's SSL_CERT_FILE
 * (`system`: the system bundle it starts from, or null, and then `note` says
 * so, on stderr too unless `quiet`). Throws with
 * `noOpenssl` set when there is no `openssl` to make them with.
 */
export function makeTestTls(dir, { env = process.env, quiet = false } = {}) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const has = spawnSync("openssl", ["version"], { encoding: "utf8", env });
  if (has.error || has.status !== 0) {
    const e = new Error("no openssl on PATH to make the run's test CA with");
    e.noOpenssl = true;
    throw e;
  }
  const f = (name) => join(dir, name);
  const run = (args) => {
    const r = spawnSync("openssl", args, { encoding: "utf8", env, cwd: dir });
    if (r.status !== 0) throw new Error(`openssl ${args[0]}: ${(r.stderr || r.stdout || "").trim().slice(-400)}`);
  };
  writeFileSync(f("ca.cnf"), ["[req]", "distinguished_name = dn", "x509_extensions = v3_ca", "prompt = no", "[dn]", "CN = pill-e2e sandbox-suite test CA", "[v3_ca]", "basicConstraints = critical, CA:TRUE, pathlen:0", "keyUsage = critical, keyCertSign, cRLSign", "subjectKeyIdentifier = hash", ""].join("\n"));
  writeFileSync(f("edge.ext"), ["basicConstraints = critical, CA:FALSE", "keyUsage = critical, digitalSignature, keyEncipherment", "extendedKeyUsage = serverAuth", "subjectAltName = IP:127.0.0.1, DNS:localhost", "authorityKeyIdentifier = keyid", ""].join("\n"));
  run(["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", f("ca.key"), "-out", f("ca.pem"), "-days", "2", "-config", f("ca.cnf")]);
  run(["req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", f("edge.key"), "-out", f("edge.csr"), "-subj", "/CN=127.0.0.1"]);
  run(["x509", "-req", "-in", f("edge.csr"), "-CA", f("ca.pem"), "-CAkey", f("ca.key"), "-CAcreateserial", "-out", f("edge.pem"), "-days", "2", "-extfile", f("edge.ext")]);
  // The CA signs nothing else: its key goes now.
  for (const n of ["ca.key", "edge.csr", "ca.srl"]) rmSync(f(n), { force: true });
  chmodSync(f("edge.key"), 0o600);
  const system = SYSTEM_BUNDLES.find((p) => existsSync(p)) ?? null;
  // Said, not hidden: with no system bundle the test hub (SSL_CERT_FILE) and its git trust the run's CA alone.
  const note = system ? null : `no system CA bundle in ${SYSTEM_BUNDLES.join(", ")}: the test hub and its git trust the run's test CA alone (fine for the run's loopback endpoints and forge; any other https the hub dials would be refused)`;
  if (note && !quiet) process.stderr.write(`sandbox-suite: note: ${note}\n`);
  const ca = readFileSync(f("ca.pem"), "utf8");
  writeFileSync(f("bundle.pem"), `${system ? readFileSync(system, "utf8").trimEnd() + "\n" : ""}${ca}`);
  return { cert: f("edge.pem"), key: f("edge.key"), ca: f("ca.pem"), bundle: f("bundle.pem"), system, note };
}
