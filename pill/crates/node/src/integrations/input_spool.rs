//! Files of the calling thread's put in a run's own folder before its
//! program starts (`integration_exec`'s `input_files`): in the order itself
//! up to [`EXEC_INPUT_INLINE_MOST`], or staged here by the hub first, a
//! piece at a time, and taken by the one run they are for.
//!
//! - **Private.** `<data>/integrations/inputs/<token>/files/…`: `0600` files
//!   in `0700` folders no run is granted, the name 128 random bits, checked
//!   before it is ever joined to a path ([`input_spool_token_check`]).
//! - **Whole or not at all.** Each file's pieces come in turn and are held
//!   to the SHA-256 the hub said at its end. A piece refused lets go of
//!   everything staged beside it, and a run never starts on a file that did
//!   not come whole.
//! - **Used once.** A run takes them as its order is read ([`take`]): from
//!   there they are gone however it ends, refused before it starts included
//!   ([`Staged`]'s `Drop`).
//! - **Only what its integration takes.** None at all unless its manifest
//!   lets it be given any (`runtime.allow_input_files`), never one a program
//!   reads as its own configuration (`.git`, `.npmrc`, `.env`…), nor one its
//!   manifest blocks ([`exec_input_allowed`]): held here again, whatever the
//!   hub checked.
//! - **Only a run held in the OS's sandbox** (`proxied`), its caller's
//!   machine this one or not: no list of names tells every file a program
//!   runs as code, so one given any starts no shell, package manager or
//!   other program of this machine's ([`held`]).
//! - **Bounded.** At most [`INPUT_SPOOLS_MOST`] at once, of
//!   [`INPUT_SPOOLS_TOTAL_BYTES_MOST`] in all and [`EXEC_INPUT_TOTAL_MOST`]
//!   each, let go of [`INPUT_SPOOL_TTL`] after their last piece. What a
//!   crash left is swept at start ([`sweep_orphaned_inputs`]).
//! - **Written strictly inside.** A run's folder is walked one part at a
//!   time from its own top, no part a link, and each file made anew
//!   ([`place`]), before the run is confined. What was staged was written so
//!   already: its folder becomes the run's, moved whole ([`moved`]), so a
//!   run never waits on a copy.
//! - **Never on an async worker.** Decoding, writing and removing block, and
//!   removing never holds [`ROOM`].

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use base64::Engine as _;
use pill_proto::integrations_exec::{exec_input_allowed, exec_input_rel_path_check, input_spool_token_check, ExecInputFile, ExecInputPaths, IntegrationRunSpec, EXEC_INPUT_FILES_MOST, EXEC_INPUT_INLINE_MOST, EXEC_INPUT_PIECE_MOST, EXEC_INPUT_TOTAL_MOST};
use sha2::Digest as _;

use super::{private_dir, private_dir_there, DIR, INPUTS};

/// How long staged files are kept past their last piece.
pub(super) const INPUT_SPOOL_TTL: Duration = Duration::from_secs(10 * 60);
/// How many runs' files are kept at once.
pub(super) const INPUT_SPOOLS_MOST: usize = 16;
/// How many bytes they hold together.
pub(super) const INPUT_SPOOLS_TOTAL_BYTES_MOST: u64 = 256 * 1024 * 1024;

/// What is said of staged files that are not there: used already, past
/// their time, let go of, or never here.
const GONE: &str = "the files staged for this run are no longer kept on this machine: send them again";
/// What is said of staged files one of which never came whole.
const NOT_WHOLE: &str = "a file staged for this run never came whole";
/// The folder, in a run's staged files' own, that holds them.
const FILES: &str = "files";

/// Every run's staged files, by the node's data folder and their token.
/// Held while room is found and claimed for a piece, so pieces that come
/// together never pass the bounds between them; never while one is written.
static ROOM: Mutex<BTreeMap<(PathBuf, String), Kept>> = Mutex::new(BTreeMap::new());

/// One run's staged files, as [`ROOM`] counts them.
struct Kept {
    /// When its last piece came.
    touched: Instant,
    /// The bytes claimed for it, those being written included.
    bytes: u64,
    work: Arc<Mutex<Work>>,
}

