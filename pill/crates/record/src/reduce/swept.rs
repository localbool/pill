//! What a hidden Hive worker the hub swept left behind: its asks, pages,
//! notices and decisions outlive it.
//!
//! `check_ins::sweep` removes an archived hidden check-in once it ages out
//! (`run::remove_hidden_worker`), its row kept whole (`gone`): whose
//! it was, its project and its parents are told by that row still. So who
//! may read what it left is decided from the row, by the rules that held
//! while it was there: [`sees_swept_hidden_worker`], the one place that
//! says so.
//!
//! It is never a live thread again: no list, sight or claim takes it for
//! one. And it is hidden hub workers alone. Any other removed thread (one
//! the member removed) keeps failing closed everywhere.

use std::cell::RefCell;
use std::collections::HashMap;

use pill_proto::*;
use rusqlite::Connection;

use super::assistant::Owners;
use crate::ctx::{self, Stop, R};
use crate::store::StoreError;

/// The project of a swept hidden hub worker whose asks, pages, notices and
/// decisions a viewer may read; none for every other thread, whatever the
/// reason, so nothing tells one the viewer may not see from one never
/// there. All of these hold:
///
/// - the thread is gone, its row kept (a live one is decided as any live
///   thread is, never here);
/// - it was a hidden hub worker (`ThreadOrigin::is_hidden_hub`), of a
///   project that is still there;
/// - `mine`, the viewer's reach, sees that project's work and the worker's
///   own (its parents' sides too), across no sealed wall (`sees_thread`);
/// - the assistant does not hold it from the viewer: `viewer`, the calling
///   thread (`assistant::holds_removed_from`), or with none a project's or
///   a routine's work (`assistant::held_from_work`).
pub(crate) fn sees_swept_hidden_worker(conn: &Connection, viewer: Option<&ThreadId>, mine: &Reaching, thread: &ThreadId) -> R<Option<ProjectId>> {
    let held = |row: &Thread| match viewer {
        Some(viewer) => super::assistant::holds_removed_from(conn, viewer, row),
        None => super::assistant::held_from_work(conn, row),
    };
    Ok(seen_through(conn, &crate::registry::Look(conn), mine, held, thread)?.map(|(_, project)| project))
}

/// The kept row of a swept hidden hub worker whose leavings the thread
/// `viewer` may read ([`sees_swept_hidden_worker`]): for a rule that judges
/// who answers for what it left by the row, as it judges a live thread's.
pub(crate) fn seen_row(conn: &Connection, viewer: &ThreadId, thread: &ThreadId) -> R<Option<Thread>> {
    let look = crate::registry::Look(conn);
    let Some(me) = ctx::get::<Thread>(conn, viewer.as_str())? else { return Ok(None) };
    let held = |row: &Thread| super::assistant::holds_removed_from(conn, viewer, row);
    Ok(seen_through(conn, &look, &reaching_of(&me, &look)?, held, thread)?.map(|(row, _)| row))
}

/// The kept row and the project of a hidden hub worker that is gone, its
/// project still there: what the member, who sees every thread, is told it
/// by. None for every other thread, a live one too.
fn gone_worker<L: ReachLookup<Error = Stop>>(conn: &Connection, look: &L, thread: &ThreadId) -> R<Option<(Thread, ProjectId)>> {
    if ctx::get::<Thread>(conn, thread.as_str())?.is_some() {
        return Ok(None);
    }
    let Some(row) = super::registry::any_thread(conn, thread.as_str())?.filter(|row| row.origin.is_hidden_hub()) else { return Ok(None) };
    let Some(project) = row.project.clone() else { return Ok(None) };
    if look.project(&project)?.is_none() {
        return Ok(None);
    }
    Ok(Some((row, project)))
}

/// [`sees_swept_hidden_worker`], projects and compartments looked up
/// through `look`, and whether the assistant holds it from the viewer told
/// by `held`.
fn seen_through<L: ReachLookup<Error = Stop>>(conn: &Connection, look: &L, mine: &Reaching, held: impl FnOnce(&Thread) -> R<bool>, thread: &ThreadId) -> R<Option<(Thread, ProjectId)>> {
    let Some((row, project)) = gone_worker(conn, look, thread)? else { return Ok(None) };
    if !sees_thread(mine, &Reaching::work(reach_ctx_of(Some(&project), look)?)) || !sees_thread(mine, &reaching_of(&row, look)?) {
        return Ok(None);
    }
    Ok((!held(&row)?).then_some((row, project)))
}

