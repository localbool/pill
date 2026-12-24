//! A thread ties a pull request (`pr.link`) only to an item and a thread it
//! sees, with a Git account it may be told of, and unties (`pr.unlink`) only
//! a tie it sees (`setting::guard`'s `items_and_placement_seen` and
//! `git_accounts_seen`, `git::link`). One across a sealed compartment either
//! way, on a conversation the assistant holds from the thread, or on a
//! thread that is gone outside projects (it fails closed), reads word for
//! word as a ghost id, ahead of the tie's own checks, and nothing is tied
//! or untied. A straddler sees no project's work, its own included, so it
//! ties nothing into its own project. An account that does not reach the
//! thread is neither used nor counted when the tie names none.
//!
//! `itm_01M9K4VBNFH1TX9MY906B0B4RM` (`#7831` L3).
//!
//! Run with `cargo test -p pill-record --test sealed_things sealed_pr_link_guard::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

const GHOST_THREAD: &str = "thr_01JD0000000000000000000000";
const GHOST_PR_LINK: &str = "prl_01JD0000000000000000000000";
const GHOST_GIT_ACCOUNT: &str = "gac_01JD0000000000000000000000";
const SENDBLUE: &str = "dev.pill.sendblue";
const OWNER_PHONE: &str = "+1 555 0100";
const DANA_PHONE: &str = "+1 555 0123";

fn ghost<T: std::str::FromStr>(id: &str) -> T
where
    T::Err: std::fmt::Debug,
{
    id.parse().unwrap()
}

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

/// The refusal reads as no row of `kind`, naming the id it was given, and
/// word for word as the one for a ghost id.
fn read_alike(
    kept: &Rejected,
    kept_id: &str,
    missing: &Rejected,
    missing_id: &str,
    kind: RowKind,
    what: &str,
) {
    for (refused, id) in [(kept, kept_id), (missing, missing_id)] {
        match refused {
            Rejected::NotFound { row } => {
                assert_eq!(row.kind, kind, "{what}: {refused:?}");
                assert_eq!(
                    row.id, id,
                    "{what}: the refusal names another row than the one given"
                );
            }
            other => panic!("{what}: refused as {other:?}, not as no {kind:?}"),
        }
    }
    assert_eq!(
        format!("{kept} | {kept:?}").replace(kept_id, "<id>"),
        format!("{missing} | {missing:?}").replace(missing_id, "<id>"),
        "{what}: a kept row and a missing one read apart"
    );
}

/// A helper of `root`, started by the member, in `project` or outside any.
fn helper_of(w: &mut World, root: &ThreadId, project: Option<&ProjectId>, title: &str) -> ThreadId {
    let mut create = new_thread(project, title);
    create.parent = Some(ThreadParent {
        thread: root.clone(),
        parent_as: ParentAs::Helper,
    });
    made(&w.ok(w.member(), Command::ThreadCreate(create)))
}

/// A straddler: a sealed root's helper outside projects, then moved by the
/// member into an open project, so its sides are that open project and
/// the sealed root.
fn straddler_of(w: &mut World, root: &ThreadId, project: &ProjectId) -> ThreadId {
    let thread = helper_of(w, root, None, "Autumn notes");
    w.ok(
        w.member(),
        Command::ThreadMove(ThreadMove {
            thread: thread.clone(),
            project: Some(project.clone()),
        }),
    );
    thread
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
    git_account: Option<&GitAccountId>,
    item: Option<&ItemId>,
    thread: Option<&ThreadId>,
) -> Command {
    Command::PrLink(PrLinkAdd {
        id: None,
        repo: repo.into(),
        number,
        url: String::new(),
        git_account: git_account.cloned(),
        item: item.cloned(),
        thread: thread.cloned(),
    })
}

fn untie(pr_link: &PrLinkId) -> Command {
    Command::PrUnlink(OnPrLink {
        pr_link: pr_link.clone(),
    })
}

fn ties(w: &World) -> usize {
    w.store.all::<PrLink>().unwrap().len()
}

fn at(kind: &str, address: &str) -> ChannelAddress {
    ChannelAddress {
        kind: kind.into(),
        address: address.into(),
    }
}

/// The iMessage line, the owner's assistant (opened by his first message)
/// and Dana's own conversation (opened by hers).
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

/// Every wall the tests cross: Client A and Client B share one sealed
/// compartment (Clients); Rival sits in another; Spring launch and Autumn
/// are open. An open account reaches every open project and thread
/// outside projects; one is kept for Clients, one for Rival.
struct Walls {
    client_a: ProjectId,
    client_b: ProjectId,
    rival: ProjectId,
    launch: ProjectId,
    autumn: ProjectId,
    open_account: GitAccountId,
    clients_account: GitAccountId,
    rival_account: GitAccountId,
}

