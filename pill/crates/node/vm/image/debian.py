#!/usr/bin/env python3
"""The Debian packages the guest's root is made from: which, where, and what
they were built from. build.sh and gpl-sources.sh run it (python3 -I -B).

  debian.py lock    --arch <a> --config debian.lock --out <file>
      Works out every package DEBIAN_PACKAGES needs from the archive as it
      was at DEBIAN_SNAPSHOT (trixie and trixie-security, the newer of the
      two), and writes packages.lock.<arch>. Stops if a package's source is
      not in that archive. The archive's Release files must be the pinned
      ones, or, with --new-snapshot <time>, be signed by Debian (gpgv, and
      debian-archive-keyring's keys): their sums are then printed, for
      debian.lock.
  debian.py fetch   --lock <file> --config debian.lock --out <dir> [--only "<name> ..."]
      Every locked package (or those named), checked against the lock:
      <dir>/<name>.deb, and <dir>/order, the names in the lock's order.
  debian.py plan    --lock <file> --out <dir>
      No network: <dir>/SOURCES.txt ("<source>=<version>: the locked
      packages built from it") and <dir>/origins.json, the same.
  debian.py sources --lock <file> --config debian.lock --out <dir> [--index <dir>]
      Every source package of the plan, as Debian publishes it (.dsc, the
      upstream tarball, Debian's changes): <dir>/<source>_<version>/. Each
      file is checked against the archive's signed index at the snapshot.
      --index reads Sources.main and Sources.security from a folder instead,
      and --list says what would be fetched and fetches nothing (tests).

A line of the lock:

  <name>=<version> <sha256> <pool path> <source>=<version> [+<source>=<version>...]

The + ones are what Debian says the package was built with and holds parts
of (Built-Using). A path under pool/updates/ is the security archive's.

Files come from Debian's mirrors while they have them, and from
snapshot.debian.org, which keeps every one, once they do not: a lock never
goes stale. Whichever it was, a file that is not the pinned one is not used.
"""
import argparse
import concurrent.futures
import hashlib
import json
import lzma
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

SNAPSHOT = "https://snapshot.debian.org/archive"
ARCHES = {"x86_64": "amd64", "aarch64": "arm64"}
# (name, the snapshot's name for it, suite's suffix, the mirror now)
ARCHIVES = (
    ("main", "debian", "", "https://deb.debian.org/debian"),
    ("security", "debian-security", "-security", "https://security.debian.org/debian-security"),
)
KEYRING = "/usr/share/keyrings/debian-archive-keyring.gpg"

NAME = re.compile(r"[a-z0-9][a-z0-9+.-]*")
VERSION = re.compile(r"[0-9][A-Za-z0-9.+~:-]*")
SHA256 = re.compile(r"[0-9a-f]{64}")
POOL = re.compile(r"pool/[A-Za-z0-9+.~_/%:-]+")
FILE = re.compile(r"[A-Za-z0-9][A-Za-z0-9+.~_:-]*")


def fail(message):
    sys.exit("debian.py: " + message)


# ---------------------------------------------------------------- versions


def _order(c):
    if c == "~":
        return -1
    if c.isalpha():
        return ord(c)
    return ord(c) + 256


def _part(a, b):
    """Debian's order of an upstream version or a revision (deb-version(7))."""
    while a or b:
        x = re.match(r"[^0-9]*", a).group()
        y = re.match(r"[^0-9]*", b).group()
        a, b = a[len(x):], b[len(y):]
        for i in range(max(len(x), len(y))):
            p = _order(x[i]) if i < len(x) else 0
            q = _order(y[i]) if i < len(y) else 0
            if p != q:
                return -1 if p < q else 1
        x = re.match(r"[0-9]*", a).group()
        y = re.match(r"[0-9]*", b).group()
        a, b = a[len(x):], b[len(y):]
        if int(x or 0) != int(y or 0):
            return -1 if int(x or 0) < int(y or 0) else 1
    return 0


