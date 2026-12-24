//! A pull request's tie made in no project (`PrLink.project == None`: on a
//! Home item or thread, or on a project-less helper and the items it owes)
//! keeps the wall its work was on when it was tied (`PrLink.wall`, a
//! `WallPin`), as a tie in a project keeps that project. Moving its item,
//! its thread, or a thread above it across a sealed wall never carries it
//! across: the side it comes to reads it word for word as a ghost tie
//! (`pr.unlink`), never as "tied already" (`pr.link`), and is given none of
//! its notes (`thread.changes`, in `pill-hub`), while the member still
//! unties it. Every tie made or moved has either a project (and no pin) or
//! a pin (and no project).
//!
//! On one wall a tie follows its work as before (`git::follow_move`), only
//! when the wall its pin names is the wall it moves on: a tie pinned behind
//! a sealed wall is never laundered onto an open one by later same-wall
//! moves. A tie made across a wall (`WallPin::Straddle`) is seen from no
//! wall (the member's alone, unless it is a straddler's own), and one
//! pinned to a compartment that is gone is the member's alone; one pinned
//! to a compartment since unsealed is on the open wall. A tie made before
//! walls were pinned (no project, no pin) is pinned to the wall it was on
//! the first time a move would carry it across one. One whose item, in no
//! project, is owed by a thread since carried into a project was carried
//! with it from a wall that cannot be told: the member's alone, and pinned
//! across a wall (`WallPin::Straddle`) once its item or that thread moves.
//! One whose work has not moved is read as before.
//!
//! `itm_01M9P2NF38SCJNX209P4YFR0H9` (Review 1 `#9451` P2-2);
//! `itm_01M9S1ZYS49R9FHK1YA323S8W6` (Review 2 `#11346` R2-P2-1, N2).
//!
//! Run with `cargo test -p pill-record --test integrations pr_link_home_wall_pin::`.

use crate::common;

use std::path::PathBuf;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

const GHOST_PR_LINK: &str = "prl_01JD0000000000000000000000";

fn seal(w: &mut World, projects: &[&ProjectId], name: &str) -> CompartmentId {
    let vault: CompartmentId = made(&w.ok(
        w.member(),
        Command::CompartmentCreate(CompartmentCreate {
            id: None,
            name: name.into(),
            sealed: true,
        }),
    ));
    for project in projects {
        w.ok(
            w.member(),
            Command::ProjectSetCompartment(ProjectSetCompartment {
                project: (*project).clone(),
                compartment: Some(vault.clone()),
            }),
        );
    }
    vault
}

/// A Git account, signed in through pill.dev, reaching `reach` (none:
/// everywhere).
fn git_account(w: &mut World, login: &str, reach: Option<Reach>) -> GitAccountId {
    let id: GitAccountId = made(&w.ok(
        w.member(),
        Command::GitAccountAdd(GitAccountAdd {
            id: None,
            forge: Forge::Github,
            host: String::new(),
            base_url: None,
            login: login.into(),
            sign_in: GitSignIn::App {
                secret_ref: format!("git/{login}"),
                how: GitAuth::Token,
            },
            token: None,
        }),
    ));
    if let Some(reach) = reach {
        w.ok(
            w.member(),
            Command::ReachSet(ReachSet {
                inherit: false,
                target: ReachTarget::GitAccount {
                    git_account: id.clone(),
                },
                reach: Some(reach),
                force: false,
            }),
        );
    }
    id
}

fn in_compartment(compartment: &CompartmentId) -> Reach {
    Reach {
        projects: ProjectReach::Compartments {
            compartments: vec![compartment.clone()],
        },
        ..Reach::nowhere()
    }
}

fn tie(
    repo: &str,
    number: u64,
    git_account: &GitAccountId,
    item: Option<&ItemId>,
    thread: Option<&ThreadId>,
) -> Command {
    Command::PrLink(PrLinkAdd {
        id: None,
        repo: repo.into(),
        number,
        url: String::new(),
        git_account: Some(git_account.clone()),
        item: item.cloned(),
        thread: thread.cloned(),
    })
}

fn untie(pr_link: &PrLinkId) -> Command {
    Command::PrUnlink(OnPrLink {
        pr_link: pr_link.clone(),
    })
}

fn move_item(w: &mut World, item: &ItemId, to: &ProjectId) {
    w.ok(
        w.member(),
        Command::ItemMove(ItemMove {
            item: item.clone(),
            outcome: None,
            project: Some(to.clone()),
            rank: None,
        }),
    );
}

fn move_thread(w: &mut World, thread: &ThreadId, to: Option<&ProjectId>) {
    w.ok(
        w.member(),
        Command::ThreadMove(ThreadMove {
            thread: thread.clone(),
            project: to.cloned(),
        }),
    );
}

fn link_of(w: &World, link: &PrLinkId) -> PrLink {
    w.store
        .find::<PrLink>(link.as_str())
        .unwrap()
        .expect("the tie is kept")
}

/// The project and the pin a tie keeps.
fn kept(w: &World, link: &PrLinkId) -> (Option<ProjectId>, Option<WallPin>) {
    let row = link_of(w, link);
    (row.project, row.wall)
}

fn sealed_pin(compartment: &CompartmentId) -> Option<WallPin> {
    Some(WallPin::Sealed {
        compartment: compartment.clone(),
    })
}

