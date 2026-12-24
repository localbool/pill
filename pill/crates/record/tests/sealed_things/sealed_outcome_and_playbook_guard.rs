//! Every `outcome.*` command, `playbook.file`, and the roles a
//! `playbook.create` or `playbook.update` step names are checked against a
//! sealed wall before the command's own checks (`setting::guard`'s
//! `outcome_and_playbook_seen`): an outcome, a parent, a thread an outcome
//! is handed to, a playbook or a role across a sealed compartment either
//! way (or of a straddler's own project) is refused word for word as one
//! that is not there, naming the id given, and nothing is changed, filed or
//! asked. Before, a thread named another compartment's outcome by its id
//! and renamed, restated, ranked, parked, resumed, moved or closed it; read
//! its keeper's id back from `outcome.hand_over`; told a sealed outcome's
//! state and the playbook it started from out of `playbook.file`; and read
//! a sealed role's name out of a playbook's step check.
//!
//! Each probe below is collected rather than panicking at the first one, so
//! a run says how many of them leak.
//!
//! `itm_01M9GTRT40JRG8E593PV58DHRS` (`waves/active #8806`).
//!
//! Run with `cargo test -p pill-record --test sealed_things sealed_outcome_and_playbook_guard::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use serde_json::{json, Value};

const GHOST: &str = "01JD0000000000000000000000";
const GHOST_TOO: &str = "01JD0000000000000000000001";

fn command(name: &str, args: Value) -> Command {
    serde_json::from_value(json!({ "name": name, "args": args })).unwrap_or_else(|err| panic!("{name}: {err}"))
}

/// A ghost id of the same kind as `like`.
fn ghost_of(like: &str) -> String {
    format!("{}_{GHOST}", like.split('_').next().unwrap())
}

fn ghost<T: std::str::FromStr>(prefix: &str) -> T
where
    T::Err: std::fmt::Debug,
{
    format!("{prefix}_{GHOST}").parse().expect("a well-formed id")
}

fn scope(project: &ProjectId) -> Value {
    json!({ "kind": "project", "project": project })
}

/// A sealed compartment holding `projects`.
fn seal(w: &mut World, projects: &[&ProjectId], name: &str) {
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: name.into(), sealed: true })));
    for project in projects {
        w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: (*project).clone(), compartment: Some(vault.clone()) }));
    }
}

/// A helper of `root`, started by the member, in `project` or outside any.
/// The member names no role: in a project it is a discussion, in that
/// project's Hive role.
fn helper_of(w: &mut World, root: &ThreadId, project: Option<&ProjectId>, title: &str) -> ThreadId {
    let mut create = new_thread(project, title);
    create.parent = Some(ThreadParent { thread: root.clone(), parent_as: ParentAs::Helper });
    made(&w.ok(w.member(), Command::ThreadCreate(create)))
}

/// What went wrong, collected: a probe that leaks is one line here.
#[derive(Default)]
struct Leaks {
    probes: usize,
    found: Vec<String>,
}

impl Leaks {
    /// `kept` and `missing` are each refused as no row of `kind` naming the
    /// id given, and read word for word alike once the ids are masked.
    fn alike(&mut self, w: &mut World, by: &ThreadId, kind: RowKind, kept: (Command, &str), missing: (Command, &str), what: &str) {
        self.probes += 1;
        let (kept_cmd, kept_id) = kept;
        let (missing_cmd, missing_id) = missing;
        let kept = w.send(World::agent(by), kept_cmd);
        let missing = w.send(World::agent(by), missing_cmd);
        let (kept, missing) = match (kept, missing) {
            (Err(kept), Err(missing)) => (kept, missing),
            (kept, missing) => {
                self.found.push(format!("{what}: accepted (kept {:?} | missing {:?})", kept.map(|a| a.output), missing.map(|a| a.output)));
                return;
            }
        };
        self.same(kind, &kept, kept_id, &missing, missing_id, what);
    }

    /// `kept` reads as no row of `kind` naming `kept_id`, as `missing`
    /// does `missing_id`.
    fn same(&mut self, kind: RowKind, kept: &Rejected, kept_id: &str, missing: &Rejected, missing_id: &str, what: &str) {
        for (refused, id) in [(kept, kept_id), (missing, missing_id)] {
            match refused {
                Rejected::NotFound { row } if row.kind == kind && row.id == id => {}
                other => {
                    self.found.push(format!("{what}: refused as {other}, not as no {kind:?} {id}"));
                    return;
                }
            }
        }
        let masked = |r: &Rejected, id: &str| {
            let json = serde_json::to_string(r).unwrap();
            format!("{r} | {r:?} | {json}").replace(id, "<id>")
        };
        if masked(kept, kept_id) != masked(missing, missing_id) {
            self.found.push(format!("{what}: a kept row and a missing one read apart"));
        }
    }

