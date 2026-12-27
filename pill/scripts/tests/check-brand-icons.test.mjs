// Tests of the brand icon gate (pill/scripts/check-brand-icons.mjs): this checkout passes it, and it fails closed, over
// a checkout of stand-in tools: each check's failure is the gate's, a tool that is missing, dies or says nothing is no
// pass, and nothing but --root and --json is taken, so no caller can leave a check out.
//
//   node --test pill/scripts/tests/check-brand-icons.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const GATE = join(REPO, "pill/scripts/check-brand-icons.mjs");
const ICONS = "assets/brand/icon-system/tools";
/** Each check's own files, in the gate's order, with the arguments a stand-in must be given. */
const TOOLS = [
  [`${ICONS}/check-icons.mjs`, ""],
  [`${ICONS}/build.mjs`, "--check"],
  [`${ICONS}/audit-icons.mjs`, "--check-coverage"],
  [`${ICONS}/icon-tools.test.mjs`, null],
  ["pill/mobile/scripts/gen-widget-assets.mjs", "--check"],
  ["pill/mobile/scripts/gen-share-assets.mjs", "--check"],
  ["pill/client/app/tools/gen-integrations-roster.mjs", "--check"],
  ["pill/scripts/audit-integrations.mjs", "--offline --require-icons"],
];
const GLYPH_TEST = "pill/mobile/scripts/sprite-glyph.test.mjs";
const PASSING_TEST = 'import { test } from "node:test";\ntest("holds", () => {});\n';
const FAILING_TEST = 'import { test } from "node:test";\ntest("breaks", () => { throw new Error("the glyph moved"); });\n';

