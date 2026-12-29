//! Git accounts on any forge, the repositories a project's work is in, and
//! the pull requests tied to items and threads.
//!
//! An account signs in with a CLI already signed in on a node (its own
//! login; the record never sees a token) or through pill.dev, naming the
//! secret kept for it. A pull request keeps its checks, with their failing
//! lines, and its reviews, as the hub last read them.
//!
//! Run with `cargo test -p pill-record --test integrations git::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::RecordStore;
use proptest::prelude::*;

fn node(w: &mut World, name: &str, n: u8) -> NodeId {
    made(&w.ok(
        w.member(),
        Command::NodePair(NodePair {
            id: None,
            name: name.into(),
            public_key: format!("sha256:{}", format!("{n:02x}").repeat(32)),
        }),
    ))
}

fn account(
    forge: Forge,
    host: &str,
    base_url: Option<&str>,
    login: &str,
    sign_in: GitSignIn,
) -> Command {
    Command::GitAccountAdd(GitAccountAdd {
        id: None,
        forge,
        host: host.into(),
        base_url: base_url.map(str::to_owned),
        login: login.into(),
        sign_in,
        token: None,
    })
}

fn cli(node: &NodeId) -> GitSignIn {
    GitSignIn::Cli {
        node: node.clone(),
        program: String::new(),
    }
}

fn app(secret: &str) -> GitSignIn {
    GitSignIn::App {
        secret_ref: secret.into(),
        how: GitAuth::Token,
    }
}

fn git(w: &World, id: &GitAccountId) -> GitAccount {
    w.store.find::<GitAccount>(id.as_str()).unwrap().unwrap()
}

fn pr(w: &World, id: &PrLinkId) -> PrLink {
    w.store.find::<PrLink>(id.as_str()).unwrap().unwrap()
}

fn link(repo: &str, number: u64, item: Option<&ItemId>) -> Command {
    Command::PrLink(PrLinkAdd {
        id: None,
        repo: repo.into(),
        number,
        url: String::new(),
        git_account: None,
        item: item.cloned(),
        thread: None,
    })
}

/// GitHub through the studio's `gh`, a self-hosted GitLab through its
/// `glab`, Forgejo and another forge signed in through pill.dev: each with
/// its host, its login and how it signs in, and none holding a token.
#[test]
fn a_git_account_is_on_any_forge_and_signs_in_by_cli_or_app() {
    let mut w = World::new();
    let studio = node(&mut w, "The studio machine", 1);
    let hub: GitAccountId = made(&w.ok(
        w.member(),
        account(Forge::Github, "", None, "octo-team", cli(&studio)),
    ));
    let row = git(&w, &hub);
    assert_eq!(
        (row.host.as_str(), row.state),
        ("github.com", GitAccountState::Unchecked)
    );
    assert_eq!(
        row.sign_in,
        GitSignIn::Cli {
            node: studio.clone(),
            program: "gh".into()
        }
    );
    let lab: GitAccountId = made(&w.ok(
        w.member(),
        account(
            Forge::Gitlab,
            "Git.Example.com",
            None,
            "builds",
            cli(&studio),
        ),
    ));
    assert_eq!(git(&w, &lab).host, "git.example.com");
    let forgejo: GitAccountId = made(&w.ok(
        w.member(),
        account(
            Forge::Forgejo,
            "codeberg.org",
            None,
            "pill",
            app("git/codeberg"),
        ),
    ));
    assert_eq!(git(&w, &forgejo).sign_in, app("git/codeberg"));
    let other: GitAccountId = made(&w.ok(
        w.member(),
        account(
            Forge::Other,
            "",
            Some("https://forge.example.net/git/"),
            "pill",
            app("git/forge"),
        ),
    ));
    let row = git(&w, &other);
    assert_eq!(
        (row.host.as_str(), row.base_url.as_deref()),
        ("forge.example.net", Some("https://forge.example.net/git"))
    );

    for (bad, why) in [
        (
            account(Forge::Forgejo, "", None, "pill", app("x")),
            "names its host",
        ),
        (
            account(Forge::Other, "", None, "pill", app("x")),
            "base_url",
        ),
        (
            account(
                Forge::Other,
                "",
                Some("http://forge.example.net"),
                "pill",
                app("x"),
            ),
            "https",
        ),
        (account(Forge::Github, "", None, " ", app("x")), "login"),
        (
            account(
                Forge::Gitlab,
                "git.example.com",
                Some("https://attacker.example"),
                "pill3",
                app("x"),
            ),
            "not the address's",
        ),
        (
            account(Forge::Github, "", None, "someone", app(" ")),
            "secret",
        ),
        (
            account(
                Forge::Other,
                "",
                Some("https://forge.example.net"),
                "pill2",
                cli(&studio),
            ),
            "program",
        ),
    ] {
        let refused = w.refused(w.member(), bad);
        assert!(matches!(refused, Rejected::Invalid { .. }), "{refused}");
        assert!(refused.to_string().contains(why), "{refused} lacks {why}");
    }
    assert!(matches!(
        w.refused(
            w.member(),
            account(Forge::Github, "github.com", None, "Octo-Team", app("x"))
        ),
        Rejected::Conflict { .. }
    ));
    // A revoked node signs nothing in.
    let old = node(&mut w, "An old laptop", 2);
    w.ok(
        w.member(),
        Command::NodeRevoke(OnNode { node: old.clone() }),
    );
    assert!(matches!(
        w.refused(
            w.member(),
            account(Forge::Github, "", None, "late", cli(&old))
        ),
        Rejected::Conflict { .. }
    ));

    // Changed, it is checked again; the hub says how it was found.
    w.hub(Command::HubGitAccountChecked(GitAccountChecked {
        git_account: hub.clone(),
        state: GitAccountState::Ok,
        reason: None,
    }))
    .unwrap();
    assert_eq!(git(&w, &hub).state, GitAccountState::Ok);
    w.ok(
        w.member(),
        Command::GitAccountUpdate(GitAccountUpdate {
            git_account: hub.clone(),
            login: None,
            sign_in: Some(app("git/github")),
            token: None,
        }),
    );
    let row = git(&w, &hub);
    assert_eq!(
        (row.sign_in.clone(), row.state),
        (app("git/github"), GitAccountState::Unchecked)
    );
    // In core, for every device.
    assert!(SyncCollection::Core.kinds().contains(&RowKind::GitAccount));
}

