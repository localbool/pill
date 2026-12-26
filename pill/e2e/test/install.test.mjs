// The install scripts' supply-chain checks (spec 19, 5.2): install.sh (and
// install.ps1 under pwsh, when there is one) against a file:// mirror of
// releases signed by the real pill-release with its test keys.
//
//   PILL_RELEASE_BIN=<pill-release> node --test pill/e2e/test/install.test.mjs
//
// pill-release defaults to pill/target/release/pill-release
// (`cargo build --release -p pill-release`). The real-pill cases install the
// `pill` crates/plugin builds: PILL_E2E_PILL_BIN, else this test builds
// pill/target/debug/pill with cargo, else they are skipped and say why.

import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CASES, INSTALL_PS1, INSTALL_SH, SH_CASES, checkBakedKeys, findPwsh, locatePillBin, locateReleaseBin, realPillCase, runCheckKeysScript, truncatedInstallRunsNothing } from "../lib/install.mjs";

const releaseBin = locateReleaseBin();
const noRelease = !releaseBin && "no pill-release: cargo build --release -p pill-release, or set PILL_RELEASE_BIN";
const pwsh = releaseBin ? findPwsh() : null;
const noPwsh = noRelease || (!pwsh && "pwsh is not installed: install.ps1's cases are skipped");

const work = () => mkdtempSync(join(tmpdir(), "pill-install-test-"));

// The real pill, built when cargo is here; a skip names what is missing.
const realPill = noRelease ? { why: noRelease } : locatePillBin(process.env, null, { build: true });
const noRealPill = realPill.why ?? false;
if (noRealPill) console.log(`# real pill cases skipped: ${noRealPill}`);

test("install.sh: the real pill, built from crates/plugin", { skip: noRealPill }, () => {
  const dir = work();
  try {
    realPillCase("sh", dir, releaseBin, realPill.bin);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("install.ps1: the real pill, built from crates/plugin", { skip: noRealPill || noPwsh }, () => {
  const dir = work();
  try {
    realPillCase("ps1", dir, releaseBin, realPill.bin);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("install.sh cut short anywhere runs nothing", () => {
  const dir = work();
  try {
    truncatedInstallRunsNothing(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const [name, run] of Object.entries(CASES)) {
  test(`install.sh: ${name}`, { skip: noRelease }, () => {
    const dir = work();
    try {
      run("sh", dir, releaseBin);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

for (const [name, run] of Object.entries(SH_CASES)) {
  test(`install.sh: ${name}`, { skip: noRelease }, () => {
    const dir = work();
    try {
      run(dir, releaseBin);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

for (const [name, run] of Object.entries(CASES)) {
  test(`install.ps1: ${name}`, { skip: noPwsh }, () => {
    const dir = work();
    try {
      run("ps1", dir, releaseBin);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("the keys baked into install.sh and install.ps1 are pill-release allowed-signers'", { skip: noRelease }, () => {
  const counts = checkBakedKeys(releaseBin);
  assert.deepEqual(Object.values(counts), [2, 2]);
  const r = runCheckKeysScript(releaseBin);
  assert.equal(r.code, 0, r.stderr);
});

test("check-install-keys.sh catches a key that is not the root's, and --write puts it back", { skip: noRelease }, () => {
  const dir = work();
  try {
    const copy = join(dir, "install.sh");
    copyFileSync(INSTALL_SH, copy);
    const text = readFileSync(copy, "utf8");
    writeFileSync(copy, text.replace(/(# BEGIN PILL RELEASE KEYS\n)/, '$1pill-release namespaces="pill-release" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n'));
    const bad = runCheckKeysScript(releaseBin, [copy]);
    assert.equal(bad.code, 1, bad.stdout);
    assert.match(bad.stderr, /does not bake the root's keys/);
    const fixed = runCheckKeysScript(releaseBin, ["--write", copy]);
    assert.equal(fixed.code, 0, fixed.stderr);
    assert.equal(readFileSync(copy, "utf8"), text);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("install.sh and install.ps1 have no way to swap the trust anchor", () => {
  for (const file of [INSTALL_SH, INSTALL_PS1]) {
    const text = readFileSync(file, "utf8");
    assert.doesNotMatch(text, /PILL_(ALLOWED_SIGNERS|KEYS|ROOT|SIGNERS|TRUST)/, `${file} reads a key override`);
    assert.doesNotMatch(text, /--insecure|-k\s|SkipCertificateCheck/, `${file} turns TLS checks off`);
    assert.doesNotMatch(text, /base64\s+-d|FromBase64String|eval\s/, `${file} hides code`);
    // What install.sh says at a UTF-8 terminal has one (wiki
    // design/headless-tui/setup), as its bytes; the source stays ASCII.
    assert.doesNotMatch(text, /·/, `${file} has a mid-dot`);
  }
  assert.match(readFileSync(INSTALL_SH, "utf8"), /^set -euo pipefail$/m);
  assert.match(readFileSync(INSTALL_SH, "utf8"), /^main\(\) \{$[\s\S]*^\}\n\nmain "\$@"\n$/m, "install.sh runs from main, called on its last line");
});
