// A machine's system, as Settings → Integrations reads it (`catalog.ts::osWord`), 1:1 with the hub's and the
// machine's own reading (`proto::os_kind_of`, `crates/proto/src/integrations_exec.rs`): a Linux machine that names its
// distribution (`Ubuntu 24.04`, `Debian 12`, `Pop!_OS`) is Linux, never refused as "needs a Mac or a Linux machine";
// a machine whose words name no system known for sure is never refused on a guess.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const C = await load("settings/integrations/catalog");
const HERE = dirname(fileURLToPath(import.meta.url));

const LINUX = [
  "Ubuntu 24.04", "Ubuntu 24.04.1 LTS", "Debian 12", "Debian GNU/Linux 12 (bookworm)", "Fedora 40", "Fedora Linux 40",
  "Red Hat 9.4", "Red Hat Enterprise Linux 9.4", "RHEL 9", "Alpine 3.20", "Alpine Linux v3.20", "Arch Linux", "Arch",
  "NixOS", "NixOS 24.05", "SUSE Linux Enterprise Server 15", "openSUSE Tumbleweed", "SLES 15", "CentOS Stream 9",
  "Rocky Linux 9.4", "Rocky 9", "AlmaLinux 9", "Alma 9", "Amazon Linux 2023", "Pop!_OS 22.04", "Linux", "linux",
  "  Linux 6.8  ", "Gentoo", "Manjaro", "Linux Mint 22", "Kali GNU/Linux Rolling", "Raspbian 12", "Void", "Wolfi",
];
const MAC = ["macOS 15.3", "macOS", "macos", "Darwin", "darwin", "Darwin 24.3.0", "Mac OS X 10.15", "OS X 10.11", "mac"];
const WINDOWS = ["Windows 11", "Windows", "windows", "Microsoft Windows Server 2022"];
const UNKNOWN = ["", "   ", undefined, "FreeBSD 14", "Haiku", "unknown", "Plan 9", "macintosh", "archive", "redhat"];

test("Linux distribution names read as Linux", () => {
  for (const os of LINUX) assert.equal(C.osWord(os), "Linux", JSON.stringify(os));
});

test("macOS and Darwin read as macOS, whole words only", () => {
  for (const os of MAC) assert.equal(C.osWord(os), "macOS", JSON.stringify(os));
});

test("Windows reads as Windows", () => {
  for (const os of WINDOWS) assert.equal(C.osWord(os), "Windows", JSON.stringify(os));
});

test("empty or unknown words name no system, never a raw guess", () => {
  for (const os of UNKNOWN) assert.equal(C.osWord(os), "", JSON.stringify(os));
});

test("osWord reads its own words back the same (a Machine's os is read again by eligible)", () => {
  for (const os of ["macOS", "Linux", "Windows", ""]) assert.equal(C.osWord(C.osWord(os)), C.osWord(os), os);
});

test("a Linux distribution machine can keep a Mac-or-Linux integration; an unknown one is not refused", () => {
  const entry = { os: ["macOS", "Linux"] };
  const m = (id, os) => ({ id, name: id, os: C.osWord(os), connected: true, hub: false, screen: true, sandboxes: false, cloud: false });
  const got = C.eligible(entry, [m("ubuntu", "Ubuntu 24.04"), m("fedora", "Fedora 40"), m("win", "Windows 11"), m("odd", "FreeBSD 14"), m("blank", "")]);
  assert.deepEqual(got.map((e) => [e.id, e.ok, e.why]), [
    ["ubuntu", true, ""],
    ["fedora", true, ""],
    ["win", false, "Not for Windows"],
    ["odd", true, ""],
    ["blank", true, ""],
  ]);
  assert.equal(C.firstHost(entry, [m("win", "Windows 11"), m("ubuntu", "Ubuntu 24.04")]), "ubuntu");
  assert.deepEqual(C.eligible({ os: ["macOS"] }, [m("deb", "Debian 12")]).map((e) => e.why), ["Needs a Mac"]);
});

test("the Linux words are the hub's own list, word for word", () => {
  const rust = readFileSync(resolve(HERE, "../../../crates/proto/src/integrations_exec.rs"), "utf8");
  const fn = rust.slice(rust.indexOf("pub fn os_kind_of"));
  const list = fn.match(/const LINUX: &\[&str\] = &\[([\s\S]*?)\];/);
  assert.ok(list, "proto::os_kind_of keeps its LINUX list");
  const words = [...list[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  const ts = readFileSync(resolve(HERE, "../src/settings/integrations/catalog.ts"), "utf8");
  const mine = ts.match(/const LINUX_WORDS[^=]*=\s*new Set\(\s*"([^"]+)"/);
  assert.ok(mine, "catalog.ts keeps LINUX_WORDS");
  assert.deepEqual(mine[1].split(" "), words);
});