/// A helper of `root` outside projects, started by the member: its items
/// have no project.
fn helper_of(w: &mut World, root: &ThreadId, title: &str) -> ThreadId {
    let mut create = new_thread(None, title);
    create.parent = Some(ThreadParent {
        thread: root.clone(),
        parent_as: ParentAs::Helper,
    });
    made(&w.ok(w.member(), Command::ThreadCreate(create)))
}

/// An item owed by `owner`, in no project, under no outcome.
fn owed_item(w: &mut World, owner: &ThreadId, title: &str) -> ItemId {
    let mut file = item_under(&ghost_outcome(), title);
    file.outcome = None;
    file.thread = Some(owner.clone());
    w.file(w.member(), file).0
}

fn ghost_outcome() -> OutcomeId {
    "out_01JD0000000000000000000000".parse().unwrap()
}

/// `reader` unties `link` and is refused as no tie, naming the id it was
/// given, word for word as for a ghost id; the tie stays.
fn reads_as_ghost(w: &mut World, reader: &ThreadId, link: &PrLinkId, what: &str) {
    let before = link_of(w, link);
    let ghost: PrLinkId = GHOST_PR_LINK.parse().unwrap();
    let kept = w.refused(World::agent(reader), untie(link));
    let missing = w.refused(World::agent(reader), untie(&ghost));
    for (refused, id) in [(&kept, link.as_str()), (&missing, GHOST_PR_LINK)] {
        match refused {
            Rejected::NotFound { row } => {
                assert_eq!((row.kind, row.id.as_str()), (RowKind::PrLink, id), "{what}: {refused:?}");
            }
            other => panic!("{what}: refused as {other:?}, not as no tie"),
        }
    }
    assert_eq!(
        format!("{kept} | {kept:?}").replace(link.as_str(), "<id>"),
        format!("{missing} | {missing:?}").replace(GHOST_PR_LINK, "<id>"),
        "{what}: a kept tie and a missing one read apart"
    );
    assert_eq!(link_of(w, link), before, "{what}: the tie stays as it was");
}

/// `reader` ties the same pull request afresh and it is made: the kept tie
/// is never told back to it as tied already.
fn ties_afresh(w: &mut World, reader: &ThreadId, cmd: Command, what: &str) -> PrLinkId {
    let applied = w.ok(World::agent(reader), cmd);
    assert!(
        matches!(applied.output, Output::Created { .. }),
        "{what}: the kept tie was told back: {:?}",
        applied.output
    );
    made(&applied)
}

/// `reader` ties the same pull request again and is told it is tied
/// already: it sees the kept tie.
fn sees_as_tied(w: &mut World, reader: &ThreadId, cmd: Command, what: &str) {
    let applied = w.ok(World::agent(reader), cmd);
    assert!(
        matches!(&applied.output, Output::Skipped { reason } if reason.contains("tied already")),
        "{what}: the kept tie is not seen: {:?}",
        applied.output
    );
}

fn member_unties(w: &mut World, link: &PrLinkId) {
    w.ok(w.member(), untie(link));
    assert!(w.store.find::<PrLink>(link.as_str()).unwrap().is_none(), "the member unties it");
}

struct Walls {
    /// Sealed in `Clients`.
    client_a: ProjectId,
    clients: CompartmentId,
    /// Sealed in `Vault B`.
    vault_b: ProjectId,
    /// Open.
    launch: ProjectId,
    /// Kept for nothing in particular: reaches everywhere. No sealed
    /// reader is told of it (`setting::reach_seen`), so a tie a sealed
    /// reader must be kept from by its pin alone is tied through an
    /// account that reader is told of.
    open_account: GitAccountId,
    /// Kept for the `Clients` compartment.
    clients_account: GitAccountId,
    /// Kept for Client A, Spring launch and Home: every reader of the
    /// old-record tests below is told of it (`setting::reach_seen`), so
    /// only the rule under test, never the account, keeps a tie from them
    /// or stops it following a move.
    shared_account: GitAccountId,
}

fn walls(w: &mut World) -> Walls {
    let client_a = w.project("Client A");
    let clients = seal(w, &[&client_a], "Clients");
    let vault_b = w.project("Vault B");
    seal(w, &[&vault_b], "Vault B");
    let launch = w.project("Spring launch");
    let open_account = git_account(w, "open-team", None);
    let clients_account = git_account(w, "clients-team", Some(in_compartment(&clients)));
    let shared_account = git_account(
        w,
        "client-a-launch-and-home",
        Some(Reach {
            projects: ProjectReach::Only {
                projects: vec![client_a.clone(), launch.clone()],
            },
            threads: ThreadReach::AllOutside,
            ..Reach::nowhere()
        }),
    );
    Walls {
        client_a,
        clients,
        vault_b,
        launch,
        open_account,
        clients_account,
        shared_account,
    }
}

/// A Home item's tie, the item moved into Client A: pinned to the open
/// wall, so a Client A thread neither unties it nor is told it is tied
/// already. The member still unties it. Tied with the `Clients` account,
/// which Client A is told of, so only the pin keeps it from Client A.
#[test]
fn a_home_items_tie_stays_on_the_open_wall_when_the_item_moves_into_a_sealed_project() {
    let mut w = World::new();
    let Walls {
        client_a,
        clients_account,
        ..
    } = walls(&mut w);
    let home = w.thread(None, "Errands");
    let item = owed_item(&mut w, &home, "Clause 9");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 1, &clients_account, Some(&item), None),
    ));
    let at_home = kept(&w, &link);

    move_item(&mut w, &item, &client_a);
    let there = w.thread(Some(&client_a), "Clause review");
    reads_as_ghost(&mut w, &there, &link, "Client A unties the Home item's tie");
    let own = ties_afresh(
        &mut w,
        &there,
        tie("acme/site", 1, &clients_account, Some(&item), None),
        "Client A ties the item",
    );
    assert_eq!(kept(&w, &own), (Some(client_a.clone()), None), "a tie made in Client A keeps Client A");

    assert_eq!(at_home, (None, Some(WallPin::Open)), "made at Home: pinned to the open wall");
    assert_eq!(kept(&w, &link), (None, Some(WallPin::Open)), "Home → Client A: still pinned open");
    member_unties(&mut w, &link);
}

