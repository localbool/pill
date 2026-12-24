//! `#14206 R1`: reads that kept or showed rows by wall from `sealed_in` (or
//! a compartment's own check) alone failed open for a thread with a side
//! sealed in no known compartment: a parent not in the record at all (or
//! past `ROOT_DEPTH`), which `reaching_of` reads as a sealed root outside
//! every project (`Reaching::unknown_wall`). Each fails closed now:
//!
//! - `page::sees_page_on`: no workspace page;
//! - `assistant::is_open_home_thread`: never an open Home thread;
//! - `routine::reach_compartment_seen`: no compartment, open or sealed;
//! - `plain::seen`: no compartment named, open or sealed.
//!
//! The parent's row is deleted inside each check's own context, which is
//! rolled back after it.

use pill_proto::*;
use serde_json::json;

use crate::ctx::{Ctx, R};
use crate::{RecordStore, SqliteStore};

struct Fixture {
    store: SqliteStore,
    owner: MemberId,
    n: u32,
}

impl Fixture {
    fn new() -> Fixture {
        let mut store = SqliteStore::in_memory().unwrap();
        let owner = store.init("A workspace", "The owner", 1_000).unwrap();
        Fixture { store, owner, n: 0 }
    }

    fn made(&mut self, name: &str, args: serde_json::Value) -> String {
        self.n += 1;
        let command: Command = serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"));
        let applied = self.store.apply(&Envelope::new(format!("c{}", self.n), Actor::Member { member: self.owner.clone() }, command), 1_000).unwrap_or_else(|err| panic!("{name}: {err}"));
        let Output::Created { row } = applied.output else { panic!("{name}: {:?}", applied.output) };
        row.id
    }

    fn done(&mut self, name: &str, args: serde_json::Value) {
        self.n += 1;
        let command: Command = serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"));
        self.store.apply(&Envelope::new(format!("c{}", self.n), Actor::Member { member: self.owner.clone() }, command), 1_000).unwrap_or_else(|err| panic!("{name}: {err}"));
    }

    fn thread(&mut self, project: Option<&ProjectId>, parent: Option<&ThreadId>, title: &str) -> ThreadId {
        let mut args = json!({ "title": title });
        if let Some(project) = project {
            args["project"] = json!(project);
        }
        if let Some(parent) = parent {
            args["parent"] = json!({ "thread": parent, "as": "helper" });
        }
        ThreadId::parse(&self.made("thread.create", args)).unwrap()
    }

    fn compartment(&mut self, name: &str, sealed: bool) -> CompartmentId {
        CompartmentId::parse(&self.made("compartment.create", json!({ "name": name, "sealed": sealed }))).unwrap()
    }

    /// Runs `check` as the member with `lost`'s row taken out of the record
    /// (not `gone = 1`), rolled back after.
    fn without<T>(&mut self, lost: &ThreadId, check: impl FnOnce(&mut Ctx) -> R<T>) -> T {
        let member = Actor::Member { member: self.owner.clone() };
        self.store
            .in_test_ctx(member, |ctx| {
                assert_eq!(ctx.conn.execute("DELETE FROM r_thread WHERE id = ?", [lost.as_str()]).unwrap(), 1, "{lost} taken away");
                check(ctx)
            })
            .unwrap()
    }
}

/// Open Home work, sealed work, and a thread outside projects (and one in
/// an open project) whose parent `doomed` is taken away in each check.
struct Walls {
    f: Fixture,
    open_c: CompartmentId,
    sealed_c: CompartmentId,
    home: ThreadId,
    sealed_worker: ThreadId,
    doomed: ThreadId,
    lost: ThreadId,
    lost_open: ThreadId,
}

fn walls() -> Walls {
    let mut f = Fixture::new();
    let open_c = f.compartment("Public", false);
    let sealed_c = f.compartment("Vault", true);
    let launch = ProjectId::parse(&f.made("project.create", json!({ "name": "Spring launch" }))).unwrap();
    f.done("project.set_compartment", json!({ "project": launch, "compartment": open_c }));
    let vault = ProjectId::parse(&f.made("project.create", json!({ "name": "Vault" }))).unwrap();
    f.done("project.set_compartment", json!({ "project": vault, "compartment": sealed_c }));
    let home = f.thread(None, None, "Errands");
    let sealed_worker = f.thread(Some(&vault), None, "Audit");
    let doomed = f.thread(None, None, "Doomed");
    let lost = f.thread(None, Some(&doomed), "Lost");
    let lost_open = f.thread(Some(&launch), Some(&doomed), "Lost in the launch");
    Walls { f, open_c, sealed_c, home, sealed_worker, doomed, lost, lost_open }
}

fn thread_row(ctx: &Ctx, thread: &ThreadId) -> Thread {
    ctx.get::<Thread>(thread.as_str()).unwrap().expect("the thread is there")
}

fn reaching(ctx: &Ctx, thread: &ThreadId) -> Reaching {
    super::reach::reaching(ctx, &thread_row(ctx, thread)).unwrap()
}

