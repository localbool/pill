//! A wait on what work needs never outlives what it needs.
//!
//! Owed work keeps a connection, a Git account (or anything else it needs)
//! from being removed. Work that is closed or dropped does not, and when
//! what it waited on goes, the wait goes with it: reopened, the item waits
//! on nothing that is gone, and its project can still be sealed or moved.
//! A record from before this, holding such a wait, is mended on reopen and
//! does not stop a seal.
//!
//! Run with `cargo test -p pill-record --test items dangling_waits::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

fn connection(w: &mut World, name: &str) -> ConnectionId {
    made(&w.ok(
        w.member(),
        Command::ConnectionMake(ConnectionMake {
            id: None,
            name: name.into(),
            reader: "blob:reader-1".into(),
            runs_on: RunsOn::Kind { kind: "any".into() },
            declares: Declares {
                reads: vec![Readable {
                    what: "inbox".into(),
                    options: Vec::new(),
                }],
                ..Declares::default()
            },
            credential: Some(format!("mail/{name}")),
            kind: None,
            backend: ConnectionBackend::Reader,
            summary: None,
            use_when: None,
            reach: None,
            reader_text: None,
        }),
    ))
}

fn git_account(w: &mut World, login: &str) -> GitAccountId {
    made(&w.ok(
        w.member(),
        Command::GitAccountAdd(GitAccountAdd {
            id: None,
            forge: Forge::Github,
            host: String::new(),
            base_url: None,
            login: login.into(),
            sign_in: GitSignIn::App {
                secret_ref: format!("github/{login}"),
                how: GitAuth::Token,
            },
            token: None,
        }),
    ))
}

fn needs_connection(connection: &ConnectionId) -> Needs {
    Needs::Connection {
        connection: connection.clone(),
    }
}

fn needs_git(git_account: &GitAccountId) -> Needs {
    Needs::GitAccount {
        git_account: git_account.clone(),
    }
}

fn wait_on(item: &ItemId, of: &Needs) -> Command {
    Command::WaitAdd(WaitAdd {
        retention_sources: Default::default(),
        waiter: Waiter::Item { item: item.clone() },
        on: WaitOn::Needs { of: of.clone() },
        why: "the replies come there".into(),
        stuck_after: None,
    })
}

fn remove_connection(connection: &ConnectionId) -> Command {
    Command::ConnectionRemove(ConnectionRemove {
        connection: connection.clone(),
        then: None,
    })
}

fn remove_git(git_account: &GitAccountId) -> Command {
    Command::GitAccountRemove(OnGitAccount {
        git_account: git_account.clone(),
    })
}

fn drop_item(item: &ItemId) -> Command {
    Command::ItemDrop(ItemNote {
        retention_sources: Default::default(),
        item: item.clone(),
        note: "Not needed after all".into(),
    })
}

fn reopen(item: &ItemId) -> Command {
    Command::ItemReopen(ItemNote {
        retention_sources: Default::default(),
        item: item.clone(),
        note: "Needed again".into(),
    })
}

/// Moves the project into a new sealed compartment: what checks the reach
/// of every resource its owed work waits on.
fn seal(w: &mut World, project: &ProjectId, name: &str) -> Result<Applied, Rejected> {
    let sealed: CompartmentId = made(&w.ok(
        w.member(),
        Command::CompartmentCreate(CompartmentCreate {
            id: None,
            name: name.into(),
            sealed: true,
        }),
    ));
    w.send(
        w.member(),
        Command::ProjectSetCompartment(ProjectSetCompartment {
            project: project.clone(),
            compartment: Some(sealed),
        }),
    )
}

fn waits_on(w: &World, item: &ItemId, of: &Needs) -> bool {
    w.item(item)
        .waits_on
        .iter()
        .any(|wait| matches!(&wait.on, WaitOn::Needs { of: on } if on == of))
}

/// The `wait.removed` events that took a wait on `of` off `item`.
fn removed(applied: &Applied, item: &ItemId, of: &Needs) -> usize {
    let on = serde_json::to_value(WaitOn::Needs { of: of.clone() }).unwrap();
    events_of(&applied.events, EventKind::WaitRemoved)
        .into_iter()
        .filter(|e| e.row.id == item.as_str() && e.detail["on"] == on)
        .count()
}