/// A Home thread's own tie, the thread moved into Client A: neither the
/// moved thread nor a Client A peer sees it. Tied with the `Clients`
/// account, which both are told of, so only the pin keeps it from them.
#[test]
fn a_home_threads_tie_stays_on_the_open_wall_when_the_thread_moves_into_a_sealed_project() {
    let mut w = World::new();
    let Walls {
        client_a,
        clients_account,
        ..
    } = walls(&mut w);
    let moved = w.thread(None, "Errands");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 2, &clients_account, None, Some(&moved)),
    ));
    let at_home = kept(&w, &link);

    move_thread(&mut w, &moved, Some(&client_a));
    let peer = w.thread(Some(&client_a), "Clause review");
    reads_as_ghost(&mut w, &moved, &link, "the moved thread unties its old tie");
    reads_as_ghost(&mut w, &peer, &link, "a Client A peer unties it");
    ties_afresh(
        &mut w,
        &moved,
        tie("acme/site", 2, &clients_account, None, None),
        "the moved thread ties itself",
    );

    assert_eq!(at_home, (None, Some(WallPin::Open)));
    assert_eq!(kept(&w, &link), (None, Some(WallPin::Open)), "Home → Client A: still pinned open");
    member_unties(&mut w, &link);
}

/// Two hops: an open project's thread moved Home takes its tie along,
/// pinned open as it leaves its project; moved on into Client A, the pin
/// stays and Client A sees nothing. Tied with the shared account: it
/// reaches Home, so the tie follows the thread out of Spring launch
/// (`git::follows`), and Client A is told of it, so only the pin keeps it
/// from Client A.
#[test]
fn an_open_threads_tie_moved_home_then_sealed_is_pinned_open() {
    let mut w = World::new();
    let Walls {
        client_a,
        launch,
        shared_account,
        ..
    } = walls(&mut w);
    let moved = w.discussion(&launch, "Print run");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 3, &shared_account, None, Some(&moved)),
    ));
    let in_launch = kept(&w, &link);
    move_thread(&mut w, &moved, None);
    let at_home = kept(&w, &link);
    move_thread(&mut w, &moved, Some(&client_a));
    let peer = w.thread(Some(&client_a), "Clause review");
    reads_as_ghost(&mut w, &moved, &link, "the twice-moved thread");
    reads_as_ghost(&mut w, &peer, &link, "a Client A peer");

    assert_eq!(in_launch, (Some(launch.clone()), None), "in a project: no pin");
    assert_eq!(at_home, (None, Some(WallPin::Open)), "open → Home: follows, pinned open");
    assert_eq!(kept(&w, &link), (None, Some(WallPin::Open)), "Home → Client A: the pin stays");
    member_unties(&mut w, &link);
}

/// A tie on a Home item and the Home thread that owes it, both moved into
/// Client A: the open pin still keeps it from Client A. Tied with the
/// `Clients` account, which Client A is told of, so only the pin does.
#[test]
fn a_home_tie_stays_open_when_both_its_item_and_its_thread_move_into_a_sealed_project() {
    let mut w = World::new();
    let Walls {
        client_a,
        clients_account,
        ..
    } = walls(&mut w);
    let home = w.thread(None, "Errands");
    let item = owed_item(&mut w, &home, "Clause 9");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 4, &clients_account, Some(&item), Some(&home)),
    ));
    move_item(&mut w, &item, &client_a);
    move_thread(&mut w, &home, Some(&client_a));
    let peer = w.thread(Some(&client_a), "Clause review");
    reads_as_ghost(&mut w, &home, &link, "the moved thread");
    reads_as_ghost(&mut w, &peer, &link, "a Client A peer");
    ties_afresh(
        &mut w,
        &home,
        tie("acme/site", 4, &clients_account, Some(&item), Some(&home)),
        "the moved thread ties the moved item",
    );
    assert_eq!(kept(&w, &link), (None, Some(WallPin::Open)));
    member_unties(&mut w, &link);
}

