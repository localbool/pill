#!/usr/bin/env bash
# Tests of how the guest image's packages and their published sources are
# pinned (pill/crates/node/vm/image): debian.py working out a lock, reading
# one and refusing what is not the pinned file, gpl-sources.sh --plan, what
# build.sh makes in place of the packages' install scripts, the sources it
# writes into rootfs-source.json, and that all of it is in the image's
# content key. Offline, on made-up indexes; runs under macOS's /bin/bash 3.2
# too. Needs python3 and openssl.
#
#   bash pill/scripts/tests/vm-image-sources.sh
#   bash pill/scripts/tests/vm-image-sources.sh --live <arch> [<lock>]
#
# --live also reads Debian's index of sources at debian.lock's snapshot
# (network), with the lock given or packages.lock.<arch>, and checks that it
# is the pinned one and has every source of every locked package.
set -uo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
image="$(cd "$here/../crates/node/vm/image" && pwd)"
gpl="$image/gpl-sources.sh"
debian="$image/debian.py"
# Fails closed before the trap is set: a failed mktemp would leave tmp empty,
# and every "$tmp/..." path below would be one under /.
tmp="$(mktemp -d "${TMPDIR:-/tmp}/pill-vm-image-sources-test.XXXXXX")" || exit 1
[ -n "$tmp" ] || exit 1
trap 'rm -rf "$tmp"' EXIT
failed=0 passed=0

ok() { passed=$((passed + 1)); echo "ok   $1"; }
bad() { failed=$((failed + 1)); echo "FAIL $1" >&2; }
check() { # <name> <command...>: passes when the command succeeds
  local name="$1"; shift
  if "$@" >"$tmp/out" 2>"$tmp/err"; then ok "$name"; else bad "$name: $(cat "$tmp/err" "$tmp/out")"; fi
}
exits() { # <name> <code> <command...>: passes when the command exits with code
  local name="$1" want="$2"; shift 2
  "$@" >"$tmp/out" 2>"$tmp/err"
  local got=$?
  if [ "$got" = "$want" ]; then ok "$name"; else bad "$name: exit $got, not $want ($(cat "$tmp/err"))"; fi
}
says() { # <name> <text>: passes when the last command's stderr holds text
  if grep -qF -- "$2" "$tmp/err"; then ok "$1"; else bad "$1: stderr lacks '$2' ($(cat "$tmp/err"))"; fi
}
same() { # <name> <want-file> <got-file>
  if cmp -s "$2" "$3"; then ok "$1"; else bad "$1: $(diff "$2" "$3" | head -20)"; fi
}

S1="$(python3 -I -c 'import hashlib; print(hashlib.sha256(b"one").hexdigest())')"
S2="$(printf '%064d' 2)"

# ------------------------------------------------------------------ syntax
for f in "$image/build.sh" "$gpl" "$here/vm-image-release.sh"; do check "bash -n $(basename "$f")" bash -n "$f"; done
check "sh -n init" sh -n "$image/init"
check "debian.py compiles" python3 -I -B -c 'import sys; compile(open(sys.argv[1], encoding="utf-8").read(), "debian.py", "exec")' "$debian"

# --------------------------------------------------------------- arguments
exits "--arch is checked" 2 bash "$gpl" --arch riscv64 --plan --out "$tmp/x"
exits "--plan needs --out" 2 bash "$gpl" --arch x86_64 --plan
exits "a build needs --version" 2 bash "$gpl" --arch x86_64 --out "$tmp/x"
exits "a missing lock stops" 1 bash "$gpl" --arch x86_64 --plan --lock "$tmp/nope" --out "$tmp/x"

