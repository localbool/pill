//! The archives of folders sandbox jobs were sent lately, kept on the hub's
//! disk so the next job of the same folder is sent only what changed in it
//! (`jobs::fetch_folder`).
//!
//! An archive is found again two ways, each within its own bounds:
//!
//! - by the folder it is of ([`FolderKey`]): the same project, thread,
//!   machine and folder. Its machine wrote down what the folder was then
//!   (`pill-node sandbox-pack`), so it says that nothing changed, or packs
//!   what did, and the hub puts the folder together again ([`apply_delta`]);
//! - by the clean Git tree it is ([`CleanKey`]), for any thread of the same
//!   project: two checkouts of one commit are one archive. A thread's
//!   machine only says which tree its folder is, and whoever writes a folder
//!   writes its Git index too, so none is ever found so before the hub has
//!   reckoned its signature from the archive's own bytes, each file's object
//!   id among them ([`signature_of`]): what one thread is sent for a tree is
//!   that tree, whoever packed it.
//!
//! Nothing here is ever needed: an archive not there, let go of or not whole
//! is packed and read again, whole. They are kept for an hour past their last
//! use, within [`MAX_BYTES`] and [`MAX_ENTRIES`], and none outlives the hub:
//! what a stopped one left is removed as it starts.

use std::collections::HashSet;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use pill_proto::sandbox_jobs::{PACK_DELTA_DELETES, PACK_DELTA_FILES, PACK_DELTA_INFO};
use pill_proto::{NodeId, ThreadId};
use sha2::Digest;

/// The folder they are kept in, in the one archives on their way are.
pub(crate) const DIR: &str = "folder-cache";
/// The most bytes and archives kept, those used longest ago let go first.
pub(crate) const MAX_BYTES: u64 = 1024 * 1024 * 1024;
pub(crate) const MAX_ENTRIES: usize = 32;
/// How long one is kept past its last use.
pub(crate) const TTL: Duration = Duration::from_secs(60 * 60);
/// How often those past it are looked for, were none asked for meanwhile.
pub(crate) const EXPIRE_EVERY: Duration = Duration::from_secs(5 * 60);
/// The most bytes a folder put together may unpack to.
const UNPACKED_MOST: u64 = 16 * 1024 * 1024 * 1024;
/// The most bytes of the names a delta says are gone.
const DELETES_MOST: u64 = 64 * 1024 * 1024;
/// How hard an archive put together is compressed, as its machine does.
const LEVEL: flate2::Compression = flate2::Compression::new(2);

/// Whose folder an archive is of, and where.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct FolderKey {
    /// The project of its thread, or the thread itself outside every one.
    pub group: String,
    pub thread: ThreadId,
    pub node: NodeId,
    /// As the job named it; none: the thread's own.
    pub folder: Option<String>,
}

/// Which clean Git tree an archive is, and for which project.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CleanKey {
    pub group: String,
    pub tree: String,
    pub signature: String,
}

/// An archive kept. Its file is there as long as anything holds it, let go of
/// by the cache or not, and removed with the last that does.
#[derive(Debug)]
pub(crate) struct CachedArchive {
    path: PathBuf,
    size: u64,
    /// What its machine wrote the folder down under; none where it did not.
    sync_id: Option<String>,
    /// Its tree's fingerprint (`job_receipts::tree_fingerprint`), once read.
    pub fingerprint: OnceLock<String>,
}

impl CachedArchive {
    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn sync_id(&self) -> Option<&str> {
        self.sync_id.as_deref()
    }

    /// Puts it at `to`, in place of what is there.
    pub fn link_to(&self, to: &Path) -> io::Result<()> {
        if std::fs::metadata(&self.path)?.len() != self.size {
            return Err(io::Error::other("it is not whole any more"));
        }
        link_or_copy(&self.path, to, |from, to| std::fs::hard_link(from, to))
    }
}

impl Drop for CachedArchive {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

/// `from` under another name, or, where the disk does not do that (another
/// one, or too many names), a copy: never part of one.
fn link_or_copy(from: &Path, to: &Path, link: impl Fn(&Path, &Path) -> io::Result<()>) -> io::Result<()> {
    if let Some(dir) = to.parent() {
        std::fs::create_dir_all(dir)?;
    }
    match std::fs::remove_file(to) {
        Err(err) if err.kind() != io::ErrorKind::NotFound => return Err(err),
        _ => {}
    }
    if link(from, to).is_ok() {
        return Ok(());
    }
    std::fs::copy(from, to).map(|_| ()).inspect_err(|_| {
        let _ = std::fs::remove_file(to);
    })
}

/// What the cache holds an archive by.
struct Entry {
    archive: Arc<CachedArchive>,
    used: Instant,
    folder: Option<FolderKey>,
    clean: Option<CleanKey>,
}

/// The archives kept ([the module](self)).
pub(crate) struct FolderCache {
    dir: PathBuf,
    max_bytes: u64,
    max_entries: usize,
    ttl: Duration,
    /// The last used last.
    entries: Mutex<Vec<Entry>>,
    /// One is reckoned at a time ([`FolderCache::check_clean`]).
    checking: Mutex<()>,
}

impl FolderCache {
    /// Touches nothing on the disk ([`FolderCache::clear_left`]).
    pub fn new(dir: PathBuf) -> Arc<FolderCache> {
        FolderCache::with_limits(dir, MAX_BYTES, MAX_ENTRIES, TTL)
    }

