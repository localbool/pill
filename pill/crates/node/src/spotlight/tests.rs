//! Every rule of a look, on a list in memory and folders made for each
//! test: no test reads or changes a real Spotlight list.

use super::*;
use std::collections::HashSet;

/// A list in memory, and what goes wrong with it.
#[derive(Default)]
struct InMemoryExclusionStore(Mutex<Held>);

#[derive(Default)]
struct Held {
    list: Vec<String>,
    /// Every change asked for, in order.
    asked: Vec<(String, bool)>,
    /// Refused as asked: to put on, to take off.
    no_add: HashSet<String>,
    no_remove: HashSet<String>,
    /// Said done, and not done.
    lies: bool,
    /// Said done, and done only once [`Held::settle`] is called.
    slow: bool,
    late: Vec<(String, bool)>,
    /// An entry of someone else's that goes with the next change.
    loses: Option<String>,
    unreadable: bool,
    /// The list cannot be read once a change was made.
    blinds: bool,
}

impl Held {
    fn put(&mut self, path: &str, excluded: bool) {
        self.list.retain(|had| had != path);
        if excluded {
            self.list.push(path.to_owned());
        }
    }
    /// What was said done late is done.
    fn settle(&mut self) {
        for (path, excluded) in std::mem::take(&mut self.late) {
            self.put(&path, excluded);
        }
    }
}

impl InMemoryExclusionStore {
    fn with(list: &[&str]) -> Self {
        let store = Self::default();
        store.held().list = list.iter().map(|path| (*path).to_owned()).collect();
        store
    }
    fn held(&self) -> std::sync::MutexGuard<'_, Held> {
        self.0.lock().unwrap()
    }
    fn sorted(&self) -> Vec<String> {
        let mut list = self.held().list.clone();
        list.sort();
        list
    }
    fn asked(&self) -> Vec<(String, bool)> {
        std::mem::take(&mut self.held().asked)
    }
}

impl ExclusionStore for InMemoryExclusionStore {
    fn available(&self) -> bool {
        true
    }
    fn list(&self) -> Result<Vec<String>, String> {
        let held = self.held();
        if held.unreadable { Err("macOS did not give its list of excluded folders".into()) } else { Ok(held.list.clone()) }
    }
    fn set(&self, path: &str, excluded: bool) -> Result<(), String> {
        let mut held = self.held();
        held.asked.push((path.to_owned(), excluded));
        if (excluded && held.no_add.contains(path)) || (!excluded && held.no_remove.contains(path)) {
            return Err(refused_with(-1));
        }
        held.unreadable |= held.blinds;
        if let Some(lost) = held.loses.take() {
            held.list.retain(|had| *had != lost);
        }
        if held.lies {
            return Ok(());
        }
        if held.slow {
            held.late.push((path.to_owned(), excluded));
            return Ok(());
        }
        held.put(path, excluded);
        Ok(())
    }
}

/// A Mac's folders, in one made for the test.
struct Mac {
    root: PathBuf,
    machine: Machine,
}