/// One run's staged files, as they are written.
struct Work {
    /// Its folder ([`FILES`] of its token's).
    files: PathBuf,
    /// Where each goes, the one being written included.
    taken: ExecInputPaths,
    /// The one being written.
    open: Option<Open>,
    /// Those that came whole, and their sizes.
    whole: Vec<(String, u64)>,
    /// A piece of one was refused, or never written to its end: what lies
    /// in `files` is not only what came whole, and no run is given it.
    spoiled: bool,
    /// A run took them ([`held`]): a piece that found its way here before
    /// that is written no more, so what was looked at is what the run gets.
    closed: bool,
}

struct Open {
    path: String,
    file: std::fs::File,
    written: u64,
    hash: sha2::Sha256,
}

/// One piece of a file, as the hub sent it.
pub(super) struct Piece<'a> {
    pub path: &'a str,
    pub offset: u64,
    pub base64: &'a str,
    pub last: bool,
    pub sha256: Option<&'a str>,
}

fn room() -> MutexGuard<'static, BTreeMap<(PathBuf, String), Kept>> {
    ROOM.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn working(work: &Mutex<Work>) -> MutexGuard<'_, Work> {
    work.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Stages one piece: under `token`, or, for the first of all, under a new
/// one. The token, and how many bytes are staged under it now. Refused, all
/// that is staged under it is let go of. Blocking: never on an async worker.
pub(super) fn stage(data: &Path, token: Option<&str>, piece: &Piece<'_>) -> Result<(String, u64), String> {
    if token.is_some_and(|token| !input_spool_token_check(token)) {
        return Err("that names no files staged on this machine".into());
    }
    let staged = checked(piece).and_then(|bytes| {
        let (token, work, held) = claim(data, token, bytes.len() as u64)?;
        // Its lock let go of first: `release` waits for it.
        let wrote = working(&work).write(piece, &bytes);
        match wrote {
            Ok(()) => Ok((token, held)),
            Err(why) => {
                release(data, &token);
                Err(why)
            }
        }
    });
    if let (Err(_), Some(token)) = (&staged, token) {
        release(data, token);
    }
    staged
}

/// A piece held to its shape, before a byte of it is decoded, and decoded.
fn checked(piece: &Piece<'_>) -> Result<Vec<u8>, String> {
    // Its integration's own blocks are held once its run is known ([`given`]).
    exec_input_allowed(piece.path, &[])?;
    if piece.base64.len() > EXEC_INPUT_PIECE_MOST.div_ceil(3) * 4 {
        return Err(format!("a piece of a file holds more than {} KiB", EXEC_INPUT_PIECE_MOST / 1024));
    }
    let bytes = decoded(piece.base64)?;
    if bytes.len() > EXEC_INPUT_PIECE_MOST {
        return Err(format!("a piece of a file holds more than {} KiB", EXEC_INPUT_PIECE_MOST / 1024));
    }
    if bytes.is_empty() && !piece.last {
        return Err("a piece of a file holds nothing and is not its last".into());
    }
    if piece.last != piece.sha256.is_some() {
        return Err("a file's last piece, and only its last, says its SHA-256".into());
    }
    Ok(bytes)
}

fn decoded(base64: &str) -> Result<Vec<u8>, String> {
    base64::engine::general_purpose::STANDARD.decode(base64).map_err(|_| "a file for this run is not base64".to_owned())
}

/// Finds room for `more` bytes under `token` (none: a new one, its folder
/// made) and claims it: the token, its files, and what is claimed for them
/// now.
fn claim(data: &Path, token: Option<&str>, more: u64) -> Result<(String, Arc<Mutex<Work>>, u64), String> {
    let (claimed, expired) = {
        let mut room = room();
        let expired = prune(&mut room, data);
        (claim_in(&mut room, data, token, more), expired)
    };
    expired.into_iter().for_each(Folder::remove);
    claimed
}