    /// `kept` is refused as no row of `kind` naming `id`, word for word as
    /// one built for a ghost id.
    fn refused_as(&mut self, w: &mut World, by: &ThreadId, kind: RowKind, cmd: Command, id: &str, what: &str) {
        self.probes += 1;
        match w.send(World::agent(by), cmd) {
            Ok(applied) => self.found.push(format!("{what}: accepted ({:?})", applied.output)),
            Err(kept) => {
                let gone = ghost_of(id);
                let missing = Rejected::NotFound { row: RowRef::new(kind, gone.as_str()) };
                self.same(kind, &kept, id, &missing, &gone, what);
            }
        }
    }

    fn check(&mut self, ok: bool, what: impl Into<String>) {
        self.probes += 1;
        if !ok {
            self.found.push(what.into());
        }
    }

    fn none(self, test: &str) {
        assert!(
            self.found.is_empty(),
            "{test}: {} of {} probes leak across the wall:\n  {}",
            self.found.len(),
            self.probes,
            self.found.join("\n  ")
        );
    }
}

struct Walls {
    /// Sealed, in Vault A.
    client_a: ProjectId,
    /// Sealed, in Vault B.
    rival: ProjectId,
    /// Open.
    launch: ProjectId,
    /// Open.
    office: ProjectId,
}

fn walls(w: &mut World) -> Walls {
    let client_a = w.project("Client A");
    seal(w, &[&client_a], "Vault A");
    let rival = w.project("Rival");
    seal(w, &[&rival], "Vault B");
    let launch = w.project("Spring launch");
    let office = w.project("Office move");
    Walls { client_a, rival, launch, office }
}

/// A project's outcomes, each in one of the states a command answers
/// differently on: open and empty, one with an item still owed under it
/// and a recorded keeper (its Hive), and a parked one.
struct Outcomes {
    plain: OutcomeId,
    owed: OutcomeId,
    parked: OutcomeId,
}

fn outcomes(w: &mut World, project: &ProjectId) -> Outcomes {
    let plain = w.outcome(project, "Plain");
    let owed = w.outcome(project, "Owed");
    w.file(w.member(), item_under(&owed, "Still owed"));
    let hive = w.hive(project);
    w.ok(w.member(), command("outcome.hand_over", json!({ "outcome": owed, "to": hive, "why": "It runs this." })));
    let parked = w.outcome(project, "Parked");
    w.ok(w.member(), command("outcome.park", json!({ "outcome": parked })));
    Outcomes { plain, owed, parked }
}

/// Every outcome and playbook as it stands, revisions aside, and how many
/// items and asks there are.
fn snapshot(w: &World) -> (Vec<Value>, Vec<Value>, usize, usize) {
    let strip = |mut v: Value| {
        v["rev"] = Value::Null;
        v
    };
    let mut outcomes: Vec<Value> = w.store.all::<Outcome>().unwrap().into_iter().map(|o| strip(serde_json::to_value(o).unwrap())).collect();
    outcomes.sort_by_key(|v| v["id"].as_str().unwrap().to_owned());
    let mut books: Vec<Value> = w.store.all::<Playbook>().unwrap().into_iter().map(|p| strip(serde_json::to_value(p).unwrap())).collect();
    books.sort_by_key(|v| v["id"].as_str().unwrap().to_owned());
    (outcomes, books, w.store.all::<Item>().unwrap().len(), w.store.all::<Ask>().unwrap().len())
}

/// Each command naming one outcome by its id, as `by` would send it.
fn on_outcome(t: &str, by: &ThreadId) -> Vec<(&'static str, Command)> {
    let other = format!("out_{GHOST_TOO}");
    vec![
        ("outcome.rename", command("outcome.rename", json!({ "outcome": t, "title": "Leaked across" }))),
        ("outcome.rename, empty title", command("outcome.rename", json!({ "outcome": t, "title": "" }))),
        ("outcome.state", command("outcome.state", json!({ "outcome": t, "text": "Leaked across" }))),
        ("outcome.state, empty text", command("outcome.state", json!({ "outcome": t, "text": "" }))),
        ("outcome.rank", command("outcome.rank", json!({ "outcome": t, "rank": "000100" }))),
        ("outcome.park", command("outcome.park", json!({ "outcome": t }))),
        ("outcome.park, with a wake", command("outcome.park", json!({ "outcome": t, "wake": 9_999_999_999_999i64 }))),
        ("outcome.resume", command("outcome.resume", json!({ "outcome": t }))),
        ("outcome.close", command("outcome.close", json!({ "outcome": t }))),
        ("outcome.move, to the top", command("outcome.move", json!({ "outcome": t }))),
        ("outcome.move, under another", command("outcome.move", json!({ "outcome": t, "parent": other }))),
        ("outcome.hand_over", command("outcome.hand_over", json!({ "outcome": t, "to": by, "why": "Mine now." }))),
        ("outcome.hand_over, empty why", command("outcome.hand_over", json!({ "outcome": t, "to": by, "why": "" }))),
    ]
}

