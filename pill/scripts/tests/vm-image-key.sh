#!/usr/bin/env bash
# Tests that the guest image's content key (pill/scripts/vm-image-release.sh
# key) covers every file its guest agent is compiled from: a release whose key
# is unchanged ships the image it has, so a source missing from the key would
# ship an agent built from an older one. Offline, with no build:
#   - the crates pill-vm-guest is made of, followed through every Cargo.toml's
#     path dependencies, are the ones the key names, each with its manifest,
#     its src/ and its build script when it has one;
#   - every file those sources include (include_str! and its kin, #[path]) is
#     in the key, but for what a #[cfg(test)] module includes;
#   - a change to each of them changes the key, and one to pill-proto's tests,
#     its fixtures or another workspace's lock does not.
#
#   bash pill/scripts/tests/vm-image-key.sh
#   bash pill/scripts/tests/vm-image-key.sh --dep-info <target-dir>
#       and holds the key to what rustc says it read: the .d files of a real
#       `cargo build -p pill-vm-guest` whose target folder this is.
# Needs python3 3.11 or later (tomllib).
set -uo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
repo="$(cd "$here/../.." && pwd)"
tool="$here/vm-image-release.sh"
target=""
case "${1:-}" in
  '') ;;
  --dep-info) target="${2:?--dep-info <target-dir>}" ;;
  *) echo "usage: vm-image-key.sh [--dep-info <target-dir>]" >&2; exit 2 ;;
esac
tmp="$(mktemp -d "${TMPDIR:-/tmp}/pill-vm-image-key-test.XXXXXX")" || exit 1
[ -n "$tmp" ] || exit 1
trap 'rm -rf "$tmp"' EXIT
failed=0 passed=0
ok() { passed=$((passed + 1)); echo "ok   $1"; }
bad() { failed=$((failed + 1)); echo "FAIL $1" >&2; }
exits() { # <name> <code> <command...>
  local name="$1" want="$2" got=0; shift 2
  "$@" >"$tmp/out" 2>"$tmp/err" || got=$?
  if [ "$got" = "$want" ]; then ok "$name"; else bad "$name: exit $got, not $want ($(tail -n 5 "$tmp/err" | tr '\n' ' '))"; fi
}

bash "$tool" key-paths >"$tmp/paths" || { echo "vm-image-release.sh key-paths failed" >&2; exit 1; }
cat >"$tmp/closure.py" <<'PY'
# closure.py <repo> <key-paths file>: fails, naming the file, when the guest
# agent is made of anything the key leaves out.
import os, re, sys, tomllib
repo, paths = os.path.realpath(sys.argv[1]), open(sys.argv[2], encoding="utf-8").read().split()
def rel(path):
    return os.path.relpath(path, repo)
def covered(path):
    return any(rel(path) == p or rel(path).startswith(p + "/") for p in paths)
missing = []
def need(path, why):
    if not covered(path):
        missing.append(f"{rel(path)} ({why})")

# The crates, by path, from the agent's own manifest: dev-dependencies aside,
# which cargo build never compiles.
crates, todo = [], [os.path.join(repo, "pill/crates/node/vm/guest")]
while todo:
    crate = os.path.normpath(todo.pop())
    if crate in crates:
        continue
    crates.append(crate)
    manifest = tomllib.load(open(os.path.join(crate, "Cargo.toml"), "rb"))
    need(os.path.join(crate, "Cargo.toml"), "a manifest")
    need(os.path.join(crate, "src"), "a crate's sources")
    package = manifest["package"]
    script = package.get("build", "build.rs" if os.path.exists(os.path.join(crate, "build.rs")) else False)
    if script:
        need(os.path.join(crate, script if isinstance(script, str) else "build.rs"), "a build script")
    for table in [manifest, *manifest.get("target", {}).values()]:
        for kind in ("dependencies", "build-dependencies"):
            for name, dep in table.get(kind, {}).items():
                if not isinstance(dep, dict):
                    continue
                assert not (dep.get("workspace") and name.startswith("pill-")), f"{rel(crate)}: {name} by workspace: follow it here"
                if "path" in dep:
                    todo.append(os.path.join(crate, dep["path"]))
assert len(crates) >= 3, crates

# What the sources take from elsewhere as they compile.
tests = re.compile(r"^#\[cfg\(test\)\]\n(?:#\[[^\n]*\]\n)*(?:pub(?:\([a-z]+\))? )?mod \w+ \{\n.*?^\}", re.M | re.S)
takes = re.compile(r'\b(?:include_str|include_bytes|include)!\s*\(\s*(?:"([^"]*)"|([^")]*))|#\[path\s*=\s*"([^"]*)"\]')
seen = 0
for crate in crates:
    for folder, _, names in os.walk(os.path.join(crate, "src")):
        for name in sorted(names):
            if not name.endswith(".rs"):
                continue
            path = os.path.join(folder, name)
            text = tests.sub("", open(path, encoding="utf-8").read())
            for literal, other, module in takes.findall(text):
                assert literal or module, f"{rel(path)}: an include this test cannot read: {other!r}"
                seen += 1
                need(os.path.normpath(os.path.join(folder, literal or module)), f"included by {rel(path)}")
if missing:
    sys.exit("not in the key: " + ", ".join(missing))
print(" ".join(sorted(rel(c) for c in crates)), f"includes={seen}")
PY
exits "every crate and every file the guest agent is compiled from is in the key" 0 python3 -I "$tmp/closure.py" "$repo" "$tmp/paths"
if [ "$(cat "$tmp/out")" = "pill/crates/node/vm/guest pill/crates/node/vm/wire pill/crates/proto includes=2" ]; then
  ok "  ... its three crates, and the two files they include"
