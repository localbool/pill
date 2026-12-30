//! Where the Unix sockets of the node's Isolated VMs are: the exec socket, and
//! each VM's guest socket, network socket and egress proxy's.
//!
//! They are in the node's data, `<data>/vm/`, wherever their paths fit
//! ([`driver::SOCKET_PATH_MOST`]). On Windows the desktop app's data is so deep
//! (`C:\Users\<name>\AppData\Roaming\dev.pill.app\hub\local-node\data`) that
//! none of a VM's fits for nearly anyone. There all four are in one short
//! folder of this node's own instead, `%LOCALAPPDATA%\Pill\s\<12 hex>`, named
//! by its data folder:
//!
//! ```text
//! x.s              the exec socket
//! g\<vm>\g.s       the guest socket, which the confined VMM makes
//! n\<vm>\n.s       pill-vm-net's, which the confined VMM connects to
//! e\<vm>\p.s       the egress proxy's, with its proxy.lock
//! ```
//!
//! - **No two in one folder.** `pill-vm-krun` lets the confined VMM write
//!   whatever is in its guest socket's folder, so that folder holds nothing
//!   else: not the exec socket (every VM's commands), not the egress proxy's
//!   (credentials), nor any other VM's. Of the network's it is let at the one
//!   socket alone.
//! - **Never the temporary folder**, which Windows empties by itself, live
//!   sockets and all.
//! - **This user's alone, and Pill's own data.** `s` and all below it are made
//!   owner only and never gone through as a link, and `s` is one of Pill's
//!   roots on this machine ([`crate::drive::pill_data_roots`]), made yet or
//!   not: no agent reads or writes in it or makes it first, and no VM is
//!   shared it. `Pill` itself is as Windows makes a folder: the app is
//!   installed there, and its files are the installer's.

use std::path::{Path, PathBuf};

use super::{af_unix, driver, paths};

/// An id as long as every VM's is (`VmManager::assign`).
const LONGEST_ID: &str = "vm-000000000000";

/// The folders in the short one that hold a folder for each VM, and the socket
/// in that.
const GUEST: (&str, &str) = ("g", "g.s");
const NET: (&str, &str) = ("n", "n.s");
const EGRESS: (&str, &str) = ("e", "p.s");
const EACH_VMS: [(&str, &str); 3] = [GUEST, NET, EGRESS];

/// Where one node's sockets are, settled once as it starts.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Sockets {
    data: PathBuf,
    /// The short folder, where the data's own is too deep.
    short: Option<PathBuf>,
    /// Windows, where all four are asked to fit. Elsewhere it is the guest
    /// socket alone, the deepest a VM cannot do without.
    all_must_fit: bool,
}

impl Sockets {
    /// Those of the node whose folder is `data`.
    pub fn of(data: &Path) -> Self {
        let local = local_app_data();
        if !cfg!(windows) && local.is_none() {
            return Self { data: data.to_owned(), short: None, all_must_fit: false };
        }
        Self::beside(data, local.as_deref())
    }

    /// As [`Sockets::of`] on Windows, where `local` is `%LOCALAPPDATA%`. None:
    /// nowhere short is known, and sockets that do not fit in `data` fit
    /// nowhere ([`Sockets::fit`]).
    pub fn beside(data: &Path, local: Option<&Path>) -> Self {
        let mut sockets = Self { data: data.to_owned(), short: None, all_must_fit: true };
        if sockets.fit().is_err() {
            sockets.short = local.map(|local| parent_in(local).join(name_of(data)));
        }
        sockets
    }

    /// What every VM's commands go to: the node's alone.
    pub fn exec(&self) -> PathBuf {
        match &self.short {
            Some(short) => short.join("x.s"),
            None => self.data.join("vm").join("exec.sock"),
        }
    }

    /// Where VM `id`'s helper listens for its guest agent.
    pub fn guest(&self, id: &str) -> PathBuf {
        self.each(id, GUEST, &["guest.sock"])
    }

    /// Where VM `id`'s network process listens for its VMM.
    pub fn net(&self, id: &str) -> PathBuf {
        self.each(id, NET, &["net.sock"])
    }

    /// Where the egress proxy of VM `id`'s harness listens, which `pill-vm-net`
    /// relays its gateway's egress port to: in a folder of its own either way.
    pub fn egress(&self, id: &str) -> PathBuf {
        self.each(id, EGRESS, &["egress", "proxy.sock"])
    }

    fn each(&self, id: &str, (role, socket): (&str, &str), in_data: &[&str]) -> PathBuf {
        match &self.short {
            Some(short) => short.join(role).join(id).join(socket),
            None => in_data.iter().fold(super::image::instances_dir(&self.data).join(id), |at, part| at.join(part)),
        }
    }

    /// Whether they are out of the node's data, so that a helper which would
    /// look for one beside its log has to be told where it is.
    pub fn are_short(&self) -> bool {
        self.short.is_some()
    }

    /// Whether what does not fit keeps the exec socket from opening at all.
    pub(super) fn all_must_fit(&self) -> bool {
        self.all_must_fit
    }

    /// Whether the sockets of any VM have paths a Unix socket may have.
    pub fn fit(&self) -> anyhow::Result<()> {
        driver::socket_fits(&self.guest(LONGEST_ID))?;
        if self.all_must_fit {
            for socket in [self.exec(), self.net(LONGEST_ID), self.egress(LONGEST_ID)] {
                driver::socket_fits(&socket)?;
            }
        }
        Ok(())
    }

    /// As [`Sockets::fit`], with the short folder made where it is used.
    pub fn ready(&self) -> anyhow::Result<()> {
        self.fit()?;
        self.make().map_err(|err| anyhow::anyhow!("the short folder for the VMs' sockets: {err}"))
    }