/// The callers of the sweep, each with the outcomes it must not reach.
struct Cast {
    callers: Vec<(&'static str, ThreadId, Vec<ProjectId>)>,
    launch_hive: ThreadId,
    sealed_hive: ThreadId,
    /// An open project's thread under a sealed root, in that open
    /// project's Hive role.
    open_straddler: ThreadId,
    /// A sealed project's thread under an open root, in that sealed
    /// project's Hive role.
    sealed_straddler: ThreadId,
}

fn cast(w: &mut World, walls: &Walls) -> Cast {
    let Walls { client_a, rival, launch, office } = walls;
    // Each project's Hive first, so a straddler in a Hive role is never
    // taken for it.
    let launch_hive = w.hive(launch);
    let sealed_hive = w.hive(client_a);
    w.hive(rival);
    w.hive(office);
    let home = w.thread(None, "Home");
    let launch_worker = w.thread(Some(launch), "Print run");
    let sealed_worker = w.thread(Some(client_a), "Clause review");
    let sealed_helper = helper_of(w, &sealed_worker, None, "Client A, the numbers");
    let launch_hive_role = w.project_role(launch, ProjectRole::Hive);
    let sealed_hive_role = w.project_role(client_a, ProjectRole::Hive);
    let open_straddler = helper_of(w, &sealed_worker, Some(launch), "Spring launch, from Client A");
    let sealed_straddler = helper_of(w, &launch_worker, Some(client_a), "Client A, from the print run");
    for (straddler, role) in [(&open_straddler, &launch_hive_role), (&sealed_straddler, &sealed_hive_role)] {
        assert_eq!(w.store.find::<Thread>(straddler.as_str()).unwrap().unwrap().role.as_ref(), Some(role), "the straddler is in its project's Hive role");
    }
    assert_eq!(w.hive(launch), launch_hive, "the open project's Hive is still its first");
    assert_eq!(w.hive(client_a), sealed_hive, "the sealed project's Hive is still its first");
    let callers = vec![
        ("Home", home, vec![client_a.clone(), rival.clone()]),
        ("open worker", launch_worker, vec![client_a.clone(), rival.clone()]),
        ("open Hive", launch_hive.clone(), vec![client_a.clone(), rival.clone()]),
        ("sealed worker", sealed_worker, vec![launch.clone(), rival.clone()]),
        ("sealed Hive", sealed_hive.clone(), vec![launch.clone(), rival.clone()]),
        ("sealed helper outside projects", sealed_helper, vec![launch.clone(), rival.clone()]),
        ("open straddler", open_straddler.clone(), vec![launch.clone(), client_a.clone()]),
        ("sealed straddler", sealed_straddler.clone(), vec![client_a.clone(), launch.clone()]),
    ];
    Cast { callers, launch_hive, sealed_hive, open_straddler, sealed_straddler }
}

/// Every command naming an outcome by its id, from each side of a wall
/// (open to Vault A, Vault A to open, Vault A to Vault B, and a straddler
/// to its own project and the other side), reads word for word as naming
/// a missing outcome, in each state the outcome may be in (open and empty,
/// owed with a keeper, parked), and every outcome is left as it was.
#[test]
fn an_outcome_across_a_wall_reads_as_no_outcome() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let cast = cast(&mut w, &walls);
    let mut of = std::collections::HashMap::new();
    for project in [&walls.client_a, &walls.rival, &walls.launch, &walls.office] {
        let made = outcomes(&mut w, project);
        of.insert(project.clone(), made);
    }
    let gone = format!("out_{GHOST}");
    let mut leaks = Leaks::default();
    for (who, by, targets) in &cast.callers {
        let before = snapshot(&w);
        for project in targets {
            let o = &of[project];
            for (state, target) in [("open", &o.plain), ("owed and kept", &o.owed), ("parked", &o.parked)] {
                for ((what, kept), (_, missing)) in on_outcome(target.as_str(), by).into_iter().zip(on_outcome(&gone, by)) {
                    leaks.alike(&mut w, by, RowKind::Outcome, (kept, target.as_str()), (missing, &gone), &format!("{who} → {state} outcome of {project}: {what}"));
                }
            }
        }
        leaks.check(snapshot(&w) == before, format!("{who}: an outcome, playbook, item or ask changed"));
    }
    // The keeper's id is never said back to a thread across the wall.
    let keeper = cast.sealed_hive.as_str();
    let (_, open_worker, _) = &cast.callers[1];
    let leaked = w.send(World::agent(open_worker), command("outcome.hand_over", json!({ "outcome": of[&walls.client_a].owed, "to": open_worker, "why": "Mine." })));
    leaks.check(!format!("{leaked:?}").contains(keeper), format!("the sealed keeper's id is said back: {leaked:?}"));
    leaks.none("an_outcome_across_a_wall_reads_as_no_outcome");
}