/// [`claim`], in the `room` it holds, what is past its time out of it.
fn claim_in(room: &mut BTreeMap<(PathBuf, String), Kept>, data: &Path, token: Option<&str>, more: u64) -> Result<(String, Arc<Mutex<Work>>, u64), String> {
    let first = (data.to_path_buf(), String::new());
    let (count, held) = room.range(first..).take_while(|((of, _), _)| of == data).fold((0usize, 0u64), |(count, held), (_, kept)| (count + 1, held.saturating_add(kept.bytes)));
    if held.saturating_add(more) > INPUT_SPOOLS_TOTAL_BYTES_MOST {
        return Err(format!("this machine already keeps {held} bytes of files staged for {count} runs: retry in a few minutes"));
    }
    let token = match token {
        Some(token) => token.to_owned(),
        None => {
            if count >= INPUT_SPOOLS_MOST {
                return Err(format!("this machine already keeps files staged for {count} runs: retry in a few minutes"));
            }
            let mut random = [0u8; 16];
            getrandom::fill(&mut random).map_err(|err| format!("no random bytes to name staged files by: {err}"))?;
            let token = hex(&random);
            let root = data.join(DIR);
            let inputs = root.join(INPUTS);
            let own = inputs.join(&token);
            let files = own.join(FILES);
            // Nothing is removed at its name unless it was made in a folder
            // seen to be this one's own.
            for dir in [&root, &inputs] {
                private_dir(dir)?;
            }
            for dir in [&own, &files] {
                if let Err(why) = private_dir(dir) {
                    let _ = std::fs::remove_dir_all(&own);
                    return Err(why);
                }
            }
            let work = Work { files, taken: ExecInputPaths::default(), open: None, whole: Vec::new(), spoiled: false, closed: false };
            room.insert((data.to_path_buf(), token.clone()), Kept { touched: Instant::now(), bytes: 0, work: Arc::new(Mutex::new(work)) });
            token
        }
    };
    let kept = room.get_mut(&(data.to_path_buf(), token.clone())).ok_or(GONE)?;
    if kept.bytes.saturating_add(more) > EXEC_INPUT_TOTAL_MOST as u64 {
        return Err(over_total());
    }
    kept.bytes += more;
    kept.touched = Instant::now();
    Ok((token, kept.work.clone(), kept.bytes))
}

fn over_total() -> String {
    format!("a run is given at most {} MiB of files", EXEC_INPUT_TOTAL_MOST >> 20)
}

impl Work {
    /// [`Work::write_piece`], and nothing after one that failed: its folder
    /// goes to a run whole ([`moved`]), so a run that comes before what is
    /// staged is let go of is refused it ([`held`]). Nor any once a run took
    /// them.
    fn write(&mut self, piece: &Piece<'_>, bytes: &[u8]) -> Result<(), String> {
        if self.closed {
            return Err(GONE.into());
        }
        if std::mem::replace(&mut self.spoiled, true) {
            return Err(NOT_WHOLE.into());
        }
        self.write_piece(piece, bytes)?;
        self.spoiled = false;
        Ok(())
    }

    /// Writes one piece: the next of the file being written, or the first of
    /// another once that one came whole.
    fn write_piece(&mut self, piece: &Piece<'_>, bytes: &[u8]) -> Result<(), String> {
        let mut open = match self.open.take() {
            Some(open) if open.path == piece.path && open.written == piece.offset => open,
            Some(open) => return Err(format!("{:?} was expected from byte {}, not {:?} from {}", open.path, open.written, piece.path, piece.offset)),
            None if piece.offset != 0 => return Err(format!("{:?} does not start at its first byte", piece.path)),
            None => {
                self.taken.insert(piece.path)?;
                Open { path: piece.path.to_owned(), file: made(&self.files, piece.path)?, written: 0, hash: sha2::Sha256::new() }
            }
        };
        open.file.write_all(bytes).map_err(|err| format!("{:?} could not be written: {err}", piece.path))?;
        open.hash.update(bytes);
        open.written += bytes.len() as u64;
        let Some(said) = piece.sha256 else {
            self.open = Some(open);
            return Ok(());
        };
        if hex(&open.hash.finalize()) != said {
            return Err(format!("{:?} did not come as it was sent", piece.path));
        }
        self.whole.push((open.path, open.written));
        Ok(())
    }
}