    /// The short folder made, or the one there found fit: owner only, and no
    /// link on the way from `Pill` down. Nothing where it is not used.
    pub fn make(&self) -> std::io::Result<()> {
        let Some(short) = &self.short else { return Ok(()) };
        let (parent, pill) = above(short)?;
        std::fs::create_dir_all(pill)?;
        if !is_folder(pill) {
            return Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, format!("{} is a link, or no folder", pill.display())));
        }
        af_unix::private_dir(parent)?;
        af_unix::private_dir(short)?;
        EACH_VMS.iter().try_for_each(|(role, _)| af_unix::private_dir(&short.join(role)))
    }

    /// The folders of VM `id`'s sockets made before it boots, each owner only:
    /// `pill-vm-krun` lets the VMM at them by where they really are, and
    /// `pill-vm-net` seals its file system around them. In the node's data only
    /// the egress proxy's is not there already, for a VM with a `network`.
    pub fn make_for(&self, id: &str, network: bool) -> std::io::Result<()> {
        if let Some(short) = &self.short {
            only_a_name(id)?;
            self.make()?;
            return EACH_VMS.iter().try_for_each(|(role, _)| af_unix::private_dir(&short.join(role).join(id)));
        }
        if !network {
            return Ok(());
        }
        let egress = self.egress(id);
        let dir = egress.parent().expect("a socket in a folder");
        // In the VM's own folder, which its VMM may write: a link there is
        // refused, and nothing done to what it leads to.
        af_unix::private_dir(dir)
    }

    /// Takes away the folders of VM `id`'s sockets, no other VM's and not the
    /// exec socket. All that will go does: the first error is given then. In the
    /// node's data they go with the VM's own folder.
    pub fn remove_for(&self, id: &str) -> std::io::Result<()> {
        let Some(short) = self.standing() else { return Ok(()) };
        only_a_name(id)?;
        let mut done = Ok(());
        for (role, _) in EACH_VMS {
            let role = short.join(role);
            if !is_folder(&role) {
                continue;
            }
            // Whatever is there: a VMM may put anything in its guest socket's
            // place. The socket goes as itself (a reparse point on Windows), and
            // so does a link.
            done = done.and(pill_platform::sealed_root::at::remove_tree(&role.join(id)));
        }
        done
    }

    /// Takes away what is left of VMs that are no more, as a node ended before
    /// it had: every VM's folder here of which nothing is kept in the node's data
    /// ([`super::image::meta_path`]), whether or not its own would go yet. One that is
    /// kept, and has no folder there, is on a disk that is away. The ids of those
    /// that would not go yet, of which only these folders are to go later: the disk
    /// that what is kept is on may be away too. What has no VM's name (`desktop.ini`)
    /// is not one's, and stays.
    pub fn sweep(&self) -> Vec<String> {
        let Some(short) = self.standing() else { return Vec::new() };
        let mut orphans = std::collections::BTreeSet::new();
        for (role, _) in EACH_VMS {
            let role = short.join(role);
            if !is_folder(&role) {
                continue;
            }
            for entry in std::fs::read_dir(&role).into_iter().flatten().flatten() {
                let name = entry.file_name();
                let Some(id) = name.to_str().filter(|name| only_a_name(name).is_ok()) else { continue };
                if super::image::is_forgotten(&self.data, id) {
                    orphans.insert(id.to_owned());
                }
            }
        }
        orphans.retain(|id| match self.remove_for(id) {
            Ok(()) => {
                tracing::info!(vm = id, "the sockets' folders of a VM that is no more were removed");
                false
            }
            Err(err) => {
                tracing::warn!(vm = id, error = %err, "the sockets' folders of a VM that is no more could not be removed yet");
                true
            }
        });
        orphans.into_iter().collect()
    }

    /// Takes the short folder away whole: its node's data is no more.
    pub fn remove_all(&self) -> std::io::Result<()> {
        self.standing().map_or(Ok(()), pill_platform::sealed_root::at::remove_tree)
    }

    /// The short folder, where it is used and is there, and no link leads to it.
    fn standing(&self) -> Option<&Path> {
        let short = self.short.as_deref()?;
        let (parent, pill) = above(short).ok()?;
        [pill, parent, short].into_iter().all(is_folder).then_some(short)
    }
}

/// Every name of the folder the short ones of this user's nodes are in, made
/// yet or not: what the walls around Pill's data hold
/// ([`crate::drive::pill_data_roots`]). None where there are no short ones.
///
/// As Windows was asked for it and as it names it itself, as far down as it is
/// there: a folder not made yet is found by its name alone (compared in any
/// letter case, [`paths::below`]), and what is held against it is often a path
/// the system resolved.
pub fn short_socket_parents() -> Vec<PathBuf> {
    let Some(local) = local_app_data() else { return Vec::new() };
    let mut parents = vec![parent_in(&local)];
    let real = real_or_given(&parents[0]);
    if !parents.contains(&real) {
        parents.push(real);
    }
    parents
}

fn parent_in(local: &Path) -> PathBuf {
    local.join("Pill").join("s")
}

/// The folder the short one `short` is in, and the one that is in.
fn above(short: &Path) -> std::io::Result<(&Path, &Path)> {
    let parent = short.parent();
    parent.zip(parent.and_then(Path::parent)).ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "no folder for the VMs' sockets"))
}

/// This user's `%LOCALAPPDATA%`, a full path: as the variable says, else as
/// Windows does. None off Windows, but where a test names one.
fn local_app_data() -> Option<PathBuf> {
    #[cfg(test)]
    if let Some(local) = testing::here() {
        return Some(local);
    }
    #[cfg(windows)]
    {
        use pill_platform::appcontainer::{KnownFolder, known_folder};
        full_local(std::env::var_os("LOCALAPPDATA"), || known_folder(KnownFolder::LocalAppData).ok())
    }
    #[cfg(not(windows))]
    {
        None
    }
}

/// `named`, else what `asked` gives; never one that is no full path, or that
/// goes back up (`..`): it is compared by its names.
#[cfg(any(windows, test))]
fn full_local(named: Option<std::ffi::OsString>, asked: impl FnOnce() -> Option<PathBuf>) -> Option<PathBuf> {
    let local = match named.filter(|named| !named.is_empty()) {
        Some(named) => PathBuf::from(named),
        None => asked()?,
    };
    let full = local.is_absolute() && !local.components().any(|part| part == std::path::Component::ParentDir);
    full.then(|| paths::plain(&local))
}