# ---------------------------------------------------------------- the plan
cat > "$tmp/lock" <<EOF
libc6=2.41-12+deb13u6 $S1 pool/updates/main/g/glibc/libc6_2.41-12+deb13u6_amd64.deb glibc=2.41-12+deb13u6
libc-bin=2.41-12+deb13u6 $S1 pool/updates/main/g/glibc/libc-bin_2.41-12+deb13u6_amd64.deb glibc=2.41-12+deb13u6
git=1:2.47.3-0+deb13u1 $S1 pool/main/g/git/git_2.47.3-0+deb13u1_amd64.deb git=1:2.47.3-0+deb13u1
ripgrep=14.1.1-1+b4 $S2 pool/main/r/rust-ripgrep/ripgrep_14.1.1-1+b4_amd64.deb rust-ripgrep=14.1.1-1 +rustc=1.85.0+dfsg3-1
EOF
check "plans a good lock" bash "$gpl" --arch x86_64 --plan --lock "$tmp/lock" --out "$tmp/plan"
cat > "$tmp/want.sources" <<'EOF'
git=1:2.47.3-0+deb13u1: git=1:2.47.3-0+deb13u1
glibc=2.41-12+deb13u6: libc-bin=2.41-12+deb13u6 libc6=2.41-12+deb13u6
rust-ripgrep=14.1.1-1: ripgrep=14.1.1-1+b4
rustc=1.85.0+dfsg3-1: ripgrep=14.1.1-1+b4
EOF
same "SOURCES.txt: each source once, its own version, what was built from it and what holds parts of it" "$tmp/want.sources" "$tmp/plan/SOURCES.txt"
check "origins.json is JSON with every source" python3 -I -c '
import json, sys
rows = json.load(open(sys.argv[1]))
assert [r["source"] for r in rows] == ["git", "glibc", "rust-ripgrep", "rustc"], rows
assert rows[0] == {"source": "git", "version": "1:2.47.3-0+deb13u1", "page": "https://snapshot.debian.org/package/git/1:2.47.3-0+deb13u1/"}, rows[0]
' "$tmp/plan/origins.json"
check "plans it again" bash "$gpl" --arch x86_64 --plan --lock "$tmp/lock" --out "$tmp/plan2"
same "the plan is the same twice" "$tmp/plan/origins.json" "$tmp/plan2/origins.json"

# ----------------------------------------- a lock that is not one is refused
badlock() { # <name> <text it says> <line>
  { cat "$tmp/lock"; printf '%s\n' "$3"; } > "$tmp/badlock"
  exits "$1" 1 bash "$gpl" --arch x86_64 --plan --lock "$tmp/badlock" --out "$tmp/badout"
  says "$1: said" "$2"
}
badlock "a package locked twice" "git is locked twice" "git=1.0-1 $S1 pool/main/g/git/git_1.0-1_amd64.deb git=1.0-1"
badlock "no sum" "not a locked package: jq=1.7-1 pool/" "jq=1.7-1 pool/main/j/jq/jq_1.7-1_amd64.deb jq=1.7-1"
badlock "no source" "not a locked package" "jq=1.7-1 $S1 pool/main/j/jq/jq_1.7-1_amd64.deb"
badlock "a path out of the pool" "not a locked package" "jq=1.7-1 $S1 pool/../../etc/passwd jq=1.7-1"
badlock "another host's file" "not a locked package" "jq=1.7-1 $S1 https://example.com/jq.deb jq=1.7-1"
badlock "a name that is a path" "not a locked package" "../jq=1.7-1 $S1 pool/main/j/jq/jq_1.7-1_amd64.deb jq=1.7-1"
badlock "a source that is a path" "not a locked package" "jq=1.7-1 $S1 pool/main/j/jq/jq_1.7-1_amd64.deb ../jq=1.7-1"
badlock "an Alpine lock's line" "not a locked package" "busybox=1.38.0-r13"
: > "$tmp/empty"
exits "an empty lock" 1 bash "$gpl" --arch x86_64 --plan --lock "$tmp/empty" --out "$tmp/badout"