/// Lets go of what is staged under `token`, there or not. Blocking.
pub(super) fn release(data: &Path, token: &str) {
    if let Some(staged) = room_take(data, token) {
        staged.discard();
    }
}

/// `token`'s files out of [`ROOM`], so nothing more is staged beside them;
/// removed once what this gives is dropped. Blocking.
fn room_take(data: &Path, token: &str) -> Option<Staged> {
    if !input_spool_token_check(token) {
        return None;
    }
    let (kept, expired) = {
        let mut room = room();
        let expired = prune(&mut room, data);
        (room.remove(&(data.to_path_buf(), token.to_owned())), expired)
    };
    expired.into_iter().for_each(Folder::remove);
    Some(Staged { folder: Folder::of(data, token, kept?.work), gone: false })
}

/// What is past its time in `data`, out of `room`: to be removed once that
/// is let go of, never while it is held.
#[must_use]
fn prune(room: &mut BTreeMap<(PathBuf, String), Kept>, data: &Path) -> Vec<Folder> {
    let mut expired = Vec::new();
    room.retain(|(of, token), kept| {
        let stays = of != data || kept.touched.elapsed() <= INPUT_SPOOL_TTL;
        if !stays {
            expired.push(Folder::of(data, token, kept.work.clone()));
        }
        stays
    });
    expired
}

/// One run's staged files on the disk, out of [`ROOM`].
#[derive(Clone)]
struct Folder {
    own: PathBuf,
    work: Arc<Mutex<Work>>,
}

impl Folder {
    fn of(data: &Path, token: &str, work: Arc<Mutex<Work>>) -> Folder {
        Folder { own: data.join(DIR).join(INPUTS).join(token), work }
    }

    /// Removes it, never following a link. Blocking: after a piece still
    /// being written, never beside it.
    fn remove(self) {
        let mut work = working(&self.work);
        work.open = None;
        if let Err(err) = std::fs::remove_dir_all(&self.own)
            && err.kind() != std::io::ErrorKind::NotFound
        {
            tracing::warn!("files staged for a run could not be removed: tried again at the next start: {err}");
        }
    }
}

/// One run's staged files, its own from here: removed when this is dropped,
/// off the async worker that drops it.
pub(super) struct Staged {
    folder: Folder,
    gone: bool,
}

impl Staged {
    /// Removed now, on this thread. Blocking.
    fn discard(mut self) {
        self.gone = true;
        self.folder.clone().remove();
    }
}

impl Drop for Staged {
    fn drop(&mut self) {
        if self.gone {
            return;
        }
        let folder = self.folder.clone();
        match tokio::runtime::Handle::try_current() {
            Ok(runtime) => drop(runtime.spawn_blocking(move || folder.remove())),
            Err(_) => folder.remove(),
        }
    }
}

/// The files a run is given, held to every bound and to its order, not yet
/// in its folder.
#[derive(Default)]
pub(super) enum Given {
    #[default]
    Nothing,
    Inline(Vec<(String, Vec<u8>)>),
    Staged(Staged),
}

/// What an order gives its run. Whatever it says, files staged for it are
/// taken here, first: a run refused, for this or anything after it, uses
/// them up all the same. Blocking: never on an async worker.
pub(super) fn given(data: &Path, run: &IntegrationRunSpec, files: Vec<ExecInputFile>, spool: Option<&str>) -> Result<Given, String> {
    let staged = spool.map(|token| room_take(data, token));
    if files.is_empty() && staged.is_none() {
        return Ok(Given::Nothing);
    }
    let held = held(run, &files, staged.as_ref().map(Option::as_ref));
    match (held, staged) {
        (Ok(()), Some(Some(staged))) => Ok(Given::Staged(staged)),
        (Ok(()), _) => inline(files).map(Given::Inline),
        (Err(why), staged) => {
            staged.flatten().into_iter().for_each(Staged::discard);
            Err(why)
        }
    }
}

