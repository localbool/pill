//! The first things a store must do.

use pill_proto::command::*;
use pill_proto::*;
use pill_record::{RecordStore, SqliteStore};

fn store() -> (SqliteStore, Actor) {
    let mut store = SqliteStore::in_memory().unwrap();
    let owner = store.init("Spring launch", "Ada", 1_000).unwrap();
    (store, Actor::Member { member: owner })
}

#[test]
fn a_new_store_holds_a_workspace_its_owner_and_the_built_in_roles_at_revision_one() {
    let (store, _) = store();
    assert_eq!(store.revision(), Revision(1));
    let workspace: Workspace = store.find(WORKSPACE_KEY).unwrap().unwrap();
    assert_eq!(workspace.name, "Spring launch");
    assert_eq!(store.all::<Member>().unwrap().len(), 1);
    // The system's own work is done by five roles, each with no model yet.
    let mut roles = store.all::<Role>().unwrap();
    roles.sort_by_key(|role| {
        role.built_in
            .map(|job| SystemJob::ALL.iter().position(|j| *j == job))
    });
    let names: Vec<&str> = roles.iter().map(|role| role.name.as_str()).collect();
    assert_eq!(
        names,
        ["judge", "recall", "transcription", "titles", "cleanup"]
    );
    assert!(roles.iter().all(|role| role.scope == Scope::Workspace
        && role.model.is_none()
        && role.rev == Revision(1)));
}

#[test]
fn a_command_changes_the_record_and_returns_the_next_revision() {
    let (mut store, owner) = store();
    let applied = store
        .apply(
            &Envelope::new(
                "c1",
                owner,
                Command::ProjectCreate(ProjectCreate {
                    id: None,
                    name: "Launch".into(),
                    icon: None,
                    description: None,
                    metadata: None,
                    setup_thread: None,
                    rank: None,
                    hive: None,
                    workhorse: None,
                }),
            ),
            2_000,
        )
        .unwrap();
    assert_eq!(applied.revision, Revision(2));
    // The project, the two roles it starts with, its fixed Rules page,
    // then its Project setup discussion and the hub's opening queued in it.
    let kinds: Vec<EventKind> = applied.events.iter().map(|e| e.kind).collect();
    assert_eq!(kinds[..4], [EventKind::ProjectCreated, EventKind::RoleCreated, EventKind::RoleCreated, EventKind::WikiWritten], "{kinds:?}");
    assert_eq!(kinds[4], EventKind::ThreadCreated, "{kinds:?}");
    assert!(kinds[5..].contains(&EventKind::ThreadMessageQueued), "{kinds:?}");
    let Output::Created { row } = applied.output else {
        panic!("a project was not created");
    };
    let project: Project = store.find(&row.id).unwrap().unwrap();
    assert_eq!(project.name, "Launch");
    assert_eq!(project.rev, Revision(2));
    assert_eq!(project.created_rev, Revision(2));
}

#[test]
fn a_command_that_is_not_built_yet_says_so() {
    let (mut store, owner) = store();
    let refused = store
        .apply(
            &Envelope::new(
                "c1",
                owner,
                Command::ProviderInstall(ProviderInstall {
                    name: "a provider".into(),
                    settings: serde_json::Value::Null,
                }),
            ),
            2_000,
        )
        .unwrap_err();
    assert_eq!(
        refused,
        Rejected::NotYet {
            command: "provider.install".into()
        }
    );
    assert_eq!(store.revision(), Revision(1));
}
