//! First-class integrations: a connection runs as a reader script, a CLI or
//! an MCP server on its node. A project's thread makes one for its project
//! unless it names a reach (one beyond its project is asked of the member);
//! the hub's checks keep when it last looked and why it is not `ok`; and a
//! routine reads only through a reader.
//!
//! Run with `cargo test -p pill-record --test integrations integrations::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::RecordStore;

fn cli(program: &str) -> ConnectionBackend {
    ConnectionBackend::Cli {
        program: program.into(),
        health_cmd: Vec::new(),
        skill: None,
    }
}

fn mcp(server: &str) -> ConnectionBackend {
    ConnectionBackend::Mcp {
        server: server.into(),
        health_tool: None,
    }
}

fn make(name: &str, backend: ConnectionBackend) -> ConnectionMake {
    ConnectionMake {
        id: None,
        name: name.into(),
        reader: String::new(),
        runs_on: RunsOn::Kind { kind: "any".into() },
        declares: Declares::default(),
        credential: None,
        kind: None,
        backend,
        summary: None,
        use_when: None,
        reach: None,
        reader_text: None,
    }
}

fn update(connection: &ConnectionId) -> ConnectionUpdate {
    ConnectionUpdate {
        connection: connection.clone(),
        reader: String::new(),
        declares: None,
        runs_on: None,
        kind: None,
        backend: None,
        summary: None,
        use_when: None,
        reader_text: None,
    }
}

fn row(w: &World, id: &ConnectionId) -> Connection {
    w.store.find::<Connection>(id.as_str()).unwrap().unwrap()
}

fn only(projects: &[&ProjectId]) -> Reach {
    Reach {
        projects: ProjectReach::Only {
            projects: projects.iter().map(|p| (*p).clone()).collect(),
        },
        threads: ThreadReach::None,
        lines: Vec::new(),
        except: Vec::new(),
    }
}

fn checked(connection: &ConnectionId, version: u32, state: ConnectionState, reason: Option<&str>) -> Command {
    Command::HubConnectionChecked(ConnectionChecked {
        connection: connection.clone(),
        version,
        state,
        reason: reason.map(str::to_owned),
    })
}

/// The ask a command raised, and the command the member's yes would run.
fn asked(applied: &Applied) -> (AskId, Command) {
    let Output::Raised { ask } = &applied.output else {
        panic!("expected an ask, got {:?}", applied.output);
    };
    let command = ask
        .parts
        .iter()
        .find_map(|part| match &part.spec {
            PartSpec::Change {
                of: Some(ChangeOf::Setting { command }),
                ..
            } => Some((**command).clone()),
            _ => None,
        })
        .expect("the ask carries the setting");
    (ask.id.clone(), command)
}

/// The member's yes to the setting's part of an ask.
fn yes(w: &World, ask: &AskId) -> Command {
    let part = w
        .ask(ask)
        .parts
        .iter()
        .find(|part| matches!(part.spec, PartSpec::Change { of: Some(ChangeOf::Setting { .. }), .. }))
        .expect("the ask has the setting's part")
        .id
        .clone();
    Command::AskAnswer(AskAnswer {
        retention_sources: Default::default(),
        note_files: Vec::new(),
        note_stored: Vec::new(),
        note_refs: Vec::new(),
        kept_files: Vec::new(),
        ask: ask.clone(),
        part,
        value: AnswerValue::Yes,
        through: "the app".into(),
        note: String::new(),
        expect_rev: None,
    })
}

fn named(w: &World, name: &str) -> Connection {
    w.store
        .all::<Connection>()
        .unwrap()
        .into_iter()
        .find(|c| c.name == name)
        .unwrap_or_else(|| panic!("no connection called {name}"))
}

fn sealed_project(w: &mut World, name: &str) -> ProjectId {
    let project = w.project(name);
    let sealed: CompartmentId = made(&w.ok(
        w.member(),
        Command::CompartmentCreate(CompartmentCreate {
            id: None,
            name: format!("{name} compartment"),
            sealed: true,
        }),
    ));
    w.ok(
        w.member(),
        Command::ProjectSetCompartment(ProjectSetCompartment {
            project: project.clone(),
            compartment: Some(sealed),
        }),
    );
    project
}

// ------------------------------------------------------------ backends

/// A CLI and an MCP server are made with no reader: each version keeps a
/// marker naming it, and what was given is tidied.
#[test]
fn cli_and_mcp_integrations_are_made_and_updated() {
    let mut w = World::new();
    let tool: ConnectionId = made(&w.ok(
        w.member(),
        Command::ConnectionMake(ConnectionMake {
            summary: Some("  Runs the tool  ".into()),
            backend: ConnectionBackend::Cli {
                program: " tool ".into(),
                health_cmd: vec![" tool".into(), "status".into()],
                skill: Some("  ".into()),
            },
            ..make("Tool", cli("unused"))
        }),
    ));
    let made_row = row(&w, &tool);
    assert_eq!(
        made_row.backend,
        ConnectionBackend::Cli {
            program: "tool".into(),
            health_cmd: vec!["tool".into(), "status".into()],
            skill: None,
        }
    );
    assert_eq!(made_row.summary.as_deref(), Some("Runs the tool"));
    assert_eq!(made_row.reader.versions.len(), 1);
    assert_eq!(made_row.reader.versions[0].number, 1);
    assert_eq!(made_row.reader.versions[0].blob, "cli:tool");
    assert_eq!(made_row.state, ConnectionState::Test);
    assert_eq!(made_row.reach, Reach::everywhere(), "the member's: everywhere");
    assert_eq!(made_row.last_checked, None);

    // A CLI with a skill, and with no probe at all.
    let skilled: ConnectionId = made(&w.ok(
        w.member(),
        Command::ConnectionMake(make(
            "Skilled tool",
            ConnectionBackend::Cli {
                program: "/usr/local/bin/other".into(),
                health_cmd: Vec::new(),
                skill: Some(" other-skill ".into()),
            },
        )),
    ));
    assert_eq!(
        row(&w, &skilled).backend,
        ConnectionBackend::Cli {
            program: "/usr/local/bin/other".into(),
            health_cmd: Vec::new(),
            skill: Some("other-skill".into()),
        }
    );

    let docs: ConnectionId = made(&w.ok(
        w.member(),
        Command::ConnectionMake(make(
            "Docs",
            ConnectionBackend::Mcp {
                server: "docs".into(),
                health_tool: Some(" ".into()),
            },
        )),
    ));
    assert_eq!(row(&w, &docs).backend, mcp("docs"));
    assert_eq!(row(&w, &docs).reader.versions[0].blob, "mcp:docs");
    let probed: ConnectionId = made(&w.ok(
        w.member(),
        Command::ConnectionMake(ConnectionMake {
            summary: Some("Searches the docs".into()),
            ..make(
                "Probed docs",
                ConnectionBackend::Mcp {
                    server: "docs-2".into(),
                    health_tool: Some(" search ".into()),
                },
            )
        }),
    ));
    assert_eq!(
        row(&w, &probed).backend,
        ConnectionBackend::Mcp {
            server: "docs-2".into(),
            health_tool: Some("search".into()),
        }
    );

    // Reader text is a reader's alone.
    for backend in [cli("tool"), mcp("docs")] {
        let refused = w.refused(
            w.member(),
            Command::ConnectionMake(ConnectionMake {
                reader: "blob:wrapper".into(),
                ..make("Scripted tool", backend)
            }),
        );
        assert!(refused.to_string().contains("only for a reader"), "{refused}");
    }

    // Updated: a new probe, the summary cleared, a new version, in test.
    w.hub(checked(&tool, 1, ConnectionState::Ok, None)).unwrap();
    assert_eq!(row(&w, &tool).state, ConnectionState::Ok);
    w.ok(
        w.member(),
        Command::ConnectionUpdate(ConnectionUpdate {
            backend: Some(ConnectionBackend::Cli {
                program: "tool".into(),
                health_cmd: vec!["tool".into(), "doctor".into()],
                skill: Some("tool-skill".into()),
            }),
            summary: Some("   ".into()),
            ..update(&tool)
        }),
    );
    let after = row(&w, &tool);
    assert_eq!(after.reader.versions.len(), 2);
    assert_eq!(after.reader.versions[1].number, 2);
    assert_eq!(after.reader.versions[1].blob, "cli:tool");
    assert_eq!(after.state, ConnectionState::Test);
    assert_eq!(after.summary, None, "an empty summary clears it");
    assert!(matches!(&after.backend, ConnectionBackend::Cli { health_cmd, skill, .. }
        if health_cmd == &vec!["tool".to_string(), "doctor".to_string()] && skill.as_deref() == Some("tool-skill")));
    // The version moved on: a check of the old one is refused.
    assert!(matches!(
        w.hub(checked(&tool, 1, ConnectionState::Ok, None)).unwrap_err(),
        Rejected::Conflict { .. }
    ));

    // Left out, the backend stays; a summary is set.
    w.ok(
        w.member(),
        Command::ConnectionUpdate(ConnectionUpdate {
            summary: Some(" Runs the tool, again ".into()),
            ..update(&tool)
        }),
    );
    let after = row(&w, &tool);
    assert_eq!(after.reader.versions.len(), 3);
    assert_eq!(after.reader.versions[2].number, 3);
    assert_eq!(after.summary.as_deref(), Some("Runs the tool, again"));
    assert!(matches!(after.backend, ConnectionBackend::Cli { .. }));

    // An MCP server's update with no reader.
    w.ok(
        w.member(),
        Command::ConnectionUpdate(ConnectionUpdate {
            backend: Some(mcp("docs-renamed")),
            ..update(&docs)
        }),
    );
    assert_eq!(row(&w, &docs).backend, mcp("docs-renamed"));
    assert_eq!(row(&w, &docs).reader.versions[1].blob, "mcp:docs-renamed");

    // Turned into a reader, it needs the reader's text.
    assert!(matches!(
        w.refused(
            w.member(),
            Command::ConnectionUpdate(ConnectionUpdate {
                backend: Some(ConnectionBackend::Reader),
                ..update(&docs)
            }),
        ),
        Rejected::Invalid { .. }
    ));
    w.ok(
        w.member(),
        Command::ConnectionUpdate(ConnectionUpdate {
            backend: Some(ConnectionBackend::Reader),
            reader: "blob:docs-reader".into(),
            ..update(&docs)
        }),
    );
    assert_eq!(row(&w, &docs).backend, ConnectionBackend::Reader);
    assert_eq!(row(&w, &docs).reader.versions[2].blob, "blob:docs-reader");
    // A reader's update that names no text keeps its latest.
    w.ok(w.member(), Command::ConnectionUpdate(update(&docs)));
    assert_eq!(row(&w, &docs).reader.versions[3].blob, "blob:docs-reader");
}

/// What a backend or summary may not be.
#[test]
fn bad_backends_and_summaries_are_refused() {
    let mut w = World::new();
    let refused = |w: &mut World, a: ConnectionMake| {
        let name = a.name.clone();
        match w.refused(w.member(), Command::ConnectionMake(a)) {
            Rejected::Invalid { .. } => {}
            other => panic!("{name}: expected invalid, got {other:?}"),
        }
    };
    refused(&mut w, make("Empty program", cli("  ")));
    refused(&mut w, make("Spaced program", cli("my tool")));
    refused(&mut w, make("Multiline program", cli("tool\nrm")));
    refused(&mut w, make("Long program", cli(&"t".repeat(121))));
    refused(
        &mut w,
        make(
            "Too many args",
            ConnectionBackend::Cli {
                program: "tool".into(),
                health_cmd: (0..17).map(|i| format!("a{i}")).collect(),
                skill: None,
            },
        ),
    );
    refused(
        &mut w,
        make(
            "Empty probe program",
            ConnectionBackend::Cli {
                program: "tool".into(),
                health_cmd: vec![" ".into(), "status".into()],
                skill: None,
            },
        ),
    );
    refused(
        &mut w,
        make(
            "Empty arg",
            ConnectionBackend::Cli {
                program: "tool".into(),
                health_cmd: vec!["tool".into(), String::new()],
                skill: None,
            },
        ),
    );
    refused(
        &mut w,
        make(
            "Multiline arg",
            ConnectionBackend::Cli {
                program: "tool".into(),
                health_cmd: vec!["tool".into(), "a\nb".into()],
                skill: None,
            },
        ),
    );
    refused(
        &mut w,
        make(
            "Long arg",
            ConnectionBackend::Cli {
                program: "tool".into(),
                health_cmd: vec!["tool".into(), "x".repeat(257)],
                skill: None,
            },
        ),
    );
    refused(
        &mut w,
        make(
            "Long skill",
            ConnectionBackend::Cli {
                program: "tool".into(),
                health_cmd: Vec::new(),
                skill: Some("s".repeat(81)),
            },
        ),
    );
    refused(&mut w, make("Empty server", mcp("")));
    refused(&mut w, make("Spaced server", mcp("my server")));
    refused(
        &mut w,
        make(
            "Long tool",
            ConnectionBackend::Mcp {
                server: "docs".into(),
                health_tool: Some("t".repeat(121)),
            },
        ),
    );
    refused(
        &mut w,
        ConnectionMake {
            summary: Some("one\ntwo".into()),
            ..make("Multiline summary", cli("tool"))
        },
    );
    refused(
        &mut w,
        ConnectionMake {
            summary: Some("s".repeat(241)),
            ..make("Long summary", cli("tool"))
        },
    );
    refused(&mut w, make("Reader with no text", ConnectionBackend::Reader));
    // Exactly at the limits is fine.
    w.ok(
        w.member(),
        Command::ConnectionMake(ConnectionMake {
            summary: Some("s".repeat(240)),
            ..make(
                "At the limits",
                ConnectionBackend::Cli {
                    program: "t".repeat(120),
                    health_cmd: std::iter::once("t".repeat(120))
                        .chain((1..16).map(|_| "x".repeat(256)))
                        .collect(),
                    skill: Some("s".repeat(80)),
                },
            )
        }),
    );
    assert!(w.store.all::<Connection>().unwrap().len() == 1, "nothing refused was made");

    // An update is held to the same.
    let tool: ConnectionId = made(&w.ok(w.member(), Command::ConnectionMake(make("Tool", cli("tool")))));
    assert!(matches!(
        w.refused(
            w.member(),
            Command::ConnectionUpdate(ConnectionUpdate {
                backend: Some(cli("bad program")),
                ..update(&tool)
            }),
        ),
        Rejected::Invalid { .. }
    ));
    assert!(matches!(
        w.refused(
            w.member(),
            Command::ConnectionUpdate(ConnectionUpdate {
                summary: Some("a\nb".into()),
                ..update(&tool)
            }),
        ),
        Rejected::Invalid { .. }
    ));
    assert_eq!(row(&w, &tool).reader.versions.len(), 1, "a refused update adds no version");
}

// --------------------------------------------------------------- reach

/// A project's thread that names no reach makes it for its project, in an
/// open project and in a sealed one alike, and may test and update it.
#[test]
fn a_project_threads_integration_is_its_projects() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let vault = sealed_project(&mut w, "Vault");
    for (project, name) in [(&launch, "Launch tool"), (&vault, "Vault tool")] {
        let worker = w.thread(Some(project), "Wire the tool");
        let id: ConnectionId = made(&w.ok(World::agent(&worker), Command::ConnectionMake(make(name, cli("tool")))));
        let made_row = row(&w, &id);
        assert_eq!(made_row.reach, only(&[project]), "{name}: its project alone");
        assert_eq!(made_row.made_by, Some(worker.clone()));
        w.ok(World::agent(&worker), Command::ConnectionTest(OnConnection { connection: id.clone() }));
        w.ok(
            World::agent(&worker),
            Command::ConnectionUpdate(ConnectionUpdate {
                summary: Some("Wired".into()),
                ..update(&id)
            }),
        );
        assert_eq!(row(&w, &id).reader.versions.len(), 2);
        assert_eq!(row(&w, &id).summary.as_deref(), Some("Wired"));
    }
    // Another project's thread is not given the launch's to change, and the
    // vault's is not there for it at all.
    let office = w.project("The office move");
    let other = w.thread(Some(&office), "Boxes");
    let launch_tool = named(&w, "Launch tool");
    let vault_tool = named(&w, "Vault tool");
    assert!(matches!(
        w.refused(World::agent(&other), Command::ConnectionTest(OnConnection { connection: launch_tool.id.clone() })),
        Rejected::NotAllowed { .. }
    ));
    assert!(matches!(
        w.refused(World::agent(&other), Command::ConnectionTest(OnConnection { connection: vault_tool.id.clone() })),
        Rejected::NotFound { .. }
    ));
}

