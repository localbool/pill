//! A pull request's tie (`PrLink`) keeps the project it was made in
//! (`PrLink.project`) until its item or thread moves on the same wall:
//! then it follows, so the project it names is where its work is
//! (`item::move_`, `run::thread_move`, `git::follow_move`). Across a sealed
//! wall it stays pinned to the side it was made on, either way, and it
//! never follows from a project it was not in: a tie left behind by an
//! earlier move across a wall is never carried on by a later same-wall
//! move (no laundering in two hops). A tie whose Git account is kept for a
//! sealed compartment follows only into a project that account reaches; a
//! tie naming another thread follows only when that thread is on the
//! destination's wall; a thread's move carries only the ties that name no
//! item (an item's project comes first, as `pr.link` reads it).
//!
//! A tie whose Git account is gone (removed once its pull request closed)
//! is seen by nobody but the member: a thread cannot untie it, and reads it
//! word for word as a ghost tie (`Viewer::sees_pr_link` fails closed, as
//! for a tie whose thread or item is gone).
//!
//! `itm_01M9MWF2QCVVS51K4TBZEJWDXN` (`#8469` M5, Review 1 `#9451` P2-1, N1).
//!
//! Run with `cargo test -p pill-record --test integrations pr_link_move_reconcile::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

const GHOST_PR_LINK: &str = "prl_01JD0000000000000000000000";
const SENDBLUE: &str = "dev.pill.sendblue";
const OWNER_PHONE: &str = "+1 555 0100";
const DANA_PHONE: &str = "+1 555 0123";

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

/// A Git account, signed in through pill.dev, reaching `reach`.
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

fn in_projects(projects: &[&ProjectId]) -> Reach {
    Reach {
        projects: ProjectReach::Only {
            projects: projects.iter().map(|p| (*p).clone()).collect(),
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

fn project_of(w: &World, link: &PrLinkId) -> Option<ProjectId> {
    w.store
        .find::<PrLink>(link.as_str())
        .unwrap()
        .expect("the tie is kept")
        .project
}

fn wall_of(w: &World, link: &PrLinkId) -> Option<WallPin> {
    w.store
        .find::<PrLink>(link.as_str())
        .unwrap()
        .expect("the tie is kept")
        .wall
}

struct Walls {
    /// Sealed in `Clients`, with Client B.
    client_a: ProjectId,
    client_b: ProjectId,
    /// Sealed in its own compartment, `Rival`.
    rival: ProjectId,
    /// Open.
    launch: ProjectId,
    marketing: ProjectId,
    open_account: GitAccountId,
    /// Kept for the whole `Clients` compartment.
    clients_account: GitAccountId,
    /// Kept for Client A alone.
    client_a_account: GitAccountId,
}

fn walls(w: &mut World) -> Walls {
    let client_a = w.project("Client A");
    let client_b = w.project("Client B");
    let clients = seal(w, &[&client_a, &client_b], "Clients");
    let rival = w.project("Rival");
    seal(w, &[&rival], "Rival");
    let launch = w.project("Spring launch");
    let marketing = w.project("Marketing");
    let open_account = git_account(w, "open-team", None);
    let clients_account = git_account(w, "clients-team", Some(in_compartment(&clients)));
    let client_a_account = git_account(w, "client-a-only", Some(in_projects(&[&client_a])));
    Walls {
        client_a,
        client_b,
        rival,
        launch,
        marketing,
        open_account,
        clients_account,
        client_a_account,
    }
}

/// Same wall, open: an item moved from one open project to another takes
/// its ties with it, and a thread of the project it came to unties one
/// cleanly.
#[test]
fn an_items_tie_follows_it_between_open_projects() {
    let mut w = World::new();
    let Walls {
        launch,
        marketing,
        open_account,
        ..
    } = walls(&mut w);
    let print = w.outcome(&launch, "Print");
    let item = w.file(w.member(), item_under(&print, "Print quotes")).0;
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 1, &open_account, Some(&item), None),
    ));
    assert_eq!(project_of(&w, &link), Some(launch.clone()));

    move_item(&mut w, &item, &marketing);
    assert_eq!(
        project_of(&w, &link),
        Some(marketing.clone()),
        "open → open: the tie follows its item"
    );
    let there = w.thread(Some(&marketing), "Campaign");
    w.ok(World::agent(&there), untie(&link));
    assert!(
        w.store.find::<PrLink>(link.as_str()).unwrap().is_none(),
        "the project it came to unties it"
    );
}