/// A thread that adds an app sign-in naming no secret is asked as any
/// setting, and the member is asked for the secret, kept under the
/// account's name.
#[test]
fn a_thread_adds_a_git_account_and_the_member_gives_the_secret() {
    let mut w = World::new();
    let setup = w.thread(None, "Setting up");
    let asked = w.ok(
        World::agent(&setup),
        account(Forge::Github, "", None, "octo-team", app("")),
    );
    let Output::Raised { ask } = asked.output else {
        panic!("{:?}", asked.output)
    };
    let kinds: Vec<_> = ask.parts.iter().map(|p| p.spec.kind()).collect();
    assert_eq!(kinds, [PartKind::Change, PartKind::Private]);
    match &ask.parts[0].spec {
        PartSpec::Change {
            of: Some(ChangeOf::Setting { command }),
            ..
        } => match &**command {
            Command::GitAccountAdd(add) => {
                assert_eq!(add.sign_in, app("git:octo-team@github.com"))
            }
            other => panic!("{other:?}"),
        },
        other => panic!("{other:?}"),
    }
    assert!(w.store.all::<GitAccount>().unwrap().is_empty());
}

/// A project lists its repositories with their accounts; a pull request
/// tied to an item takes the project's account for the repository, and
/// keeps its checks and reviews as the forge has them. An account a
/// repository or an open pull request uses is not removed.
#[test]
fn a_pull_request_keeps_its_checks_and_reviews_with_its_item() {
    let mut w = World::new();
    let studio = node(&mut w, "The studio machine", 1);
    let github: GitAccountId = made(&w.ok(
        w.member(),
        account(Forge::Github, "", None, "octo-team", cli(&studio)),
    ));
    let lab: GitAccountId = made(&w.ok(
        w.member(),
        account(Forge::Gitlab, "", None, "builds", app("git/lab")),
    ));
    let launch = w.project("Spring launch");
    let set = |repos: Vec<(&str, &GitAccountId)>| {
        Command::ProjectSetRepos(ProjectSetRepos {
            project: launch.clone(),
            repos: repos
                .into_iter()
                .map(|(repo, account)| RepoLink {
                    repo: repo.into(),
                    git_account: Some(account.clone()),
                    profile: None,
                    no_ai_attribution: false,
                })
                .collect(),
        })
    };
    w.ok(
        w.member(),
        set(vec![("acme/site", &github), ("acme/infra", &lab)]),
    );
    for bad in [
        set(vec![("acme/site", &github), ("ACME/site", &lab)]),
        set(vec![("not a repo", &github)]),
    ] {
        assert!(matches!(
            w.refused(w.member(), bad),
            Rejected::Invalid { .. }
        ));
    }
    let outcome = w.outcome(&launch, "The launch page");
    let (item, _) = w.file(w.member(), item_under(&outcome, "Ship the page"));
    let worker = w.thread(Some(&launch), "The page");

    let tied: PrLinkId = made(&w.ok(World::agent(&worker), link("acme/site", 42, Some(&item))));
    let row = pr(&w, &tied);
    assert_eq!(
        (row.git_account.clone(), row.project.clone(), row.state),
        (github.clone(), Some(launch.clone()), PrState::Open)
    );
    assert!(matches!(
        w.ok(World::agent(&worker), link("acme/site", 42, Some(&item)))
            .output,
        Output::Skipped { .. }
    ));
    // Tied to the thread that sends it, with the project's other account.
    let own: PrLinkId = made(&w.ok(World::agent(&worker), link("acme/infra", 7, None)));
    assert_eq!(
        (pr(&w, &own).thread, pr(&w, &own).git_account),
        (Some(worker.clone()), lab.clone())
    );
    assert!(matches!(
        w.refused(w.member(), link("acme/site", 0, Some(&item))),
        Rejected::Invalid { .. }
    ));
    assert!(matches!(
        w.refused(w.member(), link("acme/site", 3, None)),
        Rejected::Invalid { .. }
    ));

    let failing = PrCheck {
        name: "unit tests".into(),
        state: CheckState::Failed,
        url: Some("https://ci.example/1".into()),
        lines: vec![LineNote {
            path: "src/page.rs".into(),
            line: 12,
            end_line: None,
            text: "expected 3, got 4".into(),
        }],
    };
    let checked = w
        .hub(Command::HubPrChecked(PrChecked {
            pr_link: tied.clone(),
            state: PrState::Open,
            title: Some("Ship the launch page".into()),
            url: Some("https://github.com/acme/site/pull/42".into()),
            branch: Some("launch-page".into()),
            fork: Some(false),
            checks: vec![failing.clone()],
            reviews: vec![PrReview {
                by: "reviewer".into(),
                verdict: Some(ReviewVerdict::ChangesRequested),
                text: "Rename this".into(),
                on: Some(LineNote {
                    path: "src/page.rs".into(),
                    line: 3,
                    end_line: Some(4),
                    text: String::new(),
                }),
                at: None,
            }],
        }))
        .unwrap();
    let line = events_of(&checked.events, EventKind::PrChecked)[0];
    assert_eq!(line.detail["failing"], serde_json::json!(["unit tests"]));
    assert_eq!(
        line.detail["newly_failing"],
        serde_json::json!(["unit tests"])
    );
    let row = pr(&w, &tied);
    assert_eq!(row.checks, std::slice::from_ref(&failing));
    assert_eq!(row.reviews.len(), 1);
    assert_eq!(row.branch.as_deref(), Some("launch-page"));
    assert_eq!(row.fork, Some(false), "the forge said its head is in acme/site itself");
    assert!(row.checked_at.is_some());
    // A note on line zero, or ending before it starts, is not a note.
    let mut bad = failing.clone();
    bad.lines[0].line = 0;
    assert!(w
        .hub(Command::HubPrChecked(PrChecked {
            pr_link: tied.clone(),
            state: PrState::Open,
            title: None,
            url: None,
            branch: None,
            fork: None,
            checks: vec![bad],
            reviews: Vec::new(),
        }))
        .is_err());

    // In use, the account stays.
    assert!(matches!(
        w.refused(
            w.member(),
            Command::GitAccountRemove(OnGitAccount {
                git_account: github.clone()
            })
        ),
        Rejected::Conflict { .. }
    ));
    w.ok(w.member(), set(vec![("acme/infra", &lab)]));
    assert!(matches!(
        w.refused(
            w.member(),
            Command::GitAccountRemove(OnGitAccount {
                git_account: github.clone()
            })
        ),
        Rejected::Conflict { .. }
    ));
    w.hub(Command::HubPrChecked(PrChecked {
        pr_link: tied.clone(),
        state: PrState::Merged,
        title: None,
        url: None,
        branch: None,
        fork: None,
        checks: Vec::new(),
        reviews: Vec::new(),
    }))
    .unwrap();
    let merged = pr(&w, &tied);
    assert_eq!(
        (merged.state, merged.branch.as_deref(), merged.fork),
        (PrState::Merged, Some("launch-page"), Some(false)),
        "a reading that does not say keeps the head and its repository"
    );
    w.ok(
        w.member(),
        Command::GitAccountRemove(OnGitAccount {
            git_account: github.clone(),
        }),
    );
    assert!(w
        .store
        .find::<GitAccount>(github.as_str())
        .unwrap()
        .is_none());
    w.ok(
        World::agent(&worker),
        Command::PrUnlink(OnPrLink {
            pr_link: own.clone(),
        }),
    );
    assert!(w.store.find::<PrLink>(own.as_str()).unwrap().is_none());
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 32, ..ProptestConfig::default() })]

    /// Whatever the forge reports, in whatever order, the pull request
    /// holds the last report, and a device holds it while it is open or its
    /// item is owed.
    #[test]
    fn a_pull_request_holds_the_last_report(
        reports in prop::collection::vec((0u8..4, 0u8..3), 1..8),
        item_closed in any::<bool>(),
    ) {
        let mut w = World::new();
        let studio = node(&mut w, "The studio machine", 1);
        let _github: GitAccountId = made(&w.ok(w.member(), account(Forge::Github, "", None, "octo-team", cli(&studio))));
        let launch = w.project("Spring launch");
        let outcome = w.outcome(&launch, "The launch page");
        let (item, _) = w.file(w.member(), item_under(&outcome, "Ship the page"));
        let tied: PrLinkId = made(&w.ok(w.member(), link("acme/site", 42, Some(&item))));
        let mut last = None;
        for (state, failing) in &reports {
            let state = [PrState::Open, PrState::Draft, PrState::Merged, PrState::Closed][*state as usize];
            let checks: Vec<PrCheck> = (0..*failing).map(|n| PrCheck {
                name: format!("check {n}"), state: CheckState::Failed, url: None, lines: Vec::new(),
            }).collect();
            w.hub(Command::HubPrChecked(PrChecked {
                pr_link: tied.clone(), state, title: None, url: None, branch: None, fork: None,
                checks: checks.clone(), reviews: Vec::new(),
            })).unwrap();
            last = Some((state, checks));
        }
        if item_closed {
            w.close(&item, "Shipped");
        }
        let (state, checks) = last.unwrap();
        let row = pr(&w, &tied);
        prop_assert_eq!(row.state, state);
        prop_assert_eq!(row.checks, checks);
        let held = w.store.changes_since(SyncCollection::Open, Revision::ZERO).unwrap().into_iter().any(|change| {
            matches!(change, Change::Put { row: AnyRow::PrLink(p) } if p.id == tied)
        });
        prop_assert_eq!(held, state.open() || !item_closed);
    }
}

