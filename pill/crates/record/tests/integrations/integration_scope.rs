//! Who may use an integration: its reach (`reach.set`).
//!
//! A connection or a Git account reaches everywhere, or some projects and
//! lines; several of one kind are normal, each with its own reach, so one
//! project reads one inbox and another another. A thread out of reach is
//! not offered it, a wait on it from outside is refused when it is set, and
//! a reach is not narrowed past work that stands on it.
//!
//! Run with `cargo test -p pill-record --test integrations integration_scope::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use proptest::prelude::*;

fn inbox(w: &mut World, name: &str) -> ConnectionId {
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

fn of(connection: &ConnectionId) -> Integration {
    Integration::Connection {
        connection: connection.clone(),
    }
}

fn only(projects: &[&ProjectId], channels: &[&str]) -> Reach {
    Reach {
        projects: if projects.is_empty() {
            ProjectReach::None
        } else {
            ProjectReach::Only {
                projects: projects.iter().map(|p| (*p).clone()).collect(),
            }
        },
        threads: ThreadReach::None,
        lines: channels.iter().map(|c| (*c).to_owned()).collect(),
        except: Vec::new(),
    }
}

fn scope(integration: Integration, reach: Reach) -> Command {
    Command::ReachSet(ReachSet {
        inherit: false,
        target: ReachTarget::from(&integration),
        reach: Some(reach),
        force: false,
    })
}

/// Work of this project (none: outside projects), or on this line.
fn at(project: Option<&ProjectId>, line: Option<&str>) -> Reaching {
    Reaching::work(ReachCtx {
        project: project.cloned(),
        line: line.map(str::to_owned),
        ..ReachCtx::default()
    })
}

fn needs(connection: &ConnectionId) -> WaitOn {
    WaitOn::Needs {
        of: Needs::Connection {
            connection: connection.clone(),
        },
    }
}

fn wait_on(item: &ItemId, on: WaitOn) -> Command {
    Command::WaitAdd(WaitAdd {
        retention_sources: Default::default(),
        waiter: Waiter::Item { item: item.clone() },
        on,
        why: "the replies come there".into(),
        stuck_after: None,
    })
}

/// The offers as the hub builds them: every inbox is of the kind `email`.
fn offers(w: &World) -> Vec<Offer> {
    w.store
        .all::<Connection>()
        .unwrap()
        .into_iter()
        .map(|row| Offer {
            integration: of(&row.id),
            kind: if row.name.contains("calendar") {
                "calendar".into()
            } else {
                "email".into()
            },
            reach: row.reach,
        })
        .collect()
}

/// Work email for the launch, home email for the office move: each project
/// is offered its own, a thread outside projects neither. One for
/// everywhere is offered where no inbox of its project is, and another
/// kind is offered beside them.
#[test]
fn two_inboxes_land_on_their_own_projects() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let office = w.project("The office move");
    let work = inbox(&mut w, "Work email");
    let home = inbox(&mut w, "Home email");
    let new_row = w.store.find::<Connection>(work.as_str()).unwrap().unwrap();
    assert_eq!(
        new_row.reach,
        Reach::everywhere(),
        "new: everywhere"
    );
    let set = w.ok(w.member(), scope(of(&work), only(&[&launch], &[])));
    assert_eq!(
        events_of(&set.events, EventKind::ReachSet).len(),
        1
    );
    w.ok(w.member(), scope(of(&home), only(&[&office], &[])));
    assert!(matches!(
        w.ok(w.member(), scope(of(&home), only(&[&office], &[])))
            .output,
        Output::Skipped { .. }
    ));

    let all = offers(&w);
    assert_eq!(offered(&all, &at(Some(&launch), None)), [of(&work)]);
    assert_eq!(offered(&all, &at(Some(&office), None)), [of(&home)]);
    assert!(offered(&all, &at(None, None)).is_empty(), "never borrowed");

    let old = inbox(&mut w, "Old email");
    let calendar = inbox(&mut w, "Shared calendar");
    let all = offers(&w);
    let mut launch_gets = vec![of(&work), of(&calendar)];
    launch_gets.sort();
    assert_eq!(offered(&all, &at(Some(&launch), None)), launch_gets);
    let mut outside = vec![of(&old), of(&calendar)];
    outside.sort();
    assert_eq!(offered(&all, &at(None, None)), outside);
}

/// A connection for the member's iMessage line is offered in that line's
/// threads and nowhere else; a scope names channels and projects that are.
#[test]
fn a_channel_scoped_integration_is_offered_only_in_that_channels_threads() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    for name in ["iMessage", "Telegram"] {
        w.ok(
            w.member(),
            Command::ChannelAdd(ChannelAdd {
                name: name.into(),
                kind: "chat".into(),
                ..ChannelAdd::default()
            }),
        );
    }
    let notes = inbox(&mut w, "Notes email");
    w.ok(w.member(), scope(of(&notes), only(&[], &["iMessage"])));
    let all = offers(&w);
    assert_eq!(offered(&all, &at(None, Some("iMessage"))), [of(&notes)]);
    assert!(offered(&all, &at(None, Some("Telegram"))).is_empty());
    assert!(offered(&all, &at(None, None)).is_empty());
    assert!(offered(&all, &at(Some(&launch), None)).is_empty());
    // Projects and channels together.
    w.ok(
        w.member(),
        scope(of(&notes), only(&[&launch], &["iMessage", "iMessage"])),
    );
    let row = w.store.find::<Connection>(notes.as_str()).unwrap().unwrap();
    assert_eq!(row.reach, only(&[&launch], &["iMessage"]));
    assert_eq!(offered(&offers(&w), &at(Some(&launch), None)), [of(&notes)]);

    assert!(matches!(
        w.refused(w.member(), scope(of(&notes), only(&[], &["Fax"]))),
        Rejected::NotFound { .. }
    ));
    assert!(matches!(
        w.refused(
            w.member(),
            scope(
                of(&notes),
                Reach {
                    projects: ProjectReach::Only { projects: Vec::new() },
                    ..Reach::nowhere()
                }
            )
        ),
        Rejected::Invalid { .. }
    ));
}