def compare(a, b):
    """-1, 0 or 1: version a is older than, the same as or newer than b."""
    def split(v):
        epoch, colon, rest = v.partition(":")
        if not colon:
            epoch, rest = "0", v
        upstream, dash, revision = rest.rpartition("-")
        return (int(epoch), upstream, revision) if dash else (int(epoch), rest, "0")
    (e, u, r), (f, v, s) = split(a), split(b)
    if e != f:
        return -1 if e < f else 1
    return _part(u, v) or _part(r, s)


HOLDS = {"<<": lambda c: c < 0, "<=": lambda c: c <= 0, "=": lambda c: c == 0, ">=": lambda c: c >= 0, ">>": lambda c: c > 0}


# ---------------------------------------------------------------- fetching


def _open(url):
    request = urllib.request.Request(url, headers={"User-Agent": "pill-vm-image"})
    return urllib.request.urlopen(request, timeout=60)


def download(urls, path, want):
    """The file whose SHA-256 is want, from the first of urls that has it."""
    said = []
    for url in urls:
        for attempt in range(4):
            digest = hashlib.sha256()
            try:
                with _open(url) as r, open(path + ".part", "wb") as f:
                    while True:
                        chunk = r.read(1 << 20)
                        if not chunk:
                            break
                        digest.update(chunk)
                        f.write(chunk)
            except urllib.error.HTTPError as err:
                said.append(f"{url}: HTTP {err.code}")
                if err.code not in (408, 429) and err.code < 500:
                    break
            except (OSError, urllib.error.URLError) as err:
                said.append(f"{url}: {err}")
            else:
                if digest.hexdigest() == want:
                    os.replace(path + ".part", path)
                    return
                said.append(f"{url}: its sum is {digest.hexdigest()}, not the pinned {want}")
                break
            time.sleep(3 * 2 ** attempt)
    if os.path.exists(path + ".part"):
        os.remove(path + ".part")
    fail(f"{os.path.basename(path)} could not be fetched:\n  " + "\n  ".join(said))


def download_all(jobs):
    with concurrent.futures.ThreadPoolExecutor(8) as pool:
        for done in [pool.submit(download, *job) for job in jobs]:
            done.result()


def urls_of(path, snapshot):
    """Where a pool file is: Debian's mirror now, then the snapshot."""
    security = path.startswith("pool/updates/")
    _, kept, _, mirror = ARCHIVES[1 if security else 0]
    quoted = urllib.parse.quote(path, safe="/+~:")
    return [f"{mirror}/{quoted}", f"{SNAPSHOT}/{kept}/{snapshot}/{quoted}"]


# ----------------------------------------------------------------- reading


def read_config(path):
    config = {}
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            key, eq, value = line.partition("=")
            if not eq:
                fail(f"{path}: not a setting: {line}")
            config[key] = value.strip('"')
    if not re.fullmatch(r"\d{8}T\d{6}Z", config.get("DEBIAN_SNAPSHOT", "")):
        fail(f"{path}: DEBIAN_SNAPSHOT is a time such as 20261220T000000Z")
    return config


def paragraphs(text):
    for block in text.split("\n\n"):
        record, key = {}, None
        for line in block.split("\n"):
            if line[:1] in (" ", "\t"):
                if key:
                    record[key] += "\n" + line.strip()
            elif ":" in line:
                key, _, value = line.partition(":")
                record[key] = value.strip()
        if record:
            yield record


def source_of(record):
    """(source, version) a binary package was built from."""
    found = re.fullmatch(r"(\S+)(?:\s+\((\S+)\))?", record.get("Source", record["Package"]))
    if found is None:
        fail(f"{record['Package']}: its Source is not understood: {record['Source']}")
    return found.group(1), found.group(2) or record["Version"]


def built_using(record):
    out = []
    for item in record.get("Built-Using", "").replace("\n", " ").split(","):
        if item.strip():
            found = re.fullmatch(r"\s*(\S+)\s+\(=\s*(\S+?)\)\s*", item)
            if not found:
                fail(f"{record['Package']}: its Built-Using is not understood: {item.strip()}")
            out.append((found.group(1), found.group(2)))
    return sorted(set(out))