/// What a repository, a forge's address and a host may be, each rule by
/// itself.
#[test]
fn repositories_addresses_and_hosts_are_checked() {
    let mut w = World::new();
    let studio = node(&mut w, "The studio", 1);
    let github = made::<GitAccountId>(&w.ok(
        w.member(),
        account(Forge::Github, "", None, "dana", cli(&studio)),
    ));
    let added = w.ok(
        w.member(),
        account(Forge::Gitlab, "", None, "dana", app("gitlab-dana")),
    );
    let said = events_of(&added.events, EventKind::GitAccountAdded);
    assert_eq!(said[0].detail["sign_in"], "app");
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The launch");
    let (item, _) = w.file(w.member(), item_under(&outcome, "Ship the page"));
    let tie = |w: &mut World, repo: &str| {
        let mut command = link(repo, 1, Some(&item));
        if let Command::PrLink(l) = &mut command {
            l.git_account = Some(github.clone());
        }
        w.send(w.member(), command)
    };
    for good in [
        "acme/site",
        "https://github.com/acme/site",
        "ssh://git@github.com/acme/site",
        "git@github.com:site",
    ] {
        assert!(tie(&mut w, good).is_ok(), "{good}");
    }
    for bad in ["site", "acme/ site", "git@github.com", "https://a b/c", ""] {
        assert!(
            matches!(tie(&mut w, bad), Err(Rejected::Invalid { .. })),
            "{bad}"
        );
    }
    for (forge, host, url) in [
        (Forge::Other, "", "https:///acme"),
        (Forge::Other, "", "https://forge example/acme"),
        (Forge::Forgejo, "git example.com", ""),
        (Forge::Forgejo, "git.example.com/acme", ""),
    ] {
        let url = (!url.is_empty()).then_some(url);
        assert!(
            matches!(
                w.refused(w.member(), account(forge, host, url, "lee", app("lee"))),
                Rejected::Invalid { .. }
            ),
            "{host} {url:?}"
        );
    }
    // The same state with other words is news; the same again is not.
    let check = |state: GitAccountState, reason: &str| {
        Command::HubGitAccountChecked(GitAccountChecked {
            git_account: github.clone(),
            state,
            reason: Some(reason.into()),
        })
    };
    w.hub(check(GitAccountState::Failing, "gh is signed out"))
        .unwrap();
    let again = w
        .hub(check(GitAccountState::Failing, "gh is not installed"))
        .unwrap();
    assert_eq!(again.output, Output::Done);
    assert_eq!(
        git(&w, &github).reason.as_deref(),
        Some("gh is not installed")
    );
    let same = w
        .hub(check(GitAccountState::Failing, "gh is not installed"))
        .unwrap();
    assert!(matches!(same.output, Output::Skipped { .. }));
}

