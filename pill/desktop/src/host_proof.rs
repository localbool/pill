//! Ruling 44: the hub's own page in this app's window may show that it runs
//! on this machine, so a step that needs the owner's screen here (pairing a
//! browser, opening its store) can be taken from it and from nowhere else.
//!
//! Two things are offered to that page (see `script::init_script`):
//! - which machine this is: the id of the hub's own node, read once the hub
//!   is up from `<data>/hub/local-node/id` (the hub writes it before it
//!   reports healthy), put in the script as a plain value;
//! - the host proof the node mints on every start in
//!   `<data>/hub/local-node/data/integrations/host-proof`, over IPC
//!   (`host_proof`), read afresh on every call so a node that started again
//!   is followed at once. It is never put in the script, never cached and
//!   never logged.
//!
//! Both files are read as the node reads its proof: a plain file of this
//! user's that no one else may read, never through a link (the file itself
//! or any folder under the app's data folder), at most 128 bytes, opened
//! with `O_NOFOLLOW` and checked on the open file. Anything else reads as
//! nothing.
//!
//! The command answers the `main` window on the hub's exact origin alone,
//! and Tauri lets it through from there alone: its capability is made at
//! run time for the hub's port (`capability`), as the notifications' is.
//!
//! Both are offered only while the hub says this machine's node runs under
//! it (`/healthz`'s `local_node`, `hub::HubSelf`): once at start for the
//! id, and again on every ask for the proof, with the hub's `hpk_` key.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::{AppHandle, Manager, Runtime, Url};

/// The IPC command the page calls for the proof.
pub const COMMAND: &str = "host_proof";

/// Neither file is ever longer: a node id is 30 bytes, a proof 64.
const MAX_LEN: u64 = 128;

/// `<data>/hub/local-node/id`, folder by folder.
const NODE_ID: [&str; 3] = ["hub", "local-node", "id"];

/// `<data>/hub/local-node/data/integrations/host-proof`, folder by folder:
/// `PILL_HUB_DATA` is `<data>/hub` (`hub::hub_env`), the hub runs its node
/// with `PILL_NODE_DATA` at `local-node/data`, and the node keeps its proof
/// in `integrations/host-proof`.
const HOST_PROOF: [&str; 5] = ["hub", "local-node", "data", "integrations", "host-proof"];

/// A node id as the hub writes one: `nod_` and a ULID in upper-case
/// Crockford base 32 (no I, L, O or U), 26 characters, the first 0 to 7.
pub fn is_valid_node_id(s: &str) -> bool {
    let Some(ulid) = s.strip_prefix("nod_") else { return false };
    let crockford = |b: &u8| matches!(b, b'0'..=b'9' | b'A'..=b'H' | b'J' | b'K' | b'M' | b'N' | b'P'..=b'T' | b'V'..=b'Z');
    ulid.len() == 26 && ulid.as_bytes()[0] <= b'7' && ulid.as_bytes().iter().all(crockford)
}