def read_lock(path):
    """[(name, version, sha256, pool path, [(source, version), ...])]"""
    rows, seen = [], set()
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            parts = line.split()
            name, _, version = parts[0].partition("=")
            sources = [tuple(s.lstrip("+").partition("=")[::2]) for s in parts[3:]]
            good = (len(parts) >= 4 and NAME.fullmatch(name) and VERSION.fullmatch(version)
                    and SHA256.fullmatch(parts[1]) and POOL.fullmatch(parts[2]) and ".." not in parts[2]
                    and all(p.startswith("+") for p in parts[4:]) and not parts[3].startswith("+")
                    and all(NAME.fullmatch(s) and VERSION.fullmatch(v) for s, v in sources))
            if not good:
                fail(f"{path}: not a locked package: {line}")
            if name in seen:
                fail(f"{path}: {name} is locked twice")
            seen.add(name)
            rows.append((name, version, parts[1], parts[2], sources))
    if not rows:
        fail(f"{path}: locks nothing")
    return rows


# ------------------------------------------------------------- the archive


def signed_by_debian(release, signature):
    if not os.path.exists(KEYRING):
        fail(f"a new snapshot is checked with Debian's keys: no {KEYRING} (the package debian-archive-keyring)")
    ran = subprocess.run(["gpgv", "--status-fd", "1", "--keyring", KEYRING, signature, release],
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True, check=False)
    # Signed with several releases' keys, some newer than this keyring: one
    # good signature is enough. One that is bad, expired, or by a key that
    # expired or was revoked is too many: gpgv calls the last three VALIDSIG
    # too, and only a good one GOODSIG.
    status = [line.split()[1] for line in ran.stdout.splitlines() if line.startswith("[GNUPG:] ")]
    if not {"GOODSIG", "VALIDSIG"} <= set(status) or {"BADSIG", "EXPSIG", "EXPKEYSIG", "REVKEYSIG"} & set(status):
        fail(f"{release} is not signed by Debian:\n{ran.stderr}")


class Archive:
    """The archive's indexes at the snapshot, each checked down from Release."""

    def __init__(self, config, work, new=False):
        self.snapshot, self.suite, self.work = config["DEBIAN_SNAPSHOT"], config["DEBIAN_SUITE"], work
        self.sums, self.release = {}, {}
        for name, kept, suffix, _ in ARCHIVES:
            base = f"{SNAPSHOT}/{kept}/{self.snapshot}/dists/{self.suite}{suffix}"
            path = os.path.join(work, f"Release.{name}")
            if new:
                for url, to in ((f"{base}/Release", path), (f"{base}/Release.gpg", path + ".gpg")):
                    with _open(url) as r, open(to, "wb") as f:
                        f.write(r.read())
                signed_by_debian(path, path + ".gpg")
            else:
                download([f"{base}/Release"], path, config[f"DEBIAN_RELEASE_SHA256_{name}"])
            with open(path, "rb") as f:
                body = f.read()
            self.release[name] = hashlib.sha256(body).hexdigest()
            meta = next(paragraphs(body.decode()), {})
            # Debian signs every suite's: this must be the one asked for.
            if meta.get("Codename") != f"{self.suite}{suffix}":
                fail(f"{base}/Release is of {meta.get('Codename')}, not {self.suite}{suffix}")
            for line in meta.get("SHA256", "").split("\n"):
                if line.strip():
                    digest, _, file = line.split()
                    self.sums[(name, file)] = (digest, f"{base}/{file}")

    def index(self, archive, file):
        digest, url = self.sums[(archive, file)]
        path = os.path.join(self.work, f"{archive}-{file.replace('/', '_')}")
        download([url], path, digest)
        with lzma.open(path, "rt", encoding="utf-8") as f:
            return list(paragraphs(f.read()))

    def packages(self, arch):
        return {a[0]: self.index(a[0], f"main/binary-{ARCHES[arch]}/Packages.xz") for a in ARCHIVES}

    def sources(self):
        return {a[0]: self.index(a[0], "main/source/Sources.xz") for a in ARCHIVES}