const gateWith = (env, ...args) => {
  const r = spawnSync(process.execPath, [GATE, ...args], { encoding: "utf8", cwd: tmpdir(), env: { ...process.env, ...env }, maxBuffer: 2 ** 26 });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const gate = (...args) => gateWith({}, ...args);

/** A checkout of stand-ins that all pass, each refusing arguments other than its own; `over` replaces files (null: gone). */
function checkout(t, over = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pill-brand-icons-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = { [GLYPH_TEST]: PASSING_TEST };
  for (const [file, args] of TOOLS) {
    files[file] = args === null ? PASSING_TEST : `if (process.argv.slice(2).join(" ") !== ${JSON.stringify(args)}) throw new Error("given " + process.argv.slice(2));\nconsole.log("holds");\n`;
  }
  for (const [file, text] of Object.entries({ ...files, ...over })) {
    if (text === null) continue;
    mkdirSync(join(root, dirname(file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}
const receipt = (path) => JSON.parse(readFileSync(path, "utf8"));

test("this checkout passes, and the receipt says each of the eight checks did", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pill-brand-icons-receipt-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const json = join(dir, "receipt.json");
  const summary = join(dir, "summary.md");
  const r = gateWith({ GITHUB_STEP_SUMMARY: summary }, "--json", json);
  assert.equal(r.code, 0, r.err);
  assert.ok(!existsSync(summary), "the integrations audit's table of every integration stays out of a job's summary");
  assert.match(r.out, /^brand icons: all 8 checks pass$/m);
  const said = receipt(json);
  assert.deepEqual(Object.keys(said), ["ok", "checks"]);
  assert.equal(said.ok, true);
  assert.equal(said.checks.length, 8);
  assert.equal(new Set(said.checks.map((c) => c.name)).size, 8);
  for (const c of said.checks) {
    assert.deepEqual(Object.keys(c), ["name", "ok", "exit_code", "duration_ms", "fix"]);
    assert.deepEqual([c.ok, c.exit_code], [true, 0], c.name);
    assert.ok(Number.isInteger(c.duration_ms) && c.duration_ms >= 0, c.name);
    assert.ok(c.fix.length > 0, c.name);
  }
});

test("this checkout passes with the temporary folder reached through a symlink, as macOS's always is", (t) => {
  // The icon tools' tests copy those tools there and run them: by a path not their own, they would do nothing.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pill-brand-icons-tmp-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "real"));
  symlinkSync(join(dir, "real"), join(dir, "link"));
  const r = gateWith({ TMPDIR: join(dir, "link") });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^brand icons: all 8 checks pass$/m);
  // No such folder: nothing could be checked, and it says so.
  const none = gateWith({ TMPDIR: join(dir, "gone") });
  assert.equal(none.code, 2, none.err);
  assert.match(none.err, /no temporary folder/);
});

test("--root checks that checkout, by its own tools and with each one's own arguments", (t) => {
  const root = checkout(t);
  const r = gate("--root", root);
  assert.equal(r.code, 0, r.err);
});

test("each check's failure is the gate's: exit 1, its output, its repair, and the rest still run", (t) => {
  for (const [i, [file, args]] of TOOLS.entries()) {
    const root = checkout(t, { [file]: args === null ? FAILING_TEST : 'console.log("i-new is drawn by hand");\nprocess.exit(3);\n' });
    const json = join(root, "receipt.json");
    const r = gate("--root", root, "--json", json);
    assert.equal(r.code, 1, `${file}: ${r.err}`);
    assert.doesNotMatch(r.out, /pass/, file);
    const said = receipt(json);
    assert.equal(said.ok, false, file);
    assert.deepEqual(said.checks.map((c) => c.ok), TOOLS.map((_, j) => j !== i), file);
    assert.equal(said.checks[i].exit_code, args === null ? 1 : 3, file);
    assert.match(r.err, args === null ? /the glyph moved/ : /i-new is drawn by hand/, file);
    const summary = r.err.slice(r.err.indexOf("brand icons: 1 of 8 checks failed"));
    assert.ok(summary.includes(said.checks[i].name) && summary.includes(said.checks[i].fix), `${file}: ${summary}`);
  }
  const glyphs = gate("--root", checkout(t, { [GLYPH_TEST]: FAILING_TEST }));
  assert.equal(glyphs.code, 1, "either of the two test files");
});

test("a check that could not run is never a pass: a missing tool, one that dies, one that says nothing", (t) => {
  for (const file of [...TOOLS.map(([f]) => f), GLYPH_TEST]) {
    const root = checkout(t, { [file]: null });
    const json = join(root, "receipt.json");
    const r = gate("--root", root, "--json", json);
    assert.equal(r.code, 2, `${file}: ${r.err}`);
    assert.ok(r.err.includes(`not in ${root}: ${file}`), r.err);
    const said = receipt(json);
    assert.equal(said.ok, false);
    assert.deepEqual(said.checks.filter((c) => !c.ok).map((c) => c.exit_code), [null], file);
  }
  const [masters] = TOOLS[0];
  const died = gate("--root", checkout(t, { [masters]: 'console.log("holds");\nprocess.kill(process.pid, "SIGKILL");\nsetInterval(() => {}, 1000);\n' }));
  assert.equal(died.code, 2, died.err);
  const silent = gate("--root", checkout(t, { [masters]: "" }));
  assert.equal(silent.code, 1, silent.err);
  assert.match(silent.err, /exited 0 without saying it checked anything/);
  // A violation is said as one, whatever else could not run.
  assert.equal(gate("--root", checkout(t, { [masters]: null, [TOOLS[1][0]]: "process.exit(1);" })).code, 1);
  assert.equal(gate("--root", checkout(t, Object.fromEntries([...TOOLS.map(([f]) => [f, null]), [GLYPH_TEST, null]]))).code, 2, "an empty checkout");
});

test("a checkout reached through a symlink is checked, not passed over", (t) => {
  // As the real tools are: run by a path that is not theirs, they are taken for an import, do nothing and exit 0.
  const asMain = 'import { resolve } from "node:path";\nimport { fileURLToPath } from "node:url";\nif (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) { console.log("off"); process.exit(1); }\n';
  const root = checkout(t, { [TOOLS[0][0]]: asMain });
  const link = `${root}-link`;
  symlinkSync(root, link);
  t.after(() => rmSync(link));
  const r = gate("--root", link);
  assert.equal(r.code, 1);
  assert.match(r.err, /masters keep the style's rules .*: exit 1/);
});

test("only --root and --json are taken: no flag leaves a check out", (t) => {
  for (const args of [["--no-tests"], ["--skip", "x"], ["--root"], ["--json"], ["--root", "--json"], ["--root", join(tmpdir(), "no-such-checkout")], ["x"]]) {
    const r = gate(...args);
    assert.equal(r.code, 2, args.join(" "));
    assert.match(r.err, /usage: /);
  }
  const root = checkout(t);
  assert.equal(gate("--root", root, "--json", join(root, "no/such/folder.json")).code, 2, "a receipt that cannot be written");
});

test("a receipt left by an earlier run does not outlive one that is refused", (t) => {
  const root = checkout(t, { [TOOLS[0][0]]: "process.exit(1);" });
  const json = join(root, "receipt.json");
  writeFileSync(json, '{"ok":true}');
  assert.equal(gate("--root", root, "--json", json).code, 1);
  assert.equal(receipt(json).ok, false);
  assert.ok(existsSync(json));
});