/// A wait on the work inbox from the office move is refused when it is
/// set; from the launch it stands. The scope is not narrowed past it, and
/// a Git account is used for a project's repositories only in its scope.
#[test]
fn a_need_outside_the_scope_is_refused_when_it_is_set() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let office = w.project("The office move");
    let work = inbox(&mut w, "Work email");
    w.ok(w.member(), scope(of(&work), only(&[&launch], &[])));
    let moving = w.outcome(&office, "The move");
    let (boxes, _) = w.file(w.member(), item_under(&moving, "Order boxes"));
    let refused = w.refused(w.member(), wait_on(&boxes, needs(&work)));
    assert!(matches!(refused, Rejected::Invalid { .. }));
    assert!(
        refused
            .to_string()
            .contains("does not reach The office move"),
        "{refused}"
    );
    // Filed with the wait, the same.
    let mut filed = item_under(&moving, "Book the van");
    filed.waits_on = vec![NewWait {
        on: needs(&work),
        stuck_after: None,
        when: None,
        on_skip: Default::default(),
    }];
    assert!(w.send(w.member(), Command::ItemFile(filed)).is_err());

    let press = w.outcome(&launch, "The press");
    let (reply, _) = w.file(w.member(), item_under(&press, "Answer the press"));
    w.ok(w.member(), wait_on(&reply, needs(&work)));
    let narrowed = w.refused(w.member(), scope(of(&work), only(&[&office], &[])));
    assert!(
        narrowed.to_string().contains("Answer the press"),
        "{narrowed}"
    );
    w.ok(w.member(), scope(of(&work), Reach::everywhere()));
    w.ok(w.member(), wait_on(&boxes, needs(&work)));
    w.ok(
        w.member(),
        Command::WaitRemove(WaitRemove {
            waiter: Waiter::Item {
                item: boxes.clone(),
            },
            on: needs(&work),
        }),
    );

    // Routines: the launch's morning sweep waits on the work inbox, the
    // office's reads it with no wait. Its scope may take in the launch
    // alone, not the office alone; the office's routine may not wait on it.
    let sweep = |w: &mut World, project: &ProjectId, name: &str| -> RoutineId {
        made(&w.ok(
            w.member(),
            Command::RoutineCreate(RoutineCreate {
                id: None,
                scope: Scope::Project {
                    project: project.clone(),
                },
                name: name.into(),
                note: "Every morning.".into(),
                reads: Some(Reads {
                    connection: work.clone(),
                    what: "inbox".into(),
                }),
                when: RoutineWhen::Every {
                    interval: 60 * MINUTE,
                },
                does: RoutineDoes::File { outcome: None },
                settings: RoutineSettings::default(),
                gate: None,
            }),
        ))
    };
    let morning = sweep(&mut w, &launch, "The morning sweep");
    let other = sweep(&mut w, &office, "The office sweep");
    w.ok(
        w.member(),
        Command::WaitAdd(WaitAdd {
            retention_sources: Default::default(),
            waiter: Waiter::Routine { routine: morning },
            on: needs(&work),
            why: "it reads the inbox".into(),
            stuck_after: None,
        }),
    );
    w.ok(w.member(), scope(of(&work), only(&[&launch], &[])));
    let narrowed = w.refused(w.member(), scope(of(&work), only(&[&office], &[])));
    assert!(
        narrowed.to_string().contains("The morning sweep"),
        "{narrowed}"
    );
    assert!(
        !narrowed.to_string().contains("The office sweep"),
        "{narrowed}"
    );
    assert!(matches!(
        w.refused(
            w.member(),
            Command::WaitAdd(WaitAdd {
                retention_sources: Default::default(),
                waiter: Waiter::Routine { routine: other },
                on: needs(&work),
                why: String::new(),
                stuck_after: None,
            })
        ),
        Rejected::Invalid { .. }
    ));

    // A Git account for the launch only.
    let forge: GitAccountId = made(&w.ok(
        w.member(),
        Command::GitAccountAdd(GitAccountAdd {
            id: None,
            forge: Forge::Github,
            host: "github.com".into(),
            base_url: None,
            login: "launch-bot".into(),
            sign_in: GitSignIn::App {
                secret_ref: "git:launch-bot".into(),
                how: GitAuth::Token,
            },
            token: None,
        }),
    ));
    let git = Integration::GitAccount {
        git_account: forge.clone(),
    };
    w.ok(w.member(), scope(git.clone(), only(&[&launch], &[])));
    let repos = |project: &ProjectId| {
        Command::ProjectSetRepos(ProjectSetRepos {
            project: project.clone(),
            repos: vec![RepoLink {
                repo: "acme/site".into(),
                git_account: Some(forge.clone()),
                profile: None,
                no_ai_attribution: false,
            }],
        })
    };
    assert!(matches!(
        w.refused(w.member(), repos(&office)),
        Rejected::Invalid { .. }
    ));
    w.ok(w.member(), repos(&launch));
    let narrowed = w.refused(w.member(), scope(git, only(&[&office], &[])));
    assert!(
        narrowed
            .to_string()
            .contains("Spring launch's repositories"),
        "{narrowed}"
    );
}