/// Same wall, sealed: an item moved between two projects of one sealed
/// compartment takes its tie with it when the tie's account reaches the
/// project it comes to, and leaves it pinned when the account is kept for
/// the project it left alone.
#[test]
fn an_items_tie_follows_it_within_a_compartment_only_where_its_account_reaches() {
    let mut w = World::new();
    let Walls {
        client_a,
        client_b,
        clients_account,
        client_a_account,
        ..
    } = walls(&mut w);
    let contracts = w.outcome(&client_a, "Contracts");

    let item = w.file(w.member(), item_under(&contracts, "Clause 9")).0;
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/vault", 2, &clients_account, Some(&item), None),
    ));
    move_item(&mut w, &item, &client_b);
    assert_eq!(
        project_of(&w, &link),
        Some(client_b.clone()),
        "Client A → Client B with the compartment's account: the tie follows"
    );
    let there = w.thread(Some(&client_b), "Clause review B");
    w.ok(World::agent(&there), untie(&link));

    let item = w.file(w.member(), item_under(&contracts, "Clause 10")).0;
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/vault", 3, &client_a_account, Some(&item), None),
    ));
    move_item(&mut w, &item, &client_b);
    assert_eq!(
        project_of(&w, &link),
        Some(client_a.clone()),
        "Client A → Client B with Client A's own account: the tie stays pinned"
    );
}

/// A thread's move between open projects takes the ties that name it and
/// no item; one that also names an item keeps the item's project.
#[test]
fn a_threads_tie_follows_it_unless_it_names_an_item() {
    let mut w = World::new();
    let Walls {
        launch,
        marketing,
        open_account,
        ..
    } = walls(&mut w);
    let print = w.outcome(&launch, "Print");
    let thread = w.discussion(&launch, "Print run");
    let item = w.file(w.member(), item_under(&print, "Print quotes")).0;
    let own: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 4, &open_account, None, Some(&thread)),
    ));
    let with_item: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 5, &open_account, Some(&item), Some(&thread)),
    ));

    move_thread(&mut w, &thread, Some(&marketing));
    assert_eq!(
        project_of(&w, &own),
        Some(marketing.clone()),
        "open → open: the thread's own tie follows it"
    );
    assert_eq!(
        project_of(&w, &with_item),
        Some(launch.clone()),
        "a tie naming an item keeps the item's project"
    );
}

/// A thread's move between an open project and Home (outside projects)
/// is on one wall: its tie follows, there and back.
#[test]
fn a_threads_tie_follows_it_to_home_and_back() {
    let mut w = World::new();
    let Walls {
        launch,
        open_account,
        ..
    } = walls(&mut w);
    let thread = w.discussion(&launch, "Print run");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 6, &open_account, None, Some(&thread)),
    ));
    move_thread(&mut w, &thread, None);
    assert_eq!(project_of(&w, &link), None, "open → Home: the tie follows");
    assert_eq!(wall_of(&w, &link), Some(WallPin::Open), "open → Home: pinned to the open wall it is on");
    move_thread(&mut w, &thread, Some(&launch));
    assert_eq!(
        project_of(&w, &link),
        Some(launch.clone()),
        "Home → open: the tie follows back"
    );
    assert_eq!(wall_of(&w, &link), None, "Home → open: in a project, no pin");
}

