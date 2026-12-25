//! Walks every short sequence of changes to what serves one model (accounts
//! that list, stop listing, switch and go, pill-router that says others,
//! goes and comes back) and checks after each that its row has the efforts
//! and speeds of what serves it then: never a source's that is gone, never
//! none where one says some, whatever the order. What is right is worked out
//! here from the accounts and pill-router alone, never as the reducer does;
//! where no account serving the model names any, from the row as it was too:
//! it stays so, but for what an account that left still offered.

mod common;

use std::collections::BTreeMap;

use common::*;
use pill_proto::catalog::{family_efforts, CatalogModel, FoundModel};
use pill_proto::command::*;
use pill_proto::*;
use serde_json::json;

const MODEL: &str = "gpt-6.1-terra";
/// One of no known family: with nobody naming its efforts, none are known.
const NO_FAMILY: &str = "mystery-model";

type Levels = (&'static [&'static str], &'static [&'static str]);

/// What each source says of the model. No two say the same.
const CODEX: Levels = (&["low", "persistent"], &["standard", "fast"]);
const CODEX_LATER: Levels = (&["low", "medium", "persistent"], &["standard", "fast", "ultrafast"]);
const ZEN: Levels = (&["high"], &["standard", "ultrafast"]);
const LAB: Levels = (&["medium", "max"], &["flex", "standard", "fast"]);
const ROUTER: Levels = (&["low", "high"], &["standard"]);
const ROUTER_LATER: Levels = (&["low", "max"], &["flex", "standard"]);
const SILENT: Levels = (&[], &[]);