fn ask_which(thread: &ThreadId, among: &[&ConnectionId]) -> Command {
    Command::HubIntegrationAsk(IntegrationAsk {
        thread: thread.clone(),
        kind: "email".into(),
        among: among.iter().map(|c| of(c)).collect(),
    })
}

fn choose(thread: &ThreadId, connection: &ConnectionId) -> Command {
    Command::ThreadIntegrationChoose(IntegrationChoose {
        thread: thread.clone(),
        kind: "email".into(),
        integration: of(connection),
    })
}

fn choices(w: &World, thread: &ThreadId) -> Vec<IntegrationChoice> {
    w.store
        .find::<Thread>(thread.as_str())
        .unwrap()
        .unwrap()
        .integration_choices
}

/// Two inboxes level for a thread: the record asks the member once, on
/// the thread, which it uses, and keeps his answer on the thread, so it
/// moves with the record. He may change his mind; a third inbox asks
/// again, and choosing while that ask is open withdraws it.
#[test]
fn the_members_choice_between_level_inboxes_is_kept_on_the_thread() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let office = w.project("The office move");
    let work = inbox(&mut w, "Work email");
    let home = inbox(&mut w, "Home email");
    let other = inbox(&mut w, "Office email");
    for connection in [&work, &home] {
        w.ok(w.member(), scope(of(connection), only(&[&launch], &[])));
    }
    w.ok(w.member(), scope(of(&other), only(&[&office], &[])));
    let thread = w.thread(Some(&launch), "Answer the press");

    // Nothing to choose among one, or with one not for the thread; and
    // nothing to choose before it is asked.
    assert!(matches!(
        w.hub(ask_which(&thread, &[&work, &work])).unwrap_err(),
        Rejected::Invalid { .. }
    ));
    let not_for_it = w.hub(ask_which(&thread, &[&work, &other])).unwrap_err();
    assert!(
        not_for_it.to_string().contains("Office email"),
        "{not_for_it}"
    );
    assert!(matches!(
        w.refused(w.member(), choose(&thread, &work)),
        Rejected::Invalid { .. }
    ));

    let asked = w.hub(ask_which(&thread, &[&work, &home])).unwrap();
    let raised = events_of(&asked.events, EventKind::AskRaised);
    assert_eq!(raised.len(), 1);
    let first = choices(&w, &thread);
    assert_eq!(first.len(), 1);
    let ask_id = first[0].ask.clone().expect("an ask");
    assert_eq!(first[0].chosen, None);
    let ask = w.ask(&ask_id);
    assert_eq!(ask.thread.as_ref(), Some(&thread));
    assert_eq!(ask.for_hive, None, "the member's to answer");
    // The same question raised by a thread itself is not his: it goes to
    // the Hive above it, as any thread's ask does.
    let own = w.ok(
        World::agent(&thread),
        Command::AskRaise(AskRaise {
            deliverables: Vec::new(),
            retention_sources: Default::default(),
            kept_media: Vec::new(),
            project: None,
            id: None,
            item: None,
            thread: Some(thread.clone()),
            to: None,
            title: "Which inbox?".into(),
            attachments: Vec::new(),
            blocking: false,
            gate: None,
            gates: Vec::new(),
            parts: vec![NewPart {
                id: Some("which".into()),
                spec: ask.parts[0].spec.clone(),
                required: true,
                recommended: None,
                on: None,
                blocks: Vec::new(),
                when: None,
            }],
            together: false,
            brief: pill_proto::Brief { context: "A thread asks so its work can go on: this ask is a test fixture.".into(), ..Default::default() },
            blocks: Vec::new(),
        }),
    );
    let Output::Raised { ask: own } = own.output else {
        panic!("{:?}", own.output)
    };
    assert!(own.for_hive.is_some(), "a thread's own ask is Hive's");
    match &ask.parts[0].spec {
        PartSpec::Choice { options, .. } => {
            let mut ids: Vec<&str> = options.iter().map(|o| o.id.as_str()).collect();
            ids.sort_unstable();
            let mut want = vec![work.as_str(), home.as_str()];
            want.sort_unstable();
            assert_eq!(ids, want);
        }
        other => panic!("the ask is {other:?}"),
    }
    // Asked once: the same again, in any order, is nothing.
    assert!(matches!(
        w.hub(ask_which(&thread, &[&home, &work])).unwrap().output,
        Output::Skipped { .. }
    ));

    // His answer is the thread's.
    let answered = w.ok(
        w.member(),
        Command::AskAnswer(AskAnswer {
            retention_sources: Default::default(),
            note_files: Vec::new(),
            note_stored: Vec::new(),
            note_refs: Vec::new(),
            kept_files: Vec::new(),
            ask: ask_id.clone(),
            part: ask.parts[0].id.clone(),
            value: AnswerValue::Chosen {
                options: vec![home.to_string()],
            },
            note: String::new(),
            through: "the app".into(),
            expect_rev: None,
        }),
    );
    assert_eq!(
        events_of(&answered.events, EventKind::ThreadIntegrationChosen).len(),
        1
    );
    let row = w.store.find::<Thread>(thread.as_str()).unwrap().unwrap();
    assert_eq!(
        row.integration_chosen("email", &[of(&work), of(&home)]),
        Some(&of(&home))
    );
    assert_eq!(row.integration_chosen("email", &[of(&home)]), None);
    assert_eq!(
        row.integration_chosen("calendar", &[of(&work), of(&home)]),
        None
    );
    let stored: Thread = serde_json::from_value(serde_json::to_value(&row).unwrap()).unwrap();
    assert_eq!(stored.integration_choices, row.integration_choices);

    // He changes his mind; the same again is nothing; one not among them,
    // or from a thread, is refused.
    w.ok(w.member(), choose(&thread, &work));
    assert_eq!(choices(&w, &thread)[0].chosen, Some(of(&work)));
    assert!(matches!(
        w.ok(w.member(), choose(&thread, &work)).output,
        Output::Skipped { .. }
    ));
    assert!(matches!(
        w.refused(w.member(), choose(&thread, &other)),
        Rejected::Invalid { .. }
    ));
    // From a thread it is the member's to allow: asked of him, and the
    // choice stays his until he says yes.
    let from_thread = w.send(World::agent(&thread), choose(&thread, &home));
    assert!(
        matches!(&from_thread, Ok(applied) if matches!(applied.output, Output::Raised { .. })),
        "a thread's own choice is asked of the member, never refused or done: {from_thread:?}"
    );
    assert_eq!(choices(&w, &thread)[0].chosen, Some(of(&work)));

    // A third inbox for the launch: asked again, the earlier answer no
    // longer holds for the three; chosen while open, the ask goes.
    let third = inbox(&mut w, "Press email");
    w.ok(w.member(), scope(of(&third), only(&[&launch], &[])));
    w.hub(ask_which(&thread, &[&work, &home, &third])).unwrap();
    let again = choices(&w, &thread);
    assert_eq!(again.len(), 1);
    assert_eq!((again[0].among.len(), &again[0].chosen), (3, &None));
    let open = again[0].ask.clone().unwrap();
    assert_ne!(open, ask_id);
    assert_eq!(w.ask(&ask_id).state, AskState::Answered);
    w.ok(w.member(), choose(&thread, &third));
    assert_eq!(w.ask(&open).state, AskState::Withdrawn);
    let row = w.store.find::<Thread>(thread.as_str()).unwrap().unwrap();
    assert_eq!(
        row.integration_chosen("email", &[of(&third), of(&work), of(&home)]),
        Some(&of(&third))
    );
    // A fourth while the third's ask is open withdraws that ask.
    let fourth = inbox(&mut w, "Spare email");
    w.ok(w.member(), scope(of(&fourth), only(&[&launch], &[])));
    w.hub(ask_which(&thread, &[&work, &fourth])).unwrap();
    let pending = choices(&w, &thread)[0].ask.clone().unwrap();
    w.hub(ask_which(&thread, &[&home, &fourth])).unwrap();
    assert_eq!(w.ask(&pending).state, AskState::Withdrawn);
}