/// Across a sealed wall, either way, and between two sealed compartments,
/// a tie stays pinned to the side it was made on, whatever its account.
#[test]
fn a_tie_stays_pinned_when_its_item_or_thread_moves_across_a_wall() {
    let mut w = World::new();
    let Walls {
        client_a,
        rival,
        launch,
        open_account,
        clients_account,
        ..
    } = walls(&mut w);
    let contracts = w.outcome(&client_a, "Contracts");
    let print = w.outcome(&launch, "Print");

    // Item, sealed → open, with an open account and with the sealed one.
    for (number, account) in [(10, &open_account), (11, &clients_account)] {
        let item = w.file(w.member(), item_under(&contracts, "Clause 9")).0;
        let link: PrLinkId = made(&w.ok(
            w.member(),
            tie("acme/site", number, account, Some(&item), None),
        ));
        move_item(&mut w, &item, &launch);
        assert_eq!(
            project_of(&w, &link),
            Some(client_a.clone()),
            "item Client A → Spring launch (#{number}): pinned"
        );
    }
    // Item, open → sealed.
    let item = w.file(w.member(), item_under(&print, "Print quotes")).0;
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 12, &open_account, Some(&item), None),
    ));
    move_item(&mut w, &item, &client_a);
    assert_eq!(
        project_of(&w, &link),
        Some(launch.clone()),
        "item Spring launch → Client A: pinned"
    );
    // Item, one sealed compartment → another.
    let item = w.file(w.member(), item_under(&contracts, "Clause 11")).0;
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 13, &clients_account, Some(&item), None),
    ));
    move_item(&mut w, &item, &rival);
    assert_eq!(
        project_of(&w, &link),
        Some(client_a.clone()),
        "item Clients → Rival: pinned"
    );

    // Thread, sealed → open and open → sealed.
    let sealed = w.discussion(&client_a, "Clause review");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 14, &clients_account, None, Some(&sealed)),
    ));
    move_thread(&mut w, &sealed, Some(&launch));
    assert_eq!(
        project_of(&w, &link),
        Some(client_a.clone()),
        "thread Client A → Spring launch: pinned"
    );
    let open = w.discussion(&launch, "Print run");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 15, &open_account, None, Some(&open)),
    ));
    move_thread(&mut w, &open, Some(&client_a));
    assert_eq!(
        project_of(&w, &link),
        Some(launch.clone()),
        "thread Spring launch → Client A: pinned"
    );
    // Thread, one sealed compartment → another.
    let sealed = w.discussion(&client_a, "Clause review 2");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 16, &clients_account, None, Some(&sealed)),
    ));
    move_thread(&mut w, &sealed, Some(&rival));
    assert_eq!(
        project_of(&w, &link),
        Some(client_a.clone()),
        "thread Clients → Rival: pinned"
    );
}

/// Two hops: an item moved out of a sealed project leaves its tie pinned
/// there; moved on between open projects, the tie is never carried along
/// (it was not in the project the item left), and a thread of the project
/// it came to still reads it as a ghost tie.
#[test]
fn a_pinned_tie_is_never_laundered_by_a_later_same_wall_move() {
    let mut w = World::new();
    let Walls {
        client_a,
        launch,
        marketing,
        open_account,
        ..
    } = walls(&mut w);
    let contracts = w.outcome(&client_a, "Contracts");
    let item = w.file(w.member(), item_under(&contracts, "Clause 9")).0;
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 20, &open_account, Some(&item), None),
    ));
    move_item(&mut w, &item, &launch);
    assert_eq!(project_of(&w, &link), Some(client_a.clone()), "first hop: pinned");
    move_item(&mut w, &item, &marketing);
    assert_eq!(
        project_of(&w, &link),
        Some(client_a.clone()),
        "second hop, open → open: still pinned to Client A"
    );
    let there = w.thread(Some(&marketing), "Campaign");
    let refused = w.refused(World::agent(&there), untie(&link));
    match &refused {
        Rejected::NotFound { row } => {
            assert_eq!((row.kind, row.id.as_str()), (RowKind::PrLink, link.as_str()), "{refused:?}")
        }
        other => panic!("Marketing's thread was told of the pinned tie: {other:?}"),
    }
    assert!(
        w.store.find::<PrLink>(link.as_str()).unwrap().is_some(),
        "the pinned tie stays"
    );

    // The same for a thread: pinned across the wall, then moved on.
    let sealed = w.discussion(&client_a, "Clause review");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 21, &open_account, None, Some(&sealed)),
    ));
    move_thread(&mut w, &sealed, Some(&launch));
    move_thread(&mut w, &sealed, Some(&marketing));
    assert_eq!(
        project_of(&w, &link),
        Some(client_a.clone()),
        "thread, two hops: still pinned to Client A"
    );
}

