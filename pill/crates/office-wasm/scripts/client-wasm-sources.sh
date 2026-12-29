#!/usr/bin/env bash
# The prebuilt client WASM (client/app/src/deliverables/office/wasm) is built
# from crates/office and crates/office-wasm on Boat and committed, so the app
# builds with no Rust toolchain. This keeps the copies honest without a build:
#
#   bash crates/office-wasm/scripts/client-wasm-sources.sh          # print the
#                                                                    # fingerprint
#   bash crates/office-wasm/scripts/client-wasm-sources.sh --check  # fail when
#       the sources changed since the last sync (SOURCES no longer matches), a
#       prebuilt file is not the one SHA256SUMS names, SHA256SUMS does not
#       list exactly the prebuilt files (prebuilt_files below), or the map of
#       function names in symbols/ is not the one made with the module
#   bash crates/office-wasm/scripts/client-wasm-sources.sh --list   # the lines
#       the fingerprint is the hash of, to see what moved
#
# The fingerprint covers what the module is built from:
#   - every file under both crates' src/ (not only *.rs: an include_str!/
#     include_bytes! asset counts), dot-files and rustfmt backups (*.rs.bk)
#     aside, and a build.rs beside either manifest;
#   - both crates' Cargo.toml;
#   - the workspace manifest's sections the build reads: [workspace.package]
#     (the edition) and [profile.release*] / [profile.wasm-release*] (the
#     profile the module is built with and what it inherits), comments and
#     blank lines aside;
#   - the [workspace.dependencies] entries either crate inherits
#     (`dep.workspace = true`, `dep = { workspace = true, ... }` or a
#     `[dependencies.dep]` table with `workspace = true`) in a dependency
#     table the module is built with ([dependencies], [build-dependencies],
#     their [target.*] forms): their features and default-features count,
#     the other entries (and dev-only ones) never do;
#   - the Cargo.lock entries of every package both crates reach (their
#     dependencies, transitively: zip, quick-xml, serde, wasm-bindgen, ...),
#     dev-dependencies excluded: a crate's dev-only dependency (in its
#     [dev-dependencies], not its own [dependencies] or [build-dependencies])
#     is left out of that crate's edges only, so a lockfile bump of anything
#     the module is built from counts;
#   - the repository's toolchain pin (../rust-toolchain.toml).
# Tests and scripts are left out, and so are the build's own flags: what
# sync-client-wasm.sh and verify.sh pass to cargo and wasm-bindgen (target,
# RUSTFLAGS, wasm-bindgen/wasm-opt options) is not fingerprinted, so after a
# change to those run sync-client-wasm.sh (on Boat) and commit its output
# explicitly. sync-client-wasm.sh writes the fingerprint as SOURCES beside
# SHA256SUMS. Run from pill/ (the workspace with Cargo.toml). Light: no
# build, no cargo, fine on a laptop (macOS: shasum when sha256sum is missing)
# and in CI.
set -euo pipefail
dest="client/app/src/deliverables/office/wasm"
symbols="crates/office-wasm/symbols"
crates=(crates/office crates/office-wasm)
roots=(pill-office pill-office-wasm)

# sha256sum where it is (Linux), else shasum -a 256 (macOS): the same output.
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"
  else shasum -a 256 "$@"; fi
}

# Checks a SHA256SUMS list in the current folder; prints only what fails.
sha256_check() { # list
  local out rc=0
  if command -v sha256sum >/dev/null 2>&1; then out="$(sha256sum -c "$1" 2>&1)" || rc=$?
  else out="$(shasum -a 256 -c "$1" 2>&1)" || rc=$?; fi
  printf '%s\n' "$out" | grep -v ': OK$' >&2 || true
  return "$rc"
}