/// Nobody need ask: of two inboxes level for a thread, the member says
/// himself which it uses, and the record keeps it with no ask raised. One
/// not level for the thread is refused. An earlier choice among others of
/// the kind gives way to his new one, and the ask an earlier hub raised
/// about it, still open, is withdrawn.
#[test]
fn the_member_chooses_among_level_inboxes_unasked() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let office = w.project("The office move");
    let work = inbox(&mut w, "Work email");
    let home = inbox(&mut w, "Home email");
    let other = inbox(&mut w, "Office email");
    for connection in [&work, &home] {
        w.ok(w.member(), scope(of(connection), only(&[&launch], &[])));
    }
    w.ok(w.member(), scope(of(&other), only(&[&office], &[])));
    let thread = w.thread(Some(&launch), "Answer the press");
    let kind = "connection: reads inbox";
    let pick = |thread: &ThreadId, connection: &ConnectionId| {
        Command::ThreadIntegrationChoose(IntegrationChoose {
            thread: thread.clone(),
            kind: kind.into(),
            integration: of(connection),
        })
    };

    // Not level for it, or of another kind: refused.
    assert!(matches!(
        w.refused(w.member(), pick(&thread, &other)),
        Rejected::Invalid { .. }
    ));
    let other_kind = Command::ThreadIntegrationChoose(IntegrationChoose {
        thread: thread.clone(),
        kind: "calendar".into(),
        integration: of(&work),
    });
    assert!(matches!(
        w.refused(w.member(), other_kind),
        Rejected::Invalid { .. }
    ));

    // Chosen unasked: kept on the thread, with no ask.
    let chose = w.ok(w.member(), pick(&thread, &home));
    assert!(events_of(&chose.events, EventKind::AskRaised).is_empty());
    assert_eq!(
        events_of(&chose.events, EventKind::ThreadIntegrationChosen).len(),
        1
    );
    let kept = choices(&w, &thread);
    assert_eq!(kept.len(), 1);
    let mut both = vec![of(&work), of(&home)];
    both.sort();
    assert_eq!(
        (&kept[0].among, &kept[0].ask, &kept[0].chosen),
        (&both, &None, &Some(of(&home)))
    );
    let row = w.store.find::<Thread>(thread.as_str()).unwrap().unwrap();
    assert_eq!(row.integration_chosen(kind, &both), Some(&of(&home)));
    assert!(matches!(
        w.ok(w.member(), pick(&thread, &home)).output,
        Output::Skipped { .. }
    ));
    w.ok(w.member(), pick(&thread, &work));
    assert_eq!(choices(&w, &thread)[0].chosen, Some(of(&work)));

    // An earlier hub asked on another thread about the two; a third inbox
    // comes. The member chooses among the three, unasked: the choice is
    // among them now, and the old ask, still open, goes.
    let other_thread = w.thread(Some(&launch), "Book the venue");
    w.hub(Command::HubIntegrationAsk(IntegrationAsk {
        thread: other_thread.clone(),
        kind: kind.into(),
        among: vec![of(&work), of(&home)],
    }))
    .unwrap();
    let old = choices(&w, &other_thread)[0].ask.clone().expect("an ask");
    let third = inbox(&mut w, "Press email");
    w.ok(w.member(), scope(of(&third), only(&[&launch], &[])));
    w.ok(w.member(), pick(&other_thread, &third));
    assert_eq!(w.ask(&old).state, AskState::Withdrawn);
    let now = choices(&w, &other_thread);
    assert_eq!(now.len(), 1);
    assert_eq!(
        (now[0].among.len(), &now[0].ask, &now[0].chosen),
        (3, &None, &Some(of(&third)))
    );
    // The first thread's choice was among two: the three are level for it
    // now, and he may choose among them.
    w.ok(w.member(), pick(&thread, &third));
    assert_eq!(choices(&w, &thread)[0].among.len(), 3);
}