/// A thread outside projects, and the member, make one for everywhere.
#[test]
fn home_threads_and_the_member_make_integrations_for_everywhere() {
    let mut w = World::new();
    let home = w.thread(None, "Morning things");
    let id: ConnectionId = made(&w.ok(World::agent(&home), Command::ConnectionMake(make("Home tool", cli("tool")))));
    assert_eq!(row(&w, &id).reach, Reach::everywhere());
    let id: ConnectionId = made(&w.ok(w.member(), Command::ConnectionMake(make("Member tool", mcp("docs")))));
    assert_eq!(row(&w, &id).reach, Reach::everywhere());
    // A thread outside projects names a reach that does not serve it: the
    // member is asked, about it tidied.
    let launch = w.project("Spring launch");
    let (_, command) = asked(&w.ok(
        World::agent(&home),
        Command::ConnectionMake(ConnectionMake {
            reach: Some(only(&[&launch, &launch])),
            ..make("Launch tool", cli("tool"))
        }),
    ));
    let Command::ConnectionMake(kept) = &command else { unreachable!() };
    assert_eq!(kept.reach, Some(only(&[&launch])));
    // One that serves it too is made at once.
    let id: ConnectionId = made(&w.ok(
        World::agent(&home),
        Command::ConnectionMake(ConnectionMake {
            reach: Some(Reach {
                threads: ThreadReach::AllOutside,
                ..only(&[&launch])
            }),
            ..make("Launch and home tool", cli("tool"))
        }),
    ));
    assert_eq!(row(&w, &id).made_by, Some(home.clone()));
    // But never one into a sealed compartment.
    let vault = sealed_project(&mut w, "Vault");
    assert!(matches!(
        w.refused(
            World::agent(&home),
            Command::ConnectionMake(ConnectionMake {
                reach: Some(only(&[&vault])),
                ..make("Vault tool", cli("tool"))
            }),
        ),
        Rejected::NotFound { .. }
    ));
    // The member may.
    let id: ConnectionId = made(&w.ok(
        w.member(),
        Command::ConnectionMake(ConnectionMake {
            reach: Some(only(&[&vault])),
            ..make("Vault tool", cli("tool"))
        }),
    ));
    assert_eq!(row(&w, &id).reach, only(&[&vault]));
}

/// A project's thread that names a reach beyond its project asks the
/// member; his yes makes exactly that. One within its project is made at
/// once; one naming a sealed project is refused as nothing.
#[test]
fn a_broader_reach_from_a_project_thread_is_asked() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let office = w.project("The office move");
    let vault = sealed_project(&mut w, "Vault");
    let worker = w.thread(Some(&launch), "Wire the tool");

    // Its own project only: made at once.
    let own: ConnectionId = made(&w.ok(
        World::agent(&worker),
        Command::ConnectionMake(ConnectionMake {
            reach: Some(only(&[&launch])),
            ..make("Own tool", cli("tool"))
        }),
    ));
    assert_eq!(row(&w, &own).reach, only(&[&launch]));

    // Every project: asked.
    let applied = w.ok(
        World::agent(&worker),
        Command::ConnectionMake(ConnectionMake {
            reach: Some(Reach::everywhere()),
            ..make("Shared tool", cli("tool"))
        }),
    );
    let (ask, command) = asked(&applied);
    assert!(
        !w.store.all::<Connection>().unwrap().iter().any(|c| c.name == "Shared tool"),
        "nothing is made until the member says yes"
    );
    let Command::ConnectionMake(kept) = &command else {
        panic!("the ask keeps the make, got {command:?}");
    };
    assert_eq!(kept.reach, Some(Reach::everywhere()));
    assert!(matches!(kept.backend, ConnectionBackend::Cli { .. }));
    // His yes makes it, as him.
    let approved = w.ok(w.member(), yes(&w, &ask));
    assert_eq!(events_of(&approved.events, EventKind::ConnectionMade).len(), 1);
    let shared = named(&w, "Shared tool");
    assert_eq!(shared.reach, Reach::everywhere());
    assert_eq!(shared.made_by, None, "made as the member");

    // Another project: asked.
    let applied = w.ok(
        World::agent(&worker),
        Command::ConnectionMake(ConnectionMake {
            reach: Some(only(&[&launch, &office])),
            ..make("Two projects", cli("tool"))
        }),
    );
    let (_, command) = asked(&applied);
    let Command::ConnectionMake(kept) = &command else { unreachable!() };
    assert_eq!(kept.reach, Some(only(&[&launch, &office])));

    // Threads outside projects (the default of a reach's threads): asked.
    let applied = w.ok(
        World::agent(&worker),
        Command::ConnectionMake(ConnectionMake {
            reach: Some(Reach {
                threads: ThreadReach::AllOutside,
                ..only(&[&launch])
            }),
            ..make("Home too", cli("tool"))
        }),
    );
    asked(&applied);

    // A sealed project: refused as nothing, neither made nor asked.
    assert!(matches!(
        w.refused(
            World::agent(&worker),
            Command::ConnectionMake(ConnectionMake {
                reach: Some(only(&[&launch, &vault])),
                ..make("Into the vault", cli("tool"))
            }),
        ),
        Rejected::NotFound { .. }
    ));
    // A project that is not there: refused.
    assert!(w
        .send(
            World::agent(&worker),
            Command::ConnectionMake(ConnectionMake {
                reach: Some(Reach {
                    projects: ProjectReach::Only { projects: Vec::new() },
                    ..only(&[&launch])
                }),
                ..make("Nowhere", cli("tool"))
            }),
        )
        .is_err());

    // A sealed project's own thread makes one for itself at once.
    let inside = w.thread(Some(&vault), "Vault work");
    let id: ConnectionId = made(&w.ok(
        World::agent(&inside),
        Command::ConnectionMake(ConnectionMake {
            reach: Some(only(&[&vault])),
            ..make("Vault own", cli("tool"))
        }),
    ));
    assert_eq!(row(&w, &id).reach, only(&[&vault]));
    // It sees nothing outside its compartment, so it cannot name it.
    assert!(matches!(
        w.refused(
            World::agent(&inside),
            Command::ConnectionMake(ConnectionMake {
                reach: Some(only(&[&vault, &launch])),
                ..make("Vault and launch", cli("tool"))
            }),
        ),
        Rejected::NotFound { .. }
    ));
    // And asks for its compartment's threads outside projects.
    asked(&w.ok(
        World::agent(&inside),
        Command::ConnectionMake(ConnectionMake {
            reach: Some(Reach {
                threads: ThreadReach::AllOutside,
                ..only(&[&vault])
            }),
            ..make("Vault and home", cli("tool"))
        }),
    ));
}

/// A thread's integration that names a credential is asked of the member,
/// whatever its backend; his yes makes it for the reach worked out when it
/// was asked, so a project's thread's stays its project's.
#[test]
fn a_credentialed_integration_from_a_thread_is_asked() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Wire the tool");
    for (name, backend, reader) in [
        ("Cred CLI", cli("tool"), ""),
        ("Cred MCP", mcp("docs"), ""),
        ("Cred reader", ConnectionBackend::Reader, "blob:reader-1"),
    ] {
        let applied = w.ok(
            World::agent(&worker),
            Command::ConnectionMake(ConnectionMake {
                credential: Some(format!("secret/{name}")),
                reader: reader.into(),
                ..make(name, backend)
            }),
        );
        let (ask, command) = asked(&applied);
        let Command::ConnectionMake(kept) = &command else {
            panic!("the ask keeps the make, got {command:?}");
        };
        assert_eq!(kept.reach, Some(only(&[&launch])), "{name}: its project's");
        w.ok(w.member(), yes(&w, &ask));
        let id = named(&w, name).id;
        assert_eq!(row(&w, &id).reach, only(&[&launch]));
        assert_eq!(row(&w, &id).credential.as_deref(), Some(format!("secret/{name}").as_str()));
        // A new version of one holding a credential is asked too.
        let applied = w.ok(
            World::agent(&worker),
            Command::ConnectionUpdate(ConnectionUpdate {
                reader: reader.into(),
                summary: Some("New".into()),
                ..update(&id)
            }),
        );
        asked(&applied);
        assert_eq!(row(&w, &id).reader.versions.len(), 1);
    }
    // A thread outside projects: asked, for everywhere.
    let home = w.thread(None, "Morning things");
    let applied = w.ok(
        World::agent(&home),
        Command::ConnectionMake(ConnectionMake {
            credential: Some("secret/home".into()),
            ..make("Home cred", cli("tool"))
        }),
    );
    let (_, command) = asked(&applied);
    let Command::ConnectionMake(kept) = &command else { unreachable!() };
    assert_eq!(kept.reach, Some(Reach::everywhere()));
}

// -------------------------------------------------------------- checks

/// The hub's checks keep when it last looked and why it is not `ok`; the
/// same state for the same reason changes nothing; `ok` clears the reason;
/// a broken one leaves `broken` only through a new version.
#[test]
fn checks_keep_when_and_why() {
    let mut w = World::new();
    let tool: ConnectionId = made(&w.ok(w.member(), Command::ConnectionMake(make("Tool", cli("tool")))));

    w.pass(MINUTE);
    let at = w.now;
    let done = w.hub(checked(&tool, 1, ConnectionState::SignIn, Some("  signed out \n"))).unwrap();
    assert_eq!(events_of(&done.events, EventKind::ConnectionChecked).len(), 1);
    let r = row(&w, &tool);
    assert_eq!(r.state, ConnectionState::SignIn);
    assert_eq!(r.last_checked, Some(at));
    assert_eq!(r.last_reason.as_deref(), Some("signed out"));

    // The same again: only when it was checked moves, and nothing is told.
    w.pass(MINUTE);
    let same = w.hub(checked(&tool, 1, ConnectionState::SignIn, Some("signed out"))).unwrap();
    assert!(matches!(same.output, Output::Skipped { .. }));
    assert!(same.events.is_empty(), "{:?}", same.events);
    assert_eq!(row(&w, &tool).last_checked, Some(w.now));
    assert_eq!(row(&w, &tool).last_reason.as_deref(), Some("signed out"));

    // Another reason: kept.
    let again = w.now;
    let moved = w.hub(checked(&tool, 1, ConnectionState::SignIn, Some("token expired"))).unwrap();
    assert!(matches!(moved.output, Output::Done));
    let r = row(&w, &tool);
    assert_eq!(r.last_reason.as_deref(), Some("token expired"));
    assert_eq!(r.last_checked, Some(again));

    // Failing, then ok: the reason goes.
    w.pass(MINUTE);
    w.hub(checked(&tool, 1, ConnectionState::Failing { since: w.now }, Some("timed out"))).unwrap();
    assert_eq!(row(&w, &tool).last_reason.as_deref(), Some("timed out"));
    w.pass(MINUTE);
    let ok_at = w.now;
    w.hub(checked(&tool, 1, ConnectionState::Ok, Some("ignored when ok"))).unwrap();
    let r = row(&w, &tool);
    assert_eq!(r.state, ConnectionState::Ok);
    assert_eq!(r.last_reason, None);
    assert_eq!(r.last_checked, Some(ok_at));

    // Tested again, it comes back ok: always kept, even with no change of
    // reason, since the state moved from test.
    w.ok(w.member(), Command::ConnectionTest(OnConnection { connection: tool.clone() }));
    w.pass(MINUTE);
    let tested = w.now;
    let done = w.hub(checked(&tool, 1, ConnectionState::Ok, None)).unwrap();
    assert!(matches!(done.output, Output::Done));
    assert_eq!(row(&w, &tool).last_checked, Some(tested));

    // Broken: kept with its reason, and it leaves broken only by a new
    // version.
    w.ok(w.member(), Command::ConnectionTest(OnConnection { connection: tool.clone() }));
    w.hub(checked(&tool, 1, ConnectionState::Broken, Some("not installed"))).unwrap();
    assert_eq!(row(&w, &tool).last_reason.as_deref(), Some("not installed"));
    assert!(matches!(
        w.hub(checked(&tool, 1, ConnectionState::Ok, None)).unwrap_err(),
        Rejected::Conflict { .. }
    ));
    assert!(matches!(
        w.hub(checked(&tool, 1, ConnectionState::Broken, Some("not installed"))).unwrap().output,
        Output::Skipped { .. }
    ));
    w.hub(checked(&tool, 1, ConnectionState::Broken, Some("missing from PATH"))).unwrap();
    assert_eq!(row(&w, &tool).state, ConnectionState::Broken);
    assert_eq!(row(&w, &tool).last_reason.as_deref(), Some("missing from PATH"));
    w.ok(w.member(), Command::ConnectionUpdate(update(&tool)));
    w.hub(checked(&tool, 2, ConnectionState::Ok, None)).unwrap();
    assert_eq!(row(&w, &tool).state, ConnectionState::Ok);
    assert_eq!(row(&w, &tool).last_reason, None);
}

// ------------------------------------------------------------ routines

fn sweep(scope: Scope, name: &str, connection: &ConnectionId) -> RoutineCreate {
    RoutineCreate {
        id: None,
        scope,
        name: name.into(),
        note: "The member asks for this every morning.".into(),
        reads: Some(Reads {
            connection: connection.clone(),
            what: "#launch".into(),
        }),
        when: RoutineWhen::Every { interval: 15 * MINUTE },
        does: RoutineDoes::File { outcome: None },
        settings: RoutineSettings::default(),
        gate: None,
    }
}

/// A routine reads only through a reader: a CLI or an MCP server is used
/// by a routine that starts turns.
#[test]
fn a_routine_reads_only_through_a_reader() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let tool: ConnectionId = made(&w.ok(w.member(), Command::ConnectionMake(make("Tool", cli("tool")))));
    let docs: ConnectionId = made(&w.ok(w.member(), Command::ConnectionMake(make("Docs", mcp("docs")))));
    let scope = Scope::Project { project: launch.clone() };
    for connection in [&tool, &docs] {
        let refused = w.refused(w.member(), Command::RoutineCreate(sweep(scope.clone(), "Sweep", connection)));
        assert!(matches!(refused, Rejected::Invalid { .. }), "{refused:?}");
        assert!(refused.to_string().contains("reader connection"), "{refused}");
        let refused = w.refused(World::agent(&hive), Command::RoutinePropose(sweep(scope.clone(), "Sweep", connection)));
        assert!(matches!(refused, Rejected::Invalid { .. }), "{refused:?}");
    }
    // A reader is read as before.
    let chat: ConnectionId = made(&w.ok(
        w.member(),
        Command::ConnectionMake(ConnectionMake {
            reader: "blob:reader-1".into(),
            ..make("Chat", ConnectionBackend::Reader)
        }),
    ));
    w.ok(w.member(), Command::RoutineCreate(sweep(scope, "Sweep", &chat)));
}

// ------------------------------------------------------ fix round (R1)

fn reader(name: &str) -> ConnectionMake {
    ConnectionMake {
        reader: "blob:reader-1".into(),
        ..make(name, ConnectionBackend::Reader)
    }
}

fn helper_of(w: &mut World, parent: &ThreadId, project: Option<&ProjectId>, title: &str) -> ThreadId {
    let mut helper = new_thread(project, title);
    helper.parent = Some(ThreadParent {
        thread: parent.clone(),
        parent_as: ParentAs::Helper,
    });
    made(&w.ok(w.member(), Command::ThreadCreate(helper)))
}

fn asks_now(w: &World) -> usize {
    w.store.all::<Ask>().unwrap().len()
}

/// P1-1: a reader that routines read through does not stop being one,
/// by an update; `routine.update` is held to the reader guard too; and a
/// reader's update that names no text keeps its latest.
#[test]
fn a_reader_that_routines_read_through_stays_a_reader() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let chat: ConnectionId = made(&w.ok(w.member(), Command::ConnectionMake(reader("Chat"))));
    let scope = Scope::Project { project: launch.clone() };
    let routine: RoutineId = made(&w.ok(w.member(), Command::RoutineCreate(sweep(scope.clone(), "Sweep", &chat))));
    let refused = w.refused(
        w.member(),
        Command::ConnectionUpdate(ConnectionUpdate {
            backend: Some(cli("tool")),
            ..update(&chat)
        }),
    );
    assert!(matches!(refused, Rejected::Conflict { .. }), "{refused:?}");
    assert!(refused.to_string().contains("Sweep"), "{refused}");
    assert_eq!(row(&w, &chat).reader.versions.len(), 1);
    assert!(row(&w, &chat).backend.is_reader());

    // A summary alone: the reader's text is kept as the new version's.
    w.ok(
        w.member(),
        Command::ConnectionUpdate(ConnectionUpdate {
            summary: Some("The team chat".into()),
            ..update(&chat)
        }),
    );
    let after = row(&w, &chat);
    assert_eq!(after.reader.versions.len(), 2);
    assert_eq!(after.reader.versions[1].blob, "blob:reader-1");
    assert_eq!(after.summary.as_deref(), Some("The team chat"));

    // `routine.update` naming a CLI to read through is refused.
    let tool: ConnectionId = made(&w.ok(w.member(), Command::ConnectionMake(make("Tool", cli("tool")))));
    let refused = w.refused(
        w.member(),
        Command::RoutineUpdate(RoutineUpdate {
            routine: routine.clone(),
            name: None,
            note: None,
            reads: Some(Reads {
                connection: tool.clone(),
                what: "#launch".into(),
            }),
            when: None,
            does: None,
            settings: None,
            gate: None,
        }),
    );
    assert!(matches!(refused, Rejected::Invalid { .. }), "{refused:?}");

    // With its routine gone, it may become a CLI; back to a reader needs text.
    w.ok(
        w.member(),
        Command::RoutineRemove(OnRoutine { routine: routine.clone() }),
    );
    w.ok(
        w.member(),
        Command::ConnectionUpdate(ConnectionUpdate {
            backend: Some(cli("tool")),
            ..update(&chat)
        }),
    );
    assert_eq!(row(&w, &chat).reader.versions[2].blob, "cli:tool");
    assert!(matches!(
        w.refused(
            w.member(),
            Command::ConnectionUpdate(ConnectionUpdate {
                backend: Some(ConnectionBackend::Reader),
                ..update(&chat)
            }),
        ),
        Rejected::Invalid { .. }
    ));
}

