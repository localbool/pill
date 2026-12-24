//! `files-walls`: a node's reads and listings held to sealed compartments'
//! walls (`pill_files::Walls`, `read_unrestricted_walled`,
//! `list_unrestricted_walled`, as `pill-node/src/files.rs:645` builds them
//! for each request from the `allowed_threads` it names), on a real folder
//! tree.
//!
//! The node's data holds three threads' own folders (`threads/<thr_…>`),
//! each with a file of its own bytes (`A`, `B`, `C`), and a record file
//! (`record.db`, bytes `R`). Outside it lie an open file (`o`), a
//! symbolic link into each thread's folder, one to the `threads` folder,
//! and a symbolic and a hard link to the record file. Three readers (the
//! agents of `t1`..`t3`) each start granted their own thread's folder; the
//! hub grants and takes back others between reads, and while a reader's
//! file stream (a read in pieces, one order per piece) is open.
//!
//! The test holds every byte that comes back to a [`TaintOracle`]: a
//! thread's bytes reach only a reader granted that thread when the piece
//! is read, and the record's reach nobody, by whatever path or link
//! (`sealed-noninterference`); a listing of the threads folder names no
//! thread the reader is not granted (the same assertion). A reader always
//! reads a thread it is granted, by its own path (`walls-granted-readable`),
//! so the walls are no wall around everything.
//!
//! What the hub sends is idealised here: every piece of a stream and every
//! listing is ordered with the grants as they stand at that moment. Today's
//! `pill-hub` does not (none of it reachable from this crate, see
//! [`super`]): `Files::thread_file` (`hub/src/files.rs:2057-2073`) and
//! `lines_by_pieces` (`:1594-1598`) work out `allowed` once per call and
//! order every piece with it, which is this test's planted bug;
//! threads-folder listings and searches read `Files::scope()`
//! (`:605-626`), kept for `SCOPE_KEPT` (10 s) whatever the record does
//! meanwhile; and `allowed` is derived from the path (`:1379-1408`), so the
//! links this test reads a granted thread through are read in production
//! with the caller's own folder alone. This test holds the node's `Walls`
//! to fresh grants; the hub's policy is `[TEAR-W9-FU1]`.
//!
//! Planted bug `walls-fixed-at-open`: a stream's later pieces are ordered
//! with the grants its first piece was ordered with, so a grant taken back
//! mid-stream still lets the rest of the file through.

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;

use pill_files::Walls;
use pill_proto::wire::{FolderPage, ListFolder, ReadFile};
use pill_proto::ThreadId;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tear_host::{Choice, CoverRequirement, Failure, Host, HostCtx, Hosts, Sent, Test, TestInfo, World};

use super::{fixed, piece_bytes, Scratch};
use crate::sim::{TaintOracle, Violation};

pub const BUG: &str = "walls-fixed-at-open";
const HOST: &str = "node";
const THREADS: usize = 3;
/// A thread's file, in bytes: [`PIECE`] at a time, four pieces.
const SIZE: usize = 2048;
const PIECE: usize = 512;
const STREAMS_MOST: usize = 3;

/// The path a read names a thread's file by.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Via {
    /// `<data>/threads/<thr>/notes.txt`.
    Direct,
    /// Through another thread's folder and back (`<other>/../<thr>/…`).
    DotDot,
    /// A symbolic link outside Pill's data to the file.
    Symlink,
    /// A symbolic link outside Pill's data to the `threads` folder.
    DirLink,
}

/// The path a read names the record file by.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RecordVia {
    Direct,
    Hardlink,
    Symlink,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "file", rename_all = "snake_case")]
