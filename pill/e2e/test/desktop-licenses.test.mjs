// pill/desktop/tauri*.conf.json: the desktop app ships pill.dev's licence and
// notices (LICENSE, NOTICE, THIRD_PARTY_NOTICES.md) and those of what it
// bundles (libkrun, pill-vm-net) on every platform, and every file a bundle
// names either exists in the repository or is one the release workflow
// stages before `cargo tauri build` (binaries/, cua/, lib/, resources/), so
// the build never stops on a missing resource.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { PILL_ROOT } from "../lib/install.mjs";

const DESKTOP = join(PILL_ROOT, "desktop");
const REPO = resolve(PILL_ROOT, "..");
const conf = (name) => JSON.parse(readFileSync(join(DESKTOP, name), "utf8"));

// What .github/workflows/release.yml (and placeholders.sh for checks) puts in
// pill/desktop before bundling; lib/ is copied whole from build-release.sh's
// bin/<arch>/lib/ (libkrun's build.sh, and pill-vm-net's notices beside them).
const STAGED_LIB = new Set(["libkrun.so.1", "libkrun.1.dylib", "LICENSE-libkrun", "NOTICE-libkrun", "LICENSES-pill-vm-net.txt"]);
const STAGED_DIRS = ["binaries/", "cua/", "resources/"];

// Every bundled file of a platform config: [destination, source].
function bundled(c) {
  const out = [];
  const b = c.bundle ?? {};
  for (const [src, dest] of Object.entries(b.resources ?? {})) out.push([dest, src]);
  for (const [dest, src] of Object.entries(b.macOS?.files ?? {})) out.push([dest, src]);
  for (const kind of ["deb", "rpm", "appimage"]) for (const [dest, src] of Object.entries(b.linux?.[kind]?.files ?? {})) out.push([`${kind}:${dest}`, src]);
  return out;
}

test("every file a desktop bundle names exists or is staged by the release workflow", () => {
  for (const name of ["tauri.conf.json", "tauri.macos.conf.json", "tauri.linux.conf.json"]) {
    for (const [dest, src] of bundled(conf(name))) {
      if (src.startsWith("lib/")) {
        assert.ok(STAGED_LIB.has(src.slice(4)), `${name}: ${dest} comes from ${src}, which the release workflow does not stage in lib/`);
      } else if (STAGED_DIRS.some((d) => src.startsWith(d))) {
        continue;
      } else {
        assert.ok(existsSync(join(DESKTOP, src)), `${name}: ${dest} comes from ${src}, which is not in the repository`);
      }
    }
  }
});

test("the macOS app and each Linux package carry the licences and notices", () => {
  const want = {
    LICENSE: "../../LICENSE",
    NOTICE: "../../NOTICE",
    "THIRD_PARTY_NOTICES.md": "../../THIRD_PARTY_NOTICES.md",
    "LICENSE-libkrun": "lib/LICENSE-libkrun",
    "NOTICE-libkrun": "lib/NOTICE-libkrun",
    "LICENSES-pill-vm-net.txt": "lib/LICENSES-pill-vm-net.txt",
  };
  const mac = conf("tauri.macos.conf.json").bundle.macOS.files;
  const linux = conf("tauri.linux.conf.json").bundle.linux;
  for (const [file, src] of Object.entries(want)) {
    assert.equal(mac[`Resources/${file}`], src, `Pill.app has no Contents/Resources/${file}`);
    for (const kind of ["deb", "rpm", "appimage"]) assert.equal(linux[kind].files[`/usr/share/doc/pill/${file}`], src, `the .${kind} has no /usr/share/doc/pill/${file}`);
  }
  // The libkrun and pill-vm-net notices reach lib/ only through build-release.sh.
  assert.match(readFileSync(join(PILL_ROOT, "scripts/build-release.sh"), "utf8"), /cp "\$out\/bin\/\$a\/LICENSES-pill-vm-net\.txt" "\$out\/bin\/\$a\/lib\/LICENSES-pill-vm-net\.txt"/);
});

test("THIRD_PARTY_NOTICES.md holds the licence texts of the C code and fonts compiled in", () => {
  const notices = readFileSync(join(REPO, "THIRD_PARTY_NOTICES.md"), "utf8");
  for (const [what, re] of [
    ["libgit2's linking exception", /LINKING EXCEPTION/],
    ["the GPL-2.0 (libgit2)", /GNU GENERAL PUBLIC LICENSE\s+Version 2, June 1991/],
    ["the LGPL-2.1 (LibXDiff)", /GNU LESSER GENERAL PUBLIC LICENSE\s+Version 2\.1, February 1999/],
    ["the OpenLDAP Public License 2.8 (LMDB)", /The OpenLDAP Public License\s+Version 2\.8, 17 August 2003/],
    ["the SIL Open Font License 1.1 (Inter)", /SIL OPEN FONT LICENSE Version 1\.1 - 26 February 2007/],
  ]) assert.match(notices, re, `THIRD_PARTY_NOTICES.md has no ${what}`);
});