/// The name of the short folder of the node whose data is `data`: one for each,
/// and the same however Windows is given the path.
fn name_of(data: &Path) -> String {
    use sha2::{Digest, Sha256};
    let real = paths::plain(&real_or_given(data));
    let text = real.to_string_lossy().replace('/', "\\");
    let text = text.strip_prefix(r"\\?\").unwrap_or(&text).trim_end_matches('\\').to_lowercase();
    Sha256::digest(text.as_bytes()).iter().take(6).map(|byte| format!("{byte:02x}")).collect()
}

/// `path` as the system resolves it, as far down as it is there: the same
/// before the folder is made as after.
fn real_or_given(path: &Path) -> PathBuf {
    let mut below = Vec::new();
    for at in path.ancestors() {
        if let Ok(real) = std::fs::canonicalize(at) {
            return below.into_iter().rev().fold(real, |at, part| at.join(part));
        }
        let Some(part) = at.file_name() else { break };
        below.push(part);
    }
    path.to_owned()
}

/// Whether `path` is a folder itself, and no link to one: on Windows no reparse
/// point of any kind, as [`af_unix::private_dir`] has it.
fn is_folder(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir() && !is_reparse_point(&meta))
}

#[cfg(windows)]
fn is_reparse_point(meta: &std::fs::Metadata) -> bool {
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    std::os::windows::fs::MetadataExt::file_attributes(meta) & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn is_reparse_point(_meta: &std::fs::Metadata) -> bool {
    false
}

/// Refuses an id that is not one plain name: it is read back from a VM's
/// folder, and names what is removed.
pub(super) fn only_a_name(id: &str) -> std::io::Result<()> {
    let plain = !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'));
    plain.then_some(()).ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, format!("{id:?} is no VM's id")))
}

/// Short sockets on any system, for this crate's tests.
#[cfg(test)]
pub(crate) mod testing {
    use super::*;
    use std::cell::RefCell;

    thread_local! {
        static HERE: RefCell<Option<PathBuf>> = const { RefCell::new(None) };
    }

    /// `%LOCALAPPDATA%` is `local` on this thread from now, until its [`Deep`] ends.
    pub(crate) fn set(local: &Path) {
        HERE.set(Some(local.to_owned()));
    }

    pub(super) fn here() -> Option<PathBuf> {
        HERE.with_borrow(Clone::clone)
    }

    /// Whether this thread's folders are as Windows has them.
    pub(crate) fn stands_in() -> bool {
        HERE.with_borrow(Option::is_some)
    }

    /// A `%LOCALAPPDATA%` and a node's data too deep for sockets, for as long as
    /// it lasts and on this thread alone.
    pub(crate) struct Deep {
        pub(crate) at: PathBuf,
        pub(crate) local: PathBuf,
        pub(crate) data: PathBuf,
    }

    impl Deep {
        pub(crate) fn new() -> Self {
            let base = if cfg!(windows) { std::env::temp_dir() } else { PathBuf::from("/tmp") };
            let at = base.join(format!("pvs-{}", &uuid::Uuid::new_v4().simple().to_string()[..10]));
            let (local, data) = (at.join("L"), at.join("Roaming").join("dev.pill.app").join("d".repeat(60)).join("data"));
            for dir in [&local, &data] {
                std::fs::create_dir_all(dir).unwrap();
            }
            set(&local);
            Self { at, local, data }
        }
    }

    impl Drop for Deep {
        fn drop(&mut self) {
            HERE.set(None);
            let _ = std::fs::remove_dir_all(&self.at);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::testing::Deep;
    use super::*;
    use driver::SOCKET_PATH_MOST;

    /// The desktop app's data of `user`, and their `%LOCALAPPDATA%`.
    fn desktop(user: &str) -> (PathBuf, PathBuf) {
        (format!(r"C:\Users\{user}\AppData\Roaming\dev.pill.app\hub\local-node\data").into(), format!(r"C:\Users\{user}\AppData\Local").into())
    }

    fn all(sockets: &Sockets, id: &str) -> [PathBuf; 4] {
        [sockets.exec(), sockets.guest(id), sockets.net(id), sockets.egress(id)]
    }

    fn len(path: &Path) -> usize {
        path.as_os_str().len()
    }

    #[test]
    fn the_desktop_apps_sockets_are_in_the_short_folder_and_fit() {
        for user in ["pilldogfood".to_owned(), "a".repeat(35)] {
            let (data, local) = desktop(&user);
            let sockets = Sockets::beside(&data, Some(&local));
            assert!(sockets.are_short() && sockets.fit().is_ok(), "{user}");
            let short = parent_in(&local).join(name_of(&data));
            let name = short.file_name().unwrap().to_str().unwrap();
            assert!(name.len() == 12 && name.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)), "{name}");
            for socket in all(&sockets, LONGEST_ID) {
                assert!(socket.starts_with(&short) && len(&socket) <= SOCKET_PATH_MOST, "{} at {}", socket.display(), len(&socket));
            }
        }
    }

    /// What no name short enough is known for is refused, never put where it
    /// does not fit.
    #[test]
    fn a_short_folder_too_deep_itself_or_not_known_does_not_fit() {
        let (data, _) = desktop("pilldogfood");
        let (_, deep) = desktop(&"a".repeat(80));
        for local in [Some(deep.as_path()), None] {
            let sockets = Sockets::beside(&data, local);
            assert!(sockets.fit().is_err() && sockets.ready().is_err(), "{local:?}");
        }
    }

    /// Each is asked of by itself: the egress proxy's is the longest in the
    /// node's data, and was not looked at once.
    #[test]
    fn data_that_leaves_room_for_all_four_keeps_them_and_one_byte_more_does_not() {
        let local = Path::new(r"C:\L");
        let fixed = len(&Sockets::beside(Path::new(""), None).egress(LONGEST_ID)) + 1;
        let of_len = |n: usize| PathBuf::from(format!(r"C:\{}", "d".repeat(n - 3)));
        let fits = of_len(SOCKET_PATH_MOST - fixed);
        let sockets = Sockets::beside(&fits, Some(local));
        assert!(!sockets.are_short() && sockets.fit().is_ok());
        assert_eq!(len(&sockets.egress(LONGEST_ID)), SOCKET_PATH_MOST);
        let vm = fits.join("vm");
        let instance = vm.join("instances").join("vm-1");
        assert_eq!(all(&sockets, "vm-1"), [vm.join("exec.sock"), instance.join("guest.sock"), instance.join("net.sock"), instance.join("egress").join("proxy.sock")]);
        let over = of_len(SOCKET_PATH_MOST - fixed + 1);
        assert!(driver::socket_fits(&Sockets::beside(&over, None).guest(LONGEST_ID)).is_ok(), "the guest's alone would fit");
        assert!(Sockets::beside(&over, Some(local)).are_short());
    }