/// A visible outcome moved under, or a part made under, an outcome across
/// a wall reads as no parent; `outcome.create` and `outcome.reorder` naming
/// a project across a wall (a straddler's own too) read as no project; and
/// reordering a visible project with an outcome across a wall among its
/// order reads as no outcome. Ranks and parents are left as they were.
#[test]
fn a_parent_or_order_across_a_wall_reads_as_no_outcome() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let cast = cast(&mut w, &walls);
    let launch_a = w.outcome(&walls.launch, "Posters");
    let launch_b = w.outcome(&walls.launch, "Flyers");
    let sealed_a = w.outcome(&walls.client_a, "Contract");
    let sealed_b = w.outcome(&walls.client_a, "Invoice");
    let rival_a = w.outcome(&walls.rival, "Bid");
    let gone = format!("out_{GHOST}");
    let no_project: ProjectId = ghost("prj");
    let mut leaks = Leaks::default();
    let before = snapshot(&w);

    // Hive and a worker of each side, its own project visible, the other
    // side's outcomes not.
    let (_, launch_worker, _) = cast.callers[1].clone();
    let (_, sealed_worker, _) = cast.callers[3].clone();
    let sides = [
        ("open Hive", &cast.launch_hive, &walls.launch, &launch_a, &launch_b, vec![&sealed_a, &rival_a]),
        ("open worker", &launch_worker, &walls.launch, &launch_a, &launch_b, vec![&sealed_a, &rival_a]),
        ("sealed Hive", &cast.sealed_hive, &walls.client_a, &sealed_a, &sealed_b, vec![&launch_a, &rival_a]),
        ("sealed worker", &sealed_worker, &walls.client_a, &sealed_a, &sealed_b, vec![&launch_a, &rival_a]),
    ];
    for (who, by, own, mine, sibling, across) in &sides {
        for far in across {
            leaks.alike(
                &mut w,
                by,
                RowKind::Outcome,
                (command("outcome.move", json!({ "outcome": mine, "parent": far })), far.as_str()),
                (command("outcome.move", json!({ "outcome": mine, "parent": gone })), &gone),
                &format!("{who}: outcome.move under {far}"),
            );
            leaks.alike(
                &mut w,
                by,
                RowKind::Outcome,
                (command("outcome.create", json!({ "project": own, "parent": far, "title": "A part" })), far.as_str()),
                (command("outcome.create", json!({ "project": own, "parent": gone, "title": "A part" })), &gone),
                &format!("{who}: outcome.create under {far}"),
            );
            leaks.alike(
                &mut w,
                by,
                RowKind::Outcome,
                (command("outcome.reorder", json!({ "project": own, "order": [sibling, far, mine] })), far.as_str()),
                (command("outcome.reorder", json!({ "project": own, "order": [sibling, gone, mine] })), &gone),
                &format!("{who}: outcome.reorder with {far}"),
            );
        }
    }

    // A project across a wall: open to sealed, sealed to open, and a
    // straddler to its own project.
    let projects = [
        ("open Hive", &cast.launch_hive, &walls.client_a, &sealed_a),
        ("sealed Hive", &cast.sealed_hive, &walls.launch, &launch_a),
        ("sealed Hive to Vault B", &cast.sealed_hive, &walls.rival, &rival_a),
        ("open straddler to its own project", &cast.open_straddler, &walls.launch, &launch_a),
        ("sealed straddler to its own project", &cast.sealed_straddler, &walls.client_a, &sealed_a),
    ];
    for (who, by, project, theirs) in projects {
        let creates = |p: &str| {
            vec![
                ("outcome.create, top level", command("outcome.create", json!({ "project": p, "title": "Ship it" }))),
                ("outcome.create, a part", command("outcome.create", json!({ "project": p, "parent": theirs, "title": "A part" }))),
                ("outcome.reorder, nothing", command("outcome.reorder", json!({ "project": p, "order": [] }))),
                ("outcome.reorder", command("outcome.reorder", json!({ "project": p, "order": [theirs] }))),
            ]
        };
        for ((what, kept), (_, missing)) in creates(project.as_str()).into_iter().zip(creates(no_project.as_str())) {
            leaks.alike(&mut w, by, RowKind::Project, (kept, project.as_str()), (missing, no_project.as_str()), &format!("{who}: {what}"));
        }
    }
    leaks.check(snapshot(&w) == before, "an outcome's rank or parent changed, or one was made");
    leaks.none("a_parent_or_order_across_a_wall_reads_as_no_outcome");
}

// The channel setup the assistant tests use: the built-in iMessage line,
// the member's own, with his assistant on it.

const SENDBLUE: &str = "dev.pill.sendblue";
const OWNER_PHONE: &str = "+1 555 0100";

fn at(kind: &str, address: &str) -> ChannelAddress {
    ChannelAddress { kind: kind.into(), address: address.into() }
}