def resolve(records, wanted, omit):
    """Every package needed for wanted and Debian's essential ones."""
    newest, provides = {}, {}
    for record in records:
        have = newest.get(record["Package"])
        if have is None or compare(record["Version"], have["Version"]) > 0:
            newest[record["Package"]] = record
    for name in sorted(newest):
        for item in newest[name].get("Provides", "").split(","):
            found = re.match(r"\s*([a-z0-9][a-z0-9+.-]*)(?:\s*\(=\s*(\S+?)\))?", item)
            if found:
                provides.setdefault(found.group(1), []).append((name, found.group(2)))
    chosen = {}
    queue = sorted(set(wanted) | {n for n, r in newest.items() if r.get("Essential") == "yes"})
    for name in queue:
        if name not in newest:
            fail(f"no package {name} in the archive")

    def meets(name, relation, version):
        """The packages that are, or provide, name in that version."""
        out = []
        if name in newest and (not relation or HOLDS[relation](compare(newest[name]["Version"], version))):
            out.append(name)
        for provider, provided in provides.get(name, []):
            if not relation or (provided and HOLDS[relation](compare(provided, version))):
                out.append(provider)
        return out

    first = set(queue)
    while queue:
        name = queue.pop(0)
        if name in chosen:
            continue
        chosen[name] = newest[name]
        first.discard(name)
        for field in ("Pre-Depends", "Depends"):
            for group in newest[name].get(field, "").split(","):
                if not group.strip():
                    continue
                able, named = [], []
                for one in group.split("|"):
                    found = re.fullmatch(r"\s*([a-z0-9][a-z0-9+.-]*)(?::[a-z0-9]+)?\s*(?:\((<<|<=|=|>=|>>)\s*(\S+?)\))?\s*", one)
                    if not found:
                        fail(f"{name}: a dependency is not understood: {one.strip()}")
                    named.append(found.group(1))
                    able += meets(*found.groups())
                if set(named) & omit or any(a in chosen or a in first for a in able):
                    continue
                if not able:
                    fail(f"{name} needs {group.strip()}, which the archive does not have")
                if able[0] not in queue:
                    queue.append(able[0])
    return chosen


# ---------------------------------------------------------------- commands