fn walls(w: &mut World) -> Walls {
    let client_a = w.project("Client A");
    let client_b = w.project("Client B");
    let clients = seal(w, &[&client_a, &client_b], "Clients");
    let rival = w.project("Rival");
    let rivals = seal(w, &[&rival], "Rival");
    let launch = w.project("Spring launch");
    let autumn = w.project("Autumn");
    let open_account = git_account(w, "open-team", None);
    let clients_account = git_account(w, "clients-team", Some(in_compartment(&clients)));
    let rival_account = git_account(w, "rival-team", Some(in_compartment(&rivals)));
    Walls {
        client_a,
        client_b,
        rival,
        launch,
        autumn,
        open_account,
        clients_account,
        rival_account,
    }
}

/// `pr.link` naming `target` as its thread, and the same naming a ghost
/// thread, each with valid and with malformed fields (no repository,
/// number zero), read word for word alike, and nothing is tied.
fn thread_reads_as_ghost(
    w: &mut World,
    by: &ThreadId,
    account: Option<&GitAccountId>,
    target: &ThreadId,
    what: &str,
) {
    let before = ties(w);
    let ghost_thread: ThreadId = ghost(GHOST_THREAD);
    for (fields, repo, number) in [("valid", "acme/site", 7), ("malformed", "", 0)] {
        let refused = w.refused(
            World::agent(by),
            tie(repo, number, account, None, Some(target)),
        );
        let missing = w.refused(
            World::agent(by),
            tie(repo, number, account, None, Some(&ghost_thread)),
        );
        read_alike(
            &refused,
            target.as_str(),
            &missing,
            GHOST_THREAD,
            RowKind::Thread,
            &format!("{what} ({fields})"),
        );
    }
    assert_eq!(ties(w), before, "{what}: nothing was tied");
}

/// A sealed thread never ties a pull request to an open thread (an open
/// project's, or Home), an open thread never to a sealed one (a sealed
/// project's, or a sealed root's helper outside projects), one sealed
/// compartment never to another, a thread of work never to the owner's
/// assistant or a contact's conversation, and a straddler to no other
/// thread at all, its own project's included: each reads as a ghost thread,
/// even with malformed fields, and nothing is tied.
#[test]
fn pr_link_never_ties_to_a_thread_across_a_wall() {
    let mut w = World::new();
    let Walls {
        client_a,
        client_b,
        rival,
        launch,
        autumn,
        open_account,
        clients_account,
        rival_account,
        ..
    } = walls(&mut w);
    let (assistant, dana) = conversations(&mut w);
    let home = w.thread(None, "Setting up");
    let worker = w.thread(Some(&launch), "Print run");
    let sealed = w.thread(Some(&client_a), "Clause review");
    let sealed_b = w.thread(Some(&client_b), "Client B intake");
    let sealed_helper = helper_of(&mut w, &sealed, None, "Clause notes");
    let other_vault = w.thread(Some(&rival), "Rival notes");
    w.hive(&autumn);
    let autumn_worker = w.thread(Some(&autumn), "Harvest");
    let straddler = straddler_of(&mut w, &sealed, &autumn);

    let cases: Vec<(&str, &ThreadId, Option<&GitAccountId>, &ThreadId)> = vec![
        (
            "sealed → open project thread",
            &sealed,
            Some(&clients_account),
            &worker,
        ),
        ("sealed → Home", &sealed, Some(&clients_account), &home),
        (
            "sealed helper → Home",
            &sealed_helper,
            Some(&clients_account),
            &home,
        ),
        (
            "open → sealed project thread",
            &worker,
            Some(&open_account),
            &sealed,
        ),
        (
            "open → sealed helper outside projects",
            &worker,
            Some(&open_account),
            &sealed_helper,
        ),
        (
            "Home → sealed project thread",
            &home,
            Some(&open_account),
            &sealed,
        ),
        (
            "Home → sealed helper outside projects",
            &home,
            None,
            &sealed_helper,
        ),
        (
            "Clients → Rival",
            &sealed,
            Some(&clients_account),
            &other_vault,
        ),
        ("Clients (B) → Rival", &sealed_b, None, &other_vault),
        (
            "Rival → Clients",
            &other_vault,
            Some(&rival_account),
            &sealed,
        ),
        (
            "work → the owner's assistant",
            &worker,
            Some(&open_account),
            &assistant,
        ),
        ("Home → the owner's assistant", &home, None, &assistant),
        (
            "work → Dana's conversation",
            &worker,
            Some(&open_account),
            &dana,
        ),
        (
            "straddler → its own project's thread",
            &straddler,
            None,
            &autumn_worker,
        ),
        ("straddler → its sealed root", &straddler, None, &sealed),
        ("straddler → an open thread", &straddler, None, &worker),
    ];
    for (what, by, account, target) in cases {
        thread_reads_as_ghost(&mut w, by, account, target, what);
    }
    assert!(
        w.store.all::<PrLink>().unwrap().is_empty(),
        "nothing was tied anywhere"
    );
}