/// An item's tie that also names a thread follows the item only when that
/// thread is on the wall the item comes to.
#[test]
fn an_items_tie_naming_a_thread_on_another_wall_stays_pinned() {
    let mut w = World::new();
    let Walls {
        client_a,
        client_b,
        launch,
        marketing,
        open_account,
        clients_account,
        ..
    } = walls(&mut w);
    let print = w.outcome(&launch, "Print");
    let contracts = w.outcome(&client_a, "Contracts");

    // Tied with an open thread; the item moves on the open wall: follows.
    let open = w.discussion(&launch, "Print run");
    let item = w.file(w.member(), item_under(&print, "Print quotes")).0;
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 30, &open_account, Some(&item), Some(&open)),
    ));
    move_item(&mut w, &item, &marketing);
    assert_eq!(project_of(&w, &link), Some(marketing.clone()), "thread on the same wall: follows");

    // Tied with a thread since moved behind the Clients wall; the item
    // moves on the open wall: pinned.
    let item = w.file(w.member(), item_under(&print, "Print proofs")).0;
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 31, &open_account, Some(&item), Some(&open)),
    ));
    move_thread(&mut w, &open, Some(&client_a));
    move_item(&mut w, &item, &marketing);
    assert_eq!(
        project_of(&w, &link),
        Some(launch.clone()),
        "thread now behind a sealed wall: pinned"
    );

    // Sealed, both sides in Clients: follows.
    let sealed = w.thread(Some(&client_a), "Clause review");
    let item = w.file(w.member(), item_under(&contracts, "Clause 9")).0;
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/vault", 32, &clients_account, Some(&item), Some(&sealed)),
    ));
    move_item(&mut w, &item, &client_b);
    assert_eq!(project_of(&w, &link), Some(client_b.clone()), "sealed thread on the same wall: follows");
}

fn at(kind: &str, address: &str) -> ChannelAddress {
    ChannelAddress {
        kind: kind.into(),
        address: address.into(),
    }
}

/// The iMessage line, the owner's assistant (opened by his first message)
/// and Dana's own conversation (opened by hers): threads that are not work
/// (`assistant::Whose`), each outside any project, so on the open wall.
fn conversations(w: &mut World) -> (ThreadId, ThreadId) {
    w.hub(Command::HubPluginBuiltIn(PluginInstall {
        id: SENDBLUE.into(),
        name: "iMessage".into(),
        version: "1.0.0".into(),
        kind: "channel".into(),
        manifest_hash: format!("sha256:{}", SENDBLUE.len()),
        source: PluginSource::BuiltIn,
        package: format!("/hub/plugins/{SENDBLUE}"),
        permissions: PluginPermissions {
            network: vec!["api.imessage.example".into()],
            public_webhook: true,
            files: Vec::new(),
        },
        offers: PluginOffers {
            audience: Audience::Contacts,
            addresses: vec!["phone".into(), "email".into()],
            voices: false,
            ..PluginOffers::default()
        },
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
                SecretName {
                    name: "api_key_id".into(),
                    secret_ref: "sendblue/key-id".into(),
                    value: None,
                },
                SecretName {
                    name: "api_secret".into(),
                    secret_ref: "sendblue/secret".into(),
                    value: None,
                },
            ],
            ..ChannelAdd::default()
        }),
    );
    w.hub(Command::HubChannelReceived(ChannelReceived::text(
        "iMessage",
        at("phone", OWNER_PHONE),
        "hi",
        1,
    )))
    .unwrap();
    let assistant = w
        .store
        .find::<Workspace>(WORKSPACE_KEY)
        .unwrap()
        .unwrap()
        .assistant_thread
        .expect("his assistant");
    w.ok(
        w.member(),
        Command::ContactAdd(ContactAdd {
            id: None,
            name: "Dana".into(),
            addresses: vec![Address {
                channel: "iMessage".into(),
                address: DANA_PHONE.into(),
                kind: Some("phone".into()),
            }],
            place: None,
            projects: Vec::new(),
        }),
    );
    let landed = w
        .hub(Command::HubChannelReceived(ChannelReceived::text(
            "iMessage",
            at("phone", DANA_PHONE),
            "Hi, it's Dana",
            2,
        )))
        .unwrap();
    let dana: ThreadId = events_of(&landed.events, EventKind::ChannelReceived)[0].detail["thread"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!(
        w.store
            .find::<Thread>(dana.as_str())
            .unwrap()
            .unwrap()
            .contact_conversation(),
        "Dana's own conversation"
    );
    (assistant, dana)
}

