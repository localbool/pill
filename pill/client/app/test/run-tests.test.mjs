// tools/run-tests.mjs runs every test file in exactly one of its three passes, the ones that read the clock and the
// browser ones a file at a time, and names what failed; tools/built-dist.mjs takes dist/ as built only while the sources, the version and dist/ itself
// are those the last whole build left, so `test:built` never tests an old build.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { MOST, inTime } from "./in-time.mjs";
import { INPUTS, begin, end, stale } from "../tools/built-dist.mjs";
import { classify } from "../tools/list-unit-tests.mjs";
import { LONG, passes, readsClock, unitConcurrency } from "../tools/run-tests.mjs";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RUNNER = join(APP, "tools/run-tests.mjs");
const GiB = 1024 ** 3;
const scratch = mkdtempSync(join(tmpdir(), "pill-run-tests-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

test("the passes together run every test file once; those that read the clock, and the browser's, one at a time", () => {
  const picked = classify();
  const all = passes(undefined, picked, 4);
  assert.deepEqual(all.map((p) => [p.name, p.concurrency]), [["unit", 4], ["unit (timed)", 1], ["browser", 1]]);
  const ran = all.flatMap((p) => p.files).sort();
  assert.deepEqual(ran, readdirSync(join(APP, "test")).filter((f) => f.endsWith(".test.mjs")).map((f) => `test/${f}`).sort());
  assert.deepEqual(passes("unit", picked, 4), all.slice(0, 2));
  assert.deepEqual(passes("browser", picked, 4), all.slice(2));
  assert.deepEqual(all[0].files.slice(0, LONG.length), LONG, "the longest first, every one still a unit file");
  // Budgets of 5 to 2000 ms, some of which failed with other files beside them.
  for (const f of ["list-unit-tests", "model-picker-cutover", "docs-parity", "sidebar-pages-charts"]) assert.ok(all[1].files.includes(`test/${f}.test.mjs`), f);
});

test("a test reads the clock by its code, never by a comment or a string", () => {
  for (const src of ["const t = performance.now();", "assert.ok(Date.now() - t < 50);", "process.hrtime.bigint()", "const c = process.cpuUsage();", "`${Date.now()}`", "inTime(2000, run);"]) assert.ok(readsClock(src), src);
  for (const src of ["// performance.now()", 'const s = "Date.now()";', "new Date(0)", "clock.now()", "/Date.now/.test(s)"]) assert.ok(!readsClock(src), src);
});

test("inTime: the fastest of three goes, the limit stretched only as far as the machine is slow, never past MOST", () => {
  // Each go, and the yardstick after one past the limit, takes what the list says next.
  const goes = (...takes) => {
    let now = 0;
    let ran = 0;
    const take = () => void (now += takes.shift());
    const check = () => inTime(100, () => (ran++, take()), "the walk", { clock: () => now, stick: take });
    return { check, ran: () => ran };
  };
  const quick = goes(99);
  quick.check();
  assert.equal(quick.ran(), 1);
  const paused = goes(150, 250, 99);
  paused.check();
  assert.equal(paused.ran(), 2, "one go held up is not the walk's");
  goes(190, 500).check();
  assert.throws(goes(210, 500, 210, 500, 210, 500).check, /the walk took 210 ms \(the machine 2\.0x slow\), .*the limit is 100 ms/);
  assert.throws(goes(101, 10, 101, 10, 101, 10).check, /1\.0x slow/, "a fast machine never shortens it, nor passes a slow walk");
  assert.throws(goes(...Array(3).fill([100 * MOST, 1e6]).flat()).check, /4\.0x slow/);
  assert.throws(() => inTime(100, () => assert.fail("wrong answer")), /wrong answer/);
});

test("inTime: a walk that reads its input again for each piece fails for real", () => {
  const text = "[[ ".repeat(50_000);
  const quadratic = () => {
    let n = 0;
    for (let i = 0; i < text.length; i += 3) for (let j = i; j < text.length; j += 3) n += text.charCodeAt(j);
    return n;
  };
  assert.throws(() => inTime(100, quadratic), /the limit is 100 ms/);
});

test("unit files at once: held to the CPUs and the memory, at least one; PILL_APP_UNIT_CONCURRENCY is taken as asked", () => {
  const at = (cpus, gib, env = {}) => unitConcurrency({ cpus, memory: gib * GiB, env });
  assert.equal(at(1, 8), 1);
  assert.equal(at(8, 15.6), 4);
  assert.equal(at(16, 31.3), 8);
  assert.equal(at(16, 3.5), 3, "a small container on a big machine");
  assert.equal(at(16, 0.5), 1);
  assert.equal(at(2, 1, { PILL_APP_UNIT_CONCURRENCY: "6" }), 6);
  for (const bad of ["0", "-1", "two", "1.5"]) assert.throws(() => at(8, 16, { PILL_APP_UNIT_CONCURRENCY: bad }), /whole number/);
});

test("its reporter names each test that failed itself, with its file", () => {
  const file = join(scratch, "some.test.mjs");
  writeFileSync(file, 'import { describe, test } from "node:test";\ntest("fine", () => {});\ntest("known", { todo: true }, () => { throw new Error("no"); });\ndescribe("outer", () => { test("broken", () => { throw new Error("no"); }); });\n');
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ["--test", `--test-reporter=${RUNNER}`, file], { encoding: "utf8", env });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /^\S*some\.test\.mjs: broken\n$/);
});