# The files sync-client-wasm.sh writes beside SHA256SUMS and SOURCES. A list of
# its own, not read off SHA256SUMS or the folder, so neither can drop one
# quietly: a file the build adds or drops is added or dropped here too.
prebuilt_files() {
  printf '%s\n' pill_office_wasm.js pill_office_wasm.d.ts pill_office_wasm_bg.wasm
}

# Fails unless SHA256SUMS in the current folder lists each prebuilt file
# exactly once and nothing else, and the folder holds no other file (dot-files
# aside). `sha256sum -c` checks only the lines there are, and skips a malformed
# one. Names what is wrong.
file_set_check() {
  local want listed line f rc=0 nl=$'\n' entry='^[0-9a-f]{64}  ([^ ].*)$'
  want="$nl$(prebuilt_files)$nl"
  listed="$nl"
  while IFS= read -r line || [ -n "$line" ]; do
    if ! [[ "$line" =~ $entry ]]; then echo "SHA256SUMS has a malformed line: $line" >&2; rc=1; continue; fi
    f="${BASH_REMATCH[1]}"
    case "$want" in *"$nl$f$nl"*) ;; *) echo "SHA256SUMS lists $f, not a prebuilt file" >&2; rc=1 ;; esac
    case "$listed" in *"$nl$f$nl"*) echo "SHA256SUMS lists $f twice" >&2; rc=1 ;; esac
    listed="$listed$f$nl"
  done <SHA256SUMS
  while IFS= read -r f; do
    case "$listed" in *"$nl$f$nl"*) ;; *) echo "SHA256SUMS does not list $f" >&2; rc=1 ;; esac
  done < <(prebuilt_files)
  while IFS= read -r f; do
    case "$want" in *"$nl${f#./}$nl"*) ;; *) echo "${f#./} is not a prebuilt file" >&2; rc=1 ;; esac
  done < <(find . ! -type d ! -name '.*' ! -path ./SHA256SUMS ! -path ./SOURCES -print)
  return "$rc"
}

