//! `files-stage`: saves streamed to a node in chunks
//! (`pill_files::write::StageStore`: `begin`, `chunk`, `finish`, `abort`,
//! `prune_stale`, `abort_actor`, then `commit_staged`), on a real folder,
//! the way an editor's upload or an attachment's resumable upload reaches
//! a node.
//!
//! Two clients (`a1`, `a2`) save two files. A client hashes its source
//! when it begins ([`pill_files::write::stat_unrestricted`]) and streams it
//! a chunk at a time from where the node says it is; it may say a chunk
//! again after an ack it lost (a resume), and finishes naming the hash it
//! took. Meanwhile the source may be saved again under the upload (a new
//! version mid-stream), the sweeper drops idle stages, a client's session
//! ends (`abort_actor`), another client names a token not its own, a
//! chunk comes late, and the node crashes just before or just after a
//! commit ([`CrashInjector`]: its stages, in memory, are gone; what was
//! put in place stays).
//!
//! What the node is held to, read back from the files it wrote:
//!
//! - a file in place is always one whole version a client hashed: never a
//!   mix of two (`stage-digest-verified`); a stage streamed from one
//!   version finishes against its hash, one streamed across two never does;
//! - it is the last one committed, crash or no crash
//!   (`stage-commit-atomic`), and no sweep, session end or crash takes it
//!   or changes it; a sweep drops exactly the stages still held
//!   (`stage-sweep-spares-live`);
//! - a chunk is taken only where the stage ends, a repeated one is refused
//!   naming where it ends (`stage-offset-fenced`), none is taken after the
//!   stage is finished, committed or dropped (`stage-late-chunk-refused`),
//!   and no client adds to another's (`stage-owner-bound`).
//!
//! Planted bug `resume-skips-digest`: the client finishes without naming
//! the hash it took, so a stage streamed across two versions of its source
//! is committed, a mix of both.

use std::path::PathBuf;
use std::time::Duration;