fn imessage(w: &mut World) {
    w.hub(Command::HubPluginBuiltIn(PluginInstall {
        id: SENDBLUE.into(),
        name: "iMessage".into(),
        version: "1.0.0".into(),
        kind: "channel".into(),
        manifest_hash: format!("sha256:{}", SENDBLUE.len()),
        source: PluginSource::BuiltIn,
        package: format!("/hub/plugins/{SENDBLUE}"),
        permissions: PluginPermissions { network: vec!["api.imessage.example".into()], public_webhook: true, files: Vec::new() },
        offers: PluginOffers { audience: Audience::Contacts, addresses: vec!["phone".into(), "email".into()], voices: false, ..PluginOffers::default() },
    }))
    .unwrap();
    w.ok(
        w.member(),
        Command::ChannelAdd(ChannelAdd {
            name: "iMessage".into(),
            plugin: Some(SENDBLUE.into()),
            assistant: true,
            member_address: Some(at("phone", OWNER_PHONE)),
            secrets: vec![
                SecretName { name: "api_key_id".into(), secret_ref: "sendblue/key-id".into(), value: None },
                SecretName { name: "api_secret".into(), secret_ref: "sendblue/secret".into(), value: None },
            ],
            ..ChannelAdd::default()
        }),
    );
    w.hub(Command::HubChannelReceived(ChannelReceived::text("iMessage", at("phone", OWNER_PHONE), "hi", 1))).unwrap();
}

fn owners_assistant(w: &World) -> ThreadId {
    w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().assistant_thread.expect("his assistant")
}

/// An outcome's keeper handing it over to a thread across a wall, or to
/// the owner's assistant (held from threads of work), reads as handing it
/// to no thread; a straddler that keeps its own project's outcome hands it
/// over to nobody, its outcome reading as missing. The keeper stays.
#[test]
fn an_outcome_is_handed_to_no_thread_across_a_wall() {
    let mut w = World::new();
    imessage(&mut w);
    let assistant = owners_assistant(&w);
    let walls = walls(&mut w);
    let cast = cast(&mut w, &walls);
    let launch_kept = w.outcome(&walls.launch, "Posters");
    let sealed_kept = w.outcome(&walls.client_a, "Contract");
    let straddler_kept = w.outcome(&walls.launch, "Flyers");
    let sealed_straddler_kept = w.outcome(&walls.client_a, "Invoice");
    for (outcome, keeper) in [
        (&launch_kept, &cast.launch_hive),
        (&sealed_kept, &cast.sealed_hive),
        (&straddler_kept, &cast.open_straddler),
        (&sealed_straddler_kept, &cast.sealed_straddler),
    ] {
        w.ok(w.member(), command("outcome.hand_over", json!({ "outcome": outcome, "to": keeper, "why": "It runs this." })));
    }
    let gone = format!("thr_{GHOST}");
    let gone_outcome = format!("out_{GHOST}");
    let mut leaks = Leaks::default();
    let before = snapshot(&w);
    let rival_hive = w.hive(&walls.rival);
    for (who, keeper, outcome, to) in [
        ("open keeper to the sealed Hive", &cast.launch_hive, &launch_kept, &cast.sealed_hive),
        ("open keeper to a straddler", &cast.launch_hive, &launch_kept, &cast.open_straddler),
        ("open keeper to the owner's assistant", &cast.launch_hive, &launch_kept, &assistant),
        ("sealed keeper to the open Hive", &cast.sealed_hive, &sealed_kept, &cast.launch_hive),
        ("sealed keeper to Vault B's Hive", &cast.sealed_hive, &sealed_kept, &rival_hive),
    ] {
        let hand = |to: &str| command("outcome.hand_over", json!({ "outcome": outcome, "to": to, "why": "Over to you." }));
        leaks.alike(&mut w, keeper, RowKind::Thread, (hand(to.as_str()), to.as_str()), (hand(&gone), &gone), who);
    }
    for (who, straddler, outcome, to) in [
        ("open straddler", &cast.open_straddler, &straddler_kept, &cast.launch_hive),
        ("sealed straddler", &cast.sealed_straddler, &sealed_straddler_kept, &cast.sealed_hive),
    ] {
        let hand = |o: &str| command("outcome.hand_over", json!({ "outcome": o, "to": to, "why": "Over to you." }));
        leaks.alike(&mut w, straddler, RowKind::Outcome, (hand(outcome.as_str()), outcome.as_str()), (hand(&gone_outcome), &gone_outcome), &format!("{who} hands over its own project's outcome"));
    }
    leaks.check(snapshot(&w) == before, "an outcome's keeper changed");
    leaks.none("an_outcome_is_handed_to_no_thread_across_a_wall");
}

