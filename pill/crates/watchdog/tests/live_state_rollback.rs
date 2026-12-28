//! `pill-watchdog` upgrading and rolling back a hub whose folder holds
//! real, populated SQLite databases, the way a live hub leaves them: the
//! five of them (`record.db`, `keys.db`, `transcripts.db`, `sessions.db`,
//! `usage.db`) in WAL mode with the last rows written only in their `-wal`,
//! and its key files. Unlike `swap.rs`, whose databases are a line of
//! text, every check here reads the files with SQLite (Python's `sqlite3`,
//! the same library the stand-in hub writes with): every table's rows,
//! each file's schema version and `PRAGMA integrity_check`.
//!
//! Shown: a release that migrates the record keeps every row of every
//! database and says each step as it goes; a release that crashes in the
//! middle of its migration (a step committed into the `-wal`, other
//! databases written, a database of its own made, a write cut off half
//! way), one that goes silent after migrating and one whose `/healthz`
//! fails are each put back to exactly the databases the old hub left: the
//! same rows, the same schema versions, the same keys, whole, with nothing
//! of the failed run left beside them (its `-wal`, `-shm`, `-journal` and
//! databases kept aside instead), and the old hub up again. A hot rollback
//! journal or a `-wal` left by a failed release never reaches a restored
//! database.
//!
//! Run with `cargo test -p pill-watchdog --test live_state_rollback`.
//! Needs `python3` with its `sqlite3` module, as `swap.rs` does.

// A stand-in hub handed the clients' socket and status pipe as descriptors
// (`PILL_HUB_CLIENTS_FD`, `PILL_HUB_STATUS_FD`) and run as a script: Unix's.
#![cfg(unix)]

use std::io::{Read, Write};
use std::net::TcpStream;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

/// The stand-in hub, and the inspector of its folder: one Python script.
/// `@VERSION@`, `@MODE@` (`good`, `crash`, `stall`, `unhealthy`) and
/// `@MIGRATE_S@` (how long its migration says it is advancing) are filled
/// in per build.
const HUB: &str = r##"#!/usr/bin/env python3
# A stand-in for `pill-hub` that keeps its state the way the real one does:
# five SQLite databases in WAL mode (record.db, keys.db, transcripts.db,
# sessions.db, usage.db) and its key files, all synthetic. Old builds keep
# writing while they run; new builds migrate record.db (and transcripts.db)
# a step on, saying `migrating_schema` as they go.
import hashlib, json, os, select, socket, sqlite3, sys, time

VERSION = "@VERSION@"
MODE = "@MODE@"
MIGRATE_S = float("@MIGRATE_S@")
DBS = ["record.db", "keys.db", "transcripts.db", "sessions.db", "usage.db"]
OLD_SCHEMA, NEW_SCHEMA = 3, 4
T0 = 1_794_873_600_000


def connect(path, autocheckpoint=True):
    conn = sqlite3.connect(path, isolation_level=None, timeout=10)
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA synchronous = FULL")
    if not autocheckpoint:
        # Frames stay in the -wal until a checkpoint: a hub that stops
        # without one leaves committed rows only in the -wal.
        conn.execute("PRAGMA wal_autocheckpoint = 0")
    return conn