# ------------------------------------------- the sources of a lock, an index
mkdir -p "$tmp/index"
source_record() { # <package> <version> <directory> <file>...
  printf 'Package: %s\nVersion: %s\nDirectory: %s\nFiles:\n 00 1 ignored\nChecksums-Sha256:\n' "$1" "$2" "$3"
  shift 3
  local file
  for file in "$@"; do printf ' %s 1 %s\n' "$S1" "$file"; done
  printf 'Section: x\n\n'
}
{ source_record git 1:2.47.3-0+deb13u1 pool/main/g/git git_2.47.3.orig.tar.xz git_2.47.3-0+deb13u1.debian.tar.xz git_2.47.3-0+deb13u1.dsc
  source_record git 1:2.30-1 pool/main/g/git git_2.30-1.dsc git_2.30.orig.tar.xz
  source_record rust-ripgrep 14.1.1-1 pool/main/r/rust-ripgrep rust-ripgrep_14.1.1-1.dsc rust-ripgrep_14.1.1.orig.tar.gz
  source_record rustc 1.85.0+dfsg3-1 pool/main/r/rustc rustc_1.85.0+dfsg3-1.dsc rustc_1.85.0+dfsg3.orig.tar.xz
} > "$tmp/index/Sources.main"
source_record glibc 2.41-12+deb13u6 pool/updates/main/g/glibc glibc_2.41-12+deb13u6.dsc glibc_2.41.orig.tar.xz > "$tmp/index/Sources.security"
listed() { python3 -I -B "$debian" sources --lock "$tmp/lock" --config "$image/debian.lock" --index "$1" --list; }
check "every source of a lock is found" listed "$tmp/index"
cp "$tmp/out" "$tmp/listed"
check "every file of each, by its sum, at the locked version only" python3 -I -c '
import sys
rows = [line.split() for line in open(sys.argv[1])]
assert len(rows) == 9 and all(r[1] == sys.argv[2] for r in rows), rows
assert ["git_1%3a2.47.3-0+deb13u1/git_2.47.3.orig.tar.xz", sys.argv[2], "pool/main/g/git/git_2.47.3.orig.tar.xz"] in rows, rows
assert not any("2.30" in r[0] for r in rows), rows
' "$tmp/listed" "$S1"
badindex() { # <name> <text it says>: with $tmp/bad as the index
  exits "$1" 1 listed "$tmp/bad"
  says "$1: said" "$2"
}
fresh() { rm -rf "$tmp/bad"; cp -r "$tmp/index" "$tmp/bad"; }
fresh; : > "$tmp/bad/Sources.security"
badindex "a source not in the index stops it" "glibc 2.41-12+deb13u6 (of libc-bin=2.41-12+deb13u6 libc6=2.41-12+deb13u6)"
fresh; source_record glibc 2.41-12+deb13u6 pool/main/g/glibc glibc_2.41-12+deb13u6.dsc other.tar.xz >> "$tmp/bad/Sources.main"
badindex "two archives with different files for one source stop it" "the archives have different sources"
fresh; source_record glibc 2.41-12+deb13u6 pool/updates/main/g/glibc glibc_2.41.orig.tar.xz > "$tmp/bad/Sources.security"
badindex "a source with no .dsc stops it" "names no whole source"
fresh; source_record glibc 2.41-12+deb13u6 pool/updates/main/g/glibc a.dsc ../../../etc/passwd > "$tmp/bad/Sources.security"
badindex "a file that is a path stops it" "not understood"
fresh; source_record glibc 2.41-12+deb13u6 ../../etc a.dsc a.tar.xz > "$tmp/bad/Sources.security"
badindex "a source outside the pool stops it" "not in the pool"

# ------------------------------------- versions, what is needed, and fetching
cat > "$tmp/unit.py" <<'PY'
import importlib.util
import io
import os
import sys

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("debian", sys.argv[1])
d = importlib.util.module_from_spec(spec)
spec.loader.exec_module(d)
d.time.sleep = lambda _: None
tmp, one = sys.argv[3], sys.argv[4]


def stops(f, *says):
    try:
        f()
    except SystemExit as err:
        assert all(s in str(err) for s in says), err
    else:
        raise AssertionError(f"went on; wanted {says}")


def versions():
    # deb-version(7)'s order, each older than the next.
    for a, b in (("1.0~rc1-1", "1.0-1"), ("1.0-1", "1.0-1+b1"), ("1.0-1+b9", "1.0-1+b10"), ("2.41-12+deb13u5", "2.41-12+deb13u6"),
                 ("9.9-1", "1:0.1-1"), ("1.69~deb13u1", "1.69"), ("1.0", "1.0a"), ("1.0a", "1.0+x"), ("0.09", "0.10"), ("1-1", "1-2")):
        assert d.compare(a, b) == -1 and d.compare(b, a) == 1 and d.compare(a, a) == 0, (a, b)