/// A straddler sees no project's work, its own included: tying a pull
/// request to itself (implicitly or by name) in its own project is refused
/// as no project, and nothing is tied. One outside projects (a straddler's
/// own helper) ties to itself with an account that reaches both its sides,
/// and unties it; no other thread, open or sealed, sees that tie.
#[test]
fn a_straddler_ties_nothing_into_its_own_project() {
    let mut w = World::new();
    let Walls {
        client_a,
        launch,
        autumn,
        open_account,
        ..
    } = walls(&mut w);
    let sealed = w.thread(Some(&client_a), "Clause review");
    w.hive(&autumn);
    let straddler = straddler_of(&mut w, &sealed, &autumn);
    let home = w.thread(None, "Setting up");
    let worker = w.thread(Some(&launch), "Print run");

    // An open account it is not reached by is not there for a straddler
    // (`setting::reach_seen`: the wall both ways), so a tie naming one is
    // refused as no such account before its project is looked at.
    for (what, cmd, missing) in [
        ("implicitly itself", tie("acme/site", 7, None, None, None), (RowKind::Project, autumn.as_str())),
        (
            "itself by name",
            tie("acme/site", 7, None, None, Some(&straddler)),
            (RowKind::Project, autumn.as_str()),
        ),
        (
            "itself, with an open account",
            tie("acme/site", 7, Some(&open_account), None, None),
            (RowKind::GitAccount, open_account.as_str()),
        ),
    ] {
        match w.refused(World::agent(&straddler), cmd) {
            Rejected::NotFound { row } => assert_eq!(
                (row.kind, row.id.as_str()),
                missing,
                "{what}"
            ),
            other => panic!("{what}: refused as {other:?}, not as nothing"),
        }
    }
    assert!(
        w.store.all::<PrLink>().unwrap().is_empty(),
        "the straddler tied nothing"
    );

    // Its own helper outside projects straddles too, in no project.
    let outside = helper_of(&mut w, &straddler, None, "Autumn scratch");
    let both_sides = git_account(
        &mut w,
        "autumn-clients",
        Some(in_projects(&[&autumn, &client_a])),
    );
    let own: PrLinkId = made(&w.ok(
        World::agent(&outside),
        tie("acme/site", 8, Some(&both_sides), None, None),
    ));
    let row = w.store.find::<PrLink>(own.as_str()).unwrap().unwrap();
    assert_eq!(
        (row.project.as_ref(), row.thread.as_ref()),
        (None, Some(&outside))
    );
    for (who, by) in [
        ("Home", &home),
        ("open worker", &worker),
        ("sealed thread", &sealed),
        ("the straddler", &straddler),
    ] {
        let refused = w.refused(World::agent(by), untie(&own));
        let missing = w.refused(World::agent(by), untie(&ghost(GHOST_PR_LINK)));
        read_alike(
            &refused,
            own.as_str(),
            &missing,
            GHOST_PR_LINK,
            RowKind::PrLink,
            &format!("{who} unties the straddler's own tie"),
        );
        assert!(
            w.store.find::<PrLink>(own.as_str()).unwrap().is_some(),
            "{who}: the tie stays"
        );
    }
    w.ok(World::agent(&outside), untie(&own));
    assert!(
        w.store.find::<PrLink>(own.as_str()).unwrap().is_none(),
        "it untied its own tie"
    );
}