/// A connection declares its kind when it is made or given a new reader:
/// kept trimmed and lower case. Left out, its kind is what it reads,
/// reports and does, so two that declare the same compete; emptied, it is
/// worked out again.
#[test]
fn a_connection_declares_its_kind() {
    let mut w = World::new();
    let mut make = |name: &str, kind: Option<&str>| -> ConnectionId {
        made(&w.ok(
            w.member(),
            Command::ConnectionMake(ConnectionMake {
                id: None,
                name: name.into(),
                reader: "blob:reader-1".into(),
                runs_on: RunsOn::Kind { kind: "any".into() },
                declares: Declares {
                    reads: vec![Readable {
                        what: "Inbox".into(),
                        options: Vec::new(),
                    }],
                    ..Declares::default()
                },
                credential: None,
                kind: kind.map(str::to_owned),
                backend: ConnectionBackend::Reader,
                summary: None,
                use_when: None,
                reach: None,
                reader_text: None,
            }),
        ))
    };
    let work = make("Work email", Some(" Email "));
    let home = make("Home email", None);
    let old = make("Old email", Some("  "));
    let row =
        |w: &World, id: &ConnectionId| w.store.find::<Connection>(id.as_str()).unwrap().unwrap();
    assert_eq!(row(&w, &work).kind.as_deref(), Some("email"));
    assert_eq!(row(&w, &work).integration_kind(), "email");
    assert_eq!(row(&w, &home).kind, None);
    assert_eq!(row(&w, &home).integration_kind(), "connection: reads inbox");
    assert_eq!(
        row(&w, &old).integration_kind(),
        row(&w, &home).integration_kind()
    );

    let update = |connection: &ConnectionId, kind: Option<&str>| {
        Command::ConnectionUpdate(ConnectionUpdate {
            connection: connection.clone(),
            reader: "blob:reader-2".into(),
            declares: None,
            runs_on: None,
            kind: kind.map(str::to_owned),
            backend: None,
            summary: None,
            use_when: None,
            reader_text: None,
        })
    };
    w.ok(w.member(), update(&home, Some("Calendar")));
    assert_eq!(row(&w, &home).integration_kind(), "calendar");
    w.ok(w.member(), update(&home, None));
    assert_eq!(row(&w, &home).kind.as_deref(), Some("calendar"));
    w.ok(w.member(), update(&home, Some("")));
    assert_eq!(row(&w, &home).kind, None);
    assert_eq!(row(&w, &home).integration_kind(), "connection: reads inbox");
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 64, ..ProptestConfig::default() })]

    /// However the hub orders or repeats the integrations it asks about,
    /// it is one question, and the answer holds for those, in any order,
    /// and for no other set.
    #[test]
    fn a_choice_is_of_a_set_not_an_order(
        order in Just(vec![0usize, 1, 2]).prop_shuffle(),
        again in Just(vec![0usize, 1, 2]).prop_shuffle(),
        twice in 0usize..3,
        pick in 0usize..3,
    ) {
        let mut w = World::new();
        let launch = w.project("Spring launch");
        let inboxes: Vec<ConnectionId> = ["One email", "Two email", "Three email"]
            .iter()
            .map(|name| inbox(&mut w, name))
            .collect();
        let thread = w.thread(Some(&launch), "Answer the press");
        let mut first: Vec<&ConnectionId> = order.iter().map(|n| &inboxes[*n]).collect();
        first.push(&inboxes[twice]);
        w.hub(ask_which(&thread, &first)).unwrap();
        let second: Vec<&ConnectionId> = again.iter().map(|n| &inboxes[*n]).collect();
        let skipped = matches!(w.hub(ask_which(&thread, &second)).unwrap().output, Output::Skipped { .. });
        prop_assert!(skipped);
        w.ok(w.member(), choose(&thread, &inboxes[pick]));
        let row = w.store.find::<Thread>(thread.as_str()).unwrap().unwrap();
        let mut set: Vec<Integration> = again.iter().map(|n| of(&inboxes[*n])).collect();
        set.push(of(&inboxes[twice]));
        prop_assert_eq!(row.integration_chosen("email", &set), Some(&of(&inboxes[pick])));
        prop_assert_eq!(row.integration_chosen("email", &set[..2]), None);
    }

    /// Whatever the scopes, a thread is offered only what covers it; of a
    /// kind, an everywhere one only when nothing of that kind is scoped to
    /// it; and anything that covers it of a kind it has nothing else of is
    /// offered.
    #[test]
    fn a_thread_is_offered_only_what_covers_it(
        scopes in prop::collection::vec((0usize..2, any::<bool>(), prop::option::of(0usize..3), prop::option::of(0usize..2)), 1..8),
        at_project in prop::option::of(0usize..3),
        via in prop::option::of(0usize..2),
    ) {
        let projects: Vec<ProjectId> = (0..3)
            .map(|n| format!("prj_0000000000000000000000000{n}").parse().unwrap())
            .collect();
        let channels = ["iMessage", "Telegram"];
        let all: Vec<Offer> = scopes
            .iter()
            .enumerate()
            .map(|(n, (kind, everywhere, project, channel))| Offer {
                integration: Integration::Connection {
                    connection: format!("con_0000000000000000000000000{n}").parse().unwrap(),
                },
                kind: ["email", "calendar"][*kind].into(),
                reach: if *everywhere || (project.is_none() && channel.is_none()) {
                    Reach::everywhere()
                } else {
                    Reach {
                        projects: match project {
                            Some(p) => ProjectReach::Only { projects: vec![projects[*p].clone()] },
                            None => ProjectReach::None,
                        },
                        threads: ThreadReach::None,
                        lines: channel.iter().map(|c| channels[*c].to_owned()).collect(),
                        except: Vec::new(),
                    }
                },
            })
            .collect();
        let project = at_project.map(|p| &projects[p]);
        let channel = via.map(|c| channels[c]);
        let here = at(project, channel);
        let got = offered(&all, &here);
        for offer in &all {
            let covers = here.covers(&offer.reach);
            let named_rival = all.iter().any(|other| other.kind == offer.kind && here.named_by(&other.reach));
            let expected = covers && (here.named_by(&offer.reach) || !named_rival);
            prop_assert_eq!(got.contains(&offer.integration), expected, "{:?}", offer);
        }
    }
}