impl Drop for Mac {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

impl Mac {
    /// A home with Pill's folder in it, and `folders` of the home's.
    fn new(folders: &[&str]) -> Mac {
        let root = std::env::temp_dir().join(format!("pill-node-spotlight-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let root = std::fs::canonicalize(root).unwrap();
        let home = root.join("home/sam");
        let machine = Machine { data: home.join(".pill/node"), home, volumes: root.join("Volumes"), settle: Duration::ZERO };
        let mac = Mac { root, machine };
        std::fs::create_dir_all(&mac.machine.data).unwrap();
        std::fs::create_dir_all(&mac.machine.volumes).unwrap();
        for folder in folders {
            mac.make(folder);
        }
        mac
    }
    fn make(&self, folder: &str) {
        std::fs::create_dir_all(self.machine.full(folder)).unwrap();
    }
    /// A `~/...` path in full.
    fn at(&self, path: &str) -> String {
        self.machine.full(path).to_str().unwrap().to_owned()
    }
    fn look(&self, store: &InMemoryExclusionStore, want: &Want) -> NodeSpotlightReport {
        look(store, &self.machine, want, None, 10)
    }
    /// Those of the ledger not seen on the list yet.
    fn late(&self) -> Vec<String> {
        Ledger::read(&self.machine.data).unwrap().late.into_iter().collect()
    }
    fn ledger(&self) -> Vec<String> {
        Ledger::read(&self.machine.data).unwrap().folders.into_keys().collect()
    }
}

fn on() -> Want {
    Want { settings: NodeSpotlightSettings { enabled: true, rev: 1, ..Default::default() }, projects: vec![] }
}
fn off() -> Want {
    Want { settings: NodeSpotlightSettings { rev: 2, ..Default::default() }, projects: vec![] }
}
fn strings(of: &[&str]) -> Vec<String> {
    of.iter().map(|one| (*one).to_owned()).collect()
}
/// Each folder of a report: its path, category, state and reason.
fn told(report: &NodeSpotlightReport) -> Vec<(&str, SpotlightCategory, SpotlightEntryState, Option<&str>)> {
    report.entries.iter().map(|entry| (entry.path.as_str(), entry.category, entry.state, entry.reason.as_deref())).collect()
}
fn state(report: &NodeSpotlightReport, path: &str) -> Option<SpotlightEntryState> {
    report.entries.iter().find(|entry| entry.path == path).map(|entry| entry.state)
}

use SpotlightCategory::{Ai, Code, Custom, Pill, Project};
use SpotlightEntryState::{AlreadyExcluded, Covered, Error, ExcludedByPill, KeptIndexed, Skipped, StillExcluded};

/// Off, nothing is looked for, asked or noted.
#[test]
fn off_changes_nothing() {
    let mac = Mac::new(&["~/Code", "~/.claude"]);
    let store = InMemoryExclusionStore::with(&["/someone/elses"]);
    let report = mac.look(&store, &Want::default());
    assert!(report.available && !report.enabled && report.entries.is_empty() && report.managed_count == 0 && report.last_error.is_none());
    assert!(store.asked().is_empty());
    assert!(!mac.machine.data.join(LEDGER_FILE).exists());
}

/// On, what is there of each category is excluded and noted; what is not
/// there is said only of folders someone named; off again, the list is as it
/// was, whatever else is on it.
#[test]
fn on_excludes_what_is_there_and_off_puts_the_list_back_as_it_was() {
    let mac = Mac::new(&["~/Code", "~/.claude", "~/Library/Application Support/Claude", "~/work/atlas", "~/Exports"]);
    let before = ["/someone/elses", "/Volumes/Studio/film"];
    let store = InMemoryExclusionStore::with(&before);
    let mut want = on();
    want.projects = strings(&["~/work/atlas", "~/work/gone"]);
    want.settings.extra_paths = strings(&["~/Exports", "~/not-there"]);
    let report = mac.look(&store, &want);
    assert_eq!(
        told(&report),
        [
            ("~/.pill/node", Pill, ExcludedByPill, None),
            ("~/work/atlas", Project, ExcludedByPill, None),
            ("~/work/gone", Project, Skipped, Some("missing")),
            ("~/.claude", Ai, ExcludedByPill, None),
            ("~/Library/Application Support/Claude", Ai, ExcludedByPill, None),
            ("~/Code", Code, ExcludedByPill, None),
            ("~/Exports", Custom, ExcludedByPill, None),
            ("~/not-there", Custom, Skipped, Some("missing")),
        ]
    );
    assert_eq!((report.managed_count, report.settings_rev, report.enabled), (6, 1, true));
    assert_eq!(report.home.as_deref(), mac.machine.home.to_str());
    assert_eq!(mac.ledger().len(), 6);
    store.asked();

    let again = mac.look(&store, &want);
    assert_eq!(told(&again), told(&report));
    assert!(store.asked().is_empty(), "as it is to be already: nothing is asked of macOS");

    let report = mac.look(&store, &off());
    assert!(!report.enabled && report.managed_count == 0 && report.entries.is_empty() && report.settings_rev == 2);
    let mut had = strings(&before);
    had.sort();
    assert_eq!(store.sorted(), had);
    assert!(mac.ledger().is_empty());
}

/// A folder excluded in macOS before Pill is said so, noted nowhere, and
/// never given back: not when it is turned off, kept indexed or let go of.
#[test]
fn what_the_member_excluded_by_hand_is_never_pills() {
    let mac = Mac::new(&["~/Code", "~/.codex", "~/Exports"]);
    // As macOS may write them: a slash at the end, the data volume's path.
    let hand = [format!("{}/", mac.at("~/Code")), format!("/System/Volumes/Data{}", mac.at("~/Exports"))];
    let store = InMemoryExclusionStore::with(&[&hand[0], &hand[1]]);
    let mut want = on();
    want.settings.extra_paths = strings(&["~/Exports"]);
    let report = mac.look(&store, &want);
    assert_eq!((state(&report, "~/Code"), state(&report, "~/Exports"), state(&report, "~/.codex")), (Some(AlreadyExcluded), Some(AlreadyExcluded), Some(ExcludedByPill)));
    assert_eq!((report.already_excluded_count, report.managed_count), (2, 2));
    want.settings.keep_indexed_paths = strings(&["~/Code"]);
    want.settings.extra_paths.clear();
    let report = mac.look(&store, &want);
    assert_eq!(state(&report, "~/Code"), Some(AlreadyExcluded), "still out of Spotlight, by the member's own hand");
    mac.look(&store, &off());
    let mut left = hand.to_vec();
    left.sort();
    assert_eq!(store.sorted(), left);
    assert!(store.asked().iter().all(|(path, _)| !hand.contains(path)), "never even asked about");
}

/// One Pill excluded that the member took off by hand is put back while it
/// is on, and let go of quietly once it is off.
#[test]
fn one_taken_off_by_hand_is_put_back_while_on() {
    let mac = Mac::new(&["~/Code"]);
    let store = InMemoryExclusionStore::default();
    mac.look(&store, &on());
    store.held().list.retain(|path| *path != mac.at("~/Code"));
    assert_eq!(state(&mac.look(&store, &on()), "~/Code"), Some(ExcludedByPill));
    store.held().list.clear();
    store.asked();
    let report = mac.look(&store, &off());
    assert!(report.managed_count == 0 && report.error_count == 0 && mac.ledger().is_empty() && store.asked().is_empty());
}

/// An entry of someone else's that goes as Pill changes the list stops the
/// look: nothing more is changed, and what Pill did is still noted.
#[test]
fn a_look_stops_when_an_entry_of_anyone_elses_goes() {
    let mac = Mac::new(&["~/Code", "~/.claude", "~/.codex"]);
    let store = InMemoryExclusionStore::with(&["/someone/elses", "/another"]);
    store.held().loses = Some("/someone/elses".into());
    let report = mac.look(&store, &on());
    assert!(report.last_error.as_deref().is_some_and(|why| why.contains("Another folder left")), "{:?}", report.last_error);
    assert_eq!(store.asked().len(), 1, "it stopped at the first");
    assert_eq!((report.managed_count, mac.ledger().len()), (1, 1), "the one it did exclude is still its own to give back");
    // The same as it gives back.
    mac.look(&store, &on());
    store.asked();
    store.held().loses = Some("/another".into());
    let report = mac.look(&store, &off());
    assert!(report.last_error.is_some() && store.asked().len() == 1);
    assert!(report.managed_count > 0, "the rest is still excluded, and said");
    let report = mac.look(&store, &off());
    assert!(report.last_error.is_none() && report.managed_count == 0 && store.sorted().is_empty());
}

/// Folders macOS would not take back stay noted and counted, and go at a
/// later look.
#[test]
fn what_could_not_be_given_back_stays_noted_and_is_tried_again() {
    let mac = Mac::new(&["~/Code", "~/.claude", "~/.codex"]);
    let store = InMemoryExclusionStore::default();
    mac.look(&store, &on());
    store.held().no_remove = [mac.at("~/Code"), mac.at("~/.codex")].into();
    let report = mac.look(&store, &off());
    assert_eq!((report.enabled, report.managed_count, report.error_count, report.last_error.as_deref()), (false, 2, 2, None));
    assert_eq!(told(&report).iter().map(|(path, _, state, _)| (*path, *state)).collect::<Vec<_>>(), [("~/.codex", StillExcluded), ("~/Code", StillExcluded)]);
    assert_eq!(mac.ledger().len(), 2);
    store.held().no_remove.clear();
    let report = mac.look(&store, &off());
    assert!(report.managed_count == 0 && report.entries.is_empty() && store.sorted().is_empty() && mac.ledger().is_empty());
}

/// One macOS will not exclude is said with its reason and not noted; the
/// others are excluded all the same, those inside it too.
#[test]
fn one_failure_fails_one_folder() {
    let mac = Mac::new(&["~/Code/atlas", "~/.claude"]);
    let store = InMemoryExclusionStore::default();
    store.held().no_add = [mac.at("~/Code")].into();
    let mut want = on();
    want.projects = strings(&["~/Code/atlas"]);
    let report = mac.look(&store, &want);
    assert_eq!(state(&report, "~/Code"), Some(Error));
    assert!(report.entries.iter().any(|entry| entry.path == "~/Code" && entry.reason.as_deref() == Some("macOS refused the change")));
    assert_eq!((state(&report, "~/Code/atlas"), state(&report, "~/.claude"), report.error_count), (Some(ExcludedByPill), Some(ExcludedByPill), 1));
    assert!(!mac.ledger().contains(&mac.at("~/Code")));
    // Taken at last: the one inside it needs no entry of its own.
    store.held().no_add.clear();
    let report = mac.look(&store, &want);
    assert_eq!((state(&report, "~/Code"), state(&report, "~/Code/atlas")), (Some(ExcludedByPill), None));
    assert!(!store.sorted().contains(&mac.at("~/Code/atlas")));
}

/// A change macOS says it made and does not show is no success, and is
/// still Pill's: asked for again at the next look.
#[test]
fn a_change_that_does_not_show_is_a_failure() {
    let mac = Mac::new(&[]);
    let store = InMemoryExclusionStore::default();
    store.held().lies = true;
    let report = mac.look(&store, &on());
    assert_eq!(told(&report), [("~/.pill/node", Pill, Error, Some("macOS did not keep the change"))]);
    assert_eq!((report.managed_count, report.error_count), (0, 1));
    assert_eq!(mac.ledger(), [mac.at("~/.pill/node")]);
    store.held().lies = false;
    let report = mac.look(&store, &on());
    assert_eq!((state(&report, "~/.pill/node"), report.managed_count), (Some(ExcludedByPill), 1));
}

/// One that shows only after the look that made it is Pill's all the same,
/// never the member's: excluded by Pill at the next look, and given back
/// once it is off.
#[test]
fn an_exclusion_that_shows_late_is_still_pills() {
    for next in [on(), off()] {
        let mac = Mac::new(&["~/Code"]);
        let store = InMemoryExclusionStore::with(&["/someone/elses"]);
        store.held().slow = true;
        let report = mac.look(&store, &on());
        assert_eq!((state(&report, "~/Code"), report.managed_count), (Some(Error), 0));
        store.held().settle();
        store.held().slow = false;
        let report = mac.look(&store, &next);
        if next.settings.enabled {
            assert_eq!((state(&report, "~/Code"), state(&report, "~/.pill/node"), report.already_excluded_count), (Some(ExcludedByPill), Some(ExcludedByPill), 0));
        } else {
            assert_eq!(store.sorted(), ["/someone/elses"]);
            assert!(mac.ledger().is_empty() && report.managed_count == 0);
        }
    }
    // Turned off before it ever showed: taken back all the same, so it is
    // not there once macOS has done both.
    let mac = Mac::new(&["~/Code"]);
    let store = InMemoryExclusionStore::default();
    store.held().slow = true;
    mac.look(&store, &on());
    mac.look(&store, &off());
    store.held().settle();
    assert!(store.sorted().is_empty() && mac.ledger().is_empty());
    // Taken off late, the same: it stays Pill's until it is off the list.
    let mac = Mac::new(&["~/Code"]);
    let store = InMemoryExclusionStore::default();
    mac.look(&store, &on());
    store.held().slow = true;
    let report = mac.look(&store, &off());
    assert!(report.entries.iter().all(|entry| entry.state == StillExcluded && entry.reason.as_deref() == Some("macOS did not keep the change")) && report.error_count == 2);
    store.held().settle();
    store.held().slow = false;
    let report = mac.look(&store, &off());
    assert!(report.entries.is_empty() && mac.ledger().is_empty() && store.sorted().is_empty());
}

/// Turned off before it showed, and macOS refuses to take it back: it is
/// said, and stays Pill's, so it goes once it can. The node's folder waits.
#[test]
fn a_late_exclusion_that_could_not_be_taken_back_stays_noted() {
    let mac = Mac::new(&["~/Code"]);
    let store = InMemoryExclusionStore::default();
    store.held().slow = true;
    mac.look(&store, &on());
    store.held().no_remove = [mac.at("~/Code")].into();
    let report = mac.look(&store, &off());
    assert_eq!(told(&report), [("~/Code", Code, StillExcluded, Some("macOS refused the change"))]);
    assert_eq!((report.error_count, mac.ledger(), mac.late()), (1, vec![mac.at("~/Code")], vec![mac.at("~/Code")]));
    let left = undo_on(&store, &mac.machine).unwrap_err();
    assert!(left.contains("~/Code") && left.contains("macOS refused the change"), "{left}");
    assert_eq!(mac.ledger(), [mac.at("~/Code")]);
    // It shows after all, and is still known for Pill's.
    store.held().settle();
    store.held().slow = false;
    store.held().no_remove.clear();
    assert!(store.sorted().contains(&mac.at("~/Code")));
    mac.look(&store, &off());
    assert!(store.sorted().is_empty() && mac.ledger().is_empty() && mac.late().is_empty());
    // Gone from the disk, it hides nothing: tried again, and not said.
    store.held().slow = true;
    mac.look(&store, &on());
    store.held().no_remove = [mac.at("~/Code")].into();
    std::fs::remove_dir_all(mac.at("~/Code")).unwrap();
    let report = mac.look(&store, &off());
    assert_eq!((report.error_count, mac.ledger()), (0, vec![mac.at("~/Code")]));
}

/// macOS takes a change and its list cannot be read after: whether it was
/// made is not known, so it is noted as not seen yet, and taken back when it
/// is turned off before it shows.
#[test]
fn an_exclusion_whose_list_could_not_be_read_after_is_not_left_behind() {
    let mac = Mac::new(&["~/Code"]);
    let store = InMemoryExclusionStore::default();
    (store.held().slow, store.held().blinds) = (true, true);
    let report = mac.look(&store, &on());
    assert!(report.last_error.is_some() && store.asked().len() == 1);
    assert_eq!((mac.ledger().len(), mac.late()), (1, mac.ledger()));
    let noted = mac.ledger();
    (store.held().unreadable, store.held().blinds) = (false, false);
    let report = mac.look(&store, &off());
    assert!(report.last_error.is_none() && report.entries.is_empty());
    assert_eq!(store.asked(), [(noted[0].clone(), false)]);
    store.held().settle();
    assert!(store.sorted().is_empty() && mac.ledger().is_empty() && mac.late().is_empty());
}

/// One that shows by a later look is late no more: taken off by hand from
/// then on, nothing is asked of macOS as it is turned off.
#[test]
fn a_late_exclusion_is_late_no_more_once_it_shows() {
    let mac = Mac::new(&["~/Code"]);
    let store = InMemoryExclusionStore::default();
    store.held().slow = true;
    mac.look(&store, &on());
    assert_eq!(mac.late().len(), 2);
    store.held().settle();
    store.held().slow = false;
    store.asked();
    let report = mac.look(&store, &on());
    assert_eq!((state(&report, "~/Code"), mac.late().len(), mac.ledger().len()), (Some(ExcludedByPill), 0, 2));
    store.held().list.clear();
    mac.look(&store, &off());
    assert!(store.asked().is_empty() && mac.ledger().is_empty());
    // One that shows at once never stays marked.
    mac.look(&store, &on());
    assert!(mac.late().is_empty() && mac.ledger().len() == 2);
}

/// Asked for, not shown, asked for again and refused: the first may show
/// yet, so it is still Pill's. One refused the first time is not.
#[test]
fn a_late_exclusion_refused_when_asked_again_is_still_pills() {
    let mac = Mac::new(&["~/Code"]);
    let store = InMemoryExclusionStore::default();
    store.held().slow = true;
    mac.look(&store, &on());
    store.held().no_add = [mac.at("~/Code")].into();
    let report = mac.look(&store, &on());
    assert!(told(&report).contains(&("~/Code", Code, Error, Some("macOS refused the change"))), "{report:?}");
    assert!(mac.ledger().contains(&mac.at("~/Code")));
    store.held().settle();
    store.held().slow = false;
    assert_eq!(state(&mac.look(&store, &on()), "~/Code"), Some(ExcludedByPill));
    mac.look(&store, &off());
    assert!(store.sorted().is_empty() && mac.ledger().is_empty());
    mac.look(&store, &on());
    assert_eq!(mac.ledger(), [mac.at("~/.pill/node")], "refused outright: never noted");
    assert!(mac.late().is_empty());
}

/// macOS that could be reached for the change and not for the list after it:
/// what is excluded is still counted right.
#[test]
fn a_look_that_stops_counts_what_is_excluded_then() {
    struct Goes(InMemoryExclusionStore, std::sync::atomic::AtomicU32);
    impl ExclusionStore for Goes {
        fn available(&self) -> bool {
            true
        }
        fn list(&self) -> Result<Vec<String>, String> {
            // Read as the look begins, after its first change, then no more.
            if self.1.fetch_add(1, Ordering::Relaxed) < 2 { self.0.list() } else { Err("macOS did not give its list of excluded folders".into()) }
        }
        fn set(&self, path: &str, excluded: bool) -> Result<(), String> {
            self.0.set(path, excluded)
        }
    }
    let mac = Mac::new(&["~/Code", "~/.claude", "~/.codex"]);
    let store = Goes(InMemoryExclusionStore::default(), Default::default());
    let report = look(&store, &mac.machine, &on(), None, 10);
    assert_eq!((report.managed_count, store.0.sorted().len(), report.last_error.is_some()), (2, 2, true));
    // One noted and gone from the disk is not among them.
    let store = Goes(store.0, 1.into());
    std::fs::remove_dir_all(store.0.sorted().into_iter().find(|path| !path.contains(".pill")).unwrap()).unwrap();
    let report = look(&store, &mac.machine, &off(), None, 11);
    assert!(report.last_error.is_some() && report.managed_count <= 1, "{report:?}");
}

/// A link is never followed to what it names, and never excluded; the links
/// on the way to a folder are.
#[cfg(unix)]
#[test]
fn a_link_is_refused_and_a_folder_past_one_is_its_real_self() {
    let mac = Mac::new(&["~/Pictures/album", "~/real/app"]);
    std::os::unix::fs::symlink(mac.at("~/Pictures/album"), mac.at("~/Code")).unwrap();
    std::os::unix::fs::symlink(mac.at("~/Pictures/album"), mac.at("~/work")).unwrap();
    std::os::unix::fs::symlink(mac.at("~/real"), mac.at("~/way")).unwrap();
    let store = InMemoryExclusionStore::default();
    let mut want = on();
    want.projects = strings(&["~/work"]);
    want.settings.extra_paths = strings(&["~/way/app"]);
    let report = mac.look(&store, &want);
    assert_eq!((report.entries.iter().find(|e| e.path == "~/Code").unwrap().reason.as_deref(), report.entries.iter().find(|e| e.path == "~/work").unwrap().reason.as_deref()), (Some("link"), Some("link")));
    assert_eq!(state(&report, "~/way/app"), Some(ExcludedByPill), "said as the member wrote it, so it can be taken away by that name");
    let mut listed = vec![mac.at("~/.pill/node"), mac.at("~/real/app")];
    listed.sort();
    assert_eq!(store.sorted(), listed);
}

/// A person's own folders, a home and what is around it, the machine's roots:
/// never, named by a project, by the member, in another case or by a longer
/// way round.
#[test]
fn a_protected_folder_is_never_excluded_whoever_names_it() {
    let mac = Mac::new(&["~/Documents/work", "~/Library/Application Support", "~/Desktop", "~/Downloads", "~/Pictures", "~/Movies", "~/Music"]);
    let around = mac.machine.home.parent().unwrap().to_str().unwrap().to_owned();
    let store = InMemoryExclusionStore::default();
    let mut want = on();
    want.projects = [
        "/", "~", "/System", "/Library", "/Applications", "/Users", "/Volumes", "/private", "/tmp", "/var", "/Volumes/Studio", "~/Desktop", "~/Documents", "~/Downloads", "~/Library", "~/Library/Application Support", "~/Pictures", "~/Movies", "~/Music", "~/documents",
        &mac.at("~/Documents"), &mac.at("~"), &around,
    ]
    .map(str::to_owned)
    .to_vec();
    want.settings.extra_paths = want.projects.clone();
    want.settings.extra_paths.push("~/Documents/work".into());
    let report = mac.look(&store, &want);
    for entry in report.entries.iter().filter(|entry| entry.category == Project) {
        assert_eq!((entry.state, entry.reason.as_deref()), (Skipped, Some("protected")), "{}", entry.path);
    }
    assert!(report.entries.iter().filter(|entry| entry.category == Project).count() >= 19);
    assert_eq!(state(&report, "~/Documents/work"), Some(ExcludedByPill), "a folder inside one is the member's to exclude");
    let mut listed = vec![mac.at("~/.pill/node"), mac.at("~/Documents/work")];
    listed.sort();
    assert_eq!(store.sorted(), listed);
    // By what it is, past what its letters say.
    let protected = vec![id_of(&std::fs::metadata(mac.at("~/Documents/work")).unwrap()).unwrap_or_default()];
    if cfg!(unix) {
        assert_eq!(mac.machine.find(Path::new(&mac.at("~/Documents/work")), &protected), Found::Protected);
    }
}

/// Inside a folder that is out already, nothing is added: found ones are
/// left out of the report, the member's own say which folder they are in.
#[test]
fn a_folder_inside_an_excluded_one_adds_nothing() {
    let mac = Mac::new(&["~/Code/atlas", "~/Code/exports", "~/other/deep/app"]);
    let store = InMemoryExclusionStore::with(&[&mac.at("~/other")]);
    let mut want = on();
    want.projects = strings(&["~/Code/atlas", "~/other/deep/app"]);
    want.settings.extra_paths = strings(&["~/Code/exports", "~/other/deep"]);
    let report = mac.look(&store, &want);
    assert_eq!(
        told(&report),
        [("~/.pill/node", Pill, ExcludedByPill, None), ("~/Code", Code, ExcludedByPill, None), ("~/Code/exports", Custom, Covered, Some("~/Code")), ("~/other/deep", Custom, Covered, Some("~/other"))]
    );
    // One like it in name alone is not inside it.
    assert!(!inside("/a/Code2", "/a/Code") && inside("/a/Code/x", "/a/Code") && !inside("/a/Code", "/a/Code") && inside("/a", "/") && !inside("/", "/"));

    // Excluded by itself, then a folder around it is: never both, and never
    // neither, not for a moment.
    let mac = Mac::new(&["~/work/atlas"]);
    let store = InMemoryExclusionStore::default();
    want = on();
    want.projects = strings(&["~/work/atlas"]);
    mac.look(&store, &want);
    store.asked();
    want.settings.extra_paths = strings(&["~/work"]);
    mac.look(&store, &want);
    assert_eq!(store.asked(), [(mac.at("~/work"), true), (mac.at("~/work/atlas"), false)]);
}

/// A folder kept indexed goes back into Spotlight, keeps its row and its
/// category, and is excluded again once it is no longer kept; those inside
/// it stand for themselves meanwhile.
#[test]
fn a_kept_folder_keeps_its_row_and_uncovers_what_is_inside_it() {
    let mac = Mac::new(&["~/Code/atlas"]);
    let store = InMemoryExclusionStore::default();
    let mut want = on();
    want.projects = strings(&["~/Code/atlas"]);
    mac.look(&store, &want);
    want.settings.keep_indexed_paths = vec![mac.at("~/Code")];
    let report = mac.look(&store, &want);
    assert_eq!(told(&report)[1..], [("~/Code/atlas", Project, ExcludedByPill, None), ("~/Code", Code, KeptIndexed, None)]);
    assert_eq!((report.kept_indexed_count, report.managed_count), (1, 2));
    assert!(!store.sorted().contains(&mac.at("~/Code")));
    // Kept too, and then the folder around it excluded: it is out with it,
    // so it is not said to be kept.
    want.settings.keep_indexed_paths = strings(&["~/Code/atlas"]);
    let report = mac.look(&store, &want);
    assert_eq!((state(&report, "~/Code"), state(&report, "~/Code/atlas")), (Some(ExcludedByPill), None));
    // One that would not go back says so on its own row.
    want.settings.keep_indexed_paths = strings(&["~/Code"]);
    store.held().no_remove = [mac.at("~/Code")].into();
    let report = mac.look(&store, &want);
    assert_eq!(state(&report, "~/Code"), Some(StillExcluded));
    assert_eq!(report.entries.iter().filter(|entry| entry.path == "~/Code").count(), 1);
}

/// What macOS will not give back is said so whichever way it is let go of,
/// never as one it would not exclude: kept indexed, taken off the member's
/// own, or no longer in any project.
#[test]
fn what_would_not_go_back_is_still_excluded_and_said_so() {
    let mac = Mac::new(&["~/Code", "~/Exports", "~/work/atlas"]);
    let store = InMemoryExclusionStore::default();
    let mut want = on();
    want.projects = strings(&["~/work/atlas"]);
    want.settings.extra_paths = strings(&["~/Exports"]);
    mac.look(&store, &want);
    store.held().no_remove = ["~/Code", "~/Exports", "~/work/atlas"].map(|path| mac.at(path)).into();
    want.settings.keep_indexed_paths = strings(&["~/Code"]);
    want.settings.extra_paths.clear();
    want.projects.clear();
    let report = mac.look(&store, &want);
    let why = Some("macOS refused the change");
    assert_eq!(told(&report)[1..], [("~/work/atlas", Project, StillExcluded, why), ("~/Code", Code, StillExcluded, why), ("~/Exports", Custom, StillExcluded, why)]);
    assert_eq!((report.error_count, report.managed_count, report.kept_indexed_count), (3, 4, 0));
}

/// One of Pill's that cannot be looked at for a moment is left excluded, not
/// given back and excluded again; one never excluded says why it is not.
#[cfg(unix)]
#[test]
fn a_folder_that_cannot_be_looked_at_is_left_as_it_is() {
    use std::os::unix::fs::PermissionsExt;
    let mac = Mac::new(&["~/work/atlas", "~/shut/new", "~/Code"]);
    let store = InMemoryExclusionStore::default();
    let mut want = on();
    want.projects = strings(&["~/work/atlas"]);
    mac.look(&store, &want);
    let mode = |path: &str, mode| std::fs::set_permissions(mac.at(path), std::fs::Permissions::from_mode(mode)).unwrap();
    mode("~/work", 0o000);
    mode("~/shut", 0o000);
    // Root reads past any mode: there is nothing to see then.
    let sees = std::fs::symlink_metadata(mac.at("~/work/atlas")).is_ok();
    store.asked();
    want.projects = strings(&["~/work/atlas", "~/shut/new"]);
    let report = mac.look(&store, &want);
    let asked = store.asked();
    mode("~/work", 0o700);
    mode("~/shut", 0o700);
    if sees {
        return;
    }
    assert!(asked.is_empty(), "{asked:?}");
    assert_eq!(state(&report, "~/work/atlas"), Some(ExcludedByPill));
    assert!(report.entries.iter().any(|entry| entry.path == "~/shut/new" && entry.state == Error && entry.reason.as_deref() == Some("No permission to read it")), "{report:?}");
    assert!(mac.ledger().contains(&mac.at("~/work/atlas")));
}

/// A reason is in a person's words, with no number of the system's in it.
#[test]
fn why_a_folder_is_not_as_asked_is_said_in_plain_words() {
    use std::io::{Error as IoError, ErrorKind};
    assert_eq!(unreadable(&IoError::from_raw_os_error(13)), Found::Unreadable("No permission to read it"));
    assert_eq!(unreadable(&IoError::new(ErrorKind::PermissionDenied, "x")), Found::Unreadable("No permission to read it"));
    assert_eq!(unreadable(&IoError::from_raw_os_error(5)), Found::Unreadable("It could not be read"));
    assert_eq!(refused_with(-36), "macOS refused the change");
}

/// A folder of several categories is of the first, once, however each names
/// it.
#[test]
fn a_folder_is_of_one_category() {
    let mac = Mac::new(&["~/Code", "~/.claude"]);
    let store = InMemoryExclusionStore::default();
    let mut want = on();
    want.projects = vec!["~/.claude".into(), mac.at("~/.claude"), "~/.pill/node".into()];
    want.settings.extra_paths = strings(&["~/Code", "~/.claude", "~/.pill/node"]);
    let report = mac.look(&store, &want);
    assert_eq!(told(&report), [("~/.pill/node", Pill, ExcludedByPill, None), ("~/.claude", Project, ExcludedByPill, None), ("~/Code", Code, ExcludedByPill, None)]);
}

/// One the member added by another path than it is found under stays in
/// sight by that path, so it can be taken away again.
#[cfg(unix)]
#[test]
fn one_added_by_another_path_is_in_sight_by_that_path() {
    let mac = Mac::new(&["~/Code"]);
    std::os::unix::fs::symlink(&mac.machine.home, mac.root.join("me")).unwrap();
    let other = mac.root.join("me/Code").to_str().unwrap().to_owned();
    let store = InMemoryExclusionStore::default();
    let mut want = on();
    want.settings.extra_paths = vec![other.clone()];
    let report = mac.look(&store, &want);
    assert_eq!(told(&report)[1..], [("~/Code", Code, ExcludedByPill, None), (other.as_str(), Custom, Covered, Some("~/Code"))]);
}

/// `~/Projects` and `~/workspace` are taken for code only with code in them.
#[test]
fn a_folder_that_may_hold_papers_is_taken_only_with_code_in_it() {
    let mac = Mac::new(&["~/Projects/house", "~/workspace/app"]);
    std::fs::write(mac.at("~/Projects/house/plan.pdf"), b"x").unwrap();
    std::fs::write(mac.at("~/workspace/app/package.json"), b"{}").unwrap();
    let store = InMemoryExclusionStore::default();
    let report = mac.look(&store, &on());
    assert_eq!((state(&report, "~/Projects"), state(&report, "~/workspace")), (None, Some(ExcludedByPill)));
    mac.make("~/Projects/deep/er/.git");
    assert_eq!(state(&mac.look(&store, &on()), "~/Projects"), None, "too deep to say what the folder is for");
    mac.make("~/Projects/site/.git");
    assert_eq!(state(&mac.look(&store, &on()), "~/Projects"), Some(ExcludedByPill));
}

/// A project let go of, or a folder taken off the member's own, goes back;
/// one that is gone from the disk leaves nothing behind.
#[test]
fn what_is_no_longer_wanted_goes_back() {
    let mac = Mac::new(&["~/work/a", "~/work/b", "~/Exports"]);
    let store = InMemoryExclusionStore::default();
    let mut want = on();
    want.projects = strings(&["~/work/a", "~/work/b"]);
    want.settings.extra_paths = strings(&["~/Exports"]);
    mac.look(&store, &want);
    want.projects.pop();
    want.settings.extra_paths.clear();
    let report = mac.look(&store, &want);
    assert_eq!(report.managed_count, 2);
    let mut listed = vec![mac.at("~/.pill/node"), mac.at("~/work/a")];
    listed.sort();
    assert_eq!(store.sorted(), listed);
    std::fs::remove_dir_all(mac.at("~/work/a")).unwrap();
    let report = mac.look(&store, &want);
    assert_eq!((state(&report, "~/work/a"), report.managed_count), (Some(Skipped), 1));
    assert_eq!(store.sorted(), [mac.at("~/.pill/node")]);
}

/// Gone from the disk and refused by macOS: it hides nothing, so it is
/// neither counted nor called a failure, and is tried again.
#[test]
fn a_folder_that_is_gone_is_no_failure() {
    let mac = Mac::new(&["~/Code"]);
    let store = InMemoryExclusionStore::default();
    mac.look(&store, &on());
    std::fs::remove_dir_all(mac.at("~/Code")).unwrap();
    store.held().no_remove = [mac.at("~/Code")].into();
    let report = mac.look(&store, &off());
    assert_eq!((report.managed_count, report.error_count, mac.ledger().len()), (0, 0, 1));
    store.held().no_remove.clear();
    mac.look(&store, &off());
    assert!(mac.ledger().is_empty() && store.sorted().is_empty());
}

/// A volume that is not mounted takes its exclusions with it: Pill's own
/// there stay noted, and are given back once it is back, never taken for
/// the member's.
#[test]
fn a_volume_that_is_away_keeps_its_folders_noted() {
    let mac = Mac::new(&[]);
    let app = mac.machine.volumes.join("Studio/app");
    let (app_path, aside) = (app.to_str().unwrap().to_owned(), mac.root.join("aside"));
    std::fs::create_dir_all(&app).unwrap();
    let store = InMemoryExclusionStore::default();
    let mut want = on();
    want.projects = vec![app_path.clone()];
    mac.look(&store, &want);
    assert!(store.sorted().contains(&app_path));
    // Unmounted: the folder and its entry are both gone.
    std::fs::rename(mac.machine.volumes.join("Studio"), &aside).unwrap();
    store.held().list.retain(|path| *path != app_path);
    let report = mac.look(&store, &want);
    assert_eq!((state(&report, &app_path), report.managed_count), (Some(Skipped), 1));
    let report = mac.look(&store, &off());
    assert_eq!((report.managed_count, report.error_count), (0, 0));
    assert_eq!(mac.ledger(), std::slice::from_ref(&app_path), "still known for Pill's");
    // Back, with its entry: given back.
    std::fs::rename(&aside, mac.machine.volumes.join("Studio")).unwrap();
    store.held().list.push(app_path);
    mac.look(&store, &off());
    assert!(store.sorted().is_empty() && mac.ledger().is_empty());
}

/// A stop between the note and the change: the folder is Pill's either way.
#[test]
fn a_folder_noted_and_not_yet_excluded_is_still_pills() {
    let mac = Mac::new(&["~/Code"]);
    let noted = Ledger { version: 1, folders: [(mac.at("~/Code"), Code)].into(), ..Default::default() };
    noted.write(&mac.machine.data).unwrap();
    let store = InMemoryExclusionStore::with(&[&mac.at("~/Code")]);
    assert_eq!(state(&mac.look(&store, &on()), "~/Code"), Some(ExcludedByPill));
    mac.look(&store, &off());
    assert!(store.sorted().is_empty());
}

/// What Pill excluded cannot be read, or macOS's list cannot: nothing is
/// changed, it is said, and the folders last said stay in sight.
#[test]
fn a_look_that_cannot_begin_changes_nothing_and_says_so() {
    let mac = Mac::new(&["~/Code"]);
    let store = InMemoryExclusionStore::default();
    let had = mac.look(&store, &on());
    store.asked();
    store.held().unreadable = true;
    let mut want = on();
    want.settings.rev = 5;
    let report = look(&store, &mac.machine, &want, Some(&had), 10);
    assert_eq!(report.last_error.as_deref(), Some("macOS did not give its list of excluded folders"));
    assert_eq!((told(&report), report.managed_count, report.settings_rev), (told(&had), 2, 5));
    assert_eq!(report.checked_at, Some(11), "later than the last, though the clock did not move");
    store.held().unreadable = false;

    // Torn, or whole and without its folders.
    for kept in ["{ torn", "{}", "{\"version\":1}"] {
        std::fs::write(mac.machine.data.join(LEDGER_FILE), kept).unwrap();
        for want in [on(), off()] {
            let report = look(&store, &mac.machine, &want, Some(&had), 10);
            assert!(report.last_error.as_deref().is_some_and(|why| why.contains("could not be read")), "{kept}: {:?}", report.last_error);
            assert!(store.asked().is_empty(), "taken for empty, every folder of Pill's would be the member's from then on");
        }
        assert_eq!(std::fs::read_to_string(mac.machine.data.join(LEDGER_FILE)).unwrap(), kept, "left as it is");
    }
}

/// Off, with nothing of Pill's there, macOS's list is not read: a Mac that
/// never had this on says no fault under its one switch.
#[test]
fn a_mac_that_never_had_it_on_says_no_fault() {
    let mac = Mac::new(&["~/Code"]);
    let store = InMemoryExclusionStore::default();
    store.held().unreadable = true;
    let report = mac.look(&store, &Want::default());
    assert_eq!((report.available, report.last_error, report.error_count, report.managed_count), (true, None, 0, 0));
    // With something of Pill's there, it is.
    store.held().unreadable = false;
    mac.look(&store, &on());
    store.held().unreadable = true;
    assert!(mac.look(&store, &off()).last_error.is_some());
}

/// As the node's folder is removed, all Pill excluded goes back first; with
/// any left the note of it stays, and the folders are named.
#[test]
fn removing_the_node_gives_everything_back_or_says_what_is_left() {
    let mac = Mac::new(&["~/Code", "~/.claude"]);
    let store = InMemoryExclusionStore::with(&["/someone/elses"]);
    assert_eq!(undo_on(&store, &mac.machine), Ok(0), "never on: nothing to do");
    assert_eq!(undo_on(&UnsupportedStore, &mac.machine), Ok(0), "nor on another system");
    mac.look(&store, &on());

    store.held().no_remove = [mac.at("~/Code")].into();
    let left = undo_on(&store, &mac.machine).unwrap_err();
    assert!(left.contains("~/Code") && !left.contains("~/.claude") && left.contains("macOS refused the change") && left.contains(LEDGER_FILE), "{left}");
    assert_eq!(mac.ledger(), [mac.at("~/Code")], "still known for Pill's");
    let left = undo_on(&UnsupportedStore, &mac.machine).unwrap_err();
    assert!(left.contains("~/Code"), "{left}");
    store.held().unreadable = true;
    let left = undo_on(&store, &mac.machine).unwrap_err();
    assert!(left.contains("did not give its list") && left.contains("~/Code"), "{left}");

    store.held().unreadable = false;
    store.held().no_remove.clear();
    assert_eq!(undo_on(&store, &mac.machine), Ok(1));
    assert_eq!(store.sorted(), ["/someone/elses"]);

    // One that is gone from the disk hides nothing, and holds nothing up.
    mac.look(&store, &on());
    store.held().no_remove = [mac.at("~/Code")].into();
    std::fs::remove_dir_all(mac.at("~/Code")).unwrap();
    assert!(undo_on(&store, &mac.machine).is_ok());

    std::fs::write(mac.machine.data.join(LEDGER_FILE), b"{}").unwrap();
    store.asked();
    let left = undo_on(&store, &mac.machine).unwrap_err();
    assert!(left.contains("could not be read") && left.contains(LEDGER_FILE) && store.asked().is_empty(), "{left}");
    assert!(mac.machine.data.join(LEDGER_FILE).exists());
}

/// One on a volume that is away is still excluded there: the node's folder
/// waits for it.
#[test]
fn removing_the_node_waits_for_a_volume_that_is_away() {
    let mac = Mac::new(&[]);
    let app = mac.machine.volumes.join("Studio/app").to_str().unwrap().to_owned();
    Ledger { version: 1, folders: [(app.clone(), Project)].into(), ..Default::default() }.write(&mac.machine.data).unwrap();
    let left = undo_on(&InMemoryExclusionStore::default(), &mac.machine).unwrap_err();
    assert!(left.contains(&app) && left.contains("not connected"), "{left}");
    assert_eq!(mac.ledger(), [app]);
}

/// A node its hub no longer has gives everything back, heard as it is
/// removed or as it is next turned away, and then does nothing more; any
/// other end of the line leaves it as it is set.
#[test]
fn a_node_no_longer_paired_gives_everything_back_and_stops() {
    use pill_proto::wire::{NODE_ACCESS_REMOVED, NODE_NOT_PAIRED, NODE_REMOVED};
    let left = |mac: &Mac| !mac.ledger().is_empty();
    for (reason, welcomed) in [(NODE_REMOVED, true), (NODE_ACCESS_REMOVED, true), (NODE_ACCESS_REMOVED, false), (NODE_NOT_PAIRED, false)] {
        let mac = Mac::new(&["~/Code"]);
        let store = InMemoryExclusionStore::with(&["/someone/elses"]);
        mac.look(&store, &on());
        let live = Live::default();
        if welcomed {
            live.welcomed(true);
            live.taken(&on());
            for ordinary in ["the hub is restarting", "the hub is stopping", "the key is not this node's", ""] {
                live.closed(ordinary);
                assert_eq!(live.due(false, on(), || left(&mac)), Some(on()), "{ordinary:?}: away for a while, it goes on by its settings");
            }
        } else {
            // Started again since, and never let in.
            assert_eq!(live.due(false, on(), || left(&mac)), None);
        }
        live.closed(reason);
        let want = live.due(true, on(), || left(&mac)).expect("all of it is to go back");
        assert!(!want.settings.enabled && want.projects.is_empty());
        mac.look(&store, &want);
        assert_eq!(store.sorted(), ["/someone/elses"], "{reason}");
        for asked in [true, false] {
            assert_eq!(live.due(asked, on(), || left(&mac)), None, "{reason}: nothing is left to do, however often it looks");
        }
        // Paired again: by its settings, once they have come.
        live.welcomed(true);
        assert_eq!(live.due(true, on(), || left(&mac)), None);
        live.taken(&on());
        assert_eq!(live.due(true, on(), || left(&mac)), Some(on()));
    }
}

/// Nothing is looked at by settings from before the hub it is on now, not
/// even at the look a Mac makes by itself; off with nothing left, only as
/// asked.
#[test]
fn a_look_waits_for_the_settings_of_the_hub_it_is_on() {
    let live = Live::default();
    assert_eq!(live.due(true, on(), || true), None, "no hub yet");
    live.welcomed(true);
    for asked in [true, false] {
        assert_eq!(live.due(asked, off(), || true), None, "taken for off, all would go back for a moment");
    }
    live.taken(&on());
    assert_eq!((live.due(false, on(), || true), live.due(false, off(), || true)), (Some(on()), Some(off())));
    assert_eq!((live.due(false, off(), || false), live.due(true, off(), || false)), (None, Some(off())));
    live.welcomed(false);
    assert_eq!(live.due(true, on(), || true), None, "a hub that does not speak of this");
}

/// What Pill excluded cannot be saved: nothing is excluded unnoted.
#[test]
fn nothing_is_excluded_that_could_not_be_noted() {
    let mac = Mac::new(&["~/Code"]);
    let store = InMemoryExclusionStore::default();
    let machine = Machine { data: mac.root.join("not-there"), ..mac.machine.clone() };
    let report = look(&store, &machine, &on(), None, 10);
    assert!(report.last_error.as_deref().is_some_and(|why| why.contains("could not be saved")), "{:?}", report.last_error);
    assert!(store.asked().is_empty() && store.sorted().is_empty());
}

/// Each look is later than the last, changed or not; more folders than a
/// report names are counted.
#[test]
fn a_report_is_later_each_time_and_counts_what_it_leaves_out() {
    let mac = Mac::new(&[]);
    let store = InMemoryExclusionStore::default();
    let first = look(&store, &mac.machine, &on(), None, 100);
    assert_eq!(first.checked_at, Some(100));
    assert_eq!(look(&store, &mac.machine, &on(), Some(&first), 100).checked_at, Some(101));
    assert_eq!(look(&store, &mac.machine, &on(), Some(&first), 900).checked_at, Some(900));

    let mut want = on();
    want.projects = (0..140).map(|n| format!("~/work/{n:03}")).collect();
    for project in &want.projects {
        mac.make(project);
    }
    let report = mac.look(&store, &want);
    assert_eq!((report.entries.len(), report.more_count, report.managed_count), (128, 13, 141));
    assert_eq!(report.entries[0].category, Pill);
}

/// A system with no such list says so, once and for all, and is asked
/// nothing; what is noted from before stays.
#[test]
fn a_mac_without_the_calls_says_it_is_not_supported() {
    let mac = Mac::new(&["~/Code"]);
    let store = InMemoryExclusionStore::default();
    mac.look(&store, &on());
    let report = look(&UnsupportedStore, &mac.machine, &on(), None, 10);
    assert_eq!((report.available, report.unavailable_reason.as_deref(), report.enabled, report.managed_count, report.last_error), (false, Some("not_supported"), false, 2, None));
    assert_eq!(mac.ledger().len(), 2);
}

/// The names [`too_broad`] goes by, as macOS writes them.
#[test]
fn a_protected_name_is_written_as_macos_writes_it() {
    assert_eq!(["library/application support", "desktop", "/users", "/private/var"].map(titled), ["Library/Application Support", "Desktop", "/Users", "/private/var"]);
}