else
  bad "  ... its three crates, and the two files they include: $(cat "$tmp/out")"
fi
# The check sees each of them gone.
while IFS= read -r p; do
  case "$p" in pill/crates/node/vm/guest | pill/crates/node/vm/wire | pill/crates/proto/* | pill/providers/*) ;; *) continue ;; esac
  grep -vxF -- "$p" "$tmp/paths" >"$tmp/less"
  exits "  ... a key without $p is caught" 1 python3 -I "$tmp/closure.py" "$repo" "$tmp/less"
  if grep -qF -- "$p" "$tmp/err"; then ok "  ... named"; else bad "  ... named: $(cat "$tmp/err")"; fi
done <"$tmp/paths"

# And each path is really read: a tree holding what the key covers, and what
# it leaves out on purpose, changed one file at a time.
tree="$tmp/tree"
mkdir -p "$tree"
# shellcheck disable=SC2046 # one path a word
(cd "$repo" && tar --exclude=target --exclude='vm/image/out' -cf - $(cat "$tmp/paths") pill/crates/proto pill/Cargo.lock) | tar -xf - -C "$tree"
key() { bash "$tool" key "$tree" x86_64; }
k0="$(key)"
if [[ "$k0" =~ ^[0-9a-f]{16}$ ]] && [ "$k0" = "$(bash "$tool" key "$repo" x86_64)" ]; then ok "the copy has the checkout's key"; else bad "the copy has the checkout's key: $k0"; fi
moves() { # <yes|no> <file>: whether a change to it changes the key
  local file="$tree/$2" now said=no
  [ -f "$file" ] || { bad "$2 is there"; return; }
  cp -p "$file" "$tmp/held"
  printf '\n' >>"$file"
  now="$(key)"
  cp -p "$tmp/held" "$file"
  [ "$now" = "$k0" ] || said=yes
  if [ "$said" = "$1" ]; then ok "  ... changed by $2: $1"; else bad "  ... changed by $2: $said, not $1"; fi
}
for f in pill/crates/proto/src/lib.rs pill/crates/proto/src/vm.rs pill/crates/proto/src/wire.rs pill/crates/proto/src/usage.rs pill/crates/proto/src/card_blocks_cases.json \
  pill/crates/proto/src/transcript/summary.rs pill/crates/proto/Cargo.toml pill/providers/prices.json pill/Cargo.toml \
  pill/crates/node/vm/guest/src/main.rs pill/crates/node/vm/wire/src/lib.rs pill/crates/node/Cargo.toml pill/crates/node/Cargo.lock rust-toolchain.toml; do
  moves yes "$f"
done
for f in pill/crates/proto/tests/connection_backend.rs pill/crates/proto/fixtures/reach-parity.json pill/Cargo.lock; do moves no "$f"; done

if [ -n "$target" ]; then
  # rustc's own word: each crate's .d names every file it read, by a path from
  # where cargo ran or an absolute one. cargo's registry is not the tree's.
  exits "every file of this repository rustc read is in the key" 0 python3 -I - "$repo" "$tmp/paths" "$target" <<'PY'
import glob, os, re, sys
repo, paths, target = os.path.realpath(sys.argv[1]), open(sys.argv[2], encoding="utf-8").read().split(), sys.argv[3]
read, crates = set(), set()
# rustc's own, where cargo keeps them: <profile>/deps/ or, in newer cargos,
# <profile>/build/<crate>/<hash>/out/.
found = [d for at in ("**/deps/*.d", "**/build/*/*/out/*.d") for d in glob.glob(os.path.join(target, at), recursive=True)]
assert found, f"no .d file in {target}"
for d in found:
    crate = re.sub(r"(-[0-9a-f]{16})?\.d$", "", os.path.basename(d))
    for line in open(d, encoding="utf-8"):
        m = re.match(r"(\S.*?):(?: |$)", line)
        if not m or line.startswith("#"):
            continue
        for f in re.split(r"(?<!\\) ", line[m.end():].strip()):
            f = f.replace("\\ ", " ")
            for base in ("", repo, os.path.join(repo, "pill"), os.path.join(repo, "pill/crates/node")):
                full = os.path.realpath(os.path.join(base, f)) if base or os.path.isabs(f) else ""
                if f and full.startswith(repo + "/") and os.path.isfile(full) and not full.startswith(os.path.realpath(target) + "/"):
                    read.add(os.path.relpath(full, repo))
                    crates.add(crate)
                    break
assert {"pill_proto", "pill_vm_wire", "pill_vm_guest"} <= crates, f"not the guest agent's build in {target}: {sorted(crates)}"
out = sorted(f for f in read if not any(f == p or f.startswith(p + "/") for p in paths))
print(f"{len(read)} files of this repository read, by {sorted(crates)}")
for f in ("pill/crates/proto/src/vm.rs", "pill/providers/prices.json", "pill/crates/node/vm/guest/src/main.rs"):
    assert f in read, f"{f} is not in the .d files"
print("outside pill/crates/proto/src, vm/guest and vm/wire:", [f for f in sorted(read) if not f.startswith(("pill/crates/proto/src/", "pill/crates/node/vm/guest/", "pill/crates/node/vm/wire/"))])
whole = {os.path.relpath(os.path.join(d, n), repo) for d, _, ns in os.walk(os.path.join(repo, "pill/crates/proto/src")) for n in ns if n.endswith(".rs")}
print("pill-proto sources rustc did not read:", sorted(whole - read))
sys.exit("not in the key: " + ", ".join(out) if out else 0)
PY
  cat "$tmp/out"
fi

echo "vm-image-key: $passed passed, $failed failed"
[ "$failed" = 0 ]