/// Whether `run` may be given `files`, or what was `staged` for it (inner
/// none: nothing is, any more). Never one that is not held in the OS's
/// sandbox (`proxied`): a machine that cannot hold one refuses it before its
/// program starts, so it is given none either. Nor one that starts in a
/// folder it names (`run_folder`): the files go in its own, so it would not
/// find them, and would be among others nobody gave it. Nor one that drives
/// a held browser (`remote_browser`), whatever its hub says of its manifest.
fn held(run: &IntegrationRunSpec, files: &[ExecInputFile], staged: Option<Option<&Staged>>) -> Result<(), String> {
    if run.disallow_input_files {
        return Err(format!("{} takes no `input_files`: its manifest lets it be given none (`runtime.allow_input_files`), or this call runs at read-only", run.integration_id));
    }
    if run.run_folder.is_some() {
        return Err(format!("{} takes no `input_files` in a run that starts in another folder (`run_folder`): one given files starts in the folder they are put in", run.integration_id));
    }
    if run.needs_remote_browser_feature() {
        return Err(format!("{} takes no `input_files` in a call that drives a browser held for another machine or a sandbox", run.integration_id));
    }
    if !run.proxied {
        return Err(format!("{} is given `input_files` only in a run held in this machine's sandbox, and this one is not: update the hub's pill.dev, then retry", run.integration_id));
    }
    let Some(staged) = staged else { return files.iter().try_for_each(|file| exec_input_allowed(&file.path, &run.blocked_input_files)) };
    if !files.is_empty() {
        return Err("a run is given its files in its order or staged before it, never both".into());
    }
    let mut work = working(&staged.ok_or(GONE)?.folder.work);
    // Before its lock is let go of: what is looked at here stays as it is.
    work.closed = true;
    if work.spoiled || work.open.is_some() || work.whole.is_empty() {
        return Err(NOT_WHOLE.into());
    }
    work.whole.iter().try_for_each(|(path, _)| exec_input_allowed(path, &run.blocked_input_files))
}

/// An order's own files, held to their bounds before any is decoded.
fn inline(files: Vec<ExecInputFile>) -> Result<Vec<(String, Vec<u8>)>, String> {
    let over = || format!("a run's order carries at most {} MiB of files", EXEC_INPUT_INLINE_MOST >> 20);
    if files.len() > EXEC_INPUT_FILES_MOST {
        return Err(format!("a run is given at most {EXEC_INPUT_FILES_MOST} files"));
    }
    // Each file's base64 is rounded up on its own.
    let encoded = files.iter().fold(0usize, |sum, file| sum.saturating_add(file.base64.len()));
    if encoded > EXEC_INPUT_INLINE_MOST.div_ceil(3) * 4 + files.len() * 4 {
        return Err(over());
    }
    let mut taken = ExecInputPaths::default();
    files.iter().try_for_each(|file| taken.insert(&file.path))?;
    let mut total = 0;
    let mut out = Vec::with_capacity(files.len());
    for file in files {
        let bytes = decoded(&file.base64)?;
        total += bytes.len();
        if total > EXEC_INPUT_INLINE_MOST {
            return Err(over());
        }
        out.push((file.path, bytes));
    }
    Ok(out)
}

impl Given {
    /// Puts them in `scratch`, a run's own folder, new and empty. Blocking.
    pub(super) fn put_in(&self, scratch: &Path) -> Result<(), String> {
        match self {
            Given::Nothing => Ok(()),
            Given::Inline(files) => files.iter().try_for_each(|(path, bytes)| place(scratch, path, &mut bytes.as_slice(), bytes.len() as u64)),
            Given::Staged(staged) => moved(&working(&staged.folder.work), scratch),
        }
    }
}