    fn with_limits(dir: PathBuf, max_bytes: u64, max_entries: usize, ttl: Duration) -> Arc<FolderCache> {
        Arc::new(FolderCache { dir, max_bytes, max_entries, ttl, entries: Mutex::default(), checking: Mutex::default() })
    }

    /// Removes what a stopped hub left, before anything is kept.
    pub fn clear_left(&self) {
        match std::fs::remove_dir_all(&self.dir) {
            Err(err) if err.kind() != io::ErrorKind::NotFound => eprintln!("pill-hub: the folders kept for sandbox jobs could not be removed: {err}"),
            _ => {}
        }
    }

    fn entries(&self) -> MutexGuard<'_, Vec<Entry>> {
        self.entries.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Keeps the archive at `from`, which nothing writes to again, beside it.
    /// It is found by nothing yet, and gone with what this gives.
    pub fn add(&self, from: &Path, sync_id: Option<String>) -> io::Result<Arc<CachedArchive>> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let mut make = std::fs::DirBuilder::new();
        make.recursive(true);
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut make, 0o700);
        make.create(&self.dir)?;
        // Never a name an earlier hub's was: what still held one removes it.
        let since = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
        let path = self.dir.join(format!("{since:x}-{}-{}.tgz", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        link_or_copy(from, &path, |from, to| std::fs::hard_link(from, to))?;
        let mut archive = CachedArchive { path, size: 0, sync_id, fingerprint: OnceLock::new() };
        archive.size = std::fs::metadata(&archive.path)?.len();
        Ok(Arc::new(archive))
    }

    /// `archive` is found by its folder from now on, in place of any other.
    pub fn keep_folder(&self, archive: &Arc<CachedArchive>, key: FolderKey) {
        self.keep(archive, Some(key), None, Instant::now());
    }

    fn keep(&self, archive: &Arc<CachedArchive>, folder: Option<FolderKey>, clean: Option<CleanKey>, now: Instant) {
        let mut entries = self.entries();
        let mut kept = match entries.iter().position(|entry| Arc::ptr_eq(&entry.archive, archive)) {
            Some(at) => entries.remove(at),
            None => Entry { archive: archive.clone(), used: now, folder: None, clean: None },
        };
        for entry in entries.iter_mut() {
            entry.folder.take_if(|had| Some(&*had) == folder.as_ref());
            entry.clean.take_if(|had| Some(&*had) == clean.as_ref());
        }
        kept.folder = folder.or(kept.folder);
        kept.clean = clean.or(kept.clean);
        kept.used = now;
        entries.push(kept);
        self.let_go(&mut entries, now);
    }

    /// Lets go of those nothing finds any more, past their time, and, the
    /// longest unused first, past the most kept.
    fn let_go(&self, entries: &mut Vec<Entry>, now: Instant) {
        entries.retain(|entry| (entry.folder.is_some() || entry.clean.is_some()) && now.saturating_duration_since(entry.used) < self.ttl);
        let mut bytes: u64 = entries.iter().map(|entry| entry.archive.size).sum();
        let mut past = 0;
        while entries.len() - past > self.max_entries || bytes > self.max_bytes {
            bytes -= entries[past].archive.size;
            past += 1;
        }
        entries.drain(..past);
    }

    /// Lets go of those past their time.
    pub fn expire(&self) {
        self.let_go(&mut self.entries(), Instant::now());
    }

    /// The last archive of a folder, held from now on: whatever the cache
    /// lets go of meanwhile, its file stays until this is dropped.
    pub fn folder(&self, key: &FolderKey) -> Option<Arc<CachedArchive>> {
        self.folder_at(key, Instant::now())
    }

    fn folder_at(&self, key: &FolderKey, now: Instant) -> Option<Arc<CachedArchive>> {
        let mut entries = self.entries();
        self.let_go(&mut entries, now);
        let at = entries.iter().position(|entry| entry.folder.as_ref() == Some(key))?;
        Some(used(&mut entries, at, now))
    }

    /// The clean trees kept for a project, by their signatures, the last used
    /// first, each held from now on as [`FolderCache::folder`] says.
    pub fn clean_trees(&self, group: &str) -> Vec<(CleanKey, Arc<CachedArchive>)> {
        let mut entries = self.entries();
        self.let_go(&mut entries, Instant::now());
        entries.iter().rev().filter_map(|entry| Some((entry.clean.clone().filter(|key| key.group == group)?, entry.archive.clone()))).collect()
    }

    /// `archive` was used now.
    pub fn touch(&self, archive: &Arc<CachedArchive>) {
        let mut entries = self.entries();
        if let Some(at) = entries.iter().position(|entry| Arc::ptr_eq(&entry.archive, archive)) {
            used(&mut entries, at, Instant::now());
        }
    }

    /// A folder's archive is found no more: it was no use.
    pub fn forget(&self, archive: &Arc<CachedArchive>) {
        self.entries().retain(|entry| !Arc::ptr_eq(&entry.archive, archive));
    }

    /// Finds `archive` by `key` from now on if it is that very tree, reckoned
    /// from its bytes. One found so already is not read again. Blocks.
    pub fn check_clean(&self, archive: &Arc<CachedArchive>, key: CleanKey) {
        let _one = self.checking.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if self.entries().iter().any(|entry| entry.clean.as_ref() == Some(&key)) {
            return;
        }
        // One that is not (line endings, a filter, an index that lies) is
        // still its own thread's folder, and no more.
        if signature_of(archive.path(), &key.tree).is_ok_and(|signature| signature == key.signature) {
            self.keep(archive, None, Some(key), Instant::now());
        }
    }
}

/// The archive at `at`, used `now`: the last to be let go.
fn used(entries: &mut Vec<Entry>, at: usize, now: Instant) -> Arc<CachedArchive> {
    let mut entry = entries.remove(at);
    entry.used = now;
    let archive = entry.archive.clone();
    entries.push(entry);
    archive
}

type Unzipped = tar::Archive<flate2::read::GzDecoder<io::BufReader<std::fs::File>>>;

fn open(archive: &Path) -> Result<Unzipped, String> {
    let file = std::fs::File::open(archive).map_err(|err| format!("an archive could not be opened: {err}"))?;
    Ok(tar::Archive::new(flate2::read::GzDecoder::new(io::BufReader::new(file))))
}

/// Reads what is left of an archive past its last entry: the sum its gzip ends
/// with is checked only there.
fn read_out(archive: Unzipped) -> Result<(), String> {
    io::copy(&mut archive.into_inner(), &mut io::sink()).map(|_| ()).map_err(unread)
}

fn unread(err: io::Error) -> String {
    format!("an archive could not be read: {err}")
}

/// Whether `name` is a file's below the folder it is in, and no other way of
/// naming it.
fn is_plain_name(name: &[u8]) -> bool {
    !name.contains(&0) && name.split(|b| *b == b'/').all(|part| !part.is_empty() && part != b"." && part != b"..")
}

/// Puts a folder together at `to`: every file and link of the archive at
/// `base` but those the delta at `delta` says are gone or holds itself, then
/// those it holds, each with its name, mode, time and target as they are. Of
/// one that is not a delta of `base_id`, holds anything but files and links
/// below the folder, or says a file is gone that was not there, nothing is
/// put at `to`; nor of one past `most` bytes.
pub(crate) fn apply_delta(base: &Path, base_id: &str, delta: &Path, to: &Path, most: u64) -> Result<(), String> {
    let (mut gone, held) = delta_names(delta, base_id)?;
    let mut part = to.as_os_str().to_owned();
    part.push(".part");
    let part = PathBuf::from(part);
    let made = (|| {
        let file = std::fs::File::create(&part).map_err(unwritten)?;
        let mut out = tar::Builder::new(flate2::write::GzEncoder::new(io::BufWriter::new(Capped { out: file, left: most }), LEVEL));
        let mut left = UNPACKED_MOST;
        let mut from = open(base)?;
        for entry in from.entries().map_err(unread)? {
            let mut entry = entry.map_err(unread)?;
            let name = entry.path_bytes().into_owned();
            let name = name.strip_prefix(b"./").unwrap_or(&name);
            if !gone.remove(name) && !held.contains(name) {
                copy(&mut out, &mut entry, name, &mut left)?;
            }
        }
        read_out(from)?;
        if !gone.is_empty() {
            return Err("it says files are gone that were not there".to_owned());
        }
        let mut from = open(delta)?;
        for entry in from.entries().map_err(unread)? {
            let mut entry = entry.map_err(unread)?;
            let name = entry.path_bytes().into_owned();
            if let Some(name) = name.strip_prefix(PACK_DELTA_FILES.as_bytes()) {
                copy(&mut out, &mut entry, name, &mut left)?;
            }
        }
        out.into_inner().and_then(|out| out.finish()).and_then(|out| out.into_inner().map_err(io::IntoInnerError::into_error)).map_err(unwritten)?;
        std::fs::rename(&part, to).map_err(unwritten)
    })();
    if made.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    made
}

fn unwritten(err: io::Error) -> String {
    format!("the folder could not be put together: {err}")
}

/// The names in a delta, each as its bytes are.
type Names = HashSet<Vec<u8>>;

/// The names a delta of `base_id` says are gone, and those it holds, all of it
/// read and found to be one.
fn delta_names(delta: &Path, base_id: &str) -> Result<(Names, Names), String> {
    let mut archive = open(delta)?;
    let mut entries = archive.entries().map_err(unread)?;
    let mut note = |name: &str, most: u64| -> Result<Vec<u8>, String> {
        let mut entry = entries.next().ok_or("it does not say what it is")?.map_err(unread)?;
        if *entry.path_bytes() != *name.as_bytes() || entry.header().entry_type() != tar::EntryType::Regular || entry.size() > most {
            return Err("it does not say what it is".into());
        }
        let mut text = Vec::new();
        entry.read_to_end(&mut text).map_err(unread)?;
        Ok(text)
    };
    if note(PACK_DELTA_INFO, 4096)? != format!("v=1\nbase={base_id}\n").as_bytes() {
        return Err("it is of another pack".into());
    }
    let deletes = note(PACK_DELTA_DELETES, DELETES_MOST)?;
    let mut gone = Names::new();
    if let Some(names) = deletes.strip_suffix(b"\0") {
        gone.extend(names.split(|b| *b == 0).map(<[u8]>::to_vec));
    } else if !deletes.is_empty() {
        return Err("its names are cut short".into());
    }
    let mut held = Names::new();
    for entry in entries {
        let entry = entry.map_err(unread)?;
        let name = entry.path_bytes();
        let name = name.strip_prefix(PACK_DELTA_FILES.as_bytes()).ok_or("it holds what is no file of the folder")?;
        if !matches!(entry.header().entry_type(), tar::EntryType::Regular | tar::EntryType::Symlink) || !is_plain_name(name) || !held.insert(name.to_vec()) {
            return Err("it holds what is no file of the folder".into());
        }
    }
    if !gone.iter().all(|name| is_plain_name(name)) || !gone.is_disjoint(&held) {
        return Err("it names what is no file of the folder".into());
    }
    read_out(archive)?;
    Ok((gone, held))
}

/// Writes `entry` under `name`, as its machine would have.
fn copy<W: Write>(out: &mut tar::Builder<W>, entry: &mut tar::Entry<'_, impl Read>, name: &[u8], left: &mut u64) -> Result<(), String> {
    use tar::EntryType;
    let from = entry.header();
    let kind = from.entry_type();
    let mut header = tar::Header::new_gnu();
    header.set_entry_type(kind);
    header.set_mode(from.mode().map_err(unread)?);
    header.set_mtime(from.mtime().map_err(unread)?);
    header.set_uid(0);
    header.set_gid(0);
    let size = entry.size();
    header.set_size(size);
    *left = left.checked_sub(size).ok_or("the folder is too large to put together")?;
    match kind {
        EntryType::Regular => {}
        EntryType::Symlink => {
            let target = entry.link_name_bytes().ok_or("a link leads nowhere")?.into_owned();
            header.as_old_mut().linkname = field(out, EntryType::GNULongLink, &target).map_err(unwritten)?;
        }
        _ => return Err("an archive holds what is no file or link".into()),
    }
    header.as_old_mut().name = field(out, EntryType::GNULongName, name).map_err(unwritten)?;
    header.set_cksum();
    let mut data = Counted { from: entry, read: 0 };
    out.append(&header, &mut data).map_err(unwritten)?;
    if data.read != size {
        return Err("an archive is cut short".into());
    }
    Ok(())
}

/// What a header's field of 100 bytes holds of `text`: all of it, or, `text`
/// written whole in a `long` entry before it, a stand-in no reader uses (as
/// `pill-node` writes them).
fn field<W: Write>(out: &mut tar::Builder<W>, long: tar::EntryType, text: &[u8]) -> io::Result<[u8; 100]> {
    let mut field = [0; 100];
    if let Some(whole) = field.get_mut(..text.len()) {
        whole.copy_from_slice(text);
        return Ok(field);
    }
    let mut header = tar::Header::new_gnu();
    header.set_entry_type(long);
    header.set_mode(0o644);
    header.set_uid(0);
    header.set_gid(0);
    header.set_mtime(0);
    header.set_size(text.len() as u64 + 1);
    const LONG: &[u8] = b"././@LongLink";
    header.as_old_mut().name[..LONG.len()].copy_from_slice(LONG);
    header.set_cksum();
    out.append(&header, text.chain(&b"\0"[..]))?;
    const STAND_IN: &[u8] = b"pill-long-name";
    field[..STAND_IN.len()].copy_from_slice(STAND_IN);
    Ok(field)
}

/// How many bytes were read of it.
struct Counted<R> {
    from: R,
    read: u64,
}

impl<R: Read> Read for Counted<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.from.read(buf)?;
        self.read += n as u64;
        Ok(n)
    }
}