def seed(data):
    """A hub folder as a release before this one left it: every database
    filled with synthetic, deterministic rows."""
    os.makedirs(data, exist_ok=True)
    r = connect(os.path.join(data, "record.db"))
    r.executescript("""
        BEGIN;
        CREATE TABLE project (id TEXT PRIMARY KEY, name TEXT NOT NULL, state TEXT NOT NULL);
        CREATE TABLE outcome (id TEXT PRIMARY KEY, project TEXT NOT NULL, title TEXT NOT NULL, state TEXT NOT NULL);
        CREATE TABLE thread (id TEXT PRIMARY KEY, project TEXT, title TEXT NOT NULL, role TEXT);
        CREATE TABLE item (id TEXT PRIMARY KEY, outcome TEXT NOT NULL, title TEXT NOT NULL, state TEXT NOT NULL, holder TEXT, proof TEXT);
        CREATE TABLE ask (id TEXT PRIMARY KEY, thread TEXT NOT NULL, title TEXT NOT NULL, state TEXT NOT NULL, answer TEXT);
        CREATE TABLE channel (name TEXT PRIMARY KEY, plugin TEXT NOT NULL, address TEXT NOT NULL);
        CREATE TABLE contact (id TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL);
        CREATE TABLE wiki_page (id TEXT PRIMARY KEY, project TEXT NOT NULL, slug TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL);
        CREATE TABLE board_post (project TEXT NOT NULL, seq INTEGER NOT NULL, channel TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (project, seq)) WITHOUT ROWID;
        CREATE TABLE events (seq INTEGER PRIMARY KEY, rev INTEGER NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, row_id TEXT NOT NULL, detail TEXT NOT NULL);
        CREATE INDEX events_row ON events(row_id);
    """)
    projects = [("prj_spring", "Spring launch", "active"), ("prj_harbor", "Harbor ledger", "active"), ("prj_attic", "Attic archive", "paused")]
    r.executemany("INSERT INTO project VALUES (?, ?, ?)", projects)
    seq = 0
    for p, (pid, name, _) in enumerate(projects):
        for o in range(3):
            oid = f"out_{p}_{o}"
            r.execute("INSERT INTO outcome VALUES (?, ?, ?, ?)", (oid, pid, f"{name}: outcome {o}", "open" if o else "done"))
            for i in range(12):
                iid = f"itm_{p}_{o}_{i}"
                state = ["open", "claimed", "waiting", "closed"][i % 4]
                r.execute("INSERT INTO item VALUES (?, ?, ?, ?, ?, ?)", (iid, oid, f"Item {i} of {name}", state, f"thr_{p}_{i % 3}" if state == "claimed" else None, "checked by hand" if state == "closed" else None))
        for t in range(3):
            r.execute("INSERT INTO thread VALUES (?, ?, ?, ?)", (f"thr_{p}_{t}", pid, f"{name} thread {t}", ["hive", "workhorse", "reviewer"][t]))
            r.execute("INSERT INTO ask VALUES (?, ?, ?, ?, ?)", (f"ask_{p}_{t}", f"thr_{p}_{t}", f"May {name} ship step {t}?", "answered" if t % 2 else "open", "yes" if t % 2 else None))
        r.execute("INSERT INTO wiki_page VALUES (?, ?, ?, ?, ?)", (f"wk_{p}", pid, "rules", f"{name} rules", "Ask before deploying.\n" * 40))
        for b in range(1, 31):
            r.execute("INSERT INTO board_post VALUES (?, ?, ?, ?)", (pid, b, "waves/active", f"post {b} for {name}: " + "x" * 120))
    r.executemany("INSERT INTO channel VALUES (?, ?, ?)", [("iMessage", "dev.pill.sendblue", "+1-555-0100"), ("Email", "dev.example.mail", "owner@example.com")])
    r.executemany("INSERT INTO contact VALUES (?, ?, ?)", [(f"ctc_{n}", f"Contact {n} Example", f"+1-555-01{n:02d}") for n in range(10, 30)])
    for n in range(2_000):
        seq += 1
        r.execute("INSERT INTO events VALUES (?, ?, ?, ?, ?, ?)", (seq, seq, T0 + seq * 1000, ["item.filed", "item.claimed", "ask.raised", "board.posted"][n % 4], f"itm_{n % 3}_0_{n % 12}", json.dumps({"n": n, "note": "synthetic"})))
    r.execute(f"PRAGMA user_version = {OLD_SCHEMA}")
    r.execute("COMMIT")
    r.close()

    k = connect(os.path.join(data, "keys.db"))
    k.executescript("""
        BEGIN;
        CREATE TABLE meta (name TEXT PRIMARY KEY, value BLOB NOT NULL);
        CREATE TABLE secret (name TEXT PRIMARY KEY, value BLOB NOT NULL, version INTEGER NOT NULL, set_at INTEGER NOT NULL);
        CREATE TABLE token (thread TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE, sealed BLOB NOT NULL, made_at INTEGER NOT NULL);
    """)
    k.execute("INSERT INTO meta VALUES ('kek_check', ?)", (hashlib.sha256(b"check").digest(),))
    k.execute("INSERT INTO meta VALUES ('relay_identity', ?)", (hashlib.sha256(b"relay seed").digest() * 2,))
    # The board claims the hub keeps across its restarts, sealed: a rollback puts them back as they were.
    k.execute("INSERT INTO meta VALUES ('board_claims', ?)", (b"PAE1" + hashlib.sha256(b"board claims").digest() * 4,))
    for n, name in enumerate(["account:Example Max", "sandbox:boat.dev", "channel:iMessage", "git:dev@example.com"]):
        k.execute("INSERT INTO secret VALUES (?, ?, ?, ?)", (name, hashlib.sha256(name.encode()).digest() * 3, n + 1, T0 + n))
    for p in range(3):
        for t in range(3):
            token = hashlib.sha256(f"token {p} {t}".encode()).hexdigest()
            k.execute("INSERT INTO token VALUES (?, ?, ?, ?)", (f"thr_{p}_{t}", "sha256:" + hashlib.sha256(token.encode()).hexdigest(), token.encode()[::-1], T0))
    k.execute("COMMIT")
    k.close()

    tr = connect(os.path.join(data, "transcripts.db"))
    tr.executescript("""
        BEGIN;
        CREATE TABLE thread (thread TEXT PRIMARY KEY, last_seq INTEGER NOT NULL);
        CREATE TABLE piece (t TEXT NOT NULL, seq INTEGER NOT NULL, at INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY (t, seq)) WITHOUT ROWID;
    """)
    for p in range(3):
        for t in range(3):
            thread = f"thr_{p}_{t}"
            for s in range(1, 61):
                tr.execute("INSERT INTO piece VALUES (?, ?, ?, ?)", (thread, s, T0 + s, json.dumps({"text": f"step {s} of {thread}: " + "words " * 20})))
            tr.execute("INSERT INTO thread VALUES (?, ?)", (thread, 60))
    tr.execute("PRAGMA user_version = 1")
    tr.execute("COMMIT")
    tr.close()

    se = connect(os.path.join(data, "sessions.db"))
    se.executescript("""
        BEGIN;
        CREATE TABLE session (source TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL, changed INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY (source, id));
    """)
    for n in range(80):
        se.execute("INSERT INTO session VALUES (?, ?, ?, ?, ?)", ("/sessions", f"s{n:03d}", f"Session {n}", T0 - n * 60_000, f"the lighthouse keeper's log {n}: " + "notes " * 50))
    se.execute("COMMIT")
    se.close()

    u = connect(os.path.join(data, "usage.db"))
    u.executescript("""
        BEGIN;
        CREATE TABLE request (id INTEGER PRIMARY KEY, rid TEXT UNIQUE, at INTEGER NOT NULL, thread TEXT, model TEXT NOT NULL, tokens_in INTEGER NOT NULL, tokens_out INTEGER NOT NULL);
        CREATE TABLE daily (day TEXT NOT NULL, model TEXT NOT NULL, tokens INTEGER NOT NULL, PRIMARY KEY (day, model));
    """)
    for n in range(300):
        u.execute("INSERT INTO request (rid, at, thread, model, tokens_in, tokens_out) VALUES (?, ?, ?, ?, ?, ?)", (f"req_{n}", T0 + n * 1000, f"thr_{n % 3}_{n % 3}", ["model-a", "model-b"][n % 2], 100 + n, 200 + n))
    for d in range(30):
        for m in ["model-a", "model-b"]:
            u.execute("INSERT INTO daily VALUES (?, ?, ?)", (f"2026-11-{d + 1:02d}", m, 10_000 + d))
    u.execute("COMMIT")
    u.close()

    with open(os.path.join(data, "local.key"), "w") as f:
        f.write(hashlib.sha256(b"local key").hexdigest())
    fd = os.open(os.path.join(data, "master.key"), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    os.write(fd, hashlib.sha256(b"master key").hexdigest().encode())
    os.close(fd)


def tables(conn):
    return [r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]


def columns(conn, table):
    return [r[1] for r in conn.execute(f'PRAGMA table_info("{table}")')]


def rows(conn, table, cols):
    quoted = ", ".join(f'"{c}"' for c in cols)
    out = [json.dumps([v.hex() if isinstance(v, bytes) else v for v in row]) for row in conn.execute(f'SELECT {quoted} FROM "{table}"')]
    out.sort()
    return out


def state_of(conn, like=None):
    """Every table's columns and rows (only `like`'s columns, where given),
    with the file's schema version and integrity."""
    out = {"user_version": conn.execute("PRAGMA user_version").fetchone()[0], "integrity": conn.execute("PRAGMA integrity_check").fetchone()[0], "tables": {}}
    for table in tables(conn):
        cols = (like or {}).get(table) or columns(conn, table)
        got = rows(conn, table, cols)
        out["tables"][table] = {"columns": cols, "count": len(got), "digest": hashlib.sha256("\n".join(got).encode()).hexdigest(), "rows": got}
    return out


def digest(data, conns=None, tick=None):
    """What every database holds, as one JSON value (rows left out). `tick`
    is called after each database, as a hub says it is advancing."""
    out = {}
    for name in DBS:
        path = os.path.join(data, name)
        if conns is not None:
            conn = conns[name]
        elif os.path.exists(path):
            conn = sqlite3.connect(path, isolation_level=None, timeout=10)
        else:
            continue
        s = state_of(conn)
        if conns is None:
            conn.close()
        out[name] = {"user_version": s["user_version"], "integrity": s["integrity"], "tables": {t: {"count": v["count"], "digest": v["digest"]} for t, v in s["tables"].items()}}
        if tick is not None:
            tick()
    for name in ["local.key", "master.key"]:
        path = os.path.join(data, name)
        if os.path.exists(path):
            out[name] = hashlib.sha256(open(path, "rb").read()).hexdigest()
    return out


def compare(pre, post):
    """Every row the hub had before (`pre`, a folder copied aside) is in the
    hub's folder now (`post`), read with the columns it had then."""
    import shutil, tempfile
    scratch = tempfile.mkdtemp(prefix="pill-live-compare-")
    out = {}
    try:
        for name in DBS:
            if not os.path.exists(os.path.join(pre, name)):
                continue
            for suffix in ["", "-wal", "-shm"]:
                if os.path.exists(os.path.join(pre, name + suffix)):
                    shutil.copy2(os.path.join(pre, name + suffix), os.path.join(scratch, name + suffix))
            a = sqlite3.connect(os.path.join(scratch, name), isolation_level=None)
            before = state_of(a)
            a.close()
            b = sqlite3.connect(os.path.join(post, name), isolation_level=None, timeout=10)
            after = state_of(b, {t: v["columns"] for t, v in before["tables"].items()})
            b.close()
            report = {"before_version": before["user_version"], "after_version": after["user_version"], "integrity": after["integrity"], "before_integrity": before["integrity"], "tables": {}}
            for table, had in before["tables"].items():
                now = after["tables"].get(table)
                if now is None:
                    report["tables"][table] = {"missing": had["count"], "extra": 0, "gone": True}
                    continue
                have = set(now["rows"])
                kept = set(had["rows"])
                report["tables"][table] = {"missing": len(kept - have), "extra": len(have - kept), "before": had["count"], "after": now["count"]}
            out[name] = report
    finally:
        shutil.rmtree(scratch, ignore_errors=True)
    return out


def crash_journal(data):
    """A newer build on a database in rollback-journal mode: one step
    committed, the next cut off half way, its hot journal left behind."""
    conn = sqlite3.connect(os.path.join(data, "record.db"), isolation_level=None)
    conn.execute("PRAGMA journal_mode = DELETE")
    conn.execute("BEGIN IMMEDIATE")
    conn.execute("ALTER TABLE item ADD COLUMN priority INTEGER NOT NULL DEFAULT 0")
    conn.execute("INSERT INTO item (id, outcome, title, state) VALUES ('itm_from_the_new_build', 'out_0_0', 'Written by the new build', 'open')")
    conn.execute(f"PRAGMA user_version = {NEW_SCHEMA}")
    conn.execute("COMMIT")
    # A small page cache: the rewrite spills into the database file before
    # it commits, as a large one does, so the journal it leaves is hot.
    conn.execute("PRAGMA cache_size = 2")
    conn.execute("BEGIN IMMEDIATE")
    conn.execute("UPDATE item SET title = title || ' (rewritten)', priority = 7")
    conn.execute("UPDATE events SET detail = detail || ' rewritten by the new build'")
    conn.execute("DELETE FROM board_post WHERE seq % 2 = 0")
    # Cut off: no commit, no rollback, no close.
    os._exit(9)


def crash_wal(data):
    """The same in WAL mode: a step committed into the -wal (never
    checkpointed), the next cut off half way."""
    conn = connect(os.path.join(data, "record.db"), autocheckpoint=False)
    conn.execute("BEGIN IMMEDIATE")
    conn.execute("ALTER TABLE item ADD COLUMN priority INTEGER NOT NULL DEFAULT 0")
    conn.execute("INSERT INTO item (id, outcome, title, state) VALUES ('itm_from_the_new_build', 'out_0_0', 'Written by the new build', 'open')")
    conn.execute(f"PRAGMA user_version = {NEW_SCHEMA}")
    conn.execute("COMMIT")
    conn.execute("BEGIN IMMEDIATE")
    conn.execute("UPDATE events SET detail = detail || ' rewritten by the new build'")
    os._exit(9)


if len(sys.argv) > 1 and sys.argv[1] == "self-check":
    print(json.dumps({"ok": True, "version": VERSION})); sys.exit(0)
if len(sys.argv) > 1 and sys.argv[1] == "gateway":
    open(os.path.join(os.environ["PILL_HUB_DATA"], "gateway-stopped"), "w").write(VERSION); sys.exit(0)
if len(sys.argv) > 2 and sys.argv[1] == "seed":
    seed(sys.argv[2]); sys.exit(0)
if len(sys.argv) > 2 and sys.argv[1] == "digest":
    print(json.dumps(digest(sys.argv[2]), sort_keys=True)); sys.exit(0)
if len(sys.argv) > 2 and sys.argv[1] == "digest-copy":
    import shutil, tempfile
    scratch = tempfile.mkdtemp(prefix="pill-live-digest-")
    for name in os.listdir(sys.argv[2]):
        if name.endswith((".db", ".db-wal", ".db-shm", ".db-journal", ".key")):
            shutil.copy2(os.path.join(sys.argv[2], name), os.path.join(scratch, name))
    print(json.dumps(digest(scratch), sort_keys=True))
    shutil.rmtree(scratch, ignore_errors=True)
    sys.exit(0)
if len(sys.argv) > 3 and sys.argv[1] == "compare":
    print(json.dumps(compare(sys.argv[2], sys.argv[3]), sort_keys=True)); sys.exit(0)
if len(sys.argv) > 3 and sys.argv[1] == "journal-mode":
    conn = sqlite3.connect(sys.argv[2], isolation_level=None)
    print(conn.execute(f"PRAGMA journal_mode = {sys.argv[3]}").fetchone()[0])
    conn.close()
    sys.exit(0)
if len(sys.argv) > 2 and sys.argv[1] == "crash-journal":
    crash_journal(sys.argv[2])
if len(sys.argv) > 2 and sys.argv[1] == "crash-wal":
    crash_wal(sys.argv[2])
if len(sys.argv) < 2 or sys.argv[1] != "run":
    print("usage: run | seed <dir> | digest <dir> | compare <pre> <post>", file=sys.stderr); sys.exit(2)

# ------------------------------------------------------------------ the hub
data = os.environ["PILL_HUB_DATA"]
open(os.path.join(data, "hub.pid"), "w").write(str(os.getpid()))
pipe = os.fdopen(int(os.environ["PILL_HUB_STATUS_FD"]), "w", buffering=1)


def say(**k):
    pipe.write(json.dumps(k) + "\n"); pipe.flush()


def note(name, value):
    with open(os.path.join(data, name), "a") as f:
        f.write(json.dumps(value, sort_keys=True) + "\n")


listener = socket.socket(fileno=int(os.environ["PILL_HUB_CLIENTS_FD"]))
say(phase="booting", part="record")
conns = {name: connect(os.path.join(data, name), autocheckpoint=False) for name in DBS}
# As the real hub does, it says it is advancing between its heavy steps:
# the stall window measures silence, not work.
say(phase="booting", kind="tick")
# What the folder held when this build started, before it wrote anything.
note("boots.jsonl", {"version": VERSION, "digest": digest(data, conns, tick=lambda: say(phase="booting", kind="tick"))})
schema = conns["record.db"].execute("PRAGMA user_version").fetchone()[0]
supported = OLD_SCHEMA if VERSION == "0.1.0" else NEW_SCHEMA
if schema > supported:
    # As the real hub does: a record from a newer build is never opened.
    print(f"record.db is at schema {schema}, newer than {supported}", file=sys.stderr)
    sys.exit(2)

if schema < supported:
    r = conns["record.db"]
    say(phase="migrating_schema", step=1, total=2, to=NEW_SCHEMA)
    tick = lambda: say(phase="migrating_schema", step=1, total=2, kind="tick")
    r.execute("BEGIN IMMEDIATE")
    r.execute("ALTER TABLE item ADD COLUMN priority INTEGER NOT NULL DEFAULT 0")
    tick()
    r.execute("UPDATE item SET priority = length(title) % 5")
    tick()
    r.execute("CREATE TABLE item_label (item TEXT NOT NULL, label TEXT NOT NULL, PRIMARY KEY (item, label)) WITHOUT ROWID")
    r.execute("INSERT INTO item_label SELECT id, state FROM item")
    tick()
    r.execute("CREATE TABLE event_kind (seq INTEGER PRIMARY KEY, kind TEXT NOT NULL)")
    r.execute("INSERT INTO event_kind SELECT seq, kind FROM events")
    tick()
    r.execute("CREATE INDEX event_kind_kind ON event_kind(kind)")
    tick()
    started = time.time()
    while time.time() - started < MIGRATE_S:
        # A long step that says it is advancing.
        say(phase="migrating_schema", step=1, total=2, kind="tick"); time.sleep(0.1)
    if MODE == "crash":
        # Committed into the -wal, never checkpointed; the other databases
        # written too; a database of its own made; then killed half way
        # through another write.
        r.execute(f"PRAGMA user_version = {NEW_SCHEMA}")
        r.execute("COMMIT")
        conns["transcripts.db"].execute("INSERT INTO piece VALUES ('thr_0_0', 999, 1, 'written by the release that crashed')")
        conns["usage.db"].execute("DELETE FROM daily")
        conns["usage.db"].execute("INSERT INTO request (rid, at, thread, model, tokens_in, tokens_out) VALUES ('req_crashed', 1, NULL, 'model-new', 1, 1)")
        newer = connect(os.path.join(data, "newer.db"))
        newer.execute("CREATE TABLE made_by_the_new_release (n INTEGER)")
        newer.execute("INSERT INTO made_by_the_new_release VALUES (1)")
        conns["keys.db"].execute("BEGIN IMMEDIATE")
        conns["keys.db"].execute("DELETE FROM secret")
        conns["record.db"].execute("BEGIN IMMEDIATE")
        conns["record.db"].execute("UPDATE events SET detail = 'overwritten'")
        os._exit(3)
    r.execute(f"PRAGMA user_version = {NEW_SCHEMA}")
    r.execute("COMMIT")
    say(phase="migrating_schema", step=2, total=2, to=NEW_SCHEMA)
    t = conns["transcripts.db"]
    t.execute("BEGIN IMMEDIATE")
    t.execute("CREATE INDEX IF NOT EXISTS piece_at ON piece(at)")
    t.execute("PRAGMA user_version = 2")
    t.execute("COMMIT")
    say(phase="migrating_schema", step=2, total=2, kind="tick")
    if MODE in ("stall", "unhealthy"):
        # The migrated pages reach the database files themselves.
        for conn in conns.values():
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            say(phase="migrating_schema", step=2, total=2, kind="tick")
    if MODE == "stall":
        # Then silence: only the stall window ends it.
        time.sleep(3600)

say(phase="binding")
say(phase="healthy")
last, wrote, n = 0, 0, 0
while True:
    if time.time() - last > 0.3:
        say(phase="healthy", kind="beat"); last = time.time()
    if time.time() - wrote > 0.2:
        # Live writes, as turns and the gateway make them.
        n += 1
        conns["usage.db"].execute("INSERT INTO request (rid, at, thread, model, tokens_in, tokens_out) VALUES (?, ?, 'thr_0_0', 'model-a', 1, 2)", (f"live_{VERSION}_{os.getpid()}_{n}", int(time.time() * 1000)))
        conns["transcripts.db"].execute("INSERT INTO piece VALUES (?, ?, ?, 'a live piece')", (f"thr_live_{VERSION}_{os.getpid()}", n, int(time.time() * 1000)))
        wrote = time.time()
    if os.path.exists(os.path.join(data, "ask-swap")):
        os.remove(os.path.join(data, "ask-swap"))
        os.makedirs(os.path.join(data, "upgrade"), exist_ok=True)
        staged = os.path.join(os.environ["INSTALL"], ".staging-" + os.environ["TO"])
        # What the folder holds as this build stops: the state an upgrade
        # must keep, or a rollback put back exactly.
        note("exits.jsonl", {"version": VERSION, "digest": digest(data, conns)})
        json.dump({"version": os.environ["TO"], "from": VERSION, "staged": staged}, open(os.path.join(data, "upgrade", "request.json"), "w"))
        say(phase="updating", to=os.environ["TO"])
        # Stops without a checkpoint: the last rows are only in the -wal.
        os._exit(76)
    ready, _, _ = select.select([listener], [], [], 0.05)
    if not ready:
        continue
    try:
        conn, _ = listener.accept()
    except (BlockingIOError, InterruptedError):
        continue
    conn.setblocking(True); conn.settimeout(2)
    try:
        head = conn.recv(4096).decode(errors="replace")
        path = head.split(" ")[1] if " " in head else "/"
        if path.startswith("/healthz"):
            ok = MODE != "unhealthy"
            body = json.dumps({"ok": ok, "phase": "healthy", "version": VERSION})
            status = "200 OK" if ok else "503 Service Unavailable"
        else:
            body = "hub " + VERSION; status = "200 OK"
        conn.sendall(("HTTP/1.1 %s\r\ncontent-length: %d\r\nconnection: close\r\n\r\n%s" % (status, len(body), body)).encode())
    except Exception:
        pass
    conn.close()
"##;

fn write_hub(path: &Path, version: &str, mode: &str, migrate_s: f64) {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).unwrap();
    }
    let text = HUB.replace("@VERSION@", version).replace("@MODE@", mode).replace("@MIGRATE_S@", &migrate_s.to_string());
    std::fs::write(path, text).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