/// A login, key or password written into a repository's or a forge's
/// address is refused wherever its `@` is: past an unencoded `/` in it
/// (`https://u:pa/ss@host/x`), beside a quote, or before the scheme
/// (`ghp_KEY@https://…`). The refusal never says it, and the project's
/// repositories, and the change that lists them, never hold it. An SSH
/// address's plain user name (`git@host:…`, `ssh://git@host/…`) is kept.
#[test]
fn a_key_in_a_repositorys_or_a_forges_address_is_refused_wherever_its_at_is() {
    let mut w = World::new();
    let studio = node(&mut w, "The studio", 1);
    let github = made::<GitAccountId>(&w.ok(
        w.member(),
        account(Forge::Github, "", None, "dana", cli(&studio)),
    ));
    let launch = w.project("Spring launch");
    let set = |repo: &str| {
        Command::ProjectSetRepos(ProjectSetRepos {
            project: launch.clone(),
            repos: vec![RepoLink {
                repo: repo.into(),
                git_account: Some(github.clone()),
                profile: None,
                no_ai_attribution: false,
            }],
        })
    };
    for good in [
        "acme/site",
        "https://github.com/acme/site",
        "https://ghe.corp:8443/acme/site.git",
        "ssh://git@github.com/acme/site",
        "git+ssh://git@github.com/acme/site",
        "git@github.com:acme/site.git",
        // Another service user's, in either form.
        "gitea@forge.corp:acme/site",
        "forgejo@forge.corp:acme/site.git",
        "org-1234@github.com:acme/site.git",
        "ssh://gitea@forge.corp/acme/site",
        "git@[::1]:acme/site.git",
        "ssh-user@ssh.dev.azure.com:v3/org/proj/repo",
        "ssh://org-1234@github.com/acme/site",
        // The longest user name, 32 characters.
        "abcdefghijklmnopqrstuvwxyz-build@forge.corp:acme/site",
    ] {
        assert!(w.send(w.member(), set(good)).is_ok(), "{good}");
    }
    for bad in [
        "https://x-access-token:ghp_LE/AK@github.com/acme/site",
        "https://u:pa/ss/word@github.com/acme/site",
        "https://u:it's_SECRET@github.com/acme/site",
        "https://u:k\"SECRET@github.com/acme/site",
        "https://u:k`SECRET@github.com/acme/site",
        "https://u:pa?SECRET@github.com/acme/site",
        "https://u:pa://SECRET@github.com/acme/site",
        "https://x-access-token@github.com/acme/site",
        "ghp_SECRET@https://github.com/acme/site",
        "x:ghp_SECRET@https://github.com/acme/site",
        "x-access-token:ghp_SECRET@github.com/acme/site",
        "ssh://git:SECRET@github.com/acme/site",
        "ssh://git%3ASECRET@github.com/acme/site",
        "ssh://git:pa/SECRET@github.com/acme/site",
        "ssh://git@ghp_SECRET@github.com/acme/site",
        "git@ghp_SECRET@github.com:acme/site",
        "https://github.com/acme/site@SECRET",
        "https://u:SECRET@a b/c",
        // No `:` before the `@`: refused, and not said.
        "ghp_SECRET@github.com",
        "ghp_SECRET@github.com/acme/site",
        "ghp_SECRET@github.com/acme/my site",
        "ghp_SECRET@github.com/acme:site",
        "ghp_SECRET@:acme/site",
        // A whole token as an SSH address's user.
        "ssh://ghp_SECRETa1b2c3d4e5f6g7h8i9j0k1l2m3n4@github.com/acme/site",
        "git+ssh://ghp_SECRETa1b2c3d4e5f6g7h8i9j0k1l2m3n4@github.com/acme/site",
        "ghp_SECRETa1b2c3d4e5f6g7h8i9j0k1l2m3n4@github.com:acme/site",
        "ghp_SECRETa1b2c3d4e5f6g7h8i9j0k1l2m3n4@github.com:site",
        "ssh://glpat-SECRETa1b2c3d4e5f6@gitlab.com/acme/site",
        "glpat-SECRETa1b2c3d4e5f6@gitlab.com:acme/site.git",
        // One of 40 hex (Gitea, Forgejo), known by its length alone.
        "ssh://5ec2e7a1b2c3d4e5f60718293a4b5c6d7e8f9012@forge.corp/acme/site",
        "5ec2e7a1b2c3d4e5f60718293a4b5c6d7e8f9012@forge.corp:acme/site",
        "ssh://ATBBSECRETa1b2c3d4e5f6g7h8i9j0k1l2m3@bitbucket.org/acme/site",
        "ATBBSECRETa1b2c3d4e5f6g7h8i9j0k1l2m3@bitbucket.org:acme/site",
        // One character past the longest user name.
        "ssh://SECRETabcdefghijklmnopqrstuvw-bot@forge.corp/acme/site",
        "SECRETabcdefghijklmnopqrstuvw-bot@forge.corp:acme/site",
        "ssh://gldt-SECRETa1b2c3d4e5f6@gitlab.com/acme/site",
        "gldt-SECRETa1b2c3d4e5f6@gitlab.com:acme/site",
        // Dashes that leave no long part.
        "ssh://glpat-SECRET_a1-B2c3_D4-e5@gitlab.com/acme/site",
        "glpat-SECRET_a1-B2c3_D4-e5@gitlab.com:acme/site",
        "gldt-SECRET_a1-B2c3_D4-e5@gitlab.com:acme/site",
        // An option of `ssh`'s, not a user.
        "ssh://-oSECRET@forge.corp/acme/site",
        "-oSECRET@forge.corp:acme/site",
        // A key in a query or a fragment, with an `@` or none.
        "https://github.com/acme/site?access_token=SECRET",
        "https://github.com/acme/site.git?private_token=SECRET&ref=main",
        "https://github.com/acme/site#access_token=SECRET",
        "https://github.com/acme/site?access_token=SECRET word",
        "https://github.com?access_token=SECRET",
        "acme/site?access_token=SECRET",
        "site?access_token=SECRET",
        "ssh://git@github.com/acme/site?access_token=SECRET",
        "git@github.com:acme/site?access_token=SECRET",
        "git@github.com:acme/site#SECRET",
        // A key given in a repository's place, with nothing around it.
        "ghp_SECRET",
        "ghp_SECRETa1b2c3d4e5f6g7h8i9j0k1l2m3n4",
        "gldt-SECRET_a1-B2c3_D4-e5",
        "SECRET",
        "/SECRET",
        "SECRET word",
        "https:SECRET",
    ] {
        match w.refused(w.member(), set(bad)) {
            Rejected::Invalid { reason } => {
                for said in ["SECRET", "ghp_", "glpat-", "gldt-", "ATBB", "5ec2e7a1", "access_token=", "LE/AK", "pa/ss", "x-access-token"] {
                    assert!(!reason.contains(said), "{bad}: {reason}");
                }
            }
            other => panic!("{bad}: {other:?}"),
        }
    }
    // Only the clean lists were kept, and only they were said.
    let kept = w.store.changes_since(SyncCollection::Open, Revision::ZERO).unwrap();
    let said = format!("{kept:?}");
    assert!(!said.contains("SECRET") && !said.contains("ghp_LE") && !said.contains("5ec2e7a1"), "a refused repository was kept");

    for url in [
        "https://u:pa/ss@ghe.corp",
        "https://u:pa/ss@ghe.corp/git",
        "https://ghe.corp/git@SECRET",
        "https://SECRET@ghe.corp",
    ] {
        match w.refused(w.member(), account(Forge::Other, "", Some(url), "lee", app("lee"))) {
            Rejected::Invalid { reason } => assert!(!reason.contains("SECRET") && !reason.contains("pa/ss"), "{url}: {reason}"),
            other => panic!("{url}: {other:?}"),
        }
    }
    assert!(w.send(w.member(), account(Forge::Other, "", Some("https://ghe.corp/git"), "lee", app("lee"))).is_ok());
}