/// Makes the folder staged files are in the run's own, `scratch`, new and
/// empty: moved whole, however large, and copied only where the two lie on
/// different disks. Each file is then looked at where the run will find it:
/// still one, of the size it came as, in folders that are no links.
fn moved(work: &Work, scratch: &Path) -> Result<(), String> {
    // Unix takes an empty folder's place; Windows wants it gone first.
    #[cfg(windows)]
    std::fs::remove_dir(scratch).map_err(|err| format!("the run's folder could not be made ready for its files: {err}"))?;
    match std::fs::rename(&work.files, scratch) {
        Ok(()) => {}
        Err(err) if err.kind() == std::io::ErrorKind::CrossesDevices => {
            private_dir(scratch)?;
            return copied(work, scratch);
        }
        Err(err) => return Err(format!("the files staged for this run could not be put in its folder: {err}")),
    }
    private_dir(scratch)?;
    work.whole.iter().try_for_each(|(path, size)| {
        match std::fs::symlink_metadata(staged_at(scratch, path)?) {
            Ok(meta) if meta.is_file() && meta.len() == *size => Ok(()),
            Ok(meta) if meta.is_file() => Err(format!("{path:?}, staged for this run, is not the size it came as")),
            Ok(_) => Err(format!("{path:?}, staged for this run, is not a file")),
            Err(err) => Err(format!("{path:?}, staged for this run, could not be read: {err}")),
        }
    })
}

/// Where a staged file at `path` lies in `root`, each folder on the way
/// there and none a link.
fn staged_at(root: &Path, path: &str) -> Result<PathBuf, String> {
    let mut at = root.to_path_buf();
    let mut parts = path.split('/').peekable();
    while let Some(part) = parts.next() {
        at.push(part);
        if parts.peek().is_some() && !private_dir_there(&at)? {
            return Err(format!("{path:?}, staged for this run, is no longer there"));
        }
    }
    Ok(at)
}

