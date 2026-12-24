// `pill-build.json`'s stamp (vite.config.ts, `stampOf`): a checkout says what it was built from itself; with no
// repository (a Boat sandbox, sent the tree without `.git`), PILL_BUILD_COMMIT and PILL_BUILD_DIRTY say it, and only
// when well-formed. A checkout's git always wins over them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stampOf } from "../vite.config.ts";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER = "fedcba9876543210fedcba9876543210fedcba98";

/** No repository: git answers nothing. */
const none = () => null;
/** A checkout at `head`, with `changed` as `git status --porcelain` says. */
const checkout = (head, changed = "") => (...args) => (args[0] === "rev-parse" ? head : args[0] === "status" ? changed : null);

/** stampOf, with what it warned. */
function stamp(git, env) {
  const warned = [];
  return { ...stampOf(git, env, (why) => warned.push(why)), warned };
}

test("no repository: a well-formed PILL_BUILD_COMMIT and PILL_BUILD_DIRTY are the stamp", () => {
  assert.deepEqual(stamp(none, { PILL_BUILD_COMMIT: SHA, PILL_BUILD_DIRTY: "false" }), { commit: SHA, dirty: false, warned: [] });
  assert.deepEqual(stamp(none, { PILL_BUILD_COMMIT: SHA, PILL_BUILD_DIRTY: "true" }), { commit: SHA, dirty: true, warned: [] });
  // As a shell's `$(...)` or a CI field may carry it.
  assert.deepEqual(stamp(none, { PILL_BUILD_COMMIT: ` ${SHA}\n`, PILL_BUILD_DIRTY: "false\n" }), { commit: SHA, dirty: false, warned: [] });
});

test("no repository and nothing said: no commit, no word on changes, and nothing warned", () => {
  assert.deepEqual(stamp(none, {}), { commit: null, dirty: null, warned: [] });
  assert.deepEqual(stamp(none, { PILL_BUILD_COMMIT: "", PILL_BUILD_DIRTY: "false" }), { commit: null, dirty: null, warned: [] });
});

test("no repository: a PILL_BUILD_COMMIT that is not a full commit is not taken, whatever PILL_BUILD_DIRTY says", () => {
  for (const bad of ["HEAD", "main", "0123456", SHA.toUpperCase(), `${SHA}0`, SHA.slice(1), `${SHA.slice(0, 39)}g`, `${SHA}\nfedcba`, `${SHA} ${OTHER}`]) {
    const got = stamp(none, { PILL_BUILD_COMMIT: bad, PILL_BUILD_DIRTY: "false" });
    assert.deepEqual({ commit: got.commit, dirty: got.dirty }, { commit: null, dirty: null }, JSON.stringify(bad));
    assert.match(got.warned.join("\n"), /PILL_BUILD_COMMIT ignored: not a full commit/, JSON.stringify(bad));
  }
});

test("no repository: a commit with no clear PILL_BUILD_DIRTY says nothing of its changes", () => {
  for (const bad of [undefined, "", "0", "1", "yes", "False", "clean", "true false"]) {
    const got = stamp(none, { PILL_BUILD_COMMIT: SHA, PILL_BUILD_DIRTY: bad });
    assert.deepEqual({ commit: got.commit, dirty: got.dirty }, { commit: SHA, dirty: null }, JSON.stringify(bad));
    assert.match(got.warned.join("\n"), /PILL_BUILD_DIRTY is not true or false/, JSON.stringify(bad));
  }
});

test("a checkout says it itself: PILL_BUILD_COMMIT and PILL_BUILD_DIRTY never override its git", () => {
  assert.deepEqual(stamp(checkout(SHA), {}), { commit: SHA, dirty: false, warned: [] });
  assert.deepEqual(stamp(checkout(SHA, " M pill/client/app/src/main.tsx"), {}), { commit: SHA, dirty: true, warned: [] });
  // Told another commit, and clean, while this checkout has changes: git's answer, and a warning.
  const told = stamp(checkout(SHA, "?? pill/docs/new.md"), { PILL_BUILD_COMMIT: OTHER, PILL_BUILD_DIRTY: "false" });
  assert.deepEqual({ commit: told.commit, dirty: told.dirty }, { commit: SHA, dirty: true });
  assert.match(told.warned.join("\n"), new RegExp(`PILL_BUILD_COMMIT \\(${OTHER}\\) ignored: this checkout is at ${SHA}`));
  // The same commit said again: nothing to warn of, and still git's word on changes.
  assert.deepEqual(stamp(checkout(SHA, " M pill/client/x"), { PILL_BUILD_COMMIT: SHA, PILL_BUILD_DIRTY: "false" }), { commit: SHA, dirty: true, warned: [] });
  // git can say the commit but not the changes: no word on them, never the environment's.
  const blind = (...args) => (args[0] === "rev-parse" ? SHA : null);
  assert.deepEqual(stamp(blind, { PILL_BUILD_DIRTY: "false" }), { commit: SHA, dirty: null, warned: [] });
});

test("with real git: a repository's own HEAD and changes win; a tree with no .git takes the environment's", () => {
  const root = mkdtempSync(join(tmpdir(), "pill-stamp-"));
  try {
    // Never the repository the test itself runs in: git looks no higher than `root`.
    const env = { ...process.env, GIT_CEILING_DIRECTORIES: root };
    const at = (dir) => (...args) => {
      try {
        return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env }).trim();
      } catch {
        return null;
      }
    };
    const repo = join(root, "repo");
    const app = join(repo, "pill", "client", "app");
    mkdirSync(app, { recursive: true });
    writeFileSync(join(app, "a.txt"), "one\n");
    const g = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8", env }).trim();
    g("init", "-q", "-b", "main");
    g("add", "-A");
    g("commit", "-q", "-m", "one");
    const head = g("rev-parse", "HEAD");
    const said = { PILL_BUILD_COMMIT: OTHER, PILL_BUILD_DIRTY: "false" };
    assert.deepEqual(stampOf(at(app), said), { commit: head, dirty: false });
    writeFileSync(join(app, "a.txt"), "two\n");
    assert.deepEqual(stampOf(at(app), said), { commit: head, dirty: true });

    // The same tree sent on without .git, as Boat receives it.
    const sent = join(root, "sent", "pill", "client", "app");
    mkdirSync(sent, { recursive: true });
    writeFileSync(join(sent, "a.txt"), "two\n");
    assert.equal(at(sent)("rev-parse", "HEAD"), null, "no repository here");
    assert.deepEqual(stampOf(at(sent), { PILL_BUILD_COMMIT: head, PILL_BUILD_DIRTY: "false" }), { commit: head, dirty: false });
    assert.deepEqual(stampOf(at(sent), {}), { commit: null, dirty: null });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