/// A project-less helper under a Client A thread ties pull requests, on
/// itself and on an item it owes, with an account that reaches everywhere:
/// both are pinned to Client A's compartment. Its parent moved out to
/// Home, then on into an open project: neither the helper, its parent, nor
/// open work sees either tie.
#[test]
fn a_sealed_helpers_ties_stay_sealed_when_its_parent_leaves_the_compartment() {
    let mut w = World::new();
    let Walls {
        client_a,
        clients,
        launch,
        open_account,
        ..
    } = walls(&mut w);
    let parent = w.discussion(&client_a, "Clause review");
    let helper = helper_of(&mut w, &parent, "Clause notes");
    let item = owed_item(&mut w, &helper, "Clause 9");
    let on_helper: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/vault", 5, &open_account, None, Some(&helper)),
    ));
    let on_item: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/vault", 6, &open_account, Some(&item), None),
    ));
    let made_as = (kept(&w, &on_helper), kept(&w, &on_item));

    // Client A → Home.
    move_thread(&mut w, &parent, None);
    let home = w.thread(None, "Errands");
    let open = w.thread(Some(&launch), "Print run");
    for (reader, who) in [(&helper, "the helper"), (&parent, "its parent"), (&home, "a Home thread"), (&open, "an open thread")] {
        reads_as_ghost(&mut w, reader, &on_helper, &format!("Client A → Home: {who}, the helper's tie"));
        reads_as_ghost(&mut w, reader, &on_item, &format!("Client A → Home: {who}, the helper item's tie"));
    }
    ties_afresh(&mut w, &helper, tie("acme/vault", 5, &open_account, None, None), "the helper ties itself");
    ties_afresh(&mut w, &helper, tie("acme/vault", 6, &open_account, Some(&item), None), "the helper ties its item");

    // Home → Spring launch.
    move_thread(&mut w, &parent, Some(&launch));
    for (reader, who) in [(&helper, "the helper"), (&parent, "its parent"), (&open, "an open thread")] {
        reads_as_ghost(&mut w, reader, &on_helper, &format!("Home → open: {who}, the helper's tie"));
        reads_as_ghost(&mut w, reader, &on_item, &format!("Home → open: {who}, the helper item's tie"));
    }

    let pin = sealed_pin(&clients);
    assert_eq!(made_as, ((None, pin.clone()), (None, pin.clone())), "made under Client A: pinned to Clients");
    assert_eq!(kept(&w, &on_helper), (None, pin.clone()));
    assert_eq!(kept(&w, &on_item), (None, pin));
    member_unties(&mut w, &on_helper);
    member_unties(&mut w, &on_item);
}

/// No laundering in two hops: the helper's parent leaves Client A for Home
/// (the helper is now on the open wall), then the helper itself moves into
/// an open project, a same-wall move. Its tie, pinned to Clients, is not
/// carried into the open project.
#[test]
fn a_sealed_helpers_tie_is_never_laundered_by_moving_the_helper_after_its_parent() {
    let mut w = World::new();
    let Walls {
        client_a,
        clients,
        launch,
        open_account,
        ..
    } = walls(&mut w);
    let parent = w.discussion(&client_a, "Clause review");
    let helper = helper_of(&mut w, &parent, "Clause notes");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/vault", 7, &open_account, None, Some(&helper)),
    ));
    move_thread(&mut w, &parent, None);
    move_thread(&mut w, &helper, Some(&launch));
    let open = w.thread(Some(&launch), "Print run");
    reads_as_ghost(&mut w, &open, &link, "Spring launch, after the helper moved in");
    reads_as_ghost(&mut w, &helper, &link, "the helper, now in Spring launch");
    assert_eq!(kept(&w, &link), (None, sealed_pin(&clients)), "never carried into Spring launch");
}

/// An item a sealed helper owes, moved straight into an open project: its
/// tie stays pinned to Clients (the item was on Clients' wall, not the open
/// one its lack of a project suggests). Moved into Client A instead, a
/// same-wall move, a tie through Clients' own account follows into Client A
/// and drops its pin; one through an open account Client A's work is not
/// reached by (`setting::reach_seen`, `itm_01M9SWHR3CEA1J3HPHXCSFW9BK`)
/// is never carried to work that would not see it: it stays pinned to
/// Clients, and Client A's thread reads it as no tie.
#[test]
fn a_sealed_helpers_item_moved_into_an_open_project_keeps_its_tie_sealed() {
    let mut w = World::new();
    let Walls {
        client_a,
        clients,
        launch,
        open_account,
        clients_account,
        ..
    } = walls(&mut w);
    let parent = w.discussion(&client_a, "Clause review");
    let helper = helper_of(&mut w, &parent, "Clause notes");

    let item = owed_item(&mut w, &helper, "Clause 9");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/vault", 8, &open_account, Some(&item), None),
    ));
    move_item(&mut w, &item, &launch);
    let open = w.thread(Some(&launch), "Print run");
    reads_as_ghost(&mut w, &open, &link, "Spring launch, after the helper's item moved in");
    assert_eq!(kept(&w, &link), (None, sealed_pin(&clients)), "never laundered into Spring launch");

    let item = owed_item(&mut w, &helper, "Clause 10");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/vault", 9, &clients_account, Some(&item), None),
    ));
    let through_open: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/vault", 10, &open_account, Some(&item), None),
    ));
    move_item(&mut w, &item, &client_a);
    assert_eq!(kept(&w, &link), (Some(client_a.clone()), None), "same wall: follows into Client A");
    assert_eq!(kept(&w, &through_open), (None, sealed_pin(&clients)), "an open account Client A is not reached by: not carried in");
    let there = w.thread(Some(&client_a), "Clause drafting");
    reads_as_ghost(&mut w, &there, &through_open, "Client A, a tie through an open account it is not reached by");
    w.ok(World::agent(&there), untie(&link));
    assert!(w.store.find::<PrLink>(link.as_str()).unwrap().is_none(), "Client A unties it");
}