def needed():
    def p(name, version="1-1", **more):
        return dict({"Package": name, "Version": version}, **{k.replace("_", "-"): v for k, v in more.items()})
    records = [
        p("base", Essential="yes", Pre_Depends="awk"), p("gawk", Provides="awk"), p("mawk", Provides="awk"),
        p("tool", Depends="lib (>= 1-2), helper:any | other, setup | setup-2.0, gone | alt"), p("lib"), p("lib", "1-2"),
        p("helper"), p("other"), p("setup"), p("alt", Provides="virtual (= 3)"), p("extra", Depends="virtual (>= 2)"), p("unused"),
        p("broken", Depends="lib (>> 1-2)"), p("nothing", Depends="virtual (>= 4)"),
    ]
    got = d.resolve(records, ["tool", "gawk"], {"setup"})
    assert sorted(got) == ["alt", "base", "gawk", "helper", "lib", "tool"], sorted(got)
    assert got["lib"]["Version"] == "1-2", "the newer of the two archives'"
    assert sorted(d.resolve(records, ["extra", "gawk"], set())) == ["alt", "base", "extra", "gawk"]
    stops(lambda: d.resolve(records, ["broken"], set()), "broken needs lib (>> 1-2)")
    stops(lambda: d.resolve(records, ["nothing"], set()), "nothing needs virtual (>= 4)")
    stops(lambda: d.resolve(records, ["absent"], set()), "no package absent")


def fetched():
    def at(name, body):
        with open(os.path.join(tmp, name), "w", encoding="utf-8") as f:
            f.write(body)
        return "file://" + os.path.join(tmp, name)
    good, other, gone, to = at("u-one", "one"), at("u-two", "two"), "file://" + tmp + "/u-none", os.path.join(tmp, "u-out")
    d.download([gone, other, good], to, one)
    with open(to, encoding="utf-8") as f:
        assert f.read() == "one", "a mirror with another file is passed over"
    os.remove(to)
    stops(lambda: d.download([other, gone], to, one), "u-out could not be fetched", "not the pinned " + one)
    assert not os.path.exists(to) and not os.path.exists(to + ".part"), "nothing of it is left"


def places():
    git = "pool/main/g/git/git_1+b_amd64.deb"
    assert d.urls_of(git, "T") == ["https://deb.debian.org/debian/" + git, "https://snapshot.debian.org/archive/debian/T/" + git]
    a = "pool/updates/main/a.deb"
    assert d.urls_of(a, "T") == ["https://security.debian.org/debian-security/" + a, "https://snapshot.debian.org/archive/debian-security/T/" + a]


def sources_of():
    assert d.source_of({"Package": "a", "Version": "1-1+b2", "Source": "b (1-1)"}) == ("b", "1-1")
    assert d.source_of({"Package": "a", "Version": "1-1"}) == ("a", "1-1")
    assert d.built_using({"Package": "a", "Built-Using": "rustc (= 1.85-1), nix (= 2)"}) == [("nix", "2"), ("rustc", "1.85-1")]
    stops(lambda: d.built_using({"Package": "a", "Built-Using": "rustc"}), "Built-Using is not understood")
    stops(lambda: d.source_of({"Package": "a", "Version": "1-1", "Source": "b 1-1"}), "a: its Source is not understood: b 1-1")


def signed():
    # gpgv's status lines, as it writes them for each kind of signature.
    d.KEYRING = sys.argv[1]
    good, valid = "GOODSIG 0E98404D386FA1D9 Debian", "VALIDSIG 1F89983E0081FDE018F3CC9673A4F27B8DD47936 2026-11-21"
    unknown = "ERRSIG 762F67A0B2C39DE4 1 8 00 1 9\n[GNUPG:] NO_PUBKEY 762F67A0B2C39DE4"

    def says(*lines):
        out = "".join(f"[GNUPG:] {line}\n" for line in ("NEWSIG",) + lines)
        d.subprocess.run = lambda *_, **__: type("Ran", (), {"stdout": out, "stderr": "gpgv said so"})
        d.signed_by_debian("Release", "Release.gpg")
    says(good, valid)
    says(good, valid, unknown)
    says(unknown, good, valid)
    for lines in ((), (unknown,), (valid,), (good,), ("BADSIG 0E98404D386FA1D9 Debian",)):
        stops(lambda lines=lines: says(*lines), "is not signed by Debian", "gpgv said so")
    for bad in ("BADSIG", "EXPSIG", "EXPKEYSIG", "REVKEYSIG"):
        stops(lambda bad=bad: says(f"{bad} 0E98404D386FA1D9 Debian", valid), "is not signed by Debian")
        stops(lambda bad=bad: says(good, valid, f"{bad} 0E98404D386FA1D9 Debian", valid), "is not signed by Debian")