/// A thread's proposal of a project's repositories is checked before it is
/// asked, alone or in a bundle: an address with a key in it is refused, not
/// said, and never kept in an ask for the member's yes to refuse.
#[test]
fn a_key_in_a_proposed_repositorys_address_is_refused_before_it_is_asked() {
    let mut w = World::new();
    let studio = node(&mut w, "The studio", 1);
    let github = made::<GitAccountId>(&w.ok(w.member(), account(Forge::Github, "", None, "dana", cli(&studio))));
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let home = w.thread(None, "Setting up");
    let link = |repo: &str| RepoLink { repo: repo.into(), git_account: Some(github.clone()), profile: None, no_ai_attribution: false };
    let set = |repos: Vec<RepoLink>| Command::ProjectSetRepos(ProjectSetRepos { project: launch.clone(), repos });
    let bundle = |repos: Vec<RepoLink>| -> Command {
        serde_json::from_value(serde_json::json!({
            "name": "settings.propose",
            "args": {
                "title": "Set up the launch",
                "context": "The member asked to set up the spring launch, so these changes add its repository and a slower check-in.",
                "together": true,
                "changes": [
                    { "change": { "name": "project.set_hive_heartbeat", "args": { "project": launch, "minutes": 30 } }, "why": "It moves slowly" },
                    { "change": set(repos), "why": "Its work is there" },
                ],
            },
        }))
        .unwrap()
    };
    for bad in [
        "https://x-access-token:ghp_SECRET@github.com/acme/site",
        "ghp_SECRET@https://github.com/acme/site",
        "ssh://5ec2e7a1b2c3d4e5f60718293a4b5c6d7e8f9012@forge.corp/acme/site",
        "glpat-SECRET_a1-B2c3_D4-e5@gitlab.com:acme/site",
        "gldt-SECRET_a1-B2c3_D4-e5@gitlab.com:acme/site",
        "https://github.com/acme/site?access_token=SECRET",
        "https://github.com/acme/site#SECRET",
    ] {
        for (by, sent) in [
            (&home, set(vec![link(bad)])),
            (&hive, set(vec![link("acme/api"), link(bad)])),
            (&hive, bundle(vec![link(bad)])),
        ] {
            let name = sent.name();
            match w.refused(World::agent(by), sent) {
                Rejected::Invalid { reason } => {
                    for said in ["SECRET", "ghp_", "glpat-", "gldt-", "5ec2e7a1", "access_token="] {
                        assert!(!reason.contains(said), "{name} {bad}: {reason}");
                    }
                }
                other => panic!("{name} {bad}: {other:?}"),
            }
        }
    }
    // What his yes would refuse as written: one reached by nothing, or twice.
    let unreached = RepoLink { git_account: None, ..link("acme/site") };
    for repos in [vec![unreached], vec![link("acme/site"), link("Acme/Site")]] {
        assert!(matches!(w.refused(World::agent(&home), set(repos)), Rejected::Invalid { .. }));
    }
    assert!(w.store.all::<Ask>().unwrap().is_empty(), "a refused proposal was asked");
    let kept = format!("{:?}", w.store.changes_since(SyncCollection::Open, Revision::ZERO).unwrap());
    assert!(!kept.contains("SECRET") && !kept.contains("5ec2e7a1"), "a refused proposal was kept");

    // A clean one is asked as before, alone and in a bundle.
    assert!(matches!(w.ok(World::agent(&home), set(vec![link("acme/site")])).output, Output::Raised { .. }));
    assert!(matches!(w.ok(World::agent(&hive), bundle(vec![link("git@github.com:acme/site.git")])).output, Output::Raised { .. }));
    assert_eq!(w.store.all::<Ask>().unwrap().len(), 2);
}

