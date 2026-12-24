// pill/scripts/package.sh: the same tarball byte for byte from two packings
// of the same binaries (different folders, times and umask), the layout
// install.sh expects, and refused when a program is missing.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BINARIES, CUA, PILL_ROOT } from "../lib/install.mjs";

const PACKAGE = join(PILL_ROOT, "scripts/package.sh");
const gnuTar = ["tar", "gtar"].find((t) => /GNU tar/.test(spawnSync(t, ["--version"], { encoding: "utf8" }).stdout ?? ""));
const noTar = !gnuTar && "GNU tar is not installed (gtar on macOS)";

function fixture(dir, { mtime }) {
  const bins = join(dir, "bin");
  const app = join(dir, "app");
  mkdirSync(join(app, "assets"), { recursive: true });
  mkdirSync(bins, { recursive: true });
  for (const b of BINARIES) {
    writeFileSync(join(bins, b), `#!/bin/sh\necho "${b} 0.4.0"\n`);
    chmodSync(join(bins, b), 0o700);
  }
  mkdirSync(join(bins, "cua"), { recursive: true });
  for (const b of CUA) {
    writeFileSync(join(bins, "cua", b), `#!/bin/sh\necho "${b} 0.73.7"\n`);
    chmodSync(join(bins, "cua", b), 0o700);
  }
  // The Isolated VM's helpers package.sh requires on Linux.
  const vm = ["pill-vm-krun", "lib/libkrun.so.1", "lib/LICENSE-libkrun", "lib/NOTICE-libkrun", "pill-vm-net", "LICENSES-pill-vm-net.txt"];
  mkdirSync(join(bins, "lib"), { recursive: true });
  for (const f of vm) writeFileSync(join(bins, f), `${f}\n`);
  writeFileSync(join(app, "index.html"), "<!doctype html><title>Pill</title>\n");
  writeFileSync(join(app, "assets", "a.js"), "export {};\n");
  for (const p of [join(app, "index.html"), join(app, "assets", "a.js"), ...BINARIES.map((b) => join(bins, b)), ...CUA.map((b) => join(bins, "cua", b)), ...vm.map((f) => join(bins, f))]) utimesSync(p, mtime, mtime);
  return { bins, app };
}

function pack(dir, { umask, mtime, env = {} }) {
  const { bins, app } = fixture(dir, { mtime });
  const out = join(dir, "out");
  const r = spawnSync("bash", ["-c", `umask ${umask} && exec bash "$0" "$@"`, PACKAGE, "0.4.0", "linux", "x86_64", bins, app, out], {
    encoding: "utf8",
    env: { ...process.env, SOURCE_DATE_EPOCH: "1800000000", ...env },
  });
  return { ...r, file: join(out, "pill-v0.4.0-linux-x86_64.tar.gz") };
}

