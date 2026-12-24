// pill/scripts/boat-rust-tools.sh and pill/scripts/boat-rust-env.sh, which
// set up the Rust tools and environment inside a sandbox (home-rust's VM,
// pill-deploy's builds, Pill's own job_start sandboxes), with no sandbox and
// no network. The out-of-band boat CLI wrapper pill/scripts/boat-rust is
// retired (Pill's job_start and pill/scripts/home-rust build instead): it
// stays gone, and nothing under pill/ or crates/ calls the boat CLI (but for
// what quotes a call as data, and pill-sandbox-boat, the native plugin).
// boat-rust-tools.sh fails without rsync and carries on without mold.
// boat-rust-env.sh holds cargo's jobs to the memory (13 GiB for the first,
// 2.25 GiB for each more, one per CPU at most, the cgroup's limit when
// lower; less for PILL_CARGO_BUILD_MODE=check, and worked out again
// when sourced again), as offbox-verify.sh build does by sourcing it, and turns
// incremental compilation and (on Linux) test debug info off unless asked
// for, from sh, dash and bash under `set -eu` and pipefail, leaving none of
// its own variables behind. It turns sccache on by itself only with a
// bucket, its credentials (or
// SCCACHE_S3_NO_CREDENTIALS true, 1 or on) and sccache there, leaves it off,
// saying so once, when its server will not start, and leaves a RUSTC_WRAPPER
// of the caller's own to the caller. On Linux it points the hub tests'
// scratch (PILL_TEST_SCRATCH_DIR) at a folder of its own in /dev/shm when
// that is a tmpfs, not noexec, with 1 GiB free, and never moves TMPDIR.
// Both stop before any work with under 5 GiB of disk free and warn under 20;
// boat-rust-env.sh warns outside pill/.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { PILL_ROOT } from "../lib/install.mjs";