def suites():
    config = {"DEBIAN_SNAPSHOT": "T", "DEBIAN_SUITE": "trixie", "DEBIAN_RELEASE_SHA256_main": one, "DEBIAN_RELEASE_SHA256_security": one}

    def archive(new, **codenames):
        """Both Release files as codenames has them, pinned or newly signed."""
        def body(url):
            name = "security" if "/debian-security/" in url else "main"
            code = codenames[name]
            return (f"Origin: Debian\nSuite: stable\n" + (f"Codename: {code}\n" if code else "") + f"SHA256:\n {one} 3 main/source/Sources.xz\n").encode()

        def pinned(urls, path, _):
            with open(path, "wb") as f:
                f.write(body(urls[0]))
        d.download, d._open, d.signed_by_debian = pinned, lambda url: io.BytesIO(body(url)), lambda *_: None
        return d.Archive(config, tmp, new=new)
    for new in (False, True):
        got = archive(new, main="trixie", security="trixie-security")
        assert got.sums[("security", "main/source/Sources.xz")][0] == one, got.sums
        stops(lambda new=new: archive(new, main="bookworm", security="trixie-security"), "is of bookworm, not trixie")
        stops(lambda new=new: archive(new, main="trixie", security="trixie"), "is of trixie, not trixie-security")
        stops(lambda new=new: archive(new, main=None, security="trixie-security"), "is of None, not trixie")


{"versions": versions, "needed": needed, "fetched": fetched, "places": places, "sources_of": sources_of, "signed": signed, "suites": suites}[sys.argv[2]]()
PY
unit() { check "$1" python3 -I -B "$tmp/unit.py" "$debian" "$2" "$tmp" "$S1"; }
unit "versions are in Debian's order" versions
unit "what is needed: essential, provided, either-or, the newer archive's; what cannot be stops it" needed
unit "a file that is not the pinned one is never used" fetched
unit "Debian's mirror first, then the snapshot, each archive its own" places
unit "a package's source, and those it holds parts of" sources_of
unit "a new snapshot: one good signature, and none bad, expired or by a revoked key" signed
unit "a Release of another suite is refused, signed or not" suites

# --------------------------------------------------------- the committed locks
for a in x86_64 aarch64; do
  check "packages.lock.$a plans" bash "$gpl" --arch "$a" --plan --out "$tmp/real-$a"
  cut -d= -f1 "$image/packages.lock.$a" > "$tmp/names-$a"
  deb=amd64; [ "$a" = x86_64 ] || deb=arm64
  if awk '{print $3}' "$image/packages.lock.$a" | grep -qvE "_($deb|all)\.deb$"; then bad "packages.lock.$a is $deb's alone"; else ok "packages.lock.$a is $deb's alone"; fi
done
same "both architectures lock the same packages" "$tmp/names-x86_64" "$tmp/names-aarch64"
# shellcheck disable=SC2016 # expanded by the bash it runs in
check "everything debian.lock asks for is locked, what it omits is not, and sh reads it" bash -euc '. "$1"
  for p in $DEBIAN_PACKAGES; do grep -qx "$p" "$2" || { echo "$p is not locked" >&2; exit 1; }; done
  for p in $DEBIAN_OMIT; do if grep -qx "$p" "$2"; then echo "$p is locked" >&2; exit 1; fi; done
  for v in "$DEBIAN_RELEASE_SHA256_main" "$DEBIAN_RELEASE_SHA256_security" "$NODE_SHA256_x86_64" "$NODE_SHA256_aarch64" "$NODE_SOURCE_SHA256"; do
    [ "${#v}" = 64 ] || { echo "not a sum: $v" >&2; exit 1; }
  done
  [ "${NODE_VERSION%%.*}" -ge 24 ]' _ "$image/debian.lock" "$tmp/names-x86_64"

