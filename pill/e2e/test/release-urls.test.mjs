// pill/scripts/check-release-urls.sh: no release, install or workflow path
// links to the old GitHub repo, and a path it cannot read fails the check.
//
//   node --test pill/e2e/test/release-urls.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PILL_ROOT } from "../lib/install.mjs";

const SCRIPT = join(PILL_ROOT, "scripts/check-release-urls.sh");
// Split so this file does not name the old repo itself.
const OLD = ["pill", "-dev"].join("");

const check = (...paths) => {
  const r = spawnSync("bash", [SCRIPT, ...paths], { encoding: "utf8" });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};

const withFile = (text, fn) => {
  const dir = mkdtempSync(join(tmpdir(), "pill-release-urls-"));
  try {
    const file = join(dir, "f.txt");
    writeFileSync(file, text);
    return fn(file, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("the release paths name no stale repo", () => {
  const r = check();
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /check-release-urls: ok/);
});

test("every form of a link to the old repo is caught, with its file named", () => {
  const forms = [
    `https://github.com/${OLD}/pill/releases`,
    `https://github.com/${OLD}`,
    `https://github.com/${OLD}/`,
    `https://GitHub.com/${OLD.toUpperCase()}/Pill`,
    `git@github.com:${OLD}/pill.git`,
    `gh release download v1 --repo ${OLD}/pill`,
    `--signer-workflow ${OLD}/pill/.github/workflows/release.yml`,
  ];
  for (const line of forms) {
    withFile(`x ${line}\n`, (file) => {
      const r = check(file);
      assert.equal(r.code, 1, `missed: ${line}`);
      assert.ok(r.stderr.startsWith(`${file}:1:`), `no file name for a single file: ${r.stderr}`);
    });
  }
});

test("the new repo, the R2 bucket and the brand assets are not stale", () => {
  const text = [
    "https://github.com/pill-tech/pill/releases",
    `BUCKET: releases-${OLD}`,
    `assets/brand/${OLD}-lockup-on-dark.svg`,
    `https://github.com/${OLD}-brand/tokens`,
  ].join("\n");
  withFile(`${text}\n`, (file) => {
    const r = check(file);
    assert.equal(r.code, 0, r.stderr);
  });
});

test("a missing path fails the check instead of passing it", () => {
  withFile("clean\n", (file, dir) => {
    const r = check(file, join(dir, "no-such-file"));
    assert.equal(r.code, 2, r.stdout);
    assert.match(r.stderr, /no-such-file does not exist or cannot be read/);
  });
});

test("an unreadable file inside a folder fails the check instead of passing it", { skip: process.getuid?.() === 0 && "root reads every file" }, () => {
  withFile("clean\n", (file, dir) => {
    chmodSync(file, 0o000);
    try {
      const r = check(dir);
      assert.equal(r.code, 2, r.stdout);
      assert.match(r.stderr, /grep failed \(exit 2\)/);
    } finally {
      chmodSync(file, 0o644);
    }
  });
});