/// A proof as the node mints one: 64 hex digits (256 bits).
pub fn is_valid_host_proof(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// The id of this machine's node, when the hub has written a good one.
pub fn read_local_node_id(desktop_data: &Path) -> Option<String> {
    read_private(desktop_data, &NODE_ID).filter(|id| is_valid_node_id(id))
}

/// The node's host proof as it is now, when it is a good one.
pub fn read_host_proof(desktop_data: &Path) -> Option<String> {
    read_private(desktop_data, &HOST_PROOF).filter(|proof| is_valid_host_proof(proof))
}

/// Whether the caller is the `main` window on the hub's page:
/// `http://127.0.0.1:<port>`, the port the hub runs on now, and the app
/// itself there, not a page of the origin that is not the app
/// (`NOT_THE_APP`).
pub fn is_allowed_caller(label: &str, url: &Url, expected_port: u16) -> bool {
    label == crate::notify::MAIN
        && url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port() == Some(expected_port)
        && url.username().is_empty()
        && url.password().is_none()
        && !under_not_the_app(url)
}

/// The first folders of the hub's origin that never hold the app's own
/// page: `sandbox/` (the frame html-views and diagrams run their scripts in,
/// which could be opened on its own) and `files/` (a file's own bytes).
/// Their scripts never get the proof, though the page there is not offered
/// the hooks either (its origin is opaque or it is not the app).
const NOT_THE_APP: [&str; 2] = ["sandbox", "files"];

/// Whether the URL's path, read as the hub reads it (percent-decoded once,
/// `\` as `/`, empty segments skipped, any case: a disk may not tell), is
/// under one of `NOT_THE_APP`, or its first folder is not plain ASCII. A
/// disk that ignores case may fold more than ASCII: on APFS `ſandbox`
/// (U+017F) opens `sandbox`, and the hub, which canonicalizes the path
/// there, serves the sandbox frame for it. The app's own pages are all at
/// `/` (it routes by its hash), so no first folder of the app is ever
/// anything else.
pub(crate) fn under_not_the_app(url: &Url) -> bool {
    let path = percent_decode(url.path());
    let first = path.split(|b| *b == b'/' || *b == b'\\').find(|segment| !segment.is_empty());
    first.is_some_and(|first| !first.is_ascii() || NOT_THE_APP.iter().any(|folder| first.eq_ignore_ascii_case(folder.as_bytes())))
}

/// `%XX` as its byte, once; anything else as it is.
fn percent_decode(text: &str) -> Vec<u8> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = |b: u8| (b as char).to_digit(16);
        match (bytes[i], bytes.get(i + 1).copied().and_then(hex), bytes.get(i + 2).copied().and_then(hex)) {
            (b'%', Some(hi), Some(lo)) => {
                out.push((hi * 16 + lo) as u8);
                i += 3;
            }
            (b, _, _) => {
                out.push(b);
                i += 1;
            }
        }
    }
    out
}

/// `<data>/<parts...>`, read when no part under `desktop_data` is a link and
/// the file is this user's alone: its text, trimmed. Errors are not told,
/// so nothing of the file ever reaches a log.
fn read_private(desktop_data: &Path, parts: &[&str]) -> Option<String> {
    let mut path = PathBuf::from(desktop_data);
    for part in parts {
        path.push(part);
        let meta = std::fs::symlink_metadata(&path).ok()?;
        if meta.file_type().is_symlink() {
            return None;
        }
        // Any reparse point at all (a junction, a mount point, a link of a
        // kind std does not call one): the way is not plain.
        #[cfg(windows)]
        if crate::win_os::is_reparse_point(&meta) {
            return None;
        }
    }
    let file = open_private(&path)?;
    let mut bytes = Vec::with_capacity(MAX_LEN as usize);
    file.take(MAX_LEN + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_LEN {
        return None;
    }
    let text = String::from_utf8(bytes).ok()?;
    Some(text.trim().to_owned())
}

/// Opens a file that is not a link, and keeps it when the open file (not
/// the path, which may have changed since) is a plain one of this user's
/// that no one else may read or write, and no longer than `MAX_LEN`.
#[cfg(unix)]
fn open_private(path: &Path) -> Option<std::fs::File> {
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
    // O_NONBLOCK: a FIFO put in the file's place never hangs the shell.
    let file = std::fs::OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path).ok()?;
    let meta = file.metadata().ok()?;
    // SAFETY: getuid takes nothing and cannot fail.
    let me = unsafe { libc::getuid() };
    (meta.is_file() && meta.uid() == me && meta.permissions().mode() & 0o077 == 0 && meta.len() <= MAX_LEN).then_some(file)
}

/// Windows: the name itself opened (a link or junction is opened as one,
/// and refused by its handle), shared for reading alone while it is held, so
/// nothing can be renamed over it before its access list is checked: this
/// user's alone (`pill-platform`'s owner-only check), a plain file, no
/// longer than `MAX_LEN`.
#[cfg(windows)]
fn open_private(path: &Path) -> Option<std::fs::File> {
    use pill_platform::storage::{OsStorage, PrivateStorage};
    use std::os::windows::fs::OpenOptionsExt;
    /// `FILE_SHARE_READ`: no one may write, rename or delete it meanwhile.
    const SHARE_READ: u32 = 0x0000_0001;
    let mut options = std::fs::OpenOptions::new();
    options.read(true).share_mode(SHARE_READ);
    let file = crate::win_os::no_follow(&mut options).open(path).ok()?;
    if crate::win_os::is_link_or_dir(&file) {
        return None;
    }
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_LEN {
        return None;
    }
    OsStorage.check_private(path).ok()?;
    Some(file)
}