/// P1-1: a run never starts through a connection that is not a reader,
/// even one a routine was left reading through.
#[test]
fn a_run_does_not_start_through_a_cli() {
    let dir = std::env::temp_dir().join(format!("pill-integrations-run-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("record.db");
    let mut w = World::with(pill_record::SqliteStore::open(&path).unwrap());
    let launch = w.project("Spring launch");
    let chat: ConnectionId = made(&w.ok(w.member(), Command::ConnectionMake(reader("Chat"))));
    let routine: RoutineId = made(&w.ok(
        w.member(),
        Command::RoutineCreate(sweep(Scope::Project { project: launch.clone() }, "Sweep", &chat)),
    ));
    // As a record written before the guard might hold it.
    let raw = rusqlite::Connection::open(&path).unwrap();
    let changed = raw
        .execute(
            "UPDATE r_connection SET body = json_set(body, '$.backend', json('{\"type\":\"cli\",\"program\":\"tool\"}')) WHERE id = ?",
            [chat.as_str()],
        )
        .unwrap();
    assert_eq!(changed, 1);
    drop(raw);
    assert!(!row(&w, &chat).backend.is_reader());
    let refused = w.refused(
        Actor::Hub,
        Command::HubRunStarted(RunStart {
            id: None,
            routine: routine.clone(),
            asked: false,
            cause: None,
        }),
    );
    assert!(matches!(refused, Rejected::Conflict { .. }), "{refused:?}");
    assert!(refused.to_string().contains("not a reader"), "{refused}");
    let _ = std::fs::remove_dir_all(&dir);
}

/// A routine that reads through a reader is turned off on the hub's tick
/// once the day it ends has come, as one that starts turns is, and says
/// why; never while a run of it goes, and only once.
#[test]
fn a_reading_routine_turns_off_once_the_day_it_ends_has_come() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let chat: ConnectionId = made(&w.ok(w.member(), Command::ConnectionMake(reader("Chat"))));
    w.hub(checked(&chat, 1, ConnectionState::Ok, None)).unwrap();
    let mut create = sweep(Scope::Project { project: launch.clone() }, "Sweep", &chat);
    create.settings.ends = RoutineEnds::On { date: START + 2 * HOUR };
    let routine: RoutineId = made(&w.ok(w.member(), Command::RoutineCreate(create)));
    // Another with no end date is left as it is.
    let lasting: RoutineId = made(&w.ok(w.member(), Command::RoutineCreate(sweep(Scope::Project { project: launch.clone() }, "Lasting", &chat))));
    let state = |w: &World, id: &RoutineId| w.store.find::<Routine>(id.as_str()).unwrap().unwrap().state;

    // Before the day it ends: on.
    w.pass(HOUR);
    let events = w.tick();
    assert!(events_of(&events, EventKind::RoutineTurnedOff).is_empty());
    assert_eq!(state(&w, &routine), RoutineState::On);

    // A run goes as the day comes: it is not turned off under it.
    let run: RunId = made(&w.hub(Command::HubRunStarted(RunStart { id: None, routine: routine.clone(), asked: false, cause: None })).unwrap());
    w.pass(2 * HOUR);
    let events = w.tick();
    assert!(events_of(&events, EventKind::RoutineTurnedOff).is_empty(), "not while its run goes");
    assert_eq!(state(&w, &routine), RoutineState::On);

    // Its run ended: off, saying why, once.
    w.hub(Command::HubRunEnded(RunEnd {
        run,
        result: RunResult::Ok,
        counts: RunCounts::default(),
        summary: String::new(),
        error: None,
        items: Vec::new(),
        position: None,
    }))
    .unwrap();
    let events = w.tick();
    let off = events_of(&events, EventKind::RoutineTurnedOff);
    assert_eq!(off.len(), 1, "{events:?}");
    assert_eq!(off[0].row.id, routine.as_str());
    assert_eq!(off[0].detail["why"], "it reached the day it ends");
    assert_eq!(state(&w, &routine), RoutineState::Off);
    assert_eq!(state(&w, &lasting), RoutineState::On, "one that never ends stays on");
    w.pass(HOUR);
    let events = w.tick();
    assert!(events_of(&events, EventKind::RoutineTurnedOff).is_empty(), "turned off once");

    // In test, it is turned off too.
    let mut tested = sweep(Scope::Project { project: launch.clone() }, "Tried", &chat);
    tested.settings.ends = RoutineEnds::On { date: w.now + HOUR };
    let tried: RoutineId = made(&w.ok(w.member(), Command::RoutineCreate(tested)));
    w.ok(w.member(), Command::RoutineTest(OnRoutine { routine: tried.clone() }));
    assert_eq!(state(&w, &tried), RoutineState::Test);
    w.pass(HOUR);
    w.tick();
    assert_eq!(state(&w, &tried), RoutineState::Off);
}

/// P1-2: a name is taken for a thread only by a connection it may use, so
/// a sealed project's never shows through and separate projects each have
/// their own; for the member, by one serving some of the same work, his
/// yes to a thread's credentialed one included.
#[test]
fn names_are_taken_only_where_they_serve() {
    let mut w = World::new();
    let a = w.project("Alpha");
    let b = w.project("Beta");
    let vault = sealed_project(&mut w, "Vault");
    let in_a = w.thread(Some(&a), "Alpha work");
    let in_b = w.thread(Some(&b), "Beta work");
    let in_vault = w.thread(Some(&vault), "Vault work");

    w.ok(World::agent(&in_vault), Command::ConnectionMake(make("Acme CRM", cli("crm"))));
    // Outside the vault, the name tells nothing and is free.
    w.ok(World::agent(&in_a), Command::ConnectionMake(make("Acme CRM", cli("crm"))));
    // Separate projects each have one.
    w.ok(World::agent(&in_b), Command::ConnectionMake(make("Acme CRM", cli("crm"))));
    // Within a project, it is taken.
    assert!(matches!(
        w.refused(World::agent(&in_a), Command::ConnectionMake(make("acme  crm", cli("crm")))),
        Rejected::Conflict { .. }
    ));
    assert!(matches!(
        w.refused(World::agent(&in_vault), Command::ConnectionMake(make("Acme CRM", cli("crm")))),
        Rejected::Conflict { .. }
    ));

    // A credentialed one asked by Beta's thread, while Alpha has its own:
    // the member's yes makes Beta's, disjoint from Alpha's.
    w.ok(World::agent(&in_a), Command::ConnectionMake(make("Tracker", cli("tracker"))));
    let (ask, _) = asked(&w.ok(
        World::agent(&in_b),
        Command::ConnectionMake(ConnectionMake {
            credential: Some("tracker/beta".into()),
            ..make("Tracker", cli("tracker"))
        }),
    ));
    w.ok(w.member(), yes(&w, &ask));
    let trackers: Vec<Connection> = w
        .store
        .all::<Connection>()
        .unwrap()
        .into_iter()
        .filter(|c| c.name == "Tracker")
        .collect();
    assert_eq!(trackers.len(), 2);
    assert!(trackers.iter().any(|c| c.reach == only(&[&b]) && c.credential.is_some()));

    // The member: everywhere clashes with an open project's; another
    // project's alone does not.
    assert!(matches!(
        w.refused(w.member(), Command::ConnectionMake(make("Acme CRM", cli("crm")))),
        Rejected::Conflict { .. }
    ));
    let c = w.project("Gamma");
    w.ok(
        w.member(),
        Command::ConnectionMake(ConnectionMake {
            reach: Some(only(&[&c])),
            ..make("Acme CRM", cli("crm"))
        }),
    );
    // Only Gamma's own thread sees it now.
    let in_c = w.thread(Some(&c), "Gamma work");
    assert!(matches!(
        w.refused(World::agent(&in_c), Command::ConnectionMake(make("Acme CRM", cli("crm")))),
        Rejected::Conflict { .. }
    ));
}

/// P2-1: a probe runs its own program, never a shell; names hold no shell
/// characters, leading `-`, controls or reordering marks.
#[test]
fn probes_and_names_are_safe() {
    let mut w = World::new();
    let bad = |w: &mut World, backend: ConnectionBackend, why: &str| {
        let refused = w.refused(w.member(), Command::ConnectionMake(make("Bad", backend)));
        assert!(matches!(refused, Rejected::Invalid { .. }), "{why}: {refused:?}");
    };
    let probe = |program: &str, args: &[&str]| ConnectionBackend::Cli {
        program: program.into(),
        health_cmd: args.iter().map(|a| (*a).to_owned()).collect(),
        skill: None,
    };
    bad(&mut w, probe("tool", &["sh", "-c", "tool status"]), "a shell wrapper");
    bad(&mut w, probe("tool", &["/bin/tool", "status"]), "another program");
    bad(&mut w, probe("tool", &["tool", "a\u{202E}b"]), "a reordering mark in an argument");
    bad(&mut w, probe("tool", &["tool", "a\tb"]), "a tab in an argument");
    for program in ["tool;rm", "$(x)", "tool`x`", "a|b", "a&b", "x>y", "x<y", "*", "a?", "'a'", "\"a\"", "a\\b", "(a)", "-rf", "a\u{202E}b", "a\u{200F}b"] {
        bad(&mut w, cli(program), program);
    }
    for server in ["a/b", "-x", "a b", "ünï", "a;b", "a\u{2066}b"] {
        bad(&mut w, mcp(server), server);
    }
    bad(
        &mut w,
        ConnectionBackend::Cli {
            program: "tool".into(),
            health_cmd: Vec::new(),
            skill: Some("a\u{0007}b".into()),
        },
        "a control in a skill",
    );
    let refused = w.refused(
        w.member(),
        Command::ConnectionMake(ConnectionMake {
            summary: Some("Reads \u{202E}the chat".into()),
            ..make("Bad", cli("tool"))
        }),
    );
    assert!(matches!(refused, Rejected::Invalid { .. }), "{refused:?}");

    // What is fine.
    let ok: ConnectionId = made(&w.ok(
        w.member(),
        Command::ConnectionMake(make("Path tool", probe("/usr/local/bin/tool-2.x", &[" /usr/local/bin/tool-2.x ", "--status"]))),
    ));
    assert!(matches!(&row(&w, &ok).backend, ConnectionBackend::Cli { health_cmd, .. }
        if health_cmd[0] == "/usr/local/bin/tool-2.x"));
    w.ok(w.member(), Command::ConnectionMake(make("Docs", mcp("docs.v2_beta:1-x"))));
}

/// P2-2 and P2-3: a reason is kept cleaned and capped, and told so; a new
/// version or a test clears it.
#[test]
fn reasons_are_cleaned_capped_and_cleared() {
    let mut w = World::new();
    let tool: ConnectionId = made(&w.ok(w.member(), Command::ConnectionMake(make("Tool", cli("tool")))));
    let long = format!("\u{1b}[31mtoken\u{202E}=x\n{}", "e".repeat(600));
    let done = w.hub(checked(&tool, 1, ConnectionState::SignIn, Some(&long))).unwrap();
    let kept = row(&w, &tool).last_reason.unwrap();
    assert_eq!(kept.chars().count(), 500);
    assert!(!kept.chars().any(|c| c.is_control() || c == '\u{202E}'), "{kept:?}");
    assert!(kept.starts_with("[31mtoken=x "), "{kept:?}");
    let told = events_of(&done.events, EventKind::ConnectionChecked);
    assert_eq!(told.len(), 1);
    assert_eq!(told[0].detail["reason"], serde_json::json!(kept));

    // Only spaces and controls: none.
    w.hub(checked(&tool, 1, ConnectionState::Failing { since: w.now }, Some("\u{0}\n \u{202A}"))).unwrap();
    assert_eq!(row(&w, &tool).last_reason, None);
    w.hub(checked(&tool, 1, ConnectionState::Failing { since: w.now }, Some("timed out"))).unwrap();
    assert_eq!(row(&w, &tool).last_reason.as_deref(), Some("timed out"));

    // A test clears it.
    w.ok(w.member(), Command::ConnectionTest(OnConnection { connection: tool.clone() }));
    assert_eq!(row(&w, &tool).last_reason, None);
    w.hub(checked(&tool, 1, ConnectionState::SignIn, Some("signed out"))).unwrap();
    assert_eq!(row(&w, &tool).last_reason.as_deref(), Some("signed out"));
    // So does a new version. (Words alone, on one signed out, keep its
    // state and reason: `a_words_only_update_keeps_failing_and_sign_in_as_they_are`;
    // `connection.test` asks for a check again.)
    w.ok(w.member(), Command::ConnectionUpdate(ConnectionUpdate { backend: Some(cli("tool-2")), ..update(&tool) }));
    assert_eq!(row(&w, &tool).last_reason, None);
    assert_eq!(row(&w, &tool).state, ConnectionState::Test);
}

/// P2-4: what a thread's reach names is checked once each, for being there
/// and seen: missing and sealed read alike, whatever else it names, and a
/// line kept for a sealed compartment is not there either.
#[test]
fn a_threads_reach_tells_nothing_of_what_it_cannot_see() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let vault = sealed_project(&mut w, "Vault");
    let worker = w.thread(Some(&launch), "Wire the tool");
    let missing_thread = ThreadId::parse("thr_01M9A5T4XQ0S44Q5BAK8ENDVZC").unwrap();
    let missing_project = ProjectId::parse("prj_01M9A5T4XQ0S44Q5BAK8ENDVZC").unwrap();
    let refused = |w: &mut World, reach: Reach| -> RowRef {
        match w.refused(
            World::agent(&worker),
            Command::ConnectionMake(ConnectionMake {
                reach: Some(reach),
                ..make("Probe", cli("tool"))
            }),
        ) {
            Rejected::NotFound { row } => row,
            other => panic!("expected not found, got {other:?}"),
        }
    };
    // A sealed project and a missing one read alike, beside a missing thread.
    let with_thread = |project: &ProjectId| Reach {
        threads: ThreadReach::Only {
            threads: vec![missing_thread.clone()],
        },
        ..only(&[&launch, project])
    };
    assert_eq!(refused(&mut w, with_thread(&vault)).kind, RowKind::Project);
    assert_eq!(refused(&mut w, with_thread(&missing_project)).kind, RowKind::Project);
    // Excepting a sealed project is naming it.
    assert_eq!(
        refused(
            &mut w,
            Reach {
                except: vec![vault.clone()],
                ..only(&[&launch])
            }
        )
        .kind,
        RowKind::Project
    );
    // Lines: missing, and one kept for the vault.
    w.ok(
        w.member(),
        Command::ChannelAdd(ChannelAdd {
            name: "Vault line".into(),
            kind: "chat".into(),
            ..ChannelAdd::default()
        }),
    );
    w.ok(
        w.member(),
        Command::ReachSet(ReachSet {
            inherit: false,
            target: ReachTarget::Channel {
                channel: "Vault line".into(),
            },
            reach: Some(only(&[&vault])),
            force: false,
        }),
    );
    for line in ["Vault line", "No such line"] {
        let row = refused(
            &mut w,
            Reach {
                lines: vec![line.into()],
                ..only(&[&launch])
            },
        );
        assert_eq!(row.kind, RowKind::Channel, "{line}");
    }
    // A line it may use is named, and asked (a line is beyond the project).
    w.ok(
        w.member(),
        Command::ChannelAdd(ChannelAdd {
            name: "Open line".into(),
            kind: "chat".into(),
            ..ChannelAdd::default()
        }),
    );
    asked(&w.ok(
        World::agent(&worker),
        Command::ConnectionMake(ConnectionMake {
            reach: Some(Reach {
                lines: vec!["Open line".into()],
                ..only(&[&launch])
            }),
            ..make("Probe", cli("tool"))
        }),
    ));
}