    /// Off Windows nothing changes: in the data whatever its depth, with the
    /// guest socket alone asked to fit.
    #[cfg(not(windows))]
    #[test]
    fn elsewhere_they_stay_in_the_nodes_data() {
        assert_eq!(short_socket_parents(), Vec::<PathBuf>::new());
        let most = SOCKET_PATH_MOST - len(&Sockets::of(Path::new("")).guest(LONGEST_ID)) - 1;
        let at = |n: usize| Sockets::of(Path::new(&format!("/{}", "d".repeat(n - 1))));
        let (fits, over) = (at(most), at(most + 1));
        assert!(fits.fit().is_ok() && over.fit().is_err());
        assert!(!fits.are_short() && !over.are_short());
        assert!(driver::socket_fits(&fits.egress(LONGEST_ID)).is_err(), "as before: its proxy says so itself");
    }

    /// The VMM is let write all of the guest socket's folder: nothing else is in
    /// it or below it, of this VM or another.
    #[test]
    fn no_socket_is_in_or_below_the_folder_of_another() {
        let (data, local) = desktop("pilldogfood");
        let sockets = Sockets::beside(&data, Some(&local));
        let every: Vec<PathBuf> = std::iter::once(sockets.exec()).chain(["vm-a", "vm-b"].iter().flat_map(|id| [sockets.guest(id), sockets.net(id), sockets.egress(id)])).collect();
        let folders: std::collections::BTreeSet<&Path> = every.iter().map(|socket| socket.parent().unwrap()).collect();
        assert_eq!(folders.len(), every.len(), "{every:?}");
        for socket in &every[1..] {
            let folder = socket.parent().unwrap();
            assert_eq!(every.iter().filter(|other| other.starts_with(folder)).count(), 1, "{}", folder.display());
        }
    }

    #[test]
    fn one_folder_has_one_name_however_it_is_spelt_and_another_has_its_own() {
        let name = |text: &str| name_of(Path::new(text));
        let one = name(r"C:\Users\Ada\AppData\Roaming\dev.pill.app\data");
        for same in [r"c:\users\ada\appdata\roaming\DEV.PILL.APP\data", r"\\?\C:\Users\Ada\AppData\Roaming\dev.pill.app\data", "C:/Users/Ada/AppData/Roaming/dev.pill.app/data", r"C:\Users\Ada\AppData\Roaming\dev.pill.app\data\"] {
            assert_eq!(name(same), one, "{same}");
        }
        assert_ne!(name(r"C:\Users\Ada\AppData\Roaming\dev.pill.app\data2"), one);
    }