/// The stand-in's own commands (`seed`, `digest`, `compare`, ...), run
/// with Python's SQLite: real reads of the real files.
fn py(script: &Path, args: &[&dyn AsRef<std::ffi::OsStr>]) -> std::process::Output {
    let mut command = Command::new("python3");
    command.arg(script);
    for arg in args {
        command.arg(arg);
    }
    command.stdin(Stdio::null()).output().expect("python3 runs")
}

fn py_json(script: &Path, args: &[&dyn AsRef<std::ffi::OsStr>]) -> Value {
    let out = py(script, args);
    assert!(out.status.success(), "{:?}: {}", out.status, String::from_utf8_lossy(&out.stderr));
    serde_json::from_slice(&out.stdout).unwrap_or_else(|err| panic!("{err}: {}", String::from_utf8_lossy(&out.stdout)))
}

/// How long anything a test waits for may take: only a hub or a watchdog
/// that never does it takes this long, however slow its disk (a snapshot
/// alone took 10 s on one that takes half a second to sync).
const WITHIN: Duration = Duration::from_secs(120);

const DBS: [&str; 5] = ["record.db", "keys.db", "transcripts.db", "sessions.db", "usage.db"];

/// Every database of a digest passes `PRAGMA integrity_check`.
fn assert_whole(digest: &Value, what: &str) {
    for name in DBS {
        assert_eq!(digest[name]["integrity"], "ok", "{what}: {name}: {}", digest[name]);
    }
    for key in ["local.key", "master.key"] {
        assert!(digest[key].is_string(), "{what}: {key} is there: {digest}");
    }
}