/// Which of several repositories was refused is told by its place, as its
/// address never is; one alone needs none. A pull request's is not said
/// either.
#[test]
fn a_refused_repository_is_told_by_its_place_and_never_said() {
    let mut w = World::new();
    let studio = node(&mut w, "The studio", 1);
    let github = made::<GitAccountId>(&w.ok(w.member(), account(Forge::Github, "", None, "dana", cli(&studio))));
    let launch = w.project("Spring launch");
    let home = w.thread(None, "Setting up");
    let set = |repos: &[&str]| {
        let repos = repos.iter().map(|repo| RepoLink { repo: (*repo).into(), git_account: Some(github.clone()), profile: None, no_ai_attribution: false }).collect();
        Command::ProjectSetRepos(ProjectSetRepos { project: launch.clone(), repos })
    };
    let tie = Command::PrLink(PrLinkAdd {
        id: None,
        repo: "ghp_SECRET".into(),
        number: 42,
        url: "https://github.com/acme/site/pull/42".into(),
        git_account: Some(github.clone()),
        item: None,
        thread: Some(home.clone()),
    });
    let plain = "that is not a repository: give `owner/name`, or its address";
    let signed_in = "a repository's address carries no login, key or password: its Git account signs in";
    for (by, sent, said) in [
        (w.member(), set(&["ghp_SECRET"]), plain.to_owned()),
        (w.member(), set(&["acme/site", "ghp_SECRET", "acme/api"]), format!("repository 2 of 3: {plain}")),
        (World::agent(&home), set(&["acme/site", "ghp_SECRET"]), format!("repository 2 of 2: {plain}")),
        (w.member(), set(&["https://u:SECRET@github.com/acme/site", "acme/api"]), format!("repository 1 of 2: {signed_in}")),
        (w.member(), tie, plain.to_owned()),
    ] {
        match w.refused(by, sent) {
            Rejected::Invalid { reason } => assert_eq!(reason, said),
            other => panic!("{said}: {other:?}"),
        }
    }
}