    /// A node that starts before its data folder is made finds its sockets where
    /// it left them when it starts again.
    #[test]
    fn a_folder_has_the_same_name_before_it_is_made() {
        let deep = Deep::new();
        let late = deep.at.join("late").join("data");
        let before = name_of(&late);
        std::fs::create_dir_all(&late).unwrap();
        assert_eq!(name_of(&late), before);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&deep.at, deep.at.join("link")).unwrap();
            assert_eq!(name_of(&deep.at.join("link").join("late").join("data")), before, "by another name");
        }
    }

    #[test]
    fn the_local_folder_is_the_variables_else_windows_own_and_always_a_full_path() {
        let full = std::env::temp_dir();
        let other = full.join("other");
        assert_eq!(full_local(Some(full.clone().into()), || panic!("asked for nothing")), Some(paths::plain(&full)));
        for none in [None, Some("".into())] {
            assert_eq!(full_local(none, || Some(other.clone())), Some(paths::plain(&other)));
        }
        assert_eq!(full_local(Some("AppData".into()), || Some(other)), None, "a relative one is not looked past");
        assert_eq!(full_local(None, || Some("AppData".into())), None);
        assert_eq!(full_local(Some(full.join("x").join("..").join("y").into()), || Some(full.clone())), None, "nor one that goes back up");
        assert_eq!(full_local(None, || None), None);
    }

    #[test]
    fn the_folders_are_made_owner_only_but_for_the_apps_own() {
        use pill_platform::storage::{OsStorage, PrivateStorage};
        let deep = Deep::new();
        let sockets = Sockets::of(&deep.data);
        assert!(sockets.are_short() && !deep.local.join("Pill").exists());
        sockets.ready().unwrap();
        sockets.make_for("vm-a", true).unwrap();
        sockets.make_for("vm-a", false).unwrap();
        let short = parent_in(&deep.local).join(name_of(&deep.data));
        assert_eq!(std::fs::read_dir(&short).unwrap().count(), 3);
        for socket in all(&sockets, "vm-a") {
            for dir in socket.ancestors().skip(1).take_while(|dir| *dir != deep.local.join("Pill")) {
                OsStorage.check_private(dir).unwrap();
            }
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |dir: &Path| std::fs::metadata(dir).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&deep.local.join("Pill")), mode(&deep.local), "the installer's folder is left as any other");
            // One opened since is made so again.
            std::fs::set_permissions(&short, std::fs::Permissions::from_mode(0o755)).unwrap();
            sockets.ready().unwrap();
            assert_eq!(mode(&short), 0o700);
        }
        for id in ["", "..", "../vm-b", r"..\vm-b", "vm-a/x", "vm.a"] {
            assert!(sockets.make_for(id, true).is_err() && sockets.remove_for(id).is_err(), "{id:?}");
        }
        assert!(sockets.guest("vm-a").parent().unwrap().is_dir());
    }

    /// A link anywhere on the way is never gone through: nothing is made where
    /// it leads, and nothing there is removed.
    #[cfg(unix)]
    #[test]
    fn a_link_planted_on_the_way_is_refused_and_what_it_leads_to_stays() {
        use std::os::unix::fs::symlink;
        for depth in 0..4 {
            let deep = Deep::new();
            let sockets = Sockets::of(&deep.data);
            let parent = parent_in(&deep.local);
            let short = parent.join(name_of(&deep.data));
            let at = [deep.local.join("Pill"), parent, short.clone(), short.join("g")][depth].clone();
            let theirs = deep.at.join("theirs");
            std::fs::create_dir_all(at.parent().unwrap()).unwrap();
            // As it would be found there, were it gone through.
            let rest = short.join("g").join("vm-a");
            let kept = theirs.join(rest.strip_prefix(&at).unwrap());
            std::fs::create_dir_all(&kept).unwrap();
            std::fs::write(kept.join("g.s"), b"theirs").unwrap();
            symlink(&theirs, &at).unwrap();
            assert!(sockets.ready().is_err() && sockets.make_for("vm-b", true).is_err(), "{}", at.display());
            sockets.remove_for("vm-a").unwrap();
            assert_eq!(sockets.sweep(), Vec::<String>::new());
            sockets.remove_all().unwrap();
            assert_eq!(std::fs::read(kept.join("g.s")).unwrap(), b"theirs", "{}", at.display());
        }
    }

    #[test]
    fn a_vms_folders_go_with_it_and_no_other_vms() {
        let deep = Deep::new();
        let sockets = Sockets::of(&deep.data);
        for id in ["vm-a", "vm-b"] {
            sockets.make_for(id, true).unwrap();
            for socket in &all(&sockets, id)[1..] {
                std::fs::write(socket, b"").unwrap();
            }
        }
        std::fs::write(sockets.egress("vm-a").with_file_name("proxy.lock"), b"").unwrap();
        std::fs::write(sockets.exec(), b"").unwrap();
        sockets.remove_for("vm-a").unwrap();
        assert!(all(&sockets, "vm-a")[1..].iter().all(|socket| !socket.parent().unwrap().exists()));
        assert!(all(&sockets, "vm-b").iter().all(|socket| socket.exists()));
        sockets.remove_for("vm-a").expect("again is fine");
        sockets.remove_all().unwrap();
        assert!(!sockets.exec().parent().unwrap().exists() && parent_in(&deep.local).is_dir(), "another node's may be beside it");
    }

    /// Only what is of a VM nothing is kept of any more goes, its own folder there still or
    /// not, whichever of the three is left of it.
    #[test]
    fn what_is_left_of_vms_that_are_no_more_is_swept() {
        let deep = Deep::new();
        let sockets = Sockets::of(&deep.data);
        assert_eq!(sockets.sweep(), Vec::<String>::new(), "nothing made yet");
        // The folder of `vm-held` is there still, and nothing is kept of it any
        // more: it would not go whole as its VM was removed.
        for id in ["vm-lives", "vm-held"] {
            std::fs::create_dir_all(super::super::image::instances_dir(&deep.data).join(id)).unwrap();
        }
        super::super::image::write_meta(&deep.data, "vm-lives", b"{}").unwrap();
        for id in ["vm-lives", "vm-gone", "vm-half", "vm-held"] {
            sockets.make_for(id, true).unwrap();
        }
        std::fs::remove_dir(sockets.guest("vm-half").parent().unwrap()).unwrap();
        std::fs::write(sockets.exec(), b"").unwrap();
        assert_eq!(sockets.sweep(), Vec::<String>::new());
        for (id, there) in [("vm-lives", true), ("vm-gone", false), ("vm-half", false), ("vm-held", false)] {
            assert!(all(&sockets, id)[1..].iter().all(|socket| socket.parent().unwrap().exists() == there), "{id}");
        }
        assert!(sockets.exec().exists());
    }

    /// What a VMM may write it may write anything in: a folder in its socket's
    /// place, or a file that may not be written, is no reason to keep any of it.
    #[test]
    fn a_vms_folder_goes_whatever_its_vmm_put_in_its_sockets_place() {
        let read_only = |path: &Path| {
            let mut may = std::fs::metadata(path).unwrap().permissions();
            may.set_readonly(true);
            std::fs::set_permissions(path, may).unwrap();
        };
        let deep = Deep::new();
        let sockets = Sockets::of(&deep.data);
        for swept in [false, true] {
            for (id, folder) in [("vm-folder", true), ("vm-file", false)] {
                sockets.make_for(id, true).unwrap();
                let socket = sockets.guest(id);
                if folder {
                    std::fs::create_dir_all(socket.join("deeper")).unwrap();
                    std::fs::write(socket.join("deeper").join("x"), b"").unwrap();
                    read_only(&socket.join("deeper").join("x"));
                    read_only(&socket.join("deeper"));
                } else {
                    std::fs::write(&socket, b"").unwrap();
                    read_only(&socket);
                }
                if !swept {
                    sockets.remove_for(id).unwrap();
                }
            }
            if swept {
                assert_eq!(sockets.sweep(), Vec::<String>::new());
            }
            for id in ["vm-folder", "vm-file"] {
                assert!(all(&sockets, id)[1..].iter().all(|socket| !socket.parent().unwrap().exists()), "{id}, swept: {swept}");
            }
        }
    }

    /// Windows puts a file of its own in a folder now and then: no VM's, so
    /// never asked for again as one whose folder would not go.
    #[test]
    fn what_has_no_vms_name_is_not_swept_nor_asked_for_again() {
        let deep = Deep::new();
        let sockets = Sockets::of(&deep.data);
        sockets.make_for("vm-gone", true).unwrap();
        let g = sockets.guest("vm-gone").parent().unwrap().parent().unwrap().to_owned();
        let stray = [g.join("desktop.ini"), g.join(".DS_Store")];
        for file in &stray {
            std::fs::write(file, b"").unwrap();
        }
        assert_eq!(sockets.sweep(), Vec::<String>::new());
        assert!(!g.join("vm-gone").exists() && stray.iter().all(|file| file.exists()));
    }

    /// The walls hold the folder by where it really is too, as far as it is there.
    #[test]
    fn the_folder_is_known_by_where_it_really_is_before_it_is_made() {
        let deep = Deep::new();
        let real = |path: &Path| std::fs::canonicalize(path).unwrap();
        assert!(short_socket_parents().contains(&parent_in(&real(&deep.local))));
        #[cfg(unix)]
        {
            let moved = deep.at.join("moved");
            std::fs::create_dir(&moved).unwrap();
            std::os::unix::fs::symlink(&moved, deep.local.join("Pill")).unwrap();
            assert_eq!(short_socket_parents(), [parent_in(&deep.local), real(&moved).join("s")]);
        }
        #[cfg(windows)]
        {
            let pill = deep.local.join("pill");
            std::fs::create_dir(&pill).unwrap();
            assert!(real(&pill).ends_with("pill") && short_socket_parents().contains(&real(&pill).join("s")));
        }
    }

    /// A socket itself, bound where the layout says: a reparse point on Windows.
    #[tokio::test]
    async fn sockets_bind_there_and_go_with_their_vm() {
        let deep = Deep::new();
        let sockets = Sockets::of(&deep.data);
        sockets.make_for("vm-000000000000", true).unwrap();
        for socket in all(&sockets, "vm-000000000000") {
            let listener = af_unix::bind(&socket).unwrap();
            af_unix::connect(&socket).await.unwrap();
            drop(listener);
        }
        sockets.remove_for("vm-000000000000").unwrap();
        assert!(!sockets.guest("vm-000000000000").parent().unwrap().exists());
        assert!(std::fs::symlink_metadata(sockets.exec()).is_ok());
    }
}

