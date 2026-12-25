//! `expect` is a member's compare-and-set: a failed one hands back the rows
//! it names, whole, with their revisions. Anyone else who sends it (a
//! thread, a routine's run, an outside caller) is refused for sending it,
//! before a row is read, so the refusal tells nothing: not a row, not a
//! revision, not whether the row is there, sealed or open (#3263 residual
//! B). A member's and the hub's `expect` work as they always have.
//!
//! Run with `cargo test -p pill-record --test check_in_sight expect_oracle::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::RecordStore;

const GHOST: &str = "01JD0000000000000000000000";
const REFUSED: &str = "`expect` is a member's: send the command without it";

fn command(name: &str, args: serde_json::Value) -> Command {
    serde_json::from_value(serde_json::json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

fn ghost(prefix: &str) -> String {
    format!("{prefix}_{GHOST}")
}

/// An ask a thread raises: a command any thread may send.
fn raising(title: &str) -> Command {
    let part: NewPart = serde_json::from_value(PartKind::Text.example()).expect("an example is a part");
    Command::AskRaise(AskRaise {
        deliverables: Vec::new(),
        retention_sources: Default::default(),
        kept_media: Vec::new(),
        project: None,
        id: None,
        item: None,
        thread: None,
        to: None,
        title: title.into(),
        attachments: Vec::new(),
        blocking: false,
        gate: None,
        gates: Vec::new(),
        parts: vec![part],
        together: false,
        brief: pill_proto::Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Default::default() },
        blocks: Vec::new(),
    })
}

/// Sends `command` as `actor`, saying it saw `row` at `rev`.
fn expecting(w: &mut World, actor: Actor, command: Command, kind: RowKind, id: &str, rev: Revision) -> Result<Applied, Rejected> {
    let envelope = w.envelope(actor, command).expecting(RowRef::new(kind, id), rev);
    w.store.apply(&envelope, w.now)
}

/// The revision a row is at now.
fn rev_now(w: &World, kind: RowKind, id: &str) -> Revision {
    let rev = match kind {
        RowKind::Project => w.store.find::<Project>(id).unwrap().map(|row| row.rev),
        RowKind::Thread => w.store.find::<Thread>(id).unwrap().map(|row| row.rev),
        RowKind::Ask => w.store.find::<Ask>(id).unwrap().map(|row| row.rev),
        other => panic!("no lookup for {other:?}"),
    };
    rev.unwrap_or_else(|| panic!("{kind:?} {id} is not there"))
}

/// A refusal that names nothing: not the row, not its revision, not a
/// word of what it holds. Returned as it reads, to compare with others.
fn blind(refused: Result<Applied, Rejected>, told_nothing_of: &[&str], what: &str) -> String {
    let refused = match refused {
        Ok(applied) => panic!("{what}: accepted ({:?})", applied.output),
        Err(refused) => refused,
    };
    match &refused {
        Rejected::NotAllowed { reason } => assert_eq!(reason, REFUSED, "{what}"),
        other => panic!("{what}: refused as {other:?}, not for sending `expect`"),
    }
    let read = format!("{refused} | {refused:?} | {}", serde_json::to_string(&refused).unwrap());
    for secret in told_nothing_of {
        assert!(!read.contains(secret), "{what}: the refusal told {secret:?}: {read}");
    }
    for field in ["current", "\"now\"", "\"rev\""] {
        assert!(!read.contains(field), "{what}: the refusal carries {field}: {read}");
    }
    read
}

struct Walls {
    client_a: ProjectId,
    launch: ProjectId,
    sealed_thread: ThreadId,
    sealed_ask: AskId,
    worker: ThreadId,
}

/// A sealed project with a thread and an ask in it, and an open project
/// with a worker thread outside the compartment.
fn walls(w: &mut World) -> Walls {
    let client_a = w.project("Client A");
    let sealed: CompartmentId = made(&w.ok(w.member(), command("compartment.create", serde_json::json!({ "name": "A", "sealed": true }))));
    w.ok(w.member(), command("project.set_compartment", serde_json::json!({ "project": client_a, "compartment": sealed })));
    let sealed_thread = w.thread(Some(&client_a), "Client A merger diligence");
    let sealed_ask: AskId = made(&w.ok(World::agent(&sealed_thread), raising("Client A wire to the escrow account")));
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Print quotes");
    Walls { client_a, launch, sealed_thread, sealed_ask, worker }
}

/// The finding: a thread's `expect` on a row it cannot see came back as
/// `Rejected::Expect` with the row whole. Now a sealed row and one that is
/// not there are refused word for word alike, at any revision named, and
/// the record is left as it was.
#[test]
fn a_threads_expect_on_a_sealed_row_reads_as_one_on_no_row_at_all() {
    let mut w = World::new();
    let Walls { client_a, sealed_thread, sealed_ask, worker, .. } = walls(&mut w);
    let secrets = ["Client A", "merger diligence", "escrow", client_a.as_str(), sealed_thread.as_str(), sealed_ask.as_str()];

    let targets = [
        (RowKind::Project, client_a.to_string(), ghost("prj")),
        (RowKind::Thread, sealed_thread.to_string(), ghost("thr")),
        (RowKind::Ask, sealed_ask.to_string(), ghost("ask")),
    ];
    let before = w.store.revision();
    for (kind, kept, missing) in &targets {
        let at = rev_now(&w, *kind, kept);
        // Wrong (0, far ahead) and right: a right one going through would
        // be an oracle of its own.
        for rev in [Revision::ZERO, at, Revision(at.0 + 1_000)] {
            let what = format!("{kind:?} at {rev:?}");
            let on_kept = blind(expecting(&mut w, World::agent(&worker), raising("Peek"), *kind, kept, rev), &secrets, &format!("{what}, sealed"));
            let on_missing = blind(expecting(&mut w, World::agent(&worker), raising("Peek"), *kind, missing, rev), &secrets, &format!("{what}, missing"));
            assert_eq!(on_kept, on_missing, "{what}: a sealed row and a missing one read apart");
        }
    }
    assert_eq!(w.store.revision(), before, "a refused `expect` changed the record");
}

/// Even the thread's own row, which it may see: `expect` is not a
/// thread's to send. The same command without it goes through.
#[test]
fn a_thread_sends_no_expect_even_on_its_own_row() {
    let mut w = World::new();
    let Walls { launch, worker, .. } = walls(&mut w);
    let at = rev_now(&w, RowKind::Thread, worker.as_str());
    let right = blind(expecting(&mut w, World::agent(&worker), raising("Mine"), RowKind::Thread, worker.as_str(), at), &[], "own row, right rev");
    let wrong = blind(expecting(&mut w, World::agent(&worker), raising("Mine"), RowKind::Thread, worker.as_str(), Revision::ZERO), &[], "own row, wrong rev");
    assert_eq!(right, wrong);
    let project_at = rev_now(&w, RowKind::Project, launch.as_str());
    blind(expecting(&mut w, World::agent(&worker), raising("Mine"), RowKind::Project, launch.as_str(), project_at), &[], "own project");

    // Without `expect`, as every tool call sends it, it is done.
    w.ok(World::agent(&worker), raising("Mine"));
}

/// Several rows in one `expect`, one of them the thread's own: refused
/// all the same, telling nothing of the others.
#[test]
fn a_mixed_expect_is_refused_whole() {
    let mut w = World::new();
    let Walls { client_a, sealed_ask, worker, .. } = walls(&mut w);
    let own = rev_now(&w, RowKind::Thread, worker.as_str());
    let envelope = w
        .envelope(World::agent(&worker), raising("Peek"))
        .expecting(RowRef::new(RowKind::Thread, worker.as_str()), own)
        .expecting(RowRef::new(RowKind::Project, client_a.as_str()), Revision::ZERO)
        .expecting(RowRef::new(RowKind::Ask, sealed_ask.as_str()), Revision::ZERO);
    let refused = w.store.apply(&envelope, w.now);
    blind(refused, &["Client A", "escrow", client_a.as_str(), sealed_ask.as_str()], "mixed");
}

/// A routine's run and an outside caller are no members either: refused
/// the same, before anything about them is looked at.
#[test]
fn a_routine_and_an_outside_caller_send_no_expect() {
    let mut w = World::new();
    let Walls { client_a, sealed_ask, .. } = walls(&mut w);
    let secrets = ["Client A", "escrow", client_a.as_str(), sealed_ask.as_str()];
    let routine: RoutineId = ghost("rtn").parse().expect("a routine id");
    for actor in [Actor::Routine { routine }, Actor::Outside { name: "Ana".into() }] {
        for (kind, id) in [(RowKind::Project, client_a.to_string()), (RowKind::Ask, sealed_ask.to_string()), (RowKind::Ask, ghost("ask"))] {
            let what = format!("{actor:?} on {kind:?} {id}");
            blind(expecting(&mut w, actor.clone(), raising("Peek"), kind, &id, Revision::ZERO), &secrets, &what);
        }
    }
}

/// A member's compare-and-set is as it was: a row that moved on comes
/// back whole at its revision, and one at the revision seen goes through.
#[test]
fn a_members_expect_still_answers_with_the_current_rows() {
    let mut w = World::new();
    let Walls { client_a, .. } = walls(&mut w);
    let member = w.member();
    let at = rev_now(&w, RowKind::Project, client_a.as_str());
    let rename = || command("project.rename", serde_json::json!({ "project": client_a, "name": "Client A (renamed)" }));

    let refused = expecting(&mut w, member.clone(), rename(), RowKind::Project, client_a.as_str(), Revision::ZERO).unwrap_err();
    let current = match refused {
        Rejected::Expect { current } => current,
        other => panic!("refused as {other:?}, not as moved on"),
    };
    assert_eq!(current.len(), 1);
    assert_eq!(current[0].row, RowRef::new(RowKind::Project, client_a.as_str()));
    assert_eq!(current[0].rev, at);
    match &current[0].now {
        Some(AnyRow::Project(project)) => assert_eq!(project.name, "Client A"),
        other => panic!("the current row is not the project: {other:?}"),
    }

    expecting(&mut w, member.clone(), rename(), RowKind::Project, client_a.as_str(), at).expect("a member's `expect` at the revision seen goes through");
    assert_eq!(w.store.find::<Project>(client_a.as_str()).unwrap().unwrap().name, "Client A (renamed)");
}

/// The hub's own `expect` too.
#[test]
fn the_hubs_expect_still_answers_with_the_current_rows() {
    let mut w = World::new();
    let Walls { client_a, .. } = walls(&mut w);
    let at = rev_now(&w, RowKind::Project, client_a.as_str());
    let role = || {
        Command::RoleCreate(RoleCreate {
            stuck_if_silent: None,
            id: None,
            scope: Scope::Workspace,
            name: "Generalist".into(),
            model: None,
            harness: None,
            effort: None,
            fallbacks: Vec::new(),
            picks_up: PicksUp::default(),
            may_decide: Vec::new(),
            may_use: MayUse::default(),
            drafts_outward: false,
            asks_first: None,
            at_once: None,
            compact: Compact::default(),
            text: String::new(),
            auto_dispatch: None,
            reads_only: false,
            target: None,
            context_window: None,
            auto_compact_cold_over: None,
            auto_rotate_over: None,
            prompt_cache_ttl: None,
            speed: None,
            source: None,
        })
    };
    let refused = expecting(&mut w, Actor::Hub, role(), RowKind::Project, client_a.as_str(), Revision::ZERO).unwrap_err();
    let current = match refused {
        Rejected::Expect { current } => current,
        other => panic!("refused as {other:?}, not as moved on"),
    };
    assert_eq!(current[0].rev, at);
    assert!(matches!(current[0].now, Some(AnyRow::Project(_))));
    expecting(&mut w, Actor::Hub, role(), RowKind::Project, client_a.as_str(), at).expect("the hub's `expect` at the revision seen goes through");
}