test("an argument it does not know runs nothing", () => {
  const r = spawnSync(process.execPath, [RUNNER, "units"], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage/);
});

/** An app folder with the inputs a build reads, as `stale` sees it: `build()` stands in for `npm run build`. */
function appFixture() {
  const root = mkdtempSync(join(scratch, "tree-"));
  const app = join(root, "client/app");
  const put = (rel, text) => {
    mkdirSync(dirname(join(app, rel)), { recursive: true });
    writeFileSync(join(app, rel), text);
  };
  put("src/main.tsx", "one");
  put("package.json", "{}");
  put("../sync/src/index.ts", "sync");
  put("../../docs/spec.md", "doc");
  const build = (during = () => {}) => {
    begin(app, {});
    put("dist/index.html", "<html>");
    put("dist/assets/main.js", "built");
    during();
    return end(app, {});
  };
  return { app, put, build };
}

test("dist/ counts as built only for the sources, version and files of the last whole build", () => {
  const { app, put, build } = appFixture();
  assert.match(stale(app, {}), /no dist/);
  put("dist/index.html", "<html>");
  assert.match(stale(app, {}), /no finished build/, "a dist/ nobody vouches for");
  assert.equal(build(), true);
  assert.equal(stale(app, {}), null);

  for (const [rel, was] of [["src/main.tsx", "one"], ["../sync/src/index.ts", "sync"], ["../../docs/spec.md", "doc"], ["package.json", "{}"]]) {
    put(rel, "two");
    // As a sync that keeps modification times would leave it.
    utimesSync(join(app, rel), new Date(0), new Date(0));
    assert.match(stale(app, {}), /sources changed/, rel);
    put(rel, was);
    assert.equal(stale(app, {}), null, `${rel} put back`);
  }
  put("src/new.ts", "");
  assert.match(stale(app, {}), /sources changed/, "a file added");
  rmSync(join(app, "src/new.ts"));
  assert.equal(stale(app, {}), null);
  assert.match(stale(app, { PILL_APP_VERSION: "9.9.9" }), /sources changed/, "built as another version");

  put("dist/assets/main.js", "another build's");
  assert.match(stale(app, {}), /not what the last build left/);
  assert.equal(build(), true);
  begin(app, {});
  assert.match(stale(app, {}), /no finished build/, "a build that never ended");
});

test("a source changed while it built is not vouched for", () => {
  const { app, put, build } = appFixture();
  assert.equal(build(() => put("src/main.tsx", "two")), false);
  assert.match(stale(app, {}), /no finished build/);
});

test("the npm scripts are wired to them, and every input named is there", () => {
  const { scripts } = JSON.parse(readFileSync(join(APP, "package.json"), "utf8"));
  assert.match(scripts.prebuild, /gen-integrations-roster\.mjs --prebuild && node tools\/built-dist\.mjs --begin$/, "keyed after the roster is written");
  assert.equal(scripts.postbuild, "node tools/built-dist.mjs --end");
  assert.equal(scripts.test, "npm run build && node tools/run-tests.mjs");
  assert.equal(scripts["test:built"], "node tools/built-dist.mjs && node tools/run-tests.mjs");
  const there = new Set([...readdirSync(APP), ...readdirSync(join(APP, "tools")).map((f) => `tools/${f}`)]);
  for (const input of INPUTS.filter((i) => !i.startsWith("node_modules"))) {
    if (input.startsWith("..")) assert.ok(readdirSync(resolve(APP, input, "..")).includes(input.split("/").at(-1)), input);
    else assert.ok(there.has(input), input);
  }
});
