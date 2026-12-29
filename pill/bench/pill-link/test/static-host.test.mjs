// The stand-in for Cloudflare Pages: the headers, packing and fallback a boot is measured under.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { brotliDecompressSync } from "node:zlib";

import { answer, certificate, load } from "../lib/static-host.mjs";

test("a built app is served under its _headers, packed, revalidated where it may be kept", () => {
  const dist = mkdtempSync(join(tmpdir(), "pill-static-host-"));
  try {
    mkdirSync(join(dist, "assets"));
    writeFileSync(join(dist, "index.html"), "<!doctype html><title>pill</title>");
    writeFileSync(join(dist, "assets/a.js"), "let a = 1;\n".repeat(200));
    writeFileSync(join(dist, "logo.png"), "png");
    writeFileSync(join(dist, "_headers"), "/*\n  X-Frame-Options: SAMEORIGIN\n/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n/\n  Cache-Control: no-store\n");
    const site = load(dist);

    const page = answer(site, "/");
    assert.equal(page.status, 200);
    assert.equal(page.headers["cache-control"], "no-store");
    assert.equal(page.headers["x-frame-options"], "SAMEORIGIN");
    assert.equal(brotliDecompressSync(page.body).toString(), "<!doctype html><title>pill</title>");
    assert.equal(answer(site, "/", page.headers.etag).status, 200, "a page never stored is sent again");

    const script = answer(site, "/assets/a.js");
    assert.equal(script.headers["cache-control"], "public, max-age=31536000, immutable");
    assert.equal(script.headers["content-encoding"], "br");
    assert.ok(script.body.length < 100);

    const logo = answer(site, "/logo.png");
    assert.equal(logo.headers["content-encoding"], undefined);
    assert.equal(answer(site, "/logo.png", logo.headers.etag).status, 304);

    assert.equal(answer(site, "/pill.json").headers["content-type"], "text/html; charset=utf-8", "no file: the app's page");
    assert.match(answer(site, "/_headers").headers["content-type"], /^text\/html/, "never the rules themselves");
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
});

test("the pin is the certificate's own key, as Chrome reads it", () => {
  const dir = mkdtempSync(join(tmpdir(), "pill-static-host-"));
  try {
    const { pin } = certificate(dir);
    const key = execFileSync("openssl", ["pkey", "-in", join(dir, "key.pem"), "-pubout", "-outform", "der"]);
    assert.equal(pin, execFileSync("openssl", ["dgst", "-sha256", "-binary"], { input: key }).toString("base64"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