/// Sealing a compartment and moving a project into a sealed one are held
/// to the same rule: what a project of it reaches its repositories
/// through, and what its owed work and routines wait on, must reach it
/// after, or the change is refused, naming them.
#[test]
fn sealing_and_moving_a_project_never_leave_out_what_its_work_stands_on() {
    let mut w = World::new();
    let compartment = |w: &mut World, name: &str, sealed: bool| -> CompartmentId {
        made(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: name.into(), sealed })))
    };
    let put_in = |w: &mut World, project: &ProjectId, compartment: &CompartmentId| {
        w.send(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: project.clone(), compartment: Some(compartment.clone()) }))
    };
    let seal = |compartment: &CompartmentId| Command::CompartmentUpdate(CompartmentUpdate { compartment: compartment.clone(), name: None, sealed: Some(true) });
    let names = |compartment: &CompartmentId| Reach { projects: ProjectReach::Compartments { compartments: vec![compartment.clone()] }, threads: ThreadReach::None, lines: Vec::new(), except: Vec::new() };

    let daybreak = compartment(&mut w, "Daybreak", false);
    let other = compartment(&mut w, "Other client", true);
    let launch = w.project("Spring launch");
    put_in(&mut w, &launch, &daybreak).unwrap();
    // Everything reaches everywhere: all of it, but not into a sealed
    // compartment.
    let work = inbox(&mut w, "Work email");
    let forge: GitAccountId = made(&w.ok(
        w.member(),
        Command::GitAccountAdd(GitAccountAdd {
            id: None,
            forge: Forge::Github,
            host: "github.com".into(),
            base_url: None,
            login: "launch-bot".into(),
            sign_in: GitSignIn::App { secret_ref: "git:launch-bot".into(), how: GitAuth::Token },
            token: None,
        }),
    ));
    w.ok(w.member(), Command::ProjectSetRepos(ProjectSetRepos { project: launch.clone(), repos: vec![RepoLink { repo: "acme/site".into(), git_account: Some(forge.clone()), profile: None, no_ai_attribution: false }] }));
    let press = w.outcome(&launch, "The press");
    let (reply, _) = w.file(w.member(), item_under(&press, "Answer the press"));
    w.ok(w.member(), wait_on(&reply, needs(&work)));
    let sweep: RoutineId = made(&w.ok(
        w.member(),
        Command::RoutineCreate(RoutineCreate {
            id: None,
            scope: Scope::Project { project: launch.clone() },
            name: "The morning sweep".into(),
            note: "Every morning.".into(),
            reads: Some(Reads { connection: work.clone(), what: "inbox".into() }),
            when: RoutineWhen::Every { interval: 60 * MINUTE },
            does: RoutineDoes::File { outcome: None },
            settings: RoutineSettings::default(),
            gate: None,
        }),
    ));
    w.ok(w.member(), Command::WaitAdd(WaitAdd { retention_sources: Default::default(), waiter: Waiter::Routine { routine: sweep }, on: needs(&work), why: "it reads the inbox".into(), stuck_after: None }));

    let all_three = |said: &str| {
        assert!(said.contains("repositories through launch-bot@github.com"), "{said}");
        assert!(said.contains("Answer the press") && said.contains("Work email"), "{said}");
        assert!(said.contains("The morning sweep"), "{said}");
    };
    let sealing = w.refused(w.member(), seal(&daybreak));
    all_three(&sealing.to_string());
    assert!(!w.store.find::<Compartment>(daybreak.as_str()).unwrap().unwrap().sealed, "nothing changed");
    let moving = put_in(&mut w, &launch, &other).unwrap_err();
    all_three(&moving.to_string());
    assert_eq!(w.store.find::<Project>(launch.as_str()).unwrap().unwrap().compartment, Some(daybreak.clone()));

    // The Git account names the compartment: the waits still hold it.
    w.ok(w.member(), Command::ReachSet(ReachSet { inherit: false, target: ReachTarget::GitAccount { git_account: forge.clone() }, reach: Some(names(&daybreak)), force: false }));
    let sealing = w.refused(w.member(), seal(&daybreak)).to_string();
    assert!(!sealing.contains("repositories") && sealing.contains("Answer the press") && sealing.contains("The morning sweep"), "{sealing}");
    // The inbox names it too: it is sealed.
    w.ok(w.member(), Command::ReachSet(ReachSet { inherit: false, target: ReachTarget::Connection { connection: work.clone() }, reach: Some(names(&daybreak)), force: false }));
    w.ok(w.member(), seal(&daybreak));
    assert!(w.store.find::<Compartment>(daybreak.as_str()).unwrap().unwrap().sealed);
}