/// An account kept for a sealed compartment the thread is outside reads as
/// a ghost account, even with malformed fields; one that only does not
/// reach the thread is refused as such.
#[test]
fn pr_link_uses_only_an_account_that_reaches_the_thread() {
    let mut w = World::new();
    let Walls {
        rival,
        launch,
        autumn,
        clients_account,
        ..
    } = walls(&mut w);
    let worker = w.thread(Some(&launch), "Print run");
    let other_vault = w.thread(Some(&rival), "Rival notes");
    let home = w.thread(None, "Setting up");
    let ghost_account: GitAccountId = ghost(GHOST_GIT_ACCOUNT);
    for (who, by) in [
        ("open worker", &worker),
        ("Home", &home),
        ("Rival", &other_vault),
    ] {
        for (fields, repo, number) in [("valid", "acme/site", 7), ("malformed", "", 0)] {
            let refused = w.refused(
                World::agent(by),
                tie(repo, number, Some(&clients_account), None, None),
            );
            let missing = w.refused(
                World::agent(by),
                tie(repo, number, Some(&ghost_account), None, None),
            );
            read_alike(
                &refused,
                clients_account.as_str(),
                &missing,
                GHOST_GIT_ACCOUNT,
                RowKind::GitAccount,
                &format!("{who} names the Clients account ({fields})"),
            );
        }
    }
    assert!(
        w.store.all::<PrLink>().unwrap().is_empty(),
        "nothing tied with a sealed account"
    );

    // Out of reach, but open: refused, not hidden.
    let launch_only = git_account(&mut w, "launch-team", Some(in_projects(&[&launch])));
    w.hive(&autumn);
    let autumn_worker = w.thread(Some(&autumn), "Harvest");
    let refused = w.refused(
        World::agent(&autumn_worker),
        tie("acme/site", 7, Some(&launch_only), None, None),
    );
    assert!(
        matches!(refused, Rejected::Invalid { .. })
            && refused.to_string().contains("does not reach this thread"),
        "an open account out of reach: {refused:?}"
    );
    w.ok(
        World::agent(&worker),
        tie("acme/site", 7, Some(&launch_only), None, None),
    );
    assert_eq!(ties(&w), 1, "only the worker it reaches tied with it");
}

/// A tie the member made with an account kept for a sealed compartment is
/// never told back to an open thread as "tied already": the thread's own
/// tie of the same pull request is made, and only that one reads as tied.
#[test]
fn pr_link_never_says_tied_already_of_a_tie_it_does_not_see() {
    let mut w = World::new();
    let Walls {
        open_account,
        clients_account,
        ..
    } = walls(&mut w);
    let home = w.thread(None, "Setting up");
    let kept: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 5, Some(&clients_account), None, Some(&home)),
    ));
    let own = w.ok(
        World::agent(&home),
        tie("acme/site", 5, Some(&open_account), None, None),
    );
    assert!(
        matches!(own.output, Output::Created { .. }),
        "the kept tie is not told back: {:?}",
        own.output
    );
    let own: PrLinkId = made(&own);
    assert_ne!(own, kept);
    let again = w.ok(
        World::agent(&home),
        tie("acme/site", 5, Some(&open_account), None, None),
    );
    assert!(
        matches!(again.output, Output::Skipped { .. }),
        "its own tie reads as tied already: {:?}",
        again.output
    );
    assert_eq!(ties(&w), 2);
}

/// With no account named and none linked to the repository, the one
/// account that reaches the thread is used: a sole account kept for a
/// sealed compartment is not one an open thread may use (nor count), and
/// with one open and one sealed account, the open thread takes the open
/// one, the sealed thread the sealed one.
#[test]
fn pr_link_with_no_account_named_counts_only_accounts_that_reach() {
    // A sole sealed account.
    let mut w = World::new();
    let client_a = w.project("Client A");
    let clients = seal(&mut w, &[&client_a], "Clients");
    let launch = w.project("Spring launch");
    let sealed_only = git_account(&mut w, "clients-team", Some(in_compartment(&clients)));
    let worker = w.thread(Some(&launch), "Print run");
    let sealed = w.thread(Some(&client_a), "Clause review");
    let refused = w.refused(World::agent(&worker), tie("acme/site", 7, None, None, None));
    assert!(
        matches!(refused, Rejected::Invalid { .. }),
        "no account reaches the open thread: {refused:?}"
    );
    assert!(
        !refused.to_string().contains(sealed_only.as_str())
            && !refused.to_string().contains("clients-team"),
        "the sealed account is never named: {refused}"
    );
    let ghostly = {
        let mut bare = World::new();
        let launch = bare.project("Spring launch");
        let worker = bare.thread(Some(&launch), "Print run");
        bare.refused(World::agent(&worker), tie("acme/site", 7, None, None, None))
    };
    assert_eq!(
        refused.to_string(),
        ghostly.to_string(),
        "a sole sealed account reads as none at all"
    );
    assert_eq!(ties(&w), 0);
    let tied: PrLinkId = made(&w.ok(World::agent(&sealed), tie("acme/site", 7, None, None, None)));
    assert_eq!(
        w.store
            .find::<PrLink>(tied.as_str())
            .unwrap()
            .unwrap()
            .git_account,
        sealed_only
    );

    // One open and one sealed: no count tells the open thread of the sealed one.
    let open = git_account(&mut w, "open-team", None);
    let tied: PrLinkId = made(&w.ok(World::agent(&worker), tie("acme/site", 8, None, None, None)));
    assert_eq!(
        w.store
            .find::<PrLink>(tied.as_str())
            .unwrap()
            .unwrap()
            .git_account,
        open,
        "the open thread takes the one open account"
    );
    let tied: PrLinkId = made(&w.ok(World::agent(&sealed), tie("acme/site", 9, None, None, None)));
    assert_eq!(
        w.store
            .find::<PrLink>(tied.as_str())
            .unwrap()
            .unwrap()
            .git_account,
        sealed_only,
        "the sealed thread takes the one sealed account"
    );
}

