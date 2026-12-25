//! The rows, their words and the restart logic, with stand-in facts: run
//! on any system.

use super::*;
use pill_proto::cua::CuaPermissionState::*;

fn mac(accessibility: bool, screen_recording: bool, automation: AutomationFact, fda: Option<bool>) -> Facts {
    Facts::Macos(MacFacts { accessibility: Some(accessibility), screen_recording: Some(screen_recording), automation, full_disk_access: fda, ..MacFacts::default() })
}

fn row<'a>(rows: &'a [CuaPermission], name: &str) -> &'a CuaPermission {
    rows.iter().find(|row| row.name == name).unwrap_or_else(|| panic!("no {name} in {rows:?}"))
}

fn driver_says(pairs: &[(&str, CuaPermissionState)]) -> CuaPermissions {
    CuaPermissions { items: pairs.iter().map(|(name, state)| CuaPermission { required: true, ..CuaPermission::new(*name, *state) }).collect(), source: Some("cua-driver".into()), checked_at: Some(1), extra: serde_json::Value::Null }
}

#[test]
fn macos_has_four_rows_in_order_and_only_two_are_required() {
    let rows = shape(&mac(false, true, AutomationFact::NotAsked, Some(false)), &ShapeContext::default());
    let names: Vec<&str> = rows.iter().map(|row| row.name.as_str()).collect();
    assert_eq!(names, ["accessibility", "screen_recording", "automation", "full_disk_access"]);
    let ax = row(&rows, "accessibility");
    assert_eq!((ax.state, ax.required, ax.can_open_settings, ax.can_request), (Denied, true, true, true));
    let sr = row(&rows, "screen_recording");
    assert_eq!((sr.state, sr.required, sr.can_request), (Granted, true, false), "nothing to ask once granted");
    let fda = row(&rows, "full_disk_access");
    assert_eq!((fda.state, fda.required, fda.can_request, fda.can_open_settings), (Denied, false, false, true), "optional, and macOS has no question for it");
    let report = CuaPermissions { items: rows, checked_at: Some(1), ..Default::default() };
    assert!(!report.all_required_granted());
    let all = CuaPermissions { items: shape(&mac(true, true, AutomationFact::Denied, Some(false)), &ShapeContext::default()), checked_at: Some(1), ..Default::default() };
    assert!(all.all_required_granted(), "Automation and Full Disk Access never make a machine need permissions");
}

#[test]
fn automation_is_allow_first_then_system_settings() {
    let at = |fact| row(&shape(&mac(true, true, fact, None), &ShapeContext::default()), "automation").clone();
    let not_asked = at(AutomationFact::NotAsked);
    assert_eq!((not_asked.state, not_asked.asked, not_asked.can_request, not_asked.can_open_settings), (Denied, Some(false), true, false), "\"Allow\": macOS has no switch before it asked");
    let declined = at(AutomationFact::Denied);
    assert_eq!((declined.asked, declined.can_request, declined.can_open_settings), (Some(true), false, true), "after a no, only System Settings");
    let granted = at(AutomationFact::Granted);
    assert_eq!((granted.state, granted.asked, granted.required), (Granted, Some(true), false));
    assert_eq!(at(AutomationFact::Unknown).state, Unknown);
    assert_eq!(row(&shape(&mac(true, true, AutomationFact::Unknown, None), &ShapeContext::default()), "full_disk_access").state, Unknown);
}

#[test]
fn a_misattributed_or_stale_grant_says_how_to_repair_it_in_plain_words() {
    let facts = mac(true, false, AutomationFact::Granted, None);
    let other_app = ShapeContext { attribution: Some("driver-daemon"), ..Default::default() };
    let rows = shape(&facts, &other_app);
    assert_eq!(row(&rows, "accessibility").detail.as_deref(), Some(HINT_ATTRIBUTION));
    assert_eq!(row(&rows, "screen_recording").detail.as_deref(), Some(HINT_ATTRIBUTION));
    let bundles = ShapeContext { bundle_identity: Some("com.trycua.driver"), host_bundle_id: Some("dev.pill.app"), ..Default::default() };
    assert_eq!(row(&shape(&facts, &bundles), "accessibility").detail.as_deref(), Some(HINT_ATTRIBUTION));
    let same = ShapeContext { attribution: Some("host"), bundle_identity: Some("dev.pill.app"), host_bundle_id: Some("dev.pill.app"), ..Default::default() };
    assert_eq!(row(&shape(&facts, &same), "accessibility").detail, None, "nothing to repair");
    let unresolved = ShapeContext { bundle_identity: Some("unresolved (warn)"), host_bundle_id: Some("dev.pill.app"), ..Default::default() };
    assert_eq!(row(&shape(&facts, &unresolved), "accessibility").detail, None, "a bundle the driver could not name is no mismatch");
    // The driver cannot use a grant macOS says is there: an older
    // signature's grant. Not granted where it counts (spec §6.2).
    let driver = driver_says(&[("accessibility", Denied)]);
    let center = center_with(facts.clone());
    let stale = center.report(&driver, &ShapeContext::default(), DriverNow { started_at: Some(1) });
    let ax = row(&stale.items, "accessibility");
    assert_eq!((ax.state, ax.detail.as_deref(), ax.can_request), (Denied, Some(HINT_STALE), true));
    assert!(!stale.all_required_granted(), "never Ready while the driver cannot click");
    let misattributed = center.report(&driver, &other_app, DriverNow { started_at: Some(1) });
    assert_eq!((row(&misattributed.items, "accessibility").state, row(&misattributed.items, "accessibility").detail.as_deref()), (Denied, Some(HINT_ATTRIBUTION)));
    for rows in [shape(&facts, &other_app), stale.items.clone()] {
        for row in rows {
            let said = row.detail.unwrap_or_default();
            assert!(!said.contains("dev.pill") && !said.contains("com.") && !said.contains('/'), "no bundle id nor path: {said}");
        }
    }
}