/// A closed item waited on the work inbox. The inbox is removed: the wait
/// goes with it, said once. Reopened, the item waits on nothing gone, and
/// its project moves into a sealed compartment.
#[test]
fn a_closed_items_wait_goes_with_the_connection_it_needed() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The launch");
    let inbox = connection(&mut w, "Work email");
    let of = needs_connection(&inbox);
    let (item, _) = w.file(w.member(), item_under(&outcome, "Answer the press"));
    w.ok(w.member(), wait_on(&item, &of));
    w.close(&item, "Answered");
    assert!(waits_on(&w, &item, &of), "closed, it still names the inbox");

    let gone = w.ok(w.member(), remove_connection(&inbox));
    assert!(w.store.find::<Connection>(inbox.as_str()).unwrap().is_none());
    assert!(!waits_on(&w, &item, &of), "the wait went with the inbox");
    assert_eq!(removed(&gone, &item, &of), 1, "and said so");
    assert_eq!(w.item(&item).state, ItemState::Closed, "closed as it was");

    let back = w.ok(w.member(), reopen(&item));
    assert_eq!(w.item(&item).state, ItemState::Open);
    assert!(!waits_on(&w, &item, &of));
    assert_eq!(removed(&back, &item, &of), 0, "nothing left to take off");

    seal(&mut w, &launch, "The client's").expect("the project moves, sealed");
}

/// A dropped item waited on a Git account. The account is removed: the wait
/// goes with it. Reopened, its project moves into a sealed compartment.
#[test]
fn a_dropped_items_wait_goes_with_the_git_account_it_needed() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The launch");
    let github = git_account(&mut w, "octo-team");
    let of = needs_git(&github);
    let (item, _) = w.file(w.member(), item_under(&outcome, "Tag the release"));
    w.ok(w.member(), wait_on(&item, &of));
    w.ok(w.member(), drop_item(&item));
    assert!(waits_on(&w, &item, &of));

    let gone = w.ok(w.member(), remove_git(&github));
    assert!(w.store.find::<GitAccount>(github.as_str()).unwrap().is_none());
    assert!(!waits_on(&w, &item, &of));
    assert_eq!(removed(&gone, &item, &of), 1);
    assert_eq!(w.item(&item).state, ItemState::Dropped);

    w.ok(w.member(), reopen(&item));
    assert_eq!(w.item(&item).state, ItemState::Open);
    assert!(!waits_on(&w, &item, &of));

    seal(&mut w, &launch, "The client's").expect("the project moves, sealed");
}

/// Only the removed one's waits go: a closed item that also waits on
/// another inbox keeps that wait, and another closed item on the removed
/// one loses its own.
#[test]
fn only_waits_on_what_was_removed_go() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The launch");
    let work = connection(&mut w, "Work email");
    let home = connection(&mut w, "Home email");
    let (both, _) = w.file(w.member(), item_under(&outcome, "Answer the press"));
    let (one, _) = w.file(w.member(), item_under(&outcome, "Send the invites"));
    w.ok(w.member(), wait_on(&both, &needs_connection(&work)));
    w.ok(w.member(), wait_on(&both, &needs_connection(&home)));
    w.ok(w.member(), wait_on(&one, &needs_connection(&work)));
    w.close(&both, "Answered");
    w.ok(w.member(), drop_item(&one));

    let gone = w.ok(w.member(), remove_connection(&work));
    assert!(!waits_on(&w, &both, &needs_connection(&work)));
    assert!(waits_on(&w, &both, &needs_connection(&home)), "the other inbox's wait stays");
    assert!(!waits_on(&w, &one, &needs_connection(&work)));
    assert_eq!(removed(&gone, &both, &needs_connection(&work)), 1);
    assert_eq!(removed(&gone, &one, &needs_connection(&work)), 1);

    w.ok(w.member(), reopen(&both));
    assert!(waits_on(&w, &both, &needs_connection(&home)), "reopened with the wait on what is there");
}