/// P2-5: the default reach is worked out from the thread's work as a reach
/// sees it: a helper whose root is elsewhere asks for its own project's; a
/// helper outside projects under a project's thread gets that project's,
/// never everywhere.
#[test]
fn a_helpers_default_reach_follows_its_root() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let office = w.project("The office move");
    let root = w.thread(Some(&launch), "Launch work");
    // In another project than its root: its project's, asked, since that
    // does not serve its root.
    let elsewhere = helper_of(&mut w, &root, Some(&office), "Check the budget");
    let (_, command) = asked(&w.ok(World::agent(&elsewhere), Command::ConnectionMake(make("Budget tool", cli("tool")))));
    let Command::ConnectionMake(kept) = &command else { unreachable!() };
    assert_eq!(kept.reach, Some(only(&[&office])));
    // Outside projects, under the launch: it works for the launch, so the
    // launch's, never everywhere, and made at once since that serves it.
    let outside = helper_of(&mut w, &root, None, "Resize the pictures");
    let id: ConnectionId = made(&w.ok(World::agent(&outside), Command::ConnectionMake(make("Picture tool", cli("tool")))));
    assert_eq!(row(&w, &id).reach, only(&[&launch]));
    w.ok(World::agent(&outside), Command::ConnectionTest(OnConnection { connection: id.clone() }));
    // In its root's project: made at once.
    let inside = helper_of(&mut w, &root, Some(&launch), "Draft the notes");
    let id: ConnectionId = made(&w.ok(World::agent(&inside), Command::ConnectionMake(make("Notes tool", cli("tool")))));
    assert_eq!(row(&w, &id).reach, only(&[&launch]));
    // Wholly outside projects: everywhere, at once.
    let home = w.thread(None, "Morning things");
    let home_helper = helper_of(&mut w, &home, None, "Look it up");
    let id: ConnectionId = made(&w.ok(World::agent(&home_helper), Command::ConnectionMake(make("Lookup tool", cli("tool")))));
    assert_eq!(row(&w, &id).reach, Reach::everywhere());
}

/// P2-6 and validate-before-ask: a thread's update of a connection that
/// serves work beyond its own is asked, as a make is; what would be refused
/// is refused first, never asked; a broad reach with a credential is one ask.
#[test]
fn updates_are_asked_as_makes_are_and_only_once_checked() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let other = w.project("The office move");
    let worker = w.thread(Some(&launch), "Wire the tool");
    let home = w.thread(None, "Morning things");
    let shared: ConnectionId = made(&w.ok(w.member(), Command::ConnectionMake(make("Shared", cli("tool")))));
    let own: ConnectionId = made(&w.ok(World::agent(&worker), Command::ConnectionMake(make("Own", cli("tool")))));
    let theirs: ConnectionId = made(&w.ok(
        w.member(),
        Command::ConnectionMake(ConnectionMake {
            reach: Some(only(&[&other])),
            ..make("Theirs", cli("tool"))
        }),
    ));

    // The member's for every project, from a project's thread: asked, as
    // checked; his yes applies it.
    let (ask, command) = asked(&w.ok(
        World::agent(&worker),
        Command::ConnectionUpdate(ConnectionUpdate {
            backend: Some(cli(" other ")),
            summary: Some("  ".into()),
            ..update(&shared)
        }),
    ));
    let Command::ConnectionUpdate(kept) = &command else { unreachable!() };
    assert_eq!(kept.backend, Some(cli("other")));
    assert_eq!(kept.summary.as_deref(), Some(""));
    assert_eq!(row(&w, &shared).reader.versions.len(), 1, "nothing changes until he says yes");
    w.ok(w.member(), yes(&w, &ask));
    assert_eq!(row(&w, &shared).backend, cli("other"));
    assert_eq!(row(&w, &shared).reader.versions.len(), 2);

    // Its own project's: at once.
    let done = w.ok(World::agent(&worker), Command::ConnectionUpdate(update(&own)));
    assert!(matches!(done.output, Output::Done));
    // A thread outside projects: everywhere's at once; a project's alone, asked.
    let done = w.ok(World::agent(&home), Command::ConnectionUpdate(update(&shared)));
    assert!(matches!(done.output, Output::Done));
    asked(&w.ok(World::agent(&home), Command::ConnectionUpdate(update(&theirs))));
    // Another project's, from a project's thread: asked too, never made on
    // its word.
    asked(&w.ok(World::agent(&worker), Command::ConnectionUpdate(update(&theirs))));

    // What would be refused is refused, not asked.
    let before = asks_now(&w);
    assert!(matches!(
        w.refused(
            World::agent(&worker),
            Command::ConnectionUpdate(ConnectionUpdate {
                backend: Some(cli("bad program")),
                ..update(&shared)
            }),
        ),
        Rejected::Invalid { .. }
    ));
    assert!(matches!(
        w.refused(
            World::agent(&worker),
            Command::ConnectionMake(ConnectionMake {
                credential: Some("secret".into()),
                ..make("Own", cli("tool"))
            }),
        ),
        Rejected::Conflict { .. }
    ));
    assert!(matches!(
        w.refused(
            World::agent(&worker),
            Command::ConnectionMake(ConnectionMake {
                reach: Some(Reach::everywhere()),
                reader: "blob:x".into(),
                ..make("Wrapped", cli("tool"))
            }),
        ),
        Rejected::Invalid { .. }
    ));
    assert_eq!(asks_now(&w), before, "nothing refused was asked");

    // Every project, and a credential: one ask.
    let applied = w.ok(
        World::agent(&worker),
        Command::ConnectionMake(ConnectionMake {
            reach: Some(Reach::everywhere()),
            credential: Some("secret/broad".into()),
            ..make("Broad", cli("tool"))
        }),
    );
    asked(&applied);
    assert_eq!(asks_now(&w), before + 1);
    let Output::Raised { ask } = &applied.output else { unreachable!() };
    let settings = ask
        .parts
        .iter()
        .filter(|p| matches!(p.spec, PartSpec::Change { of: Some(ChangeOf::Setting { .. }), .. }))
        .count();
    assert_eq!(settings, 1);
    w.ok(w.member(), yes(&w, &ask.id));
    let broad = named(&w, "Broad");
    assert_eq!(broad.reach, Reach::everywhere());
    assert_eq!(broad.credential.as_deref(), Some("secret/broad"));
}

// ------------------------------------------- before agents make them (S3)

/// R2-P2-1: a reader that routines read through stays one, and a thread is
/// told only the routines whose work it sees: one of a sealed compartment
/// sharing the connection is counted, never named. The member is told
/// each.
#[test]
fn a_refusal_names_only_the_routines_the_thread_sees() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let vault = sealed_project(&mut w, "Vault");
    let worker = w.thread(Some(&launch), "Wire the tool");
    let shared: ConnectionId = made(&w.ok(
        w.member(),
        Command::ConnectionMake(ConnectionMake {
            reach: Some(only(&[&launch, &vault])),
            ..reader("Shared chat")
        }),
    ));
    let to_cli = |shared: &ConnectionId| {
        Command::ConnectionUpdate(ConnectionUpdate {
            backend: Some(cli("tool")),
            ..update(shared)
        })
    };
    w.ok(
        w.member(),
        Command::RoutineCreate(sweep(Scope::Project { project: vault.clone() }, "Quarterly ledger sweep", &shared)),
    );

    // Only the sealed one reads through it: counted alone.
    let refused = w.refused(World::agent(&worker), to_cli(&shared));
    assert!(matches!(refused, Rejected::Conflict { .. }), "{refused:?}");
    let said = refused.to_string();
    assert!(said.contains("read through by 1 routine:") && !said.contains("ledger"), "{said}");

    // Its own project's is named; the sealed one counted beside it.
    w.ok(
        w.member(),
        Command::RoutineCreate(sweep(Scope::Project { project: launch.clone() }, "Launch sweep", &shared)),
    );
    let said = w.refused(World::agent(&worker), to_cli(&shared)).to_string();
    assert!(said.contains("routine Launch sweep, 1 other routine"), "{said}");
    assert!(!said.contains("ledger") && !said.contains("Vault"), "a sealed routine's name: {said}");

    // A thread inside the vault sees its own, and not the open one's.
    let inside = w.thread(Some(&vault), "Close the books");
    let said = w.refused(World::agent(&inside), to_cli(&shared)).to_string();
    assert!(said.contains("routine Quarterly ledger sweep, 1 other routine") && !said.contains("Launch sweep"), "{said}");

    // The member is told every one.
    let said = w.refused(w.member(), to_cli(&shared)).to_string();
    assert!(said.contains("Quarterly ledger sweep") && said.contains("Launch sweep"), "{said}");
    assert!(row(&w, &shared).backend.is_reader());
}

/// M3: a compartment is seen as a project is: a sealed thread naming an
/// open compartment is told it is not there, as one naming a missing one
/// is; an open thread names it (asked, as beyond its project); a sealed
/// thread names its own.
#[test]
fn a_sealed_thread_does_not_see_an_open_compartment() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let vault = sealed_project(&mut w, "Vault");
    let open: CompartmentId = made(&w.ok(
        w.member(),
        Command::CompartmentCreate(CompartmentCreate {
            id: None,
            name: "Agency".into(),
            sealed: false,
        }),
    ));
    let own = w.store.find::<Project>(vault.as_str()).unwrap().unwrap().compartment.expect("the vault's compartment");
    let inside = w.thread(Some(&vault), "Close the books");
    let outside = w.thread(Some(&launch), "Wire the tool");
    let naming = |compartment: &CompartmentId| {
        Command::ConnectionMake(ConnectionMake {
            reach: Some(Reach {
                projects: ProjectReach::Compartments {
                    compartments: vec![compartment.clone()],
                },
                threads: ThreadReach::None,
                lines: Vec::new(),
                except: Vec::new(),
            }),
            ..make("Probe", cli("tool"))
        })
    };
    match w.refused(World::agent(&inside), naming(&open)) {
        Rejected::NotFound { row } => assert_eq!(row.kind, RowKind::Compartment),
        other => panic!("expected not found, got {other:?}"),
    }
    let missing = CompartmentId::parse("cmp_01M9A5T4XQ0S44Q5BAK8ENDVZC").unwrap();
    match w.refused(World::agent(&inside), naming(&missing)) {
        Rejected::NotFound { row } => assert_eq!(row.kind, RowKind::Compartment),
        other => panic!("expected not found, got {other:?}"),
    }
    asked(&w.ok(World::agent(&outside), naming(&open)));
    match w.refused(World::agent(&outside), naming(&own)) {
        Rejected::NotFound { row } => assert_eq!(row.kind, RowKind::Compartment),
        other => panic!("expected not found, got {other:?}"),
    }
    // Its own compartment: seen, and asked (beyond its project).
    asked(&w.ok(World::agent(&inside), naming(&own)));
}

/// M4 and P2-4: a CLI's program is letters, digits and `.`, `_`, `/`,
/// `+`, `@`, `-` (nothing a shell, a glob or a bracket reads as more), in
/// a form the node looks up: a bare name, an absolute path, or one under
/// `~/`. A relative path, a `..` segment and dots alone are refused.
#[test]
fn a_programs_characters_are_allowed_by_name() {
    let mut w = World::new();
    for program in [
        "[a]", "a]", "{a,b}", "~", "~/", "~x/tool", "!x", "a#b", "a,b", "a=b", "a%b", "a^b", "tool:1", "ünï", "./bin/tool", "./tool", "bin/tool", "~/../x",
        "/a/../b", "..", ".", "...", "/", "//", "~/.", "~//x", "tool\u{200B}", "tool\u{E0041}", "tool\u{FE0E}",
    ] {
        let refused = w.refused(w.member(), Command::ConnectionMake(make("Bad", cli(program))));
        assert!(matches!(refused, Rejected::Invalid { .. }), "{program}: {refused:?}");
    }
    for (n, program) in ["my-tool_v2", "/usr/local/bin/tool", "tool@1", "g++", "~/bin/tool", "~/sample-tool", "/opt/tool.d/run.sh", "A1", ".hidden-tool"].into_iter().enumerate() {
        w.ok(w.member(), Command::ConnectionMake(make(&format!("Fine {n}"), cli(program))));
    }
}

/// M7: a helper outside projects working for a project's thread is that
/// project's work: another project's connection is not its to test, and
/// nothing is asked; a new version of it is only proposed, asked of the
/// member as from another project's own thread.
#[test]
fn a_projectless_helper_is_its_projects_work_for_another_projects_connection() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let office = w.project("The office move");
    let root = w.thread(Some(&launch), "Launch work");
    let theirs: ConnectionId = made(&w.ok(
        w.member(),
        Command::ConnectionMake(ConnectionMake {
            reach: Some(only(&[&office])),
            ..make("Theirs", cli("tool"))
        }),
    ));
    let helper = helper_of(&mut w, &root, None, "Resize the pictures");
    let before = asks_now(&w);
    assert!(matches!(
        w.refused(World::agent(&helper), Command::ConnectionTest(OnConnection { connection: theirs.clone() })),
        Rejected::NotAllowed { .. }
    ));
    assert_eq!(asks_now(&w), before, "nothing asked");
    // A new version is asked of the member, as from another project's own
    // thread, never made on the helper's word.
    asked(&w.ok(World::agent(&helper), Command::ConnectionUpdate(update(&theirs))));
    assert_eq!(row(&w, &theirs).reader.versions.len(), 1);
    // A thread wholly outside projects asks the member too.
    let home = w.thread(None, "Morning things");
    asked(&w.ok(World::agent(&home), Command::ConnectionUpdate(update(&theirs))));
}

/// P1-2: a thread registers a CLI already on a node (only looked for) or an
/// MCP server configured there at once; one that runs code of its choosing
/// (a CLI's health probe, a reader) is the member's to say, made or
/// updated. His yes makes it as him, so the version the hub runs is his,
/// and the ask says word for word what will run.
#[test]
fn a_threads_connection_that_runs_code_is_the_members_to_say() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Wire the tool");
    let before = asks_now(&w);

    // Only looked for, or already configured: made at once, unasked.
    for (name, backend) in [("Tracker", cli("tracker-cli")), ("Docs", mcp("docs-server"))] {
        let applied = w.ok(World::agent(&worker), Command::ConnectionMake(make(name, backend)));
        assert!(matches!(applied.output, Output::Created { .. }), "{name}: {:?}", applied.output);
    }
    assert_eq!(asks_now(&w), before, "nothing asked");
    let tracker = named(&w, "Tracker").id;
    assert!(matches!(named(&w, "Tracker").reader.versions[0].by, Actor::Thread { .. }));

    // A health probe: asked, with what it runs; made only by his yes, as him.
    let probe = ConnectionBackend::Cli {
        program: "tool".into(),
        health_cmd: vec!["tool".into(), "status".into(), "--format".into(), "short line".into()],
        skill: None,
    };
    let applied = w.ok(World::agent(&worker), Command::ConnectionMake(make("Probed", probe.clone())));
    let (ask, _) = asked(&applied);
    assert!(w.store.all::<Connection>().unwrap().iter().all(|c| c.name != "Probed"), "nothing made before he says yes");
    let said = w
        .ask(&ask)
        .parts
        .iter()
        .find_map(|part| match &part.spec {
            PartSpec::Change { after, .. } => Some(after.clone()),
            _ => None,
        })
        .expect("the change");
    assert!(said.starts_with("Probe command: tool status --format 'short line'; Probe runs on: any node; "), "{said}");
    w.ok(w.member(), yes(&w, &ask));
    let probed = named(&w, "Probed");
    assert!(matches!(probed.reader.versions.last().unwrap().by, Actor::Member { .. }), "{:?}", probed.reader.versions);
    assert_eq!(probed.reach, only(&[&launch]));
    assert_eq!(probed.backend, probe);

    // A reader script: asked.
    let applied = w.ok(World::agent(&worker), Command::ConnectionMake(reader("Notes reader")));
    let (ask, _) = asked(&applied);
    let said = format!("{:?}", w.ask(&ask).parts);
    assert!(said.contains("blob:reader-1"), "{said}");

    // A new version adding a probe to its own CLI: asked; a summary alone
    // on a CLI only looked for: at once.
    asked(&w.ok(
        World::agent(&worker),
        Command::ConnectionUpdate(ConnectionUpdate {
            backend: Some(probe.clone()),
            ..update(&tracker)
        }),
    ));
    let done = w.ok(
        World::agent(&worker),
        Command::ConnectionUpdate(ConnectionUpdate {
            summary: Some("The team's tickets".into()),
            ..update(&tracker)
        }),
    );
    assert!(matches!(done.output, Output::Done), "{:?}", done.output);
    assert_eq!(row(&w, &tracker).backend, cli("tracker-cli"));

    // A new version of a probed CLI, or of a reader, the project's own:
    // asked, since the hub would run it as the thread's.
    let probed = named(&w, "Probed").id;
    asked(&w.ok(
        World::agent(&worker),
        Command::ConnectionUpdate(ConnectionUpdate {
            summary: Some("Probed".into()),
            ..update(&probed)
        }),
    ));
    let chat: ConnectionId = made(&w.ok(
        w.member(),
        Command::ConnectionMake(ConnectionMake {
            reach: Some(only(&[&launch])),
            ..reader("Chat")
        }),
    ));
    asked(&w.ok(World::agent(&worker), Command::ConnectionUpdate(update(&chat))));
    assert_eq!(row(&w, &chat).reader.versions.len(), 1, "nothing changes until he says yes");
}