/// The other way: a helper under a Home thread ties a pull request, then
/// its parent moves into Client A. The helper's tie stays pinned open: the
/// helper, its parent and Client A see nothing of it. Tied through the
/// Clients account, which every reader here is told of.
#[test]
fn an_open_helpers_tie_stays_open_when_its_parent_moves_into_a_sealed_project() {
    let mut w = World::new();
    let Walls {
        client_a,
        clients_account,
        ..
    } = walls(&mut w);
    let parent = w.thread(None, "Errands");
    let helper = helper_of(&mut w, &parent, "Errand notes");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 10, &clients_account, None, Some(&helper)),
    ));
    move_thread(&mut w, &parent, Some(&client_a));
    let peer = w.thread(Some(&client_a), "Clause review");
    for (reader, who) in [(&helper, "the helper"), (&parent, "its parent"), (&peer, "a Client A peer")] {
        reads_as_ghost(&mut w, reader, &link, who);
    }
    assert_eq!(kept(&w, &link), (None, Some(WallPin::Open)));
    member_unties(&mut w, &link);
}

/// The member ties a Home item together with a Client A helper, both in no
/// project: the tie straddles a wall and is the member's alone, before and
/// after the item moves onto the helper's wall.
#[test]
fn a_tie_made_across_a_wall_is_the_members_alone() {
    let mut w = World::new();
    let Walls {
        client_a,
        open_account,
        ..
    } = walls(&mut w);
    let home = w.thread(None, "Errands");
    let item = owed_item(&mut w, &home, "Errand 1");
    let parent = w.discussion(&client_a, "Clause review");
    let helper = helper_of(&mut w, &parent, "Clause notes");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 11, &open_account, Some(&item), Some(&helper)),
    ));
    let made_as = kept(&w, &link);
    for (reader, who) in [(&home, "the Home thread"), (&helper, "the helper")] {
        reads_as_ghost(&mut w, reader, &link, &format!("{who}, as made"));
    }
    move_item(&mut w, &item, &client_a);
    for (reader, who) in [(&helper, "the helper"), (&parent, "its parent")] {
        reads_as_ghost(&mut w, reader, &link, &format!("{who}, the item moved into Client A"));
    }
    assert_eq!(made_as, (None, Some(WallPin::Straddle)), "made across a wall");
    assert_eq!(kept(&w, &link), (None, Some(WallPin::Straddle)));
    member_unties(&mut w, &link);
}

/// A compartment unsealed: a tie pinned to it is on the open wall, seen by
/// open work and not by another sealed compartment's. A compartment gone:
/// a tie pinned to it is the member's alone.
#[test]
fn a_pin_follows_its_compartment_unsealed_and_fails_closed_once_it_is_gone() {
    let mut w = World::new();
    let Walls {
        client_a,
        clients,
        vault_b,
        launch,
        open_account,
        ..
    } = walls(&mut w);
    let parent = w.discussion(&client_a, "Clause review");
    let helper = helper_of(&mut w, &parent, "Clause notes");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/vault", 12, &open_account, None, Some(&helper)),
    ));
    w.ok(
        w.member(),
        Command::CompartmentUpdate(CompartmentUpdate {
            compartment: clients.clone(),
            name: None,
            sealed: Some(false),
        }),
    );
    let theirs = w.thread(Some(&vault_b), "Vault audit");
    reads_as_ghost(&mut w, &theirs, &link, "Vault B, Clients unsealed");
    let open = w.thread(Some(&launch), "Print run");
    w.ok(World::agent(&open), untie(&link));
    assert!(w.store.find::<PrLink>(link.as_str()).unwrap().is_none(), "Clients unsealed: open work unties it");

    // A compartment that goes.
    let client_c = w.project("Client C");
    let vault_c = seal(&mut w, &[&client_c], "Vault C");
    let parent = w.discussion(&client_c, "Clause review C");
    let helper = helper_of(&mut w, &parent, "Clause notes C");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/vault", 13, &open_account, None, Some(&helper)),
    ));
    let made_as = kept(&w, &link);
    w.ok(
        w.member(),
        Command::ProjectSetCompartment(ProjectSetCompartment {
            project: client_c.clone(),
            compartment: None,
        }),
    );
    w.ok(
        w.member(),
        Command::CompartmentRemove(OnCompartment {
            compartment: vault_c.clone(),
        }),
    );
    for (reader, who) in [(&helper, "the helper"), (&parent, "its parent"), (&open, "an open thread")] {
        reads_as_ghost(&mut w, reader, &link, &format!("{who}, Vault C gone"));
    }
    assert_eq!(made_as, (None, sealed_pin(&vault_c)));
    member_unties(&mut w, &link);
}