/// A file that takes `left` bytes more and then none.
struct Capped {
    out: std::fs::File,
    left: u64,
}

impl Write for Capped {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.left = self.left.checked_sub(buf.len() as u64).ok_or_else(|| io::Error::other("it is past the most a sandbox is sent"))?;
        self.out.write_all(buf)?;
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.out.flush()
    }
}

/// What a pack of the clean Git tree `tree` would sign this archive as, were
/// it that tree's files (`pill_proto::sandbox_jobs::PACK_CLEAN_TREE`): the
/// SHA-256 of the tree's id and a line for each file, sorted by name, of its
/// name, permissions, size (a link's: `l`, and its target's length) and the
/// id Git gives an object of its bytes. Reckoned from the archive alone.
pub(crate) fn signature_of(archive: &Path, tree: &str) -> Result<String, String> {
    use tar::EntryType;
    let sha256 = tree.len() == 64;
    let mut archive = open(archive)?;
    let mut lines: Vec<(Vec<u8>, String)> = Vec::new();
    for entry in archive.entries().map_err(unread)? {
        let mut entry = entry.map_err(unread)?;
        let name = entry.path_bytes().into_owned();
        let name = name.strip_prefix(b"./").unwrap_or(&name).to_vec();
        let (mode, size, object) = match entry.header().entry_type() {
            EntryType::Regular => {
                let (mode, size) = (entry.header().mode().map_err(unread)?, entry.size());
                (permissions(mode), size, object_id(sha256, size, &mut entry).map_err(unread)?)
            }
            EntryType::Symlink => {
                let target = entry.link_name_bytes().ok_or("a link leads nowhere")?.into_owned();
                ("l".to_owned(), target.len() as u64, object_id(sha256, target.len() as u64, &mut &target[..]).map_err(unread)?)
            }
            _ => return Err("an archive holds what is no file or link".into()),
        };
        lines.push((name, format!("\x01{mode}\x01{size}\x01{object}\n")));
    }
    read_out(archive)?;
    lines.sort();
    let mut sum = sha2::Sha256::new();
    sum.update(format!("tree {tree}\n"));
    for (name, rest) in &lines {
        sum.update(name);
        sum.update(rest);
    }
    Ok(crate::keys::hex(&sum.finalize()))
}