# ----------------------------------- in place of the packages' install scripts
# build.sh's set_up, on a small root, chown left out (it needs root).
sed -n '/^set_up() {/,/^}/p' "$image/build.sh" > "$tmp/set_up.sh"
r="$tmp/root"
own_umask="$(umask)"
umask 022 # as the packages unpack
mkdir -p "$r/etc/ssl/certs" "$r/usr/share/base-passwd" "$r/usr/share/libc-bin" "$r/usr/share/ca-certificates/mozilla" "$r/usr/bin" "$r/usr/sbin" "$r/var/run" "$r/var/lock"
printf 'root:*:0:0:root:/root:/bin/bash\nnobody:*:65534:65534:nobody:/nonexistent:/usr/sbin/nologin\n' > "$r/usr/share/base-passwd/passwd.master"
printf 'root:*:0:\nshadow:*:42:\nnogroup:*:65534:\n' > "$r/usr/share/base-passwd/group.master"
echo "hosts: files dns" > "$r/usr/share/libc-bin/nsswitch.conf"
for n in B A; do
  openssl req -x509 -newkey rsa:2048 -nodes -keyout "$tmp/key" -subj "/CN=Test $n" -out "$r/usr/share/ca-certificates/mozilla/$n.crt" >/dev/null 2>&1
done
umask "$own_umask"
# On a machine whose umask keeps everything to its owner.
# shellcheck disable=SC2016 # expanded by the bash it runs in
check "set_up runs" env LC_ALL=C bash -euo pipefail -c 'umask 077; chown() { :; }; . "$1"; set_up "$2"' _ "$tmp/set_up.sh" "$r"
wrong="$(cd "$r" && { find . -type d ! -perm 0755; find . -type f ! -perm 0644 ! -path ./etc/shadow; find ./etc/shadow ! -perm 0640; })"
if [ -z "$wrong" ]; then ok "whatever the machine's umask, all but shadow is there for every user to read"; else bad "whatever the machine's umask, all but shadow is there for every user to read: $wrong"; fi
if awk '/^umask 022$/ { u = NR } /^mkdir |mktemp|[$]sudo / && !first { first = NR } END { exit !(u && u < first) }' "$image/build.sh"; then
  ok "build.sh sets its umask before it makes anything"
else bad "build.sh sets its umask before it makes anything"; fi
if grep -qx 'nobody:x:65534:' "$r/etc/group" && grep -qx 'nogroup:x:65534:' "$r/etc/group"; then
  ok "a group called nobody (agy_acp_server stops without it), beside nogroup"
else bad "a group called nobody (agy_acp_server stops without it), beside nogroup"; fi
if grep -qv '^[^:]*:x:' "$r/etc/passwd" || grep -qv '^[^:]*:[*]:' "$r/etc/shadow"; then bad "no user has a password"; else ok "no user has a password"; fi
hash="$(openssl x509 -in "$r/usr/share/ca-certificates/mozilla/A.crt" -noout -subject_hash)"
if [ "$(grep -c 'BEGIN CERT' "$r/etc/ssl/certs/ca-certificates.crt")" = 2 ] && [ "$(readlink "$r/etc/ssl/certs/$hash.0")" = /usr/share/ca-certificates/mozilla/A.crt ]; then
  ok "every authority in the one file, and by its name's hash"
else bad "every authority in the one file, and by its name's hash"; fi
if [ "$(readlink "$r/usr/bin/awk")" = gawk ] && [ "$(readlink "$r/usr/bin/which")" = which.debianutils ]; then ok "awk and which are there"; else bad "awk and which are there"; fi
if [ "$(readlink "$r/usr/bin/nslookup")" = busybox ] && grep -q 'nslookup example.com' "$here/../crates/node/src/vm/check.rs"; then ok "nslookup is there, for the node's check of a VM"; else bad "nslookup is there, for the node's check of a VM"; fi
# This machine's own /etc/profile.d is not the guest's: a folder with none.
sed "s#/etc/profile.d/#$r/etc/profile.d/#" "$r/etc/profile" > "$tmp/profile"
# shellcheck disable=SC2016 # expanded by the sh it runs in
got="$(env -i PATH=/opt/pill/harness/x/bin:/usr/bin /bin/sh -euc '. "$1"; echo "$PATH"' _ "$tmp/profile")"
if [ "$got" = /opt/pill/harness/x/bin:/usr/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/sbin:/bin ]; then
  ok "a login shell keeps the harness's folders, first"