# Fails unless SHA256SUMS in symbols/ is two well-formed lines, the map and the
# module it is the map of, and both files are the ones it names. A malformed line
# keeps its hash here, so it is never the line wanted: `sha256sum -c` skips one.
map_check() {
  [ "$(sed -E 's/^[0-9a-f]{64}  //' "$symbols/SHA256SUMS")" = "pill_office_wasm.symbols.txt.xz
../../../$dest/pill_office_wasm_bg.wasm" ] && (cd "$symbols" && sha256_check SHA256SUMS)
}

# The workspace manifest's sections the module's build reads, comments and
# blank lines aside.
manifest_sections() {
  awk '
    /^[[:space:]]*\[/ {
      keep = ($0 ~ /^[[:space:]]*\[(workspace\.package|profile\.(release|wasm-release)(\.[^]]*)?)\][[:space:]]*(#.*)?$/)
    }
    keep && !/^[[:space:]]*(#|$)/ { print }
  ' Cargo.toml
}

# A crate manifest's dependencies, one line each: `N <package>` for one in a
# table the module is built with ([dependencies], [build-dependencies], their
# [target.*] forms), `D <package>` for one in [dev-dependencies] (or a
# [target.*] one), `W <key>` for a built-with one inherited from
# [workspace.dependencies] (`workspace = true`). Inline tables, dotted keys
# (`dep.workspace = true`) and `[dependencies.dep]` tables alike; a `package =
# "..."` rename names the package. Comments aside.
manifest_deps() { # <Cargo.toml>
  awk '
    function nocomment(line,   i, c, q, out) {
      q = ""; out = ""
      for (i = 1; i <= length(line); i++) {
        c = substr(line, i, 1)
        if (q == "" && c == "#") break
        if (q == "" && (c == "\"" || c == "\x27")) q = c
        else if (c == q) q = ""
        out = out c
      }
      return out
    }
    function depth(line,   t) { t = line; gsub(/"[^"]*"|\x27[^\x27]*\x27/, "", t); return gsub(/[[{]/, "", t) - gsub(/[]}]/, "", t) }
    function emit(key, text,   pkg) {
      if (kind == "" || key == "") return
      pkg = key
      if (match(text, /(^|[{,.[:space:]])package[[:space:]]*=[[:space:]]*"[^"]+"/)) { pkg = substr(text, RSTART, RLENGTH); sub(/^[^"]*"/, "", pkg); sub(/"$/, "", pkg) }
      print (kind == "dev" ? "D " : "N ") pkg
      if (kind == "normal" && text ~ /(^|[{,.[:space:]])workspace[[:space:]]*=[[:space:]]*true/) print "W " key
    }
    function flush() { if (entry != "") emit(ekey, entry); entry = ""; ekey = ""; open = 0 }
    function endtable() { if (tkey != "") emit(tkey, tbody); tkey = ""; tbody = "" }
    /^[[:space:]]*\[/ {
      flush(); endtable()
      h = nocomment($0); sub(/^[[:space:]]*\[+/, "", h); sub(/\]+[[:space:]]*$/, "", h); gsub(/^[[:space:]]+|[[:space:]]+$/, "", h)
      sub(/^target\.(\x27[^\x27]*\x27|"[^"]*"|[^.]+)\./, "", h)
      kind = ""
      if (h ~ /^dev-dependencies(\.|$)/) kind = "dev"
      else if (h ~ /^(build-)?dependencies(\.|$)/) kind = "normal"
      if (kind != "" && h ~ /\./) { tkey = h; sub(/^[^.]*\./, "", tkey); gsub(/^[[:space:]"]+|[[:space:]"]+$/, "", tkey); tbody = "" }
      next
    }
    kind == "" { next }
    {
      line = nocomment($0)
      if (tkey != "") { tbody = tbody " " line; next }
      if (open > 0) { entry = entry " " line; open += depth(line); if (open <= 0) flush(); next }
      if (match(line, /^[[:space:]]*("[^"]+"|[A-Za-z0-9_-]+)/)) {
        ekey = substr(line, RSTART, RLENGTH); gsub(/[[:space:]"]/, "", ekey)
        entry = line; open = depth(line)
        if (open <= 0) flush()
      }
    }
    END { flush(); endtable() }
  ' "$1"
}

# Each crate's dev-only dependencies (in its dev tables, not in its own
# built-with ones), as `<root>:<package>`: only that root's own edge to it is
# left out of the lock walk, never another crate's.
dev_only() {
  local i deps
  for i in "${!crates[@]}"; do
    deps="$(manifest_deps "${crates[$i]}/Cargo.toml")" || return 1
    printf '%s\n' "$deps" | awk -v root="${roots[$i]}" '
      $1 == "N" { normal[$2] = 1 } $1 == "D" { dev[$2] = 1 }
      END { for (d in dev) if (!(d in normal)) print root ":" d }
    '
  done | LC_ALL=C sort -u
}

# The [workspace.dependencies] keys either crate inherits in a table the
# module is built with, sorted.
workspace_inherited() {
  local c
  for c in "${crates[@]}"; do manifest_deps "$c/Cargo.toml" || return 1; done | awk '$1 == "W" { print $2 }' | LC_ALL=C sort -u
}

# Those [workspace.dependencies] entries, one line each (`<key>\t<entry>`,
# a multi-line entry, dotted keys or a [workspace.dependencies.<key>] table
# joined), comments and blank lines aside, sorted by key. An inherited key the
# workspace manifest lacks is an error.
workspace_dependency_entries() {
  local used
  used="$(workspace_inherited | tr '\n' ' ')" || return 1
  awk -v used="$used" '
    function nocomment(line,   i, c, q, out) {
      q = ""; out = ""
      for (i = 1; i <= length(line); i++) {
        c = substr(line, i, 1)
        if (q == "" && c == "#") break
        if (q == "" && (c == "\"" || c == "\x27")) q = c
        else if (c == q) q = ""
        out = out c
      }
      return out
    }
    function trim(t) { gsub(/^[[:space:]]+|[[:space:]]+$/, "", t); gsub(/[[:space:]]+/, " ", t); return t }
    function depth(line,   t) { t = line; gsub(/"[^"]*"|\x27[^\x27]*\x27/, "", t); return gsub(/[[{]/, "", t) - gsub(/[]}]/, "", t) }
    function add(key, text) { text = trim(text); if (text == "") return; if (key in ent) text = ent[key] " " text; ent[key] = text }
    /^[[:space:]]*\[/ {
      h = nocomment($0); sub(/^[[:space:]]*\[+/, "", h); sub(/\]+[[:space:]]*$/, "", h); h = trim(h)
      sec = ""; tkey = ""; open = 0
      if (h == "workspace.dependencies") sec = "deps"
      else if (h ~ /^workspace\.dependencies\./) { sec = "table"; tkey = h; sub(/^workspace\.dependencies\./, "", tkey); gsub(/"/, "", tkey) }
      next
    }
    sec == "table" { add(tkey, nocomment($0)); next }
    sec != "deps" { next }
    {
      line = nocomment($0)
      if (open > 0) { add(key, line); open += depth(line); next }
      if (match(line, /^[[:space:]]*("[^"]+"|[A-Za-z0-9_-]+)/)) {
        key = substr(line, RSTART, RLENGTH); gsub(/[[:space:]"]/, "", key)
        add(key, line); open = depth(line)
      }
    }
    END {
      n = split(used, u, " ")
      for (i = 1; i <= n; i++) {
        if (!(u[i] in ent)) { print "client-wasm-sources: Cargo.toml [workspace.dependencies] has no " u[i] > "/dev/stderr"; exit 2 }
        print u[i] "\t" ent[u[i]]
      }
    }
  ' Cargo.toml | LC_ALL=C sort
}

# The Cargo.lock [[package]] entries the two crates reach, in the lock's own
# order, each crate's dev-only dependencies aside (dev_only: that crate's own
# edge to one only; a package one of those reaches counts only when a
# built-with dependency reaches it too). A dependency is `name`,
# `name version` or `name version (source)`.
lock_entries() {
  local dev
  dev="$(dev_only | tr '\n' ' ')" || return 1
  awk -v roots="${roots[*]}" -v dev="$dev" '
    function flush() {
      if (name == "") return
      n++; blk[n] = block; dep[n] = deps; nm[n] = name
      if (!(name in first)) first[name] = n
      key = name " " ver
      if (!(key in byver)) byver[key] = n
      name = ""; ver = ""; block = ""; deps = ""
    }
    /^\[\[package\]\]$/ { flush(); inpkg = 1; block = $0; next }
    /^\[/ { flush(); inpkg = 0; next }
    !inpkg { next }
    { block = block "\n" $0 }
    /^name = "/ { name = $0; sub(/^name = "/, "", name); sub(/"$/, "", name) }
    /^version = "/ { ver = $0; sub(/^version = "/, "", ver); sub(/"$/, "", ver) }
    /^ "/ { d = $0; sub(/^ "/, "", d); sub(/",?$/, "", d); deps = deps "\t" d }
    END {
      flush()
      q = 0
      split(roots, r, " ")
      split(dev, dv, " ")
      for (k in dv) isdev[dv[k]] = 1
      for (k in r) if (r[k] in first) { i = first[r[k]]; isroot[i] = 1; if (!(i in seen)) { seen[i] = 1; queue[++q] = i } }
      for (h = 1; h <= q; h++) {
        m = split(dep[queue[h]], ds, "\t")
        for (j = 2; j <= m; j++) {
          split(ds[j], parts, " ")
          if ((queue[h] in isroot) && ((nm[queue[h]] ":" parts[1]) in isdev)) continue
          key = parts[1] " " parts[2]
          if (parts[2] != "" && key in byver) i = byver[key]
          else if (parts[1] in first) i = first[parts[1]]
          else { print "client-wasm-sources: Cargo.lock names no package " ds[j] > "/dev/stderr"; exit 2 }
          if (!(i in seen)) { seen[i] = 1; queue[++q] = i }
        }
      }
      for (k in r) if (!(r[k] in first)) { print "client-wasm-sources: Cargo.lock has no " r[k] > "/dev/stderr"; exit 2 }
      for (i = 1; i <= n; i++) if (i in seen) print blk[i] "\n"
    }
  ' Cargo.lock
}

# One line per input (its hash and its name), in a fixed order: the files,
# then the manifest sections and the lock entries by a name of their own.
listing() {
  local c files sections wsdeps inherited lock
  files="$(
    {
      for c in "${crates[@]}"; do
        find "$c/src" -type f ! -name '.*' ! -name '*.rs.bk' -print
        printf '%s\n' "$c/Cargo.toml"
        [ -f "$c/build.rs" ] && printf '%s\n' "$c/build.rs"
      done
      printf '%s\n' ../rust-toolchain.toml
    } | LC_ALL=C sort | while IFS= read -r f; do sha256 "$f" || exit 1; done
  )" || return 1
  sections="$(manifest_sections)" || return 1
  wsdeps="$(workspace_dependency_entries)" || return 1
  inherited="$(workspace_inherited | awk 'NR > 1 { printf " " } { printf "%s", $0 }')" || return 1
  lock="$(lock_entries)" || return 1
  printf '%s\n' "$files"
  printf '%s  %s\n' "$(printf '%s\n' "$sections" | sha256 | cut -d' ' -f1)" "Cargo.toml[workspace.package,profile.release*,profile.wasm-release*]"
  printf '%s  %s\n' "$(printf '%s\n' "$wsdeps" | sha256 | cut -d' ' -f1)" "Cargo.toml[workspace.dependencies: $inherited]"
  printf '%s  %s\n' "$(printf '%s\n' "$lock" | sha256 | cut -d' ' -f1)" "Cargo.lock[${roots[*]} and their dependencies]"
}

# The hash of those lines: the same on every machine.
fingerprint() {
  local lines
  lines="$(listing)" || return 1
  printf '%s\n' "$lines" | sha256 | cut -d' ' -f1
}

case "${1:-}" in
  "") fingerprint; exit 0 ;;
  --list) listing; exit 0 ;;
  --check) ;;
  *) echo "usage: client-wasm-sources.sh [--check | --list]" >&2; exit 2 ;;
esac

fail=0
if ! (cd "$dest" && sha256_check SHA256SUMS); then
  echo "FAIL: $dest does not match its SHA256SUMS: run sync-client-wasm.sh (on Boat)" >&2
  fail=1
fi
if ! (cd "$dest" && file_set_check); then
  echo "FAIL: $dest/SHA256SUMS does not list exactly the prebuilt files: run sync-client-wasm.sh (on Boat), and update prebuilt_files in client-wasm-sources.sh if the build's files changed" >&2
  fail=1
fi
if ! map_check; then
  echo "FAIL: $symbols is not the map of $dest/pill_office_wasm_bg.wasm: run sync-client-wasm.sh (on Boat)" >&2
  fail=1
fi
want="$(cat "$dest/SOURCES" 2>/dev/null || true)"
have="$(fingerprint)"
if [ "$want" != "$have" ]; then
  echo "FAIL: crates/office or crates/office-wasm changed since $dest was synced (SOURCES ${want:-missing}, sources now $have): run crates/office-wasm/scripts/sync-client-wasm.sh on Boat and commit its output (--list shows what the fingerprint covers)" >&2
  fail=1
fi
[ "$fail" = 0 ] && echo "prebuilt client wasm: SHA256SUMS ok, synced from these sources ($have)"
exit "$fail"