test("two packings of the same build are the same bytes", { skip: noTar }, () => {
  const a = mkdtempSync(join(tmpdir(), "pill-pack-a-"));
  const b = mkdtempSync(join(tmpdir(), "pill-pack-b-"));
  try {
    const ra = pack(a, { umask: "022", mtime: 1_700_000_000 });
    const rb = pack(b, { umask: "077", mtime: 1_750_000_000 });
    assert.equal(ra.status, 0, ra.stderr);
    assert.equal(rb.status, 0, rb.stderr);
    const ha = createHash("sha256").update(readFileSync(ra.file)).digest("hex");
    const hb = createHash("sha256").update(readFileSync(rb.file)).digest("hex");
    assert.equal(ha, hb);
    assert.equal(ra.stdout.trim(), `${ha}  pill-v0.4.0-linux-x86_64.tar.gz`);
    const list = spawnSync(gnuTar, ["-tvzf", ra.file], { encoding: "utf8", env: { ...process.env, TZ: "UTC" } }).stdout.trim().split("\n");
    const names = list.map((l) => l.split(/\s+/).pop());
    // Sorted by name within each folder, as tar --sort=name walks them
    // (`stripe/` and all it holds before `stripe-cli/`).
    const byFolder = (x, y) => {
      const [a, b] = [x.split("/"), y.split("/")];
      for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
      return a.length - b.length;
    };
    assert.deepEqual(names, [...names].sort(byFolder));
    assert.ok(names.every((n) => n.startsWith("pill-v0.4.0-linux-x86_64/")), names.join("\n"));
    for (const b of BINARIES) assert.ok(list.some((l) => l.startsWith("-rwxr-xr-x 0/0") && l.endsWith(`/${b}`)), `${b} is 0755 0/0`);
    assert.ok(list.some((l) => l.startsWith("-rw-r--r-- 0/0") && l.endsWith("/app/index.html")));
    assert.ok(names.includes("pill-v0.4.0-linux-x86_64/LICENSE"));
    for (const notice of ["NOTICE", "THIRD_PARTY_NOTICES.md"]) assert.ok(names.includes(`pill-v0.4.0-linux-x86_64/${notice}`), `${notice} is packed beside LICENSE`);
    // Cua Driver in Pill's own cua/ folder, 0755, with its licence and notices; never at the top.
    for (const b of CUA) {
      assert.ok(list.some((l) => l.startsWith("-rwxr-xr-x 0/0") && l.endsWith(`/cua/${b}`)), `cua/${b} is 0755 0/0`);
      assert.ok(!names.includes(`pill-v0.4.0-linux-x86_64/${b}`), `${b} is not at the tarball's top`);
    }
    assert.ok(names.includes("pill-v0.4.0-linux-x86_64/cua/LICENSE-cua-driver"));
    assert.ok(names.includes("pill-v0.4.0-linux-x86_64/cua/THIRD_PARTY_NOTICES-cua-driver.md"));
    // The built-in plugins: each one's manifest, never its tests.
    for (const p of ["sendblue", "linq", "photon", "whatsapp", "telegram"]) {
      assert.ok(list.some((l) => l.startsWith("-rw-r--r-- 0/0") && l.endsWith(`/plugins/${p}/pill-plugin.json`)), names.join("\n"));
      assert.ok(!names.some((n) => n.includes(`/plugins/${p}/tests`)), "a plugin's tests are not shipped");
    }
    assert.ok(!names.some((n) => n.includes("/plugins/template-channel")), "only built-in plugins are shipped");
    // The built-in integrations: each one's manifest (and icon), 0644 0/0,
    // never its tests or audit notes.
    const integrations = list.filter((l) => /\/plugins\/integrations\/[^/]+\/pill-plugin\.json$/.test(l));
    assert.ok(integrations.length >= 95, `${integrations.length} integrations packed`);
    assert.ok(integrations.every((l) => l.startsWith("-rw-r--r-- 0/0")), integrations.join("\n"));
    assert.ok(!names.some((n) => /\/plugins\/integrations\/[^/]+\/tests(\/|$)/.test(n)), "an integration's tests are not shipped");
    assert.ok(!names.some((n) => n.endsWith("/AUDIT.md")), "audit notes are not shipped");
    assert.ok(names.filter((n) => n.includes("/plugins/integrations/")).every((n) => /\/plugins\/integrations\/([^/]+\/((pill-plugin\.json|icon\.svg))?)?$/.test(n)), "only manifests and icons are shipped");
    assert.ok(list.every((l) => l.includes("2027-01-15")), "every mtime is SOURCE_DATE_EPOCH");
  } finally {
    rmSync(a, { recursive: true, force: true });
    rmSync(b, { recursive: true, force: true });
  }
});

test("a missing program is refused, unless PILL_PACKAGE_ALLOW_MISSING=1", { skip: noTar }, () => {
  const d = mkdtempSync(join(tmpdir(), "pill-pack-m-"));
  try {
    const { bins, app } = fixture(d, { mtime: 1_700_000_000 });
    rmSync(join(bins, "pill-shim"));
    const run = (env) => spawnSync("bash", [PACKAGE, "0.4.0", "linux", "x86_64", bins, app, join(d, "out")], { encoding: "utf8", env: { ...process.env, SOURCE_DATE_EPOCH: "1800000000", ...env } });
    const refused = run({});
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /not built: pill-shim/);
    const allowed = run({ PILL_PACKAGE_ALLOW_MISSING: "1" });
    assert.equal(allowed.status, 0, allowed.stderr);
    const noEpoch = spawnSync("bash", [PACKAGE, "0.4.0", "linux", "x86_64", bins, app, join(d, "out")], { encoding: "utf8", env: { ...process.env, SOURCE_DATE_EPOCH: "" } });
    assert.equal(noEpoch.status, 2);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});