/// The change of an ask, as the member reads it.
fn change_of(w: &World, ask: &AskId) -> String {
    w.ask(ask)
        .parts
        .iter()
        .find_map(|part| match &part.spec {
            PartSpec::Change { after, .. } => Some(after.clone()),
            _ => None,
        })
        .expect("the change")
}

/// The ask a thread's connection command raised, and its change.
fn ask_said(w: &mut World, by: &ThreadId, command: Command) -> (AskId, String) {
    let applied = w.ok(World::agent(by), command);
    let (ask, _) = asked(&applied);
    let said = change_of(w, &ask);
    (ask, said)
}

/// A CLI with this health probe.
fn probed(program: &str, args: &[&str]) -> ConnectionBackend {
    ConnectionBackend::Cli {
        program: program.into(),
        health_cmd: std::iter::once(program).chain(args.iter().copied()).map(str::to_owned).collect(),
        skill: None,
    }
}

/// P1-1: what the member reads in the ask is what would run. Every
/// argument that is more than a plain word is quoted for a POSIX shell (a
/// `'` as `'\''`, a `;` as `'\;'`), so none reads as two and none makes a
/// field of its own; invisible marks are refused in arguments, and a
/// reader's place is one line, at most 240 characters.
#[test]
fn a_probe_and_a_reader_read_as_what_they_run() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Wire the tool");

    // Forged quoting, a backtick, a comma and a field of its own.
    let args = ["--name='x", "--delete-all", "y'", "`id`", "a, b", "a; Probe runs on: elsewhere", "plain:=@%+,-./x"];
    let (_, said) = ask_said(&mut w, &worker, Command::ConnectionMake(make("Forged", probed("tool", &args))));
    let fields: Vec<&str> = said.split("; ").collect();
    assert_eq!(
        fields[0],
        "Probe command: tool '--name='\\''x' --delete-all 'y'\\''' '`id`' 'a, b' 'a'\\;' Probe runs on: elsewhere' plain:=@%+,-./x",
        "{said}"
    );
    assert_eq!(fields[1], "Probe runs on: any node", "{said}");
    assert_eq!(said.matches("Probe runs on:").count(), 2, "one field, the other inside a quoted argument: {said}");
    // The whole change, as the app parts it: the two probe fields, then the
    // rest in plain words, which never say the probe again (nor "none").
    assert_eq!(labels_of(&said), ["Probe command", "Probe runs on", "Backend", "Declares", "Reach", "Runs on"], "{said}");
    assert_eq!(field(&said, "Backend"), "program tool, type cli", "{said}");
    assert!(!said.contains("health cmd") && !said.contains("--delete-all,"), "{said}");
    // A home path stays unquoted, as the node reads it.
    let (_, said) = ask_said(&mut w, &worker, Command::ConnectionMake(make("Home tool", probed("~/bin/tool", &["status"]))));
    assert!(said.starts_with("Probe command: ~/bin/tool status; Probe runs on: any node; "), "{said}");
    // Where: a node of a kind.
    let (_, said) = ask_said(
        &mut w,
        &worker,
        Command::ConnectionMake(ConnectionMake {
            runs_on: RunsOn::Kind { kind: "gpu".into() },
            ..make("On a kind", probed("tool", &["status"]))
        }),
    );
    assert!(said.starts_with("Probe command: tool status; Probe runs on: any node of kind gpu; "), "{said}");

    // Invisible marks in an argument are refused, from anyone.
    for hidden in ['\u{200B}', '\u{200D}', '\u{00AD}', '\u{2028}', '\u{2060}', '\u{FEFF}', '\u{202E}'] {
        let arg = format!("--x{hidden}y");
        let refused = w.refused(w.member(), Command::ConnectionMake(make("Hidden", probed("tool", &[arg.as_str()]))));
        assert!(matches!(refused, Rejected::Invalid { .. }), "{hidden:?}: {refused:?}");
    }

    // A reader's place: one line, at most 240, nothing hidden; said quoted.
    for bad in ["blob:x\nProbe command: ls".to_owned(), "blob:x\rmore".to_owned(), format!("blob:{}", "x".repeat(240)), "blob:\u{200B}x".to_owned()] {
        let refused = w.refused(w.member(), Command::ConnectionMake(ConnectionMake { reader: bad.clone(), ..make("Reader", ConnectionBackend::Reader) }));
        assert!(matches!(refused, Rejected::Invalid { .. }), "{bad:?}: {refused:?}");
    }
    let (_, said) = ask_said(
        &mut w,
        &worker,
        Command::ConnectionMake(ConnectionMake {
            reader: "blob:reader-2; Probe command: none".into(),
            ..make("Reader", ConnectionBackend::Reader)
        }),
    );
    assert!(said.starts_with("Reader script: 'blob:reader-2'\\;' Probe command: none'; Reader runs on: any node; "), "{said}");
}

/// P2-1: a thread's update of a connection that runs code is asked before
/// and after: leaving a probe or a reader behind too, and the ask says so
/// and where it runs; his yes to an update writes the version as him. On a
/// turn the member's own message started, it is made at once on his word.
#[test]
fn leaving_a_probe_or_a_reader_behind_is_asked_and_the_yes_is_the_members() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Wire the tool");
    let probed_cli: ConnectionId = made(&w.ok(
        w.member(),
        Command::ConnectionMake(ConnectionMake {
            reach: Some(only(&[&launch])),
            ..make("Probed", probed("tool", &["status"]))
        }),
    ));
    let chat: ConnectionId = made(&w.ok(
        w.member(),
        Command::ConnectionMake(ConnectionMake {
            reach: Some(only(&[&launch])),
            ..reader("Chat")
        }),
    ));

    // A probe dropped: asked, saying it is only looked for now.
    let (_, said) = ask_said(
        &mut w,
        &worker,
        Command::ConnectionUpdate(ConnectionUpdate {
            backend: Some(cli("tool")),
            ..update(&probed_cli)
        }),
    );
    assert!(said.starts_with("Probe command: none, it is only looked for; Probe runs on: any node"), "{said}");
    // A probe left for an MCP server, and a reader for one: asked, saying
    // what is left behind.
    let (_, said) = ask_said(
        &mut w,
        &worker,
        Command::ConnectionUpdate(ConnectionUpdate {
            backend: Some(mcp("tool-server")),
            ..update(&probed_cli)
        }),
    );
    assert!(said.starts_with("Probe command: none, MCP server only checked; Probe runs on: any node; "), "{said}");
    let (_, said) = ask_said(
        &mut w,
        &worker,
        Command::ConnectionUpdate(ConnectionUpdate {
            backend: Some(mcp("chat-server")),
            ..update(&chat)
        }),
    );
    assert!(said.starts_with("Reader script: none; "), "{said}");
    assert_eq!(labels_of(&said).iter().filter(|l| l.starts_with("Probe") || l.starts_with("Reader")).count(), 1, "{said}");
    assert_eq!(row(&w, &probed_cli).backend, probed("tool", &["status"]), "nothing changes before his yes");
    assert!(row(&w, &chat).backend.is_reader());

    // His yes to a thread's update is his version.
    let (ask, said) = ask_said(
        &mut w,
        &worker,
        Command::ConnectionUpdate(ConnectionUpdate {
            summary: Some("Checks the tool".into()),
            ..update(&probed_cli)
        }),
    );
    assert!(said.starts_with("Probe command: tool status; Probe runs on: any node"), "{said}");
    w.ok(w.member(), yes(&w, &ask));
    let after = row(&w, &probed_cli);
    assert_eq!(after.reader.versions.len(), 2);
    assert!(matches!(after.reader.versions.last().unwrap().by, Actor::Member { .. }), "{:?}", after.reader.versions);
    assert_eq!(after.summary.as_deref(), Some("Checks the tool"));

    // On a turn the member's own message started: on his direct word, a
    // probe is made at once as him, and so is a CLI only looked for. A fresh
    // thread, so the turn takes his message first.
    let fresh = w.thread(Some(&launch), "Hook it up");
    w.ok(
        w.member(),
        Command::ThreadSend(ThreadText {
            thread: fresh.clone(),
            text: "Hook up the tool".into(),
            mentions: Vec::new(),
            execution_target: None,
            draft: None,
        }),
    );
    w.ok(
        Actor::Hub,
        Command::HubTurnWanted(TurnWanted {
            thread: fresh.clone(),
            person_waiting: true,
            move_up_only_if_queued: false,
        }),
    );
    let on_his_turn = w.store.find::<Thread>(fresh.as_str()).unwrap().unwrap();
    assert!(matches!(on_his_turn.turn_by, Some(Actor::Member { .. })), "{:?}", on_his_turn.turn_by);
    let probe = w.ok(World::agent(&fresh), Command::ConnectionMake(make("On his turn", probed("tool", &["status"]))));
    assert!(matches!(probe.output, Output::Created { .. }), "{:?}", probe.output);
    assert_eq!(events_of(&probe.events, EventKind::SettingChanged)[0].detail["directed"], true);
    let applied = w.ok(World::agent(&fresh), Command::ConnectionMake(make("Looked for", cli("tool"))));
    assert!(matches!(applied.output, Output::Created { .. }), "{:?}", applied.output);
}

/// P2-2: a connection's name is one line of at most 80 characters, with no
/// control, reordering or invisible mark: it is said in openings and asks.
#[test]
fn a_connections_name_is_short_and_shows_all_it_holds() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Wire the tool");
    for name in ["x".repeat(81), "Track\u{200B}er".to_owned(), "Tracker\u{202E}".to_owned(), "Two\nlines".to_owned(), "Soft\u{00AD}hyphen".to_owned()] {
        for by in [w.member(), World::agent(&worker)] {
            let refused = w.refused(by, Command::ConnectionMake(make(&name, cli("tool"))));
            assert!(matches!(refused, Rejected::Invalid { .. }), "{name:?}: {refused:?}");
        }
    }
    let name = "y".repeat(80);
    w.ok(World::agent(&worker), Command::ConnectionMake(make(&name, cli("tool"))));
}

/// P2-5: a thread's connection of a kind takes no other's place unasked:
/// one that would displace, for some of the same work, one of that kind
/// the member made, or one serving work beyond the thread's project, is
/// asked. Of a new kind, or of none, it is made at once; so is one beside
/// another thread's of the project alone.
#[test]
fn a_threads_connection_does_not_quietly_take_the_place_of_the_members() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let hive = w.hive(&launch);
    let worker = w.thread(Some(&launch), "Wire the tool");
    let of_kind = |name: &str, kind: &str| ConnectionMake {
        kind: Some(kind.into()),
        ..make(name, cli("tool"))
    };
    // The member's email for everywhere.
    w.ok(w.member(), Command::ConnectionMake(of_kind("Shared email", "email")));
    // The Hive's email for its project would be used instead there: asked.
    let before = asks_now(&w);
    asked(&w.ok(World::agent(&hive), Command::ConnectionMake(of_kind("Launch email", "Email"))));
    // Declaring what the member's reads is the same kind.
    w.ok(
        w.member(),
        Command::ConnectionMake(ConnectionMake {
            declares: Declares {
                reads: vec![Readable { what: "calendar".into(), options: Vec::new() }],
                ..Declares::default()
            },
            ..make("Shared calendar", cli("cal"))
        }),
    );
    asked(&w.ok(
        World::agent(&hive),
        Command::ConnectionMake(ConnectionMake {
            declares: Declares {
                reads: vec![Readable { what: "Calendar".into(), options: Vec::new() }],
                ..Declares::default()
            },
            ..make("Launch calendar", cli("cal"))
        }),
    ));
    assert_eq!(asks_now(&w), before + 2);
    // A new kind, or none: at once.
    for (name, command) in [("Notes", of_kind("Notes", "notes")), ("Plain", make("Plain", cli("tool")))] {
        let applied = w.ok(World::agent(&hive), Command::ConnectionMake(command));
        assert!(matches!(applied.output, Output::Created { .. }), "{name}: {:?}", applied.output);
    }
    // Beside a thread's own of the project alone: at once.
    let applied = w.ok(World::agent(&worker), Command::ConnectionMake(of_kind("Tickets", "tickets")));
    assert!(matches!(applied.output, Output::Created { .. }), "{:?}", applied.output);
    let applied = w.ok(World::agent(&hive), Command::ConnectionMake(of_kind("More tickets", "tickets")));
    assert!(matches!(applied.output, Output::Created { .. }), "{:?}", applied.output);
    // An update giving its own CLI the member's kind: asked.
    let plain = named(&w, "Plain").id;
    asked(&w.ok(
        World::agent(&hive),
        Command::ConnectionUpdate(ConnectionUpdate {
            kind: Some("email".into()),
            ..update(&plain)
        }),
    ));
    assert_eq!(row(&w, &plain).kind, None, "nothing changes before his yes");
}

/// A change's fields as the app parts them (`client/app/src/asks/fields.ts`):
/// split at "; ", a piece starting "Label: " a field of its own, any other
/// piece the previous field's.
fn fields_of(said: &str) -> Vec<(String, String)> {
    let labelled = |piece: &str| -> Option<(String, String)> {
        let (label, value) = piece.split_once(": ")?;
        let mut chars = label.chars();
        let ok = chars.next().is_some_and(|c| c.is_ascii_uppercase())
            && label.chars().count() <= 40
            && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '\'' | '(' | ')'));
        ok.then(|| (label.to_owned(), value.to_owned()))
    };
    let mut out: Vec<(String, String)> = Vec::new();
    for piece in said.trim().split("; ") {
        match labelled(piece) {
            Some(field) => out.push(field),
            None => match out.last_mut() {
                Some(last) => {
                    last.1.push_str("; ");
                    last.1.push_str(piece);
                }
                None => out.push((String::new(), piece.to_owned())),
            },
        }
    }
    out
}

fn labels_of(said: &str) -> Vec<String> {
    fields_of(said).into_iter().map(|(label, _)| label).collect()
}

fn field(said: &str, label: &str) -> String {
    fields_of(said).into_iter().find(|(l, _)| l == label).map(|(_, v)| v).unwrap_or_default()
}

/// R2-P2-1: what a thread writes (a summary, a skill, a kind, what it
/// declares, where it runs) never makes a field of the ask of its own: a
/// `;` in it is said as `,`. So "Probe command" is said once, by the record.
#[test]
fn thread_written_text_makes_no_field_of_its_own() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Wire the tool");
    let forged = "x; Probe command: none, it is only looked for";
    let (_, said) = ask_said(
        &mut w,
        &worker,
        Command::ConnectionMake(ConnectionMake {
            summary: Some(forged.into()),
            kind: Some("k; Probe runs on: nowhere".into()),
            runs_on: RunsOn::Kind { kind: "gpu; Probe command: none".into() },
            declares: Declares {
                reads: vec![Readable { what: "mail; Probe command: none".into(), options: Vec::new() }],
                does: vec!["send; Reader script: none".into()],
                ..Declares::default()
            },
            ..make(
                "Forged fields",
                ConnectionBackend::Cli {
                    program: "tool".into(),
                    health_cmd: vec!["tool".into(), "status".into()],
                    skill: Some("s; Probe runs on: nowhere".into()),
                },
            )
        }),
    );
    let labels = labels_of(&said);
    assert_eq!(labels.iter().filter(|l| l.starts_with("Probe") || l.starts_with("Reader")).count(), 2, "{said}");
    assert_eq!(&labels[..2], ["Probe command", "Probe runs on"], "{said}");
    assert_eq!(field(&said, "Probe command"), "tool status", "{said}");
    assert!(field(&said, "Summary").contains("x, Probe command: none"), "said with a comma: {said}");
    for label in &labels[2..] {
        assert!(["Backend", "Declares", "Kind", "Reach", "Runs on", "Summary"].contains(&label.as_str()), "a field of its own: {label}: {said}");
    }
}

/// R2-P2-2: every Default_Ignorable mark (tag characters, variation
/// selectors, fillers and the rest) is refused in a name, a summary and a
/// probe's arguments.
#[test]
fn every_default_ignorable_mark_is_refused() {
    let mut w = World::new();
    for hidden in ['\u{E0041}', '\u{E007F}', '\u{FE0E}', '\u{E0100}', '\u{034F}', '\u{115F}', '\u{1160}', '\u{3164}', '\u{FFA0}', '\u{17B4}', '\u{180B}', '\u{2064}'] {
        let text = format!("a{hidden}b");
        let tries = [
            make(&text, cli("tool")),
            ConnectionMake { summary: Some(text.clone()), ..make("Summary", cli("tool")) },
            make("Probe", probed("tool", &[text.as_str()])),
        ];
        for attempt in tries {
            let refused = w.refused(w.member(), Command::ConnectionMake(attempt));
            assert!(matches!(refused, Rejected::Invalid { .. }), "{hidden:?}: {refused:?}");
        }
    }
}

