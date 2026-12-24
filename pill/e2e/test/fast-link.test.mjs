// pill/scripts/fast-link, the linker rustc calls on Linux: mold is added only
// when an ld.mold is on PATH and cc says it runs it, never for a release build
// (SOURCE_DATE_EPOCH) or with PILL_FAST_LINK=0, and rustc's arguments always
// reach cc untouched. A fake cc records what it was given; no compiler runs.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { PILL_ROOT } from "../lib/install.mjs";

const FAST_LINK = join(PILL_ROOT, "scripts/fast-link");
const dir = mkdtempSync(join(tmpdir(), "fast-link-"));
after(() => rmSync(dir, { recursive: true, force: true }));

// PATH holds only what fast-link needs (grep), plus ld.mold when a case asks
// for it, so a real mold on the machine running the test is never found.
const tools = join(dir, "tools");
mkdirSync(tools);
const grep = spawnSync("sh", ["-c", "command -v grep"], { encoding: "utf8" }).stdout.trim();
symlinkSync(grep, join(tools, "grep"));
const withMold = join(dir, "with-mold");
mkdirSync(withMold);
writeFileSync(join(withMold, "ld.mold"), "#!/bin/sh\nexit 0\n");
chmodSync(join(withMold, "ld.mold"), 0o755);
const onlyMold = join(dir, "only-mold");
mkdirSync(onlyMold);
writeFileSync(join(onlyMold, "mold"), "#!/bin/sh\nexit 0\n");
chmodSync(join(onlyMold, "mold"), 0o755);

// The fake cc answers the `-fuse-ld=mold -Wl,--version` question as a cc that
// runs mold would (or, with takesMold false, as one that refuses the flag),
// and records every other call's arguments one per line.
function fakeCc(name, { takesMold }) {
  const cc = join(dir, name);
  const log = `${cc}.log`;
  writeFileSync(
    cc,
    `#!/bin/sh
if [ "$1" = "-fuse-ld=mold" ] && [ "$2" = "-Wl,--version" ]; then
  ${takesMold ? 'echo "mold 2.30.0 (compatible with GNU ld)"; exit 0' : 'echo "unrecognized command-line option -fuse-ld=mold" >&2; exit 1'}
fi
for a in "$@"; do printf '%s\\n' "$a"; done > "${log}"
`,
  );
  chmodSync(cc, 0o755);
  return { cc, log };
}

function link({ path, env = {}, takesMold = true, args = ["-o", "out bin", "a.o", "-fuse-ld=lld"] }) {
  const { cc, log } = fakeCc(`cc-${Math.random().toString(36).slice(2)}`, { takesMold });
  const r = spawnSync(FAST_LINK, args, { encoding: "utf8", env: { PATH: path, PILL_LINK_CC: cc, ...env } });
  assert.equal(r.status, 0, r.stderr);
  return readFileSync(log, "utf8").split("\n").slice(0, -1);
}

const ARGS = ["-o", "out bin", "a.o", "-fuse-ld=lld"];

test("with ld.mold and a cc that runs it, mold is added after rustc's arguments", () => {
  assert.deepEqual(link({ path: `${withMold}:${tools}` }), [...ARGS, "-fuse-ld=mold"]);
});

test("a release build (SOURCE_DATE_EPOCH) links as rustc would", () => {
  assert.deepEqual(link({ path: `${withMold}:${tools}`, env: { SOURCE_DATE_EPOCH: "1800000000" } }), ARGS);
});

test("PILL_FAST_LINK=0 links as rustc would", () => {
  assert.deepEqual(link({ path: `${withMold}:${tools}`, env: { PILL_FAST_LINK: "0" } }), ARGS);
});

test("a mold binary without ld.mold is not used", () => {
  assert.deepEqual(link({ path: `${onlyMold}:${tools}` }), ARGS);
});

test("no mold at all links as rustc would", () => {
  assert.deepEqual(link({ path: tools }), ARGS);
});

test("a cc that refuses -fuse-ld=mold (GCC before 12.1) links as rustc would", () => {
  assert.deepEqual(link({ path: `${withMold}:${tools}`, takesMold: false }), ARGS);
});