/// A key where a repository's name goes reads as one (`owner/ghp_KEY`): it
/// is not said back where nothing reaches it or it is listed twice, set or
/// proposed, nor where an item names what its project has not.
#[test]
fn a_key_that_reads_as_a_repository_is_never_said_back() {
    let mut w = World::new();
    let studio = node(&mut w, "The studio", 1);
    let github = made::<GitAccountId>(&w.ok(w.member(), account(Forge::Github, "", None, "dana", cli(&studio))));
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The launch");
    let home = w.thread(None, "Setting up");
    let reached = |repo: &str| RepoLink { repo: repo.into(), git_account: Some(github.clone()), profile: None, no_ai_attribution: false };
    let unreached = |repo: &str| RepoLink { git_account: None, ..reached(repo) };
    let set = |repos: Vec<RepoLink>| Command::ProjectSetRepos(ProjectSetRepos { project: launch.clone(), repos });
    let no_way = "names no forge profile (`profile`) or Git account (`git_account`) to reach it";
    let keys = ["ghp_SECRETa1b2c3d4e5f6a7b8", "glpat-SECRET_a1-B2c3_D4-e5", "gldt-SECRET_a1-B2c3_D4-e5", "5ec2e7a1b2c3d4e5f60718293a4b5c6d7e8f9012"];
    for key in keys {
        let bad = format!("owner/{key}");
        for (repos, said) in [
            (vec![unreached(&bad)], format!("the repository {no_way}")),
            (vec![reached("acme/site"), unreached(&bad)], format!("repository 2 of 2 {no_way}")),
            (vec![reached(&bad), reached("acme/site"), reached(&bad.to_uppercase())], "repository 3 of 3 is listed twice: it is repository 1 too".to_owned()),
        ] {
            for by in [w.member(), World::agent(&home)] {
                match w.refused(by, set(repos.clone())) {
                    Rejected::Invalid { reason } => assert_eq!(reason, said),
                    other => panic!("{bad}: {other:?}"),
                }
            }
        }
    }
    assert!(w.store.all::<Ask>().unwrap().is_empty(), "a refused proposal was asked");

    // An item's repository is one of its project's, whatever it is given.
    w.ok(w.member(), set(vec![reached("acme/site")]));
    for bad in keys.iter().flat_map(|key| [(*key).to_owned(), format!("owner/{key}"), format!("https://u:{key}@github.com/acme/site")]) {
        let sent = Command::ItemFile(ItemFile { repo: Some(bad.clone()), ..item_under(&outcome, "Ship the page") });
        match w.refused(w.member(), sent) {
            Rejected::Invalid { reason } => assert_eq!(reason, "`repo` is not one of Spring launch's repositories; configured: acme/site"),
            other => panic!("{bad}: {other:?}"),
        }
    }
    let kept = format!("{:?}", w.store.changes_since(SyncCollection::Open, Revision::ZERO).unwrap());
    assert!(!kept.contains("SECRET") && !kept.contains("5ec2e7a1"), "a refused repository was kept");
    let (item, _) = w.file(w.member(), ItemFile { repo: Some("ACME/site".into()), ..item_under(&outcome, "Ship the page") });
    assert_eq!(w.item(&item).repo.as_deref(), Some("ACME/site"));
}

/// Hill-Climb 8C: an item refused for a repository its project has not is
/// told those it has (at most eight, the rest counted) or that it has none,
/// so the next call names one. A thread across a sealed wall is told
/// neither the project nor its repositories.
#[test]
fn an_unknown_repository_is_answered_with_those_the_project_has() {
    let mut w = World::new();
    let studio = node(&mut w, "The studio", 1);
    let github = made::<GitAccountId>(&w.ok(w.member(), account(Forge::Github, "", None, "dana", cli(&studio))));
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The launch");
    let worker = w.discussion(&launch, "The page");
    let office = w.project("Office");
    let elsewhere = w.discussion(&office, "The van");
    let set = |repos: &[String]| {
        let repos = repos.iter().map(|repo| RepoLink { repo: repo.clone(), git_account: Some(github.clone()), profile: None, no_ai_attribution: false }).collect();
        Command::ProjectSetRepos(ProjectSetRepos { project: launch.clone(), repos })
    };
    let under = |repo: &str| Command::ItemFile(ItemFile { repo: Some(repo.into()), ..item_under(&outcome, "Ship the page") });
    let in_project = |repo: &str| Command::ItemFile(ItemFile { outcome: None, project: Some(launch.clone()), repo: Some(repo.into()), ..item_under(&outcome, "Ship the page") });
    let said = |w: &mut World, by: Actor, command: Command| match w.refused(by, command) {
        Rejected::Invalid { reason } => reason,
        other => panic!("{other:?}"),
    };

    let none = "`repo` is not one of Spring launch's repositories; this project has no configured repositories";
    assert_eq!(said(&mut w, World::agent(&worker), under("acme/web")), none);

    w.ok(w.member(), set(&["acme/site".into(), "ssh://git@git.example.com/acme/app".into()]));
    let two = "`repo` is not one of Spring launch's repositories; configured: acme/site, ssh://git@git.example.com/acme/app";
    // Its own thread, an open project's, and the member, by outcome or project.
    for by in [World::agent(&worker), World::agent(&elsewhere), w.member()] {
        assert_eq!(said(&mut w, by.clone(), under("acme/web")), two);
        assert_eq!(said(&mut w, by, in_project("acme/web")), two);
    }
    // One of those told is taken.
    let (item, _) = w.file(World::agent(&worker), ItemFile { repo: Some("acme/site".into()), ..item_under(&outcome, "Ship the page") });
    assert_eq!(w.item(&item).repo.as_deref(), Some("acme/site"));

    let many: Vec<String> = (1..=10).map(|n| format!("acme/r{n}")).collect();
    w.ok(w.member(), set(&many));
    assert_eq!(
        said(&mut w, World::agent(&worker), under("acme/web")),
        format!("`repo` is not one of Spring launch's repositories; configured: {} and 2 more", many[..8].join(", "))
    );

    // One set with spaces around it is told, and taken, without them.
    w.ok(w.member(), set(&[" acme/site ".into()]));
    assert_eq!(said(&mut w, World::agent(&worker), under("acme/web")), "`repo` is not one of Spring launch's repositories; configured: acme/site");
    let (item, _) = w.file(World::agent(&worker), ItemFile { repo: Some("acme/site".into()), ..item_under(&outcome, "Fix the page") });
    assert_eq!(w.item(&item).repo.as_deref(), Some("acme/site"));

    // One that reads as holding a key is counted, never named, also where
    // each of them does.
    let keys = ["owner/ghp_SECRETa1b2c3d4e5f6a7b8".to_owned(), "owner/glpat-SECRET_a1-B2c3_D4-e5".to_owned()];
    for (repos, told) in [
        (vec!["acme/site".to_owned(), keys[0].clone()], "acme/site and 1 more"),
        (vec![keys[0].clone(), "acme/site".to_owned()], "acme/site and 1 more"),
        (vec![keys[0].clone()], "1, not named here"),
        (keys.to_vec(), "2, not named here"),
    ] {
        w.ok(w.member(), set(&repos));
        let reason = said(&mut w, World::agent(&worker), under("acme/web"));
        assert_eq!(reason, format!("`repo` is not one of Spring launch's repositories; configured: {told}"));
        assert!(!reason.contains("SECRET"), "{reason}");
    }

    // Sealed in, its account left out of the vault: it has none again.
    w.ok(w.member(), set(&[]));
    let vault: CompartmentId = made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "Vault".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: launch.clone(), compartment: Some(vault) }));
    for command in [under("acme/web"), in_project("acme/web")] {
        assert_eq!(said(&mut w, World::agent(&worker), command.clone()), none);
        let refused = w.refused(World::agent(&elsewhere), command);
        assert!(matches!(refused, Rejected::NotFound { .. }), "{refused:?}");
        let told = format!("{refused:?} {refused}");
        assert!(!told.contains("repositories") && !told.contains("Spring launch"), "{told}");
    }
}

