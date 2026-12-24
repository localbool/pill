// ephemeralTmpdir (browser.mjs): where openApp puts the demo hub's folder and Chrome's profile. `/dev/shm` on Linux
// when it is writable and has 512 MiB free, else os.tmpdir(); a TMPDIR, TMP or TEMP that is set always wins. Every
// branch with stand-ins for the platform, the environment and the two looks at `/dev/shm`: no real filesystem.
// demoEnv (browser.mjs): a demo whose folder is in `/dev/shm` gets `TMPDIR=/dev/shm`, so its hub takes that folder
// for a test's and keeps the master key in a file rather than asking the system's key store. Last, openApp itself
// with a stand-in demo that writes down its TMPDIR and --dir and stops (no Chrome, hub or build), when this host
// picks `/dev/shm` (Linux with TMPDIR/TMP/TEMP unset and room in it, or TMPDIR=/dev/shm already); skipped elsewhere.
//
//   env -u TMPDIR -u TMP -u TEMP node --test test/browser-tmpdir.test.mjs
//   TMPDIR=/dev/shm node --test test/browser-tmpdir.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { constants, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SHM_MIN_FREE, demoEnv, ephemeralTmpdir, openApp } from "./browser.mjs";

const MiB = 1024 * 1024;
const FALLBACK = "/fallback/tmp";

/** A `/dev/shm` with `free` bytes free (bsize 4096, as tmpfs says), and what was asked of it. */
function shm({ free = 8 * 1024 * MiB, access = null, statfs = null } = {}) {
  const calls = [];
  return {
    calls,
    accessSync: (path, mode) => {
      calls.push(["access", path, mode]);
      if (access) throw access;
    },
    statfsSync: (path) => {
      calls.push(["statfs", path]);
      if (statfs) throw statfs;
      return { bsize: 4096, bavail: Math.floor(free / 4096), blocks: 16 * 1024 * 1024 };
    },
  };
}

const opts = (fs, more = {}) => ({ platform: "linux", env: {}, fallback: () => FALLBACK, accessSync: fs.accessSync, statfsSync: fs.statfsSync, ...more });

test("a TMPDIR, TMP or TEMP that is set is kept, even on Linux with room in /dev/shm", () => {
  for (const name of ["TMPDIR", "TMP", "TEMP"]) {
    const fs = shm();
    assert.equal(ephemeralTmpdir(opts(fs, { env: { [name]: "/somewhere" } })), FALLBACK, name);
    assert.deepEqual(fs.calls, [], `${name}: /dev/shm is not looked at`);
  }
});

test("an empty TMPDIR counts as unset", () => {
  assert.equal(ephemeralTmpdir(opts(shm(), { env: { TMPDIR: "" } })), "/dev/shm");
});

test("Linux with a writable /dev/shm and 512 MiB or more free: /dev/shm", () => {
  for (const free of [SHM_MIN_FREE, 2 * 1024 * MiB, 16 * 1024 * MiB]) {
    const fs = shm({ free });
    assert.equal(ephemeralTmpdir(opts(fs)), "/dev/shm", `${free / MiB} MiB`);
    assert.deepEqual(fs.calls, [
      ["access", "/dev/shm", constants.W_OK | constants.X_OK],
      ["statfs", "/dev/shm"],
    ]);
  }
});

test("bavail and bsize as BigInts (statfsSync with bigint: true) are read too", () => {
  const statfsSync = () => ({ bsize: 4096n, bavail: BigInt(SHM_MIN_FREE / 4096) });
  assert.equal(ephemeralTmpdir(opts(shm(), { statfsSync })), "/dev/shm");
});

test("a /dev/shm under 512 MiB free (Docker's default 64 MiB): the fallback", () => {
  for (const free of [64 * MiB, SHM_MIN_FREE - 4096, 0]) {
    assert.equal(ephemeralTmpdir(opts(shm({ free }))), FALLBACK, `${free / MiB} MiB`);
  }
});