/// Ties the member makes, on every side of every wall.
struct Tied {
    open_item: PrLinkId,
    open_thread: PrLinkId,
    home: PrLinkId,
    sealed_item: PrLinkId,
    sealed_thread: PrLinkId,
    sealed_helper: PrLinkId,
    rival: PrLinkId,
    assistant: PrLinkId,
    dana: PrLinkId,
    autumn: PrLinkId,
    dangling: PrLinkId,
    sealed_account: PrLinkId,
}

/// A thread never unties a tie it does not see: an open one from sealed
/// work, a sealed one from open work, another compartment's, one on a
/// conversation the assistant holds from it, its own project's from a
/// straddler, one on a thread that is gone outside projects (it fails
/// closed), and one read with an account kept for a sealed compartment.
/// Each reads word for word as a ghost tie, and the tie stays.
#[test]
fn pr_unlink_never_unties_across_a_wall() {
    let mut w = World::new();
    let Walls {
        client_a,
        rival,
        launch,
        autumn,
        open_account,
        clients_account,
        rival_account,
        ..
    } = walls(&mut w);
    let (assistant, dana) = conversations(&mut w);
    let home = w.thread(None, "Setting up");
    let worker = w.thread(Some(&launch), "Print run");
    let sealed = w.thread(Some(&client_a), "Clause review");
    let sealed_helper = helper_of(&mut w, &sealed, None, "Clause notes");
    let other_vault = w.thread(Some(&rival), "Rival notes");
    w.hive(&autumn);
    let autumn_worker = w.thread(Some(&autumn), "Harvest");
    let straddler = straddler_of(&mut w, &sealed, &autumn);
    let scratch = helper_of(&mut w, &home, None, "Scratch");
    let shelf = w.outcome(&launch, "Print");
    let open_item = w.file(w.member(), item_under(&shelf, "Print quotes")).0;
    let vault = w.outcome(&client_a, "Contracts");
    let sealed_item = w.file(w.member(), item_under(&vault, "Clause 9")).0;

    let mut n = 0;
    let mut by_member = |w: &mut World,
                         account: &GitAccountId,
                         item: Option<&ItemId>,
                         thread: Option<&ThreadId>|
     -> PrLinkId {
        n += 1;
        made(&w.ok(w.member(), tie("acme/site", n, Some(account), item, thread)))
    };
    let tied = Tied {
        open_item: by_member(&mut w, &open_account, Some(&open_item), None),
        open_thread: by_member(&mut w, &open_account, None, Some(&worker)),
        home: by_member(&mut w, &open_account, None, Some(&home)),
        sealed_item: by_member(&mut w, &clients_account, Some(&sealed_item), None),
        sealed_thread: by_member(&mut w, &clients_account, None, Some(&sealed)),
        sealed_helper: by_member(&mut w, &clients_account, None, Some(&sealed_helper)),
        rival: by_member(&mut w, &rival_account, None, Some(&other_vault)),
        assistant: by_member(&mut w, &open_account, None, Some(&assistant)),
        dana: by_member(&mut w, &open_account, None, Some(&dana)),
        autumn: by_member(&mut w, &open_account, None, Some(&autumn_worker)),
        dangling: by_member(&mut w, &open_account, None, Some(&scratch)),
        sealed_account: by_member(&mut w, &clients_account, None, Some(&home)),
    };
    w.ok(
        w.member(),
        Command::ThreadRemove(OnThread { thread: scratch.clone() }.into()),
    );
    let dangling = w
        .store
        .find::<PrLink>(tied.dangling.as_str())
        .unwrap()
        .expect("the tie outlives its thread");
    assert_eq!(
        (dangling.project.as_ref(), dangling.thread.as_ref()),
        (None, Some(&scratch))
    );
    assert!(
        w.store.find::<Thread>(scratch.as_str()).unwrap().is_none(),
        "its thread is gone"
    );

    let cases: Vec<(&str, &ThreadId, &PrLinkId)> = vec![
        ("sealed → open project's item", &sealed, &tied.open_item),
        ("sealed → open project thread's", &sealed, &tied.open_thread),
        ("sealed → Home's", &sealed, &tied.home),
        ("sealed helper → Home's", &sealed_helper, &tied.home),
        ("open → sealed project's item", &worker, &tied.sealed_item),
        (
            "open → sealed project thread's",
            &worker,
            &tied.sealed_thread,
        ),
        ("Home → sealed helper's", &home, &tied.sealed_helper),
        ("Clients → Rival's", &sealed, &tied.rival),
        ("Rival → Clients'", &other_vault, &tied.sealed_thread),
        ("Rival → Clients' item", &other_vault, &tied.sealed_item),
        ("work → the owner's assistant's", &worker, &tied.assistant),
        ("Home → the owner's assistant's", &home, &tied.assistant),
        ("work → Dana's", &worker, &tied.dana),
        ("straddler → its own project's", &straddler, &tied.autumn),
        (
            "straddler → an open project's",
            &straddler,
            &tied.open_thread,
        ),
        (
            "straddler → its sealed root's",
            &straddler,
            &tied.sealed_thread,
        ),
        ("open → a tie whose thread is gone", &worker, &tied.dangling),
        ("Home → a tie whose thread is gone", &home, &tied.dangling),
        (
            "sealed → a tie whose thread is gone",
            &sealed,
            &tied.dangling,
        ),
        (
            "open → a tie read with the Clients account",
            &worker,
            &tied.sealed_account,
        ),
        (
            "Rival → a tie read with the Clients account",
            &other_vault,
            &tied.sealed_account,
        ),
    ];
    let ghost_link: PrLinkId = ghost(GHOST_PR_LINK);
    for (what, by, link) in cases {
        let before = w
            .store
            .find::<PrLink>(link.as_str())
            .unwrap()
            .expect("the tie is there");
        let refused = w.refused(World::agent(by), untie(link));
        let missing = w.refused(World::agent(by), untie(&ghost_link));
        read_alike(
            &refused,
            link.as_str(),
            &missing,
            GHOST_PR_LINK,
            RowKind::PrLink,
            what,
        );
        assert_eq!(
            w.store.find::<PrLink>(link.as_str()).unwrap(),
            Some(before),
            "{what}: the tie stays as it was"
        );
    }

    // Each side still unties its own.
    for (who, by, link) in [
        ("open worker", &worker, &tied.open_thread),
        ("open worker, its project's item", &worker, &tied.open_item),
        ("Home", &home, &tied.home),
        ("sealed thread", &sealed, &tied.sealed_thread),
        (
            "sealed thread, its project's item",
            &sealed,
            &tied.sealed_item,
        ),
        ("sealed helper", &sealed_helper, &tied.sealed_helper),
        ("Rival", &other_vault, &tied.rival),
        ("the owner's assistant", &assistant, &tied.assistant),
        ("Autumn's own worker", &autumn_worker, &tied.autumn),
    ] {
        w.ok(World::agent(by), untie(link));
        assert!(
            w.store.find::<PrLink>(link.as_str()).unwrap().is_none(),
            "{who} untied its own"
        );
    }
    // The member unties whatever is left, the dangling tie too.
    for link in [&tied.dangling, &tied.sealed_account, &tied.dana] {
        w.ok(w.member(), untie(link));
    }
    assert!(
        w.store.all::<PrLink>().unwrap().is_empty(),
        "every tie is gone"
    );
}