/// [`sees_swept_hidden_worker`] asked by one reader of many, for a read of
/// many rows: each thread is looked up once, and so is each project and
/// compartment, and what the assistant holds from the reader is read once
/// for them all. Only for one read of the record: what it was told is not
/// told again.
pub struct SweptWorkers<'a> {
    conn: &'a Connection,
    /// The thread that reads, and what reaches it: none for the member, who
    /// sees every one ([`gone_worker`]).
    reader: Option<(Reaching, HeldFrom<'a>)>,
    look: KeptLook<'a>,
    known: HashMap<ThreadId, Option<ProjectId>>,
}

impl<'a> SweptWorkers<'a> {
    pub(crate) fn of(conn: &'a Connection, viewer: ThreadId, mine: Reaching) -> SweptWorkers<'a> {
        SweptWorkers { reader: Some((mine, HeldFrom { conn, viewer, told_by: None })), ..SweptWorkers::of_member(conn) }
    }

    pub(crate) fn of_member(conn: &'a Connection) -> SweptWorkers<'a> {
        SweptWorkers { conn, reader: None, look: KeptLook { conn, projects: RefCell::default(), compartments: RefCell::default() }, known: HashMap::new() }
    }

    /// The project of the swept hidden worker `thread`, where its reader
    /// may read what it left; none for any other thread.
    pub fn project_of(&mut self, thread: &ThreadId) -> Result<Option<ProjectId>, StoreError> {
        if let Some(known) = self.known.get(thread) {
            return Ok(known.clone());
        }
        let found = match &mut self.reader {
            Some((mine, held)) => seen_through(self.conn, &self.look, mine, |row| held.holds(row), thread)?,
            None => gone_worker(self.conn, &self.look, thread)?,
        };
        let found = found.map(|(_, project)| project);
        self.known.insert(thread.clone(), found.clone());
        Ok(found)
    }
}

/// `assistant::holds_removed_from` for one viewer asked of many threads:
/// its filter, and what tells whose each thread is, read once, when first
/// asked.
struct HeldFrom<'a> {
    conn: &'a Connection,
    viewer: ThreadId,
    told_by: Option<(RecallFilter, Owners<'a>)>,
}

impl HeldFrom<'_> {
    fn holds(&mut self, row: &Thread) -> R<bool> {
        if row.id == self.viewer {
            return Ok(false);
        }
        if self.told_by.is_none() {
            self.told_by = Some((super::assistant::reader_filter(self.conn, &self.viewer)?, Owners::of(self.conn)?));
        }
        let Some((filter, owners)) = &mut self.told_by else { return Ok(true) };
        Ok(!owners.passes(filter, row)?)
    }
}

/// `registry::Look`, each project and compartment read once.
struct KeptLook<'a> {
    conn: &'a Connection,
    projects: RefCell<HashMap<ProjectId, Option<Project>>>,
    compartments: RefCell<HashMap<CompartmentId, Option<Compartment>>>,
}

