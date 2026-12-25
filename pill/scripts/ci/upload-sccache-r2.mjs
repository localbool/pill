#!/usr/bin/env node
// Copies a sccache disk cache (its SCCACHE_DIR) into the S3 bucket that
// sandboxes read, Pill's own on Cloudflare R2: the one thing that writes
// there. sccache-warm.yml runs it in a job of its own, which has the write
// key and runs no compiler, build script or package: this file imports Node
// alone, and there is nothing to install.
//
//   SCCACHE_R2_WRITE_KEY=... SCCACHE_R2_WRITE_SECRET=... \
//     node pill/scripts/ci/upload-sccache-r2.mjs <SCCACHE_DIR>
//
// SCCACHE_BUCKET, SCCACHE_ENDPOINT, SCCACHE_REGION and SCCACHE_S3_KEY_PREFIX
// name another bucket, with boat-rust-env.sh's own defaults.
//
// The folder was filled by a job that ran every dependency's build scripts, so
// none of it is trusted to be what sccache left. All of it is looked at before
// anything is sent, and one thing that is not a cache entry in its place (a
// link, another name, another depth, not sccache's zip) refuses the lot. What
// cannot be told from here is whether an entry holds what its key says: a bad
// dependency on main can still put a wrong object under a key nobody has
// used yet. The answer to one is to empty the bucket.
//
// sccache 0.21 keeps an entry in the same bytes on a disk and in a bucket, but
// one folder deeper in a bucket: a/b/abc... here is a/b/c/abc... there.
//
// An object that is there is never written over. HEAD finds most of them, with
// nothing sent; PUT says `If-None-Match: *`, so one that came in between
// stays as it is (412). A run that is cut short leaves whole objects.
import { createHash, createHmac } from "node:crypto";
import { lstatSync, openSync, closeSync, readSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const AT_ONCE = 16;
const TRIES = 5;

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();

/** `headers` with AWS Signature Version 4's added, for `url`, whose path needs no escaping and which has no query. */
export function sign({ method, url, headers = {}, bodyHash, keyId, secret, region, now = new Date() }) {
  const at = now.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const scope = `${at.slice(0, 8)}/${region}/s3/aws4_request`;
  const all = { ...headers, "x-amz-content-sha256": bodyHash, "x-amz-date": at };
  const signing = Object.entries({ ...all, host: url.host }).map(([k, v]) => [k.toLowerCase(), v]).sort(([a], [b]) => (a < b ? -1 : 1));
  const names = signing.map(([k]) => k).join(";");
  const canonical = [method, url.pathname, "", ...signing.map(([k, v]) => `${k}:${v}`), "", names, bodyHash].join("\n");
  const key = [at.slice(0, 8), region, "s3", "aws4_request"].reduce(hmac, `AWS4${secret}`);
  const signature = hmac(key, ["AWS4-HMAC-SHA256", at, scope, sha256(canonical)].join("\n")).toString("hex");
  return { ...all, authorization: `AWS4-HMAC-SHA256 Credential=${keyId}/${scope},SignedHeaders=${names},Signature=${signature}` };
}

/** Every entry of the disk cache at `dir`, or an error naming the first thing there that is not one. */
export function entries(dir) {
  const refuse = (path, why) => {
    throw new Error(`${JSON.stringify(path)} ${why}: nothing uploaded`);
  };
  const list = (rel) => {
    if (!lstatSync(join(dir, rel)).isDirectory()) refuse(rel || ".", "is not a folder");
    return readdirSync(join(dir, rel)).sort();
  };
  const found = [];
  for (const a of list("")) {
    // sccache's own mark on the folder, for backup programs.
    if (a === "CACHEDIR.TAG" && lstatSync(join(dir, a)).isFile()) continue;
    if (!/^[0-9a-f]$/.test(a)) refuse(a, "is not part of a sccache disk cache");
    for (const b of list(a)) {
      if (!/^[0-9a-f]$/.test(b)) refuse(`${a}/${b}`, "is not part of a sccache disk cache");
      for (const key of list(`${a}/${b}`)) {
        const rel = `${a}/${b}/${key}`;
        if (!/^[0-9a-f]{64}$/.test(key) || !key.startsWith(a + b)) refuse(rel, "is not a cache key in its place");
        const at = lstatSync(join(dir, rel));
        if (!at.isFile()) refuse(rel, "is not a plain file");
        const head = Buffer.alloc(4);
        const fd = openSync(join(dir, rel), "r");
        try {
          readSync(fd, head, 0, 4, 0);
        } finally {
          closeSync(fd);
        }
        if (head.toString("latin1") !== "PK\x03\x04") refuse(rel, "is not a sccache entry");
        found.push({ file: join(dir, rel), object: `${a}/${b}/${key[2]}/${key}`, size: at.size });
      }
    }
  }
  if (!found.length) refuse(dir, "holds no cache entry");
  return found;
}

/** Sends what the bucket lacks. */
export async function upload(found, { endpoint, bucket, region, prefix, keyId, secret, pause = 500 }) {
  const base = new URL(endpoint);
  // The signature is no use to who reads it, but what it lets them put there is.
  if (base.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(base.hostname)) throw new Error(`SCCACHE_ENDPOINT is not https: ${base.origin}`);
  for (const [name, v] of [["bucket", bucket], ["prefix", prefix]]) {
    if (!/^[\w.-]+(\/[\w.-]+)*$/.test(v) || /(^|\/)\.\.?(\/|$)/.test(v)) throw new Error(`the ${name} is not a plain name: ${JSON.stringify(v)}`);
  }
  const ask = async (method, object, body, headers) => {
    const url = new URL(`/${bucket}/${prefix}/${object}`, base);
    for (let n = 1; ; n += 1) {
      let said;
      try {
        const signed = sign({ method, url, headers, bodyHash: sha256(body ?? ""), keyId, secret, region });
        const res = await fetch(url, { method, headers: signed, body, redirect: "error", signal: AbortSignal.timeout(120_000) });
        const text = method === "HEAD" ? "" : await res.text();
        if (res.ok || res.status === 404 || res.status === 412) return res.status;
        // The code alone (AccessDenied, SlowDown): some answers quote the request back.
        said = `${res.status} ${/<Code>(\w+)<\/Code>/.exec(text)?.[1] ?? ""}`.trim();
        // 409: another write to it is under way.
        if (res.status < 500 && ![408, 409, 429].includes(res.status)) throw Object.assign(new Error(`${method} ${object}: ${said}`), { final: true });
      } catch (e) {
        if (e.final) throw e;
        said = e.cause?.code ?? e.name;
      }
      if (n === TRIES) throw new Error(`${method} ${object}: ${said}, ${TRIES} times`);
      await new Promise((ok) => setTimeout(ok, pause * 2 ** (n - 1)));
    }
  };
  const count = { sent: 0, bytes: 0, there: 0 };
  const left = [...found];
  let failed = null;
  const worker = async () => {
    while (left.length && !failed) {
      const { file, object, size } = left.shift();
      try {
        let status = await ask("HEAD", object);
        if (status === 404) {
          status = await ask("PUT", object, readFileSync(file), { "if-none-match": "*" });
          if (status === 404) throw new Error(`PUT ${object}: 404, is there a bucket ${bucket}?`);
          if (status !== 412) {
            count.sent += 1;
            count.bytes += size;
            continue;
          }
        }
        count.there += 1;
      } catch (e) {
        failed ??= e;
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  if (failed) throw Object.assign(failed, { count });
  return count;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = process.env;
  const say = (c) => `${c.sent} sent (${(c.bytes / 1048576).toFixed(1)} MiB), ${c.there} already there`;
  try {
    if (process.argv.length !== 3) throw new Error("usage: upload-sccache-r2.mjs <SCCACHE_DIR>");
    if (!env.SCCACHE_R2_WRITE_KEY || !env.SCCACHE_R2_WRITE_SECRET) throw new Error("SCCACHE_R2_WRITE_KEY and SCCACHE_R2_WRITE_SECRET are not set");
    const found = entries(process.argv[2]);
    const count = await upload(found, {
      endpoint: env.SCCACHE_ENDPOINT || "https://cdb61729213cc0188d1c39fd210fce1b.r2.cloudflarestorage.com",
      bucket: env.SCCACHE_BUCKET || "pill-sccache",
      region: env.SCCACHE_REGION || "auto",
      prefix: (env.SCCACHE_S3_KEY_PREFIX || "pill-rust").replace(/^\/+|\/+$/g, ""),
      keyId: env.SCCACHE_R2_WRITE_KEY,
      secret: env.SCCACHE_R2_WRITE_SECRET,
    });
    console.log(`upload-sccache-r2: ${found.length} entries: ${say(count)}`);
  } catch (e) {
    console.error(`upload-sccache-r2: ${e.message}${e.count ? ` (until then ${say(e.count)})` : ""}`);
    process.exitCode = 1;
  }
}