/// Same-side ties still work: an open thread ties to its project's item, to
/// another thread of its project, and to itself, and unties each; a sealed
/// thread ties to another thread of its compartment (another project of it
/// too), its project's item and a sealed helper outside projects, and
/// another sealed thread unties them; the member ties and unties across
/// compartments as before.
#[test]
fn same_side_ties_and_the_member_still_work() {
    let mut w = World::new();
    let Walls {
        client_a,
        client_b,
        rival,
        launch,
        open_account,
        clients_account,
        ..
    } = walls(&mut w);
    let worker = w.thread(Some(&launch), "Print run");
    let other_worker = w.thread(Some(&launch), "Proofs");
    let shelf = w.outcome(&launch, "Print");
    let open_item = w.file(w.member(), item_under(&shelf, "Print quotes")).0;
    for (what, cmd) in [
        (
            "its project's item",
            tie("acme/site", 1, Some(&open_account), Some(&open_item), None),
        ),
        (
            "another thread of its project",
            tie(
                "acme/site",
                2,
                Some(&open_account),
                None,
                Some(&other_worker),
            ),
        ),
        ("itself, implicitly", tie("acme/site", 3, None, None, None)),
        (
            "itself, by name",
            tie("acme/site", 4, Some(&open_account), None, Some(&worker)),
        ),
    ] {
        let link: PrLinkId = made(&w.ok(World::agent(&worker), cmd));
        w.ok(World::agent(&worker), untie(&link));
        assert!(
            w.store.find::<PrLink>(link.as_str()).unwrap().is_none(),
            "the worker tied and untied {what}"
        );
    }

    let sealed = w.thread(Some(&client_a), "Clause review");
    let sealed_two = w.thread(Some(&client_a), "Clause 10");
    let sealed_b = w.thread(Some(&client_b), "Client B intake");
    let sealed_helper = helper_of(&mut w, &sealed, None, "Clause notes");
    let vault = w.outcome(&client_a, "Contracts");
    let sealed_item = w.file(w.member(), item_under(&vault, "Clause 9")).0;
    for (what, cmd) in [
        (
            "another thread of its project",
            tie(
                "acme/vault",
                1,
                Some(&clients_account),
                None,
                Some(&sealed_two),
            ),
        ),
        (
            "a thread of another project in its compartment",
            tie(
                "acme/vault",
                2,
                Some(&clients_account),
                None,
                Some(&sealed_b),
            ),
        ),
        (
            "its project's item",
            tie(
                "acme/vault",
                3,
                Some(&clients_account),
                Some(&sealed_item),
                None,
            ),
        ),
        (
            "a sealed helper outside projects",
            tie(
                "acme/vault",
                4,
                Some(&clients_account),
                None,
                Some(&sealed_helper),
            ),
        ),
        ("itself, implicitly", tie("acme/vault", 5, None, None, None)),
    ] {
        let link: PrLinkId = made(&w.ok(World::agent(&sealed), cmd));
        w.ok(World::agent(&sealed_two), untie(&link));
        assert!(
            w.store.find::<PrLink>(link.as_str()).unwrap().is_none(),
            "the sealed thread tied {what}, the other untied it"
        );
    }

    // The member, across compartments.
    let other_vault = w.thread(Some(&rival), "Rival notes");
    for (thread, item) in [
        (Some(&other_vault), None),
        (Some(&worker), Some(&sealed_item)),
        (Some(&sealed), Some(&open_item)),
    ] {
        let link: PrLinkId = made(&w.ok(
            w.member(),
            tie("acme/any", 9, Some(&open_account), item, thread),
        ));
        w.ok(w.member(), untie(&link));
    }
    assert!(w.store.all::<PrLink>().unwrap().is_empty());
}