fn on_disk(name: &str) -> (World, PathBuf) {
    let dir = std::env::temp_dir().join(format!("pill-pr-link-home-wall-pin-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    (World::with(pill_record::SqliteStore::open(&path).unwrap()), path)
}

/// As a record from before walls were pinned keeps them: no project, no
/// pin.
fn unpin(path: &PathBuf, links: &[&PrLinkId]) {
    let raw = rusqlite::Connection::open(path).unwrap();
    for link in links {
        let changed = raw
            .execute("UPDATE r_pr_link SET body = json_remove(body, '$.wall') WHERE id = ?", [link.as_str()])
            .unwrap();
        assert_eq!(changed, 1, "{link} is kept");
    }
}

/// Ties made before walls were pinned (no project, no pin) are pinned to
/// the wall they were on when a move would carry them across one: a Home
/// item's tie as the item moves into Client A, and a sealed helper's ties
/// (on itself and on its item) as its parent leaves Client A for Home.
#[test]
fn a_tie_from_before_pins_is_pinned_where_it_was_when_its_work_crosses_a_wall() {
    let (mut w, path) = on_disk("legacy");
    let Walls {
        client_a,
        clients,
        open_account,
        shared_account,
        ..
    } = walls(&mut w);

    // A Home item, tied with the shared account: the Home owner and Client
    // A are both told of it, so only the rule under test keeps it from
    // either.
    let home = w.thread(None, "Errands");
    let item = owed_item(&mut w, &home, "Errand 1");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 14, &shared_account, Some(&item), None),
    ));
    unpin(&path, &[&link]);
    assert_eq!(kept(&w, &link), (None, None), "as an old record keeps it");
    // Its work unmoved, an old tie is read as before: the Home thread that
    // owes its item is told it is tied already.
    sees_as_tied(
        &mut w,
        &home,
        tie("acme/site", 14, &shared_account, Some(&item), None),
        "the Home owner, the unmoved old Home item's tie",
    );
    move_item(&mut w, &item, &client_a);
    let there = w.thread(Some(&client_a), "Clause review");
    reads_as_ghost(&mut w, &there, &link, "Client A, the old Home item's tie");
    assert_eq!(kept(&w, &link), (None, Some(WallPin::Open)), "pinned where it was");

    // A sealed helper's, its parent moved Home.
    let parent = w.discussion(&client_a, "Clause drafting");
    let helper = helper_of(&mut w, &parent, "Clause notes");
    let owed = owed_item(&mut w, &helper, "Clause 9");
    let on_helper: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/vault", 15, &open_account, None, Some(&helper)),
    ));
    let on_item: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/vault", 16, &open_account, Some(&owed), None),
    ));
    unpin(&path, &[&on_helper, &on_item]);
    move_thread(&mut w, &parent, None);
    for (reader, who) in [(&helper, "the helper"), (&home, "a Home thread")] {
        reads_as_ghost(&mut w, reader, &on_helper, &format!("{who}, the old helper's tie"));
        reads_as_ghost(&mut w, reader, &on_item, &format!("{who}, the old helper item's tie"));
    }
    assert_eq!(kept(&w, &on_helper), (None, sealed_pin(&clients)), "pinned to Clients");
    assert_eq!(kept(&w, &on_item), (None, sealed_pin(&clients)), "pinned to Clients");
}

/// The walls and threads the old-record tests below share: a Client A
/// thread and a Spring launch thread to read from.
fn carried_setup(name: &str) -> (World, PathBuf, Walls, ThreadId, ThreadId) {
    let (mut w, path) = on_disk(name);
    let walls = walls(&mut w);
    let there = w.thread(Some(&walls.client_a), "Clause review");
    let open = w.thread(Some(&walls.launch), "Print run");
    (w, path, walls, there, open)
}

/// Ties carried across a wall before walls were pinned (no project, no
/// pin, and their item or thread now in a project, which `pr.link` would
/// have copied into the tie had it been there when tied) are the member's
/// alone: the wall they were made on cannot be told. Moved again, they are
/// pinned across a wall (`WallPin::Straddle`), never to the side they were
/// carried to. Here, a Home item's tie, the item carried into Client A.
/// Tied through the shared account, which Client A and Spring launch see,
/// so only the item's project (`Viewer::sees_pr_link`) keeps it from
/// Client A, not its account.
#[test]
fn an_old_home_items_tie_carried_across_a_wall_is_the_members_alone() {
    let (mut w, path, walls, there, open) = carried_setup("legacy-carried-item");
    let home = w.thread(None, "Errands");
    let item = owed_item(&mut w, &home, "Errand 1");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 20, &walls.shared_account, Some(&item), None),
    ));
    move_item(&mut w, &item, &walls.client_a);
    unpin(&path, &[&link]);
    assert_eq!(kept(&w, &link), (None, None), "as an old record kept it");
    reads_as_ghost(&mut w, &there, &link, "Client A, an old Home item's tie carried in");
    move_item(&mut w, &item, &walls.launch);
    reads_as_ghost(&mut w, &open, &link, "Spring launch, the item moved on");
    assert_eq!(kept(&w, &link), (None, Some(WallPin::Straddle)), "moved again: pinned across a wall");
    member_unties(&mut w, &link);
}

/// A Home thread's own tie from before pins, the thread carried into
/// Client A: neither the thread nor a Client A peer sees it, and moving
/// the thread on pins it across a wall. Tied through the shared account,
/// so only the thread's project keeps it from Client A, not its account.
#[test]
fn an_old_home_threads_tie_carried_across_a_wall_is_the_members_alone() {
    let (mut w, path, walls, there, open) = carried_setup("legacy-carried-thread");
    let moved = w.thread(None, "Errand notes");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 21, &walls.shared_account, None, Some(&moved)),
    ));
    move_thread(&mut w, &moved, Some(&walls.client_a));
    unpin(&path, &[&link]);
    assert_eq!(kept(&w, &link), (None, None), "as an old record kept it");
    reads_as_ghost(&mut w, &moved, &link, "the carried thread, its old tie");
    reads_as_ghost(&mut w, &there, &link, "a Client A peer, the carried thread's old tie");
    move_thread(&mut w, &moved, Some(&walls.launch));
    reads_as_ghost(&mut w, &open, &link, "Spring launch, the thread moved on");
    reads_as_ghost(&mut w, &moved, &link, "the thread, moved on");
    assert_eq!(kept(&w, &link), (None, Some(WallPin::Straddle)), "moved again: pinned across a wall");
    member_unties(&mut w, &link);
}