/// Elsewhere the folders and the file were checked for links already.
#[cfg(not(any(unix, windows)))]
fn open_private(path: &Path) -> Option<std::fs::File> {
    let file = std::fs::File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    (meta.is_file() && meta.len() <= MAX_LEN).then_some(file)
}

/// The IPC the `main` window on the hub's page gets for the proof, and
/// nothing else: `host_proof`, for exactly `http://127.0.0.1:<port>`. Never
/// for a local app page (the failure page), never for another window.
pub fn capability(port: u16) -> String {
    serde_json::json!({
        "identifier": format!("host-proof-{port}"),
        "description": "The hub's own page in the main window may ask for this machine's host proof (Ruling 44).",
        "local": false,
        "remote": { "urls": [crate::script::origin(port)] },
        "windows": [crate::notify::MAIN],
        "permissions": [permission()],
    })
    .to_string()
}

/// `allow-host-proof`, as tauri-build names the command's permission.
pub fn permission() -> String {
    format!("allow-{}", COMMAND.replace('_', "-"))
}

/// Gives the hub's page the proof's IPC, once per port.
pub fn allow_ipc<R: Runtime>(app: &AppHandle<R>, port: u16) -> Result<(), String> {
    static ALLOWED: Mutex<Vec<u16>> = Mutex::new(Vec::new());
    let mut allowed = ALLOWED.lock().unwrap_or_else(|e| e.into_inner());
    if allowed.contains(&port) {
        return Ok(());
    }
    app.add_capability(capability(port)).map_err(|e| format!("the host proof capability: {e}"))?;
    allowed.push(port);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "nod_01M9WRB5Z3M5EAWVSR3GH9H04N";
    const PROOF: &str = "0123456789abcdef0123456789ABCDEF0123456789abcdef0123456789abcdef";

    struct Tmp(PathBuf);
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn tmp(name: &str) -> Tmp {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static N: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!("pill-desktop-host-proof-{name}-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Tmp(dir)
    }

    fn write(path: &Path, text: &str, mode: u32) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
        }
        #[cfg(not(unix))]
        let _ = mode;
    }

    fn id_file(data: &Path) -> PathBuf {
        NODE_ID.iter().fold(data.to_path_buf(), |p, part| p.join(part))
    }

    fn proof_file(data: &Path) -> PathBuf {
        HOST_PROOF.iter().fold(data.to_path_buf(), |p, part| p.join(part))
    }

    #[test]
    fn the_paths_are_where_the_hub_and_its_node_keep_them() {
        let data = Path::new("/d");
        assert_eq!(id_file(data), Path::new("/d/hub/local-node/id"));
        assert_eq!(proof_file(data), Path::new("/d/hub/local-node/data/integrations/host-proof"));
    }

    #[test]
    fn node_ids() {
        assert!(is_valid_node_id(ID));
        assert!(is_valid_node_id("nod_7ZZZZZZZZZZZZZZZZZZZZZZZZZ"));
        for bad in [
            "",
            "nod_",
            "thr_01M9WRB5Z3M5EAWVSR3GH9H04N",
            "NOD_01M9WRB5Z3M5EAWVSR3GH9H04N",
            "nod-01M9WRB5Z3M5EAWVSR3GH9H04N",
            "nod_01M9WRB5Z3M5EAWVSR3GH9H04",
            "nod_01M9WRB5Z3M5EAWVSR3GH9H04NX",
            "nod_01M9WRB5Z3M5EAWVSR3GH9H04I",
            "nod_01M9WRB5Z3M5EAWVSR3GH9H04L",
            "nod_01M9WRB5Z3M5EAWVSR3GH9H04O",
            "nod_01M9WRB5Z3M5EAWVSR3GH9H04U",
            "nod_01m9wrb5z3m5eawvsr3gh9h04n",
            "nod_81M9WRB5Z3M5EAWVSR3GH9H04N",
            "nod_01M9WRB5Z3M5EAWVSR3GH9H04\"",
            "nod_01M9WRB5Z3M5EAWVSR3GH9H0</",
            " nod_01M9WRB5Z3M5EAWVSR3GH9H04N",
        ] {
            assert!(!is_valid_node_id(bad), "{bad}");
        }
    }

    #[test]
    fn proofs() {
        assert!(is_valid_host_proof(PROOF));
        assert!(!is_valid_host_proof(&PROOF[..63]));
        assert!(!is_valid_host_proof(&format!("{PROOF}0")));
        assert!(!is_valid_host_proof(&format!("{}g", &PROOF[..63])));
        assert!(!is_valid_host_proof(&format!("{} ", &PROOF[..63])));
        assert!(!is_valid_host_proof(""));
    }

    #[test]
    fn a_good_proof_is_read_and_a_new_one_at_once() {
        let dir = tmp("good");
        assert_eq!(read_host_proof(&dir.0), None, "no file yet");
        write(&proof_file(&dir.0), &format!("{PROOF}\n"), 0o600);
        assert_eq!(read_host_proof(&dir.0).as_deref(), Some(PROOF));
        // The node starts again and puts a new one in place, as it does:
        // written beside and renamed over.
        let next = "f".repeat(64);
        let beside = proof_file(&dir.0).with_file_name(".host-proof.tmp");
        write(&beside, &next, 0o600);
        std::fs::rename(&beside, proof_file(&dir.0)).unwrap();
        assert_eq!(read_host_proof(&dir.0), Some(next));
        std::fs::remove_file(proof_file(&dir.0)).unwrap();
        assert_eq!(read_host_proof(&dir.0), None, "gone");
    }

    #[test]
    fn a_proof_that_is_not_one_is_nothing() {
        let dir = tmp("bad");
        for text in [PROOF[..63].to_owned(), format!("{PROOF}0"), format!("{}z", &PROOF[..63]), String::new(), "\n".to_owned(), format!("{} {}", &PROOF[..32], &PROOF[32..])] {
            write(&proof_file(&dir.0), &text, 0o600);
            assert_eq!(read_host_proof(&dir.0), None, "{text:?}");
        }
        // Longer than any proof: refused, never read whole.
        write(&proof_file(&dir.0), &format!("{PROOF}{}", " ".repeat(65)), 0o600);
        assert_eq!(read_host_proof(&dir.0), None, "129 bytes");
        write(&proof_file(&dir.0), &"a".repeat(1 << 20), 0o600);
        assert_eq!(read_host_proof(&dir.0), None, "a megabyte");
        // At the limit, padding trims away.
        write(&proof_file(&dir.0), &format!("{PROOF}{}", " ".repeat(64)), 0o600);
        assert_eq!(read_host_proof(&dir.0).as_deref(), Some(PROOF), "128 bytes");
        // Not text.
        std::fs::write(proof_file(&dir.0), [0xff_u8; 64]).unwrap();
        assert_eq!(read_host_proof(&dir.0), None, "not UTF-8");
        // A folder where the file should be.
        std::fs::remove_file(proof_file(&dir.0)).unwrap();
        std::fs::create_dir(proof_file(&dir.0)).unwrap();
        assert_eq!(read_host_proof(&dir.0), None, "a folder");
    }

    #[cfg(unix)]
    #[test]
    fn a_proof_others_may_read_is_nothing() {
        let dir = tmp("loose");
        for mode in [0o644, 0o640, 0o604, 0o620, 0o602, 0o610, 0o601, 0o660, 0o666] {
            write(&proof_file(&dir.0), PROOF, mode);
            assert_eq!(read_host_proof(&dir.0), None, "{mode:o}");
        }
        for mode in [0o600, 0o400] {
            write(&proof_file(&dir.0), PROOF, mode);
            assert_eq!(read_host_proof(&dir.0).as_deref(), Some(PROOF), "{mode:o}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_proof_through_a_link_is_nothing() {
        let dir = tmp("link");
        let elsewhere = dir.0.join("elsewhere");
        write(&elsewhere.join("host-proof"), PROOF, 0o600);
        // The file itself a link.
        std::fs::create_dir_all(proof_file(&dir.0).parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(elsewhere.join("host-proof"), proof_file(&dir.0)).unwrap();
        assert_eq!(read_host_proof(&dir.0), None, "the file a link");
        // `integrations` a link to a folder holding a good proof.
        std::fs::remove_dir_all(dir.0.join("hub")).unwrap();
        std::fs::create_dir_all(dir.0.join("hub/local-node/data")).unwrap();
        std::os::unix::fs::symlink(&elsewhere, dir.0.join("hub/local-node/data/integrations")).unwrap();
        assert_eq!(read_host_proof(&dir.0), None, "integrations a link");
        // `local-node` a link.
        let other = dir.0.join("other");
        write(&other.join("data/integrations/host-proof"), PROOF, 0o600);
        std::fs::remove_dir_all(dir.0.join("hub")).unwrap();
        std::fs::create_dir_all(dir.0.join("hub")).unwrap();
        std::os::unix::fs::symlink(&other, dir.0.join("hub/local-node")).unwrap();
        assert_eq!(read_host_proof(&dir.0), None, "local-node a link");
        // `hub` a link.
        std::fs::remove_file(dir.0.join("hub/local-node")).unwrap();
        std::fs::remove_dir_all(dir.0.join("hub")).unwrap();
        let hub = dir.0.join("real-hub");
        write(&hub.join("local-node/data/integrations/host-proof"), PROOF, 0o600);
        std::os::unix::fs::symlink(&hub, dir.0.join("hub")).unwrap();
        assert_eq!(read_host_proof(&dir.0), None, "hub a link");
        // The same tree, not linked, is read.
        std::fs::remove_file(dir.0.join("hub")).unwrap();
        std::fs::rename(&hub, dir.0.join("hub")).unwrap();
        assert_eq!(read_host_proof(&dir.0).as_deref(), Some(PROOF));
    }

    #[cfg(unix)]
    #[test]
    fn a_fifo_in_the_proofs_place_never_hangs() {
        let dir = tmp("fifo");
        let file = proof_file(&dir.0);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        let c = std::ffi::CString::new(file.to_str().unwrap()).unwrap();
        // SAFETY: a valid NUL-terminated path.
        assert_eq!(unsafe { libc::mkfifo(c.as_ptr(), 0o600) }, 0);
        assert_eq!(read_host_proof(&dir.0), None);
    }

    #[test]
    fn the_node_id_is_read_as_the_proof_is() {
        let dir = tmp("id");
        assert_eq!(read_local_node_id(&dir.0), None, "no file yet");
        write(&id_file(&dir.0), ID, 0o600);
        assert_eq!(read_local_node_id(&dir.0).as_deref(), Some(ID));
        write(&id_file(&dir.0), &format!("{ID}\n"), 0o600);
        assert_eq!(read_local_node_id(&dir.0).as_deref(), Some(ID));
        for bad in ["thr_01M9WRB5Z3M5EAWVSR3GH9H04N", "nod_01M9WRB5Z3M5EAWVSR3GH9H04I", "nod_01m9wrb5z3m5eawvsr3gh9h04n", "nod_01M9WRB5Z3M5EAWVSR3GH9H04", "\"); alert(1); (\""] {
            write(&id_file(&dir.0), bad, 0o600);
            assert_eq!(read_local_node_id(&dir.0), None, "{bad}");
        }
        write(&id_file(&dir.0), &"A".repeat(200), 0o600);
        assert_eq!(read_local_node_id(&dir.0), None, "oversized");
    }

    #[cfg(unix)]
    #[test]
    fn a_node_id_others_may_write_or_through_a_link_is_nothing() {
        let dir = tmp("id-loose");
        for mode in [0o644, 0o640, 0o604, 0o666] {
            write(&id_file(&dir.0), ID, mode);
            assert_eq!(read_local_node_id(&dir.0), None, "{mode:o}");
        }
        std::fs::remove_file(id_file(&dir.0)).unwrap();
        let elsewhere = dir.0.join("elsewhere-id");
        write(&elsewhere, ID, 0o600);
        std::os::unix::fs::symlink(&elsewhere, id_file(&dir.0)).unwrap();
        assert_eq!(read_local_node_id(&dir.0), None, "the file a link");
        std::fs::remove_dir_all(dir.0.join("hub")).unwrap();
        let other = dir.0.join("other");
        write(&other.join("id"), ID, 0o600);
        std::fs::create_dir_all(dir.0.join("hub")).unwrap();
        std::os::unix::fs::symlink(&other, dir.0.join("hub/local-node")).unwrap();
        assert_eq!(read_local_node_id(&dir.0), None, "local-node a link");
    }

    #[test]
    fn only_the_main_window_on_the_hubs_page_may_ask() {
        let url = |s: &str| Url::parse(s).unwrap();
        for ok in [
            "http://127.0.0.1:7420/",
            "http://127.0.0.1:7420",
            "http://127.0.0.1:7420/settings",
            "http://127.0.0.1:7420/settings/integrations?x=1#y",
            "http://127.0.0.1:7420/settings/files",
            "http://127.0.0.1:7420/settings/sandbox",
            "http://127.0.0.1:7420/sandboxes",
            "http://127.0.0.1:7420/filesystem",
            "http://127.0.0.1:7420/?path=/sandbox/frame.html",
            "http://127.0.0.1:7420/#/files/foo",
            // Not ASCII past the first folder, in the query or the hash.
            "http://127.0.0.1:7420/settings/%C5%BF",
            "http://127.0.0.1:7420/?q=%C5%BFandbox",
            "http://127.0.0.1:7420/#/%C5%BFandbox",
        ] {
            assert!(is_allowed_caller("main", &url(ok), 7420), "{ok}");
        }
        assert!(!is_allowed_caller("failure", &url("http://127.0.0.1:7420/"), 7420), "the failure page");
        assert!(!is_allowed_caller("Main", &url("http://127.0.0.1:7420/"), 7420));
        assert!(!is_allowed_caller("", &url("http://127.0.0.1:7420/"), 7420));
        for bad in [
            "http://127.0.0.1:7421/",
            "http://127.0.0.1/",
            "http://127.0.0.1:80/",
            "http://localhost:7420/",
            "http://127.0.0.2:7420/",
            "http://[::1]:7420/",
            "https://127.0.0.1:7420/",
            "ws://127.0.0.1:7420/",
            "https://hub.tail/",
            "tauri://localhost/",
            "http://tauri.localhost/",
            "file:///index.html",
            "http://user@127.0.0.1:7420/",
            "http://user:pw@127.0.0.1:7420/",
            "http://127.0.0.1.evil.example:7420/",
            // The hub's origin, but not the app.
            "http://127.0.0.1:7420/sandbox",
            "http://127.0.0.1:7420/sandbox/",
            "http://127.0.0.1:7420/sandbox/frame.html",
            "http://127.0.0.1:7420/sandbox/frame.html#0123456789abcdef01234567",
            "http://127.0.0.1:7420//sandbox/frame.html",
            "http://127.0.0.1:7420/./sandbox/frame.html",
            "http://127.0.0.1:7420/x/../sandbox/frame.html",
            "http://127.0.0.1:7420/%73andbox/frame.html",
            "http://127.0.0.1:7420/%2Fsandbox/frame.html",
            "http://127.0.0.1:7420/%5Csandbox/frame.html",
            "http://127.0.0.1:7420/\\sandbox\\frame.html",
            "http://127.0.0.1:7420/Sandbox/frame.html",
            "http://127.0.0.1:7420/SANDBOX/frame.html",
            "http://127.0.0.1:7420/files",
            "http://127.0.0.1:7420/files/",
            "http://127.0.0.1:7420/files/foo",
            "http://127.0.0.1:7420/files/stream/abc?x=1",
            "http://127.0.0.1:7420//files/foo",
            "http://127.0.0.1:7420/Files/foo",
            "http://127.0.0.1:7420/%66iles/foo",
            // A first folder that is not plain ASCII: a disk that ignores
            // case may take it for `sandbox` or `files` (APFS opens
            // `ſandbox`, U+017F, as `sandbox`).
            "http://127.0.0.1:7420/%C5%BFandbox/frame.html",
            "http://127.0.0.1:7420/%c5%bfandbox/frame.html",
            "http://127.0.0.1:7420/\u{17f}andbox/frame.html",
            "http://127.0.0.1:7420//%C5%BFandbox/frame.html",
            "http://127.0.0.1:7420/%5C%C5%BFandbox/frame.html",
            "http://127.0.0.1:7420/\u{fb01}les/foo",
            "http://127.0.0.1:7420/%EF%AC%81les/foo",
            "http://127.0.0.1:7420/\u{212a}x",
            "http://127.0.0.1:7420/s%C3%A0ndbox/frame.html",
            "http://127.0.0.1:7420/%FF",
            "http://127.0.0.1:7420/\u{e9}",
        ] {
            assert!(!is_allowed_caller("main", &url(bad), 7420), "{bad}");
        }
    }

    #[test]
    fn the_capability_names_the_hubs_origin_the_main_window_and_this_command_alone() {
        let text = capability(7420);
        let cap: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(cap["identifier"], "host-proof-7420");
        assert_eq!(cap["local"], false);
        assert_eq!(cap["windows"], serde_json::json!(["main"]));
        assert!(cap.get("webviews").is_none());
        assert_eq!(cap["remote"]["urls"], serde_json::json!(["http://127.0.0.1:7420"]));
        assert_eq!(cap["permissions"], serde_json::json!(["allow-host-proof"]));
        let parsed: tauri::utils::acl::capability::CapabilityFile = text.parse().unwrap();
        let tauri::utils::acl::capability::CapabilityFile::Capability(parsed) = parsed else { panic!("one capability") };
        assert!(!parsed.local);
        let remote = parsed.remote.unwrap();
        assert_eq!(remote.urls.len(), 1);
        let pattern: tauri::utils::url::UrlPattern = remote.urls[0].parse().unwrap();
        for url in ["http://127.0.0.1:7420/", "http://127.0.0.1:7420/settings?x=1#y"] {
            assert!(pattern.test(&url.parse().unwrap()), "{url}");
        }
        for url in ["http://127.0.0.1:7421/", "https://127.0.0.1:7420/", "http://localhost:7420/", "http://127.0.0.2:7420/", "tauri://localhost/"] {
            assert!(!pattern.test(&url.parse().unwrap()), "{url}");
        }
        assert_ne!(capability(7421), text);
        // Apart from the notifications' own, so neither grows the other.
        assert_ne!(cap["identifier"], serde_json::from_str::<serde_json::Value>(&crate::notify::capability(7420)).unwrap()["identifier"]);
    }

    #[test]
    fn the_permission_is_in_the_apps_acl_and_allows_this_command_alone() {
        let manifests: serde_json::Value = serde_json::from_str(include_str!(concat!(env!("OUT_DIR"), "/acl-manifests.json"))).unwrap();
        assert_eq!(permission(), "allow-host-proof");
        let allowed = &manifests["__app-acl__"]["permissions"][permission()]["commands"]["allow"];
        assert_eq!(allowed, &serde_json::json!([COMMAND]));
    }

    #[test]
    fn the_command_is_built_handled_and_granted_nowhere_else() {
        let build = include_str!("../build.rs");
        let main = include_str!("main.rs");
        assert!(build.contains(&format!("\"{COMMAND}\"")), "build.rs does not name {COMMAND}");
        assert!(main.contains(&format!("fn {COMMAND}(")), "main.rs has no {COMMAND}");
        // Named inside `generate_handler![...]`, however it is laid out.
        let handler = &main[main.find("generate_handler![").expect("main.rs has generate_handler!")..];
        let handler = &handler[..handler.find(']').unwrap()];
        assert!(handler.split([',', '[', '\n', '\r']).any(|name| name.trim() == COMMAND), "main.rs does not handle {COMMAND}: {handler}");
        // No static capability names a remote URL or this command: the
        // hub's page gets its IPC at run time, for its exact port. Read as
        // Tauri embeds them, from what tauri-build resolved out of
        // `capabilities/**/*` (every file, in every folder and format) into
        // `OUT_DIR/capabilities.json`, so a file added anywhere there, in
        // any form, is read here as the app reads it.
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let inline = &conf["app"]["security"]["capabilities"];
        assert!(inline.is_null() || inline.as_array().is_some_and(|list| list.is_empty()), "tauri.conf.json lists capabilities of its own, which capabilities.json leaves out: check them here too");
        let embedded: std::collections::BTreeMap<String, tauri::utils::acl::capability::Capability> = serde_json::from_str(include_str!(concat!(env!("OUT_DIR"), "/capabilities.json"))).unwrap();
        assert!(!embedded.is_empty(), "no capability was embedded");
        for (identifier, cap) in &embedded {
            assert!(cap.remote.is_none(), "{identifier}: a static capability names a remote URL");
            // What it grants (its description may say what it does not).
            let grants = format!("{identifier} {} {}", serde_json::to_string(&cap.permissions).unwrap(), cap.identifier);
            for name in ["host-proof", "host_proof"] {
                assert!(!grants.contains(name), "{identifier}: grants {name}");
            }
            for command in crate::notify::COMMANDS {
                assert!(!grants.contains(&command.replace('_', "-")), "{identifier}: grants {command}");
            }
            // Window and webview labels are glob patterns: none may be `main`
            // or a pattern that could match it.
            let main_or_glob = |w: &String| w == crate::notify::MAIN || w.contains(['*', '?', '[']);
            assert!(!cap.windows.iter().any(main_or_glob) && !cap.webviews.iter().any(main_or_glob), "{identifier}: may name the main window");
        }
        // The one there is: the failure page may try again, and nothing else.
        let start_again = &embedded["start-again"];
        assert!(start_again.local);
        assert_eq!(start_again.windows, ["failure"]);
        assert_eq!(serde_json::to_value(&start_again.permissions).unwrap(), serde_json::json!(["allow-retry"]));
        // The notifications' capability does not carry it either.
        assert!(!crate::notify::capability(7420).contains("host-proof"));
        // Nothing here writes to a log.
        let this = include_str!("host_proof.rs");
        let code = &this[..this.find("#[cfg(test)]").unwrap()];
        for logs in ["eprintln!", "println!", "dbg!", "log::", "tracing::"] {
            assert!(!code.contains(logs), "{logs}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn on_windows_a_proof_this_user_alone_may_read_is_read_and_a_folder_is_not() {
        let dir = tmp("windows-private");
        std::fs::create_dir_all(proof_file(&dir.0).parent().unwrap()).unwrap();
        crate::win_os::write_private_atomic(&proof_file(&dir.0), PROOF.as_bytes()).unwrap();
        assert_eq!(read_host_proof(&dir.0).as_deref(), Some(PROOF));
        std::fs::remove_file(proof_file(&dir.0)).unwrap();
        std::fs::create_dir(proof_file(&dir.0)).unwrap();
        assert_eq!(read_host_proof(&dir.0), None);
    }

    #[cfg(windows)]
    #[test]
    fn on_windows_a_proof_reached_through_a_junction_is_not_read() {
        // The same proof, readable at its real place, is refused when a
        // folder on the way is a junction to it.
        let real = tmp("windows-junction-real");
        std::fs::create_dir_all(proof_file(&real.0).parent().unwrap()).unwrap();
        crate::win_os::write_private_atomic(&proof_file(&real.0), PROOF.as_bytes()).unwrap();
        assert_eq!(read_host_proof(&real.0).as_deref(), Some(PROOF));
        let data = tmp("windows-junction-data");
        crate::win_os::make_junction(&data.0.join(HOST_PROOF[0]), &real.0.join(HOST_PROOF[0]));
        assert_eq!(read_host_proof(&data.0), None);
        let _ = std::fs::remove_dir(data.0.join(HOST_PROOF[0]));
    }
}