/// A tie keeps the project it was made in when its item moves across a
/// sealed wall, either way: the thread on the item's new side never sees
/// it, so it ties the same pull request to the item afresh (the kept tie is
/// never told back as "tied already") and cannot untie the kept one, which
/// reads word for word as a ghost tie and stays.
#[test]
fn a_tie_left_behind_by_an_item_moved_across_a_wall_is_never_told_back() {
    let mut w = World::new();
    let Walls {
        client_a,
        launch,
        open_account,
        clients_account,
        ..
    } = walls(&mut w);
    let worker = w.thread(Some(&launch), "Print run");
    let sealed = w.thread(Some(&client_a), "Clause review");
    let shelf = w.outcome(&launch, "Print");
    let vault = w.outcome(&client_a, "Contracts");
    let ghost_link: PrLinkId = ghost(GHOST_PR_LINK);
    let moved = |w: &mut World, item: &ItemId, to: &ProjectId| {
        w.ok(
            w.member(),
            Command::ItemMove(ItemMove {
                item: item.clone(),
                outcome: None,
                project: Some(to.clone()),
                rank: None,
            }),
        );
    };

    // Sealed → open: a Client A item, tied by the member, moved into Spring launch.
    let item = w.file(w.member(), item_under(&vault, "Clause 9")).0;
    let kept: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 5, Some(&open_account), Some(&item), None),
    ));
    moved(&mut w, &item, &launch);
    let kept_row = w.store.find::<PrLink>(kept.as_str()).unwrap().unwrap();
    assert_eq!(
        kept_row.project.as_ref(),
        Some(&client_a),
        "the tie keeps its project"
    );
    let own = w.ok(
        World::agent(&worker),
        tie("acme/site", 5, Some(&open_account), Some(&item), None),
    );
    assert!(
        matches!(own.output, Output::Created { .. }),
        "sealed → open: the kept tie is not told back: {:?}",
        own.output
    );
    let refused = w.refused(World::agent(&worker), untie(&kept));
    let missing = w.refused(World::agent(&worker), untie(&ghost_link));
    read_alike(
        &refused,
        kept.as_str(),
        &missing,
        GHOST_PR_LINK,
        RowKind::PrLink,
        "sealed → open: untie the kept tie",
    );
    assert_eq!(
        w.store.find::<PrLink>(kept.as_str()).unwrap(),
        Some(kept_row),
        "sealed → open: the kept tie stays"
    );

    // Open → sealed: a Spring launch item, tied by the member, moved into
    // Client A. Tied through an account kept for Spring launch and Client
    // A, which the Client A thread is told of, so only the tie's project
    // keeps it from that thread, never its account.
    let shared = git_account(&mut w, "client-a-and-launch", Some(in_projects(&[&client_a, &launch])));
    let item = w.file(w.member(), item_under(&shelf, "Print quotes")).0;
    let kept: PrLinkId = made(&w.ok(
        w.member(),
        tie("acme/site", 6, Some(&shared), Some(&item), None),
    ));
    moved(&mut w, &item, &client_a);
    let kept_row = w.store.find::<PrLink>(kept.as_str()).unwrap().unwrap();
    assert_eq!(
        kept_row.project.as_ref(),
        Some(&launch),
        "the tie keeps its project"
    );
    let own = w.ok(
        World::agent(&sealed),
        tie("acme/site", 6, Some(&clients_account), Some(&item), None),
    );
    assert!(
        matches!(own.output, Output::Created { .. }),
        "open → sealed: the kept tie is not told back: {:?}",
        own.output
    );
    let refused = w.refused(World::agent(&sealed), untie(&kept));
    let missing = w.refused(World::agent(&sealed), untie(&ghost_link));
    read_alike(
        &refused,
        kept.as_str(),
        &missing,
        GHOST_PR_LINK,
        RowKind::PrLink,
        "open → sealed: untie the kept tie",
    );
    assert_eq!(
        w.store.find::<PrLink>(kept.as_str()).unwrap(),
        Some(kept_row),
        "open → sealed: the kept tie stays"
    );
    assert_eq!(ties(&w), 4, "two kept ties and the two made afresh");
}