/// A Home item's tie from before pins naming a Home thread since carried
/// into Spring launch: Spring launch does not see it, and the item, moved
/// from Home into another open project, does not carry it there; it is
/// pinned across a wall.
#[test]
fn an_old_home_items_tie_naming_a_carried_thread_is_never_carried_on() {
    let (mut w, path, walls, _there, open) = carried_setup("legacy-carried-named");
    let marketing = w.project("Marketing");
    let home = w.thread(None, "Errands");
    let named = w.thread(None, "Errand run");
    let item = owed_item(&mut w, &home, "Errand 2");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 22, &walls.open_account, Some(&item), Some(&named)),
    ));
    move_thread(&mut w, &named, Some(&walls.launch));
    unpin(&path, &[&link]);
    assert_eq!(kept(&w, &link), (None, None), "as an old record kept it");
    move_item(&mut w, &item, &marketing);
    assert_eq!(
        kept(&w, &link),
        (None, Some(WallPin::Straddle)),
        "Home → Marketing: never carried into Marketing, pinned across a wall"
    );
    reads_as_ghost(&mut w, &open, &link, "Spring launch, a tie naming a thread carried in");
    member_unties(&mut w, &link);
}

/// The old-record twin of
/// `a_sealed_helpers_item_moved_into_an_open_project_keeps_its_tie_sealed`:
/// an unpinned tie on an item a sealed helper owes (in no project) is
/// pinned to Clients when the item moves straight into an open project,
/// read on the wall the item was on, never laundered into it.
#[test]
fn an_old_sealed_helpers_item_moved_into_an_open_project_keeps_its_tie_sealed() {
    let (mut w, path) = on_disk("legacy-sealed-helper-item");
    let Walls {
        client_a,
        clients,
        launch,
        open_account,
        ..
    } = walls(&mut w);
    let parent = w.discussion(&client_a, "Clause review");
    let helper = helper_of(&mut w, &parent, "Clause notes");
    let item = owed_item(&mut w, &helper, "Clause 9");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/vault", 23, &open_account, Some(&item), None),
    ));
    unpin(&path, &[&link]);
    assert_eq!(kept(&w, &link), (None, None), "as an old record kept it");
    move_item(&mut w, &item, &launch);
    let open = w.thread(Some(&launch), "Print run");
    reads_as_ghost(&mut w, &open, &link, "Spring launch, the old sealed helper item's tie");
    assert_eq!(kept(&w, &link), (None, sealed_pin(&clients)), "pinned to Clients, never laundered");
    member_unties(&mut w, &link);
}

/// Ties from before pins whose work never moved are read as before, not
/// the member's alone (`#11346` N2): another Home thread is told a Home
/// item's tie and a Home thread's own tie are tied already, and unties
/// both.
#[test]
fn an_unmoved_old_home_tie_is_read_as_before() {
    let (mut w, path, walls, _there, _open) = carried_setup("legacy-unmoved");
    let home = w.thread(None, "Errands");
    let peer = w.thread(None, "Errand run");
    let item = owed_item(&mut w, &home, "Errand 3");
    let on_item: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 30, &walls.open_account, Some(&item), None),
    ));
    let on_thread: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 31, &walls.open_account, None, Some(&home)),
    ));
    unpin(&path, &[&on_item, &on_thread]);
    assert_eq!(kept(&w, &on_item), (None, None), "as an old record keeps it");
    assert_eq!(kept(&w, &on_thread), (None, None), "as an old record keeps it");
    sees_as_tied(
        &mut w,
        &peer,
        tie("acme/site", 30, &walls.open_account, Some(&item), None),
        "a Home thread, an old Home item's tie",
    );
    sees_as_tied(
        &mut w,
        &peer,
        tie("acme/site", 31, &walls.open_account, None, Some(&home)),
        "a Home thread, an old Home thread's tie",
    );
    for link in [&on_item, &on_thread] {
        w.ok(World::agent(&peer), untie(link));
        assert!(w.store.find::<PrLink>(link.as_str()).unwrap().is_none(), "a Home thread unties {link}");
    }
}

/// A Home item's tie from before pins (item only), the Home thread that
/// owes the item (`owner`, or a new Home thread) to be carried into
/// Client A before the upgrade: the item stays in no project (a thread's
/// move never moves the items it owes), so only its owner tells where the
/// tie went. Tied through the shared account, which every reader here is
/// told of and which reaches Client A, so only the carried owner
/// (`git::owner_carried`) keeps it from them or from following the item.
/// Returns the tie, the item and its owner.
fn owner_carried_tie(
    w: &mut World,
    walls: &Walls,
    number: u64,
    owner: Option<&ThreadId>,
) -> (PrLinkId, ItemId, ThreadId) {
    let owner = match owner {
        Some(owner) => owner.clone(),
        None => w.thread(None, "Errands"),
    };
    let item = owed_item(w, &owner, &format!("Errand {number}"));
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", number, &walls.shared_account, Some(&item), None),
    ));
    (link, item, owner)
}