#[test]
fn windows_rows_are_checks_with_their_own_lines() {
    let rows = shape(&Facts::Windows(WindowsFacts { interactive: Some(false), elevated: Some(false) }), &ShapeContext::default());
    let desktop = row(&rows, "desktop_session");
    assert_eq!((desktop.state, desktop.required, desktop.detail.as_deref()), (NotFound, true, Some(WINDOWS_NO_DESKTOP)));
    let admin = row(&rows, "admin_apps");
    assert_eq!((admin.state, admin.required, admin.detail.as_deref()), (Denied, false, Some(WINDOWS_NOT_ADMIN)));
    assert!(rows.iter().all(|row| !row.can_request && !row.can_open_settings), "Windows has nothing to press");
    let ok = CuaPermissions { items: shape(&Facts::Windows(WindowsFacts { interactive: Some(true), elevated: Some(false) }), &ShapeContext::default()), checked_at: Some(1), ..Default::default() };
    assert!(ok.all_required_granted(), "an ordinary install is ready: Administrator apps never counts");
    assert_eq!(row(&ok.items, "desktop_session").detail, None);
}

#[test]
fn linux_says_its_desktop_and_on_wayland_the_portal() {
    let x11 = shape(&Facts::Linux(LinuxFacts { desktop: Desktop::X11, ..Default::default() }), &ShapeContext::default());
    assert_eq!(x11.len(), 1, "on X11 there is nothing to grant");
    assert_eq!((x11[0].state, x11[0].found.as_deref(), x11[0].required), (Granted, Some("x11"), true));
    let none = shape(&Facts::Linux(LinuxFacts::default()), &ShapeContext::default());
    assert_eq!((none[0].state, none[0].detail.as_deref()), (NotFound, Some(LINUX_NO_DESKTOP)));
    let wayland = |portal, granted| shape(&Facts::Linux(LinuxFacts { desktop: Desktop::Wayland, portal, granted }), &ShapeContext::default());
    let missing = wayland(PortalFact::Missing, None);
    assert_eq!(row(&missing, "desktop_session").found.as_deref(), Some("wayland"));
    let grant = row(&missing, "screen_and_input");
    assert_eq!((grant.state, grant.required, grant.can_request, grant.detail.as_deref()), (Unavailable, true, false, Some(LINUX_NO_PORTAL)));
    let needed = row(&wayland(PortalFact::Available, None), "screen_and_input").clone();
    assert_eq!((needed.state, needed.can_request), (Denied, true), "\"Allow\"");
    assert_eq!(row(&wayland(PortalFact::Available, Some(true)), "screen_and_input").state, Granted);
    // The driver's own word that it may see the screen is the grant.
    let driver = driver_says(&[("screen_recording", Granted)]);
    let rows = shape(&Facts::Linux(LinuxFacts { desktop: Desktop::Wayland, portal: PortalFact::Available, granted: None }), &ShapeContext { driver: Some(&driver), ..Default::default() });
    assert_eq!(row(&rows, "screen_and_input").state, Granted);
}

struct Fixed;