#[derive(Clone, Copy, Debug)]
enum Step {
    Lists(&'static str, Levels),
    NoEfforts(&'static str),
    StopsListing(&'static str),
    Model(&'static str, bool),
    Account(&'static str, bool),
    Remove(&'static str),
    SignIn(&'static str, Levels),
    RouterSays(Levels),
    RouterDrops,
    RouterModel(bool),
    RouterEnabled(bool),
    Disconnect,
    Connect(Levels),
    OpencodeOnRouter(bool),
}
use Step::*;

fn strings(of: &[&str]) -> Vec<String> {
    of.iter().map(|s| (*s).to_owned()).collect()
}

/// A step that does not apply just then (an account that is gone) is none.
fn does(w: &mut World, command: Command) {
    let _ = w.send(w.member(), command);
}

fn lists(w: &mut World, account: &str, of: Option<FoundModel>) {
    let models = std::iter::once(FoundModel { name: format!("{account}-other"), ..Default::default() }).chain(of).collect();
    let _ = w.hub(Command::HubModelsDiscovered(ModelsDiscovered { account: account.into(), models, error: None, hidden: Vec::new() }));
}

fn found(model: &str, (efforts, speeds): Levels) -> FoundModel {
    FoundModel { name: model.into(), efforts: strings(efforts), speeds: strings(speeds), ..Default::default() }
}

fn router_says(w: &mut World, model: &str, says: Option<Levels>) {
    let routed = |id: &str, (efforts, speeds): Levels| PillRouterModel {
        id: id.into(),
        aliases: Vec::new(),
        wires: vec![PillRouterWire::OpenaiChat],
        harnesses: Vec::new(),
        available: true,
        http_tools_supported: true,
        enabled: true,
        efforts: strings(efforts),
        speeds: strings(speeds),
        default_speed: None,
        input: None,
        tier_kinds: Vec::new(),
    };
    let models = std::iter::once(routed("another", SILENT)).chain(says.map(|says| routed(model, says))).collect();
    let _ = w.hub(Command::HubPillRouterSynced(HubPillRouterSynced { url: None, has_key: None, status: PillRouterStatus { ok: true, ..Default::default() }, models }));
}

fn opencode(w: &mut World, on_router: bool) {
    let mode = if on_router { AuthMode::PillRouter } else { AuthMode::Account };
    does(w, Command::HarnessSetAuth(HarnessSetAuth { harness: "opencode".into(), mode, provider: None }));
}

fn connect(w: &mut World, model: &str, says: Levels) {
    does(w, Command::PillRouterConnect(PillRouterConnect { url: "http://127.0.0.1:8317".into(), enabled: None, verify: true, has_key: false, key: None, secret_ref: None }));
    opencode(w, true);
    router_says(w, model, Some(says));
}

fn sign_in(w: &mut World) {
    does(
        w,
        Command::AccountAdd(AccountAdd {
            name: "Codex".into(),
            provider: "codex".into(),
            kind: AccountKind::SignIn,
            plan: "Pro".into(),
            format: "responses".into(),
            address: "https://chatgpt.com/backend-api/codex".into(),
            credential: String::new(),
            key_in: None,
            models: Default::default(),
            billed_by_use: false,
            serves: Serves::Any,
            key: None,
        }),
    );
}

fn provider(w: &mut World, name: &str) {
    let models: BTreeMap<String, String> = [(format!("{name}-other"), String::new())].into();
    does(
        w,
        Command::ApiProviderAdd(ApiProviderAdd {
            name: name.into(),
            preset: pill_proto::api::ApiPreset::Opencode,
            label: None,
            base_url: None,
            wire: None,
            models,
            caps: Default::default(),
            harnesses: None,
            verify: false,
            credential: format!("keys/{name}"),
            key: None,
            secret_ref: None,
        }),
    );
}

fn take(w: &mut World, model: &str, step: Step) {
    match step {
        Lists(account, says) => lists(w, account, Some(found(model, says))),
        NoEfforts(account) => lists(w, account, Some(FoundModel { no_efforts: true, ..found(model, (&[], &["standard", "fast"])) })),
        StopsListing(account) => lists(w, account, None),
        Model(account, on) => does(w, Command::AccountSetModel(serde_json::from_value(json!({ "account": account, "model": model, "enabled": on })).unwrap())),
        Account(account, on) => {
            let account = OnAccount { account: account.into() };
            does(w, if on { Command::AccountTurnOn(account) } else { Command::AccountTurnOff(account) });
        }
        Remove(account) => does(w, Command::AccountRemove(OnAccount { account: account.into() })),
        SignIn(account, says) => {
            if account == "Codex" {
                sign_in(w);
            } else {
                provider(w, account);
            }
            lists(w, account, Some(found(model, says)));
        }
        RouterSays(says) => router_says(w, model, Some(says)),
        RouterDrops => router_says(w, model, None),
        RouterModel(enabled) => does(w, Command::PillRouterSetModel(PillRouterSetModel { model: model.into(), enabled })),
        RouterEnabled(on) => does(w, Command::PillRouterUpdate(serde_json::from_value(json!({ "enabled": on })).unwrap())),
        Disconnect => does(w, Command::PillRouterDisconnect(PillRouterDisconnect {})),
        Connect(says) => connect(w, model, says),
        OpencodeOnRouter(on) => opencode(w, on),
    }
}

/// Codex serving `model`, the `others` listing it, off, and pill-router
/// routing it, OpenCode on it; `router_first`: pill-router made the row, and
/// Codex signed in after.
#[derive(Clone, Copy)]
struct Start {
    model: &'static str,
    others: &'static [(&'static str, Levels)],
    router_first: bool,
}

impl Start {
    fn world(&self) -> World {
        let mut w = World::new();
        w.place("The machine", 6);
        w.harness("codex");
        w.harness("opencode");
        if self.router_first {
            connect(&mut w, self.model, ROUTER);
        }
        sign_in(&mut w);
        lists(&mut w, "Codex", Some(found(self.model, CODEX)));
        for (name, says) in self.others {
            provider(&mut w, name);
            lists(&mut w, name, Some(found(self.model, *says)));
        }
        if !self.router_first {
            connect(&mut w, self.model, ROUTER);
        }
        w
    }
}

type Entries = BTreeMap<String, CatalogModel>;

/// Efforts, or speeds, each as one says them.
type Said = Vec<Vec<String>>;

/// The efforts, or the speeds, an account names of the model itself: none
/// where it says nothing of them, none in it where it says it takes none.
type Names = fn(&CatalogModel) -> Option<Vec<String>>;

fn names_efforts(entry: &CatalogModel) -> Option<Vec<String>> {
    (entry.no_efforts || !entry.efforts.is_empty()).then(|| entry.efforts.clone())
}

fn names_speeds(entry: &CatalogModel) -> Option<Vec<String>> {
    (!entry.speeds.is_empty()).then(|| entry.speeds.clone())
}

/// Who says what of the model after a step, and what its row has.
#[derive(Clone, Default)]
struct Seen {
    /// The accounts whose word counts: those serving it that are on, else
    /// those serving it at all.
    voices: Entries,
    /// Every account that has it in its catalog.
    has_it: Entries,
    /// What each of those named in this walk, since it last had the model.
    named: BTreeMap<String, (Said, Said)>,
    /// What pill-router has it at, where it routes it.
    router: Option<(Vec<String>, Vec<String>)>,
    /// Whether it carries it to OpenCode.
    carried: bool,
    row: Option<pill_proto::Model>,
}

impl Seen {
    fn after(w: &World, model: &str, before: &Seen) -> Seen {
        let accounts = w.store.all::<pill_proto::Account>().unwrap();
        let entries = |of: &dyn Fn(&pill_proto::Account) -> bool| -> Entries { accounts.iter().filter(|a| of(a)).filter_map(|a| Some((a.name.clone(), a.catalog.models.get(model)?.clone()))).collect() };
        let serves = |a: &pill_proto::Account| a.models.contains_key(model);
        let mut voices = entries(&|a| serves(a) && a.state != AccountState::Off);
        if voices.is_empty() {
            voices = entries(&serves);
        }
        let has_it = entries(&|_| true);
        let mut named = before.named.clone();
        named.retain(|account, _| has_it.contains_key(account));
        for (account, entry) in &has_it {
            let (efforts, speeds) = named.entry(account.clone()).or_default();
            efforts.extend(names_efforts(entry));
            speeds.extend(names_speeds(entry));
        }
        let workspace = w.store.find::<pill_proto::Workspace>(WORKSPACE_KEY).unwrap().unwrap();
        let routed = workspace.pill_router.as_ref().filter(|pr| pr.enabled).and_then(|pr| pr.models.get(model)).filter(|m| m.enabled);
        let router = routed.map(|m| (if m.efforts.is_empty() { family_efforts(model) } else { m.efforts.clone() }, m.speeds.clone()));
        let carried = router.is_some() && workspace.routing.harnesses.get("opencode").is_some_and(|auth| auth.mode == AuthMode::PillRouter);
        Seen { voices, has_it, named, router, carried, row: w.store.find::<pill_proto::Model>(model).unwrap() }
    }
}

/// What is right for the row where accounts serve the model and none of them
/// `names` any, nor is a family known: what it `had`, as it was.
///
/// Just what an account that left named still goes with it. As one that names
/// none begins to serve it, what others left there may go or stay.
fn in_silence(was: &Seen, is: &Seen, had: &[String], names: Names) -> Said {
    if was.voices.is_empty() || is.voices.keys().any(|account| !was.voices.contains_key(account)) {
        return vec![had.to_vec(), Vec::new()];
    }
    let took_it = was.voices.iter().any(|(account, entry)| !is.voices.contains_key(account) && names(entry).as_deref() == Some(had));
    vec![if took_it { Vec::new() } else { had.to_vec() }]
}

/// What is right for the row where no account serves the model: as an account
/// that has it off offers it (`offers`) or once named it (`named`, one that
/// names none any more), or pill-router's; none only where pill-router does
/// not carry it, or names none.
fn off_everywhere(offers: Said, named: Said, router: Vec<String>, carried: bool) -> Said {
    let mut right: Vec<_> = offers.into_iter().filter(|levels| !levels.is_empty()).collect();
    if !carried || router.is_empty() {
        right.push(Vec::new());
        right.extend(named);
    }
    right.push(router);
    right
}

/// What is wrong with the model's row after a step, from what was seen before
/// it (`was`) and after (`is`); none where nothing is.
fn wrong(was: &Seen, is: &Seen, model: &str) -> Option<String> {
    let Some(row) = &is.row else {
        return (!is.voices.is_empty()).then(|| format!("no row, though {:?} serve it", is.voices.keys()));
    };
    let family = family_efforts(model);
    let had = was.row.as_ref().map(|row| (row.efforts.clone(), row.speeds.clone())).unwrap_or_default();
    let (efforts, speeds) = if is.voices.is_empty() {
        let silent = |names: Names| is.has_it.iter().filter(|(_, entry)| names(entry).is_none()).map(|(account, _)| &is.named[account]).collect::<Vec<_>>();
        let (router_efforts, router_speeds) = is.router.clone().unwrap_or_default();
        // One that names no efforts any more has its family's, where known.
        let once_efforts = if family.is_empty() { silent(names_efforts).into_iter().flat_map(|named| named.0.clone()).collect() } else { Said::new() };
        let once_speeds = silent(names_speeds).into_iter().flat_map(|named| named.1.clone()).collect();
        (
            off_everywhere(is.has_it.values().map(CatalogModel::offered_efforts).collect(), once_efforts, router_efforts, is.carried),
            off_everywhere(is.has_it.values().map(|entry| entry.speeds.clone()).collect(), once_speeds, router_speeds, is.carried),
        )
    } else {
        // Levels one names stand over another's word that it takes none.
        let said = |names: Names| {
            let said: Said = is.voices.values().filter_map(names).collect();
            let levels: Said = said.iter().filter(|levels| !levels.is_empty()).cloned().collect();
            if levels.is_empty() { said } else { levels }
        };
        let (mut efforts, mut speeds) = (said(names_efforts), said(names_speeds));
        if efforts.is_empty() {
            efforts = if family.is_empty() { in_silence(was, is, &had.0, names_efforts) } else { vec![family] };
        }
        if speeds.is_empty() {
            speeds = in_silence(was, is, &had.1, names_speeds);
        }
        (efforts, speeds)
    };
    let mut out = Vec::new();
    if !efforts.contains(&row.efforts) {
        out.push(format!("efforts {:?}, not one of {efforts:?}", row.efforts));
    }
    if !speeds.contains(&row.speeds) {
        out.push(format!("speeds {:?}, not one of {speeds:?}", row.speeds));
    }
    if (!row.efforts.is_empty() && row.efforts_by.is_none()) || (!row.speeds.is_empty() && row.speeds_by.is_none()) {
        out.push(format!("nobody's word: efforts by {:?}, speeds by {:?}", row.efforts_by, row.speeds_by));
    }
    (!out.is_empty()).then(|| format!("{}; served by {:?}, {:?}", out.join("; "), row.accounts, row.state))
}

/// The ways back to Codex alone, walked after a sequence.
const BACKS: [&[Step]; 2] = [
    &[Disconnect, SignIn("Codex", CODEX), Account("Codex", true), Model("Codex", true), Lists("Codex", CODEX_LATER)],
    &[Connect(ROUTER_LATER), Remove("Codex"), SignIn("Codex", CODEX)],
];

/// The `n`th sequence of `length` of the `steps`, then `back`: how it goes
/// wrong, where it does, checking the row after each step.
fn walked(start: &Start, steps: &[Step], length: u32, n: usize, back: &[Step]) -> Option<String> {
    let mut rest = n;
    let mut sequence: Vec<Step> = Vec::new();
    for _ in 0..length {
        sequence.push(steps[rest % steps.len()]);
        rest /= steps.len();
    }
    sequence.extend(back);
    let mut w = start.world();
    let mut was = Seen::after(&w, start.model, &Seen::default());
    for (at, step) in sequence.iter().enumerate() {
        take(&mut w, start.model, *step);
        let is = Seen::after(&w, start.model, &was);
        if let Some(why) = wrong(&was, &is, start.model) {
            return Some(format!("{:?}: {why}", &sequence[..=at]));
        }
        was = is;
    }
    None
}

fn none_wrong(mut failures: Vec<String>, count: usize) {
    failures.sort();
    failures.dedup();
    assert!(failures.is_empty(), "{} ways of {count} walks end wrong:\n{}", failures.len(), failures.iter().take(150).cloned().collect::<Vec<_>>().join("\n"));
}

/// Walks every sequence of `length` of the `steps`, each with one of the ways
/// back in turn.
fn walk(start: Start, steps: &[Step], length: u32) -> usize {
    let count = steps.len().pow(length);
    // Turned by each step, so each step is walked with both ways back.
    let turn = |n: usize| (0..length).map(|at| n / steps.len().pow(at) % steps.len()).sum::<usize>();
    none_wrong((0..count).filter_map(|n| walked(&start, steps, length, n, BACKS[turn(n) % BACKS.len()])).collect(), count);
    count
}

/// [`walk`] with every way back, on every processor.
fn walk_all(start: Start, steps: &[Step], length: u32) {
    let count = steps.len().pow(length) * BACKS.len();
    let next = std::sync::atomic::AtomicUsize::new(0);
    let failures = std::sync::Mutex::new(Vec::new());
    std::thread::scope(|scope| {
        for _ in 0..std::thread::available_parallelism().map_or(1, usize::from) {
            scope.spawn(|| loop {
                let n = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                if n >= count {
                    break;
                }
                if let Some(why) = walked(&start, steps, length, n / BACKS.len(), BACKS[n % BACKS.len()]) {
                    failures.lock().unwrap().push(why);
                }
            });
        }
    });
    none_wrong(failures.into_inner().unwrap(), count);
}

const TWO: [(&str, Levels); 1] = [("Zen", ZEN)];
const THREE: [(&str, Levels); 2] = [("Zen", ZEN), ("Lab", LAB)];

const SHARED: Start = Start { model: MODEL, others: &TWO, router_first: false };
const ROUTERS_OWN: Start = Start { router_first: true, ..SHARED };
const SHARED_BY_THREE: Start = Start { others: &THREE, ..SHARED };

/// The steps that change most, walked three deep at every run.
const FEW: [Step; 12] = [
    NoEfforts("Codex"),
    StopsListing("Codex"),
    Model("Codex", false),
    Model("Codex", true),
    Remove("Codex"),
    SignIn("Codex", CODEX),
    Model("Zen", true),
    Model("Zen", false),
    RouterSays(ROUTER_LATER),
    RouterDrops,
    Disconnect,
    Connect(ROUTER),
];

const ALL: [Step; 27] = [
    Lists("Codex", CODEX),
    Lists("Codex", CODEX_LATER),
    Lists("Codex", SILENT),
    NoEfforts("Codex"),
    StopsListing("Codex"),
    Model("Codex", false),
    Model("Codex", true),
    Account("Codex", false),
    Account("Codex", true),
    Remove("Codex"),
    SignIn("Codex", CODEX),
    Lists("Zen", ZEN),
    Lists("Zen", SILENT),
    Model("Zen", true),
    Model("Zen", false),
    Account("Zen", false),
    Account("Zen", true),
    Remove("Zen"),
    RouterSays(ROUTER),
    RouterSays(ROUTER_LATER),
    RouterDrops,
    RouterModel(false),
    RouterModel(true),
    RouterEnabled(false),
    RouterEnabled(true),
    Disconnect,
    Connect(ROUTER),
];

const WITH_LAB: [Step; 14] = [
    NoEfforts("Codex"),
    StopsListing("Codex"),
    Model("Codex", false),
    Account("Codex", false),
    Remove("Codex"),
    Model("Zen", true),
    Model("Zen", false),
    Remove("Zen"),
    Model("Lab", true),
    Model("Lab", false),
    Lists("Lab", SILENT),
    RouterSays(ROUTER_LATER),
    Disconnect,
    OpencodeOnRouter(false),
];

/// Accounts that stop naming any, one by one, and leave: four deep.
const GOING_SILENT: [Step; 10] = [
    Lists("Codex", SILENT),
    Lists("Zen", SILENT),
    Lists("Lab", SILENT),
    Model("Zen", true),
    Model("Lab", true),
    Model("Zen", false),
    Account("Codex", false),
    Account("Codex", true),
    Remove("Codex"),
    Remove("Zen"),
];

#[test]
fn a_row_has_the_levels_of_what_serves_it_after_any_three_changes() {
    assert_eq!(walk(SHARED, &FEW, 3), 12 * 12 * 12);
}

#[test]
fn a_row_pill_router_made_has_the_levels_of_what_serves_it_after_any_two_changes() {
    assert_eq!(walk(ROUTERS_OWN, &ALL, 2), 27 * 27);
}

#[test]
fn a_row_two_accounts_and_pill_router_share_follows_any_two_changes() {
    assert_eq!(walk(SHARED, &ALL, 2), 27 * 27);
}

#[test]
fn a_row_three_accounts_and_pill_router_share_follows_any_two_changes() {
    assert_eq!(walk(SHARED_BY_THREE, &WITH_LAB, 2), 14 * 14);
}

/// The same where no family is known for the model, so its efforts are only
/// ever what a source named, as its speeds are.
#[test]
fn a_row_of_no_known_family_follows_any_two_changes() {
    assert_eq!(walk(Start { model: NO_FAMILY, ..SHARED }, &ALL, 2), 27 * 27);
    assert_eq!(walk(Start { model: NO_FAMILY, ..ROUTERS_OWN }, &ALL, 2), 27 * 27);
}

/// The whole walk, three deep: minutes long, so run by hand
/// (`cargo nextest run --run-ignored only`).
#[test]
#[ignore = "minutes long: run by hand when the reducer's rules for levels change"]
fn deep_two_accounts() {
    walk_all(SHARED, &ALL, 3);
}

#[test]
#[ignore = "minutes long: run by hand when the reducer's rules for levels change"]
fn deep_a_row_pill_router_made() {
    walk_all(ROUTERS_OWN, &ALL, 3);
}

#[test]
#[ignore = "minutes long: run by hand when the reducer's rules for levels change"]
fn deep_three_accounts() {
    walk_all(SHARED_BY_THREE, &WITH_LAB, 3);
}

#[test]
#[ignore = "minutes long: run by hand when the reducer's rules for levels change"]
fn deep_no_known_family() {
    assert!(family_efforts(NO_FAMILY).is_empty());
    walk_all(Start { model: NO_FAMILY, ..SHARED }, &ALL, 3);
}

#[test]
#[ignore = "minutes long: run by hand when the reducer's rules for levels change"]
fn deep_a_row_pill_router_made_of_no_known_family() {
    walk_all(Start { model: NO_FAMILY, ..ROUTERS_OWN }, &ALL, 3);
}

#[test]
#[ignore = "minutes long: run by hand when the reducer's rules for levels change"]
fn deep_three_accounts_that_go_silent() {
    walk_all(SHARED_BY_THREE, &GOING_SILENT, 4);
}