impl ReachLookup for KeptLook<'_> {
    type Error = Stop;
    /// Removed or not, as `registry::Look` reads a parent.
    fn thread(&self, id: &ThreadId) -> R<Option<Thread>> {
        super::registry::any_thread(self.conn, id.as_str())
    }
    fn project(&self, id: &ProjectId) -> R<Option<Project>> {
        if let Some(found) = self.projects.borrow().get(id) {
            return Ok(found.clone());
        }
        let found = ctx::get::<Project>(self.conn, id.as_str())?;
        self.projects.borrow_mut().insert(id.clone(), found.clone());
        Ok(found)
    }
    fn compartment(&self, id: &CompartmentId) -> R<Option<Compartment>> {
        if let Some(found) = self.compartments.borrow().get(id) {
            return Ok(found.clone());
        }
        let found = ctx::get::<Compartment>(self.conn, id.as_str())?;
        self.compartments.borrow_mut().insert(id.clone(), found.clone());
        Ok(found)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::ctx::Ctx;
    use crate::reduce::sight::Viewer;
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

        fn apply(&mut self, actor: Actor, command: Command) -> String {
            self.n += 1;
            let applied = self.store.apply(&Envelope::new(format!("c{}", self.n), actor, command), 1_000).unwrap_or_else(|err| panic!("{err}"));
            match applied.output {
                Output::Created { row } => row.id,
                Output::Raised { ask } => ask.id.to_string(),
                _ => String::new(),
            }
        }

        fn member(&mut self, name: &str, args: serde_json::Value) -> String {
            let owner = Actor::Member { member: self.owner.clone() };
            self.apply(owner, serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}")))
        }

        fn project(&mut self, name: &str, sealed: bool) -> ProjectId {
            let project = self.member("project.create", json!({ "name": name }));
            if sealed {
                let wall = self.member("compartment.create", json!({ "name": name, "sealed": true }));
                self.member("project.set_compartment", json!({ "project": project, "compartment": wall }));
            }
            project.parse().unwrap()
        }

        fn thread(&mut self, project: Option<&ProjectId>, title: &str) -> ThreadId {
            self.member("thread.create", json!({ "project": project, "title": title })).parse().unwrap()
        }

        /// A hidden hub worker, as the hub makes a check-in.
        fn worker(&mut self, project: Option<&ProjectId>, parent: Option<&ThreadId>) -> ThreadId {
            let mut create: pill_proto::command::ThreadCreate = serde_json::from_value(json!({ "project": project, "title": "Check-in" })).unwrap();
            create.parent = parent.map(|parent| ThreadParent { thread: parent.clone(), parent_as: ParentAs::Helper });
            create.origin = Some(ThreadOrigin::Hub { why: "a check-in".into(), hidden: true, scope: None });
            self.apply(Actor::Hub, Command::ThreadCreate(create)).parse().unwrap()
        }

        /// Runs `check` with those rows gone (`gone = 1`, kept), rolled back
        /// after.
        fn gone(&mut self, rows: &[&str], check: impl FnOnce(&mut Ctx)) {
            let member = Actor::Member { member: self.owner.clone() };
            self.gone_to(member, rows, check);
        }

        /// [`Fixture::gone`], checked as `actor`.
        fn gone_to(&mut self, actor: Actor, rows: &[&str], check: impl FnOnce(&mut Ctx)) {
            self.store
                .in_test_ctx(actor, |ctx| {
                    for id in rows {
                        let table = if id.starts_with("prj_") { "r_project" } else { "r_thread" };
                        assert_eq!(ctx.conn.execute(&format!("UPDATE {table} SET gone = 1 WHERE id = ?"), [id]).unwrap(), 1, "{id}");
                    }
                    check(ctx);
                    Ok(())
                })
                .unwrap();
        }
    }

    /// Whether `viewer` may read what `thread` left: asked once, and of many.
    fn seen(ctx: &Ctx, viewer: &ThreadId, thread: &ThreadId) -> Option<ProjectId> {
        let row = ctx.get::<Thread>(viewer.as_str()).unwrap().expect("the viewer is there");
        let mine = crate::reduce::reach::reaching(ctx, &row).unwrap();
        let once = sees_swept_hidden_worker(ctx.conn, Some(viewer), &mine, thread).unwrap();
        let mut many = SweptWorkers::of(ctx.conn, viewer.clone(), mine);
        assert_eq!(many.project_of(thread).unwrap(), once);
        assert_eq!(many.project_of(thread).unwrap(), once, "told again alike");
        assert_eq!(seen_row(ctx.conn, viewer, thread).unwrap().and_then(|row| row.project), once, "by its row alike");
        once
    }

    #[test]
    fn only_a_gone_hidden_worker_of_a_project_still_there_is_told_and_on_its_side_of_a_wall() {
        let mut f = Fixture::new();
        let (launch, vault) = (f.project("Spring launch", false), f.project("Vault", true));
        let (peer, home, inside) = (f.thread(Some(&launch), "Planning"), f.thread(None, "Errands"), f.thread(Some(&vault), "Audit"));
        let plain = f.thread(Some(&launch), "Old notes");
        let (open, walled, homeless) = (f.worker(Some(&launch), None), f.worker(Some(&vault), None), f.worker(None, None));
        // An open project's worker under a sealed thread straddles the wall.
        let across = f.worker(Some(&launch), Some(&inside));
        let never: ThreadId = "thr_01JD0000000000000000000009".parse().unwrap();

        f.gone(&[], |ctx| {
            for thread in [&open, &walled, &across, &plain, &never] {
                assert_eq!((seen(ctx, &peer, thread), seen(ctx, &inside, thread)), (None, None), "{thread} is not gone");
            }
        });
        let all = [open.as_str(), walled.as_str(), homeless.as_str(), across.as_str(), plain.as_str()];
        f.gone(&all, |ctx| {
            for viewer in [&peer, &home] {
                assert_eq!(seen(ctx, viewer, &open), Some(launch.clone()));
                assert_eq!(seen(ctx, viewer, &walled), None);
            }
            assert_eq!((seen(ctx, &inside, &walled), seen(ctx, &inside, &open)), (Some(vault.clone()), None));
            for viewer in [&peer, &home, &inside] {
                for thread in [&homeless, &across, &plain, &never] {
                    assert_eq!(seen(ctx, viewer, thread), None, "{viewer} told of {thread}");
                }
            }
            // The member sees every one of them that is a project's.
            let mut member = SweptWorkers::of_member(ctx.conn);
            for (thread, of) in [(&open, Some(&launch)), (&walled, Some(&vault)), (&across, Some(&launch)), (&homeless, None), (&plain, None), (&never, None), (&peer, None)] {
                assert_eq!(member.project_of(thread).unwrap().as_ref(), of, "the member, of {thread}");
            }
        });
        f.gone(&[open.as_str(), launch.as_str()], |ctx| {
            assert_eq!(seen(ctx, &home, &open), None, "its project is gone");
        });
    }

    /// A routine's run, and a project's work, with no thread of their own,
    /// see a swept check-in's page (a note on it an item reports) as a
    /// thread of that work does.
    #[test]
    fn work_with_no_thread_sees_a_swept_workers_page_on_its_side_of_the_wall() {
        let mut f = Fixture::new();
        let (launch, vault) = (f.project("Spring launch", false), f.project("Vault", true));
        let (open, walled, plain) = (f.worker(Some(&launch), None), f.worker(Some(&vault), None), f.thread(Some(&launch), "Old notes"));
        let note_by = |f: &mut Fixture, thread: &ThreadId| -> SourceOf {
            let by = Actor::Thread { thread: thread.clone() };
            let command = |name: &str, args: serde_json::Value| serde_json::from_value(json!({ "name": name, "args": args })).unwrap();
            let page = f.apply(by.clone(), command("page.create", json!({ "title": "What it found", "kind": "markdown", "blob": format!("sha256:{}", "a".repeat(64)) })));
            let note = f.apply(by, command("note.add", json!({ "page": page, "kind": "text", "body": "Check the count." })));
            SourceOf::Note { note: note.parse().unwrap() }
        };
        let (on_open, on_walled, on_plain) = (note_by(&mut f, &open), note_by(&mut f, &walled), note_by(&mut f, &plain));
        let told = |ctx: &Ctx, project: Option<&ProjectId>| {
            let work = Viewer::work(ctx, project).unwrap();
            [&on_open, &on_walled, &on_plain].map(|from| work.sees_source(ctx, from).unwrap())
        };
        f.gone(&[], |ctx| {
            assert_eq!((told(ctx, Some(&launch)), told(ctx, Some(&vault))), ([true, false, true], [false, true, false]), "the premise");
        });
        f.gone(&[open.as_str(), walled.as_str(), plain.as_str()], |ctx| {
            assert_eq!(told(ctx, Some(&launch)), [true, false, false]);
            assert_eq!(told(ctx, None), [true, false, false]);
            assert_eq!(told(ctx, Some(&vault)), [false, true, false]);
        });
    }

    /// A reference to an ask, a page or a notice a swept check-in left
    /// resolves, told of its project even where the row names none, exactly
    /// where the receiver and a sending thread may each read it: never by
    /// the receiver's sight alone, nor the sender's. The check-in itself is
    /// no thread to refer to, and what any other gone thread left resolves
    /// for none.
    #[test]
    fn a_reference_to_what_a_swept_worker_left_needs_both_its_sides_to_see_it() {
        use pill_proto::attach::{RefKind, Reference};
        let mut f = Fixture::new();
        let (launch, vault) = (f.project("Spring launch", false), f.project("Vault", true));
        let (peer, home, inside) = (f.thread(Some(&launch), "Planning"), f.thread(None, "Errands"), f.thread(Some(&vault), "Audit"));
        let (open, walled, plain) = (f.worker(Some(&launch), None), f.worker(Some(&vault), None), f.thread(Some(&launch), "Old notes"));
        let mut left_by = |thread: &ThreadId| -> Vec<Reference> {
            let by = Actor::Thread { thread: thread.clone() };
            let command = |name: &str, args: serde_json::Value| serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"));
            let context = "A thread asks so its work can go on: this ask is a test fixture.";
            let ask = f.apply(by.clone(), command("ask.raise", json!({ "title": "Which venue?", "context": context, "blocking": false, "parts": [{ "id": "p1", "kind": "text", "question": "Which venue?", "multiline": false, "required": true }] })));
            let page = f.apply(by.clone(), command("page.create", json!({ "title": "What it found", "kind": "markdown", "blob": format!("sha256:{}", "a".repeat(64)) })));
            let posted = f.apply(by.clone(), command("notice.post", json!({ "text": "The venue is booked" })));
            let about = f.apply(by, command("notice.post", json!({ "text": "Look at this one", "thread": thread })));
            [(RefKind::Ask, ask), (RefKind::Page, page), (RefKind::Notice, posted), (RefKind::Notice, about)].map(|(kind, id)| Reference { kind, id }).to_vec()
        };
        let left = [(&open, left_by(&open), Some(&launch)), (&walled, left_by(&walled), Some(&vault)), (&plain, left_by(&plain), None)];
        let owner = Actor::Member { member: f.owner.clone() };
        let gone = [open.as_str(), walled.as_str(), plain.as_str()];
        // Whether `who` (none: the member, or work with no thread, of
        // `project`) may read what a check-in of `of` left.
        let sees = |who: Option<&ThreadId>, project: Option<&ProjectId>, of: &ProjectId| match who {
            Some(who) => (who == &inside) == (of == &vault),
            None => (project == Some(&vault)) == (of == &vault),
        };
        let mut resolved = 0;
        for sender in [None, Some(&peer), Some(&home), Some(&inside)] {
            let actor = sender.map_or(owner.clone(), |thread| Actor::Thread { thread: thread.clone() });
            for named in [true, false] {
                f.gone_to(actor.clone(), &gone, |ctx| {
                    if !named {
                        for table in ["r_ask", "r_page", "r_notice"] {
                            ctx.conn.execute(&format!("UPDATE {table} SET body = json_remove(body, '$.project')"), []).unwrap();
                        }
                    }
                    for (to, project) in [(Some(&peer), None), (Some(&home), None), (Some(&inside), None), (None, Some(&launch)), (None, Some(&vault))] {
                        for (thread, refs, of) in &left {
                            for r in refs {
                                let told = crate::reduce::attach::resolve_noted(ctx, to, project, r);
                                let seen = of.is_some_and(|of| sees(to, project, of) && (sender.is_none() || sees(sender, None, of)));
                                let what = format!("{:?} of {thread}, from {sender:?} to {to:?} of {project:?}, project named: {named}", r.kind);
                                match told {
                                    Ok(told) => {
                                        assert!(seen, "{what}: {told:?}");
                                        assert_eq!(told.project.as_ref(), *of, "{what}");
                                        assert!(told.notice.is_none_or(|said| said.thread.is_none()), "{what}: named as a thread");
                                        resolved += 1;
                                    }
                                    Err(Stop::No(Rejected::NotFound { row })) => assert!(!seen && row.id == r.id, "{what}"),
                                    Err(_) => panic!("{what}: refused another way"),
                                }
                            }
                            let itself = Reference { kind: RefKind::Thread, id: thread.to_string() };
                            assert!(matches!(crate::reduce::attach::resolve_noted(ctx, to, project, &itself), Err(Stop::No(Rejected::NotFound { .. }))), "{thread} is no thread to refer to");
                        }
                    }
                });
            }
        }
        assert!(resolved > 0, "the premise: some resolve");
    }
}