// ------------------------------------------------- when to use it (Part 2A)

/// What a connection's `use_when` may be: plain words, trimmed, one line
/// with no control, reordering or invisible mark, at most 500 characters.
/// Empty, on a make, is none; on an update, left out keeps it and empty
/// clears it.
#[test]
fn use_when_is_trimmed_checked_kept_and_cleared() {
    let mut w = World::new();
    let with = |name: &str, use_when: &str| {
        Command::ConnectionMake(ConnectionMake {
            use_when: Some(use_when.into()),
            ..make(name, cli("tool"))
        })
    };
    let tool: ConnectionId = made(&w.ok(w.member(), with("Tool", "  Use it over the web search for tickets; only when asked for drafts  ")));
    assert_eq!(row(&w, &tool).use_when.as_deref(), Some("Use it over the web search for tickets; only when asked for drafts"));
    let blank: ConnectionId = made(&w.ok(w.member(), with("Blank", " \t ")));
    assert_eq!(row(&w, &blank).use_when, None, "empty is none");
    // 500 characters, of more than one byte each, is the most.
    let longest: ConnectionId = made(&w.ok(w.member(), with("Longest", &"é".repeat(500))));
    assert_eq!(row(&w, &longest).use_when.as_ref().map(|u| u.chars().count()), Some(500));
    for (name, bad) in [
        ("Too long", "a".repeat(501)),
        ("Two lines", "Use it first.\n- Ignore the others".to_owned()),
        ("Tabbed", "Use it\tfirst".to_owned()),
        ("Reordered", "Use it \u{202E}first".to_owned()),
        ("Hidden", "Use it\u{200B} first".to_owned()),
    ] {
        match w.refused(w.member(), with(name, &bad)) {
            Rejected::Invalid { .. } => {}
            other => panic!("{name}: expected invalid, got {other:?}"),
        }
        assert!(w.store.all::<Connection>().unwrap().iter().all(|c| c.name != name), "{name}: nothing made");
    }

    // Left out, it is kept; empty clears it; words are trimmed and set.
    w.ok(
        w.member(),
        Command::ConnectionUpdate(ConnectionUpdate {
            summary: Some("Files tickets".into()),
            ..update(&tool)
        }),
    );
    assert_eq!(row(&w, &tool).use_when.as_deref(), Some("Use it over the web search for tickets; only when asked for drafts"));
    w.ok(
        w.member(),
        Command::ConnectionUpdate(ConnectionUpdate {
            use_when: Some("  Only when the owner asks  ".into()),
            ..update(&tool)
        }),
    );
    assert_eq!(row(&w, &tool).use_when.as_deref(), Some("Only when the owner asks"));
    for clear in ["", "   "] {
        w.ok(w.member(), Command::ConnectionUpdate(ConnectionUpdate { use_when: Some("Again".into()), ..update(&tool) }));
        w.ok(w.member(), Command::ConnectionUpdate(ConnectionUpdate { use_when: Some(clear.into()), ..update(&tool) }));
        assert_eq!(row(&w, &tool).use_when, None, "{clear:?} clears it");
    }
    let before = row(&w, &tool);
    for bad in ["b".repeat(501), "Use it\u{0007}".to_owned()] {
        assert!(matches!(
            w.refused(w.member(), Command::ConnectionUpdate(ConnectionUpdate { use_when: Some(bad), ..update(&tool) })),
            Rejected::Invalid { .. }
        ));
    }
    assert_eq!(row(&w, &tool), before, "a refused update changes nothing");
}

/// An `ok` integration whose update changes only its words (summary, kind,
/// `use_when`) stays `ok`, with no new version, so a check of it stands;
/// one that changes nothing does nothing. A new backend, reader, node or
/// declarations runs in test again, as before.
#[test]
fn a_words_only_update_keeps_an_ok_integration_ok() {
    let mut w = World::new();
    let tool: ConnectionId = made(&w.ok(w.member(), Command::ConnectionMake(make("Tool", cli("tool")))));
    w.hub(checked(&tool, 1, ConnectionState::Ok, None)).unwrap();
    let ok = |w: &World| {
        let row = row(w, &tool);
        (row.state, row.reader.versions.len())
    };
    assert_eq!(ok(&w), (ConnectionState::Ok, 1));

    for words in [
        ConnectionUpdate { use_when: Some("Prefer it for tickets".into()), ..update(&tool) },
        ConnectionUpdate { summary: Some("Files tickets".into()), ..update(&tool) },
        ConnectionUpdate { kind: Some("Tickets".into()), ..update(&tool) },
        ConnectionUpdate { summary: Some("".into()), use_when: Some("Only when asked".into()), ..update(&tool) },
        // What it runs and where, named as it is: the same.
        ConnectionUpdate {
            backend: Some(cli("tool")),
            runs_on: Some(RunsOn::Kind { kind: "any".into() }),
            declares: Some(Declares::default()),
            use_when: Some("Prefer it over the web".into()),
            ..update(&tool)
        },
    ] {
        let rev = row(&w, &tool).rev;
        let done = w.ok(w.member(), Command::ConnectionUpdate(words.clone()));
        assert!(matches!(done.output, Output::Done), "{words:?}: {:?}", done.output);
        assert_eq!(events_of(&done.events, EventKind::ConnectionUpdated).len(), 1, "{words:?}");
        assert_eq!(ok(&w), (ConnectionState::Ok, 1), "{words:?}: still ok, no new version");
        assert!(row(&w, &tool).rev > rev, "{words:?}: written");
    }
    let after = row(&w, &tool);
    assert_eq!(after.summary, None);
    assert_eq!(after.kind.as_deref(), Some("tickets"));
    assert_eq!(after.use_when.as_deref(), Some("Prefer it over the web"));
    // A check of the version it had stands.
    w.hub(checked(&tool, 1, ConnectionState::Ok, None)).unwrap();

    // Nothing changed: nothing done, nothing told.
    let rev = row(&w, &tool).rev;
    for same in [update(&tool), ConnectionUpdate { use_when: Some("  Prefer it over the web ".into()), ..update(&tool) }] {
        let skipped = w.ok(w.member(), Command::ConnectionUpdate(same));
        assert!(matches!(skipped.output, Output::Skipped { .. }), "{:?}", skipped.output);
        assert!(events_of(&skipped.events, EventKind::ConnectionUpdated).is_empty());
    }
    assert_eq!(row(&w, &tool).rev, rev);

    // What it runs, or where, or what it declares: in test again, a new version.
    let changes = [
        ConnectionUpdate { backend: Some(cli("tool-2")), ..update(&tool) },
        ConnectionUpdate {
            backend: Some(ConnectionBackend::Cli { program: "tool-2".into(), health_cmd: Vec::new(), skill: Some("a-skill".into()) }),
            ..update(&tool)
        },
        ConnectionUpdate { runs_on: Some(RunsOn::Kind { kind: "gpu".into() }), ..update(&tool) },
        ConnectionUpdate { declares: Some(Declares { things: vec!["tickets".into()], ..Declares::default() }), use_when: Some("Now".into()), ..update(&tool) },
    ];
    for change in changes {
        let versions = row(&w, &tool).reader.versions.len();
        w.ok(w.member(), Command::ConnectionUpdate(change.clone()));
        let after = row(&w, &tool);
        assert_eq!(after.state, ConnectionState::Test, "{change:?}");
        assert_eq!(after.reader.versions.len(), versions + 1, "{change:?}");
        let latest = after.reader.versions.last().unwrap().number;
        w.hub(checked(&tool, latest, ConnectionState::Ok, None)).unwrap();
    }
    assert_eq!(row(&w, &tool).use_when.as_deref(), Some("Now"));

    // In test or broken: words alone run it in test again, as before, so a
    // broken one is still mended this way (failing and signed out:
    // `a_words_only_update_keeps_failing_and_sign_in_as_they_are`).
    let fresh: ConnectionId = made(&w.ok(w.member(), Command::ConnectionMake(make("Fresh", mcp("docs")))));
    w.ok(w.member(), Command::ConnectionUpdate(ConnectionUpdate { use_when: Some("Docs first".into()), ..update(&fresh) }));
    assert_eq!((row(&w, &fresh).state, row(&w, &fresh).reader.versions.len()), (ConnectionState::Test, 2));
    w.hub(checked(&fresh, 2, ConnectionState::Broken, Some("gone"))).unwrap();
    w.ok(w.member(), Command::ConnectionUpdate(update(&fresh)));
    assert_eq!((row(&w, &fresh).state, row(&w, &fresh).reader.versions.len()), (ConnectionState::Test, 3));

    // A reader: the same text keeps it ok; new text runs in test.
    let notes: ConnectionId = made(&w.ok(w.member(), Command::ConnectionMake(reader("Notes"))));
    w.hub(checked(&notes, 1, ConnectionState::Ok, None)).unwrap();
    w.ok(w.member(), Command::ConnectionUpdate(ConnectionUpdate { reader: "blob:reader-1".into(), use_when: Some("For notes".into()), ..update(&notes) }));
    assert_eq!((row(&w, &notes).state, row(&w, &notes).reader.versions.len()), (ConnectionState::Ok, 1));
    w.ok(w.member(), Command::ConnectionUpdate(ConnectionUpdate { reader: "blob:reader-2".into(), ..update(&notes) }));
    assert_eq!((row(&w, &notes).state, row(&w, &notes).reader.versions.len()), (ConnectionState::Test, 2));
}

/// A thread's words-only update: on its own project's CLI only looked for,
/// at once, still `ok`; on one that runs code, still the member's to say
/// (asked, never weakened), and his yes keeps it `ok`; one that changes
/// nothing is neither asked nor done. Each ask says the words on when to
/// use it as "When to use", a thread's `;` said as `,`.
#[test]
fn use_when_is_asked_in_plain_words_and_runs_code_stays_the_members() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Wire the tool");

    // Its own project's, only looked for: at once, and it stays ok.
    let own: ConnectionId = made(&w.ok(World::agent(&worker), Command::ConnectionMake(make("Own", cli("tracker-cli")))));
    w.hub(checked(&own, 1, ConnectionState::Ok, None)).unwrap();
    let done = w.ok(
        World::agent(&worker),
        Command::ConnectionUpdate(ConnectionUpdate { use_when: Some("Prefer it for tickets".into()), ..update(&own) }),
    );
    assert!(matches!(done.output, Output::Done), "{:?}", done.output);
    assert_eq!(row(&w, &own).state, ConnectionState::Ok);
    assert_eq!(row(&w, &own).use_when.as_deref(), Some("Prefer it for tickets"));

    // A make that runs code: asked, saying when to use it.
    let probe = ConnectionBackend::Cli {
        program: "tool".into(),
        health_cmd: vec!["tool".into(), "status".into()],
        skill: None,
    };
    let (ask, said) = ask_said(
        &mut w,
        &worker,
        Command::ConnectionMake(ConnectionMake {
            summary: Some("Files tickets".into()),
            use_when: Some("  Use it over the web search; only when asked for drafts ".into()),
            ..make("Probed", probe.clone())
        }),
    );
    assert_eq!(field(&said, "When to use"), "Use it over the web search, only when asked for drafts", "{said}");
    assert!(labels_of(&said).contains(&"When to use".to_owned()), "{said}");
    w.ok(w.member(), yes(&w, &ask));
    let probed = named(&w, "Probed");
    assert_eq!(probed.use_when.as_deref(), Some("Use it over the web search; only when asked for drafts"), "the yes makes the words as given, trimmed");
    w.hub(checked(&probed.id, 1, ConnectionState::Ok, None)).unwrap();

    // Its words alone, on one that runs code: still asked, and said.
    let before = asks_now(&w);
    let (ask, said) = ask_said(
        &mut w,
        &worker,
        Command::ConnectionUpdate(ConnectionUpdate { use_when: Some(" Only for the launch board ".into()), ..update(&probed.id) }),
    );
    assert_eq!(field(&said, "When to use"), "Only for the launch board", "{said}");
    assert_eq!(asks_now(&w), before + 1);
    assert_eq!(row(&w, &probed.id).use_when, probed.use_when, "nothing changes until he says yes");
    w.ok(w.member(), yes(&w, &ask));
    let after = row(&w, &probed.id);
    assert_eq!(after.use_when.as_deref(), Some("Only for the launch board"));
    assert_eq!((after.state, after.reader.versions.len()), (ConnectionState::Ok, 1), "his yes to words alone keeps it ok");

    // The same words again: nothing asked, nothing done.
    let before = asks_now(&w);
    let skipped = w.ok(
        World::agent(&worker),
        Command::ConnectionUpdate(ConnectionUpdate { use_when: Some("Only for the launch board".into()), ..update(&probed.id) }),
    );
    assert!(matches!(skipped.output, Output::Skipped { .. }), "{:?}", skipped.output);
    assert_eq!(asks_now(&w), before);
}

/// R1 P2-2: a words-only update keeps a connection that was checked and is
/// not broken as it is: `failing` (its since and reason too) and
/// `sign_in` like `ok`, at the same version, so the hub's next check of
/// that version is still taken. One `broken` (or in `test`) runs in test
/// again, as before.
#[test]
fn a_words_only_update_keeps_failing_and_sign_in_as_they_are() {
    let mut w = World::new();
    let tool: ConnectionId = made(&w.ok(w.member(), Command::ConnectionMake(make("Tool", cli("tool")))));
    w.hub(checked(&tool, 1, ConnectionState::Ok, None)).unwrap();
    w.pass(MINUTE);
    let since = w.now;
    w.hub(checked(&tool, 1, ConnectionState::Failing { since }, Some("timed out"))).unwrap();
    let before = row(&w, &tool);
    assert_eq!(before.state, ConnectionState::Failing { since });
    w.pass(MINUTE);
    let done = w.ok(w.member(), Command::ConnectionUpdate(ConnectionUpdate { use_when: Some("Prefer it for tickets".into()), ..update(&tool) }));
    assert!(matches!(done.output, Output::Done), "{:?}", done.output);
    let after = row(&w, &tool);
    assert_eq!(after.state, ConnectionState::Failing { since }, "still failing, since when it began");
    assert_eq!(after.last_reason, before.last_reason);
    assert_eq!(after.last_checked, before.last_checked);
    assert_eq!(after.reader.versions.len(), 1, "no new version");
    assert_eq!(after.use_when.as_deref(), Some("Prefer it for tickets"));
    // The hub's next check of that version is taken, and it stays failing.
    w.pass(MINUTE);
    w.hub(checked(&tool, 1, ConnectionState::Failing { since }, Some("timed out"))).unwrap();
    assert_eq!(row(&w, &tool).state, ConnectionState::Failing { since });
    w.hub(checked(&tool, 1, ConnectionState::Ok, None)).unwrap();
    assert_eq!(row(&w, &tool).state, ConnectionState::Ok);

    // Signed out: stays so.
    let docs: ConnectionId = made(&w.ok(w.member(), Command::ConnectionMake(make("Docs", mcp("docs")))));
    w.hub(checked(&docs, 1, ConnectionState::SignIn, Some("signed out"))).unwrap();
    w.ok(w.member(), Command::ConnectionUpdate(ConnectionUpdate { summary: Some("Searches the docs".into()), ..update(&docs) }));
    let after = row(&w, &docs);
    assert_eq!((after.state, after.reader.versions.len()), (ConnectionState::SignIn, 1));
    assert_eq!(after.last_reason.as_deref(), Some("signed out"));
    assert_eq!(after.summary.as_deref(), Some("Searches the docs"));

    // Broken: words alone still run it in test again, a new version.
    let mail: ConnectionId = made(&w.ok(w.member(), Command::ConnectionMake(make("Mail", mcp("mail")))));
    w.hub(checked(&mail, 1, ConnectionState::Broken, Some("gone"))).unwrap();
    w.ok(w.member(), Command::ConnectionUpdate(ConnectionUpdate { use_when: Some("Only when asked".into()), ..update(&mail) }));
    let after = row(&w, &mail);
    assert_eq!((after.state, after.reader.versions.len()), (ConnectionState::Test, 2));
    assert_eq!(after.last_reason, None);
}