impl OsPermissionProbe for Fixed {
    fn probe(&self, _: bool) -> Facts {
        Facts::Other
    }
    fn open_settings(&self, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn request(&self, _: &str) -> Result<Asked, String> {
        Ok(Asked::Done)
    }
}

fn center() -> PermissionCenter {
    PermissionCenter::new(std::sync::Arc::new(Fixed))
}

#[test]
fn a_screen_grant_after_the_driver_started_waits_for_a_restart() {
    let center = center();
    let nothing = CuaPermissions::default();
    let ctx = ShapeContext::default();
    assert!(center.observe(mac(true, false, AutomationFact::Granted, None), 100), "the first look is news");
    assert!(!center.observe(mac(true, false, AutomationFact::Granted, None), 110), "the same again is not");
    let running = DriverNow { started_at: Some(105) };
    assert_eq!(row(&center.report(&nothing, &ctx, running).items, "screen_recording").state, Denied);
    // Granted while the driver started at 105 runs.
    assert!(center.observe(mac(true, true, AutomationFact::Granted, None), 120));
    let report = center.report(&nothing, &ctx, running);
    assert_eq!(row(&report.items, "screen_recording").state, RestartRequired);
    assert!(report.restart_required() && !report.all_required_granted());
    assert_eq!(report.source.as_deref(), Some("native"));
    assert_eq!(report.checked_at, Some(120));
    // No driver running: the next one reads it as it starts.
    assert_eq!(row(&center.report(&nothing, &ctx, DriverNow::default()).items, "screen_recording").state, Granted);
    // A driver started after the grant has it.
    let after = center.report(&nothing, &ctx, DriverNow { started_at: Some(130) });
    assert_eq!(row(&after.items, "screen_recording").state, Granted);
    assert!(after.all_required_granted());
}

#[test]
fn only_a_grant_read_at_start_waits_unless_the_driver_says_it_lacks_it() {
    let center = center();
    let ctx = ShapeContext::default();
    center.observe(mac(false, true, AutomationFact::Granted, None), 100);
    center.observe(mac(true, true, AutomationFact::Granted, None), 120);
    let running = DriverNow { started_at: Some(105) };
    // Accessibility is read live: granted at once.
    assert_eq!(row(&center.report(&CuaPermissions::default(), &ctx, running).items, "accessibility").state, Granted);
    // Unless the running driver still says it lacks it.
    let lacks = driver_says(&[("accessibility", Denied)]);
    assert_eq!(row(&center.report(&lacks, &ctx, running).items, "accessibility").state, RestartRequired);
    // Granted when first looked at: from before anything here started.
    let fresh = center_with(mac(true, true, AutomationFact::Granted, None));
    assert_eq!(row(&fresh.report(&CuaPermissions::default(), &ctx, DriverNow { started_at: Some(1) }).items, "screen_recording").state, Granted);
    // Taken back, then granted again: it waits again.
    center.observe(mac(true, false, AutomationFact::Granted, None), 140);
    center.observe(mac(true, true, AutomationFact::Granted, None), 150);
    assert_eq!(row(&center.report(&CuaPermissions::default(), &ctx, DriverNow { started_at: Some(145) }).items, "screen_recording").state, RestartRequired);
    assert_eq!(row(&center.report(&CuaPermissions::default(), &ctx, DriverNow { started_at: Some(155) }).items, "screen_recording").state, Granted);
}

fn center_with(facts: Facts) -> PermissionCenter {
    let center = center();
    center.observe(facts, 0);
    center
}

#[test]
fn with_no_look_of_its_own_the_drivers_report_stands() {
    let center = center();
    let driver = driver_says(&[("accessibility", Granted), ("screen_recording", Denied)]);
    assert_eq!(center.report(&driver, &ShapeContext::default(), DriverNow::default()), driver, "before any look");
    center.observe(Facts::Other, 5);
    assert_eq!(center.report(&driver, &ShapeContext::default(), DriverNow::default()), driver, "a probe that says nothing");
    // A look of its own covers the driver's rows, in its own order.
    center.observe(mac(true, true, AutomationFact::NotAsked, Some(true)), 6);
    let merged = center.report(&driver, &ShapeContext::default(), DriverNow::default());
    assert_eq!(merged.items.len(), 4);
    assert_eq!(row(&merged.items, "screen_recording").state, Granted, "the node's own fresh look wins");
}

#[test]
fn the_linux_report_says_its_desktop_in_extra() {
    let center = center_with(Facts::Linux(LinuxFacts { desktop: Desktop::X11, ..Default::default() }));
    let report = center.report(&CuaPermissions::default(), &ShapeContext::default(), DriverNow::default());
    assert_eq!(report.extra["desktop"], "x11");
    assert!(report.all_required_granted());
}

#[test]
fn facts_cross_a_process_as_json() {
    for facts in [mac(true, false, AutomationFact::NotAsked, None), Facts::Windows(WindowsFacts { interactive: Some(true), elevated: None }), Facts::Linux(LinuxFacts { desktop: Desktop::Wayland, portal: PortalFact::Missing, granted: Some(false) }), Facts::Other] {
        let text = serde_json::to_string(&facts).unwrap();
        assert_eq!(serde_json::from_str::<Facts>(&text).unwrap(), facts, "{text}");
    }
    assert_eq!(serde_json::from_str::<Facts>(r#"{"os":"macos"}"#).unwrap(), Facts::Macos(MacFacts::default()), "a field left out is not known");
}

/// macOS always names what to turn on: the app, else the terminal that
/// started the node, else `pill-node` itself (a node run as a standalone
/// program, outside any app).
#[test]
fn the_host_is_always_named_for_a_real_program() {
    let standalone = std::path::Path::new("/Users/someone/.pill/bin/pill-node");
    assert_eq!(host_name(None, standalone, None).as_deref(), Some("pill-node"));
    assert_eq!(host_name(None, standalone, Some("xterm-256color")).as_deref(), Some("pill-node"), "an unknown terminal names the program");
    assert_eq!(host_name(Some("  ".into()), standalone, None).as_deref(), Some("pill-node"), "a blank app name is no name");
    for (term, name) in [("Apple_Terminal", "Terminal"), ("iTerm.app", "iTerm"), ("WarpTerminal", "Warp"), ("ghostty", "Ghostty"), ("WezTerm", "WezTerm"), ("vscode", "Visual Studio Code"), ("Hyper", "Hyper"), (" iTerm.app ", "iTerm")] {
        assert_eq!(host_name(None, standalone, Some(term)).as_deref(), Some(name), "{term}");
    }
    let in_app = std::path::Path::new("/Applications/PillNode.app/Contents/MacOS/pill-node");
    assert_eq!(host_name(Some("Pill Node".into()), in_app, Some("iTerm.app")).as_deref(), Some("Pill Node"), "an app is charged, never its terminal");
    assert_eq!(host_name(Some("Pill".into()), in_app, None).as_deref(), Some("Pill"));
    assert_eq!(host_name(None, std::path::Path::new("/"), None), None, "a path with no name");
}

/// Toggling a stale entry keeps macOS's old record: the hint says to
/// remove it and add it again.
#[test]
fn the_stale_hint_says_remove_and_add_again() {
    assert_eq!(HINT_STALE, "If it's already on in System Settings, remove it (−) and add it again (+)");
    assert!(!HINT_STALE.contains("off and on"));
}

#[test]
fn no_probe_answers_nothing_and_presses_nothing() {
    assert_eq!(NoProbe.probe(true), Facts::Other);
    assert!(NoProbe.open_settings("accessibility").is_err() && NoProbe.request("automation").is_err());
    assert_eq!(NoProbe.host_app_name(), None);
}

#[test]
fn an_old_drivers_report_says_nothing_once_it_stopped() {
    let center = center_with(mac(true, true, AutomationFact::Granted, None));
    let old = driver_says(&[("accessibility", Denied)]);
    let stopped = center.report(&old, &ShapeContext::default(), DriverNow::default());
    assert_eq!(row(&stopped.items, "accessibility").detail, None, "no repair hint from a driver that is gone");
    let running = center.report(&old, &ShapeContext::default(), DriverNow { started_at: Some(1) });
    assert_eq!(row(&running.items, "accessibility").detail.as_deref(), Some(HINT_STALE));
}

#[test]
fn a_driver_that_says_it_has_a_new_grant_needs_no_restart() {
    let center = center();
    center.observe(mac(true, false, AutomationFact::Granted, None), 100);
    center.observe(mac(true, true, AutomationFact::Granted, None), 120);
    // Started between the grant and the look that saw it: it says so.
    let has = driver_says(&[("screen_recording", Granted), ("accessibility", Granted)]);
    let report = center.report(&has, &ShapeContext::default(), DriverNow { started_at: Some(110) });
    assert_eq!(row(&report.items, "screen_recording").state, Granted);
    assert!(!report.restart_required());
    // Seen by the look just before the start (the same millisecond).
    let fresh = center.report(&CuaPermissions::default(), &ShapeContext::default(), DriverNow { started_at: Some(120) });
    assert_eq!(row(&fresh.items, "screen_recording").state, Granted);
}

#[test]
fn a_look_that_finds_nothing_new_keeps_when_it_was_checked() {
    let center = center();
    assert!(center.observe(mac(true, true, AutomationFact::Granted, None), 100));
    for at in [110, 120, 130] {
        assert!(!center.observe(mac(true, true, AutomationFact::Granted, None), at));
    }
    assert_eq!(center.report(&CuaPermissions::default(), &ShapeContext::default(), DriverNow::default()).checked_at, Some(100), "no news, no new time");
    assert!(center.observe(mac(true, true, AutomationFact::Denied, None), 140));
    assert_eq!(center.report(&CuaPermissions::default(), &ShapeContext::default(), DriverNow::default()).checked_at, Some(140));
}

#[test]
fn not_known_is_no_change_of_a_grant() {
    let center = center();
    center.observe(mac(true, true, AutomationFact::Granted, None), 100);
    let unknown = Facts::Macos(MacFacts { screen_recording: None, ..match mac(true, true, AutomationFact::Granted, None) {
        Facts::Macos(m) => m,
        _ => unreachable!(),
    } });
    for at in [110, 130] {
        center.observe(unknown.clone(), at);
        center.observe(mac(true, true, AutomationFact::Granted, None), at + 10);
    }
    let report = center.report(&CuaPermissions::default(), &ShapeContext::default(), DriverNow { started_at: Some(105) });
    assert_eq!(row(&report.items, "screen_recording").state, Granted, "a look that could not tell never makes a new grant");
}

#[test]
fn a_failed_fresh_look_never_says_this_processs_screen_recording() {
    let here = || MacFacts { accessibility: Some(true), screen_recording: Some(false), automation: AutomationFact::Granted, full_disk_access: None, ..MacFacts::default() };
    let fresh = MacFacts { screen_recording: Some(true), ..here() };
    let mut kept = None;
    // Never a fresh answer yet: not known, never this process's stale `false`.
    assert_eq!(fresh_screen_recording(None, here, &mut kept).screen_recording, None);
    assert_eq!(fresh_screen_recording(Some(fresh.clone()), here, &mut kept).screen_recording, Some(true));
    assert_eq!(kept, Some(true));
    // The fresh look fails: the last fresh answer stands, the rest is read here.
    let fallback = fresh_screen_recording(None, here, &mut kept);
    assert_eq!((fallback.screen_recording, fallback.accessibility), (Some(true), Some(true)));
}

#[test]
fn the_wayland_question_is_offered_only_while_the_driver_may_ask_it() {
    let facts = Facts::Linux(LinuxFacts { desktop: Desktop::Wayland, portal: PortalFact::Available, granted: None });
    assert!(row(&shape(&facts, &ShapeContext::default()), "screen_and_input").can_request);
    let off = ShapeContext { driver_off: true, ..Default::default() };
    let grant = row(&shape(&facts, &off), "screen_and_input").clone();
    assert_eq!((grant.state, grant.can_request), (Denied, false), "computer use is off: no driver to ask");
}

#[test]
fn the_probe_env_turns_the_look_off_or_on() {
    for off in ["0", "off", "false", "no", " OFF ", "False", "NO"] {
        assert_eq!(probe_setting(Some(off)), Some(false), "{off:?}");
    }
    for on in ["1", "on", "true", "yes", "ON", " Yes "] {
        assert_eq!(probe_setting(Some(on)), Some(true), "{on:?}");
    }
    for nothing in [None, Some(""), Some("  "), Some("maybe"), Some("2")] {
        assert_eq!(probe_setting(nothing), None, "{nothing:?}");
    }
    assert_eq!(PROBE_ENV, "PILL_OS_PERMISSIONS_PROBE");
}

#[test]
fn a_throwaway_node_does_not_look_unless_asked() {
    // Unset: an installed node looks, a throwaway one (temp folder or binary) does not.
    assert!(probe_wanted(None, false));
    assert!(!probe_wanted(None, true));
    // Set: as it says, wherever the node runs.
    assert!(!probe_wanted(Some(false), false), "off for an installed node too");
    assert!(!probe_wanted(Some(false), true));
    assert!(probe_wanted(Some(true), true), "on overrides the temp folder");
    assert!(probe_wanted(Some(true), false));
}

#[test]
fn the_probe_for_a_node_honours_the_env_and_its_temp_folder() {
    let home = std::path::Path::new("/Users/someone/.pill/node");
    let app = std::path::Path::new("/Applications/PillNode.app/Contents/MacOS/pill-node");
    let says_nothing = |probe: std::sync::Arc<dyn OsPermissionProbe>| probe.open_settings("not-a-permission").is_err_and(|err| err.starts_with("this machine has no settings pane"));
    // Off by the env: no probe at all, so nothing reaches tccd or sandboxd.
    for off in ["0", "off"] {
        let probe = probe_for(Some(off), home, Some(app));
        assert_eq!(probe.probe(true), Facts::Other);
        assert!(says_nothing(probe));
    }
    // A throwaway node (bench and E2E runs under /private/tmp): none on a Mac, unless asked.
    let tmp = std::path::Path::new("/private/tmp/hivebench-x1/hub/node");
    let bundled = std::path::Path::new("/tmp/hivebench-x1/bin/pill-node");
    assert_eq!(says_nothing(probe_for(None, tmp, Some(app))), cfg!(target_os = "macos"), "a temp folder");
    assert_eq!(says_nothing(probe_for(None, home, Some(bundled))), cfg!(target_os = "macos"), "a temp binary");
    // An installed node, or one asked for, keeps this machine's own probe (only built, never asked here).
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    {
        assert!(!says_nothing(probe_for(None, home, Some(app))));
        assert!(!says_nothing(probe_for(Some("1"), tmp, Some(bundled))));
    }
}

#[test]
fn a_fresh_look_that_times_out_never_falls_back_to_this_processs_own() {
    let fresh = MacFacts { accessibility: Some(true), screen_recording: Some(true), automation: AutomationFact::Granted, full_disk_access: Some(true), ..MacFacts::default() };
    let called = std::cell::Cell::new(0);
    let here = || {
        called.set(called.get() + 1);
        MacFacts { accessibility: Some(false), screen_recording: Some(false), automation: AutomationFact::Unknown, full_disk_access: Some(false), ..MacFacts::default() }
    };
    // Timed out with no look before: nothing known but the last fresh Screen Recording, and no look here.
    let mut kept = Some(true);
    let settled = settle_fresh(FreshOutcome::TimedOut, here, &mut kept, None);
    assert_eq!(called.get(), 0, "a stalled sandboxd is never asked again on the caller's thread");
    assert_eq!(settled, MacFacts { screen_recording: Some(true), ..MacFacts::default() });
    assert_eq!(kept, Some(true));
    // Timed out after a look: that look stands, its Automation left to the probe's own record.
    let last = MacFacts { accessibility: Some(true), screen_recording: Some(true), automation: AutomationFact::Denied, full_disk_access: Some(false), ..MacFacts::default() };
    assert_eq!(settle_fresh(FreshOutcome::TimedOut, here, &mut kept, Some(&last)), MacFacts { automation: AutomationFact::Unknown, ..last.clone() });
    assert_eq!(called.get(), 0);
    // Unavailable: this process's own look stands in, Screen Recording aside (as before).
    let mut kept = Some(true);
    let settled = settle_fresh(FreshOutcome::Unavailable, here, &mut kept, Some(&last));
    assert_eq!(called.get(), 1, "an unavailable fresh look still reads here");
    assert_eq!((settled.accessibility, settled.screen_recording, settled.full_disk_access), (Some(false), Some(true), Some(false)));
    // Answered: the fresh answer, its Screen Recording kept, nothing read here.
    let mut kept = None;
    assert_eq!(settle_fresh(FreshOutcome::Answered(fresh.clone()), here, &mut kept, None), fresh);
    assert_eq!((called.get(), kept), (1, Some(true)));
}

#[test]
fn a_grant_asked_for_since_the_last_look_survives_a_look_that_times_out() {
    // As MacProbe goes: a look says NotAsked, the member allows it (`request`
    // records Granted), then a fresh look times out.
    let mut automation = AutomationFact::Unknown;
    let mut kept = None;
    let mut look = settle_fresh(FreshOutcome::Answered(MacFacts { accessibility: Some(true), screen_recording: Some(true), automation: AutomationFact::NotAsked, full_disk_access: None, ..MacFacts::default() }), MacFacts::default, &mut kept, None);
    keep_automation(&mut look, &mut automation);
    assert_eq!((look.automation, automation), (AutomationFact::NotAsked, AutomationFact::NotAsked));
    let last = look.clone();
    automation = AutomationFact::Granted; // request()
    let mut timed_out = settle_fresh(FreshOutcome::TimedOut, || panic!("never read here after a timeout"), &mut kept, Some(&last));
    keep_automation(&mut timed_out, &mut automation);
    assert_eq!(timed_out.automation, AutomationFact::Granted, "the newer grant, not the last look's NotAsked");
    assert_eq!(automation, AutomationFact::Granted);
    assert_eq!((timed_out.accessibility, timed_out.screen_recording), (Some(true), Some(true)), "the rest of the last look stands");
    // A look that says something is kept; one that cannot say gives the kept one.
    let mut denied = MacFacts { automation: AutomationFact::Denied, ..MacFacts::default() };
    keep_automation(&mut denied, &mut automation);
    assert_eq!((denied.automation, automation), (AutomationFact::Denied, AutomationFact::Denied));
}

/// Whether `pid` is still a process (a zombie counts): `kill(pid, 0)` finds it.
#[cfg(unix)]
fn still_there(pid: u32) -> bool {
    // SAFETY: signal 0 only checks that the process exists.
    unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
}

#[cfg(unix)]
fn sleeper() -> std::process::Child {
    std::process::Command::new("sleep").arg("30").stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).spawn().expect("sleep starts")
}

#[cfg(unix)]
#[test]
fn a_killed_fresh_look_is_reaped_within_the_grace() {
    let child = sleeper();
    let pid = child.id();
    let started = std::time::Instant::now();
    assert!(matches!(kill_and_reap(child, std::time::Duration::from_secs(5)), Reaped::InGrace));
    assert!(started.elapsed() < std::time::Duration::from_secs(2), "SIGKILL ends an interruptible sleep at once: {:?}", started.elapsed());
    assert!(!still_there(pid), "reaped, so no zombie is left");
}

#[cfg(unix)]
#[test]
fn a_look_that_outlasts_the_grace_never_blocks_and_is_still_reaped() {
    let child = sleeper();
    let pid = child.id();
    let started = std::time::Instant::now();
    // No grace: whichever way it goes, the caller does not wait on the child.
    let mut slot = ReapSlot::default();
    if let Some(pending) = kill_and_reap(child, std::time::Duration::ZERO).pending() {
        slot.hold(pending);
    }
    assert!(started.elapsed() < std::time::Duration::from_millis(500), "bounded: {:?}", started.elapsed());
    // In grace or on the reaper thread, the child is reaped soon after.
    assert!(reaped_soon(&mut slot, pid), "reaped, so no zombie is left and the slot is empty");
}

#[cfg(unix)]
#[test]
fn an_already_reaped_child_is_in_grace() {
    let mut child = std::process::Command::new("true").spawn().expect("true starts");
    child.wait().expect("true ends");
    assert!(matches!(kill_and_reap(child, std::time::Duration::from_millis(100)), Reaped::InGrace));
}

/// Waits (at most 5 s) until `slot` is no longer pending and `pid` is gone.
#[cfg(unix)]
fn reaped_soon(slot: &mut ReapSlot, pid: u32) -> bool {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while (slot.is_pending() || still_there(pid)) && std::time::Instant::now() < deadline {
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    !slot.is_pending() && !still_there(pid)
}

#[cfg(unix)]
fn sigkill(pid: u32) {
    // SAFETY: a signal to this test's own child.
    assert_eq!(unsafe { libc::kill(pid as libc::pid_t, libc::SIGKILL) }, 0, "the child is there to kill");
}

#[cfg(unix)]
#[test]
fn a_child_on_the_reaper_thread_is_pending_until_it_ends() {
    // Handed on while alive (not killed yet), so pending is certain, not a race.
    let child = sleeper();
    let pid = child.id();
    let mut slot = ReapSlot::default();
    let pending = reap_in_background(child).expect("the child comes back as pending");
    assert!(matches!(pending, PendingReap::Thread(_)), "a reaper thread starts");
    slot.hold(pending);
    assert!(slot.is_pending(), "alive, so not reaped");
    assert!(slot.is_pending(), "looking again does not let it go");
    sigkill(pid);
    assert!(reaped_soon(&mut slot, pid), "once it ends the reaper reaps it and the slot empties");
}

#[cfg(unix)]
#[test]
fn a_child_kept_when_no_reaper_starts_is_pending_until_it_ends() {
    // As when the reaper thread cannot start: the child itself is held.
    let child = sleeper();
    let pid = child.id();
    let mut slot = ReapSlot::default();
    slot.hold(PendingReap::Child(child));
    assert!(slot.is_pending(), "alive, so not reaped");
    sigkill(pid);
    assert!(reaped_soon(&mut slot, pid), "looking reaps it without blocking, and the slot empties");
}

#[cfg(unix)]
#[test]
fn a_pending_reap_starts_no_new_look_until_it_is_reaped() {
    let reap = std::sync::Mutex::new(ReapSlot::default());
    let started = std::cell::Cell::new(0);
    // A look whose stopped child did not end in its grace.
    let child = sleeper();
    let pid = child.id();
    let first = unless_reap_pending(&reap, || {
        started.set(started.get() + 1);
        ("timed out", reap_in_background(child))
    });
    assert_eq!((first, started.get()), (Some("timed out"), 1));
    // While it is not reaped, nothing new starts, however often it is asked.
    for _ in 0..3 {
        let again = unless_reap_pending(&reap, || {
            started.set(started.get() + 1);
            ("answered", None)
        });
        assert_eq!(again, None, "the last look stands");
    }
    assert_eq!(started.get(), 1, "no new process while one is stuck");
    // Once it ends and is reaped, looks start again.
    sigkill(pid);
    assert!(reaped_soon(&mut reap.lock().unwrap(), pid));
    let after = unless_reap_pending(&reap, || {
        started.set(started.get() + 1);
        ("answered", None)
    });
    assert_eq!((after, started.get()), (Some("answered"), 2));
    // A look that leaves nothing unreaped leaves the slot empty.
    assert!(!reap.lock().unwrap().is_pending());
}

// --- macOS 27.3's rules (`mac_rules`) ---

use super::mac_rules::{accessibility_of, opens_after_asking, press, question_missing, settings_url, Accessibility, AskedLog, MacVersion, ASKED_FILE};
use pill_proto::cua::permission::{ACCESSIBILITY, AUTOMATION, DESKTOP_SESSION, FULL_DISK_ACCESS, SCREEN_RECORDING};

fn v(text: &str) -> Option<MacVersion> {
    MacVersion::parse(text)
}

/// A folder of the test's own, removed with it.
struct Folder(std::path::PathBuf);

impl Folder {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("pill-os-permissions-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn a_macos_version_is_read_by_number() {
    assert_eq!(v("27.3"), Some(MacVersion { major: 27, minor: 3 }));
    assert_eq!(v("27.3.1\n"), v("27.3"), "the patch says nothing here");
    assert_eq!(v("28"), Some(MacVersion { major: 28, minor: 0 }));
    for (text, overrides) in [("11.7.10", false), ("26.4", false), ("27.0", false), ("27.2", false), ("27.2.9", false), ("27.3", true), ("27.4", true), ("27.10", true), ("28.0", true), ("28", true)] {
        assert_eq!(v(text).unwrap().overrides(), overrides, "{text}");
    }
    assert!(v("27.10") > v("27.3"), "ten is after three");
    for nothing in ["", " ", "macOS 27.3", "27.", "27.x", ".3", "-27.3", "+27.3", "99999999999.1"] {
        assert_eq!(v(nothing), None, "{nothing:?}");
    }
    let text = serde_json::to_string(&v("27.3.1")).unwrap();
    assert_eq!(text, "\"27.3\"");
    assert_eq!(serde_json::from_str::<Option<MacVersion>>(&text).unwrap(), v("27.3"));
}

#[test]
fn accessibility_counts_only_for_every_app() {
    let of = |granted, some_apps| Accessibility { granted, some_apps };
    // macOS has no such question (before 27.3, either symbol missing): its one answer.
    assert_eq!(accessibility_of(true, None), of(true, false));
    assert_eq!(accessibility_of(false, None), of(false, false));
    // 27.3: every app, some, none.
    assert_eq!(accessibility_of(true, Some(true)), of(true, false));
    assert_eq!(accessibility_of(true, Some(false)), of(false, true));
    assert_eq!(accessibility_of(false, Some(false)), of(false, false));
}

#[test]
fn each_pane_has_its_address_on_each_side_of_27_3() {
    let old = "x-apple.systempreferences:com.apple.preference.security?";
    let new = "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?";
    for (name, anchor, moved) in [(ACCESSIBILITY, "Privacy_Accessibility", true), (FULL_DISK_ACCESS, "Privacy_AllFiles", true), (SCREEN_RECORDING, "Privacy_ScreenCapture", false), (AUTOMATION, "Privacy_Automation", false)] {
        for before in [None, v("11.0"), v("26.4"), v("27.2")] {
            assert_eq!(settings_url(name, before), Some(format!("{old}{anchor}").as_str()), "{name} on {before:?}");
        }
        for after in [v("27.3"), v("27.10"), v("28")] {
            assert_eq!(settings_url(name, after), Some(format!("{}{anchor}", if moved { new } else { old }).as_str()), "{name} on {after:?}");
        }
    }
    for macos in [None, v("27.3")] {
        assert_eq!(settings_url(DESKTOP_SESSION, macos), None);
        assert_eq!(settings_url("accessibility; rm -rf /", macos), None);
    }
}

#[test]
fn a_first_press_only_asks_unless_asking_shows_nothing() {
    for (name, before, macos, opens) in [
        (ACCESSIBILITY, false, None, false),
        (ACCESSIBILITY, false, v("27.2"), false),
        (ACCESSIBILITY, true, v("27.2"), true),
        (ACCESSIBILITY, false, v("27.3"), true),
        (ACCESSIBILITY, true, v("27.3"), true),
        (SCREEN_RECORDING, false, None, false),
        (SCREEN_RECORDING, false, v("27.3"), false),
        (SCREEN_RECORDING, true, v("27.2"), true),
        (SCREEN_RECORDING, true, v("27.3"), true),
        (AUTOMATION, true, v("27.3"), false),
        (FULL_DISK_ACCESS, true, v("27.3"), false),
    ] {
        assert_eq!(opens_after_asking(name, before, macos), opens, "{name}, asked before: {before}, on {macos:?}");
    }
}

/// A stand-in Mac's press: what it did, in order.
fn pressed(name: &str, macos: Option<MacVersion>, asked: &AskedLog, granted: bool) -> Vec<&'static str> {
    let did = std::cell::RefCell::new(Vec::new());
    let ask = || {
        did.borrow_mut().push("asked");
        granted
    };
    let open = || {
        did.borrow_mut().push("opened");
        Ok(())
    };
    press(name, macos, asked, ask, open).unwrap();
    did.into_inner()
}

#[test]
fn a_press_asks_then_opens_and_a_relaunch_remembers() {
    let folder = Folder::new("press");
    let first = AskedLog::open(&folder.0, "Pill");
    assert!(!first.has(SCREEN_RECORDING));
    assert_eq!(pressed(SCREEN_RECORDING, v("27.2"), &first, false), ["asked"], "macOS's own question is up: nothing over it");
    assert_eq!(pressed(SCREEN_RECORDING, v("27.2"), &first, false), ["asked", "opened"], "macOS shows nothing a second time");
    // The node starts again: the next press still shows something.
    let again = AskedLog::open(&folder.0, "Pill");
    assert!(again.has(SCREEN_RECORDING) && !again.has(ACCESSIBILITY));
    assert_eq!(pressed(SCREEN_RECORDING, v("27.2"), &again, false), ["asked", "opened"]);
    assert_eq!(pressed(ACCESSIBILITY, v("27.2"), &again, false), ["asked"], "each its own");
    // 27.3 shows nothing for Accessibility: its page, from the first press.
    let new = Folder::new("press-27-3");
    let log = AskedLog::open(&new.0, "Pill");
    assert_eq!(pressed(ACCESSIBILITY, v("27.3"), &log, false), ["asked", "opened"]);
    // Granted as it was asked: nothing left to do.
    assert_eq!(pressed(ACCESSIBILITY, v("27.3"), &log, true), ["asked"]);
    // A pane that does not open is said, and the asking is kept.
    let failed = press(SCREEN_RECORDING, None, &again, || false, || Err("System Settings did not open".into()));
    assert_eq!(failed, Err("System Settings did not open".into()));
}

#[test]
fn what_was_asked_is_kept_for_the_app_macos_asked_as() {
    let folder = Folder::new("asked");
    let log = AskedLog::open(&folder.0, "Pill Node");
    log.note(ACCESSIBILITY);
    log.note(ACCESSIBILITY);
    assert_eq!(log.all().into_iter().collect::<Vec<_>>(), [ACCESSIBILITY]);
    assert_eq!(std::fs::read_dir(&folder.0).unwrap().count(), 1, "the one file, nothing beside it");
    assert!(AskedLog::open(&folder.0, "Pill Node").has(ACCESSIBILITY));
    assert!(!AskedLog::open(&folder.0, "Pill").has(ACCESSIBILITY), "another app has not been asked");
    for broken in ["", "{", "[]", "{\"host\":\"Pill Node\",\"asked\":3}"] {
        std::fs::write(folder.0.join(ASKED_FILE), broken).unwrap();
        assert!(AskedLog::open(&folder.0, "Pill Node").all().is_empty(), "{broken:?}");
    }
    // A folder that cannot be written: it holds for this run.
    let nowhere = AskedLog::open(&folder.0.join("missing"), "Pill");
    nowhere.note(SCREEN_RECORDING);
    assert!(nowhere.has(SCREEN_RECORDING));
}

#[test]
fn one_granted_is_known_as_asked_so_turning_it_off_leads_to_its_page() {
    let folder = Folder::new("granted");
    let log = AskedLog::open(&folder.0, "Pill");
    log.note_granted(Some(false), None);
    assert!(log.all().is_empty(), "denied or not known says nothing");
    log.note_granted(Some(false), Some(true));
    assert_eq!(log.all().into_iter().collect::<Vec<_>>(), [SCREEN_RECORDING]);
    // Granted before this was kept, then turned off: the first press opens its page, after a restart too.
    let again = AskedLog::open(&folder.0, "Pill");
    assert_eq!(pressed(SCREEN_RECORDING, v("27.2"), &again, false), ["asked", "opened"]);
    again.note_granted(Some(true), Some(true));
    assert!(again.has(ACCESSIBILITY));
}

#[test]
fn a_new_macos_without_its_new_question_is_told_apart() {
    for macos in [None, v("26.4"), v("27.2")] {
        assert!(!question_missing(macos, false), "{macos:?} never had it");
    }
    for macos in [v("27.3"), v("27.10"), v("28")] {
        assert!(question_missing(macos, false) && !question_missing(macos, true), "{macos:?}");
    }
}

fn mac_facts(change: impl FnOnce(&mut MacFacts)) -> Facts {
    let mut facts = MacFacts { accessibility: Some(false), screen_recording: Some(false), automation: AutomationFact::NotAsked, full_disk_access: Some(false), ..MacFacts::default() };
    change(&mut facts);
    Facts::Macos(facts)
}

#[test]
fn the_two_required_rows_say_whether_macos_was_asked() {
    let rows = shape(&mac_facts(|_| {}), &ShapeContext::default());
    assert_eq!((row(&rows, "accessibility").asked, row(&rows, "screen_recording").asked, row(&rows, "full_disk_access").asked), (Some(false), Some(false), None));
    let rows = shape(&mac_facts(|mac| mac.asked = [SCREEN_RECORDING.to_owned()].into()), &ShapeContext::default());
    assert_eq!((row(&rows, "accessibility").asked, row(&rows, "screen_recording").asked), (Some(false), Some(true)));
    assert!(row(&rows, "screen_recording").can_request && row(&rows, "screen_recording").can_open_settings);
    let granted = shape(&mac_facts(|mac| mac.screen_recording = Some(true)), &ShapeContext::default());
    assert_eq!(row(&granted, "screen_recording").asked, Some(true), "granted: there is nothing left to ask");
    // Asked is news: the hub hears of it.
    let center = center_with(mac_facts(|_| {}));
    assert!(center.observe(mac_facts(|mac| mac.asked = [SCREEN_RECORDING.to_owned()].into()), 5));
}

#[test]
fn some_apps_alone_is_never_granted_and_says_so() {
    let facts = mac_facts(|mac| {
        mac.accessibility_some_apps = true;
        mac.screen_recording = Some(true);
        mac.macos = v("27.3");
    });
    let center = center_with(facts.clone());
    // The driver asks macOS the old question, which says yes for one app: no stale entry, and no grant.
    let driver = driver_says(&[("accessibility", Granted), ("screen_recording", Granted)]);
    for now in [DriverNow::default(), DriverNow { started_at: Some(1) }] {
        let report = center.report(&driver, &ShapeContext::default(), now);
        let ax = row(&report.items, "accessibility");
        assert_eq!((ax.state, ax.detail.as_deref(), ax.can_request, ax.can_open_settings), (Denied, Some(HINT_SOME_APPS), true, true));
        assert!(!report.all_required_granted());
        assert_eq!(report.extra, serde_json::json!({ "macos": "27.3", "accessibility": "some_apps" }));
    }
    let other_app = ShapeContext { attribution: Some("driver-daemon"), ..Default::default() };
    assert_eq!(row(&shape(&facts, &other_app), "accessibility").detail.as_deref(), Some(HINT_ATTRIBUTION), "charged to another app comes first");
    // All of them, later.
    center.observe(mac_facts(|mac| (mac.accessibility, mac.screen_recording, mac.macos) = (Some(true), Some(true), v("27.3"))), 9);
    let all = center.report(&driver, &ShapeContext::default(), DriverNow { started_at: Some(1) });
    assert!(all.all_required_granted());
    assert_eq!(all.extra, serde_json::json!({ "macos": "27.3" }));
}

#[test]
fn a_mac_says_its_version_in_extra_and_nothing_when_it_is_not_known() {
    let said = |facts| center_with(facts).report(&CuaPermissions::default(), &ShapeContext::default(), DriverNow::default()).extra;
    assert_eq!(said(mac_facts(|mac| mac.macos = v("27.10.1"))), serde_json::json!({ "macos": "27.10" }));
    assert_eq!(said(mac_facts(|_| {})), serde_json::Value::Null);
    let facts = mac_facts(|mac| (mac.macos, mac.accessibility_some_apps, mac.asked) = (v("27.3"), true, [ACCESSIBILITY.to_owned()].into()));
    let text = serde_json::to_string(&facts).unwrap();
    assert_eq!(serde_json::from_str::<Facts>(&text).unwrap(), facts, "{text}");
}