/// A straddler in its own project's Hive role proposes no outcome there:
/// its own project reads as missing, and nothing is asked.
#[test]
fn a_straddler_proposes_no_outcome() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let cast = cast(&mut w, &walls);
    let mut leaks = Leaks::default();
    let before = snapshot(&w);
    for (who, straddler, own) in [("open straddler", &cast.open_straddler, &walls.launch), ("sealed straddler", &cast.sealed_straddler, &walls.client_a)] {
        let propose = command("outcome.propose", json!({ "title": "Ship it", "statement": "Out by Friday." }));
        leaks.refused_as(&mut w, straddler, RowKind::Project, propose, own.as_str(), &format!("{who}: outcome.propose"));
    }
    leaks.check(snapshot(&w) == before, "an ask was raised");
    leaks.none("a_straddler_proposes_no_outcome");
}

fn one_step() -> Value {
    json!([{ "title": "Look", "closes_on": { "kind": "manual" } }])
}

fn playbook(w: &mut World, project: &ProjectId) -> PlaybookId {
    made(&w.ok(w.member(), command("playbook.create", json!({ "scope": scope(project), "name": "Steps", "steps": one_step() }))))
}

fn file(playbook: &str, outcome: &str) -> Command {
    command("playbook.file", json!({ "playbook": playbook, "outcome": outcome, "title": "Login fails" }))
}

/// `playbook.file` naming a playbook across a wall reads as no playbook;
/// naming a visible playbook and an outcome across a wall reads as no
/// outcome, whether that outcome is open, parked or started already from
/// a sealed playbook (whose id is never said back); and a straddler in its
/// project's Hive role files nothing from its own project's playbook.
/// Nothing is filed.
#[test]
fn a_playbook_or_outcome_across_a_wall_starts_nothing() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let cast = cast(&mut w, &walls);
    let launch_book = playbook(&mut w, &walls.launch);
    let sealed_book = playbook(&mut w, &walls.client_a);
    let rival_book = playbook(&mut w, &walls.rival);
    let launch_open = w.outcome(&walls.launch, "Posters");
    let sealed_open = w.outcome(&walls.client_a, "Contract");
    let rival_open = w.outcome(&walls.rival, "Bid");
    let mut far_outcomes = Vec::new();
    for project in [&walls.launch, &walls.client_a, &walls.rival] {
        let parked = w.outcome(project, "Parked");
        w.ok(w.member(), command("outcome.park", json!({ "outcome": parked })));
        let started = w.outcome(project, "Started");
        let book: PlaybookId = made(&w.ok(w.member(), command("playbook.create", json!({ "scope": scope(project), "name": "Started's own", "steps": one_step() }))));
        w.ok(w.member(), file(book.as_str(), started.as_str()));
        far_outcomes.push((project.clone(), parked, started, book));
    }
    let gone_book = ghost_of(launch_book.as_str());
    let gone_outcome = format!("out_{GHOST}");
    let mut leaks = Leaks::default();
    let before = snapshot(&w);

    let sides = [
        ("open Hive", &cast.launch_hive, &launch_book, &launch_open, vec![(&sealed_book, &walls.client_a), (&rival_book, &walls.rival)]),
        ("sealed Hive", &cast.sealed_hive, &sealed_book, &sealed_open, vec![(&launch_book, &walls.launch), (&rival_book, &walls.rival)]),
    ];
    for (who, by, own_book, own_outcome, across) in &sides {
        for (far_book, far_project) in across {
            leaks.alike(
                &mut w,
                by,
                RowKind::Playbook,
                (file(far_book.as_str(), own_outcome.as_str()), far_book.as_str()),
                (file(&gone_book, own_outcome.as_str()), &gone_book),
                &format!("{who}: playbook.file from {far_project}'s playbook"),
            );
            let far_open = if *far_project == &walls.client_a { &sealed_open } else if *far_project == &walls.rival { &rival_open } else { &launch_open };
            let (_, parked, started, far_started_book) = far_outcomes.iter().find(|(p, ..)| p == *far_project).unwrap();
            for (state, outcome) in [("open", far_open), ("parked", parked), ("started", started)] {
                leaks.alike(
                    &mut w,
                    by,
                    RowKind::Outcome,
                    (file(own_book.as_str(), outcome.as_str()), outcome.as_str()),
                    (file(own_book.as_str(), &gone_outcome), &gone_outcome),
                    &format!("{who}: playbook.file onto {far_project}'s {state} outcome"),
                );
                let said = w.send(World::agent(by), file(own_book.as_str(), outcome.as_str()));
                leaks.check(!format!("{said:?}").contains(far_started_book.as_str()), format!("{who}: the sealed playbook's id is said back: {said:?}"));
            }
        }
    }
    for (who, straddler, own) in [("open straddler", &cast.open_straddler, &walls.launch), ("sealed straddler", &cast.sealed_straddler, &walls.client_a)] {
        let (book, outcome) = if own == &walls.launch { (&launch_book, &launch_open) } else { (&sealed_book, &sealed_open) };
        leaks.alike(
            &mut w,
            straddler,
            RowKind::Playbook,
            (file(book.as_str(), outcome.as_str()), book.as_str()),
            (file(&gone_book, outcome.as_str()), &gone_book),
            &format!("{who}: playbook.file in its own project"),
        );
    }
    leaks.check(snapshot(&w) == before, "an item was filed, or an outcome or playbook changed");
    leaks.none("a_playbook_or_outcome_across_a_wall_starts_nothing");
}