/// The premise of every check: a wall `sealed_in` alone never told.
fn behind_an_unknown_wall(ctx: &Ctx, thread: &ThreadId) {
    let mine = reaching(ctx, thread);
    assert!(mine.unknown_wall() && mine.sealed(), "{thread}: {mine:?}");
    assert!(sealed_in(&mine).is_empty(), "{thread}: {mine:?}");
    assert_eq!(wall_of(&mine), Wall::Straddle);
}

#[test]
fn a_workspace_page_is_not_seen_from_behind_an_unknown_wall() {
    let Walls { mut f, home, sealed_worker, doomed, lost, lost_open, .. } = walls();
    let page: Page = serde_json::from_value(json!({ "id": "pag_01JD0000000000000000000009", "title": "Ways of working", "rev": 0, "created_rev": 0 })).unwrap();
    f.without(&doomed, |ctx| {
        assert!(super::page::sees_page_on(ctx.conn, &home, &page)?, "open Home work sees the workspace's page");
        assert!(!super::page::sees_page_on(ctx.conn, &sealed_worker, &page)?);
        for thread in [&lost, &lost_open] {
            behind_an_unknown_wall(ctx, thread);
            assert!(!super::page::sees_page_on(ctx.conn, thread, &page)?, "{thread} saw the workspace's page");
        }
        Ok(())
    });
}

#[test]
fn a_thread_behind_an_unknown_wall_is_never_an_open_home_thread() {
    let Walls { mut f, home, doomed, lost, .. } = walls();
    f.without(&doomed, |ctx| {
        assert!(super::assistant::is_open_home_thread(ctx.conn, &thread_row(ctx, &home))?, "the premise: open Home work");
        behind_an_unknown_wall(ctx, &lost);
        assert!(!super::assistant::is_open_home_thread(ctx.conn, &thread_row(ctx, &lost))?, "a thread behind an unknown wall read as open Home work");
        Ok(())
    });
}

#[test]
fn no_compartment_is_told_to_a_thread_behind_an_unknown_wall() {
    let Walls { mut f, open_c, sealed_c, home, sealed_worker, doomed, lost, lost_open } = walls();
    f.without(&doomed, |ctx| {
        let told = |ctx: &Ctx, thread: &ThreadId, compartment: &CompartmentId| -> R<(bool, bool)> {
            let mine = reaching(ctx, thread);
            let row = serde_json::to_value(ctx.get::<Compartment>(compartment.as_str())?.unwrap()).unwrap();
            Ok((
                super::routine::reach_compartment_seen(ctx, &mine, compartment)?,
                super::plain::seen(ctx, &mine, false, RowKind::Compartment, compartment.as_str(), &row)?,
            ))
        };
        // Open work is told of the open one, sealed work of its own.
        assert_eq!(told(ctx, &home, &open_c)?, (true, true));
        assert_eq!(told(ctx, &home, &sealed_c)?, (false, false));
        assert_eq!(told(ctx, &sealed_worker, &sealed_c)?, (true, true));
        assert_eq!(told(ctx, &sealed_worker, &open_c)?, (false, false), "sealed work is told of no open compartment");
        // Behind a wall no one can see: of neither.
        for thread in [&lost, &lost_open] {
            behind_an_unknown_wall(ctx, thread);
            assert_eq!(told(ctx, thread, &open_c)?, (false, false), "{thread}: told of the open compartment");
            assert_eq!(told(ctx, thread, &sealed_c)?, (false, false), "{thread}: told of the sealed compartment");
        }
        // Nor when a known sealed side stands beside the unknown one.
        let mut beside = reaching(ctx, &lost);
        beside.own = reaching(ctx, &sealed_worker).own;
        assert!(beside.unknown_wall() && sealed_in(&beside).len() == 1, "{beside:?}");
        let row = serde_json::to_value(ctx.get::<Compartment>(sealed_c.as_str())?.unwrap()).unwrap();
        assert!(!super::routine::reach_compartment_seen(ctx, &beside, &sealed_c)?);
        assert!(!super::plain::seen(ctx, &beside, false, RowKind::Compartment, sealed_c.as_str(), &row)?);
        Ok(())
    });
}

/// `AccessPolicy::audience_allows_side`: a skill or MCP server open to
/// everyone (`AudienceScope::All`) is named to open Home work, and never to
/// a thread behind a wall no one can see.
#[test]
fn a_skill_open_to_all_is_not_named_from_behind_an_unknown_wall() {
    let Walls { mut f, home, doomed, lost, lost_open, .. } = walls();
    let row = json!({ "access": AccessPolicy::open() });
    f.without(&doomed, |ctx| {
        for kind in [RowKind::Skill, RowKind::McpServer] {
            assert!(super::plain::seen(ctx, &reaching(ctx, &home), false, kind, "skl_01JD0000000000000000000009", &row)?, "{kind:?}: open Home work");
            for thread in [&lost, &lost_open] {
                behind_an_unknown_wall(ctx, thread);
                assert!(!super::plain::seen(ctx, &reaching(ctx, thread), false, kind, "skl_01JD0000000000000000000009", &row)?, "{kind:?}: named to {thread}");
            }
        }
        Ok(())
    });
}