/// The owner moved after its old item tie was made (`#11346` R2-P2-1):
/// neither Client A nor the carried owner unties it, and neither is told
/// it is there when it ties the same pull request to the item afresh
/// (`git::link`'s duplicate check reads `Viewer::sees_pr_link`): each
/// makes a tie of its own, pinned to Clients, and the old one stays
/// unpinned. The member still unties it. The old tie is read with the
/// Clients account, which Client A sees, so only its carried owner
/// (`git::owner_carried`) keeps it from them, not its account.
#[test]
fn an_old_home_items_tie_whose_owner_was_carried_across_a_wall_is_the_members_alone() {
    let (mut w, path, walls, there, _open) = carried_setup("legacy-carried-owner");
    let owner = w.thread(None, "Errands");
    let item = owed_item(&mut w, &owner, "Errand 40");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 40, &walls.clients_account, Some(&item), None),
    ));
    move_thread(&mut w, &owner, Some(&walls.client_a));
    unpin(&path, &[&link]);
    assert_eq!(kept(&w, &link), (None, None), "as an old record kept it");
    assert_eq!(link_of(&w, &link).item.as_ref(), Some(&item));
    reads_as_ghost(&mut w, &there, &link, "Client A, an old tie on an item its carried owner owes");
    reads_as_ghost(&mut w, &owner, &link, "the carried owner, its item's old tie");
    assert_eq!(kept(&w, &link), (None, None), "reading it pins nothing");

    let fresh_peer = ties_afresh(
        &mut w,
        &there,
        tie("acme/site", 40, &walls.clients_account, Some(&item), None),
        "Client A, an old tie on an item its carried owner owes",
    );
    assert_ne!(fresh_peer, link, "Client A's tie is its own");
    assert_eq!(
        kept(&w, &fresh_peer),
        (None, sealed_pin(&walls.clients)),
        "Client A's tie is pinned to Clients"
    );
    assert_eq!(kept(&w, &link), (None, None), "the old tie stays unpinned");
    w.ok(World::agent(&there), untie(&fresh_peer));

    let fresh_owner = ties_afresh(
        &mut w,
        &owner,
        tie("acme/site", 40, &walls.clients_account, Some(&item), None),
        "the carried owner, its item's old tie",
    );
    assert_ne!(fresh_owner, link, "the carried owner's tie is its own");
    assert_eq!(
        kept(&w, &fresh_owner),
        (None, sealed_pin(&walls.clients)),
        "the carried owner's tie is pinned to Clients"
    );
    assert_eq!(kept(&w, &link), (None, None), "the old tie stays unpinned");
    w.ok(World::agent(&owner), untie(&fresh_owner));

    member_unties(&mut w, &link);
}

/// The carried owner moved on, out of Client A: the old item tie is pinned
/// across a wall, never to Clients, the side it was carried to.
#[test]
fn an_old_home_items_tie_whose_carried_owner_moves_on_is_pinned_across_a_wall() {
    let (mut w, path, walls, there, open) = carried_setup("legacy-carried-owner-moves");
    let (link, _item, owner) = owner_carried_tie(&mut w, &walls, 41, None);
    let (home_bound, _, _) = owner_carried_tie(&mut w, &walls, 42, Some(&owner));
    move_thread(&mut w, &owner, Some(&walls.client_a));
    unpin(&path, &[&link, &home_bound]);
    move_thread(&mut w, &owner, Some(&walls.launch));
    assert_eq!(
        kept(&w, &link),
        (None, Some(WallPin::Straddle)),
        "Client A → Spring launch: pinned across a wall, never to Clients"
    );
    reads_as_ghost(&mut w, &open, &link, "Spring launch, the owner moved on");
    reads_as_ghost(&mut w, &owner, &link, "the owner, moved on");
    reads_as_ghost(&mut w, &there, &link, "Client A, the owner moved on");
    assert_eq!(
        kept(&w, &home_bound),
        (None, Some(WallPin::Straddle)),
        "its other item's old tie, the same"
    );
    move_thread(&mut w, &owner, None);
    let home = w.thread(None, "Errand run");
    reads_as_ghost(&mut w, &home, &home_bound, "a Home thread, the owner back Home");
    member_unties(&mut w, &link);
    member_unties(&mut w, &home_bound);
}

/// The item moved itself, its owner carried into Client A: into Client A
/// (on the wall its owner is on) the old tie is never carried into the
/// project, and into an open project it is never pinned to Clients; both
/// are pinned across a wall. Into Client A the move is on one wall and the
/// shared account reaches Client A, so only `git::follows`' carried-owner
/// refusal keeps the tie from following the item into the project.
#[test]
fn an_old_home_items_tie_whose_owner_was_carried_is_never_carried_with_the_item() {
    let (mut w, path, walls, there, open) = carried_setup("legacy-carried-owner-item-moves");
    let (into_client_a, item_a, owner) = owner_carried_tie(&mut w, &walls, 43, None);
    let (into_launch, item_b, _) = owner_carried_tie(&mut w, &walls, 44, Some(&owner));
    move_thread(&mut w, &owner, Some(&walls.client_a));
    unpin(&path, &[&into_client_a, &into_launch]);

    move_item(&mut w, &item_a, &walls.client_a);
    assert_eq!(
        kept(&w, &into_client_a),
        (None, Some(WallPin::Straddle)),
        "item → Client A: never carried into Client A, pinned across a wall"
    );
    reads_as_ghost(&mut w, &there, &into_client_a, "Client A, the item moved in");

    move_item(&mut w, &item_b, &walls.launch);
    assert_eq!(
        kept(&w, &into_launch),
        (None, Some(WallPin::Straddle)),
        "item → Spring launch: never pinned to Clients, pinned across a wall"
    );
    reads_as_ghost(&mut w, &open, &into_launch, "Spring launch, the item moved in");
    reads_as_ghost(&mut w, &there, &into_launch, "Client A, the item moved out");

    member_unties(&mut w, &into_client_a);
    member_unties(&mut w, &into_launch);
}