// ------------------------------------- a chosen integration that goes

const INBOX: &str = "connection: reads inbox";

fn pick(thread: &ThreadId, kind: &str, integration: Integration) -> Command {
    Command::ThreadIntegrationChoose(IntegrationChoose {
        thread: thread.clone(),
        kind: kind.into(),
        integration,
    })
}

fn remove_connection(connection: &ConnectionId) -> Command {
    Command::ConnectionRemove(ConnectionRemove {
        connection: connection.clone(),
        then: None,
    })
}

fn moved(applied: &Applied) -> Vec<String> {
    let mut ids: Vec<String> = events_of(&applied.events, EventKind::ThreadReachMoved)
        .iter()
        .map(|e| e.row.id.clone())
        .collect();
    ids.sort();
    ids
}

/// Every choice any thread keeps, archived or not, by the ids it names.
fn named_anywhere(w: &World) -> Vec<String> {
    w.store
        .all::<Thread>()
        .unwrap()
        .into_iter()
        .flat_map(|t| t.integration_choices)
        .flat_map(|c| c.among.into_iter().chain(c.chosen))
        .map(|i| i.id().to_owned())
        .collect()
}

/// An inbox a thread chose is removed: the thread's choice of it goes, and
/// the thread is told, archived or not; another's choice of another inbox
/// stands, only forgetting the removed one was among them; a choice not
/// made yet that was among it goes, and its ask with it. Nothing names the
/// removed inbox after, so narrowing another inbox's reach still finds the
/// threads bound to it, and the member may choose again.
#[test]
fn removing_a_chosen_inbox_drops_the_threads_choice_of_it() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let office = w.project("The office move");
    let work = inbox(&mut w, "Work email");
    let home = inbox(&mut w, "Home email");
    let press = inbox(&mut w, "Press email");
    for connection in [&work, &home, &press] {
        w.ok(w.member(), scope(of(connection), only(&[&launch], &[])));
    }
    let on_home = w.thread(Some(&launch), "Answer the press");
    let on_work = w.thread(Some(&launch), "Book the venue");
    let unasked = w.thread(Some(&launch), "Order the posters");
    let archived = w.thread(Some(&launch), "Last year's launch");
    w.ok(w.member(), pick(&on_home, INBOX, of(&home)));
    w.ok(w.member(), pick(&on_work, INBOX, of(&work)));
    w.ok(w.member(), pick(&archived, INBOX, of(&home)));
    w.ok(w.member(), Command::ThreadArchive(OnThread { thread: archived.clone() }));
    w.hub(Command::HubIntegrationAsk(IntegrationAsk {
        thread: unasked.clone(),
        kind: INBOX.into(),
        among: vec![of(&work), of(&home)],
    }))
    .unwrap();
    let open = choices(&w, &unasked)[0].ask.clone().expect("an ask");

    let removed = w.ok(w.member(), remove_connection(&home));

    // Those that chose it are unbound and told, the archived one too.
    let mut told = vec![on_home.to_string(), archived.to_string()];
    told.sort();
    assert_eq!(moved(&removed), told);
    let event = events_of(&removed.events, EventKind::ThreadReachMoved)
        .into_iter()
        .find(|e| e.row.id == on_home.as_str())
        .unwrap();
    assert_eq!(event.detail["integrations"], serde_json::json!([INBOX]), "{event:?}");
    assert!(event.detail["why"].as_str().unwrap().contains("Home email"), "{event:?}");
    assert!(choices(&w, &on_home).is_empty());
    assert!(choices(&w, &archived).is_empty());
    // Another's choice stands, among what is left.
    let kept = choices(&w, &on_work);
    let mut left = vec![of(&work), of(&press)];
    left.sort();
    assert_eq!((&kept[0].among, &kept[0].chosen), (&left, &Some(of(&work))));
    // One not made yet goes, and its ask is withdrawn.
    assert!(choices(&w, &unasked).is_empty());
    assert_eq!(w.ask(&open).state, AskState::Withdrawn);
    assert!(!named_anywhere(&w).contains(&home.to_string()), "nothing names it");

    // A reach set after still sees who stands on what is left: the thread
    // that chose the work inbox, and only it.
    let narrowed = w.refused(w.member(), scope(of(&work), only(&[&office], &[])));
    match &narrowed {
        Rejected::Stranded { threads, .. } => assert_eq!(threads, &vec![on_work.clone()]),
        other => panic!("{other:?}"),
    }
    w.ok(w.member(), scope(of(&press), only(&[&launch, &office], &[])));

    // The unbound thread may choose again among what is left.
    w.ok(w.member(), pick(&on_home, INBOX, of(&press)));
    assert_eq!(choices(&w, &on_home)[0].chosen, Some(of(&press)));
}