struct Lane {
    dir: PathBuf,
    install: PathBuf,
    data: PathBuf,
    /// The same script, run as the inspector.
    inspect: PathBuf,
    /// The clients' address the watchdog bound (port 0: the system's
    /// pick), read from its `watchdog.json` once it is up.
    address: String,
    child: Option<Child>,
}

impl Drop for Lane {
    fn drop(&mut self) {
        if let Some(child) = self.child.as_mut() {
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Some(pid) = self.hub_pid() {
            // SAFETY: the stand-in hub this test started.
            unsafe {
                libc::kill(pid, libc::SIGKILL);
            }
        }
        if !std::thread::panicking() {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }
}

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("pill-watchdog-live-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

impl Lane {
    /// The old hub (`0.1.0`) in place on a folder of five populated
    /// databases, and the new release (`0.2.0`, in `new_mode`) staged
    /// beside it. Nothing running yet.
    fn new(name: &str, new_mode: &str, new_migrate_s: f64) -> Lane {
        let dir = scratch(name);
        let (install, data) = (dir.join("bin"), dir.join("data"));
        let inspect = dir.join("inspect.py");
        write_hub(&inspect, "inspect", "none", 0.0);
        let seeded = py(&inspect, &[&"seed", &data]);
        assert!(seeded.status.success(), "seed: {}", String::from_utf8_lossy(&seeded.stderr));
        write_hub(&install.join("pill-hub"), "0.1.0", "good", 0.0);
        std::fs::write(install.join("pill-node"), "old node").unwrap();
        write_hub(&install.join(".staging-0.2.0/pill-hub"), "0.2.0", new_mode, new_migrate_s);
        std::fs::write(install.join(".staging-0.2.0/pill-node"), "new node").unwrap();
        Lane { dir, install, data, inspect, address: String::new(), child: None }
    }

    /// Starts the watchdog, and reads the address it bound. A port picked
    /// here and let go could be taken by another test's watchdog before
    /// this one binds it: the watchdog binds port 0 and says what it got.
    fn spawn(&mut self, stall_ms: u64) {
        let log = std::fs::OpenOptions::new().create(true).append(true).open(self.dir.join("watchdog.log")).unwrap();
        let _ = std::fs::remove_file(self.data.join("watchdog.json"));
        let child = Command::new(env!("CARGO_BIN_EXE_pill-watchdog"))
            .args(["--data"])
            .arg(&self.data)
            .args(["--clients", "127.0.0.1:0"])
            .env("PILL_WATCHDOG_INSTALL", &self.install)
            .env("PILL_WATCHDOG_STALL_MS", stall_ms.to_string())
            .env("PILL_WATCHDOG_PROBATION_MS", "600")
            .env("INSTALL", &self.install)
            .env("TO", "0.2.0")
            .env_remove("PILL_HUB_APP")
            .env_remove("PILL_HUB_PLUGINS")
            .stdin(Stdio::null())
            .stdout(log.try_clone().unwrap())
            .stderr(log)
            .spawn()
            .unwrap();
        let pid = child.id() as i64;
        self.child = Some(child);
        let deadline = Instant::now() + WITHIN;
        loop {
            let info: Option<serde_json::Value> = std::fs::read(self.data.join("watchdog.json")).ok().and_then(|b| serde_json::from_slice(&b).ok());
            if let Some(clients) = info.filter(|w| w["pid"].as_i64() == Some(pid)).and_then(|w| w["clients"].as_str().map(str::to_owned)) {
                self.address = clients;
                return;
            }
            assert!(self.child.as_mut().unwrap().try_wait().unwrap().is_none(), "the watchdog exited before it was up\n{}", self.log());
            assert!(Instant::now() < deadline, "no watchdog.json in {WITHIN:?}\n{}", self.log());
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// The old hub up and writing on its populated folder.
    fn start(name: &str, new_mode: &str, new_migrate_s: f64, stall_ms: u64) -> Lane {
        let mut lane = Lane::new(name, new_mode, new_migrate_s);
        lane.spawn(stall_ms);
        lane.wait_for("the old hub", WITHIN, |body| body == "hub 0.1.0");
        // Live writes land in the -wal while it runs.
        std::thread::sleep(Duration::from_millis(800));
        lane
    }

    fn hub_pid(&self) -> Option<i32> {
        std::fs::read_to_string(self.data.join("hub.pid")).ok()?.trim().parse().ok()
    }

    fn get(&self, path: &str) -> Option<(u16, String)> {
        let mut stream = TcpStream::connect_timeout(&self.address.parse().unwrap(), Duration::from_secs(2)).ok()?;
        stream.set_read_timeout(Some(Duration::from_secs(3))).ok()?;
        stream.write_all(format!("GET {path} HTTP/1.1\r\nhost: hub\r\nconnection: close\r\n\r\n").as_bytes()).ok()?;
        let mut all = Vec::new();
        let _ = stream.read_to_end(&mut all);
        let text = String::from_utf8_lossy(&all).into_owned();
        let (head, body) = text.split_once("\r\n\r\n")?;
        Some((head.split_whitespace().nth(1)?.parse().ok()?, body.to_owned()))
    }

    fn wait_for(&self, what: &str, within: Duration, ok: impl Fn(&str) -> bool) {
        let deadline = Instant::now() + within;
        while Instant::now() < deadline {
            if self.get("/").is_some_and(|(_, body)| ok(&body)) {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        panic!("{what}: not seen in {within:?}\n{}", self.log());
    }

    fn log(&self) -> String {
        std::fs::read_to_string(self.dir.join("watchdog.log")).unwrap_or_default()
    }

    fn ask_swap(&self) {
        std::fs::write(self.data.join("ask-swap"), "").unwrap();
    }

    fn file(&self, name: &str) -> Value {
        let path = self.data.join(name);
        let deadline = Instant::now() + WITHIN;
        while Instant::now() < deadline {
            if let Ok(bytes) = std::fs::read(&path) {
                if let Ok(value) = serde_json::from_slice(&bytes) {
                    return value;
                }
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        panic!("no {name}\n{}", self.log());
    }

    /// The lines of a `.jsonl` the stand-in keeps beside the databases
    /// (never one of them: the watchdog neither copies nor restores it).
    fn notes(&self, name: &str) -> Vec<Value> {
        std::fs::read_to_string(self.data.join(name)).unwrap_or_default().lines().filter_map(|line| serde_json::from_str(line).ok()).collect()
    }

    /// What the databases held as the old hub stopped for the swap, read
    /// by the old hub itself on its own connections.
    fn before_swap(&self) -> Value {
        let exits = self.notes("exits.jsonl");
        let last = exits.last().unwrap_or_else(|| panic!("the old hub said nothing as it stopped\n{}", self.log()));
        assert_eq!(last["version"], "0.1.0");
        last["digest"].clone()
    }

    /// What the old hub found as it started again after the new release
    /// was rolled back, before it wrote anything: its first start after the
    /// new release's. Not counted from the first start: on a loaded box the
    /// old hub may have been started more than once before the swap.
    fn old_boot_after_rollback(&self) -> Value {
        let deadline = Instant::now() + WITHIN;
        loop {
            let boots = self.notes("boots.jsonl");
            if let Some(new) = boots.iter().rposition(|b| b["version"] == "0.2.0") {
                if let Some(old) = boots[new..].iter().find(|b| b["version"] == "0.1.0") {
                    return old["digest"].clone();
                }
            }
            let versions: Vec<&Value> = boots.iter().map(|b| &b["version"]).collect();
            assert!(Instant::now() < deadline, "the old hub did not start again after the new release: {versions:?}\n{}", self.log());
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    fn digest(&self, dir: &Path) -> Value {
        py_json(&self.inspect, &[&"digest", &dir])
    }

    /// A folder's databases read from a copy, so reading leaves it as it is.
    fn digest_copy(&self, dir: &Path) -> Value {
        py_json(&self.inspect, &[&"digest-copy", &dir])
    }
}

/// After a rollback: the old binaries, the old hub up again, the old
/// databases exactly as the old hub left them (rows, schema versions,
/// keys) and whole, and the failed run's files kept aside. Answers the
/// failed run's folder.
fn rolled_back(lane: &Lane, reason: &str) -> PathBuf {
    let last = lane.file("upgrade/last.json");
    assert_eq!(last["result"], "rolled_back", "{last}\n{}", lane.log());
    assert!(last["reason"].as_str().unwrap_or_default().contains(reason), "{last}");
    assert_eq!(last["problems"], json!([]), "{last}");
    assert_eq!((last["from"].clone(), last["to"].clone()), (json!("0.1.0"), json!("0.2.0")), "{last}");
    lane.wait_for("the old hub again", WITHIN, |body| body == "hub 0.1.0");
    assert_eq!(std::fs::read_to_string(lane.install.join("pill-node")).unwrap(), "old node");
    assert!(!lane.install.join("pill-node.prev").exists() && !lane.install.join("pill-hub.prev").exists());
    assert!(!lane.data.join("upgrade/pending.json").exists());

    // The new release did run and touch the databases.
    assert!(lane.notes("boots.jsonl").iter().any(|b| b["version"] == "0.2.0"), "{}", lane.log());

    // What the old hub found on its first start after the rollback, before
    // writing anything, is exactly what it left when it stopped: every row
    // of every table of the five databases, their schema versions (record
    // 3, not the 4 the release migrated to), and the key files. A -wal or
    // -shm the failed run left beside a restored database would show here.
    let before = lane.before_swap();
    let after = lane.old_boot_after_rollback();
    assert_whole(&before, "before the swap");
    assert_whole(&after, "after the rollback");
    assert_eq!(after["record.db"]["user_version"], 3, "{after}");
    for name in DBS {
        assert_eq!(after[name], before[name], "{name} is not as the old hub left it");
    }
    assert_eq!(after, before);

    // The snapshot holds what the old hub left, the rows it wrote last
    // (only in its -wal) included.
    let snap = lane.data.join("backups/pre-0.2.0");
    assert_eq!(lane.digest_copy(&snap), before, "the snapshot is the folder as the old hub left it");
    assert!(std::fs::metadata(snap.join("usage.db-wal")).map(|m| m.len() > 0).unwrap_or(false), "the old hub's last writes were only in its -wal");

    let kept = PathBuf::from(last["kept"].as_str().unwrap_or_else(|| panic!("{last}")));
    assert!(kept.file_name().unwrap().to_str().unwrap().starts_with("failed-0.2.0-"), "{}", kept.display());
    for name in DBS {
        assert!(kept.join(name).exists(), "the failed run's {name} is kept: {}", kept.display());
    }
    kept
}

/// A release that migrates the record of a live hub (five populated
/// databases, the last rows written only in their -wal) keeps every row:
/// the snapshot is exactly the folder the old hub left, the new hub says
/// each step of its migration while the address holds, comes up healthy,
/// and every database is whole, the record at the new schema version, and
/// every row of every table the old hub had is still there.
#[test]
fn a_release_that_migrates_live_databases_keeps_every_row() {
    // The migration takes 9 s and the stall window is 6 s: its ticks are
    // what keep the new hub alive. It ticks between its heavy steps too, so
    // no silence comes near the window on a loaded box, nor on a disk that
    // takes half a second to sync.
    let lane = Lane::start("good", "good", 9.0, 6_000);
    lane.ask_swap();
    let deadline = Instant::now() + WITHIN;
    let mut migrating = false;
    while Instant::now() < deadline {
        match lane.get("/") {
            Some((200, body)) if body == "hub 0.2.0" => break,
            Some(_) => {}
            None => panic!("the clients' address went dark mid-swap\n{}", lane.log()),
        }
        if let Some((503, body)) = lane.get("/healthz") {
            migrating |= body.contains("migrating_schema") && body.contains("\"total\":2");
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    assert!(migrating, "/healthz said the migration's step\n{}", lane.log());
    lane.wait_for("the new hub", WITHIN, |body| body == "hub 0.2.0");
    let last = lane.file("upgrade/last.json");
    assert_eq!(last["result"], "done", "{last}\n{}", lane.log());
    assert_eq!((last["from"].clone(), last["to"].clone()), (json!("0.1.0"), json!("0.2.0")), "{last}");
    assert_eq!(lane.file("upgrade/healthy.json")["version"], "0.2.0");

    let before = lane.before_swap();
    assert_whole(&before, "before the swap");
    assert_eq!(before["record.db"]["user_version"], 3);
    let snap = lane.data.join("backups/pre-0.2.0");
    assert_eq!(lane.digest_copy(&snap), before, "the snapshot is the folder as the old hub left it");
    assert!(std::fs::metadata(snap.join("usage.db-wal")).map(|m| m.len() > 0).unwrap_or(false), "the old hub's last writes were only in its -wal");

    // The new hub runs on: its folder is whole, and holds every row the
    // old hub had, read with the columns it had.
    let now = lane.digest(&lane.data);
    assert_whole(&now, "after the upgrade");
    assert_eq!(now["record.db"]["user_version"], 4, "the record was migrated");
    assert_eq!(now["transcripts.db"]["user_version"], 2);
    assert!(now["record.db"]["tables"]["event_kind"]["count"] == before["record.db"]["tables"]["events"]["count"], "the new table was backfilled from every event: {now}");
    let compared = py_json(&lane.inspect, &[&"compare", &snap, &lane.data]);
    for name in DBS {
        let report = &compared[name];
        assert_eq!(report["integrity"], "ok", "{name}: {report}");
        for (table, counts) in report["tables"].as_object().unwrap_or_else(|| panic!("{name}: {report}")) {
            assert_eq!(counts["missing"], 0, "{name}.{table} lost rows: {counts}");
            if matches!(name, "record.db" | "keys.db" | "sessions.db") {
                assert_eq!(counts["extra"], 0, "{name}.{table} changed rows: {counts}");
            }
        }
    }
    assert_eq!(compared["record.db"]["before_version"], 3);
    assert_eq!(compared["record.db"]["after_version"], 4);
    // Every key file as it was.
    assert_eq!(now["local.key"], before["local.key"]);
    assert_eq!(now["master.key"], before["master.key"]);
}

/// A release that crashes in the middle of its migration, having
/// committed a step into record.db's -wal, written transcripts.db and
/// usage.db, made a database of its own and begun another write, is put
/// back: all five databases and the key files exactly as the old hub left
/// them, no -wal, -shm or database of the failed run left in the folder,
/// the failed run's files kept aside, and the old hub up again.
#[test]
fn a_release_that_crashes_mid_migration_is_put_back_to_the_exact_databases() {
    // It ends by itself: the stall window only has to outlast its slowest
    // step on a loaded box.
    let lane = Lane::start("crash", "crash", 0.3, 30_000);
    lane.ask_swap();
    let kept = rolled_back(&lane, "before it was healthy");
    // What would have spoilt the restored record had it stayed: the failed
    // run's -wal, holding schema 4 and its rows.
    assert!(std::fs::metadata(kept.join("record.db-wal")).map(|m| m.len() > 0).unwrap_or(false), "the failed run's -wal is kept: {}", kept.display());
    assert!(kept.join("newer.db").exists(), "the database the failed run made is kept aside");
    assert!(!lane.data.join("newer.db").exists() && !lane.data.join("newer.db-wal").exists(), "and not left in the folder");
    let failed = lane.digest_copy(&kept);
    assert_eq!(failed["record.db"]["user_version"], 4, "the failed run had migrated: {failed}");
}

/// A release that migrates every database (the migrated pages checkpointed
/// into the files themselves) and then says nothing is stopped at the
/// stall window and put back to the old schema and rows.
#[test]
fn a_release_that_goes_silent_after_migrating_is_put_back() {
    // Long enough that no step of either hub before that silence is taken for
    // it on a slow disk.
    let lane = Lane::start("stall", "stall", 0.0, 8_000);
    lane.ask_swap();
    let kept = rolled_back(&lane, "said nothing");
    let failed = lane.digest_copy(&kept);
    assert_eq!(failed["record.db"]["user_version"], 4, "{failed}");
    assert_eq!(failed["transcripts.db"]["user_version"], 2, "{failed}");
}

/// A release that migrates every database and comes up, but whose
/// `/healthz` fails at the end of its probation, is put back to the old
/// schema and rows.
#[test]
fn a_release_whose_healthz_fails_after_migrating_is_put_back() {
    let lane = Lane::start("unhealthy", "unhealthy", 0.0, 30_000);
    lane.ask_swap();
    let kept = rolled_back(&lane, "/healthz");
    let failed = lane.digest_copy(&kept);
    assert_eq!(failed["record.db"]["user_version"], 4, "{failed}");
}

/// A folder with the stand-in's script beside it, seeded.
fn seeded(name: &str) -> (PathBuf, PathBuf, PathBuf) {
    let dir = scratch(name);
    let script = dir.join("inspect.py");
    write_hub(&script, "inspect", "none", 0.0);
    let data = dir.join("data");
    let out = py(&script, &[&"seed", &data]);
    assert!(out.status.success(), "seed: {}", String::from_utf8_lossy(&out.stderr));
    (dir, script, data)
}

/// A database in rollback-journal mode (SQLite stays in it, silently, where
/// WAL cannot be used): a release that committed a step and was cut off
/// half way through the next leaves a hot `-journal`. The rollback moves
/// it aside with the database it belongs to: left beside the restored
/// record, SQLite would play it back onto it on the next open, bringing
/// back the failed run's schema and rows and breaking its indexes.
#[test]
fn a_hot_journal_left_by_a_failed_release_never_reaches_the_restored_database() {
    let (dir, script, data) = seeded("journal");
    let mode = py(&script, &[&"journal-mode", &data.join("record.db"), &"DELETE"]);
    assert_eq!(String::from_utf8_lossy(&mode.stdout).trim(), "delete", "{}", String::from_utf8_lossy(&mode.stderr));
    let before = py_json(&script, &[&"digest", &data]);
    assert_whole(&before, "seeded");

    let snap = pill_watchdog::snapshot(&data, "0.2.0").unwrap();
    let crashed = py(&script, &[&"crash-journal", &data]);
    assert_eq!(crashed.status.code(), Some(9), "{}", String::from_utf8_lossy(&crashed.stderr));
    let journal = data.join("record.db-journal");
    assert!(std::fs::metadata(&journal).map(|m| m.len() > 0).unwrap_or(false), "the cut-off write left a hot journal");

    let kept = pill_watchdog::restore(&data, &snap, "0.2.0").unwrap();
    // Opened as the old hub would open it: a journal left beside it is
    // played back now.
    let after = py_json(&script, &[&"digest", &data]);
    assert_eq!(after["record.db"]["integrity"], "ok", "the restored record is whole: {}", after["record.db"]);
    assert_eq!(after["record.db"]["user_version"], 3, "the restored record is at the old schema: {}", after["record.db"]);
    assert_whole(&after, "restored");
    assert_eq!(after, before, "the restored folder is exactly the one snapshotted");
    assert!(!journal.exists(), "the failed run's journal is not left beside the restored record");
    assert!(kept.join("record.db-journal").exists(), "it is kept with the database it belongs to");
    let _ = std::fs::remove_dir_all(&dir);
}

/// The same in WAL mode: the failed run's -wal (a committed step, never
/// checkpointed, and half of another) and -shm never reach the restored
/// record, which had no -wal when it was snapshotted.
#[test]
fn a_wal_left_by_a_failed_release_never_reaches_the_restored_database() {
    let (dir, script, data) = seeded("wal");
    for suffix in ["-wal", "-shm"] {
        assert!(!data.join(format!("record.db{suffix}")).exists(), "the seeded record was closed cleanly");
    }
    let before = py_json(&script, &[&"digest", &data]);
    let snap = pill_watchdog::snapshot(&data, "0.2.0").unwrap();
    let crashed = py(&script, &[&"crash-wal", &data]);
    assert_eq!(crashed.status.code(), Some(9), "{}", String::from_utf8_lossy(&crashed.stderr));
    assert!(std::fs::metadata(data.join("record.db-wal")).map(|m| m.len() > 0).unwrap_or(false), "the cut-off run left its -wal");

    let kept = pill_watchdog::restore(&data, &snap, "0.2.0").unwrap();
    assert!(kept.join("record.db-wal").exists());
    let after = py_json(&script, &[&"digest", &data]);
    assert_eq!(after["record.db"]["user_version"], 3, "{after}");
    assert_eq!(after, before);
    let _ = std::fs::remove_dir_all(&dir);
}