/// The node's own use of the short folder, with the mock driver.
#[cfg(all(test, unix))]
mod manager_tests {
    use super::super::*;
    use super::testing::Deep;
    use super::*;

    const KEY: &str = "thr_a";

    /// Boots nothing: keeps what it was asked to.
    #[derive(Default)]
    struct Asked(std::sync::Mutex<Option<BootSpec>>);

    #[async_trait::async_trait]
    impl MicroVmDriver for Asked {
        fn kind(&self) -> VmDriverKind {
            VmDriverKind::Mock
        }
        async fn probe(&self) -> Probe {
            Probe::yes(self.kind())
        }
        fn can_save(&self) -> bool {
            false
        }
        fn net_program(&self) -> Option<PathBuf> {
            Some("/opt/pill/pill-vm-net".into())
        }
        async fn boot(&self, spec: &BootSpec) -> anyhow::Result<Box<dyn Running>> {
            *self.0.lock().unwrap() = Some(spec.clone());
            anyhow::bail!("nothing boots here")
        }
    }

    fn manager(data: &Path, driver: Arc<Asked>) -> Arc<VmManager> {
        let vm = VmManager::new(data, driver, Arc::new(config::SystemClock), "pill-node".into());
        vm.set_for_check();
        vm.set_overlay_formatter(None);
        vm
    }

    async fn ready(data: &Path) -> (Arc<VmManager>, Arc<Asked>) {
        install_an_image_for(data, &["claude"], true);
        let driver = Arc::new(Asked::default());
        let vm = manager(data, driver.clone());
        vm.configure(VmSettings { enabled: true, ..VmSettings::default() }).await.unwrap();
        (vm, driver)
    }

    fn assign(vm: &VmManager, data: &Path) -> String {
        let folder = data.join("threads").join(KEY);
        std::fs::create_dir_all(&folder).unwrap();
        vm.assign(&Isolation { key: KEY.into(), compartment: None, label: String::new(), network: None }, &folder).unwrap()
    }

    /// Every one that is told of a socket is told of the same: the thread's
    /// shell and launcher, the driver, `pill-vm-net` and the VMM.
    #[tokio::test]
    async fn everyone_is_told_of_the_short_sockets_and_their_folders_are_there_first() {
        let deep = Deep::new();
        let (vm, driver) = ready(&deep.data).await;
        assert_eq!(vm.probe().await.reason, None);
        let id = assign(&vm, &deep.data);
        let sockets = Sockets::of(&deep.data);
        let text = |path: PathBuf| path.to_string_lossy().into_owned();
        assert!(vm.exec_socket().starts_with(deep.local.join("Pill").join("s")));
        let env = vm.env_for(KEY).unwrap();
        assert_eq!((&env["PILL_VM_SOCKET"], &env["PILL_VM_EGRESS"]), (&text(sockets.exec()), &text(sockets.egress(&id))));
        assert!(std::fs::read_to_string(&env["SHELL"]).unwrap().contains(&format!("--socket '{}'", text(sockets.exec()))));
        assert!(vm.connect(&id).await.is_err());
        let spec = driver.0.lock().unwrap().take().expect("asked to boot");
        let net = spec.network.clone().unwrap();
        assert_eq!((spec.guest_socket.clone(), net.socket, net.egress_socket), (sockets.guest(&id), Some(sockets.net(&id)), Some(sockets.egress(&id))));
        assert!([sockets.guest(&id), sockets.net(&id), sockets.egress(&id)].iter().all(|socket| socket.parent().unwrap().is_dir()));
        let params = darwin::boot_params(&spec, &spec.guest_socket);
        assert_eq!(params["exec_socket"], serde_json::json!(sockets.guest(&id)));
        assert_eq!(params["network"]["socket"], serde_json::json!(sockets.net(&id)));
        assert_eq!(params["network"]["egress_socket"], serde_json::json!(sockets.egress(&id)));
        // Its commands are served there.
        vm.run().unwrap();
        af_unix::connect(&sockets.exec()).await.unwrap();
        // Its sockets go with it, and the exec socket stays.
        assert!(vm.stop(&id).await.unwrap());
        assert!([sockets.guest(&id), sockets.net(&id), sockets.egress(&id)].iter().all(|socket| !socket.parent().unwrap().exists()));
        af_unix::connect(&sockets.exec()).await.unwrap();
    }

    /// In the node's data they are where they were, and no helper is told of
    /// what it finds by itself.
    #[tokio::test]
    async fn in_the_nodes_data_nothing_is_said_that_was_not() {
        let data = PathBuf::from("/tmp").join(format!("pvs-{}", &uuid::Uuid::new_v4().simple().to_string()[..10]));
        std::fs::create_dir_all(&data).unwrap();
        let (vm, driver) = ready(&data).await;
        assert_eq!(vm.probe().await.reason, None);
        let id = assign(&vm, &data);
        let instance = image::instances_dir(&data).join(&id);
        assert!(vm.connect(&id).await.is_err());
        let spec = driver.0.lock().unwrap().take().expect("asked to boot");
        assert_eq!((vm.exec_socket(), &spec.guest_socket), (data.join("vm").join("exec.sock"), &instance.join("guest.sock")));
        assert_eq!(vm.env_for(KEY).unwrap()["PILL_VM_EGRESS"], instance.join("egress").join("proxy.sock").to_string_lossy());
        assert!(instance.join("egress").is_dir());
        let params = darwin::boot_params(&spec, &spec.guest_socket);
        let mut told: Vec<&String> = params["network"].as_object().unwrap().keys().collect();
        told.sort();
        assert_eq!(told, ["lan", "log", "mac", "program", "tailnet"]);
        let _ = std::fs::remove_dir_all(&data);
    }