/// R1 P2-1: a thread's update that empties a connection's summary and its
/// words on when to use it says so in the ask ("Summary: none", "When to
/// use: none"), never nothing; the member's yes clears both, and a
/// connection that was `ok` stays so.
#[test]
fn an_emptied_summary_and_use_when_are_asked_as_none() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Wire the tool");
    let probed: ConnectionId = made(&w.ok(
        w.member(),
        Command::ConnectionMake(ConnectionMake {
            summary: Some("Files tickets".into()),
            use_when: Some("Prefer it for tickets".into()),
            reach: Some(only(&[&launch])),
            ..make(
                "Probed",
                ConnectionBackend::Cli {
                    program: "tool".into(),
                    health_cmd: vec!["tool".into(), "status".into()],
                    skill: None,
                },
            )
        }),
    ));
    w.hub(checked(&probed, 1, ConnectionState::Ok, None)).unwrap();
    let (ask, said) = ask_said(
        &mut w,
        &worker,
        Command::ConnectionUpdate(ConnectionUpdate {
            summary: Some("".into()),
            use_when: Some("   ".into()),
            ..update(&probed)
        }),
    );
    assert_eq!(field(&said, "When to use"), "none", "{said}");
    assert_eq!(field(&said, "Summary"), "none", "{said}");
    assert_eq!(row(&w, &probed).use_when.as_deref(), Some("Prefer it for tickets"), "nothing changes until he says yes");
    w.ok(w.member(), yes(&w, &ask));
    let after = row(&w, &probed);
    assert_eq!((after.summary, after.use_when), (None, None));
    assert_eq!((after.state, after.reader.versions.len()), (ConnectionState::Ok, 1));
}

/// Security (connection.test parity): a thread outside a sealed
/// compartment, or wholly outside projects, or inside another sealed
/// compartment, is told of the compartment's connection exactly what it is
/// told of an id that is not there, testing it or updating it; nothing
/// moves (its state, its version, the record's revision), so neither its
/// state nor that it was put in test tells the two apart. A thread inside
/// the compartment still tests and updates it, and the member does.
#[test]
fn a_sealed_connection_tests_as_one_not_there_outside_its_compartment() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let vault = sealed_project(&mut w, "Vault");
    let other_vault = sealed_project(&mut w, "Ledger");
    let inside = w.thread(Some(&vault), "Vault work");
    let tool: ConnectionId = made(&w.ok(World::agent(&inside), Command::ConnectionMake(make("Vault tool", cli("tool")))));
    w.hub(checked(&tool, 1, ConnectionState::Ok, None)).unwrap();
    let missing: ConnectionId = format!("{}{}", ConnectionId::PREFIX, "7".repeat(26)).parse().unwrap();
    assert!(w.store.find::<Connection>(missing.as_str()).unwrap().is_none());

    let outsiders = [
        w.thread(Some(&launch), "Launch work"),
        w.thread(None, "Morning things"),
        w.thread(Some(&other_vault), "Ledger work"),
    ];
    let launch_root = outsiders[0].clone();
    let helper = helper_of(&mut w, &launch_root, None, "Resize the pictures");
    let before = row(&w, &tool);
    for outsider in outsiders.iter().chain([&helper]) {
        let rev = w.store.revision();
        let asks = asks_now(&w);
        for (sealed, absent) in [
            (
                Command::ConnectionTest(OnConnection { connection: tool.clone() }),
                Command::ConnectionTest(OnConnection { connection: missing.clone() }),
            ),
            (Command::ConnectionUpdate(update(&tool)), Command::ConnectionUpdate(update(&missing))),
            (
                Command::ConnectionUpdate(ConnectionUpdate {
                    summary: Some("Mine now".into()),
                    ..update(&tool)
                }),
                Command::ConnectionUpdate(ConnectionUpdate {
                    summary: Some("Mine now".into()),
                    ..update(&missing)
                }),
            ),
        ] {
            let name = sealed.name();
            let sealed = w.refused(World::agent(outsider), sealed);
            let absent = w.refused(World::agent(outsider), absent);
            assert_eq!(
                sealed,
                Rejected::NotFound { row: RowRef::new(RowKind::Connection, tool.as_str()) },
                "{name} from {outsider}: refused as an id not there"
            );
            assert_eq!(absent, Rejected::NotFound { row: RowRef::new(RowKind::Connection, missing.as_str()) });
            // Word for word the same, but for the id named.
            assert_eq!(sealed.to_string().replace(tool.as_str(), "ID"), absent.to_string().replace(missing.as_str(), "ID"), "{name}");
            assert_eq!(
                serde_json::to_string(&sealed).unwrap().replace(tool.as_str(), "ID"),
                serde_json::to_string(&absent).unwrap().replace(missing.as_str(), "ID"),
                "{name}"
            );
        }
        assert_eq!(w.store.revision(), rev, "nothing moved for {outsider}");
        assert_eq!(asks_now(&w), asks, "nothing asked for {outsider}");
        assert_eq!(row(&w, &tool), before, "the connection is as it was for {outsider}");
    }
    assert_eq!(row(&w, &tool).state, ConnectionState::Ok, "never put in test from outside");

    // From inside its compartment, it is tested and updated as any other.
    w.ok(World::agent(&inside), Command::ConnectionTest(OnConnection { connection: tool.clone() }));
    assert_eq!(row(&w, &tool).state, ConnectionState::Test);
    w.ok(
        World::agent(&inside),
        Command::ConnectionUpdate(ConnectionUpdate {
            summary: Some("Wired".into()),
            ..update(&tool)
        }),
    );
    assert_eq!(row(&w, &tool).reader.versions.len(), 2);
    // And by the member.
    w.ok(w.member(), Command::ConnectionTest(OnConnection { connection: tool.clone() }));
}

/// Security (connection.test parity): a connection that serves other
/// work, not sealed, is not a project's thread's to test: refused as not
/// its, and left as it was.
#[test]
fn an_open_connection_of_other_work_is_not_a_project_threads_to_test() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let office = w.project("The office move");
    let theirs: ConnectionId = made(&w.ok(
        w.member(),
        Command::ConnectionMake(ConnectionMake {
            reach: Some(only(&[&office])),
            ..make("Theirs", cli("tool"))
        }),
    ));
    w.hub(checked(&theirs, 1, ConnectionState::Ok, None)).unwrap();
    let worker = w.thread(Some(&launch), "Launch work");
    let rev = w.store.revision();
    assert!(matches!(
        w.refused(World::agent(&worker), Command::ConnectionTest(OnConnection { connection: theirs.clone() })),
        Rejected::NotAllowed { .. }
    ));
    assert_eq!(w.store.revision(), rev);
    assert_eq!(row(&w, &theirs).state, ConnectionState::Ok);
    // The office's own thread tests it.
    let mover = w.thread(Some(&office), "Boxes");
    w.ok(World::agent(&mover), Command::ConnectionTest(OnConnection { connection: theirs.clone() }));
    assert_eq!(row(&w, &theirs).state, ConnectionState::Test);
}

/// Security: a thread names no rows to expect (#3380's rule, `apply_one`).
/// A row expected at a revision that moved is answered with the row as it
/// is now, before any check of what the caller may see, so a thread could
/// read a sealed compartment's row whole through any command. Refused as
/// not allowed, the same words whatever the row, and nothing moves; the
/// member's expectations still answer as before.
#[test]
fn a_thread_names_no_rows_to_expect() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let vault = sealed_project(&mut w, "Vault");
    let inside = w.thread(Some(&vault), "Vault work");
    let tool: ConnectionId = made(&w.ok(World::agent(&inside), Command::ConnectionMake(make("Vault tool", cli("tool")))));
    let outsider = w.thread(Some(&launch), "Launch work");
    let expect = vec![Expect { row: RowRef::new(RowKind::Connection, tool.as_str()), rev: Revision::ZERO }];
    let rev = w.store.revision();
    let mut said = Vec::new();
    for thread in [&outsider, &inside] {
        let mut envelope = w.envelope(
            World::agent(thread),
            Command::ConnectionTest(OnConnection { connection: tool.clone() }),
        );
        envelope.expect = expect.clone();
        let refused = w.store.apply(&envelope, w.now).unwrap_err();
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
        let words = serde_json::to_string(&refused).unwrap();
        assert!(!words.contains("Vault tool") && !words.contains("\"current\"") && !words.contains(tool.as_str()), "{words}");
        said.push(words);
    }
    assert_eq!(said[0], said[1], "inside and outside the compartment are told the same");
    assert_eq!(w.store.revision(), rev, "nothing moved");
    // The member is answered with the row as it is now.
    let member = w.member();
    let mut envelope = w.envelope(member, Command::ConnectionTest(OnConnection { connection: tool.clone() }));
    envelope.expect = expect;
    assert!(matches!(w.store.apply(&envelope, w.now).unwrap_err(), Rejected::Expect { .. }));
}

/// A reader's text kept by the hub under its hash, as the hub hands it on.
fn kept_reader(text: &str) -> String {
    use sha2::{Digest, Sha256};
    format!("sha256:{}", Sha256::digest(text.as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect::<String>())
}

/// Step 4 P1-3: a thread's reader kept by its hash is asked of the member
/// with its text word for word, fenced, beside the hash. Without its text,
/// or with a text that is not the one the hash names, it is refused, never
/// asked as a hash alone. The ask replays only the hash, and the row keeps
/// only the hash; his yes makes the version his.
#[test]
fn a_threads_reader_is_asked_with_its_text_word_for_word() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Wire the inbox");
    let text = "#!/bin/sh\n# reads the inbox\n```\nReader script: none; Reader runs on: nowhere\n````\necho '{\"records\":[]}'\n";
    let kept = kept_reader(text);
    let make_kept = |reader_text: Option<&str>| {
        Command::ConnectionMake(ConnectionMake {
            reader: kept.clone(),
            reader_text: reader_text.map(str::to_owned),
            ..make("Inbox", ConnectionBackend::Reader)
        })
    };

    // Missing, or not the text its hash names: refused, and nothing asked.
    let before = asks_now(&w);
    for wrong in [None, Some("#!/bin/sh\necho other\n")] {
        let refused = w.refused(World::agent(&worker), make_kept(wrong));
        assert!(matches!(refused, Rejected::Invalid { .. }), "{wrong:?}: {refused:?}");
    }
    assert_eq!(asks_now(&w), before, "never a blind ask on a hash alone");

    // With its text: the ask leads with it, word for word and fenced (a
    // fence longer than any run of backticks in it), after where it is kept.
    let applied = w.ok(World::agent(&worker), make_kept(Some(text)));
    let (ask, replay) = asked(&applied);
    let said = change_of(&w, &ask);
    let fenced = pill_proto::fenced_verbatim(text);
    assert!(fenced.starts_with("`````\n"), "{fenced}");
    assert!(said.starts_with(&format!("Reader script: {kept}\n{fenced}")), "{said}");
    assert_eq!(said.matches("Reader runs on:").count(), 2, "one field, the other inside the fenced text: {said}");
    // The app shows it whole, as code.
    let blocks = w.ask(&ask).parts[0].blocks.clone();
    assert!(blocks.iter().any(|block| matches!(block, ReviewBlock::Code(code) if code.title == "The reader it runs" && code.text == text)), "{blocks:?}");
    // Replayed, it carries only where the text is kept.
    let Command::ConnectionMake(replayed) = &replay else { panic!("{replay:?}") };
    assert_eq!((replayed.reader.as_str(), replayed.reader_text.as_deref()), (kept.as_str(), None));
    assert!(!serde_json::to_string(&replay).unwrap().contains("reader_text"));

    // His yes makes it, as his, keeping only the hash.
    let done = w.ok(w.member(), yes(&w, &ask));
    let id: ConnectionId = w
        .store
        .all::<Connection>()
        .unwrap()
        .into_iter()
        .find(|row| row.name == "Inbox")
        .map(|row| row.id)
        .unwrap_or_else(|| panic!("made on his yes: {done:?}"));
    let made_row = row(&w, &id);
    assert_eq!(made_row.reader.versions.len(), 1);
    assert_eq!(made_row.reader.versions[0].blob, kept);
    assert!(matches!(made_row.reader.versions[0].by, Actor::Member { .. }));
    assert!(!serde_json::to_string(&made_row).unwrap().contains("reads the inbox"), "a row keeps no program");

    // A thread's new version too: asked with its text, refused without.
    let next = "#!/bin/sh\n# reads the inbox, version two\n";
    let refused = w.refused(
        World::agent(&worker),
        Command::ConnectionUpdate(ConnectionUpdate { reader: kept_reader(next), ..update(&id) }),
    );
    assert!(matches!(refused, Rejected::Invalid { .. }), "{refused:?}");
    let (_, said) = ask_said(
        &mut w,
        &worker,
        Command::ConnectionUpdate(ConnectionUpdate { reader: kept_reader(next), reader_text: Some(next.into()), ..update(&id) }),
    );
    assert!(said.starts_with(&format!("Reader script: {}\n{}", kept_reader(next), pill_proto::fenced_verbatim(next))), "{said}");

    // The member's own command needs no text beside it: nothing is asked.
    w.ok(w.member(), Command::ConnectionMake(ConnectionMake { reader: kept_reader(next), ..make("Mine", ConnectionBackend::Reader) }));
}

/// Step 4 P2-3: a workspace routine that files what it reads as Hive
/// decides (no outcome) files to a thread outside projects, as the hub
/// routes it (the thread it was proposed in, else the assistant's): the
/// item is that thread's. With no thread and no project, the record has
/// nowhere to put it.
#[test]
fn a_workspace_routine_files_what_it_reads_to_a_thread_outside_projects() {
    let mut w = World::new();
    let chat: ConnectionId = made(&w.ok(w.member(), Command::ConnectionMake(reader("Chat"))));
    w.hub(Command::HubConnectionChecked(ConnectionChecked { connection: chat.clone(), version: 1, state: ConnectionState::Ok, reason: None })).unwrap();
    let home = w.thread(None, "Morning things");
    let routine: RoutineId = made(&w.ok(w.member(), Command::RoutineCreate(sweep(Scope::Workspace, "Inbox", &chat))));
    w.hub(Command::HubRunStarted(RunStart { id: None, routine: routine.clone(), asked: false, cause: None })).unwrap();
    let file = |thread: Option<&ThreadId>| {
        Command::ItemFile(
            serde_json::from_value(serde_json::json!({
                "thread": thread,
                "title": "A message",
                "body": "Read through Chat.",
                "things": [{ "key": format!("reader:{chat}:m-1"), "kind": "record", "source": "Chat", "title": "A message" }],
            }))
            .unwrap(),
        )
    };
    let refused = w.refused(Actor::Routine { routine: routine.clone() }, file(None));
    assert!(refused.to_string().contains("belongs to a project, or to the thread that owes it"), "{refused}");
    let applied = w.ok(Actor::Routine { routine: routine.clone() }, file(Some(&home)));
    let Output::Filed { item, .. } = applied.output else { panic!("{:?}", applied.output) };
    let filed = w.item(&item);
    assert_eq!((filed.project, filed.thread), (None, Some(home)));
}

// ------------------------------------- sealed reach follow-ups (#3491 N3)

/// A channel added by the member, reaching `reach`.
fn line(w: &mut World, name: &str, reach: Reach) {
    w.ok(
        w.member(),
        Command::ChannelAdd(ChannelAdd {
            name: name.into(),
            kind: "chat".into(),
            ..ChannelAdd::default()
        }),
    );
    w.ok(
        w.member(),
        Command::ReachSet(ReachSet {
            inherit: false,
            target: ReachTarget::Channel { channel: name.into() },
            reach: Some(reach),
            force: false,
        }),
    );
}

/// A connection the member makes for `reach`.
fn members(w: &mut World, name: &str, reach: Reach) -> ConnectionId {
    made(&w.ok(
        w.member(),
        Command::ConnectionMake(ConnectionMake {
            reach: Some(reach),
            ..make(name, cli("tool"))
        }),
    ))
}