/// An item owed by a Home thread: in no project, under no outcome.
fn home_item(w: &mut World, owner: &ThreadId, title: &str) -> ItemId {
    let mut file = item_under(&ghost_outcome(), title);
    file.outcome = None;
    file.thread = Some(owner.clone());
    w.file(w.member(), file).0
}

fn ghost_outcome() -> OutcomeId {
    "out_01JD0000000000000000000000".parse().unwrap()
}

/// The refusal reads as no tie, naming the id it was given, and word for
/// word as the one for a ghost id.
fn reads_as_ghost(kept: &Rejected, kept_id: &str, missing: &Rejected, what: &str) {
    for (refused, id) in [(kept, kept_id), (missing, GHOST_PR_LINK)] {
        match refused {
            Rejected::NotFound { row } => {
                assert_eq!((row.kind, row.id.as_str()), (RowKind::PrLink, id), "{what}: {refused:?}");
            }
            other => panic!("{what}: refused as {other:?}, not as no tie"),
        }
    }
    assert_eq!(
        format!("{kept} | {kept:?}").replace(kept_id, "<id>"),
        format!("{missing} | {missing:?}").replace(GHOST_PR_LINK, "<id>"),
        "{what}: a kept tie and a missing one read apart"
    );
}

/// Same wall, but the tie names one of the assistant's conversations (the
/// owner's assistant, or a contact's): its item moves between open projects
/// and the tie stays where it was made, since such a thread is not work
/// (`git::work_on`'s `Whose::Work` check; each sits on the open wall, so
/// the wall check alone would let it follow).
#[test]
fn an_items_tie_naming_an_assistants_conversation_stays_pinned() {
    let mut w = World::new();
    let Walls {
        launch,
        marketing,
        open_account,
        ..
    } = walls(&mut w);
    let (assistant, dana) = conversations(&mut w);
    let print = w.outcome(&launch, "Print");
    for (number, conversation) in [(40, &assistant), (41, &dana)] {
        let item = w.file(w.member(), item_under(&print, "Print quotes")).0;
        let link: PrLinkId = made(&w.ok(
            w.member(),
            tie("acme/site", number, &open_account, Some(&item), Some(conversation)),
        ));
        assert_eq!(project_of(&w, &link), Some(launch.clone()));
        move_item(&mut w, &item, &marketing);
        assert_eq!(
            project_of(&w, &link),
            Some(launch.clone()),
            "#{number}: a tie naming a conversation is never carried along"
        );
    }
}