    /// A VM's folder is looked at before anything in it is used: a link the last
    /// VMM left for `egress` boots nothing, and what it leads to is as it was.
    #[tokio::test]
    async fn a_link_left_where_a_vms_egress_folder_goes_is_never_followed() {
        use std::os::unix::fs::PermissionsExt;
        let data = PathBuf::from("/tmp").join(format!("pvs-{}", &uuid::Uuid::new_v4().simple().to_string()[..10]));
        let outside = data.join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::set_permissions(&outside, std::fs::Permissions::from_mode(0o755)).unwrap();
        let mode = || std::fs::metadata(&outside).unwrap().permissions().mode() & 0o777;
        let (vm, driver) = ready(&data).await;
        assert_eq!(vm.probe().await.reason, None);
        let id = assign(&vm, &data);
        let egress = image::instances_dir(&data).join(&id).join("egress");
        std::os::unix::fs::symlink(&outside, &egress).unwrap();
        let err = vm.connect(&id).await.err().expect("it does not boot");
        assert!(format!("{err:#}").contains("was put in place of what this VM keeps there"), "{err:#}");
        assert!(driver.0.lock().unwrap().is_none(), "no driver was asked");
        assert!(Sockets::of(&data).make_for(&id, true).is_err(), "nor is it made fit where it leads");
        assert_eq!((mode(), std::fs::read_dir(&outside).unwrap().count()), (0o755, 0));
        let _ = std::fs::remove_dir_all(&data);
    }

    /// A short folder that does not fit, or is not to be trusted, is no VM's:
    /// the machine says that it runs none, and why.
    #[tokio::test]
    async fn a_machine_whose_short_folder_is_no_good_runs_no_vm() {
        const TOO_DEEP: &str = "pill's folder on this machine is too deep for an Isolated VM";
        let mut deep = Deep::new();
        let (vm, _) = ready(&deep.data).await;
        // Whether or not its exec socket was to be open by then.
        vm.run().unwrap();
        assert!(vm.probe().await.available);
        let s = deep.local.join("Pill").join("s");
        std::fs::remove_dir_all(&s).unwrap();
        std::os::unix::fs::symlink(&deep.at, &s).unwrap();
        for asked in [vm, manager(&deep.data, Arc::default())] {
            asked.run().unwrap();
            assert_eq!(asked.probe().await.reason.as_deref(), Some(TOO_DEEP));
            assert!(asked.usable().is_err());
        }
        std::fs::remove_file(&s).unwrap();
        deep.local = deep.local.join("l".repeat(60));
        testing::set(&deep.local);
        assert_eq!(manager(&deep.data, Arc::default()).probe().await.reason.as_deref(), Some(TOO_DEEP));
        assert!(!deep.local.exists(), "nothing is made for sockets that do not fit");
    }

    /// The exec socket is the shortest of the four: where it alone fits, no VM
    /// runs, so it is not opened, and nothing is made for it.
    #[tokio::test]
    async fn the_exec_socket_is_not_opened_where_a_vms_do_not_fit() {
        let mut deep = Deep::new();
        let more = 70 - deep.local.as_os_str().len() - 1;
        deep.local = deep.local.join("l".repeat(more));
        testing::set(&deep.local);
        let sockets = Sockets::of(&deep.data);
        assert!(sockets.all_must_fit() && driver::socket_fits(&sockets.exec()).is_ok() && driver::socket_fits(&sockets.egress(LONGEST_ID)).is_err(), "the premise");
        let vm = manager(&deep.data, Arc::default());
        assert!(exec::serve(vm.clone()).is_err());
        vm.run().unwrap();
        assert!(!vm.serving.load(Ordering::SeqCst) && !deep.local.exists());
    }