const TOOLS = join(PILL_ROOT, "scripts/boat-rust-tools.sh");
const ENV_SH = join(PILL_ROOT, "scripts/boat-rust-env.sh");
const dir = mkdtempSync(join(tmpdir(), "boat-rust-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const which = (name) => spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim();
const BASH = which("bash");

// --- The boat CLI wrapper is retired ---

// The repository (the folder above pill/): every file under pill/, crates/ and .github/ is read for a call into the boat CLI,
// but for what quotes one as data (a fixture, a test's sample) and pill-sandbox-boat, the native
// plugin that talks to boat.dev's API itself.
const REPO = join(PILL_ROOT, "..");
const SKIP_DIRS = new Set([".git", "node_modules", "target", "dist", ".webkit-qa-out"]);
const NOT_CALLS = new Set([
  "pill/crates/sandbox-boat",
  "crates/harness/tests/fixtures/fake-acp.sh",
  "pill/crates/record/src/store.rs",
  "pill/e2e/test/boat-rust.test.mjs",
]);
const BOAT_CALL = /(^|[\s;&|(`"'])("?\$\{?boat\}?"?|boat) (new|exec|push|files|forward|delete|snapshot|scp|list|extend)\b/m;

function repoFiles() {
  const files = [];
  const walk = (rel) => {
    for (const e of readdirSync(join(REPO, rel), { withFileTypes: true })) {
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (NOT_CALLS.has(path)) continue;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(path);
      } else if (e.isFile()) files.push(path);
    }
  };
  for (const top of ["pill", "crates", ".github"]) if (existsSync(join(REPO, top))) walk(top);
  return files;
}

test("pill/scripts/boat-rust is gone, and nothing in the repository calls the boat CLI", () => {
  assert.ok(!existsSync(join(PILL_ROOT, "scripts/boat-rust")), "pill/scripts/boat-rust");
  const files = repoFiles();
  assert.ok(files.includes("pill/scripts/pill-deploy") && files.includes("pill/client/app/test/webkit-qa/boat.sh"), "the walk reaches the scripts");
  const calling = [];
  for (const f of files) {
    const buf = readFileSync(join(REPO, f));
    if (buf.length > 4 * 1024 * 1024 || buf.includes(0)) continue; // binaries and large blobs: no shell in them
    const text = buf.toString("utf8");
    if (BOAT_CALL.test(text) || /\bPILL_BOAT_RUST\b|\$\{BOAT:-/.test(text)) calling.push(f);
  }
  assert.deepEqual(calling, [], "files that call the boat CLI");
});

// boat-rust-tools.sh on a Linux x86_64 box (a fake uname) with no passwordless
// sudo, so apt installs nothing. PATH holds only what is given here.
function tools({ withRsync, free, env = {} }) {
  const run = mkdtempSync(join(dir, "tools-"));
  const shims = join(run, "shims");
  const bin = join(run, ".local/bin");
  mkdirSync(shims);
  mkdirSync(bin, { recursive: true });
  const script = (path, body) => {
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
  };
  script(join(shims, "uname"), 'case "$1" in -s) echo Linux ;; -m) echo x86_64 ;; *) echo "Linux x86_64" ;; esac');
  script(join(shims, "sudo"), "exit 1");
  for (const tool of ["mkdir", "awk"]) symlinkSync(which(tool), join(shims, tool));
  if (withRsync) script(join(shims, "rsync"), 'echo "rsync  version 3.2.7  protocol version 31"');
  if (free !== undefined) script(join(shims, "df"), `echo "Filesystem 1024-blocks Used Available Capacity Mounted on"; echo "/dev/vda1 99 0 ${free} 0% /"`);
  // Already at the pinned versions, so nothing is downloaded.
  script(join(bin, "sccache"), 'echo "sccache 0.21.0"');
  script(join(bin, "cargo-nextest"), 'echo "cargo-nextest 0.9.152 (fake)"');
  return spawnSync(BASH, [TOOLS], { encoding: "utf8", env: { PATH: shims, HOME: run, ...env } });
}

test("boat-rust-tools.sh fails when rsync is still missing", () => {
  const r = tools({ withRsync: false });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /rsync is missing and did not install/);
});

test("boat-rust-tools.sh carries on without mold", () => {
  const r = tools({ withRsync: true });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /without mold, links stay on rustc's own linker/);
  assert.match(r.stdout, /rsync {2}version 3\.2\.7.*sccache 0\.21\.0.*cargo-nextest 0\.9\.152/);
});

test("boat-rust-tools.sh stops first thing with under 5 GiB of disk free, and warns under 20", () => {
  let r = tools({ withRsync: true, free: 5 * GiB - 1 });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /^boat-rust-tools: 4 GiB free on this disk, under the 5 GiB a build needs: stopping .*\n$/, "and nothing after it");
  r = tools({ withRsync: true, free: 5 * GiB - 1, env: { PILL_PREFLIGHT: "0" } });
  assert.equal(r.status, 0, r.stderr);
  r = tools({ withRsync: true, free: 5 * GiB });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /only 5 GiB free/);
  for (const free of [20 * GiB, "lots"]) {
    r = tools({ withRsync: true, free });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stderr, /GiB free/, String(free));
  }
});

// boat-rust-env.sh sourced by `shell` under `set -eu` (and pipefail where the
// shell has it), with a fake /proc/meminfo (`meminfo`: its text, or null for
// none), a fake cgroup memory.max (`cgroup`: its text, or null for none), a
// fake nproc printing `cpus` (null: no nproc) and, given `getconf`, a fake
// getconf printing it, and a fake uname printing `uname` (default Linux;
// null: no uname). `bare` leaves PATH only the fakes, awk and cat, so no
// real nproc, getconf or uname is found. The caller's own `_f`, `_jobs` and
// `_mem_kib` are set beforehand and must come through. Says CARGO_BUILD_JOBS,
// CARGO_INCREMENTAL, CARGO_PROFILE_TEST_DEBUG and any of the script's own
// variables still set after it.
const GiB = 1024 * 1024; // in KiB, as MemTotal is
const DASH = which("dash");
const SHELLS = [["sh", "/bin/sh"], ["dash", DASH], ["bash", BASH]];
const OWN = ["_pbe_mem_kib", "_pbe_f", "_pbe_cg", "_pbe_cpus", "_pbe_jobs", "_pbe_first", "_pbe_each", "_pbe_shm", "_pbe_fs", "_pbe_free", "_pbe_dir", "_pbe_sc", "_pbe_up", "_pbe_out"];
function envJobs(shell, { meminfo = null, cgroup = null, cpus = "4", getconf, uname = "Linux", bare = false, sccache, shm, disk = 100 * GiB, cwd = PILL_ROOT, before = "", env: extra = {} } = {}) {
  const run = mkdtempSync(join(dir, "env-"));
  const shims = join(run, "shims");
  mkdirSync(shims);
  const fake = (name, body) => {
    writeFileSync(join(shims, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(shims, name), 0o755);
  };
  if (cpus !== null) fake("nproc", `echo ${cpus}`);
  if (getconf !== undefined) fake("getconf", `echo ${getconf}`);
  if (uname !== null) fake("uname", `echo ${uname}`);
  if (bare) for (const tool of ["awk", "cat"]) symlinkSync(which(tool), join(shims, tool));
  const mem = join(run, "meminfo");
  const cg = join(run, "memory.max");
  if (meminfo !== null) writeFileSync(mem, meminfo);
  if (cgroup !== null) writeFileSync(cg, cgroup);
  // `shm`: a fake /dev/shm, a folder in `run` (said back as `shmDir`; made
  // unless `made` is false), with a fake mount table giving it `shm.mount`
  // (type and options; `tmpfs rw,nosuid,nodev` left out, null for no line
  // for it, `table: false` for no table) and a fake df saying `shm.free`
  // KiB free on it (null: df fails). Left out, neither folder nor table is
  // there, so the real /dev/shm is never looked at.
  const shmDir = join(run, "shm");
  const mounts = join(run, "mounts");
  // `disk`: the KiB free df says of anywhere but `shm` (the build's disk);
  // `cwd`: where it is sourced from; `before`: shell run ahead of it.
  const row = (free) => `echo "Filesystem 1024-blocks Used Available Capacity Mounted on"; echo "none 16428984 0 ${free} 0% $2"`;
  const shmDf = !shm ? "exit 1" : shm.free === null ? "exit 1" : row(shm.free ?? 0);
  fake("df", `if [ "$2" = "${shmDir}" ]; then ${shmDf}; else ${row(disk)}; fi`);
  if (shm) {
    if (shm.made !== false) mkdirSync(shmDir);
    if (shm.table !== false) writeFileSync(mounts, `/dev/vda1 / ext4 rw,noatime 0 0\n${shm.mount === null ? "" : `tmpfs ${shmDir} ${shm.mount ?? "tmpfs rw,nosuid,nodev"} 0 0\n`}`);
  }
  const env = { PATH: bare ? shims : `${shims}:${process.env.PATH}`, HOME: run, PILL_BOAT_MEMINFO: mem, PILL_BOAT_CGROUP_MEM_MAX: cg, PILL_BOAT_SHM: shmDir, PILL_BOAT_MOUNTS: mounts, ...extra };
  // `sccache`: the fake's body (it logs each call, and the settings its
  // server would start with, to $HOME/sccache.log first), null for none;
  // left out, one that works when PILL_SCCACHE=1.
  const sc = sccache !== undefined ? sccache : extra.PILL_SCCACHE === "1" ? "exit 0" : null;
  if (sc !== null) fake("sccache", `echo "$* idle=$SCCACHE_IDLE_TIMEOUT prefix=\${SCCACHE_S3_KEY_PREFIX-} region=\${SCCACHE_REGION-}" >> "$HOME/sccache.log"\n${sc}`);
  const body = `_f=keep _jobs=keep _mem_kib=keep
set -eu
(set -o pipefail) 2>/dev/null && set -o pipefail
${before}
. "$1"
echo "jobs=\${CARGO_BUILD_JOBS-unset}"
echo "auto=\${PILL_CARGO_BUILD_JOBS_AUTO-unset}"
echo "inc=\${CARGO_INCREMENTAL-unset}"
echo "tdebug=\${CARGO_PROFILE_TEST_DEBUG-unset}"
echo "wrapper=\${RUSTC_WRAPPER-unset}"
echo "prefix=\${SCCACHE_S3_KEY_PREFIX-unset}"
echo "region=\${SCCACHE_REGION-unset}"
echo "dir=\${SCCACHE_DIR-unset}"
echo "scratch=\${PILL_TEST_SCRATCH_DIR-unset}"
echo "tmpdir=\${TMPDIR-unset}"
echo "callers=$_f,$_jobs,$_mem_kib"
for v in ${OWN.join(" ")}; do eval "[ -z \\"\\\${$v+x}\\" ]" || echo "leaked=$v"; done
echo done`;
  const r = spawnSync(shell, ["-c", body, "sh", ENV_SH], { encoding: "utf8", env, cwd });
  const lines = r.stdout.split("\n");
  const said = (key) => lines.find((l) => l.startsWith(`${key}=`))?.slice(key.length + 1);
  return {
    r,
    jobs: said("jobs"),
    auto: said("auto"),
    inc: said("inc"),
    tdebug: said("tdebug"),
    wrapper: said("wrapper"),
    prefix: said("prefix"),
    region: said("region"),
    scDir: said("dir"),
    scratch: said("scratch"),
    tmpdir: said("tmpdir"),
    shmDir,
    scLog: existsSync(join(run, "sccache.log")) ? readFileSync(join(run, "sccache.log"), "utf8") : "",
    callers: said("callers"),
    leaked: lines.filter((l) => l.startsWith("leaked=")).map((l) => l.slice(7)),
    done: lines.includes("done"),
  };
}
const memTotal = (gib) => `MemTotal:       ${Math.round(gib * GiB)} kB\nMemFree:        1024 kB\n`;

for (const [name, shell] of SHELLS) {
  const skip = !shell && `${name} is not installed`;
  const run = (opts, what) => {
    const got = envJobs(shell, opts);
    assert.equal(got.r.status, 0, `${what}: ${got.r.stderr}`);
    assert.equal(got.r.stderr, "", what);
    assert.ok(got.done, `${what}: the sourcing shell carried on`);
    assert.equal(got.callers, "keep,keep,keep", `${what}: the caller's own variables`);
    assert.deepEqual(got.leaked, [], what);
    return got;
  };
  const expect = (opts, jobs, what) => assert.equal(run(opts, what).jobs, jobs, what);

  test(`boat-rust-env.sh (${name}): 13 GiB for the first job and 2.25 GiB for each more`, { skip }, () => {
    for (const [gib, cpus, jobs] of [
      [1.5, 2, "1"],
      [4, 2, "1"], // boat.dev small
      [7.0, 4, "1"], // boat.dev default, as usable
      [7.8, 4, "1"],
      [8.0, 4, "1"],
      [12.9, 8, "1"], // under the first job's share: still one
      [13.0, 8, "1"],
      [15.2, 8, "1"],
      [15.25, 8, "2"],
      [15.6, 8, "2"], // boat.dev large, as usable
      [16.0, 8, "2"],
      [17.4, 8, "2"],
      [17.5, 8, "3"],
      [24.0, 8, "5"],
      [30.9, 16, "8"],
      [31.0, 16, "9"],
      [31.34, 16, "9"], // boat.dev xlarge, as usable
      [32.0, 16, "9"],
      [64.0, 16, "16"], // one per CPU
    ]) {
      expect({ meminfo: memTotal(gib), cpus: String(cpus) }, jobs, `${gib} GiB / ${cpus} CPUs`);
    }
  });

  test(`boat-rust-env.sh (${name}): under 5 GiB of disk free it ends 1 with nothing set up, under 20 it warns`, { skip }, () => {
    const at = (disk, env = {}) => envJobs(shell, { meminfo: memTotal(16), cpus: "8", disk, env });
    let got = at(5 * GiB - 1);
    assert.equal(got.r.status, 1);
    assert.ok(!got.done, "set -e stops there");
    assert.match(got.r.stderr, /^boat-rust-env: 4 GiB free on the build's disk, under the 5 GiB .*\n$/);
    got = at(5 * GiB - 1, { PILL_PREFLIGHT: "0" });
    assert.ok(got.done && got.r.stderr === "", got.r.stderr);
    for (const [disk, warns] of [[5 * GiB, true], [20 * GiB - 1, true], [20 * GiB, false], ["lots", false], ["", false]]) {
      got = at(disk);
      assert.ok(got.done, `${disk}: ${got.r.stderr}`);
      assert.equal(/only \d+ GiB free/.test(got.r.stderr), warns, String(disk));
      assert.deepEqual(got.leaked, []);
      assert.equal(got.jobs, "2");
    }
  });

  test(`boat-rust-env.sh (${name}): sourced outside pill/ it warns that pill/.cargo/config.toml will not apply`, { skip }, () => {
    const said = (cwd, env) => envJobs(shell, { meminfo: memTotal(16), cwd, env });
    for (const cwd of [PILL_ROOT, join(PILL_ROOT, "crates/hub"), join(PILL_ROOT, "crates/node")]) assert.equal(said(cwd).r.stderr, "", cwd);
    for (const cwd of [REPO, "/", dir]) {
      const got = said(cwd);
      assert.ok(got.done, `${cwd}: carries on`);
      assert.match(got.r.stderr, /^boat-rust-env: not in pill\/ .*cd there before cargo.*\n$/, cwd);
      assert.equal(said(cwd, { PILL_PREFLIGHT: "0" }).r.stderr, "", cwd);
    }
  });

  test(`boat-rust-env.sh (${name}): PILL_CARGO_BUILD_MODE=check gives a job less; test, release and unset the same`, { skip }, () => {
    for (const [gib, cpus, release, check] of [
      [7.8, 4, "1", "1"],
      [15.25, 8, "2", "7"],
      [15.6, 8, "2", "8"], // large
      [31.34, 16, "9", "16"], // xlarge
      [31.34, 4, "4", "4"], // one per CPU still
    ]) {
      const at = (env) => ({ meminfo: memTotal(gib), cpus: String(cpus), env });
      for (const PILL_CARGO_BUILD_MODE of ["", "release", "test"]) expect(at({ PILL_CARGO_BUILD_MODE }), release, `${gib} GiB, '${PILL_CARGO_BUILD_MODE}'`);
      expect(at({ PILL_CARGO_BUILD_MODE: "check" }), check, `${gib} GiB, check`);
    }
    expect({ meminfo: memTotal(32), cgroup: `${8 * 1024 ** 3}\n`, cpus: "16", env: { PILL_CARGO_BUILD_MODE: "check" } }, "1", "check in an 8 GiB cgroup");
    expect({ meminfo: memTotal(16), cpus: "8", env: { PILL_CARGO_BUILD_MODE: "check", CARGO_BUILD_JOBS: "3" } }, "3", "the caller's count");
    const odd = envJobs(shell, { meminfo: memTotal(16), cpus: "8", env: { PILL_CARGO_BUILD_MODE: "chekc" } });
    assert.equal(odd.jobs, "2", "an unknown word is release");
    assert.match(odd.r.stderr, /^boat-rust-env: PILL_CARGO_BUILD_MODE=chekc is not release, test or check: taken as release\n$/);
  });

  test(`boat-rust-env.sh (${name}): sourced again it sizes for the mode it has now, never over the caller's count`, { skip }, () => {
    const box = { meminfo: memTotal(16), cpus: "8" };
    const again = run({ ...box, before: 'export PILL_CARGO_BUILD_MODE=check; . "$1"; PILL_CARGO_BUILD_MODE=release' }, "check, then release");
    assert.deepEqual([again.jobs, again.auto], ["2", "2"], "check's count never reaches a release build");
    assert.equal(run({ ...box, before: '. "$1"; export PILL_CARGO_BUILD_MODE=check' }, "release, then check").jobs, "8");
    const own = run({ ...box, before: 'export PILL_CARGO_BUILD_MODE=check; . "$1"; CARGO_BUILD_JOBS=5' }, "the caller's after");
    assert.deepEqual([own.jobs, own.auto], ["5", "unset"]);
  });

  test(`boat-rust-env.sh (${name}): at most one job per CPU`, { skip }, () => {
    expect({ meminfo: memTotal(32), cpus: "2" }, "2", "32 GiB / 2 CPUs");
    // An nproc that says nothing usable is one CPU.
    expect({ meminfo: memTotal(32), cpus: "lots" }, "1", "nproc says lots");
    expect({ meminfo: memTotal(32), cpus: "" }, "1", "nproc says nothing");
    expect({ meminfo: memTotal(32), cpus: "1234567890123456789" }, "1", "nproc says 19 digits");
    // No nproc: getconf's count, and with neither, one.
    expect({ meminfo: memTotal(32), cpus: null, getconf: "6", bare: true }, "6", "getconf says 6");
    expect({ meminfo: memTotal(32), cpus: null, bare: true }, "1", "no nproc and no getconf");
  });

  test(`boat-rust-env.sh (${name}): a lower cgroup v2 memory.max wins`, { skip }, () => {
    const bytes = (gib) => `${gib * 1024 * 1024 * 1024}\n`;
    expect({ meminfo: memTotal(32), cgroup: bytes(8), cpus: "16" }, "1", "8 GiB cgroup on a 32 GiB host");
    expect({ meminfo: memTotal(32), cgroup: bytes(16), cpus: "16" }, "2", "16 GiB cgroup on a 32 GiB host");
    // A higher limit, none, or one not a number: MemTotal.
    expect({ meminfo: memTotal(16), cgroup: bytes(64), cpus: "16" }, "2", "a higher limit");
    for (const cgroup of ["max\n", "max", "", "lots\n", "8G\n", "0\n", "-1\n", "8589934592 extra\n", "99999999999999999999999\n"]) {
      expect({ meminfo: memTotal(32), cgroup, cpus: "16" }, "9", `memory.max ${JSON.stringify(cgroup)}`);
    }
    // Only a limit, with no MemTotal: nothing set.
    expect({ cgroup: bytes(8) }, "unset", "a cgroup and no meminfo");
  });

  test(`boat-rust-env.sh (${name}): CARGO_BUILD_JOBS set beforehand is kept`, { skip }, () => {
    expect({ meminfo: memTotal(7.8), env: { CARGO_BUILD_JOBS: "5" } }, "5", "preset 5 on 7.8 GiB");
    expect({ meminfo: memTotal(32), cgroup: "8589934592\n", cpus: "16", env: { CARGO_BUILD_JOBS: "12" } }, "12", "preset 12");
    // Set but empty is not set.
    expect({ meminfo: memTotal(7.8), env: { CARGO_BUILD_JOBS: "" } }, "1", "preset empty");
  });

  test(`boat-rust-env.sh (${name}): no usable MemTotal sets nothing and fails nothing`, { skip }, () => {
    for (const meminfo of [
      null,
      "",
      "MemFree: 1024 kB\n",
      "MemTotal: lots kB\n",
      "MemTotal:\n",
      "MemTotal: -5 kB\n",
      "MemTotal: 0 kB\n",
      "MemTotal: 08388608 kB\n",
      "MemTotal: 1234567890123456789 kB\n",
      "MemTotal: 99999999999999999999999 kB\n",
    ]) {
      expect({ meminfo }, "unset", `meminfo ${JSON.stringify(meminfo)}`);
    }
  });

  test(`boat-rust-env.sh (${name}): incremental compilation is off unless asked for, and always under sccache`, { skip }, () => {
    const inc = (env, what) => run({ meminfo: memTotal(8), env }, what).inc;
    assert.equal(inc({}, "unset"), "0");
    assert.equal(inc({ CARGO_INCREMENTAL: "" }, "empty"), "0");
    assert.equal(inc({ CARGO_INCREMENTAL: "1" }, "asked for"), "1");
    assert.equal(inc({ CARGO_INCREMENTAL: "1", PILL_SCCACHE: "0" }, "asked for, sccache off"), "1");
    assert.equal(inc({ CARGO_INCREMENTAL: "1", PILL_SCCACHE: "1" }, "asked for, under sccache"), "0");
    // With no MemTotal too.
    assert.equal(run({}, "no meminfo").inc, "0");
  });

  test(`boat-rust-env.sh (${name}): test builds carry no debug info on Linux unless set beforehand`, { skip }, () => {
    const tdebug = (opts, what) => run({ meminfo: memTotal(8), ...opts }, what).tdebug;
    assert.equal(tdebug({}, "Linux, unset"), "0");
    assert.equal(tdebug({ env: { CARGO_PROFILE_TEST_DEBUG: "" } }, "Linux, empty"), "0");
    assert.equal(tdebug({ env: { CARGO_PROFILE_TEST_DEBUG: "line-tables-only" } }, "Linux, set"), "line-tables-only");
    assert.equal(tdebug({ env: { CARGO_PROFILE_TEST_DEBUG: "2" } }, "Linux, set to 2"), "2");
    // A Mac's builds, and a box with no uname to ask, are left as they are.
    assert.equal(tdebug({ uname: "Darwin" }, "macOS"), "unset");
    assert.equal(tdebug({ uname: null, bare: true }, "no uname"), "unset");
    assert.equal(tdebug({ uname: "Darwin", env: { CARGO_PROFILE_TEST_DEBUG: "1" } }, "macOS, set"), "1");
  });

  test(`boat-rust-env.sh (${name}): hub test scratch goes to a tmpfs /dev/shm with 1 GiB free, never TMPDIR`, { skip }, () => {
    const uid = String(process.getuid());
    const scratch = (shm, opts, what) => run({ meminfo: memTotal(32), cpus: "16", shm, ...opts }, what);
    const got = scratch({ free: "16428984" }, {}, "tmpfs, 16 GiB free");
    const own = join(got.shmDir, `pill-tests-${uid}`);
    assert.equal(got.scratch, own, "tmpfs, 16 GiB free");
    assert.equal(statSync(own).mode & 0o777, 0o700, "a folder of its own, for its user alone");
    assert.equal(got.tmpdir, "unset", "TMPDIR is left alone");
    const exactly = scratch({ free: "1048576" }, {}, "exactly 1 GiB free");
    assert.equal(exactly.scratch, join(exactly.shmDir, `pill-tests-${uid}`), "exactly 1 GiB free");
    // Sourced again, its folder already there and its own: the same.
    const again = run({ meminfo: memTotal(32), shm: { free: "2097152" }, env: { PILL_BOAT_SHM: got.shmDir, PILL_BOAT_MOUNTS: join(dirname(got.shmDir), "mounts") } }, "again");
    assert.equal(again.scratch, own, "sourced again");
    for (const [shm, what] of [
      [{ free: "1048575" }, "under 1 GiB free"],
      [{ free: "0" }, "nothing free"],
      [{ free: "lots" }, "df says no number"],
      [{ free: "0123" }, "a leading zero"],
      [{ free: null }, "df fails"],
      [{ free: "2097152", mount: "tmpfs rw,nosuid,nodev,noexec" }, "noexec: the stand-ins could not run"],
      [{ free: "2097152", mount: "ext4 rw,noatime" }, "on a disk, not tmpfs"],
      [{ free: "2097152", mount: null }, "not a mount point"],
      [{ free: "2097152", table: false }, "no mount table to read"],
      [{ free: "2097152", made: false }, "no /dev/shm"],
    ]) {
      assert.equal(scratch(shm, {}, what).scratch, "unset", what);
    }
    // Set beforehand, empty included, it is the caller's.
    assert.equal(scratch({ free: "2097152" }, { env: { PILL_TEST_SCRATCH_DIR: "/somewhere" } }, "set").scratch, "/somewhere");
    assert.equal(scratch({ free: "2097152" }, { env: { PILL_TEST_SCRATCH_DIR: "" } }, "set empty").scratch, "");
    // A Mac's, and a box with no uname to ask, are left as they are.
    assert.equal(scratch({ free: "2097152" }, { uname: "Darwin" }, "macOS").scratch, "unset");
  });

  test(`boat-rust-env.sh (${name}): hub test scratch is never a link someone put where its folder goes`, { skip }, () => {
    // As another user could in a shared /dev/shm, before the first run.
    const first = run({ meminfo: memTotal(32), shm: { free: "2097152" } }, "first");
    const at = join(first.shmDir, `pill-tests-${process.getuid()}`);
    rmSync(at, { recursive: true });
    symlinkSync(mkdtempSync(join(dir, "elsewhere-")), at);
    const env = { PILL_BOAT_SHM: first.shmDir, PILL_BOAT_MOUNTS: join(dirname(first.shmDir), "mounts") };
    assert.equal(run({ meminfo: memTotal(32), shm: { free: "2097152" }, env }, "a link there").scratch, "unset");
  });

  // A bucket with credentials, as a sandbox would be given them.
  const BUCKET = { SCCACHE_BUCKET: "pill-sccache", AWS_ACCESS_KEY_ID: "id", AWS_SECRET_ACCESS_KEY: "secret" };
  const sc = (opts, what) => {
    const got = envJobs(shell, { meminfo: memTotal(16), cpus: "8", ...opts });
    assert.equal(got.r.status, 0, `${what}: ${got.r.stderr}`);
    assert.ok(got.done, `${what}: the sourcing shell carried on`);
    assert.equal(got.callers, "keep,keep,keep", `${what}: the caller's own variables`);
    assert.deepEqual(got.leaked, [], what);
    return got;
  };

  test(`boat-rust-env.sh (${name}): sccache is on by itself only with a bucket, its credentials and sccache`, { skip }, () => {
    let got = sc({ sccache: "exit 0", env: BUCKET }, "bucket, credentials, sccache");
    assert.equal(got.r.stderr, "");
    assert.equal(got.wrapper, "sccache");
    assert.equal(got.inc, "0");
    assert.equal(got.prefix, "pill-rust");
    assert.equal(got.region, "unset", "no endpoint: no region set");
    assert.equal(got.scDir, "unset", "a bucket, not the disk");
    // Its server was started here, never to stop for being idle.
    assert.match(got.scLog, /^--start-server idle=0 prefix=pill-rust /);
    // Asked for incremental, still off under sccache.
    assert.equal(sc({ sccache: "exit 0", env: { ...BUCKET, CARGO_INCREMENTAL: "1" } }, "incremental asked").inc, "0");
    // A public bucket needs no credentials: true, 1 or on, in any case, as
    // sccache reads it; anything else is not taken for it.
    for (const v of ["true", "1", "on", "TRUE", "On"]) {
      assert.equal(sc({ sccache: "exit 0", env: { SCCACHE_BUCKET: "b", SCCACHE_S3_NO_CREDENTIALS: v } }, `public ${v}`).wrapper, "sccache", v);
    }
    for (const v of ["false", "0", "off", "yes", ""]) {
      got = sc({ sccache: "exit 0", env: { SCCACHE_BUCKET: "b", SCCACHE_S3_NO_CREDENTIALS: v } }, `not public ${v}`);
      assert.equal(got.wrapper, "unset", v);
      assert.equal(got.scLog, "", `${v}: sccache not run`);
    }
    // R2: an endpoint, the region `auto` unless given, the prefix kept if given.
    got = sc({ sccache: "exit 0", env: { ...BUCKET, SCCACHE_ENDPOINT: "https://acct.r2.cloudflarestorage.com", SCCACHE_S3_KEY_PREFIX: "ci" } }, "R2");
    assert.equal(got.wrapper, "sccache");
    assert.equal(got.region, "auto");
    assert.equal(got.prefix, "ci");
    assert.match(got.scLog, /prefix=ci region=auto/);
    got = sc({ sccache: "exit 0", env: { ...BUCKET, SCCACHE_ENDPOINT: "https://s3.example", SCCACHE_REGION: "eu-west-1" } }, "region given");
    assert.equal(got.region, "eu-west-1");
    // Without any one of them it stays off, says nothing and starts nothing.
    for (const [opts, what] of [
      [{ sccache: "exit 0", env: {} }, "no bucket"],
      [{ sccache: "exit 0", env: { SCCACHE_BUCKET: "b" } }, "no credentials"],
      [{ sccache: "exit 0", env: { SCCACHE_BUCKET: "b", AWS_ACCESS_KEY_ID: "id" } }, "half the credentials"],
      [{ sccache: "exit 0", env: { AWS_ACCESS_KEY_ID: "id", AWS_SECRET_ACCESS_KEY: "s" } }, "credentials, no bucket"],
      [{ sccache: null, bare: true, env: BUCKET }, "no sccache"],
      [{ sccache: "exit 0", env: { ...BUCKET, PILL_SCCACHE: "0" } }, "PILL_SCCACHE=0"],
    ]) {
      got = sc(opts, what);
      assert.equal(got.r.stderr, "", what);
      assert.equal(got.wrapper, "unset", what);
      assert.equal(got.inc, "0", `${what}: incremental off as on any sandbox`);
      assert.equal(got.scLog, "", `${what}: sccache not run`);
    }
  });

  test(`boat-rust-env.sh (${name}): PILL_SCCACHE=1 with no bucket caches on the disk`, { skip }, () => {
    const got = sc({ sccache: "exit 0", env: { PILL_SCCACHE: "1" } }, "disk");
    assert.equal(got.wrapper, "sccache");
    assert.match(got.scDir, /\/\.cache\/sccache$/);
    assert.equal(got.prefix, "unset");
  });

  test(`boat-rust-env.sh (${name}): a server that will not start leaves sccache off, said once; one already up is up`, { skip }, () => {
    for (const env of [BUCKET, { PILL_SCCACHE: "1" }, { ...BUCKET, RUSTC_WRAPPER: "sccache" }]) {
      const got = sc({ sccache: "echo 'sccache: error: Server startup failed: storage check failed' >&2; exit 2", env }, JSON.stringify(env));
      assert.equal(got.wrapper, "unset");
      assert.equal(got.inc, "0");
      assert.equal(got.r.stderr.trim().split("\n").length, 1, got.r.stderr);
      assert.match(got.r.stderr, /^boat-rust-env: sccache's server would not start .*building without it/);
    }
    // A server already running (sourced a second time) is up.
    const again = sc({ sccache: "echo 'sccache: error: Server startup failed: Address in use' >&2; exit 2", env: BUCKET }, "already up");
    assert.equal(again.wrapper, "sccache");
    assert.equal(again.r.stderr, "");
    // A wrapper of the caller's own that is not sccache is left alone.
    assert.equal(sc({ sccache: "exit 2", env: { ...BUCKET, RUSTC_WRAPPER: "mine" } }, "own wrapper").wrapper, "mine");
  });

  test(`boat-rust-env.sh (${name}): a RUSTC_WRAPPER set beforehand other than sccache is the caller's, and sccache is not started`, { skip }, () => {
    for (const wrapper of ["mine", "/opt/bin/sccache"]) {
      let got = sc({ sccache: "exit 0", env: { ...BUCKET, RUSTC_WRAPPER: wrapper } }, `auto, ${wrapper}`);
      assert.equal(got.wrapper, wrapper);
      assert.equal(got.scLog, "", `${wrapper}: sccache not started`);
      assert.equal(got.r.stderr, "", `${wrapper}: nothing said under auto`);
      assert.equal(got.prefix, "unset", `${wrapper}: sccache not set up`);
      assert.equal(got.inc, "0");
      // Asked for with PILL_SCCACHE=1: still the caller's, said once.
      got = sc({ sccache: "exit 0", env: { PILL_SCCACHE: "1", RUSTC_WRAPPER: wrapper } }, `asked, ${wrapper}`);
      assert.equal(got.wrapper, wrapper);
      assert.equal(got.scLog, "");
      assert.equal(got.scDir, "unset");
      assert.equal(got.r.stderr, `boat-rust-env: RUSTC_WRAPPER is already set (${wrapper}); leaving sccache to it\n`);
    }
    // sccache itself, or empty, is taken as none: sccache runs as usual.
    for (const wrapper of ["sccache", ""]) {
      const got = sc({ sccache: "exit 0", env: { ...BUCKET, RUSTC_WRAPPER: wrapper } }, `wrapper '${wrapper}'`);
      assert.equal(got.wrapper, "sccache");
      assert.match(got.scLog, /^--start-server /);
      assert.equal(got.r.stderr, "");
    }
  });

  test(`boat-rust-env.sh (${name}): \`. boat-rust-env.sh && cmd\` runs cmd, sccache on, off or failing`, { skip }, () => {
    for (const [sccache, env] of [["exit 0", BUCKET], ["exit 2", BUCKET], [null, {}]]) {
      const run = mkdtempSync(join(dir, "and-"));
      const shims = join(run, "shims");
      mkdirSync(shims);
      if (sccache !== null) {
        writeFileSync(join(shims, "sccache"), `#!/bin/sh\n${sccache}\n`);
        chmodSync(join(shims, "sccache"), 0o755);
      }
      const r = spawnSync(shell, ["-c", '. "$1" && echo ran', "sh", ENV_SH], {
        encoding: "utf8",
        cwd: PILL_ROOT,
        env: { PATH: `${shims}:${process.env.PATH}`, HOME: run, PILL_BOAT_MEMINFO: join(run, "none"), PILL_BOAT_CGROUP_MEM_MAX: join(run, "none"), PILL_BOAT_SHM: join(run, "none"), PILL_BOAT_MOUNTS: join(run, "none"), ...env },
      });
      assert.equal(r.stdout, "ran\n", `${sccache}: ${r.stderr}`);
    }
  });
}

// --- offbox-verify.sh build ---

// offbox-verify.sh and boat-rust-env.sh in a tree of their own, run as `build`
// on a fake 15.6 GiB, 8 CPU box: cargo and npm are fakes, cargo logging the
// CARGO_BUILD_JOBS and arguments of each call.
function verifyBuild({ uname = "Linux", env: extra = {} } = {}) {
  const run = mkdtempSync(join(dir, "verify-"));
  const put = (rel, body, mode = 0o644) => {
    mkdirSync(dirname(join(run, rel)), { recursive: true });
    writeFileSync(join(run, rel), body);
    chmodSync(join(run, rel), mode);
  };
  put("pill/e2e/scripts/offbox-verify.sh", readFileSync(join(PILL_ROOT, "e2e/scripts/offbox-verify.sh")));
  put("pill/scripts/boat-rust-env.sh", readFileSync(ENV_SH));
  for (const f of ["target/release/pill-hub", "target/release/pill-sendblue", "target/release/examples/stand_in_node", "client/app/dist/index.html", "client/sync/dist/bench/scale.js"]) put(`pill/${f}`, "");
  put("meminfo", memTotal(15.6));
  put("shims/uname", `#!/bin/sh\necho ${uname}\n`, 0o755);
  put("shims/nproc", "#!/bin/sh\necho 8\n", 0o755);
  put("shims/npm", "#!/bin/sh\n", 0o755);
  put("shims/cargo", '#!/bin/sh\necho "jobs=${CARGO_BUILD_JOBS-unset} $*" >> "$HOME/cargo.log"\n', 0o755);
  const none = join(run, "none");
  const r = spawnSync(BASH, [join(run, "pill/e2e/scripts/offbox-verify.sh"), "build"], {
    encoding: "utf8",
    env: { PATH: `${join(run, "shims")}:${process.env.PATH}`, HOME: run, PILL_BOAT_MEMINFO: join(run, "meminfo"), PILL_BOAT_CGROUP_MEM_MAX: none, PILL_BOAT_SHM: none, PILL_BOAT_MOUNTS: none, ...extra },
  });
  assert.equal(r.status, 0, r.stderr);
  const builds = readFileSync(join(run, "cargo.log"), "utf8").split("\n").filter((l) => / build /.test(l));
  assert.equal(builds.length, 3, "every release build ran");
  assert.ok(builds.every((l) => / build --release /.test(l)), builds.join("\n"));
  return { out: r.stdout, jobs: [...new Set(builds.map((l) => l.split(" ")[0]))] };
}

test("offbox-verify.sh build holds cargo's jobs to the memory on Linux, a caller's own kept", { skip: !BASH && "bash is not installed" }, () => {
  const got = verifyBuild();
  assert.deepEqual(got.jobs, ["jobs=2"]);
  assert.match(got.out, /^offbox-verify build: CARGO_BUILD_JOBS=2$/m);
  assert.deepEqual(verifyBuild({ env: { CARGO_BUILD_JOBS: "" } }).jobs, ["jobs=2"], "empty is not set");
  assert.deepEqual(verifyBuild({ env: { CARGO_BUILD_JOBS: "6" } }).jobs, ["jobs=6"], "the caller's");
  // Sized for a check earlier in the same shell: a release build's own count, not that.
  assert.deepEqual(verifyBuild({ env: { PILL_CARGO_BUILD_MODE: "check", CARGO_BUILD_JOBS: "8", PILL_CARGO_BUILD_JOBS_AUTO: "8" } }).jobs, ["jobs=2"], "check's count is not a release's");
  // Not Linux: cargo's own default.
  assert.deepEqual(verifyBuild({ uname: "Darwin" }).jobs, ["jobs=unset"], "a Mac");
});