test("a /dev/shm that cannot be written to or looked at: the fallback", () => {
  const eacces = Object.assign(new Error("EACCES: permission denied, access '/dev/shm'"), { code: "EACCES" });
  const denied = shm({ access: eacces });
  assert.equal(ephemeralTmpdir(opts(denied)), FALLBACK);
  assert.deepEqual(denied.calls.map((c) => c[0]), ["access"], "no statfs once access fails");

  const enoent = Object.assign(new Error("ENOENT: no such file or directory, statfs '/dev/shm'"), { code: "ENOENT" });
  assert.equal(ephemeralTmpdir(opts(shm({ statfs: enoent }))), FALLBACK);

  // A statfs that answers something unreadable: NaN free is not enough.
  assert.equal(ephemeralTmpdir(opts(shm(), { statfsSync: () => ({}) })), FALLBACK);
});

test("not Linux (macOS, Windows): the fallback, /dev/shm never looked at", () => {
  for (const platform of ["darwin", "win32", "freebsd"]) {
    const fs = shm();
    assert.equal(ephemeralTmpdir(opts(fs, { platform })), FALLBACK, platform);
    assert.deepEqual(fs.calls, [], platform);
  }
});

test("left to its defaults it names a folder: /dev/shm or os.tmpdir()", async () => {
  const { tmpdir } = await import("node:os");
  const at = ephemeralTmpdir();
  assert.ok(at === "/dev/shm" || at === tmpdir(), at);
});

test("demoEnv: a demo in /dev/shm gets TMPDIR=/dev/shm and the rest of the environment, the caller's untouched", () => {
  const env = { PATH: "/usr/bin", HOME: "/home/sam", CHROME: "/opt/chrome" };
  const got = demoEnv("/dev/shm", env);
  assert.deepEqual(got, { ...env, TMPDIR: "/dev/shm" });
  assert.notEqual(got, env);
  assert.equal(env.TMPDIR, undefined, "the caller's environment is not changed");
  assert.equal(demoEnv("/dev/shm").TMPDIR, "/dev/shm", "left to its default: process.env, plus TMPDIR");
  assert.equal(demoEnv("/dev/shm").PATH, process.env.PATH);
});

test("demoEnv: any other folder leaves the demo to inherit the environment as before", () => {
  for (const tmp of ["/tmp", "/somewhere", FALLBACK, "/dev/shm/", ""]) assert.equal(demoEnv(tmp, { TMPDIR: "/somewhere" }), undefined, tmp);
});

const picksShm = ephemeralTmpdir() === "/dev/shm";
test("openApp starts the demo with TMPDIR=/dev/shm and its --dir in it, and removes that folder", { skip: picksShm ? false : "this host does not pick /dev/shm" }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "pill-tmpdir-test-"));
  const mark = join(root, "demo.json");
  const demoScript = join(root, "demo.mjs");
  writeFileSync(
    demoScript,
    `import { writeFileSync } from "node:fs";
const dir = process.argv[process.argv.indexOf("--dir") + 1];
writeFileSync(${JSON.stringify(mark)}, JSON.stringify({ TMPDIR: process.env.TMPDIR ?? null, dir }));
console.error("demo: stand-in, stopping");
process.exit(3);
`,
  );
  // Never started (the demo stops first); openApp only checks that CHROME names an executable file, and node is one
  // (no script written for it, so a noexec /tmp does not matter).
  const before = process.env.TMPDIR;
  const saved = process.env.CHROME;
  process.env.CHROME = process.execPath;
  try {
    await assert.rejects(openApp({ demoScript, signal: t.signal }), /the demo stopped \(3\)/);
    const seen = JSON.parse(readFileSync(mark, "utf8"));
    assert.equal(seen.TMPDIR, "/dev/shm");
    assert.equal(dirname(seen.dir), seen.TMPDIR, "the hub's folder is under its temporary directory");
    assert.match(seen.dir, /^\/dev\/shm\/pill-app-/);
    assert.equal(existsSync(seen.dir), false, "openApp removed the folder");
    assert.equal(process.env.TMPDIR, before, "this process's environment is not changed");
  } finally {
    saved === undefined ? delete process.env.CHROME : (process.env.CHROME = saved);
    rmSync(root, { recursive: true, force: true });
  }
});