/// [`moved`] across disks: each file written anew, looked for as it is there.
fn copied(work: &Work, scratch: &Path) -> Result<(), String> {
    work.whole.iter().try_for_each(|(path, size)| {
        let mut options = std::fs::OpenOptions::new();
        options.read(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        let mut file = options.open(staged_at(&work.files, path)?).map_err(|err| format!("{path:?}, staged for this run, could not be read: {err}"))?;
        if !file.metadata().is_ok_and(|meta| meta.is_file()) {
            return Err(format!("{path:?}, staged for this run, is not a file"));
        }
        place(scratch, path, &mut file, *size)
    })
}

/// Writes what `from` gives, `size` bytes, as `path` in `root`.
fn place(root: &Path, path: &str, from: &mut dyn Read, size: u64) -> Result<(), String> {
    let mut file = made(root, path)?;
    let copied = std::io::copy(&mut from.take(size.saturating_add(1)), &mut file).map_err(|err| format!("{path:?} could not be written in the run's folder: {err}"))?;
    if copied != size {
        return Err(format!("{path:?}, staged for this run, is not the size it came as"));
    }
    Ok(())
}

/// A new file at `path` in `root`: the path checked again, each folder on
/// the way made or found one at a time, `0700` and never a link, and the
/// file `0600` (never one that runs), never over one there nor through a
/// link.
fn made(root: &Path, path: &str) -> Result<std::fs::File, String> {
    exec_input_rel_path_check(path)?;
    let mut parts: Vec<&str> = path.split('/').collect();
    let name = parts.pop().unwrap_or_default();
    let mut at = root.to_path_buf();
    for part in parts {
        at.push(part);
        // As Windows opens it, never what it would drop from it.
        #[cfg(windows)]
        pill_platform::sealed_root::check_windows_input(&at).map_err(|err| format!("{path:?} may not be written here: {err}"))?;
        private_dir(&at)?;
    }
    at.push(name);
    #[cfg(windows)]
    pill_platform::sealed_root::check_windows_input(&at).map_err(|err| format!("{path:?} may not be written here: {err}"))?;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    options.open(&at).map_err(|err| format!("{path:?} could not be written: {err}"))
}

/// What is staged under `token` let go of once its time is up, for a hub
/// that never came back for it.
pub(super) fn expire_later(data: &Path, token: &str) {
    let key = (data.to_path_buf(), token.to_owned());
    tokio::spawn(async move {
        loop {
            // Its time starts again with each piece.
            let Some(age) = room().get(&key).map(|kept| kept.touched.elapsed()) else { return };
            if age > INPUT_SPOOL_TTL {
                let (data, token) = key;
                let _ = tokio::task::spawn_blocking(move || release(&data, &token)).await;
                return;
            }
            tokio::time::sleep(INPUT_SPOOL_TTL - age + Duration::from_secs(1)).await;
        }
    });
}

/// Removes everything a crash left in `<data>/integrations/inputs`: run at
/// the node's start, before any could be staged. Never follows a link: one
/// is unlinked, and a folder that is one is left as it is. Never fatal: what
/// cannot be removed is logged and left. Says how many were removed.
pub fn sweep_orphaned_inputs(data: &Path) -> usize {
    let root = data.join(DIR);
    let inputs = root.join(INPUTS);
    if !(private_dir_there(&root).unwrap_or(false) && private_dir_there(&inputs).unwrap_or(false)) {
        return 0;
    }
    room().retain(|(of, _), _| of != data);
    let mut removed = 0;
    for path in std::fs::read_dir(&inputs).into_iter().flatten().flatten().map(|entry| entry.path()) {
        let gone = match std::fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_dir() => std::fs::remove_dir_all(&path),
            Ok(_) => std::fs::remove_file(&path),
            Err(err) => Err(err),
        };
        match gone {
            Ok(()) => removed += 1,
            Err(err) => tracing::warn!("files staged for a run and left behind could not be removed: {err}"),
        }
    }
    removed
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// `token`'s last piece came longer ago than they are kept.
#[cfg(all(test, unix))]
pub(super) fn age(data: &Path, token: &str) {
    let mut room = room();
    let kept = room.get_mut(&(data.to_path_buf(), token.to_owned())).unwrap();
    kept.touched = kept.touched.checked_sub(INPUT_SPOOL_TTL + Duration::from_secs(5)).unwrap();
}

/// What is staged put in `scratch` as it is where that is on another disk.
#[cfg(all(test, unix))]
pub(super) fn copied_in(given: &Given, scratch: &Path) -> Result<(), String> {
    let Given::Staged(staged) = given else { panic!("nothing is staged") };
    copied(&working(&staged.folder.work), scratch)
}

/// `piece` written under `token` as [`stage`] writes it, and nothing let go
/// of where that fails: as a run finds it that comes in between.
#[cfg(all(test, unix))]
pub(super) fn written(data: &Path, token: &str, piece: &Piece<'_>) -> Result<(), String> {
    in_flight(data, token)(piece)
}

/// [`written`], its place under `token` found now and the piece written when
/// this is called: one on its way as a run takes what is staged.
#[cfg(all(test, unix))]
pub(super) fn in_flight(data: &Path, token: &str) -> impl Fn(&Piece<'_>) -> Result<(), String> + use<> {
    let work = room().get(&(data.to_path_buf(), token.to_owned())).unwrap().work.clone();
    move |piece| {
        let bytes = checked(piece)?;
        working(&work).write(piece, &bytes)
    }
}

/// What is staged under `token`, as a run takes it.
#[cfg(all(test, unix))]
pub(super) fn taken(data: &Path, token: &str) -> Given {
    Given::Staged(room_take(data, token).unwrap())
}

/// Whether anything is staged under `token`, by what is counted.
#[cfg(all(test, unix))]
pub(super) fn is_staged(data: &Path, token: &str) -> bool {
    room().contains_key(&(data.to_path_buf(), token.to_owned()))
}

/// The work of what is staged under `token`: held, a piece is being written.
#[cfg(all(test, unix))]
pub(super) fn while_written<T>(data: &Path, token: &str, then: impl FnOnce() -> T) -> T {
    let work = room().get(&(data.to_path_buf(), token.to_owned())).unwrap().work.clone();
    let _written = working(&work);
    then()
}

/// `bytes` more claimed under `token`, with nothing written.
#[cfg(all(test, unix))]
pub(super) fn claimed(data: &Path, token: &str, bytes: u64) {
    room().get_mut(&(data.to_path_buf(), token.to_owned())).unwrap().bytes += bytes;
}