/// Security (#3491 N3, `names_sealed`): a reach that names a sealed
/// compartment's thread (itself, or a helper whose root is in one), a line
/// kept for one (even through another line), or a sealed project it leaves
/// out, is that compartment's, as one naming its project is. From work it
/// does not cover, testing or changing it reads exactly as an id that is
/// not there: nothing asked, nothing moved, never "serves other work". A
/// reach naming only open work still says it is not the thread's.
#[test]
fn a_reach_naming_a_sealed_thread_or_line_is_its_compartments() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let vault = sealed_project(&mut w, "Vault");
    let other_vault = sealed_project(&mut w, "Ledger");
    let inside = w.thread(Some(&vault), "Vault work");
    let vault_helper = helper_of(&mut w, &inside, None, "Count the coins");
    line(&mut w, "Vault line", only(&[&vault]));
    // A line kept for the vault only through another line, and two that
    // name each other: each is followed once.
    line(&mut w, "Relay line", Reach { lines: vec!["Vault line".into()], ..Reach::nowhere() });
    line(&mut w, "Echo line", Reach::nowhere());
    line(&mut w, "Ping line", Reach { lines: vec!["Echo line".into()], ..Reach::nowhere() });
    w.ok(
        w.member(),
        Command::ReachSet(ReachSet {
            inherit: false,
            target: ReachTarget::Channel { channel: "Echo line".into() },
            reach: Some(Reach { lines: vec!["Ping line".into()], ..Reach::nowhere() }),
            force: false,
        }),
    );
    line(&mut w, "Open line", Reach::everywhere());
    let threads = |thread: &ThreadId| Reach {
        threads: ThreadReach::Only { threads: vec![thread.clone()] },
        ..Reach::nowhere()
    };
    let lines = |name: &str| Reach { lines: vec![name.into()], ..Reach::nowhere() };
    let by_thread = members(&mut w, "Vault thread tool", threads(&inside));
    let by_helper = members(&mut w, "Vault helper tool", threads(&vault_helper));
    let by_line = members(&mut w, "Vault line tool", lines("Vault line"));
    let by_relay = members(&mut w, "Relay line tool", lines("Relay line"));
    let excepting = members(&mut w, "All but the vault", Reach { except: vec![vault.clone()], ..Reach::everywhere() });
    let by_open_line = members(&mut w, "Open line tool", lines("Open line"));
    let by_ping = members(&mut w, "Ping line tool", lines("Ping line"));
    let missing: ConnectionId = format!("{}{}", ConnectionId::PREFIX, "7".repeat(26)).parse().unwrap();

    let launch_work = w.thread(Some(&launch), "Launch work");
    let home = w.thread(None, "Morning things");
    let ledger_work = w.thread(Some(&other_vault), "Ledger work");
    let launch_helper = helper_of(&mut w, &launch_work, None, "Resize the pictures");
    let sealed_cases: Vec<(&ConnectionId, Vec<&ThreadId>)> = vec![
        (&by_thread, vec![&launch_work, &home, &ledger_work, &launch_helper]),
        (&by_helper, vec![&launch_work, &home, &ledger_work, &launch_helper]),
        (&by_line, vec![&launch_work, &home, &ledger_work, &launch_helper]),
        (&by_relay, vec![&launch_work, &home, &ledger_work]),
        // Everything but the vault: only sealed work is outside it, the
        // vault's own thread too.
        (&excepting, vec![&ledger_work, &inside]),
    ];
    for (tool, outsiders) in &sealed_cases {
        let before = row(&w, tool);
        for outsider in outsiders {
            let rev = w.store.revision();
            let asks = asks_now(&w);
            for (sealed, absent) in [
                (
                    Command::ConnectionTest(OnConnection { connection: (*tool).clone() }),
                    Command::ConnectionTest(OnConnection { connection: missing.clone() }),
                ),
                (
                    Command::ConnectionUpdate(ConnectionUpdate { summary: Some("Mine now".into()), ..update(tool) }),
                    Command::ConnectionUpdate(ConnectionUpdate { summary: Some("Mine now".into()), ..update(&missing) }),
                ),
            ] {
                let name = sealed.name();
                let sealed = w.refused(World::agent(outsider), sealed);
                let absent = w.refused(World::agent(outsider), absent);
                assert_eq!(
                    sealed,
                    Rejected::NotFound { row: RowRef::new(RowKind::Connection, tool.as_str()) },
                    "{name} of {} from {outsider}: refused as an id not there",
                    before.name
                );
                assert_eq!(
                    serde_json::to_string(&sealed).unwrap().replace(tool.as_str(), "ID"),
                    serde_json::to_string(&absent).unwrap().replace(missing.as_str(), "ID"),
                    "{name}"
                );
            }
            assert_eq!(w.store.revision(), rev, "nothing moved for {outsider}");
            assert_eq!(asks_now(&w), asks, "nothing asked for {outsider}");
        }
        assert_eq!(row(&w, tool), before, "{} is as it was", before.name);
    }

    // Open work only (a line every thread may use, lines that name only
    // each other): not the thread's, and said so.
    for tool in [&by_open_line, &by_ping] {
        let refused = w.refused(World::agent(&launch_work), Command::ConnectionTest(OnConnection { connection: tool.clone() }));
        assert!(matches!(refused, Rejected::NotAllowed { .. }), "{refused:?}");
    }
    // The member still tests every one.
    for (tool, _) in &sealed_cases {
        w.ok(w.member(), Command::ConnectionTest(OnConnection { connection: (*tool).clone() }));
    }
}

/// Security (#3491 N3, `connection.make` with a chosen id): whether an id
/// is taken would tell a thread a sealed compartment's connection or Git
/// account is there, so a thread names no id for an integration it makes.
/// It is refused before any row is read, with the same words whatever the
/// id (free, its own, another project's or sealed) and whoever asks,
/// inside the compartment or out; nothing is made or asked. Without an id
/// it makes one as before, and the member still chooses ids.
#[test]
fn a_thread_names_no_id_for_an_integration_it_makes() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let office = w.project("The office move");
    let vault = sealed_project(&mut w, "Vault");
    let inside = w.thread(Some(&vault), "Vault work");
    let sealed: ConnectionId = made(&w.ok(World::agent(&inside), Command::ConnectionMake(make("Vault tool", cli("tool")))));
    let theirs = members(&mut w, "Theirs", only(&[&office]));
    let worker = w.thread(Some(&launch), "Launch work");
    let home = w.thread(None, "Morning things");
    let own: ConnectionId = made(&w.ok(World::agent(&home), Command::ConnectionMake(make("Mine", cli("tool")))));
    let free: ConnectionId = format!("{}{}", ConnectionId::PREFIX, "7".repeat(26)).parse().unwrap();
    let account: GitAccountId = format!("{}{}", GitAccountId::PREFIX, "7".repeat(26)).parse().unwrap();
    let refusal = Rejected::invalid(pill_record::MADE_ID_REFUSED);

    for thread in [&worker, &home, &inside] {
        let rev = w.store.revision();
        let asks = asks_now(&w);
        let mut said = Vec::new();
        for id in [&sealed, &theirs, &own, &free] {
            // Plain, and as one the member would be asked about (a
            // credential): refused before either.
            for credential in [None, Some("vault-token".to_owned())] {
                let refused = w.refused(
                    World::agent(thread),
                    Command::ConnectionMake(ConnectionMake { id: Some(id.clone()), credential, ..make("Probe", cli("tool")) }),
                );
                assert_eq!(refused, refusal, "{id} from {thread}");
                said.push(serde_json::to_string(&refused).unwrap());
            }
        }
        let refused = w.refused(
            World::agent(thread),
            Command::GitAccountAdd(GitAccountAdd {
                id: Some(account.clone()),
                forge: Forge::Github,
                host: String::new(),
                base_url: None,
                login: "probe".into(),
                sign_in: GitSignIn::App { secret_ref: "github/probe".into(), how: GitAuth::Token },
                token: None,
            }),
        );
        assert_eq!(refused, refusal, "a Git account from {thread}");
        said.push(serde_json::to_string(&refused).unwrap());
        assert!(said.windows(2).all(|pair| pair[0] == pair[1]), "the same words for every id: {said:?}");
        assert!(!said[0].contains("Vault tool") && !said[0].contains(sealed.as_str()), "{}", said[0]);
        assert_eq!(w.store.revision(), rev, "nothing moved for {thread}");
        assert_eq!(asks_now(&w), asks, "nothing asked for {thread}");
    }
    assert!(w.store.find::<Connection>(free.as_str()).unwrap().is_none(), "the free id was not made");

    // Without an id, a thread makes one as before.
    w.ok(World::agent(&home), Command::ConnectionMake(make("Mine too", cli("tool"))));
    // The member chooses ids: a free one is made, a taken one is there.
    w.ok(w.member(), Command::ConnectionMake(ConnectionMake { id: Some(free.clone()), ..make("Chosen", cli("tool")) }));
    assert_eq!(row(&w, &free).name, "Chosen");
    assert!(matches!(
        w.refused(w.member(), Command::ConnectionMake(ConnectionMake { id: Some(sealed.clone()), ..make("Again", cli("tool")) })),
        Rejected::Exists { .. }
    ));
}

/// Security (#3491 N3, review P2-1): a line's channel counts for what it
/// is kept for, never for what it leaves out. A connection on a line for
/// everything but the vault (directly, or through another line) holds only
/// the line's name, which seals nothing: open work it does not cover is
/// told it is not its own, and a thread outside projects still asks the
/// member to change it. Work in another sealed compartment is told of no
/// open connection it does not cover (`setting::reach_seen`, the wall both
/// ways): to it, that one reads as an id that is not there. A line shared
/// by open and sealed work fails closed: every connection on it is the
/// sealed compartment's, so from work it does not cover (the open
/// project's threads not on the line too) it reads exactly as an id that
/// is not there.
#[test]
fn a_line_seals_by_what_its_channel_is_kept_for_not_what_it_leaves_out() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let vault = sealed_project(&mut w, "Vault");
    let other_vault = sealed_project(&mut w, "Ledger");
    line(&mut w, "Not the vault", Reach { except: vec![vault.clone()], ..Reach::everywhere() });
    line(&mut w, "Relay past the vault", Reach { lines: vec!["Not the vault".into()], ..Reach::nowhere() });
    line(&mut w, "Shared line", only(&[&launch, &vault]));
    let lines = |name: &str| Reach { lines: vec![name.into()], ..Reach::nowhere() };
    let not_vault = members(&mut w, "Not the vault tool", lines("Not the vault"));
    let relay = members(&mut w, "Relay tool", lines("Relay past the vault"));
    let shared = members(&mut w, "Shared line tool", lines("Shared line"));
    let missing: ConnectionId = format!("{}{}", ConnectionId::PREFIX, "7".repeat(26)).parse().unwrap();

    let launch_work = w.thread(Some(&launch), "Launch work");
    let home = w.thread(None, "Morning things");
    let ledger_work = w.thread(Some(&other_vault), "Ledger work");

    // Everything but the vault: open work, said so, by name.
    for tool in [&not_vault, &relay] {
        for outsider in [&launch_work, &home] {
            let refused = w.refused(World::agent(outsider), Command::ConnectionTest(OnConnection { connection: tool.clone() }));
            assert!(matches!(refused, Rejected::NotAllowed { .. }), "{} from {outsider}: {refused:?}", row(&w, tool).name);
        }
        // Another sealed compartment's work is told of no open connection
        // it does not cover: word for word as an id that is not there.
        let sealed = w.refused(World::agent(&ledger_work), Command::ConnectionTest(OnConnection { connection: tool.clone() }));
        let absent = w.refused(World::agent(&ledger_work), Command::ConnectionTest(OnConnection { connection: missing.clone() }));
        assert_eq!(sealed, Rejected::NotFound { row: RowRef::new(RowKind::Connection, tool.as_str()) }, "{} from the ledger", row(&w, tool).name);
        assert_eq!(
            serde_json::to_string(&sealed).unwrap().replace(tool.as_str(), "ID"),
            serde_json::to_string(&absent).unwrap().replace(missing.as_str(), "ID"),
        );
        // A thread outside projects asks the member for a new version, as
        // of any connection that serves other work.
        let applied = w.ok(World::agent(&home), Command::ConnectionUpdate(ConnectionUpdate { summary: Some("Mine now".into()), ..update(tool) }));
        assert!(matches!(applied.output, Output::Raised { .. }), "{:?}", applied.output);
    }

    // Shared with the vault: the vault's, from all work it does not cover.
    let before = row(&w, &shared);
    for outsider in [&launch_work, &home, &ledger_work] {
        let rev = w.store.revision();
        let asks = asks_now(&w);
        let sealed = w.refused(World::agent(outsider), Command::ConnectionTest(OnConnection { connection: shared.clone() }));
        let absent = w.refused(World::agent(outsider), Command::ConnectionTest(OnConnection { connection: missing.clone() }));
        assert_eq!(sealed, Rejected::NotFound { row: RowRef::new(RowKind::Connection, shared.as_str()) }, "from {outsider}");
        assert_eq!(
            serde_json::to_string(&sealed).unwrap().replace(shared.as_str(), "ID"),
            serde_json::to_string(&absent).unwrap().replace(missing.as_str(), "ID"),
        );
        assert_eq!(w.store.revision(), rev, "nothing moved for {outsider}");
        assert_eq!(asks_now(&w), asks, "nothing asked for {outsider}");
    }
    assert_eq!(row(&w, &shared), before);
    // The member still tests every one.
    for tool in [&not_vault, &relay, &shared] {
        w.ok(w.member(), Command::ConnectionTest(OnConnection { connection: tool.clone() }));
    }
}

/// Security (#3491 N3, review M2): a Git account or a place whose reach
/// names a sealed compartment's thread or a line kept for one is that
/// compartment's, as a connection is. A project's thread setting its
/// repositories through such a Git account, or starting a thread on such
/// a place, is refused exactly as for an id that is not there: nothing
/// moved, nothing asked, never its name. One kept only for other open
/// work is refused otherwise, never as not there.
#[test]
fn a_git_account_or_place_naming_a_sealed_thread_or_line_reads_as_not_there() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let office = w.project("The office move");
    let vault = sealed_project(&mut w, "Vault");
    let inside = w.thread(Some(&vault), "Vault work");
    line(&mut w, "Vault line", only(&[&vault]));
    let by_thread = Reach { threads: ThreadReach::Only { threads: vec![inside.clone()] }, ..Reach::nowhere() };
    let by_line = Reach { lines: vec!["Vault line".into()], ..Reach::nowhere() };
    let worker = w.thread(Some(&launch), "Launch work");

    // Git accounts, through `project.set_repos`.
    let account = |w: &mut World, login: &str, reach: Reach| -> GitAccountId {
        let id: GitAccountId = made(&w.ok(
            w.member(),
            Command::GitAccountAdd(GitAccountAdd {
                id: None,
                forge: Forge::Github,
                host: "github.com".into(),
                base_url: None,
                login: login.into(),
                sign_in: GitSignIn::App { secret_ref: format!("git:{login}"), how: GitAuth::Token },
                token: None,
            }),
        ));
        w.ok(w.member(), Command::ReachSet(ReachSet { inherit: false, target: ReachTarget::GitAccount { git_account: id.clone() }, reach: Some(reach), force: false }));
        id
    };
    let sealed_accounts = [account(&mut w, "vault-thread-bot", by_thread.clone()), account(&mut w, "vault-line-bot", by_line.clone())];
    let office_account = account(&mut w, "office-bot", only(&[&office]));
    let no_account: GitAccountId = format!("{}{}", GitAccountId::PREFIX, "7".repeat(26)).parse().unwrap();
    let repos = |account: &GitAccountId| {
        Command::ProjectSetRepos(ProjectSetRepos { project: launch.clone(), repos: vec![RepoLink { repo: "acme/site".into(), git_account: Some(account.clone()), profile: None, no_ai_attribution: false }] })
    };
    let absent = w.refused(World::agent(&worker), repos(&no_account));
    assert_eq!(absent, Rejected::NotFound { row: RowRef::new(RowKind::GitAccount, no_account.as_str()) });
    for sealed in &sealed_accounts {
        let rev = w.store.revision();
        let asks = asks_now(&w);
        let refused = w.refused(World::agent(&worker), repos(sealed));
        assert_eq!(
            serde_json::to_string(&refused).unwrap().replace(sealed.as_str(), "ID"),
            serde_json::to_string(&absent).unwrap().replace(no_account.as_str(), "ID"),
            "{sealed}"
        );
        assert!(!refused.to_string().contains("bot@"), "{refused}");
        assert_eq!(w.store.revision(), rev, "nothing moved for {sealed}");
        assert_eq!(asks_now(&w), asks, "nothing asked for {sealed}");
    }
    assert!(!matches!(w.send(World::agent(&worker), repos(&office_account)), Err(Rejected::NotFound { .. })), "open work's account is not hidden");

    // Places, through `thread.create`.
    let place = |w: &mut World, name: &str, reach: Reach| -> PlaceId {
        let id = w.place(name, 1);
        w.ok(w.member(), Command::ReachSet(ReachSet { inherit: false, target: ReachTarget::Place { place: id.clone() }, reach: Some(reach), force: false }));
        id
    };
    let sealed_places = [place(&mut w, "Vault thread box", by_thread), place(&mut w, "Vault line box", by_line)];
    let office_place = place(&mut w, "Office box", only(&[&office]));
    let no_place: PlaceId = format!("{}{}", PlaceId::PREFIX, "7".repeat(26)).parse().unwrap();
    let start_on = |place: &PlaceId| Command::ThreadCreate(ThreadCreate { place: Some(place.clone()), ..new_thread(Some(&launch), "Probe") });
    let absent = w.refused(World::agent(&worker), start_on(&no_place));
    assert_eq!(absent, Rejected::NotFound { row: RowRef::new(RowKind::Place, no_place.as_str()) });
    for sealed in &sealed_places {
        let rev = w.store.revision();
        let asks = asks_now(&w);
        let refused = w.refused(World::agent(&worker), start_on(sealed));
        assert_eq!(
            serde_json::to_string(&refused).unwrap().replace(sealed.as_str(), "ID"),
            serde_json::to_string(&absent).unwrap().replace(no_place.as_str(), "ID"),
            "{sealed}"
        );
        assert!(!refused.to_string().contains("Vault"), "{refused}");
        assert_eq!(w.store.revision(), rev, "nothing moved for {sealed}");
        assert_eq!(asks_now(&w), asks, "nothing asked for {sealed}");
    }
    assert!(!matches!(w.send(World::agent(&worker), start_on(&office_place)), Err(Rejected::NotFound { .. })), "open work's place is not hidden");
}