/// With no account named, the account the project links to the repository
/// is used only when it reaches the thread: one that also reaches a sealed
/// project the thread is outside is refused without its name or id said
/// back; one that is open but out of reach is refused as not reaching it.
/// Nothing is tied either way.
#[test]
fn pr_link_with_the_projects_account_uses_it_only_when_it_reaches() {
    let mut w = World::new();
    let Walls {
        client_a,
        launch,
        autumn,
        ..
    } = walls(&mut w);
    let shelf = w.outcome(&launch, "Print");
    let item = w.file(w.member(), item_under(&shelf, "Print quotes")).0;
    w.hive(&autumn);
    let autumn_worker = w.thread(Some(&autumn), "Harvest");
    let link_repo = |w: &mut World, account: &GitAccountId| {
        w.ok(
            w.member(),
            Command::ProjectSetRepos(ProjectSetRepos {
                project: launch.clone(),
                repos: vec![RepoLink {
                    repo: "acme/site".into(),
                    git_account: Some(account.clone()),
                    profile: None,
                    no_ai_attribution: false,
                }],
            }),
        );
    };

    // (a) It also reaches a sealed project: never named back.
    let with_clients = git_account(
        &mut w,
        "launch-and-clients",
        Some(in_projects(&[&launch, &client_a])),
    );
    link_repo(&mut w, &with_clients);
    let refused = w.refused(
        World::agent(&autumn_worker),
        tie("acme/site", 7, None, Some(&item), None),
    );
    let said = format!("{refused} | {refused:?}");
    assert!(
        matches!(refused, Rejected::Invalid { .. }),
        "sealed-reaching account: {refused:?}"
    );
    assert!(
        !said.contains(with_clients.as_str()) && !said.contains("launch-and-clients"),
        "the account is never named back: {said}"
    );
    assert_eq!(ties(&w), 0, "nothing tied with it");

    // (b) Open, but out of the thread's reach: refused as such.
    let launch_only = git_account(&mut w, "launch-team", Some(in_projects(&[&launch])));
    link_repo(&mut w, &launch_only);
    let refused = w.refused(
        World::agent(&autumn_worker),
        tie("acme/site", 7, None, Some(&item), None),
    );
    assert!(
        matches!(refused, Rejected::Invalid { .. })
            && refused.to_string().contains("does not reach this thread"),
        "open account out of reach: {refused:?}"
    );
    assert_eq!(ties(&w), 0, "nothing tied with it");
}