else bad "a login shell keeps the harness's folders, first: $got"; fi

# ------------------------------------- rootfs-source.json from build.sh
# The block of build.sh that writes it, run on the plan above.
sed -n '/^# Where every package.s source is: Debian/,/> "\$out\/rootfs-source.json"/p' "$image/build.sh" > "$tmp/block.sh"
if grep -q 'rootfs-source.json' "$tmp/block.sh"; then ok "build.sh has the rootfs-source.json block"; else bad "build.sh has the rootfs-source.json block"; fi
mkdir -p "$tmp/rs/plan" "$tmp/rs/out"
cp "$tmp/plan/origins.json" "$tmp/rs/plan/"
echo 13.8 > "$r/etc/debian_version"
# shellcheck disable=SC2016 # expanded by the bash it runs in
check "the block runs" env work="$tmp/rs" out="$tmp/rs/out" lock="$tmp/lock" root="$r" want=ab12 bash -euc '. "$1"; . "$2"' _ "$image/debian.lock" "$tmp/block.sh"
check "rootfs-source.json is JSON naming the snapshot, every package by its sum, and its source" python3 -I -c '
import json, sys
doc = json.load(open(sys.argv[1]))
assert doc["name"] == "debian-rootfs" and doc["debian"] == "13.8", doc
assert doc["snapshot"].startswith("https://snapshot.debian.org/archive/debian/2"), doc["snapshot"]
assert doc["node"]["sha256"] == "ab12" and doc["node"]["source"].endswith(doc["node"]["version"] + ".tar.xz"), doc["node"]
assert doc["origins"] == json.load(open(sys.argv[2])), doc["origins"]
assert {"name": "git", "version": "1:2.47.3-0+deb13u1", "sha256": sys.argv[3]} in doc["packages"] and len(doc["packages"]) == 4, doc["packages"]
assert doc["added"], doc
' "$tmp/rs/out/rootfs-source.json" "$tmp/plan/origins.json" "$S1"

# ----------------------------------------------------- the image's content key
# On a copy with no Git: a release builds the image again when any of what
# the root is made from changed, and takes the kernel it has.
repo="$tmp/repo"
at="$repo/pill/crates/node/vm/image"
mkdir -p "$at/kernel" "$repo/pill/crates/node/vm/guest" "$repo/pill/crates/node/vm/wire"
files="debian.lock packages.lock.x86_64 packages.lock.aarch64 debian.py build.sh gpl-sources.sh init"
for f in $files kernel/kernel.lock; do cp "$image/$f" "$at/$f"; done
key() { bash "$here/vm-image-release.sh" "$1" "$repo" x86_64; }
k0="$(key key)" kk0="$(key kernel-key)"
if [ "${#k0}" = 16 ] && [ "${#kk0}" = 16 ] && [ "$(key key)" = "$k0" ]; then ok "the same files, the same key"; else bad "the same files, the same key ($k0, $kk0)"; fi
for f in $files; do
  cp "$at/$f" "$tmp/kept"
  echo "# changed" >> "$at/$f"
  if [ "$(key key)" != "$k0" ] && [ "$(key kernel-key)" = "$kk0" ]; then ok "$f changed: another image, the same kernel"; else bad "$f changed: another image, the same kernel"; fi
  cp "$tmp/kept" "$at/$f"
done

# ---------------------------------------------- live (network) check
if [ "${1:-}" = --live ]; then
  live_arch="${2:?--live <arch> [<lock>]}"
  live_lock="${3:-$image/packages.lock.$live_arch}"
  check "live: every source of $(basename "$live_lock") is in Debian's index at the pinned snapshot" \
    python3 -I -B "$debian" sources --lock "$live_lock" --config "$image/debian.lock" --list
  cat "$tmp/err"
  if grep -qE '^git_[^/]*/git_[^/]*\.dsc [0-9a-f]{64} pool/' "$tmp/out"; then ok "live: git's source, by its sum"; else bad "live: git's source, by its sum"; fi
fi

echo "vm-image-sources: $passed passed, $failed failed"
[ "$failed" = 0 ]