/// The same for a Git account: removed, a thread's choice of it goes and
/// the thread is told; another's choice of the account left stands, and
/// narrowing that account's reach still strands only that thread, which a
/// forced reach unbinds.
#[test]
fn removing_a_chosen_git_account_drops_the_threads_choice_of_it() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let office = w.project("The office move");
    let add = |w: &mut World, login: &str| -> GitAccountId {
        made(&w.ok(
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
        ))
    };
    let team = add(&mut w, "octo-team");
    let bot = add(&mut w, "octo-bot");
    let kind = w
        .store
        .find::<GitAccount>(team.as_str())
        .unwrap()
        .unwrap()
        .integration_kind();
    let git = |id: &GitAccountId| Integration::GitAccount {
        git_account: id.clone(),
    };
    let on_team = w.thread(Some(&launch), "Ship the site");
    let on_bot = w.thread(Some(&launch), "Tag the release");
    w.ok(w.member(), pick(&on_team, &kind, git(&team)));
    w.ok(w.member(), pick(&on_bot, &kind, git(&bot)));

    let removed = w.ok(
        w.member(),
        Command::GitAccountRemove(OnGitAccount {
            git_account: team.clone(),
        }),
    );
    assert_eq!(moved(&removed), vec![on_team.to_string()]);
    assert!(choices(&w, &on_team).is_empty());
    let kept = choices(&w, &on_bot);
    assert_eq!((&kept[0].among, &kept[0].chosen), (&vec![git(&bot)], &Some(git(&bot))));
    assert!(!named_anywhere(&w).contains(&team.to_string()), "nothing names it");

    // Narrowing the account left finds the thread that chose it.
    let narrow = |force: bool| {
        Command::ReachSet(ReachSet {
            inherit: false,
            target: ReachTarget::GitAccount {
                git_account: bot.clone(),
            },
            reach: Some(only(&[&office], &[])),
            force,
        })
    };
    match w.refused(w.member(), narrow(false)) {
        Rejected::Stranded { threads, .. } => assert_eq!(threads, vec![on_bot.clone()]),
        other => panic!("{other:?}"),
    }
    let forced = w.ok(w.member(), narrow(true));
    assert_eq!(moved(&forced), vec![on_bot.to_string()]);
    assert!(choices(&w, &on_bot).is_empty());
}

/// A record from before removals dropped choices may still hold a thread's
/// choice of an inbox since removed: it binds nothing, and a reach set
/// anywhere goes through instead of failing on the missing inbox.
#[test]
fn a_choice_of_an_inbox_removed_before_binds_nothing() {
    let dir = std::env::temp_dir().join(format!("pill-dangling-choice-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(pill_record::SqliteStore::open(&path).unwrap());
    let launch = w.project("Spring launch");
    let office = w.project("The office move");
    let work = inbox(&mut w, "Work email");
    let home = inbox(&mut w, "Home email");
    for connection in [&work, &home] {
        w.ok(w.member(), scope(of(connection), only(&[&launch], &[])));
    }
    let thread = w.thread(Some(&launch), "Answer the press");
    w.ok(w.member(), pick(&thread, INBOX, of(&home)));
    // As an older hub left it: the inbox gone, the choice of it kept.
    let raw = rusqlite::Connection::open(&path).unwrap();
    raw.execute("UPDATE r_connection SET gone = 1 WHERE id = ?", [home.to_string()]).unwrap();
    drop(raw);
    assert!(w.store.find::<Connection>(home.as_str()).unwrap().is_none());
    assert_eq!(choices(&w, &thread)[0].chosen, Some(of(&home)));

    w.ok(w.member(), scope(of(&work), only(&[&office], &[])));
    // It stays, inert, until a new choice of the kind replaces it.
    assert_eq!(choices(&w, &thread)[0].chosen, Some(of(&home)));
    drop(w);
    let _ = std::fs::remove_dir_all(&dir);
}