use pill_files::write::{commit_staged, stat_unrestricted, target_unrestricted, CommitOutcome, CommitRequest, StageLimits, StageStore, WriteError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tear_host::{Choice, CoverRequirement, Failure, Host, HostCtx, Hosts, Sent, Test, TestInfo, World};

use super::Scratch;
use crate::sim::CrashInjector;

pub const BUG: &str = "resume-skips-digest";
const HOST: &str = "node";
const FILES: usize = 2;
const ACTORS: usize = 2;
/// A source's size, sent [`CHUNK`] at a time: three chunks.
const SIZE: usize = 2500;
const CHUNK: usize = 1024;
const VERSIONS_MOST: usize = 6;
const UPLOADS_MOST: usize = 6;
const LIVE_MOST: usize = 3;
const BEFORE: &str = "commit:before";
const AFTER: &str = "commit:after";

/// Version `v` of source `f`: every version's bytes differ from every
/// other's at every place, so a mix of two is none of them.
pub fn content(f: usize, v: usize) -> Vec<u8> {
    (0..SIZE).map(|i| b'a' + ((f * 7 + v * 3 + i) % 23) as u8).collect()
}

/// What a file's bytes are: `absent`, `v<n>` (a whole version of its
/// source) or `mixed`.
fn classify(f: usize, bytes: Option<&[u8]>) -> String {
    match bytes {
        None => "absent".to_owned(),
        Some(bytes) => (0..=VERSIONS_MOST).find(|v| content(f, *v) == bytes).map_or_else(|| "mixed".to_owned(), |v| format!("v{v}")),
    }
}

fn actor(a: usize) -> String {
    format!("a{}", a + 1)
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum StageAct {
    Begin { a: usize, f: usize },
    /// Upload `u` sends its next chunk, read from its source now.
    Send { u: usize },
    /// Upload `u` says its last chunk again (its ack was lost).
    Replay { u: usize },
    /// Source `f` is saved again: its next version.
    Edit { f: usize },
    Finish { u: usize },
    Commit { u: usize },
    /// A chunk on upload `u` after it is finished, committed or dropped.
    Late { u: usize },
    /// The other client sends a chunk under upload `u`'s token.
    Steal { u: usize },
    /// The sweeper: every stage idle at all is dropped.
    Sweep,
    /// Client `a`'s session ends.
    AbortActor { a: usize },
    /// The node crashes at the next commit, before it or just after it.
    ArmCrash { after: bool },
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct StageReply {
    /// The upload the action made (`Begin`).
    pub u: Option<usize>,
    /// `ok`, `bad_offset`, `no_stage`, `refused`, `too_large`, `too_many`,
    /// `changed`, `hash_mismatch`, `io`, `other`, `committed`, `conflict`,
    /// `stale_lease`, `crashed_before`, `crashed_after`.
    pub outcome: String,
    pub received: Option<u64>,
    pub expected: Option<u64>,
    /// With `crashed_after`: whether the commit had put the file in place.
    pub committed: bool,
    /// Stages a sweep or a session's end dropped.
    pub dropped: usize,
    /// Each file in place, read back ([`classify`]).
    pub dst: Vec<String>,
}

struct Upload {
    a: usize,
    f: usize,
    token: String,
    sent: u64,
    last: usize,
    sha: String,
}

pub struct StageApp {
    scratch: Scratch,
    store: StageStore,
    crash: CrashInjector,
    versions: Vec<usize>,
    uploads: Vec<Upload>,
    bug: bool,
}

fn limits() -> StageLimits {
    // Idle time never counts on its own: only the sweep the test calls
    // drops a stage (no wall clock reaches the trial).
    StageLimits { idle_evict: Duration::MAX, give_way_idle: Duration::MAX, ..StageLimits::default() }
}

fn outcome_of(err: &WriteError) -> (&'static str, Option<u64>) {
    match err {
        WriteError::BadOffset { expected } => ("bad_offset", Some(*expected)),
        WriteError::NoStage => ("no_stage", None),
        WriteError::Refused(_) => ("refused", None),
        WriteError::TooLarge { .. } => ("too_large", None),
        WriteError::TooManyStages { .. } => ("too_many", None),
        WriteError::StageChanged => ("changed", None),
        WriteError::HashMismatch { .. } => ("hash_mismatch", None),
        WriteError::Io(_) => ("io", None),
        _ => ("other", None),
    }
}

impl StageApp {
    fn open(ctx: &HostCtx) -> Result<StageApp, Failure> {
        let scratch = Scratch::new(&ctx.data_dir, "stage").map_err(|e| Failure::assert("scene", e))?;
        for dir in ["src", "dst", "history"] {
            std::fs::create_dir_all(scratch.join(dir)).map_err(|e| Failure::assert("scene", format!("{dir}: {e}")))?;
        }
        for f in 0..FILES {
            std::fs::write(scratch.join("src").join(format!("f{}.txt", f + 1)), content(f, 0)).map_err(|e| Failure::assert("scene", format!("a source: {e}")))?;
        }
        Ok(StageApp { scratch, store: StageStore::with_limits(limits()), crash: CrashInjector::new(), versions: vec![0; FILES], uploads: Vec::new(), bug: ctx.bug.as_deref() == Some(BUG) })
    }

    fn src(&self, f: usize) -> PathBuf {
        self.scratch.join("src").join(format!("f{}.txt", f + 1))
    }

    fn dst(&self, f: usize) -> String {
        self.scratch.join("dst").join(format!("f{}.txt", f + 1)).to_string_lossy().into_owned()
    }

    /// The chunk of `f`'s source at `offset`, as it is now.
    fn chunk_at(&self, f: usize, offset: u64) -> Result<Vec<u8>, Failure> {
        let bytes = std::fs::read(self.src(f)).map_err(|e| Failure::assert("scene", format!("a source read: {e}")))?;
        let start = (offset as usize).min(bytes.len());
        let end = (start + CHUNK).min(bytes.len());
        Ok(bytes[start..end].to_vec())
    }

    fn crashed(&mut self) {
        // kill -9: the stages in memory are gone, their files left behind.
        self.store = StageStore::with_limits(limits());
    }

    fn send(&self, token: &str, a: usize, offset: u64, bytes: &[u8], reply: &mut StageReply) {
        match self.store.chunk(token, &actor(a), offset, bytes) {
            Ok(received) => {
                reply.outcome = "ok".into();
                reply.received = Some(received);
            }
            Err(err) => {
                let (outcome, expected) = outcome_of(&err);
                reply.outcome = outcome.into();
                reply.expected = expected;
            }
        }
    }

    fn apply(&mut self, action: StageAct) -> Result<StageReply, Failure> {
        let mut reply = StageReply::default();
        match action {
            StageAct::Begin { a, f } => {
                let sha = stat_unrestricted(&self.src(f).to_string_lossy()).map_err(|e| Failure::assert("scene", format!("a source's hash: {e}")))?.version.sha256;
                let target = target_unrestricted(&self.dst(f)).map_err(|e| Failure::assert("scene", format!("a target: {e}")))?;
                match self.store.begin(&target, &actor(a)) {
                    Ok(token) => {
                        self.uploads.push(Upload { a, f, token, sent: 0, last: 0, sha });
                        reply.u = Some(self.uploads.len() - 1);
                        reply.outcome = "ok".into();
                    }
                    Err(err) => reply.outcome = outcome_of(&err).0.into(),
                }
            }
            StageAct::Send { u } => {
                let (f, a, sent, token) = {
                    let up = &self.uploads[u];
                    (up.f, up.a, up.sent, up.token.clone())
                };
                let bytes = self.chunk_at(f, sent)?;
                self.send(&token, a, sent, &bytes, &mut reply);
                if let Some(received) = reply.received {
                    let up = &mut self.uploads[u];
                    up.sent = received;
                    up.last = bytes.len();
                }
            }
            StageAct::Replay { u } => {
                let up = &self.uploads[u];
                let offset = up.sent.saturating_sub(up.last as u64);
                let bytes = self.chunk_at(up.f, offset)?;
                self.send(&up.token, up.a, offset, &bytes, &mut reply);
                // The client goes on from where the node says it is.
                if let Some(expected) = reply.expected {
                    self.uploads[u].sent = expected;
                }
            }
            StageAct::Edit { f } => {
                self.versions[f] += 1;
                std::fs::write(self.src(f), content(f, self.versions[f])).map_err(|e| Failure::assert("scene", format!("a source saved: {e}")))?;
                reply.outcome = "ok".into();
            }
            StageAct::Finish { u } => {
                let up = &self.uploads[u];
                let expect = if self.bug { None } else { Some(up.sha.as_str()) };
                match self.store.finish(&up.token, &actor(up.a), expect) {
                    Ok(staged) => {
                        reply.outcome = "ok".into();
                        reply.received = Some(staged.received);
                    }
                    Err(err) => reply.outcome = outcome_of(&err).0.into(),
                }
            }
            StageAct::Commit { u } => {
                if self.crash.check(BEFORE) {
                    self.crashed();
                    reply.outcome = "crashed_before".into();
                } else {
                    let up = &self.uploads[u];
                    let target = target_unrestricted(&self.dst(up.f)).map_err(|e| Failure::assert("scene", format!("a target: {e}")))?;
                    let request = CommitRequest::new(target, up.token.clone(), actor(up.a), self.scratch.join("history"));
                    let done = commit_staged(&self.store, request);
                    reply.outcome = match &done {
                        Ok(CommitOutcome::Committed { .. }) => "committed".into(),
                        Ok(CommitOutcome::Conflict { .. }) => "conflict".into(),
                        Ok(CommitOutcome::StaleLease { .. }) => "stale_lease".into(),
                        Err(err) => outcome_of(err).0.into(),
                    };
                    if self.crash.check(AFTER) {
                        reply.committed = reply.outcome == "committed";
                        self.crashed();
                        reply.outcome = "crashed_after".into();
                    }
                }
            }
            StageAct::Late { u } | StageAct::Steal { u } => {
                let up = &self.uploads[u];
                let a = if matches!(action, StageAct::Steal { .. }) { (up.a + 1) % ACTORS } else { up.a };
                let bytes = self.chunk_at(up.f, up.sent.min(SIZE as u64 - 1))?;
                self.send(&up.token, a, up.sent, &bytes, &mut reply);
            }
            StageAct::Sweep => {
                reply.dropped = self.store.prune_stale(Duration::ZERO);
                reply.outcome = "ok".into();
            }
            StageAct::AbortActor { a } => {
                reply.dropped = self.store.abort_actor(&actor(a));
                reply.outcome = "ok".into();
            }
            StageAct::ArmCrash { after } => {
                self.crash.arm(if after { AFTER } else { BEFORE });
                reply.outcome = "ok".into();
            }
        }
        reply.dst = (0..FILES).map(|f| classify(f, std::fs::read(self.dst(f)).ok().as_deref())).collect();
        Ok(reply)
    }
}

pub struct StageHost;

impl Host for StageHost {
    type App = StageApp;
    type Action = StageAct;
    type Reply = StageReply;
    type Snap = Value;

    fn open(&self, ctx: &HostCtx) -> Result<StageApp, Failure> {
        StageApp::open(ctx)
    }

    fn act(&self, app: &mut StageApp, action: StageAct, _ctx: &HostCtx) -> Result<StageReply, Failure> {
        app.apply(action)
    }

    fn observe(&self, app: &StageApp, _ctx: &HostCtx) -> Option<Value> {
        let uploads: Vec<Value> = app.uploads.iter().map(|u| json!({ "a": u.a, "f": u.f, "sent": u.sent })).collect();
        Some(json!({ "versions": app.versions, "uploads": uploads, "stages": app.store.len(), "armed": app.crash.armed(), "crashes": app.crash.crashes() }))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Staging,
    Finished,
    Committed,
    /// Dropped by the node (a sweep, a session's end, a crash, a hash that
    /// did not match).
    Dead,
}

#[derive(Clone, Debug, Serialize)]
pub struct UploadView {
    a: usize,
    f: usize,
    /// The version its client hashed.
    v: usize,
    sent: u64,
    /// Every chunk it sent came from version `v`.
    pure: bool,
    phase: Phase,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct StageState {
    versions: Vec<usize>,
    uploads: Vec<UploadView>,
    /// The version of each file last committed, if any.
    committed: Vec<Option<usize>>,
    armed: usize,
    reached: Vec<(usize, &'static str)>,
}

/// Each label a trial collects, and the share of trials (percent) that
/// must reach it: `node pill/scripts/tear-cover-calibrate.mjs` over seeds
/// 1..12, held on seeds 13..24.
const REACHED: [(&str, f64); 6] = [("late-chunk-refused", 57.0), ("sweep-dropped-stage", 51.0), ("crash-after-commit-kept", 22.0), ("mixed-stage-refused", 23.0), ("replay-refused-at-end", 13.0), ("committed-over", 6.0)];

fn fail(name: &str, message: String) -> Result<(), Failure> {
    Err(Failure::assert(name, message))
}

pub struct StageTest;

impl StageState {
    fn live(&self) -> usize {
        self.uploads.iter().filter(|u| matches!(u.phase, Phase::Staging | Phase::Finished)).count()
    }
}

impl Test for StageTest {
    type State = StageState;
    type Action = StageAct;

    fn info(&self) -> TestInfo {
        TestInfo {
            id: "files-stage".to_owned(),
            description: Some("Chunked saves begun, streamed, replayed, finished against the client's hash and committed while sources change, sweeps drop stages and the node crashes around commit: a file in place is always one whole version".to_owned()),
            max_steps: Some(30),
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
        Hosts::new().host(HOST, StageHost)
    }

    fn state(&self) -> StageState {
        StageState { versions: vec![0; FILES], committed: vec![None; FILES], ..StageState::default() }
    }

    fn choices(&self, w: &World<'_, StageState>) -> Vec<Choice<StageAct>> {
        let s = &w.state;
        let mut choices = Vec::new();
        if s.uploads.len() < UPLOADS_MOST && s.live() < LIVE_MOST {
            for a in 0..ACTORS {
                for (f, committed) in s.committed.iter().enumerate() {
                    // Saves follow one another more than they overlap, and a
                    // file committed once is saved again often: a commit over it.
                    let weight = (if s.live() == 0 { 3 } else { 1 }) + (if committed.is_some() { 3 } else { 0 });
                    choices.push(Choice::exact(StageAct::Begin { a, f }).weight(weight));
                }
            }
        }
        let staging = s.uploads.iter().any(|u| u.phase == Phase::Staging);
        for (f, version) in s.versions.iter().enumerate() {
            if *version < VERSIONS_MOST {
                choices.push(Choice::exact(StageAct::Edit { f }).weight(if staging { 2 } else { 1 }));
            }
        }
        for (u, up) in s.uploads.iter().enumerate() {
            match up.phase {
                Phase::Staging if up.sent < SIZE as u64 => {
                    choices.push(Choice::exact(StageAct::Send { u }).weight(20));
                    if up.sent > 0 {
                        choices.push(Choice::exact(StageAct::Replay { u }));
                    }
                }
                Phase::Staging => choices.push(Choice::exact(StageAct::Finish { u }).weight(20)),
                Phase::Finished => {
                    choices.push(Choice::exact(StageAct::Commit { u }).weight(20));
                    choices.push(Choice::exact(StageAct::Late { u }));
                }
                Phase::Committed | Phase::Dead => choices.push(Choice::exact(StageAct::Late { u })),
            }
            choices.push(Choice::exact(StageAct::Steal { u }));
        }
        choices.push(Choice::exact(StageAct::Sweep));
        for a in 0..ACTORS {
            choices.push(Choice::exact(StageAct::AbortActor { a }));
        }
        if s.armed == 0 {
            // Armed most often while a finished stage waits to commit.
            let finished = s.uploads.iter().any(|u| u.phase == Phase::Finished);
            choices.push(Choice::exact(StageAct::ArmCrash { after: false }).weight(if finished { 2 } else { 1 }));
            choices.push(Choice::exact(StageAct::ArmCrash { after: true }).weight(if finished { 4 } else { 1 }));
        }
        choices
    }

    fn act(&self, w: &mut World<'_, StageState>, action: StageAct) -> Result<(), Failure> {
        let s = &mut w.state;
        match action {
            StageAct::Edit { f } => s.versions[f] += 1,
            StageAct::ArmCrash { .. } => s.armed += 1,
            _ => {}
        }
        w.send(HOST, action);
        Ok(())
    }

    fn reply(&self, w: &mut World<'_, StageState>, sent: &Sent, reply: Value) -> Result<(), Failure> {
        let action: StageAct = sent.decode()?;
        let r: StageReply = serde_json::from_value(reply).map_err(|e| Failure::assert("decode", format!("the reply: {e}")))?;
        let step = w.step;
        let s = &mut w.state;
        s.reached.retain(|(at, _)| *at == step);
        let ok = r.outcome == "ok";
        match action {
            StageAct::Begin { a, f } => {
                if let Some(u) = r.u {
                    if u != s.uploads.len() {
                        return fail("scene", format!("upload {u} begun, the test knows {}", s.uploads.len()));
                    }
                    s.uploads.push(UploadView { a, f, v: s.versions[f], sent: 0, pure: true, phase: Phase::Staging });
                }
            }
            StageAct::Send { u } => {
                let version = s.versions[s.uploads[u].f];
                let up = &mut s.uploads[u];
                let want = up.sent + (SIZE as u64 - up.sent).min(CHUNK as u64);
                if up.phase != Phase::Staging {
                    if ok {
                        return fail("stage-late-chunk-refused", format!("u{u}, {:?}, took a chunk", up.phase));
                    }
                } else if !ok || r.received != Some(want) {
                    return fail("stage-offset-fenced", format!("u{u}'s chunk at {} gave {} (staged {:?}, not {want})", up.sent, r.outcome, r.received));
                } else {
                    up.sent = want;
                    up.pure &= version == up.v;
                }
            }
            StageAct::Replay { u } => {
                let up = &s.uploads[u];
                if up.phase == Phase::Staging {
                    if r.outcome != "bad_offset" || r.expected != Some(up.sent) {
                        return fail("stage-offset-fenced", format!("u{u} said its last chunk again at {} of {}: {} (the node says it ends at {:?})", up.sent.saturating_sub(CHUNK as u64), up.sent, r.outcome, r.expected));
                    }
                    s.reached.push((step, "replay-refused-at-end"));
                }
            }
            StageAct::Finish { u } => {
                let up = &mut s.uploads[u];
                match (up.pure, ok) {
                    (true, true) => up.phase = Phase::Finished,
                    (false, false) if r.outcome == "hash_mismatch" => {
                        up.phase = Phase::Dead;
                        s.reached.push((step, "mixed-stage-refused"));
                    }
                    (true, false) => return fail("stage-digest-verified", format!("u{u}, streamed whole from v{} of f{}, did not finish: {}", up.v, up.f + 1, r.outcome)),
                    (false, _) => {
                        return fail("stage-digest-verified", format!("u{u}, hashed at v{} of f{} but streamed across a newer one, finished: {}", up.v, up.f + 1, r.outcome));
                    }
                }
            }
            StageAct::Commit { u } => {
                let (f, v) = (s.uploads[u].f, s.uploads[u].v);
                match r.outcome.as_str() {
                    "committed" => {
                        if s.committed[f].is_some() {
                            s.reached.push((step, "committed-over"));
                        }
                        s.committed[f] = Some(v);
                        s.uploads[u].phase = Phase::Committed;
                    }
                    "crashed_before" | "crashed_after" => {
                        if r.committed {
                            s.committed[f] = Some(v);
                            s.uploads[u].phase = Phase::Committed;
                            s.reached.push((step, "crash-after-commit-kept"));
                        } else if r.outcome == "crashed_after" {
                            return fail("stage-commit-atomic", format!("u{u}, finished, was not committed before the crash"));
                        }
                        s.armed = s.armed.saturating_sub(1);
                        for other in s.uploads.iter_mut().filter(|o| matches!(o.phase, Phase::Staging | Phase::Finished)) {
                            other.phase = Phase::Dead;
                        }
                    }
                    other => return fail("stage-commit-atomic", format!("u{u}, finished, committed as {other}")),
                }
            }
            StageAct::Late { u } => {
                let up = &s.uploads[u];
                if ok {
                    return fail("stage-late-chunk-refused", format!("u{u}, {:?}, took a chunk", up.phase));
                }
                s.reached.push((step, "late-chunk-refused"));
            }
            StageAct::Steal { u } => {
                if r.outcome != "no_stage" {
                    return fail("stage-owner-bound", format!("another client's chunk under u{u}'s token gave {}", r.outcome));
                }
            }
            StageAct::Sweep | StageAct::AbortActor { .. } => {
                let mine = |up: &UploadView| match action {
                    StageAct::AbortActor { a } => up.a == a,
                    _ => true,
                };
                let held = s.uploads.iter().filter(|up| mine(up) && matches!(up.phase, Phase::Staging | Phase::Finished)).count();
                if r.dropped != held {
                    return fail("stage-sweep-spares-live", format!("{action:?} dropped {} stages, {held} were held", r.dropped));
                }
                if held > 0 {
                    s.reached.push((step, "sweep-dropped-stage"));
                }
                for up in s.uploads.iter_mut().filter(|up| matches!(up.phase, Phase::Staging | Phase::Finished)) {
                    if mine(up) {
                        up.phase = Phase::Dead;
                    }
                }
            }
            StageAct::Edit { .. } | StageAct::ArmCrash { .. } => {}
        }
        // What is in place: one whole version, the last committed.
        for (f, now) in r.dst.iter().enumerate() {
            if now == "mixed" {
                return fail("stage-digest-verified", format!("f{} in place is a mix of versions, after {action:?}", f + 1));
            }
            let want = s.committed[f].map_or_else(|| "absent".to_owned(), |v| format!("v{v}"));
            if *now != want {
                // A sweep, a session's end or a crash took or changed it.
                let swept = matches!(action, StageAct::Sweep | StageAct::AbortActor { .. }) || r.outcome.starts_with("crashed");
                let name = if swept { "stage-sweep-spares-live" } else { "stage-commit-atomic" };
                return fail(name, format!("f{} in place is {now}, the last committed {want}, after {action:?}", f + 1));
            }
        }
        Ok(())
    }

    fn check(&self, w: &World<'_, StageState>) -> Result<(), Failure> {
        for (_, label) in w.state.reached.iter().filter(|(step, _)| *step == w.step) {
            w.collect(*label);
        }
        Ok(())
    }
}