    /// What a node that was killed left goes as the next starts; what would not
    /// go is asked for again.
    #[test]
    fn a_node_sweeps_the_sockets_of_vms_that_are_no_more_as_it_starts() {
        let deep = Deep::new();
        let sockets = Sockets::of(&deep.data);
        for id in ["vm-lives", "vm-gone"] {
            sockets.make_for(id, true).unwrap();
        }
        let lives = image::instances_dir(&deep.data).join("vm-lives");
        std::fs::create_dir_all(&lives).unwrap();
        image::write_meta(&deep.data, "vm-lives", format!(r#"{{"id":"vm-lives","key":"{KEY}","folder":"/x","started_at":0}}"#).as_bytes()).unwrap();
        let vm = manager(&deep.data, Arc::default());
        let there = |id: &str| sockets.net(id).parent().unwrap().exists();
        assert!(there("vm-lives") && !there("vm-gone"));
        assert!(vm.unremoved.ids().is_empty());
        sockets.make_for("vm-gone", true).unwrap();
        vm.unremoved.leave(["vm-gone".into()]);
        vm.remove_leftovers();
        assert!(there("vm-lives") && !there("vm-gone") && vm.unremoved.ids().is_empty());
    }

    /// VM `vm-away`, kept, with its folder and its sockets'.
    fn one_to_go_away(deep: &Deep) -> (Sockets, [PathBuf; 2]) {
        let sockets = Sockets::of(&deep.data);
        sockets.make_for("vm-away", true).unwrap();
        let folder = image::instances_dir(&deep.data).join("vm-away");
        std::fs::create_dir_all(&folder).unwrap();
        image::write_meta(&deep.data, "vm-away", format!(r#"{{"id":"vm-away","key":"{KEY}","folder":"/x","started_at":0}}"#).as_bytes()).unwrap();
        (sockets, [folder, image::meta_path(&deep.data, "vm-away")])
    }

    /// A VM whose folder is on a disk that is away as the node starts is one still, and
    /// has its sockets' folders.
    #[test]
    fn a_vm_whose_folder_is_away_keeps_its_sockets() {
        let deep = Deep::new();
        let (sockets, _) = one_to_go_away(&deep);
        let (instances, away) = (image::instances_dir(&deep.data), deep.at.join("away"));
        std::fs::rename(&instances, &away).unwrap();
        let vm = manager(&deep.data, Arc::default());
        assert!(vm.id_for(KEY).is_none() && vm.unswept.lock().unwrap().is_empty() && vm.unremoved.ids().is_empty());
        assert!(all_there(&sockets, "vm-away"));
        std::fs::rename(&away, &instances).unwrap();
        assert_eq!(manager(&deep.data, Arc::default()).id_for(KEY).as_deref(), Some("vm-away"));
    }

    fn all_there(sockets: &Sockets, id: &str) -> bool {
        [sockets.guest(id), sockets.net(id), sockets.egress(id)].iter().all(|socket| socket.parent().unwrap().exists())
    }

    /// Of one whose sockets' folders are swept later those alone go: what is kept of it,
    /// away with its folder as the node started, may be there again by then.
    #[test]
    fn what_is_swept_later_is_the_sockets_alone() {
        let deep = Deep::new();
        let (sockets, kept) = one_to_go_away(&deep);
        let vm = manager(&deep.data, Arc::default());
        vm.unswept.lock().unwrap().push("vm-away".into());
        vm.remove_leftovers();
        assert!(!sockets.net("vm-away").parent().unwrap().exists() && vm.unswept.lock().unwrap().is_empty());
        assert!(kept.iter().all(|at| at.exists()));
    }

    /// So it is where all that is kept of the VMs is away as the node starts, and the
    /// sockets' folders would not go then.
    #[test]
    fn a_vm_away_whose_sockets_would_not_go_is_there_again_with_its_disk() {
        use std::os::unix::fs::PermissionsExt;
        let deep = Deep::new();
        let (sockets, kept) = one_to_go_away(&deep);
        let (at, away) = (deep.data.join("vm"), deep.at.join("away"));
        std::fs::rename(&at, &away).unwrap();
        let role = sockets.guest("vm-away").parent().unwrap().parent().unwrap().to_owned();
        let writable = |mode| std::fs::set_permissions(&role, std::fs::Permissions::from_mode(mode)).unwrap();
        writable(0o500);
        if std::fs::write(role.join("probe"), "").is_ok() {
            eprintln!("not looked at: root removes it all the same");
            return;
        }
        let vm = manager(&deep.data, Arc::default());
        assert_eq!(*vm.unswept.lock().unwrap(), ["vm-away"]);
        writable(0o700);
        let _ = std::fs::remove_dir_all(&at);
        std::fs::rename(&away, &at).unwrap();
        vm.remove_leftovers();
        assert!(!role.join("vm-away").exists() && vm.unswept.lock().unwrap().is_empty());
        assert!(kept.iter().all(|at| at.exists()));
        assert_eq!(manager(&deep.data, Arc::default()).id_for(KEY).as_deref(), Some("vm-away"));
    }

    /// A VM is the one what is kept of it is named by, whatever that says: the
    /// next node gives it no other VM's sockets.
    #[test]
    fn a_vm_has_the_id_it_is_kept_under_whatever_is_written_there() {
        let deep = Deep::new();
        for (id, says) in [("vm-a", "vm-b"), ("vm-b", "vm-b")] {
            let at = image::instances_dir(&deep.data).join(id);
            std::fs::create_dir_all(&at).unwrap();
            image::write_meta(&deep.data, id, format!(r#"{{"id":"{says}","key":"thr_{id}","folder":"/x","started_at":0}}"#).as_bytes()).unwrap();
        }
        let vm = manager(&deep.data, Arc::default());
        assert_eq!(["thr_vm-a", "thr_vm-b"].map(|key| vm.id_for(key).unwrap()), ["vm-a", "vm-b"]);
    }

    /// A folder no VM of this node's could have has none, and what is written in
    /// it names no other's either.
    #[test]
    fn a_folder_whose_name_is_no_id_is_no_vm() {
        use std::os::unix::ffi::OsStrExt;
        let deep = Deep::new();
        let instances = image::instances_dir(&deep.data);
        let odd = [std::ffi::OsStr::new("vm.a"), std::ffi::OsStr::from_bytes(b"vm-\xff"), std::ffi::OsStr::new("vm-b")];
        for (n, name) in odd.iter().enumerate() {
            std::fs::create_dir_all(instances.join(name)).unwrap();
            std::fs::write(instances.join(name).join("vm.json"), format!(r#"{{"id":"vm-b","key":"thr_{n}","folder":"/x","started_at":0}}"#)).unwrap();
        }
        image::write_meta(&deep.data, "vm-b", br#"{"id":"vm-b","key":"thr_2","folder":"/x","started_at":0}"#).unwrap();
        let vm = manager(&deep.data, Arc::default());
        assert_eq!(["thr_0", "thr_1", "thr_2"].map(|key| vm.id_for(key)), [None, None, Some("vm-b".to_owned())]);
        assert!(odd.iter().all(|name| instances.join(name).join("vm.json").exists()), "left as they are");
    }

    /// No thread's folder is one of the sockets', nor one that holds them.
    #[test]
    fn the_short_folder_is_never_shared_into_a_vm() {
        let deep = Deep::new();
        let folder = deep.at.join("work");
        std::fs::create_dir_all(&folder).unwrap();
        assert_eq!(share_refused(&folder, &deep.data, KEY), None);
        // Not made yet, and made.
        for _ in 0..2 {
            for (folder, why) in [(deep.local.clone(), "holds pill's own data"), (deep.local.join("Pill"), "holds pill's own data"), (deep.local.join("Pill").join("s"), "pill's own data"), (Sockets::of(&deep.data).guest("vm-a"), "part of pill's own data")] {
                let said = share_refused(&folder, &deep.data, KEY).unwrap_or_else(|| panic!("{} was let through", folder.display()));
                assert!(said.contains(why), "{}: {said}", folder.display());
            }
            Sockets::of(&deep.data).make_for("vm-a", true).unwrap();
        }
    }
}