/// The id Git gives `size` bytes of `from` as a file's: the SHA-1 (the SHA-256,
/// in a repository of those) of `blob <size>`, a NUL and the bytes.
fn object_id(sha256: bool, size: u64, from: &mut impl Read) -> io::Result<String> {
    fn of<D: Digest>(size: u64, from: &mut impl Read) -> io::Result<String> {
        let mut sum = D::new();
        sum.update(format!("blob {size}\0"));
        let mut buf = vec![0; 64 * 1024];
        loop {
            match from.read(&mut buf)? {
                0 => return Ok(crate::keys::hex(&sum.finalize())),
                n => sum.update(&buf[..n]),
            }
        }
    }
    if sha256 { of::<sha2::Sha256>(size, from) } else { of::<sha1::Sha1>(size, from) }
}

/// A file's permissions as `ls -l` shows them.
fn permissions(mode: u32) -> String {
    let mut said = String::from("-");
    for (shift, special, letter) in [(6, 0o4000, 's'), (3, 0o2000, 's'), (0, 0o1000, 't')] {
        let bits = mode >> shift;
        said.push(if bits & 4 != 0 { 'r' } else { '-' });
        said.push(if bits & 2 != 0 { 'w' } else { '-' });
        said.push(match (mode & special != 0, bits & 1 != 0) {
            (false, false) => '-',
            (false, true) => 'x',
            (true, true) => letter,
            (true, false) => letter.to_ascii_uppercase(),
        });
    }
    said
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::job_receipts::tree_fingerprint;
    use pill_proto::IdGen;

    struct Dir(PathBuf);

    impl Dir {
        fn new(name: &str) -> Dir {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let dir = std::env::temp_dir().join(format!("pill-folder-cache-{name}-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Dir(dir)
        }

        /// A file of `len` bytes to keep.
        fn sized(&self, name: &str, len: usize) -> PathBuf {
            let at = self.0.join(name);
            // Another file, never one kept before written over.
            let _ = std::fs::remove_file(&at);
            std::fs::write(&at, vec![b'x'; len]).unwrap();
            at
        }
    }

    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// A file (its mode and bytes) or a link (its target).
    #[derive(Clone)]
    enum Is {
        File(u32, Vec<u8>),
        Link(Vec<u8>),
        Dir,
    }

    fn text(of: &str) -> Is {
        Is::File(0o644, of.into())
    }

    /// An archive of `files` at `at`, as `pill-node` writes one, each name
    /// after `under`; `notes` first, as they are.
    fn archive(at: &Path, notes: &[(&str, &[u8])], under: &str, files: &[(&[u8], Is)]) {
        let file = std::fs::File::create(at).unwrap();
        let mut out = tar::Builder::new(flate2::write::GzEncoder::new(file, LEVEL));
        let notes = notes.iter().map(|(name, bytes)| (name.as_bytes().to_vec(), Is::File(0o600, bytes.to_vec())));
        for (n, (name, is)) in notes.chain(files.iter().map(|(name, is)| ([under.as_bytes(), name].concat(), is.clone()))).enumerate() {
            let mut header = tar::Header::new_gnu();
            header.set_uid(0);
            header.set_gid(0);
            header.set_mtime(1_000 + n as u64);
            header.set_size(0);
            let data = match is {
                Is::File(mode, bytes) => {
                    header.set_mode(mode);
                    header.set_size(bytes.len() as u64);
                    bytes
                }
                Is::Link(target) => {
                    header.set_mode(0o777);
                    header.set_entry_type(tar::EntryType::Symlink);
                    header.as_old_mut().linkname = field(&mut out, tar::EntryType::GNULongLink, &target).unwrap();
                    Vec::new()
                }
                Is::Dir => {
                    header.set_mode(0o755);
                    header.set_entry_type(tar::EntryType::Directory);
                    Vec::new()
                }
            };
            header.as_old_mut().name = field(&mut out, tar::EntryType::GNULongName, &name).unwrap();
            header.set_cksum();
            out.append(&header, &data[..]).unwrap();
        }
        out.into_inner().unwrap().finish().unwrap();
    }

    const INFO: &[u8] = b"v=1\nbase=p1\n";

    /// What was sent before put together with what changed since is what a
    /// whole pack of the folder would be now: the same tree to a receipt.
    #[test]
    fn a_folder_put_together_is_the_folder_packed_whole() {
        let dir = Dir::new("parity");
        let at = |name: &str| dir.0.join(name);
        let (long, far) = ([b"d/".repeat(70), b"f".repeat(130)].concat(), b"/nowhere/".repeat(20));
        let raw = [&b"\xff\xfe"[..], &b"n".repeat(120)].concat();
        let same: Vec<(&[u8], Is)> = vec![(b"src/lib.rs", text("pub fn a() {}")), (b"run.sh", Is::File(0o755, b"#!/bin/sh".to_vec())), (&long, text("deep")), (b"far", Is::Link(far.clone())), (&raw, text("raw")), (b"empty", text(""))];
        let old: Vec<(&[u8], Is)> = vec![(b"edited", text("old")), (b"mode", text("m")), (b"led", Is::Link(b"run.sh".to_vec())), (b"gone", text("gone")), (b"sub/gone", text("x")), (b"turned", text("a file")), (b"dir/inner", text("i"))];
        let then = [same.clone(), old].concat();
        let new: Vec<(&[u8], Is)> = vec![(b"edited", text("new and longer")), (b"mode", Is::File(0o755, b"m".to_vec())), (b"led", Is::Link(far.clone())), (b"turned", Is::Link(b"edited".to_vec())), (b"dir", text("was a folder")), (b"added", text("added"))];
        let now = [same, new.clone()].concat();
        archive(&at("then.tgz"), &[], "", &then);
        archive(&at("now.tgz"), &[], "", &now);
        archive(&at("delta.tgz"), &[(PACK_DELTA_INFO, INFO), (PACK_DELTA_DELETES, b"dir/inner\0gone\0sub/gone\0")], PACK_DELTA_FILES, &new);
        apply_delta(&at("then.tgz"), "p1", &at("delta.tgz"), &at("made.tgz"), 1 << 20).unwrap();
        assert_eq!(tree_fingerprint(&at("made.tgz")).unwrap(), tree_fingerprint(&at("now.tgz")).unwrap());
        assert_ne!(tree_fingerprint(&at("made.tgz")).unwrap(), tree_fingerprint(&at("then.tgz")).unwrap());
        assert!(!at("made.tgz.part").exists());

        // Its times too, those of each archive its files came from.
        let times = |name: &str| {
            let mut archive = open(&at(name)).unwrap();
            archive.entries().unwrap().map(|entry| entry.unwrap()).map(|entry| (entry.path_bytes().into_owned(), entry.header().mtime().unwrap())).collect::<std::collections::HashMap<_, _>>()
        };
        let (made, had, sent) = (times("made.tgz"), times("then.tgz"), times("delta.tgz"));
        assert_eq!(made[&b"src/lib.rs"[..]], had[&b"src/lib.rs"[..]]);
        assert_eq!(made[&b"edited"[..]], sent[&b"f/edited"[..]]);

        // Any `tar` reads it, and it is a base as any other.
        assert!(std::process::Command::new("tar").arg("-tzf").arg(at("made.tgz")).output().unwrap().status.success());
        archive(&at("none.tgz"), &[(PACK_DELTA_INFO, INFO), (PACK_DELTA_DELETES, b"")], PACK_DELTA_FILES, &[]);
        apply_delta(&at("made.tgz"), "p1", &at("none.tgz"), &at("again.tgz"), 1 << 20).unwrap();
        assert_eq!(tree_fingerprint(&at("again.tgz")).unwrap(), tree_fingerprint(&at("now.tgz")).unwrap());
    }

    /// What is not a delta of that very pack, whole, naming files below the
    /// folder alone, puts nothing together.
    #[test]
    fn what_is_no_delta_of_the_folder_is_refused_whole() {
        let dir = Dir::new("refused");
        let at = |name: &str| dir.0.join(name);
        archive(&at("then.tgz"), &[], "", &[(b"a", text("a")), (b"b", text("b"))]);
        let refused = |why: &str| {
            for left in ["to.tgz", "to.tgz.part"] {
                assert!(!at(left).exists(), "{why}: {left}");
            }
        };
        let tried = |notes: &[(&str, &[u8])], under: &str, files: &[(&[u8], Is)]| {
            archive(&at("delta.tgz"), notes, under, files);
            let got = apply_delta(&at("then.tgz"), "p1", &at("delta.tgz"), &at("to.tgz"), 1 << 20);
            refused("refused");
            got.unwrap_err()
        };
        let none: (&str, &[u8]) = (PACK_DELTA_DELETES, b"");
        let info = (PACK_DELTA_INFO, INFO);
        assert_eq!(tried(&[(PACK_DELTA_INFO, b"v=1\nbase=p2\n"), none], "f/", &[]), "it is of another pack");
        assert_eq!(tried(&[(PACK_DELTA_INFO, b"v=2\nbase=p1\n"), none], "f/", &[]), "it is of another pack");
        for notes in [&[][..], &[info][..], &[none, info][..], &[info, ("m/other", b"")][..]] {
            assert_eq!(tried(notes, "f/", &[(b"a", text("n"))]), "it does not say what it is");
        }
        for bad in [&b"../a"[..], b"/a", b"a/../../b", b"./a", b"a//b", b"a/", b""] {
            assert_eq!(tried(&[info, none], "f/", &[(bad, text("n"))]), "it holds what is no file of the folder", "{bad:?}");
            assert!(tried(&[info, (PACK_DELTA_DELETES, &[bad, b"\0"].concat())], "f/", &[]).starts_with("it "), "{bad:?}");
        }
        assert_eq!(tried(&[info, none], "", &[(b"a", text("n"))]), "it holds what is no file of the folder");
        assert_eq!(tried(&[info, none, ("m/more", b"")], "f/", &[]), "it holds what is no file of the folder");
        assert_eq!(tried(&[info, none], "f/", &[(b"d", Is::Dir)]), "it holds what is no file of the folder");
        assert_eq!(tried(&[info, none], "f/", &[(b"a", text("1")), (b"a", text("2"))]), "it holds what is no file of the folder");
        assert_eq!(tried(&[info, (PACK_DELTA_DELETES, b"a\0")], "f/", &[(b"a", text("1"))]), "it names what is no file of the folder");
        assert_eq!(tried(&[info, (PACK_DELTA_DELETES, b"a\0b")], "f/", &[]), "its names are cut short");
        assert_eq!(tried(&[info, (PACK_DELTA_DELETES, b"c\0")], "f/", &[]), "it says files are gone that were not there");

        // Nor one cut short anywhere, nor on a base that is.
        archive(&at("good.tgz"), &[info, (PACK_DELTA_DELETES, b"b\0")], "f/", &[(b"n", text("new"))]);
        let (good, then) = (std::fs::read(at("good.tgz")).unwrap(), std::fs::read(at("then.tgz")).unwrap());
        for (whole, which) in [(&good, "delta"), (&then, "then")] {
            for len in [0, 5, whole.len() / 2, whole.len() - 8, whole.len() - 1] {
                std::fs::write(at("delta.tgz"), &good).unwrap();
                std::fs::write(at("base.tgz"), &then).unwrap();
                std::fs::write(if which == "delta" { at("delta.tgz") } else { at("base.tgz") }, &whole[..len]).unwrap();
                assert!(apply_delta(&at("base.tgz"), "p1", &at("delta.tgz"), &at("to.tgz"), 1 << 20).is_err(), "{which} at {len}");
                refused(which);
            }
        }
        // Nor one past the most a sandbox is sent, to the byte.
        apply_delta(&at("then.tgz"), "p1", &at("good.tgz"), &at("to.tgz"), 1 << 20).unwrap();
        let size = std::fs::metadata(at("to.tgz")).unwrap().len();
        apply_delta(&at("then.tgz"), "p1", &at("good.tgz"), &at("to.tgz"), size).unwrap();
        std::fs::remove_file(at("to.tgz")).unwrap();
        let err = apply_delta(&at("then.tgz"), "p1", &at("good.tgz"), &at("to.tgz"), size - 1).unwrap_err();
        assert!(err.contains("past the most a sandbox is sent"), "{err}");
        refused("too large");
    }

    fn key(group: &str) -> FolderKey {
        FolderKey { group: group.into(), thread: ThreadId::parse("thr_01JD0000000000000000000001").unwrap(), node: NodeId::parse("nod_01JD0000000000000000000001").unwrap(), folder: None }
    }

    fn files_in(dir: &Path) -> usize {
        std::fs::read_dir(dir).map_or(0, |entries| entries.count())
    }

    /// A folder's archive is found by its project, thread, machine and folder
    /// together, and by none of them alone; a clean tree by its project.
    #[test]
    fn an_archive_is_found_by_its_own_folder_alone() {
        let dir = Dir::new("keys");
        let cache = FolderCache::new(dir.0.join("kept"));
        let one = cache.add(&dir.sized("a", 3), Some("p1".into())).unwrap();
        cache.keep_folder(&one, key("prj_a"));
        assert!(Arc::ptr_eq(&cache.folder(&key("prj_a")).unwrap(), &one));
        let others = [key("prj_b"), FolderKey { thread: IdGen::new().id(5), ..key("prj_a") }, FolderKey { node: IdGen::new().id(5), ..key("prj_a") }, FolderKey { folder: Some("/w".into()), ..key("prj_a") }];
        for other in &others {
            assert!(cache.folder(other).is_none(), "{other:?}");
        }
        assert!(cache.clean_trees("prj_a").is_empty());

        let clean = CleanKey { group: "prj_a".into(), tree: "t".into(), signature: "s".into() };
        cache.keep(&one, None, Some(clean.clone()), Instant::now());
        assert_eq!(cache.clean_trees("prj_a").iter().map(|(key, _)| key.clone()).collect::<Vec<_>>(), [clean]);
        assert!(cache.clean_trees("prj_b").is_empty());
        assert!(cache.folder(&key("prj_a")).is_some(), "found both ways");

        // The next of the folder takes its place there, and leaves the tree.
        let two = cache.add(&dir.sized("b", 4), Some("p2".into())).unwrap();
        cache.keep_folder(&two, key("prj_a"));
        assert_eq!(cache.folder(&key("prj_a")).unwrap().sync_id(), Some("p2"));
        assert_eq!(cache.clean_trees("prj_a").len(), 1);
        cache.forget(&two);
        assert!(cache.folder(&key("prj_a")).is_none());
        drop((one, two));
        assert_eq!(files_in(&dir.0.join("kept")), 1, "what nothing finds or holds is removed");
        // One added and never found by anything goes with its holder.
        drop(cache.add(&dir.sized("c", 1), None).unwrap());
        assert_eq!(files_in(&dir.0.join("kept")), 1);
    }

    /// The longest unused goes first, past the most kept or its time; one that
    /// is held keeps its file until it is let go of.
    #[test]
    fn the_longest_unused_goes_first_and_what_is_held_stays() {
        let dir = Dir::new("limits");
        let kept = dir.0.join("kept");
        let folder = |n: usize| FolderKey { folder: Some(format!("/{n}")), ..key("prj_a") };
        let ttl = Duration::from_secs(60);
        let cache = FolderCache::with_limits(kept.clone(), 100, 3, ttl);
        let start = Instant::now();
        let add = |n: usize, len: usize, at: Instant| {
            let archive = cache.add(&dir.sized("from", len), Some(format!("p{n}"))).unwrap();
            cache.keep(&archive, Some(folder(n)), None, at);
        };
        let found = |at: Instant| (0..6).filter(|n| cache.folder_at(&folder(*n), at).is_some()).collect::<Vec<_>>();
        for n in 0..3 {
            add(n, 10, start);
        }
        // The first used again: the second is the oldest now, and held.
        let first = cache.folder(&folder(0)).unwrap();
        let held = cache.entries().iter().find(|entry| entry.folder == Some(folder(1))).unwrap().archive.clone();
        add(3, 10, start);
        assert_eq!(found(start), [0, 2, 3], "past the most of them");
        assert!(held.path().is_file(), "held");
        held.link_to(&dir.0.join("to")).unwrap();
        assert_eq!(std::fs::metadata(dir.0.join("to")).unwrap().len(), 10);
        let was = held.path().to_owned();
        drop(held);
        assert!(!was.exists() && dir.0.join("to").is_file(), "gone with the last that held it, but not where it was put");
        // Past the most bytes: as many as it takes, the last used last.
        add(4, 85, start);
        assert_eq!(found(start), [3, 4]);
        add(5, 101, start);
        assert_eq!(found(start), Vec::<usize>::new(), "one past them alone is not kept either");
        // Past its time since it was last used.
        add(1, 1, start);
        add(2, 1, start);
        assert!(cache.folder_at(&folder(1), start + ttl / 2).is_some());
        assert_eq!(found(start + ttl), [1]);
        drop(first);
        assert_eq!(files_in(&kept), 1);
        cache.entries()[0].used = start.checked_sub(ttl * 2).unwrap_or(start);
        if start.checked_sub(ttl * 2).is_some() {
            cache.expire();
            assert_eq!(files_in(&kept), 0);
        }
    }

    /// What a stopped hub left is removed, and nothing beside it; a file that
    /// is not what was kept is never handed out.
    #[test]
    fn what_was_left_is_removed_and_what_changed_is_not_given() {
        let dir = Dir::new("left");
        let kept = dir.0.join("kept");
        std::fs::create_dir_all(kept.join("sub")).unwrap();
        std::fs::write(kept.join("old.tgz"), "old").unwrap();
        std::fs::write(dir.0.join("job.tgz"), "a job's").unwrap();
        let cache = FolderCache::new(kept.clone());
        cache.clear_left();
        assert!(!kept.exists() && dir.0.join("job.tgz").is_file());
        cache.clear_left();
        let one = cache.add(&dir.sized("a", 3), None).unwrap();
        #[cfg(unix)]
        assert_eq!(std::os::unix::fs::PermissionsExt::mode(&std::fs::metadata(&kept).unwrap().permissions()) & 0o777, 0o700);
        std::fs::write(dir.0.join("to"), "in its way, and longer").unwrap();
        one.link_to(&dir.0.join("to")).unwrap();
        assert_eq!(std::fs::read(dir.0.join("to")).unwrap(), b"xxx");
        std::fs::write(one.path(), "cut").unwrap();
        std::fs::write(one.path(), "no").unwrap();
        assert!(one.link_to(&dir.0.join("other")).is_err() && !dir.0.join("other").exists());
        std::fs::remove_file(one.path()).unwrap();
        assert!(one.link_to(&dir.0.join("other")).is_err() && !dir.0.join("other").exists());
    }

    #[test]
    fn a_disk_that_gives_a_file_no_second_name_gets_a_copy() {
        let dir = Dir::new("copy");
        let (from, to) = (dir.sized("from", 5), dir.0.join("made/to"));
        link_or_copy(&from, &to, |_, _| Err(io::Error::from(io::ErrorKind::CrossesDevices))).unwrap();
        std::fs::write(&from, "changed").unwrap();
        assert_eq!(std::fs::read(&to).unwrap(), b"xxxxx", "a file of its own");
        assert!(link_or_copy(&dir.0.join("none"), &to, |_, _| Err(io::Error::from(io::ErrorKind::TooManyLinks))).is_err());
        assert!(!to.exists());
    }

    /// An archive is found as a clean tree only once its own bytes are found
    /// to be that tree's, whatever its machine says.
    #[test]
    fn an_archive_is_a_clean_tree_only_by_its_own_bytes() {
        let dir = Dir::new("signature");
        let tree = "a".repeat(40);
        let at = dir.0.join("a.tgz");
        let good: [(&[u8], Is); 3] = [(b"./b c.sh", Is::File(0o755, b"hello\n".to_vec())), (b"a", text("")), (b"l", Is::Link(b"hello\n".to_vec()))];
        archive(&at, &[], "", &good);
        // `git hash-object` of nothing, and of `hello`.
        let (nothing, hello) = ("e69de29bb2d1d6434b8b29ae775ad8c2e48c5391", "ce013625030ba8dba906f756967f9e9ca394464a");
        let lines = format!("tree {tree}\na\x01-rw-r--r--\x010\x01{nothing}\nb c.sh\x01-rwxr-xr-x\x016\x01{hello}\nl\x01l\x016\x01{hello}\n");
        let signature = crate::keys::hex(&sha2::Sha256::digest(lines));
        assert_eq!(signature_of(&at, &tree).unwrap(), signature);
        assert_ne!(signature_of(&at, &"b".repeat(40)).unwrap(), signature);
        assert_ne!(signature_of(&at, &"a".repeat(64)).unwrap(), signature, "a repository of SHA-256");

        let cache = FolderCache::new(dir.0.join("kept"));
        let clean = CleanKey { group: "prj_a".into(), tree: tree.clone(), signature: signature.clone() };
        // As long, as named and of the same mode: only its bytes tell.
        let mut evil = good.clone();
        evil[0].1 = Is::File(0o755, b"evil!\n".to_vec());
        archive(&dir.0.join("evil.tgz"), &[], "", &evil);
        let lies = cache.add(&dir.0.join("evil.tgz"), None).unwrap();
        cache.check_clean(&lies, clean.clone());
        assert!(cache.clean_trees("prj_a").is_empty());
        let true_one = cache.add(&at, None).unwrap();
        cache.check_clean(&true_one, clean.clone());
        cache.check_clean(&lies, clean);
        let found = cache.clean_trees("prj_a");
        assert!(found.len() == 1 && Arc::ptr_eq(&found[0].1, &true_one));

        archive(&at, &[], "", &[(b"d", Is::Dir)]);
        assert!(signature_of(&at, &tree).is_err());
        for (mode, said) in [(0o644, "-rw-r--r--"), (0o4755, "-rwsr-xr-x"), (0o2604, "-rw---Sr--"), (0o1777, "-rwxrwxrwt"), (0o1000, "---------T")] {
            assert_eq!(permissions(mode), said);
        }
    }
}