def lock(args):
    config = read_config(args.config)
    if args.new_snapshot:
        config["DEBIAN_SNAPSHOT"] = args.new_snapshot
    with tempfile.TemporaryDirectory() as work:
        archive = Archive(config, work, new=bool(args.new_snapshot))
        records = [r for listed in archive.packages(args.arch).values() for r in listed]
        chosen = resolve(records, config["DEBIAN_PACKAGES"].split(), set(config.get("DEBIAN_OMIT", "").split()))
        there = {(r["Package"], r["Version"]) for listed in archive.sources().values() for r in listed}
    lines = []
    for name in sorted(chosen):
        record = chosen[name]
        sources = [source_of(record)] + built_using(record)
        for source in sources:
            if source not in there:
                fail(f"{name}: its source {source[0]} {source[1]} is not in the archive")
        where = [f"{s}={v}" for s, v in sources]
        lines.append(" ".join([f"{name}={record['Version']}", record["SHA256"], record["Filename"], where[0]] + ["+" + w for w in where[1:]]))
    with open(args.out, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    read_lock(args.out)
    print(f"debian.py: {len(lines)} packages, {sum(int(r['Size']) for r in chosen.values()) >> 20} MB, "
          f"{sum(int(r.get('Installed-Size', 0)) for r in chosen.values()) >> 10} MB installed", file=sys.stderr)
    if args.new_snapshot:
        print(f"DEBIAN_SNAPSHOT={args.new_snapshot}")
        for name, digest in archive.release.items():
            print(f"DEBIAN_RELEASE_SHA256_{name}={digest}")


def fetch(args):
    config, rows = read_config(args.config), read_lock(args.lock)
    if args.only:
        only = set(args.only.split())
        if only - {row[0] for row in rows}:
            fail(f"{args.lock} does not lock " + " ".join(sorted(only - {row[0] for row in rows})))
        rows = [row for row in rows if row[0] in only]
    os.makedirs(args.out, exist_ok=True)
    download_all([(urls_of(path, config["DEBIAN_SNAPSHOT"]), os.path.join(args.out, f"{name}.deb"), digest)
                  for name, _, digest, path, _ in rows])
    with open(os.path.join(args.out, "order"), "w", encoding="utf-8") as f:
        f.writelines(name + "\n" for name, *_ in rows)


def planned(rows):
    """{(source, version): [name=version, ...]}, sorted."""
    out = {}
    for name, version, _, _, sources in rows:
        for source in sources:
            out.setdefault(source, []).append(f"{name}={version}")
    return {source: sorted(out[source]) for source in sorted(out)}


def plan(args):
    origins = planned(read_lock(args.lock))
    os.makedirs(args.out, exist_ok=True)
    with open(os.path.join(args.out, "SOURCES.txt"), "w", encoding="utf-8") as f:
        f.writelines(f"{s}={v}: {' '.join(names)}\n" for (s, v), names in origins.items())
    with open(os.path.join(args.out, "origins.json"), "w", encoding="utf-8") as f:
        rows = [json.dumps({"source": s, "version": v, "page": f"https://snapshot.debian.org/package/{s}/{urllib.parse.quote(v, safe='+~:')}/"})
                for s, v in origins]
        f.write("[\n  " + ",\n  ".join(rows) + "\n]\n")
    print(f"debian.py: {len(origins)} sources planned in {args.out}", file=sys.stderr)


def sources(args):
    config, origins = read_config(args.config), planned(read_lock(args.lock))
    if args.index:
        listed = {}
        for name, *_ in ARCHIVES:
            with open(os.path.join(args.index, f"Sources.{name}"), encoding="utf-8") as f:
                listed[name] = list(paragraphs(f.read()))
    else:
        with tempfile.TemporaryDirectory() as work:
            listed = Archive(config, work).sources()
    found = {}
    for records in listed.values():
        for record in records:
            key = (record["Package"], record["Version"])
            if key not in origins:
                continue
            files = []
            for line in record.get("Checksums-Sha256", "").split("\n"):
                if line.strip():
                    digest, _, file = line.split()
                    if not SHA256.fullmatch(digest) or not FILE.fullmatch(file):
                        fail(f"{key[0]} {key[1]}: a file of its source is not understood: {line}")
                    files.append((file, digest, f"{record['Directory']}/{file}"))
            if not any(f.endswith(".dsc") for f, _, _ in files) or len(files) < 2:
                fail(f"{key[0]} {key[1]}: the archive names no whole source for it")
            if not all(POOL.fullmatch(p) and ".." not in p for _, _, p in files):
                fail(f"{key[0]} {key[1]}: its source is not in the pool")
            # In both archives: the same files, or one of them is not it.
            if key in found and sorted(f[:2] for f in found[key]) != sorted(f[:2] for f in files):
                fail(f"{key[0]} {key[1]}: the archives have different sources for it")
            found.setdefault(key, files)
    missing = [f"{s} {v} (of {' '.join(origins[(s, v)])})" for s, v in origins if (s, v) not in found]
    if missing:
        fail("not in the archive's sources: " + ", ".join(missing))
    jobs = []
    for (source, version), files in sorted(found.items()):
        folder = f"{source}_{version.replace(':', '%3a')}"
        for file, digest, path in sorted(files):
            if args.list:
                print(f"{folder}/{file} {digest} {path}")
                continue
            os.makedirs(os.path.join(args.out, folder), exist_ok=True)
            jobs.append((urls_of(path, config["DEBIAN_SNAPSHOT"]), os.path.join(args.out, folder, file), digest))
    download_all(jobs)
    print(f"debian.py: {len(found)} sources{' found' if args.list else ' fetched and checked'}", file=sys.stderr)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    for name, run in (("lock", lock), ("fetch", fetch), ("plan", plan), ("sources", sources)):
        command = commands.add_parser(name)
        command.set_defaults(run=run)
        command.add_argument("--out", required=name != "sources")
        if name != "plan":
            command.add_argument("--config", required=True)
        if name == "lock":
            command.add_argument("--arch", required=True, choices=sorted(ARCHES))
            command.add_argument("--new-snapshot")
        else:
            command.add_argument("--lock", required=True)
        if name == "fetch":
            command.add_argument("--only")
        if name == "sources":
            command.add_argument("--index")
            command.add_argument("--list", action="store_true")
    args = parser.parse_args()
    if args.command == "sources" and not args.list and not args.out:
        parser.error("sources: --out <dir>, or --list")
    args.run(args)


if __name__ == "__main__":
    main()