/// An item owed by a Home thread (in no project) moves into an open
/// project: on the one open wall, its tie follows, and drops the open pin
/// it was made with. Into a sealed project it stays as it was made, in no
/// project and pinned to the open wall (`PrLink.wall`): a Client A thread
/// neither unties it (it reads word for word as a ghost tie) nor is told it
/// is tied already, while the member still unties it.
#[test]
fn an_items_tie_follows_it_from_home_on_the_open_wall_only() {
    let mut w = World::new();
    let Walls {
        client_a,
        launch,
        open_account,
        clients_account,
        ..
    } = walls(&mut w);
    let home = w.thread(None, "Errands");

    let item = home_item(&mut w, &home, "Print quotes");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 50, &open_account, Some(&item), None),
    ));
    assert_eq!(project_of(&w, &link), None, "made at Home: in no project");
    assert_eq!(wall_of(&w, &link), Some(WallPin::Open), "made at Home: pinned to the open wall");
    move_item(&mut w, &item, &launch);
    assert_eq!(project_of(&w, &link), Some(launch.clone()), "Home → open: the tie follows");
    assert_eq!(wall_of(&w, &link), None, "Home → open: in a project, no pin");

    let item = home_item(&mut w, &home, "Clause 9");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 51, &open_account, Some(&item), None),
    ));
    move_item(&mut w, &item, &client_a);
    let there = w.thread(Some(&client_a), "Clause review");
    let ghost: PrLinkId = GHOST_PR_LINK.parse().unwrap();
    let refused = w.refused(World::agent(&there), untie(&link));
    let missing = w.refused(World::agent(&there), untie(&ghost));
    reads_as_ghost(&refused, link.as_str(), &missing, "Client A unties the Home item's tie");
    let own = w.ok(
        World::agent(&there),
        tie("acme/site", 51, &clients_account, Some(&item), None),
    );
    assert!(
        matches!(own.output, Output::Created { .. }),
        "Client A is never told the Home tie is tied already: {:?}",
        own.output
    );
    assert_eq!(project_of(&w, &link), None, "Home → sealed: the tie stays as it was made");
    assert_eq!(wall_of(&w, &link), Some(WallPin::Open), "Home → sealed: still pinned open");
    w.ok(w.member(), untie(&link));
    assert!(w.store.find::<PrLink>(link.as_str()).unwrap().is_none(), "the member unties it");
}

/// A pull request tied with Client A's sealed account onto an open thread
/// is merged, and the member then removes that account (refused only while
/// a pull request it ties is open). The tie is still none of the open
/// thread's: it unties nothing, reading the tie word for word as a ghost
/// one, while the member still unties it.
#[test]
fn a_tie_whose_git_account_is_gone_is_the_members_alone() {
    let mut w = World::new();
    let Walls {
        launch,
        clients_account,
        ..
    } = walls(&mut w);
    let open = w.thread(Some(&launch), "Print run");
    let link: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/vault", 60, &clients_account, None, Some(&open)),
    ));
    let ghost: PrLinkId = GHOST_PR_LINK.parse().unwrap();

    // While the account is there, the open thread never sees the tie.
    let refused = w.refused(World::agent(&open), untie(&link));
    let missing = w.refused(World::agent(&open), untie(&ghost));
    reads_as_ghost(&refused, link.as_str(), &missing, "the sealed account's tie");

    // Merged, then the account removed.
    w.hub(Command::HubPrChecked(PrChecked {
        pr_link: link.clone(),
        state: PrState::Merged,
        title: Some("Vault terms".into()),
        url: None,
        branch: None,
        fork: None,
        checks: Vec::new(),
        reviews: vec![PrReview {
            by: "client-a-reviewer".into(),
            verdict: None,
            text: "Clause 9 stays confidential.".into(),
            on: Some(LineNote {
                path: "terms.md".into(),
                line: 9,
                end_line: None,
                text: String::new(),
            }),
            at: None,
        }],
    }))
    .unwrap();
    w.ok(
        w.member(),
        Command::GitAccountRemove(OnGitAccount {
            git_account: clients_account.clone(),
        }),
    );
    assert!(
        w.store.find::<GitAccount>(clients_account.as_str()).unwrap().is_none(),
        "the account is gone"
    );

    // Its account gone, the tie is still not the open thread's.
    let refused = w.refused(World::agent(&open), untie(&link));
    let missing = w.refused(World::agent(&open), untie(&ghost));
    reads_as_ghost(&refused, link.as_str(), &missing, "a tie whose account is gone");
    assert!(w.store.find::<PrLink>(link.as_str()).unwrap().is_some(), "the tie stays");

    // The member still unties it.
    w.ok(w.member(), untie(&link));
    assert!(w.store.find::<PrLink>(link.as_str()).unwrap().is_none());
}