/// A step of `playbook.create` or `playbook.update` naming a role across a
/// wall, in `role` or among `side_by_side`, reads as no role (its name is
/// never said back), from an open Hive or worker in its own project or for
/// another open project, and from a sealed Hive naming an open project's
/// role or Vault B's. Nothing is made, changed or asked.
#[test]
fn a_playbook_step_names_no_role_across_a_wall() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let cast = cast(&mut w, &walls);
    let launch_book = playbook(&mut w, &walls.launch);
    let sealed_book = playbook(&mut w, &walls.client_a);
    let sealed_role: RoleId = made(&w.ok(w.member(), command("role.create", json!({ "scope": scope(&walls.client_a), "name": "Contract counsel", "text": "Reads contracts." }))));
    let launch_role: RoleId = made(&w.ok(w.member(), command("role.create", json!({ "scope": scope(&walls.launch), "name": "Poster designer", "text": "Draws posters." }))));
    let rival_role: RoleId = made(&w.ok(w.member(), command("role.create", json!({ "scope": scope(&walls.rival), "name": "Bid writer", "text": "Writes bids." }))));
    let launch_workhorse = w.project_role(&walls.launch, ProjectRole::Workhorse);
    let sealed_workhorse = w.project_role(&walls.client_a, ProjectRole::Workhorse);
    let gone_role = ghost_of(sealed_role.as_str());
    let (_, launch_worker, _) = cast.callers[1].clone();
    let mut leaks = Leaks::default();
    let before = snapshot(&w);

    let steps = |role: &str, own: &RoleId| {
        vec![
            ("in its role", json!([{ "title": "Look", "role": role, "closes_on": { "kind": "manual" } }])),
            ("side by side", json!([{ "title": "Look", "side_by_side": [own, role], "closes_on": { "kind": "manual" } }])),
        ]
    };
    let sides = [
        ("open Hive", &cast.launch_hive, &walls.launch, &launch_book, &launch_workhorse, vec![&sealed_role, &rival_role], Some(&walls.office)),
        ("open worker", &launch_worker, &walls.launch, &launch_book, &launch_workhorse, vec![&sealed_role], Some(&walls.office)),
        ("sealed Hive", &cast.sealed_hive, &walls.client_a, &sealed_book, &sealed_workhorse, vec![&launch_role, &rival_role], None),
    ];
    for (who, by, own, book, own_role, across, other_open) in &sides {
        for far in across {
            let names = w.store.find::<Role>(far.as_str()).unwrap().unwrap().name;
            for ((how, kept_steps), (_, missing_steps)) in steps(far.as_str(), own_role).into_iter().zip(steps(&gone_role, own_role)) {
                for name in ["Steps two", ""] {
                    let mut projects = vec![*own];
                    projects.extend(other_open.iter().copied());
                    for project in projects {
                        let create = |s: &Value| command("playbook.create", json!({ "scope": scope(project), "name": name, "steps": s }));
                        leaks.alike(
                            &mut w,
                            by,
                            RowKind::Role,
                            (create(&kept_steps), far.as_str()),
                            (create(&missing_steps), &gone_role),
                            &format!("{who}: playbook.create in {project}, {how}, name {name:?}"),
                        );
                    }
                    let update = |s: &Value| command("playbook.update", json!({ "playbook": book, "name": name, "steps": s }));
                    leaks.alike(&mut w, by, RowKind::Role, (update(&kept_steps), far.as_str()), (update(&missing_steps), &gone_role), &format!("{who}: playbook.update, {how}, name {name:?}"));
                    let said = w.send(World::agent(by), update(&kept_steps));
                    leaks.check(!format!("{said:?}").contains(&names), format!("{who}: the role's name is said back: {said:?}"));
                }
            }
        }
    }
    leaks.check(snapshot(&w) == before, "a playbook was made or changed, or an ask raised");
    leaks.none("a_playbook_step_names_no_role_across_a_wall");
}