/// Owed work still keeps what it needs: removing an inbox or a Git account
/// an open item waits on is refused, naming the item, and the wait stays.
#[test]
fn what_open_work_needs_is_still_not_removed() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The launch");
    let inbox = connection(&mut w, "Work email");
    let github = git_account(&mut w, "octo-team");
    let (item, _) = w.file(w.member(), item_under(&outcome, "Answer the press"));
    w.ok(w.member(), wait_on(&item, &needs_connection(&inbox)));
    w.ok(w.member(), wait_on(&item, &needs_git(&github)));

    let refused = w.refused(w.member(), remove_connection(&inbox));
    assert!(matches!(refused, Rejected::Conflict { .. }), "{refused}");
    assert!(refused.to_string().contains("Answer the press"), "{refused}");
    let refused = w.refused(w.member(), remove_git(&github));
    assert!(matches!(refused, Rejected::Conflict { .. }), "{refused}");
    assert!(refused.to_string().contains("Answer the press"), "{refused}");

    assert!(w.store.find::<Connection>(inbox.as_str()).unwrap().is_some());
    assert!(w.store.find::<GitAccount>(github.as_str()).unwrap().is_some());
    assert!(waits_on(&w, &item, &needs_connection(&inbox)));
    assert!(waits_on(&w, &item, &needs_git(&github)));
}

/// A record written before removals took such waits off: a closed item
/// still waits on an inbox that is gone. Reopened, the wait comes off,
/// said once; the project then moves into a sealed compartment.
#[test]
fn a_dangling_wait_from_an_older_record_is_taken_off_on_reopen() {
    let path = temp_db("reopen");
    let mut w = World::with(pill_record::SqliteStore::open(&path).unwrap());
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The launch");
    let inbox = connection(&mut w, "Work email");
    let of = needs_connection(&inbox);
    let (item, _) = w.file(w.member(), item_under(&outcome, "Answer the press"));
    w.ok(w.member(), wait_on(&item, &of));
    w.close(&item, "Answered");
    // As an older build removed it: the row goes, the wait stays.
    gone_behind_the_records_back(&path, "connection", inbox.as_str());
    assert!(w.store.find::<Connection>(inbox.as_str()).unwrap().is_none());
    assert!(waits_on(&w, &item, &of));

    let back = w.ok(w.member(), reopen(&item));
    assert_eq!(w.item(&item).state, ItemState::Open);
    assert!(!waits_on(&w, &item, &of), "reopened, it waits on nothing gone");
    assert_eq!(removed(&back, &item, &of), 1, "and says the wait went");

    seal(&mut w, &launch, "The client's").expect("the project moves, sealed");
    let _ = std::fs::remove_file(&path);
}

/// Owed work in an older record already waits on a Git account that is
/// gone (reopened before reopening took such waits off): its project still
/// moves into a sealed compartment, the wait holding nothing in or out of
/// reach.
#[test]
fn a_dangling_wait_on_owed_work_does_not_stop_a_seal() {
    let path = temp_db("owed");
    let mut w = World::with(pill_record::SqliteStore::open(&path).unwrap());
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The launch");
    let github = git_account(&mut w, "octo-team");
    let of = needs_git(&github);
    let (item, _) = w.file(w.member(), item_under(&outcome, "Tag the release"));
    w.ok(w.member(), wait_on(&item, &of));
    gone_behind_the_records_back(&path, "git_account", github.as_str());
    assert!(w.store.find::<GitAccount>(github.as_str()).unwrap().is_none());
    assert_eq!(w.item(&item).state, ItemState::Open);
    assert!(waits_on(&w, &item, &of));

    seal(&mut w, &launch, "The client's").expect("the project moves, sealed");
    let _ = std::fs::remove_file(&path);
}

fn temp_db(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("pill-dangling-waits-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir.join("record.db")
}

/// Marks a row gone straight in the database, as nothing in the record
/// would: the state an older build's removal left.
fn gone_behind_the_records_back(path: &std::path::Path, kind: &str, id: &str) {
    let conn = rusqlite::Connection::open(path).unwrap();
    let changed = conn
        .execute(&format!("UPDATE r_{kind} SET gone = 1 WHERE id = ?1"), [id])
        .unwrap();
    assert_eq!(changed, 1, "the {kind} row {id} is there to mark");
}
