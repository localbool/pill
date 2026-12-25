//! One silence timeout: Stuck if silent for, a project setting, with a
//! role's own under the same name. The duplicate that rode on the gates is
//! gone, and a value written under the old name is read as the new.
//!
//! Run with `cargo test -p pill-record --test channels silence::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use proptest::prelude::*;

fn set(project: &ProjectId, minutes: Option<u32>) -> Command {
    Command::ProjectSetStuckIfSilent(ProjectSetStuckIfSilent {
        project: project.clone(),
        minutes,
    })
}

fn role_update(role: &RoleId, minutes: Option<u32>, clear: bool) -> Command {
    Command::RoleUpdate(RoleUpdate {
        role: role.clone(),
        name: None,
        model: None,
        harness: None,
        effort: None,
        fallbacks: None,
        picks_up: None,
        may_decide: None,
        may_use: None,
        drafts_outward: None,
        asks_first: None,
        at_once: None,
        compact: None,
        text: None,
        stuck_if_silent: minutes,
        clear: if clear {
            vec![RoleField::StuckIfSilent]
        } else {
            Vec::new()
        },
        auto_dispatch: None,
        reads_only: None,
        target: None,
        context_window: None,
        auto_compact_cold_over: None,
        auto_rotate_over: None,
        prompt_cache_ttl: None,
        speed: None,
        source: None,
    })
}

fn project(w: &World, id: &ProjectId) -> Project {
    w.store.find::<Project>(id.as_str()).unwrap().unwrap()
}

fn role(w: &World, id: &RoleId) -> Role {
    w.store.find::<Role>(id.as_str()).unwrap().unwrap()
}

/// The project says 20 minutes; the reviewer role says 45 for its own
/// threads; cleared, the project's holds again, and with neither, the
/// hub's own.
#[test]
fn stuck_if_silent_is_the_projects_or_its_roles_own() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let reviewer = w.role("reviewer", |role| role.stuck_if_silent = Some(45));
    let workhorse = w.project_role(&launch, ProjectRole::Workhorse);
    assert_eq!(project(&w, &launch).settings.stuck_if_silent, None);
    let done = w.ok(w.member(), set(&launch, Some(20)));
    assert_eq!(
        events_of(&done.events, EventKind::ProjectStuckIfSilentSet)[0].detail["minutes"],
        20
    );
    assert!(matches!(
        w.ok(w.member(), set(&launch, Some(20))).output,
        Output::Skipped { .. }
    ));
    let p = project(&w, &launch);
    assert_eq!(
        stuck_if_silent(Some(&p), Some(&role(&w, &reviewer))),
        Some(45)
    );
    assert_eq!(
        stuck_if_silent(Some(&p), Some(&role(&w, &workhorse))),
        Some(20)
    );

    w.ok(w.member(), role_update(&reviewer, Some(60), false));
    assert_eq!(role(&w, &reviewer).stuck_if_silent, Some(60));
    w.ok(w.member(), role_update(&reviewer, None, true));
    assert_eq!(
        stuck_if_silent(Some(&p), Some(&role(&w, &reviewer))),
        Some(20)
    );
    assert!(matches!(
        w.refused(w.member(), role_update(&reviewer, Some(5), true)),
        Rejected::Invalid { .. }
    ));
    w.ok(w.member(), set(&launch, None));
    assert_eq!(stuck_if_silent(Some(&project(&w, &launch)), None), None);
    // At least a minute.
    for bad in [
        set(&launch, Some(0)),
        role_update(&reviewer, Some(0), false),
    ] {
        assert!(matches!(
            w.refused(w.member(), bad),
            Rejected::Invalid { .. }
        ));
    }
}

/// One setting, named once; the gates no longer carry a silence; and a
/// project written with `quiet_after` reads it as Stuck if silent for.
#[test]
fn there_is_one_silence_setting_and_old_values_carry_over() {
    let named: Vec<_> = settings()
        .into_iter()
        .filter(|s| s.name.to_lowercase().contains("silent"))
        .collect();
    assert_eq!(named.len(), 1);
    assert_eq!(named[0].name, "Stuck if silent for");
    assert_eq!(named[0].commands, ["project.set_stuck_if_silent"]);
    let gates = registry()
        .into_iter()
        .find(|spec| spec.name == "project.set_gates")
        .unwrap();
    assert!(!gates.args.to_string().contains("quiet"), "{}", gates.args);

    let mut w = World::new();
    let launch = w.project("Spring launch");
    let mut json = serde_json::to_value(project(&w, &launch)).unwrap();
    let settings = json["settings"].as_object_mut().unwrap();
    settings.remove("stuck_if_silent");
    settings.insert("quiet_after".into(), 15.into());
    let old: Project = serde_json::from_value(json).unwrap();
    assert_eq!(old.settings.stuck_if_silent, Some(15));
    let again = serde_json::to_value(&old).unwrap();
    assert_eq!(again["settings"]["stuck_if_silent"], 15);
    assert!(again["settings"].get("quiet_after").is_none());
}

proptest! {
    /// A thread's silence is its role's when the role says, else its
    /// project's, else the hub's own.
    #[test]
    fn a_roles_silence_comes_first(project_minutes in prop::option::of(1u32..120), role_minutes in prop::option::of(1u32..120)) {
        let mut w = World::new();
        let launch = w.project("Spring launch");
        let reviewer = w.role("reviewer", |role| role.stuck_if_silent = role_minutes);
        w.send(w.member(), set(&launch, project_minutes)).unwrap();
        let got = stuck_if_silent(Some(&project(&w, &launch)), Some(&role(&w, &reviewer)));
        prop_assert_eq!(got, role_minutes.or(project_minutes));
    }
}