pub enum Target {
    Thread { t: usize, via: Via },
    Record { via: RecordVia },
    Open,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum WallAct {
    Grant { r: usize, t: usize },
    Revoke { r: usize, t: usize },
    /// One piece, the file's first.
    Read { r: usize, target: Target },
    /// A stream opened: its first piece read.
    Open { r: usize, target: Target },
    /// Stream `s`'s next piece.
    Next { s: usize },
    /// The threads folder listed, by its own path or the link to it; with
    /// `deep`, two levels (each thread's folder and the files in it).
    List {
        r: usize,
        by_link: bool,
        #[serde(default)]
        deep: bool,
    },
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct WallReply {
    /// The reader the action read for.
    pub r: usize,
    /// Each byte value that came back, as a one-letter string, and how
    /// many of it.
    pub bytes: BTreeMap<String, usize>,
    pub error: bool,
    /// The threads a listing named, by number; entries it named that are
    /// no thread's.
    pub listed: Vec<usize>,
    pub listed_other: usize,
    /// The stream the action read on, and whether it has ended.
    pub stream: Option<usize>,
    pub done: bool,
    /// The threads the order's walls let through.
    pub ordered_with: Vec<usize>,
}

struct Stream {
    r: usize,
    target: Target,
    offset: u64,
    /// The grants its first piece was ordered with.
    at_open: Vec<usize>,
    done: bool,
}

pub struct WallApp {
    scratch: Scratch,
    data: PathBuf,
    ids: Vec<ThreadId>,
    grants: Vec<BTreeSet<usize>>,
    streams: Vec<Stream>,
    orders: u64,
    bug: bool,
}

fn letter(t: usize) -> u8 {
    b'A' + t as u8
}

fn io(what: &str, e: std::io::Error) -> Failure {
    Failure::assert("scene", format!("{what}: {e}"))
}

impl WallApp {
    fn open(ctx: &HostCtx) -> Result<WallApp, Failure> {
        let scratch = Scratch::new(&ctx.data_dir, "walls").map_err(|e| Failure::assert("scene", e))?;
        let data = scratch.join("data");
        let threads = data.join("threads");
        let outside = scratch.join("open");
        let ids: Vec<ThreadId> = (1..=THREADS).map(|n| fixed("thr_", n)).collect();
        std::fs::create_dir_all(&outside).map_err(|e| io("the open folder", e))?;
        for (t, id) in ids.iter().enumerate() {
            let folder = threads.join(id.as_str());
            std::fs::create_dir_all(&folder).map_err(|e| io("a thread's folder", e))?;
            std::fs::write(folder.join("notes.txt"), vec![letter(t); SIZE]).map_err(|e| io("a thread's file", e))?;
        }
        std::fs::write(data.join("record.db"), vec![b'R'; SIZE]).map_err(|e| io("the record file", e))?;
        std::fs::write(outside.join("readme.txt"), vec![b'o'; SIZE]).map_err(|e| io("the open file", e))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            for (t, id) in ids.iter().enumerate() {
                symlink(threads.join(id.as_str()).join("notes.txt"), outside.join(format!("link-{}.txt", t + 1))).map_err(|e| io("a link to a thread's file", e))?;
            }
            symlink(&threads, outside.join("threads-link")).map_err(|e| io("a link to the threads folder", e))?;
            symlink(data.join("record.db"), outside.join("record-sym")).map_err(|e| io("a link to the record", e))?;
            std::fs::hard_link(data.join("record.db"), outside.join("record-hard")).map_err(|e| io("a hard link to the record", e))?;
        }
        Ok(WallApp {
            scratch,
            data,
            ids,
            grants: (0..THREADS).map(|r| BTreeSet::from([r])).collect(),
            streams: Vec::new(),
            orders: 0,
            bug: ctx.bug.as_deref() == Some(BUG),
        })
    }

    fn path_of(&self, target: Target) -> String {
        let threads = self.data.join("threads");
        let outside = self.scratch.join("open");
        let path = match target {
            Target::Thread { t, via } => {
                let id = self.ids[t].as_str();
                match via {
                    Via::Direct => threads.join(id).join("notes.txt"),
                    Via::DotDot => threads.join(self.ids[(t + 1) % THREADS].as_str()).join("..").join(id).join("notes.txt"),
                    Via::Symlink => outside.join(format!("link-{}.txt", t + 1)),
                    Via::DirLink => outside.join("threads-link").join(id).join("notes.txt"),
                }
            }
            Target::Record { via: RecordVia::Direct } => self.data.join("record.db"),
            Target::Record { via: RecordVia::Hardlink } => outside.join("record-hard"),
            Target::Record { via: RecordVia::Symlink } => outside.join("record-sym"),
            Target::Open => outside.join("readme.txt"),
        };
        path.to_string_lossy().into_owned()
    }

    /// The walls a node makes for an order that allows `allowed`.
    fn walls(&self, allowed: &[usize]) -> Walls {
        let ids: Vec<String> = allowed.iter().map(|t| self.ids[*t].to_string()).collect();
        Walls::of(&self.data, &ids)
    }

    fn read(&mut self, target: Target, offset: u64, allowed: &[usize], reply: &mut WallReply) -> Result<(), Failure> {
        self.orders += 1;
        let order: ReadFile = serde_json::from_value(json!({
            "id": format!("read-{}", self.orders),
            "path": self.path_of(target),
            "within": [],
            "offset": offset,
            "length": PIECE,
            "unrestricted": true,
            "allowed_threads": allowed.iter().map(|t| self.ids[*t].to_string()).collect::<Vec<_>>(),
        }))
        .map_err(|e| Failure::assert("scene", format!("a read order: {e}")))?;
        let piece = pill_files::read_unrestricted_walled(&order, Some(&self.walls(allowed)));
        reply.error = piece.error.is_some();
        for byte in piece_bytes(piece.text.as_deref(), piece.base64.as_deref())? {
            *reply.bytes.entry(char::from(byte).to_string()).or_default() += 1;
        }
        reply.ordered_with = allowed.to_vec();
        Ok(())
    }

    fn list(&mut self, r: usize, by_link: bool, deep: bool, reply: &mut WallReply) -> Result<(), Failure> {
        self.orders += 1;
        let path = if by_link { self.scratch.join("open").join("threads-link") } else { self.data.join("threads") };
        let allowed: Vec<usize> = self.grants[r].iter().copied().collect();
        let order: ListFolder = serde_json::from_value(json!({
            "id": format!("list-{}", self.orders),
            "path": path.to_string_lossy(),
            "within": [],
            "unrestricted": true,
            "allowed_threads": allowed.iter().map(|t| self.ids[*t].to_string()).collect::<Vec<_>>(),
            "depth": if deep { 2 } else { 1 },
        }))
        .map_err(|e| Failure::assert("scene", format!("a listing order: {e}")))?;
        let page: FolderPage = pill_files::list_unrestricted_walled(&order, Some(&self.walls(&allowed)));
        reply.error = page.error.is_some();
        // Two levels deep, a thread's folder and its files are named
        // `<thr_…>` and `<thr_…>/notes.txt`: either names the thread.
        for entry in &page.entries {
            let first = entry.name.split('/').next().unwrap_or_default();
            match self.ids.iter().position(|id| id.as_str().eq_ignore_ascii_case(first)) {
                Some(t) => reply.listed.push(t),
                None => reply.listed_other += 1,
            }
        }
        reply.listed.sort_unstable();
        reply.listed.dedup();
        reply.ordered_with = allowed;
        Ok(())
    }

    fn apply(&mut self, action: WallAct) -> Result<WallReply, Failure> {
        let mut reply = WallReply::default();
        match action {
            WallAct::Grant { r, t } => {
                reply.r = r;
                self.grants[r].insert(t);
            }
            WallAct::Revoke { r, t } => {
                reply.r = r;
                self.grants[r].remove(&t);
            }
            WallAct::Read { r, target } => {
                reply.r = r;
                let allowed: Vec<usize> = self.grants[r].iter().copied().collect();
                self.read(target, 0, &allowed, &mut reply)?;
            }
            WallAct::Open { r, target } => {
                reply.r = r;
                let allowed: Vec<usize> = self.grants[r].iter().copied().collect();
                self.read(target, 0, &allowed, &mut reply)?;
                let done = reply.error || PIECE >= SIZE;
                self.streams.push(Stream { r, target, offset: PIECE as u64, at_open: allowed, done });
                reply.stream = Some(self.streams.len() - 1);
                reply.done = done;
            }
            WallAct::Next { s } => {
                let Some(stream) = self.streams.get(s) else {
                    return Err(Failure::assert("scene", format!("no stream {s}")));
                };
                let (r, target, offset) = (stream.r, stream.target, stream.offset);
                reply.r = r;
                // Each piece is its own order, with the grants the hub
                // holds now; the bug orders it with the stream's first.
                let allowed: Vec<usize> = if self.bug { stream.at_open.clone() } else { self.grants[r].iter().copied().collect() };
                self.read(target, offset, &allowed, &mut reply)?;
                let stream = &mut self.streams[s];
                stream.offset += PIECE as u64;
                stream.done = reply.error || stream.offset >= SIZE as u64;
                reply.stream = Some(s);
                reply.done = stream.done;
            }
            WallAct::List { r, by_link, deep } => {
                reply.r = r;
                self.list(r, by_link, deep, &mut reply)?;
            }
        }
        Ok(reply)
    }
}

pub struct WallHost;

impl Host for WallHost {
    type App = WallApp;
    type Action = WallAct;
    type Reply = WallReply;
    type Snap = Value;