/// Positive control: nothing is kept from a thread on its own side. An
/// open Hive and a sealed Hive (wholly inside its compartment) still
/// rename, restate, rank, reorder, move, park, resume, close, make parts
/// under, propose and hand over their own project's outcomes, start one
/// from their own playbook, and make and change playbooks with their own
/// roles; a worker still renames its own project's outcomes; an open
/// project's worker still reaches another open project's outcome and
/// playbook; and the member acts on every side.
#[test]
fn every_thread_still_acts_on_its_own_side() {
    let mut w = World::new();
    let walls = walls(&mut w);
    let cast = cast(&mut w, &walls);
    let (_, launch_worker, _) = cast.callers[1].clone();
    let (_, sealed_worker, _) = cast.callers[3].clone();
    for (who, hive, worker, project) in [("open", &cast.launch_hive, &launch_worker, &walls.launch), ("sealed", &cast.sealed_hive, &sealed_worker, &walls.client_a)] {
        let first = w.outcome(project, "First");
        let second = w.outcome(project, "Second");
        let part = w.part(project, Some(&first), "A part");
        let by = World::agent(hive);
        for cmd in [
            command("outcome.rename", json!({ "outcome": first, "title": "First, renamed" })),
            command("outcome.state", json!({ "outcome": first, "text": "Going well." })),
            command("outcome.rank", json!({ "outcome": second, "rank": "000100" })),
            command("outcome.reorder", json!({ "project": project, "order": [second, first] })),
            command("outcome.move", json!({ "outcome": part, "parent": second })),
            command("outcome.move", json!({ "outcome": part, "parent": first })),
            command("outcome.park", json!({ "outcome": second })),
            command("outcome.resume", json!({ "outcome": second })),
            command("outcome.close", json!({ "outcome": second })),
            command("outcome.create", json!({ "project": project, "parent": first, "title": "Another part" })),
        ] {
            let name = cmd.name();
            let applied = w.send(by.clone(), cmd);
            assert!(applied.is_ok(), "{who} Hive: {name}: {applied:?}");
        }
        let proposed = w.ok(by.clone(), command("outcome.propose", json!({ "title": "Ship it", "statement": "Out by Friday." })));
        assert!(matches!(proposed.output, Output::Raised { .. }), "{who} Hive proposes: {:?}", proposed.output);
        w.ok(w.member(), command("outcome.hand_over", json!({ "outcome": first, "to": hive, "why": "It runs this." })));
        let other_hive = w.discussion(project, "Second Hive");
        w.ok(by.clone(), command("outcome.hand_over", json!({ "outcome": first, "to": other_hive, "why": "Over to you." })));
        assert_eq!(w.store.find::<Outcome>(first.as_str()).unwrap().unwrap().keeper.as_ref(), Some(&other_hive), "{who}: handed over");

        let book = playbook(&mut w, project);
        let fresh = w.outcome(project, "Fresh");
        let items = w.store.all::<Item>().unwrap().len();
        w.ok(by.clone(), file(book.as_str(), fresh.as_str()));
        assert!(w.store.all::<Item>().unwrap().len() > items, "{who} Hive: the playbook's steps were filed");
        let workhorse = w.project_role(project, ProjectRole::Workhorse);
        let own_role: RoleId = made(&w.ok(w.member(), command("role.create", json!({ "scope": scope(project), "name": "Proofreader", "text": "Reads proofs." }))));
        let made_book = w.ok(by.clone(), command("playbook.create", json!({ "scope": scope(project), "name": "With roles", "steps": [{ "title": "Look", "role": workhorse, "closes_on": { "kind": "manual" } }] })));
        assert!(matches!(made_book.output, Output::Created { .. }), "{who} Hive: {:?}", made_book.output);
        w.ok(by.clone(), command("playbook.update", json!({ "playbook": book, "steps": [{ "title": "Look", "side_by_side": [workhorse, own_role], "closes_on": { "kind": "manual" } }] })));

        w.ok(World::agent(worker), command("outcome.rename", json!({ "outcome": first, "title": "First, by its worker" })));
    }

    // An open project's worker still reaches another open project's
    // outcome and playbook: never told it is not there.
    let office_outcome = w.outcome(&walls.office, "Boxes");
    let office_book = playbook(&mut w, &walls.office);
    for cmd in [
        command("outcome.rename", json!({ "outcome": office_outcome, "title": "Boxes, renamed" })),
        command("outcome.state", json!({ "outcome": office_outcome, "text": "Half packed." })),
        file(office_book.as_str(), office_outcome.as_str()),
    ] {
        let name = cmd.name();
        let sent = w.send(World::agent(&launch_worker), cmd);
        assert!(!matches!(sent, Err(Rejected::NotFound { .. })), "open worker → office: {name}: {sent:?}");
    }

    // The member acts on every side.
    for project in [&walls.client_a, &walls.launch, &walls.rival] {
        let outcome = w.outcome(project, "The member's");
        let book: PlaybookId = made(&w.ok(w.member(), command("playbook.create", json!({ "scope": scope(project), "name": "The member's", "steps": one_step() }))));
        w.ok(w.member(), command("outcome.rename", json!({ "outcome": outcome, "title": "Renamed by the member" })));
        w.ok(w.member(), command("outcome.state", json!({ "outcome": outcome, "text": "Fine." })));
        w.ok(w.member(), file(book.as_str(), outcome.as_str()));
    }
}