/// A pull request's address, the thread it is tied to, what counts as the
/// same tie, and where a line note may end.
#[test]
fn a_pull_request_tie_and_its_line_notes() {
    let mut w = World::new();
    let studio = node(&mut w, "The studio", 1);
    let github = made::<GitAccountId>(&w.ok(
        w.member(),
        account(Forge::Github, "", None, "dana", cli(&studio)),
    ));
    let launch = w.project("Spring launch");
    let outcome = w.outcome(&launch, "The launch");
    let (item, _) = w.file(w.member(), item_under(&outcome, "Ship the page"));
    let (other, _) = w.file(w.member(), item_under(&outcome, "Ship the post"));
    let thread = w.discussion(&launch, "The page");
    let tie =
        |repo: &str, number: u64, item: Option<&ItemId>, thread: Option<&ThreadId>, url: &str| {
            Command::PrLink(PrLinkAdd {
                id: None,
                repo: repo.into(),
                number,
                url: url.into(),
                git_account: Some(github.clone()),
                item: item.cloned(),
                thread: thread.cloned(),
            })
        };
    let first: PrLinkId = made(&w.ok(
        w.member(),
        tie(
            "acme/site",
            42,
            Some(&item),
            None,
            "https://github.com/acme/site/pull/42",
        ),
    ));
    w.ok(
        w.member(),
        tie("acme/site", 43, Some(&item), None, "http://forge.local/43"),
    );
    assert!(matches!(
        w.refused(
            w.member(),
            tie("acme/site", 44, Some(&item), None, "ftp://x/44")
        ),
        Rejected::Invalid { .. }
    ));
    // The same tie again is skipped; any one thing different is another.
    assert!(matches!(
        w.ok(w.member(), tie("acme/site", 42, Some(&item), None, ""))
            .output,
        Output::Skipped { .. }
    ));
    for (repo, number, on, by) in [
        ("acme/blog", 42, Some(&item), None),
        ("acme/site", 45, Some(&item), None),
        ("acme/site", 42, Some(&other), None),
        ("acme/site", 42, Some(&item), Some(&thread)),
    ] {
        let tied = w.ok(w.member(), tie(repo, number, on, by, ""));
        assert!(
            matches!(tied.output, Output::Created { .. }),
            "{repo} {number}"
        );
    }
    // A member ties one to a thread by naming it.
    let to_thread: PrLinkId =
        made(&w.ok(w.member(), tie("acme/site", 50, None, Some(&thread), "")));
    assert_eq!(pr(&w, &to_thread).thread, Some(thread.clone()));

    let note = |line: u32, end_line: Option<u32>| PrChecked {
        pr_link: first.clone(),
        state: PrState::Open,
        title: None,
        url: None,
        branch: None,
        fork: None,
        checks: vec![PrCheck {
            name: "unit tests".into(),
            state: CheckState::Failed,
            url: None,
            lines: vec![LineNote {
                path: "src/page.rs".into(),
                line,
                end_line,
                text: "expected 3".into(),
            }],
        }],
        reviews: Vec::new(),
    };
    w.hub(Command::HubPrChecked(note(12, Some(12)))).unwrap();
    w.hub(Command::HubPrChecked(note(12, Some(14)))).unwrap();
    assert!(matches!(
        w.hub(Command::HubPrChecked(note(12, Some(11))))
            .unwrap_err(),
        Rejected::Invalid { .. }
    ));
}

/// One outcome across several repositories: the outcome lists none, each
/// item says its own, and it must be one of its project's.
#[test]
fn each_item_names_its_own_repository_of_its_project() {
    let mut w = World::new();
    let github: GitAccountId = made(&w.ok(w.member(), account(Forge::Github, "", None, "octo-team", app("git/hub"))));
    let launch = w.project("Spring launch");
    w.ok(
        w.member(),
        Command::ProjectSetRepos(ProjectSetRepos {
            project: launch.clone(),
            repos: ["acme/site", "acme/api"].into_iter().map(|repo| RepoLink { repo: repo.into(), git_account: Some(github.clone()), profile: None, no_ai_attribution: false }).collect(),
        }),
    );
    let outcome = w.outcome(&launch, "The launch page");
    let mut page = item_under(&outcome, "Build the page");
    page.repo = Some("acme/site".into());
    let mut api = item_under(&outcome, "Serve the prices");
    api.repo = Some("acme/api".into());
    let (page, _) = w.file(w.member(), page);
    let (api, _) = w.file(w.member(), api);
    assert_eq!(w.item(&page).repo.as_deref(), Some("acme/site"));
    assert_eq!(w.item(&api).repo.as_deref(), Some("acme/api"));
    let mut other = item_under(&outcome, "Somewhere else");
    other.repo = Some("acme/infra".into());
    let refused = w.refused(w.member(), Command::ItemFile(other));
    assert!(refused.to_string().contains("not one of"), "{refused}");
}