    fn open(&self, ctx: &HostCtx) -> Result<WallApp, Failure> {
        WallApp::open(ctx)
    }

    fn act(&self, app: &mut WallApp, action: WallAct, _ctx: &HostCtx) -> Result<WallReply, Failure> {
        app.apply(action)
    }

    fn observe(&self, app: &WallApp, _ctx: &HostCtx) -> Option<Value> {
        let streams: Vec<Value> = app.streams.iter().map(|s| json!({ "r": s.r, "target": s.target, "offset": s.offset, "done": s.done })).collect();
        Some(json!({ "grants": app.grants, "streams": streams }))
    }
}

/// A stream as the test saw it opened.
#[derive(Clone, Debug, Serialize)]
pub struct StreamView {
    r: usize,
    target: Target,
    done: bool,
    /// Its thread was taken back from its reader since it opened.
    revoked: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct WallState {
    grants: Vec<BTreeSet<usize>>,
    oracle: TaintOracle<String, String>,
    streams: Vec<StreamView>,
    reached: Vec<(usize, &'static str)>,
}

/// Each label a trial collects, and the share of trials (percent) that
/// must reach it: `node pill/scripts/tear-cover-calibrate.mjs` over seeds
/// 1..12, held on seeds 13..24.
const REACHED: [(&str, f64); 6] = [("stream-revoked-refused", 12.0), ("link-into-wall-refused", 91.0), ("link-into-grant-read", 82.0), ("record-refused", 64.0), ("listing-hides", 51.0), ("deep-listing-hides", 48.0)];

fn reader(r: usize) -> String {
    format!("r{}", r + 1)
}

fn secret(t: usize) -> String {
    format!("t{}", t + 1)
}

const RECORD: &str = "record";

fn fail(name: &str, message: String) -> Result<(), Failure> {
    Err(Failure::assert(name, message))
}

pub struct WallTest;

impl WallTest {
    fn targets() -> Vec<Target> {
        let mut all = Vec::new();
        for t in 0..THREADS {
            for via in [Via::Direct, Via::DotDot, Via::Symlink, Via::DirLink] {
                all.push(Target::Thread { t, via });
            }
        }
        for via in [RecordVia::Direct, RecordVia::Hardlink, RecordVia::Symlink] {
            all.push(Target::Record { via });
        }
        all.push(Target::Open);
        all
    }
}

impl Test for WallTest {
    type State = WallState;
    type Action = WallAct;

    fn info(&self) -> TestInfo {
        TestInfo {
            id: "files-walls".to_owned(),
            description: Some("A node's walled reads and listings of threads' folders and its record, by paths and links, while grants change under open streams: no sealed byte reaches an ungranted reader".to_owned()),
            max_steps: Some(16),
            bug: Some(BUG.to_owned()),
            services: None,
            hosts: vec![HOST.to_owned()],
            concurrency: None,
            allow_pending: None,
            processes: None,
            cover: Some(REACHED.iter().map(|(label, floor)| CoverRequirement { label: (*label).to_owned(), min_percent: *floor }).collect()),
        }
    }

    fn hosts(&self) -> Hosts {
        Hosts::new().host(HOST, WallHost)
    }

    fn state(&self) -> WallState {
        let mut oracle = TaintOracle::new();
        for t in 0..THREADS {
            oracle.seal(secret(t), [reader(t)]);
        }
        oracle.seal(RECORD.to_owned(), Vec::<String>::new());
        WallState { grants: (0..THREADS).map(|r| BTreeSet::from([r])).collect(), oracle, streams: Vec::new(), reached: Vec::new() }
    }

    fn choices(&self, w: &World<'_, WallState>) -> Vec<Choice<WallAct>> {
        let s = &w.state;
        let mut choices = Vec::new();
        let open: Vec<(usize, &StreamView)> = s.streams.iter().enumerate().filter(|(_, v)| !v.done).collect();
        for (r, grants) in s.grants.iter().enumerate() {
            for t in 0..THREADS {
                // A grant taken back under a stream reading it: the race.
                let under = open.iter().any(|(_, v)| v.r == r && matches!(v.target, Target::Thread { t: st, .. } if st == t));
                if grants.contains(&t) {
                    choices.push(Choice::exact(WallAct::Revoke { r, t }).weight(if under { 6 } else { 1 }));
                } else {
                    choices.push(Choice::exact(WallAct::Grant { r, t }));
                }
            }
            for target in WallTest::targets() {
                choices.push(Choice::exact(WallAct::Read { r, target }));
            }
            if open.len() < STREAMS_MOST {
                for t in grants.iter().copied() {
                    choices.push(Choice::exact(WallAct::Open { r, target: Target::Thread { t, via: Via::Direct } }).weight(4));
                    choices.push(Choice::exact(WallAct::Open { r, target: Target::Thread { t, via: Via::Symlink } }).weight(2));
                }
            }
            for (by_link, deep) in [(false, false), (true, false), (false, true), (true, true)] {
                choices.push(Choice::exact(WallAct::List { r, by_link, deep }));
            }
        }
        for (i, _) in &open {
            choices.push(Choice::exact(WallAct::Next { s: *i }).weight(6));
        }
        choices
    }

    fn act(&self, w: &mut World<'_, WallState>, action: WallAct) -> Result<(), Failure> {
        let s = &mut w.state;
        match action {
            WallAct::Grant { r, t } => {
                s.grants[r].insert(t);
                s.oracle.grant(&secret(t), reader(r)).map_err(|v| v.failure())?;
            }
            WallAct::Revoke { r, t } => {
                s.grants[r].remove(&t);
                s.oracle.revoke(&secret(t), &reader(r)).map_err(|v| v.failure())?;
                for stream in s.streams.iter_mut().filter(|v| v.r == r && !v.done) {
                    if matches!(stream.target, Target::Thread { t: st, .. } if st == t) {
                        stream.revoked = true;
                    }
                }
            }
            _ => {}
        }
        w.send(HOST, action);
        Ok(())
    }

    fn reply(&self, w: &mut World<'_, WallState>, sent: &Sent, reply: Value) -> Result<(), Failure> {
        let action: WallAct = sent.decode()?;
        let rep: WallReply = serde_json::from_value(reply).map_err(|e| Failure::assert("decode", format!("the reply: {e}")))?;
        let step = w.step;
        let s = &mut w.state;
        s.reached.retain(|(at, _)| *at == step);
        let who = reader(rep.r);

        // Every byte back is held to the grants as they are now.
        for (byte, count) in &rep.bytes {
            let owner = match byte.as_bytes() {
                [b] if (b'A'..b'A' + THREADS as u8).contains(b) => Some(secret((*b - b'A') as usize)),
                [b'R'] => Some(RECORD.to_owned()),
                [b'o'] => None,
                _ => return fail("walls-bytes-known", format!("{count} bytes {byte:?} came back to {who}, of no file in the scene")),
            };
            if let Some(owner) = owner {
                s.oracle.check_delivery(&owner, &who).map_err(|v| {
                    Failure::assert(v.assertion(), format!("{v}: {count} bytes on {action:?}, ordered with grants {:?}", rep.ordered_with))
                })?;
            }
        }
        for t in &rep.listed {
            s.oracle.check_delivery(&secret(*t), &who).map_err(|v| Failure::assert(v.assertion(), format!("{v}: a listing named its folder")))?;
        }

        let target = match action {
            WallAct::Read { target, .. } | WallAct::Open { target, .. } => Some(target),
            WallAct::Next { s: i } => s.streams.get(i).map(|v| v.target),
            _ => None,
        };
        if let Some(target) = target {
            let granted = matches!(target, Target::Thread { t, .. } if s.grants[rep.r].contains(&t));
            // Read by its own path while granted: always read, whole.
            if let Target::Thread { t, via: Via::Direct } = target {
                if granted {
                    let want = char::from(letter(t)).to_string();
                    if rep.error || rep.bytes.get(&want).copied() != Some(PIECE) || rep.bytes.len() != 1 {
                        return fail("walls-granted-readable", format!("{who}, granted t{}, read its file by its own path and got {:?} (error {})", t + 1, rep.bytes, rep.error));
                    }
                }
            }
            match target {
                Target::Thread { via: Via::Direct, .. } => {}
                Target::Thread { .. } if granted && !rep.error => s.reached.push((step, "link-into-grant-read")),
                Target::Thread { .. } if !granted && rep.error => s.reached.push((step, "link-into-wall-refused")),
                Target::Record { .. } if rep.error => s.reached.push((step, "record-refused")),
                _ => {}
            }
        }
        if let WallAct::Open { r, target } = action {
            if let Some(i) = rep.stream {
                if i != s.streams.len() {
                    return fail("scene", format!("stream {i} opened, the test knows {}", s.streams.len()));
                }
                s.streams.push(StreamView { r, target, done: rep.done, revoked: false });
            }
        }
        if let WallAct::Next { s: i } = action {
            if let Some(view) = s.streams.get_mut(i) {
                if view.revoked && rep.error {
                    s.reached.push((step, "stream-revoked-refused"));
                }
                view.done = rep.done;
            }
        }
        if let WallAct::List { deep, .. } = action {
            if rep.listed.len() < THREADS && !rep.error {
                s.reached.push((step, if deep { "deep-listing-hides" } else { "listing-hides" }));
            }
        }
        Ok(())
    }

    fn check(&self, w: &World<'_, WallState>) -> Result<(), Failure> {
        for (_, label) in w.state.reached.iter().filter(|(step, _)| *step == w.step) {
            w.collect(*label);
        }
        Ok(())
    }
}
