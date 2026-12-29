//! Seeded, deterministic trials of the node's sweep of the hub's files it
//! copied (`pill_node::staging::{sweep, sweep_all, Keep, Swept,
//! staged_root}`, TEAR-W9-FU2 part D2), and of `pill_files::write::
//! StageStore` commits racing `prune_stale`: the real code, never a copy.
//!
//! Each sweep trial lays out one or two threads' copies folders from a
//! seed (copies staged by the real `stage_message_with`, or written as an
//! older node left them; what an agent saved beside them; `.part` files
//! and converter work folders a crash left, or still being written; links
//! inside and in place of folders; lists that name ways out, nothing, or a
//! link), sweeps them at a fixed `now` under a seeded [`Keep`], and holds
//! the whole tree to what the module's contract says, worked out apart
//! from the code:
//!
//! - a `.part` or converter work folder at least `part_stale` old goes,
//!   a younger one stays and keeps its folder;
//! - staging's own go once unused for `unused_for`; past `most_bytes` the
//!   least recently used go, never one used within `at_least`;
//! - what an agent wrote (unlisted files, folders) stays, with its folder,
//!   and the list is rewritten to name only what is left;
//! - no link is followed, nor anything outside the copies' folders
//!   touched; folders not named as an attachment id are never looked in;
//! - [`Swept`] says exactly what went, and a second sweep finds nothing.
//!
//! The race trials hold a turn's copying mid-file (`stage_message_with`,
//! its fetch gated) while sweeps as eager as a node's start run: the
//! folder being copied into is never touched. The store trials race a
//! commit against `prune_stale` on real threads: whoever wins, the target
//! is its old bytes or the staged ones whole, and nothing is left behind.

// Unix only: its layouts hold symbolic links made as Unix makes them.
#![cfg(unix)]

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Barrier, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use pill_files::write::{self as fw, CommitOutcome, CommitRequest, StageStore, WriteError};
use pill_node::staging::{self, Keep, Staged, Stopped, Swept, STAGED_DIR, STAGED_LIST, staged_root, sweep, sweep_all};
use pill_proto::transcript::MessageFrom;
use pill_proto::wire::{AttachmentPiece, ReadAttachment, StagedAttachment, TurnMessage, ATTACHMENT_PIECE_MOST};
use pill_proto::{AttachmentId, AttachmentMeta, ThreadId};
use sha2::{Digest, Sha256};

const MIN: u64 = 60;
const HOUR: u64 = 60 * MIN;
const DAY: u64 = 24 * HOUR;

/// The sweep trials' clock: a fixed `now`, every time set from it.
fn now() -> SystemTime {
    UNIX_EPOCH + Duration::from_secs(1_800_000_000)
}

fn ago(secs: u64) -> SystemTime {
    now() - Duration::from_secs(secs)
}

// --- a seeded source of choices ---------------------------------------------------

/// xorshift64*: the same seed, the same trial.
struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Rng {
        Rng((seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ 0xD1B5_4A32_D192_ED03) | 1)
    }

    fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    fn below(&mut self, n: u64) -> u64 {
        self.next() % n.max(1)
    }

    fn range(&mut self, lo: u64, hi: u64) -> u64 {
        lo + self.below(hi - lo + 1)
    }

    fn chance(&mut self, percent: u64) -> bool {
        self.below(100) < percent
    }

    fn pick<T: Copy>(&mut self, of: &[T]) -> T {
        of[self.below(of.len() as u64) as usize]
    }
}

// --- scratch folders, ids, files ---------------------------------------------------

/// A folder of the trial's own, removed when dropped.
struct Scratch(PathBuf);

impl Scratch {
    fn new(label: &str, seed: u64) -> Scratch {
        static N: AtomicUsize = AtomicUsize::new(0);
        let n = N.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("pill-staging-seams-{label}-{}-{seed}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // Resolved: the paths the trial names are the ones the code resolves.
        Scratch(std::fs::canonicalize(&dir).unwrap())
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn att_id(n: u64) -> AttachmentId {
    AttachmentId::parse(&format!("att_01JD{n:022}")).unwrap()
}

fn thread_id(n: u64) -> ThreadId {
    ThreadId::parse(&format!("thr_01JD{n:022}")).unwrap()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn sha(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

/// Seeded bytes, `len` of them.
fn bytes_of(rng: &mut Rng, len: usize) -> Vec<u8> {
    (0..len).map(|_| rng.next() as u8).collect()
}

fn set_time(path: &Path, at: SystemTime) {
    let file = if path.is_dir() { std::fs::File::open(path) } else { std::fs::File::options().write(true).open(path) };
    file.and_then(|f| f.set_modified(at)).unwrap_or_else(|e| panic!("{}'s time: {e}", path.display()));
    let back = std::fs::symlink_metadata(path).unwrap().modified().unwrap();
    assert_eq!(back, at, "{}: the filesystem kept another time", path.display());
}

/// A file of `bytes` at `path`, last changed at `at`.
fn file_at(path: &Path, bytes: &[u8], at: SystemTime) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, bytes).unwrap();
    set_time(path, at);
}

fn names_in(dir: &Path) -> BTreeSet<String> {
    std::fs::read_dir(dir).map(|e| e.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default()
}

// --- the tree as it stands --------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
enum Node {
    Dir,
    /// Its length, digest, and time (none: not compared).
    File { len: u64, sha: String, at: Option<SystemTime> },
    Link(PathBuf),
}

type Tree = BTreeMap<String, Node>;

/// Everything under `root`, by path from it, no link followed. A folder's
/// own time is not kept: removing a file inside moves it.
fn tree(root: &Path) -> Tree {
    fn walk(root: &Path, dir: &Path, out: &mut Tree) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            let path = entry.path();
            let rel = path.strip_prefix(root).unwrap().to_string_lossy().into_owned();
            let meta = std::fs::symlink_metadata(&path).unwrap();
            if meta.file_type().is_symlink() {
                out.insert(rel, Node::Link(std::fs::read_link(&path).unwrap()));
            } else if meta.is_dir() {
                out.insert(rel, Node::Dir);
                walk(root, &path, out);
            } else {
                let bytes = std::fs::read(&path).unwrap();
                out.insert(rel, Node::File { len: meta.len(), sha: sha(&bytes), at: Some(meta.modified().unwrap()) });
            }
        }
    }
    let mut out = Tree::new();
    walk(root, root, &mut out);
    out
}

/// `found` against `want`: a file wanted with no time matches any time.
fn same_tree(want: &Tree, found: &Tree) -> Result<(), String> {
    let mut why = Vec::new();
    for (path, node) in want {
        match (node, found.get(path)) {
            (_, None) => why.push(format!("missing {path}")),
            (Node::File { len, sha, at: None }, Some(Node::File { len: l, sha: s, .. })) if len == l && sha == s => {}
            (w, Some(g)) if w != g => why.push(format!("{path}: want {w:?}, found {g:?}")),
            _ => {}
        }
    }
    for path in found.keys().filter(|p| !want.contains_key(*p)) {
        why.push(format!("left behind {path}"));
    }
    if why.is_empty() { Ok(()) } else { Err(why.join("\n")) }
}

fn drop_under(tree: &mut Tree, rel: &str) {
    let prefix = format!("{rel}/");
    tree.retain(|path, _| path != rel && !path.starts_with(&prefix));
}

// --- real staging -----------------------------------------------------------------

type Fetched = Pin<Box<dyn Future<Output = Result<AttachmentPiece, String>> + Send>>;

/// The hub's side of a copy: the bytes it keeps, by attachment id, served a
/// piece at a time; reads of `gate.0` from offset `gate.1` wait for the
/// gate to open, and say so once on `asked`.
#[derive(Clone, Default)]
struct Hub {
    files: Arc<Mutex<HashMap<String, Vec<u8>>>>,
    gate: Arc<Mutex<Option<(String, u64)>>>,
    asked: Arc<tokio::sync::Notify>,
    opened: Arc<tokio::sync::Notify>,
    open: Arc<AtomicBool>,
    reads: Arc<AtomicUsize>,
}

impl Hub {
    fn keep(&self, id: &AttachmentId, bytes: &[u8]) {
        self.files.lock().unwrap().insert(id.to_string(), bytes.to_vec());
    }

    fn fetch(&self) -> impl Fn(ReadAttachment) -> Fetched + Send + Sync + 'static {
        let hub = self.clone();
        move |req: ReadAttachment| {
            let hub = hub.clone();
            Box::pin(async move {
                hub.reads.fetch_add(1, Ordering::SeqCst);
                let gated = hub.gate.lock().unwrap().clone().is_some_and(|(id, at)| id == req.attachment.as_str() && at == req.offset);
                if gated && !hub.open.load(Ordering::SeqCst) {
                    let opened = hub.opened.notified();
                    tokio::pin!(opened);
                    opened.as_mut().enable();
                    hub.asked.notify_one();
                    if !hub.open.load(Ordering::SeqCst) {
                        opened.await;
                    }
                }
                let files = hub.files.lock().unwrap();
                let Some(bytes) = files.get(req.attachment.as_str()) else {
                    return Ok(AttachmentPiece { id: req.id, error: Some("the hub keeps no such file".into()), ..Default::default() });
                };
                let start = (req.offset as usize).min(bytes.len());
                let end = (start + req.length.unwrap_or(ATTACHMENT_PIECE_MOST) as usize).min(bytes.len());
                let piece = &bytes[start..end];
                Ok(AttachmentPiece { id: req.id, offset: start as u64, size: bytes.len() as u64, length: piece.len() as u64, base64: Some(pill_proto::sandbox_tunnel::b64_encode(piece)), sha256: None, error: None, busy: false })
            }) as Fetched
        }
    }

    fn open_gate(&self) {
        self.open.store(true, Ordering::SeqCst);
        self.opened.notify_waiters();
    }
}

fn no_preview(_: &AttachmentMeta, _: &Path, _: Duration, _: &pill_files::ingest::Cancel) -> Option<(PathBuf, u64)> {
    None
}

fn staged_att(id: AttachmentId, name: &str, bytes: &[u8]) -> StagedAttachment {
    let sha = sha(bytes);
    StagedAttachment {
        id,
        name: name.into(),
        mime: "application/octet-stream".into(),
        sha256: sha.clone(),
        size: bytes.len() as u64,
        hub_path: format!("/var/lib/pill-hub/uploads/{}/{sha}/{name}", &sha[..2]),
        preview_mime: None,
        preview_sha256: None,
        preview_size: None,
        preview_hub_path: None,
        native: false,
        native_is_preview: false,
        native_preview_max_bytes: None,
        original_by_path: false,
    }
}

fn turn_of(thread: &ThreadId, files: Vec<StagedAttachment>) -> TurnMessage {
    TurnMessage {
        id: "m1".into(),
        from: MessageFrom::Thread { thread: thread.clone() },
        text: "Look at these".into(),
        attachments: Vec::new(),
        mentions: Vec::new(),
        context: None,
        attachment_notes: None,
        files: Vec::new(),
        staged: files,
        via: None,
        in_app: false,
        via_from: None,
        sender_name: None,
        attached: None,
        silent: false,
    }
}

/// Copies one file into `root` as a turn does: the real staging, start to
/// end. Its local path.
fn stage_one(rt: &tokio::runtime::Runtime, root: &Path, thread: &ThreadId, id: AttachmentId, name: &str, bytes: &[u8]) -> PathBuf {
    let hub = Hub::default();
    hub.keep(&id, bytes);
    let mut message = turn_of(thread, vec![staged_att(id, name, bytes)]);
    let came = rt.block_on(async {
        let mut stopped = Stopped::never();
        staging::stage_message_with(&mut message, thread, root, hub.fetch(), &mut stopped, Duration::from_secs(600), no_preview).await
    });
    match came {
        Staged::Done(mut done, _) => done.remove(0).unwrap_or_else(|why| panic!("staging failed: {why}")),
        Staged::Stopped => panic!("never stopped"),
    }
}

// --- the sweep trials -------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    /// Copies staging listed as its own.
    Listed,
    /// Staged before lists were kept: one file, maybe its preview.
    Legacy,
    /// An attachment id's folder with nothing in it.
    Empty,
    /// Never looked in: not named as an id, a link, or a file.
    Untouched,
}

/// One folder as laid out, and what the contract says of it.
struct Folder {
    kind: Kind,
    rel: String,
    /// Which thread's copies it is among: the budget is each thread's.
    root: usize,
    /// Staging's own files there (by the contract), and their bytes.
    owned: Vec<String>,
    owned_bytes: u64,
    /// When they were last used, as an age from `now`.
    age: u64,
    listed: bool,
    /// Entries that stay whatever happens: an agent's files and folders,
    /// links, `.part` files and work folders still being written.
    others: Vec<String>,
    /// `.part` files (with their sizes) and work folders a crash left.
    stale_parts: Vec<(String, u64)>,
    stale_work: Vec<String>,
}

/// One trial's layout under a node's data folder.
struct Layout {
    data: PathBuf,
    roots: Vec<PathBuf>,
    folders: Vec<Folder>,
}

fn keep_of(rng: &mut Rng) -> Keep {
    let part_stale = Duration::from_secs(rng.pick(&[0, 10 * MIN, 10 * MIN]));
    let unused_for = rng.pick(&[Duration::from_secs(30 * DAY), Duration::from_secs(7 * DAY), Duration::MAX]);
    let at_least = Duration::from_secs(rng.pick(&[0, DAY, DAY, 3 * DAY]));
    let most_bytes = rng.pick(&[0, 250, 600, 1500, u64::MAX]);
    Keep { unused_for, most_bytes, at_least, part_stale }
}

/// An age no other folder's copies have, so the least recently used is
/// always one folder; exact boundaries (`unused_for`, `at_least`) first.
fn age_for(rng: &mut Rng, keep: &Keep, taken: &mut BTreeSet<u64>) -> u64 {
    let mut palette = vec![30 * MIN, 5 * HOUR, 20 * HOUR, 2 * DAY, 5 * DAY, 12 * DAY, 40 * DAY];
    palette.push(keep.at_least.as_secs());
    if keep.unused_for != Duration::MAX {
        palette.push(keep.unused_for.as_secs());
    }
    let mut age = rng.pick(&palette);
    while !taken.insert(age) {
        age += 1;
    }
    age
}

/// `.part` files and converter work folders a crash left or still being
/// written, in `dir`; their names go in the folder's tally.
fn add_parts(rng: &mut Rng, keep: &Keep, dir: &Path, i: usize, folder: &mut Folder) {
    let stale_age = if keep.part_stale.is_zero() { rng.pick(&[0, HOUR]) } else { rng.pick(&[keep.part_stale.as_secs(), HOUR]) };
    if rng.chance(35) {
        let name = format!(".{i:04}dead.part");
        let size = rng.range(1, 60);
        file_at(&dir.join(&name), &bytes_of(rng, size as usize), ago(stale_age));
        folder.stale_parts.push((name, size));
    }
    if !keep.part_stale.is_zero() && rng.chance(25) {
        let name = format!(".{i:04}beef.part");
        file_at(&dir.join(&name), &bytes_of(rng, 9), ago(MIN));
        folder.others.push(name);
    }
    if rng.chance(25) {
        let name = format!(".preview-{i}-1-2");
        let work = dir.join(&name);
        file_at(&work.join("preview.jpg"), b"jpeg", ago(stale_age));
        set_time(&work, ago(stale_age));
        folder.stale_work.push(name);
    }
    if !keep.part_stale.is_zero() && rng.chance(15) {
        let name = format!(".preview-{i}-3-4");
        let work = dir.join(&name);
        file_at(&work.join("preview.jpg"), b"jpeg", ago(MIN));
        set_time(&work, ago(MIN));
        folder.others.push(name);
    }
}

#[allow(clippy::too_many_arguments)]
fn lay_listed(rng: &mut Rng, rt: &tokio::runtime::Runtime, keep: &Keep, data: &Path, root: &Path, thread: &ThreadId, n: u64, i: usize, taken: &mut BTreeSet<u64>) -> Folder {
    let id = att_id(n);
    let dir = root.join(id.as_str());
    let age = age_for(rng, keep, taken);
    let size = rng.range(10, 400);
    let body = bytes_of(rng, size as usize);
    // Staged by the real code half the time, else as a node left it.
    let copy = if rng.chance(50) {
        let local = stage_one(rt, root, thread, id.clone(), &format!("copy{i}.bin"), &body);
        assert_eq!(local.parent(), Some(dir.as_path()));
        local.file_name().unwrap().to_string_lossy().into_owned()
    } else {
        let name = format!("copy{i}.bin");
        file_at(&dir.join(&name), &body, ago(age));
        name
    };
    set_time(&dir.join(&copy), ago(age));
    let mut folder = Folder { kind: Kind::Listed, rel: String::new(), root: 0, owned: vec![copy.clone()], owned_bytes: size, age, listed: true, others: Vec::new(), stale_parts: Vec::new(), stale_work: Vec::new() };
    let mut list = vec![copy];
    if rng.chance(40) {
        let name = format!("copy{i}-preview.jpg");
        let size = rng.range(5, 50);
        file_at(&dir.join(&name), &bytes_of(rng, size as usize), ago(age + 1));
        folder.owned.push(name.clone());
        folder.owned_bytes += size;
        list.push(name);
    }
    // What an agent saved beside the copy: never staging's.
    if rng.chance(30) {
        let name = rng.pick(&["notes.md", "draft.part", ".hidden", "copy-edited.bin"]).to_owned();
        file_at(&dir.join(&name), b"the agent's own", ago(rng.pick(&[MIN, 90 * DAY])));
        folder.others.push(name);
    }
    if rng.chance(15) {
        file_at(&dir.join("out").join("edited.jpg"), b"edited", ago(90 * DAY));
        folder.others.push("out".into());
    }
    // A link to something precious outside, maybe listed as if a copy.
    if rng.chance(20) {
        std::os::unix::fs::symlink(data.join("outside").join("precious.txt"), dir.join("link")).unwrap();
        folder.others.push("link".into());
        if rng.chance(50) {
            list.push("link".into());
        }
    }
    // A list naming a copy no longer there, ways out of the folder, itself.
    if rng.chance(20) {
        list.push(format!("gone{i}.bin"));
    }
    if rng.chance(20) {
        list.extend(["../../../../../outside/precious.txt".into(), STAGED_LIST.into(), String::new(), "  ".into()]);
    }
    std::fs::write(dir.join(STAGED_LIST), format!("{}\n", list.join("\n"))).unwrap();
    add_parts(rng, keep, &dir, i, &mut folder);
    folder
}

fn lay_legacy(rng: &mut Rng, keep: &Keep, root: &Path, n: u64, i: usize, taken: &mut BTreeSet<u64>) -> Folder {
    let dir = root.join(att_id(n).as_str());
    let age = age_for(rng, keep, taken);
    let size = rng.range(10, 400);
    let copy = format!("scan{i}.pdf");
    file_at(&dir.join(&copy), &bytes_of(rng, size as usize), ago(age));
    let mut plain = vec![copy];
    let mut bytes = size;
    if rng.chance(40) {
        let name = format!("scan{i}-preview.jpg");
        let size = rng.range(5, 50);
        file_at(&dir.join(&name), &bytes_of(rng, size as usize), ago(age + 1));
        plain.push(name);
        bytes += size;
    }
    let mut folder = Folder { kind: Kind::Legacy, rel: String::new(), root: 0, owned: Vec::new(), owned_bytes: 0, age, listed: false, others: Vec::new(), stale_parts: Vec::new(), stale_work: Vec::new() };
    // A second file: which is the copy can't be told, so none is staging's.
    let agent = rng.chance(25);
    if agent {
        let name = rng.pick(&["summary.md", "notes.part"]).to_owned();
        file_at(&dir.join(&name), b"the agent's own", ago(90 * DAY));
        folder.others.push(name);
    }
    let linked = rng.chance(10);
    if linked {
        std::os::unix::fs::symlink("/etc/hostname", dir.join("elsewhere")).unwrap();
        folder.others.push("elsewhere".into());
    }
    add_parts(rng, keep, &dir, i, &mut folder);
    // Staging's own only when nothing else is there: no second plain file,
    // nothing but plain files beside (a `.part` still being written, a
    // work folder, a link).
    if folder.others.is_empty() {
        folder.owned = plain;
        folder.owned_bytes = bytes;
    } else {
        folder.others.extend(plain);
    }
    folder
}

/// Folders never looked in, and the files outside every copy.
fn lay_untouched(rng: &mut Rng, data: &Path, root: &Path, n: u64, i: usize) -> Folder {
    let rel = match rng.below(4) {
        0 => {
            let name = rng.pick(&["photos", "att_not-a-ulid", "ATT_01ARZ3NDEKTSV4RRFFQ69G5FAV", "att_01arz3ndektsv4rrffq69g5fav"]);
            let name = format!("{name}{}", if i.is_multiple_of(2) { "" } else { "-2" });
            file_at(&root.join(&name).join("x.jpg"), b"not a copy", ago(90 * DAY));
            name
        }
        1 => {
            // A copy's folder that is a link to one outside.
            let id = att_id(n);
            std::os::unix::fs::symlink(data.join("outside").join("vault"), root.join(id.as_str())).unwrap();
            id.to_string()
        }
        2 => {
            let id = att_id(n);
            file_at(&root.join(id.as_str()), b"a file, not a folder", ago(90 * DAY));
            id.to_string()
        }
        _ => {
            file_at(&root.join(format!("stray{i}.txt")), b"stray", ago(90 * DAY));
            format!("stray{i}.txt")
        }
    };
    Folder { kind: Kind::Untouched, rel, root: 0, owned: Vec::new(), owned_bytes: 0, age: 0, listed: false, others: Vec::new(), stale_parts: Vec::new(), stale_work: Vec::new() }
}

fn lay_out(rng: &mut Rng, keep: &Keep, scratch: &Scratch) -> Layout {
    let data = scratch.0.join("data");
    // Outside every copy: a file a list or a link may name, and a copies'
    // folder of its own a link may lead to.
    file_at(&data.join("outside").join("precious.txt"), b"precious", ago(90 * DAY));
    let vault = data.join("outside").join("vault");
    file_at(&vault.join("copy.bin"), b"kept elsewhere", ago(90 * DAY));
    std::fs::write(vault.join(STAGED_LIST), "copy.bin\n").unwrap();
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let threads = rng.range(1, 2);
    let mut roots = Vec::new();
    let mut folders = Vec::new();
    let mut taken = BTreeSet::new();
    let mut n = 0u64;
    for t in 0..threads {
        let thread = thread_id(t + 1);
        let root = staged_root(&data, &thread);
        std::fs::create_dir_all(&root).unwrap();
        for i in 0..rng.range(3, 8) as usize {
            n += 1;
            let mut folder = match rng.below(10) {
                0..=4 => lay_listed(rng, &rt, keep, &data, &root, &thread, n, i, &mut taken),
                5..=6 => lay_legacy(rng, keep, &root, n, i, &mut taken),
                7 => {
                    std::fs::create_dir_all(root.join(att_id(n).as_str())).unwrap();
                    Folder { kind: Kind::Empty, rel: String::new(), root: 0, owned: Vec::new(), owned_bytes: 0, age: 0, listed: false, others: Vec::new(), stale_parts: Vec::new(), stale_work: Vec::new() }
                }
                _ => lay_untouched(rng, &data, &root, n, i),
            };
            let name = if folder.kind == Kind::Untouched { folder.rel.clone() } else { att_id(n).to_string() };
            folder.rel = root.join(name).strip_prefix(&data).unwrap().to_string_lossy().into_owned();
            folder.root = t as usize;
            folders.push(folder);
        }
        roots.push(root);
    }
    Layout { data, roots, folders }
}

/// What the contract says one sweep does to a folder.
#[derive(Debug, PartialEq, Eq)]
enum Fate {
    Gone,
    Kept,
    /// Its copies went; what else was there stays, with the list
    /// rewritten to name nothing.
    Emptied,
}

/// The contract, worked out from the layout alone: each folder's fate,
/// and what the sweep says it removed.
fn expected(layout: &Layout, keep: &Keep) -> (Vec<Fate>, Swept) {
    let mut swept = Swept::default();
    let mut fates: Vec<Fate> = Vec::new();
    let mut kept: Vec<usize> = Vec::new();
    let removed = |folder: &Folder| if folder.others.is_empty() { Fate::Gone } else { Fate::Emptied };
    for (at, folder) in layout.folders.iter().enumerate() {
        if folder.kind == Kind::Untouched {
            fates.push(Fate::Kept);
            continue;
        }
        swept.parts += folder.stale_parts.len();
        swept.bytes += folder.stale_parts.iter().map(|(_, size)| size).sum::<u64>();
        if folder.owned.is_empty() {
            // Never used: nothing of staging's to keep.
            fates.push(if folder.others.is_empty() { Fate::Gone } else { Fate::Kept });
            continue;
        }
        if Duration::from_secs(folder.age) >= keep.unused_for {
            fates.push(removed(folder));
            swept.folders += 1;
            swept.bytes += folder.owned_bytes;
            continue;
        }
        fates.push(Fate::Kept);
        kept.push(at);
    }
    // Each thread's copies against its own budget, least recently used
    // (the oldest) first.
    for root in 0..layout.roots.len() {
        let mut theirs: Vec<usize> = kept.iter().copied().filter(|at| layout.folders[*at].root == root).collect();
        let mut total: u64 = theirs.iter().map(|at| layout.folders[*at].owned_bytes).sum();
        theirs.sort_by_key(|at| std::cmp::Reverse(layout.folders[*at].age));
        for at in theirs {
            if total <= keep.most_bytes {
                break;
            }
            let folder = &layout.folders[at];
            if Duration::from_secs(folder.age) < keep.at_least {
                continue;
            }
            fates[at] = removed(folder);
            swept.folders += 1;
            swept.bytes += folder.owned_bytes;
            total -= folder.owned_bytes;
        }
    }
    (fates, swept)
}

/// The tree a sweep should leave, from the one before it.
fn tree_after(layout: &Layout, fates: &[Fate], before: &Tree) -> Tree {
    let mut want = before.clone();
    for (folder, fate) in layout.folders.iter().zip(fates) {
        if folder.kind == Kind::Untouched {
            continue;
        }
        for (name, _) in &folder.stale_parts {
            drop_under(&mut want, &format!("{}/{name}", folder.rel));
        }
        for name in &folder.stale_work {
            drop_under(&mut want, &format!("{}/{name}", folder.rel));
        }
        match fate {
            Fate::Kept => {}
            Fate::Gone => drop_under(&mut want, &folder.rel),
            Fate::Emptied => {
                for name in &folder.owned {
                    drop_under(&mut want, &format!("{}/{name}", folder.rel));
                }
                if folder.listed {
                    want.insert(format!("{}/{STAGED_LIST}", folder.rel), Node::File { len: 1, sha: sha(b"\n"), at: None });
                }
            }
        }
    }
    want
}

fn sweep_layout(rng: &mut Rng, layout: &Layout, keep: &Keep) -> Swept {
    if rng.chance(30) {
        return sweep_all(&layout.data, now(), keep);
    }
    let mut swept = Swept::default();
    for root in &layout.roots {
        swept += sweep(root, now(), keep);
    }
    swept
}

fn sweep_trial(seed: u64) -> Result<(), String> {
    let mut rng = Rng::new(seed);
    let keep = keep_of(&mut rng);
    let scratch = Scratch::new("sweep", seed);
    let layout = lay_out(&mut rng, &keep, &scratch);
    let before = tree(&layout.data);
    let (fates, want_swept) = expected(&layout, &keep);
    let swept = sweep_layout(&mut rng, &layout, &keep);
    let found = tree(&layout.data);
    let context = || format!("seed {seed}, {keep:?}, folders {:?}", layout.folders.iter().zip(&fates).map(|(f, fate)| (f.kind, f.age, f.owned_bytes, f.others.len(), fate)).collect::<Vec<_>>());
    same_tree(&tree_after(&layout, &fates, &before), &found).map_err(|why| format!("{}\n{why}", context()))?;
    if swept != want_swept {
        return Err(format!("{}: swept {swept:?}, the contract says {want_swept:?}", context()));
    }
    // A list rewritten names nothing; one kept is as it was.
    for (folder, fate) in layout.folders.iter().zip(&fates) {
        let dir = layout.data.join(&folder.rel);
        if *fate == Fate::Emptied && folder.listed && std::fs::read_to_string(dir.join(STAGED_LIST)).ok().as_deref() != Some("\n") {
            return Err(format!("{}: {}'s list was not rewritten to name nothing", context(), folder.rel));
        }
        if *fate == Fate::Gone && dir.exists() {
            return Err(format!("{}: {} is still there", context(), folder.rel));
        }
    }
    // Swept again: nothing more is staging's to remove, nothing moves.
    let again = sweep_layout(&mut rng, &layout, &keep);
    if again != Swept::default() {
        return Err(format!("{}: a second sweep removed {again:?}", context()));
    }
    same_tree(&found, &tree(&layout.data)).map_err(|why| format!("{}: a second sweep moved things\n{why}", context()))?;
    Ok(())
}

/// Every seed's layout, swept, is exactly what the contract says: stale
/// `.part` files and work folders go and fresh ones keep their folders,
/// unused copies go, past the budget the least recently used go but never
/// one used within `at_least`, an agent's files and folders stay with their
/// folder and the list then names nothing, no link is followed and nothing
/// outside the copies' id folders moves; `Swept` says exactly that, and a
/// second sweep finds nothing.
#[test]
fn seeded_sweeps_keep_to_the_contract() {
    const TRIALS: u64 = 400;
    let mut failed = Vec::new();
    for seed in 1..=TRIALS {
        if let Err(why) = sweep_trial(seed) {
            failed.push(why);
        }
    }
    assert!(failed.is_empty(), "{} of {TRIALS} trials broke the contract:\n{}", failed.len(), failed.join("\n\n"));
}

/// The trials reach the contract's edges, not just its middle: each case
/// the sweep tells apart happens in some trial.
#[test]
fn seeded_sweeps_reach_every_case() {
    let mut reached: BTreeMap<&str, usize> = BTreeMap::new();
    for seed in 1..=400 {
        let mut rng = Rng::new(seed);
        let keep = keep_of(&mut rng);
        let scratch = Scratch::new("reach", seed);
        let layout = lay_out(&mut rng, &keep, &scratch);
        let (fates, _) = expected(&layout, &keep);
        let mut hit = |label| *reached.entry(label).or_default() += 1;
        for (folder, fate) in layout.folders.iter().zip(&fates) {
            match (folder.kind, fate) {
                (Kind::Listed, Fate::Emptied) => hit("listed-emptied-agent-stays"),
                (Kind::Listed, Fate::Gone) => hit("listed-gone"),
                (Kind::Legacy, Fate::Gone) => hit("legacy-gone"),
                (Kind::Legacy, Fate::Kept) if !folder.others.is_empty() => hit("legacy-ambiguous-kept"),
                (Kind::Empty, Fate::Gone) => hit("empty-gone"),
                (Kind::Untouched, _) => hit("untouched"),
                _ => {}
            }
            if !folder.owned.is_empty() && *fate == Fate::Kept && Duration::from_secs(folder.age) >= keep.at_least && keep.most_bytes == 0 {
                hit("never-reached-budget");
            }
            if !folder.owned.is_empty() && *fate == Fate::Kept && Duration::from_secs(folder.age) < keep.at_least && keep.most_bytes < u64::MAX {
                hit("at-least-protected");
            }
            if Duration::from_secs(folder.age) == keep.unused_for && *fate != Fate::Kept {
                hit("unused-for-boundary");
            }
            if !folder.stale_parts.is_empty() {
                hit("stale-part");
            }
            if folder.others.iter().any(|o| o.ends_with(".part") && o.starts_with('.')) {
                hit("fresh-part-protects");
            }
        }
    }
    for label in ["listed-emptied-agent-stays", "listed-gone", "legacy-gone", "legacy-ambiguous-kept", "empty-gone", "untouched", "at-least-protected", "unused-for-boundary", "stale-part", "fresh-part-protects"] {
        assert!(reached.get(label).copied().unwrap_or(0) > 0, "no trial reached {label}: {reached:?}");
    }
    // `never-reached-budget` must never happen: at budget 0, every copy old
    // enough goes.
    assert_eq!(reached.get("never-reached-budget"), None, "{reached:?}");
}

// --- a turn's copying racing the sweep --------------------------------------------

/// The node-start sweep: every `.part` outside a copy under way goes.
fn eager() -> Keep {
    Keep { part_stale: Duration::ZERO, ..Keep::default() }
}

/// As eager as can be: everything not in use goes.
fn everything() -> Keep {
    Keep { unused_for: Duration::ZERO, most_bytes: 0, at_least: Duration::ZERO, part_stale: Duration::ZERO }
}

async fn race_trial(seed: u64) {
    let mut rng = Rng::new(seed ^ 0xA5A5);
    let scratch = Scratch::new("race", seed);
    let data = scratch.0.join("data");
    let thread = thread_id(9);
    let root = staged_root(&data, &thread);
    std::fs::create_dir_all(&root).unwrap();
    let real_now = SystemTime::now();
    // A copy unused for 40 days: any sweep may take it.
    let victim = root.join(att_id(900).as_str());
    file_at(&victim.join("old.bin"), b"old", real_now - Duration::from_secs(40 * DAY));
    std::fs::write(victim.join(STAGED_LIST), "old.bin\n").unwrap();

    let hub = Hub::default();
    let count = rng.range(2, 4) as usize;
    let mut files = Vec::new();
    let mut bodies = Vec::new();
    for i in 0..count {
        let id = att_id(100 + i as u64);
        let len = if rng.chance(30) { ATTACHMENT_PIECE_MOST as usize + rng.range(1, 4000) as usize } else { rng.range(1, 5000) as usize };
        let body = bytes_of(&mut rng, len);
        hub.keep(&id, &body);
        files.push(staged_att(id, &format!("file{i}.bin"), &body));
        bodies.push(body);
    }
    let blocked = rng.below(count as u64) as usize;
    let block_at = if bodies[blocked].len() as u64 > ATTACHMENT_PIECE_MOST && rng.chance(50) { ATTACHMENT_PIECE_MOST } else { 0 };
    let blocked_dir = root.join(files[blocked].id.as_str());
    // Sometimes a crash left a `.part` in the folder the turn copies into.
    let crashed = rng.chance(50);
    if crashed {
        file_at(&blocked_dir.join(".0ldcrash.part"), b"half", real_now - Duration::from_secs(HOUR));
    }
    *hub.gate.lock().unwrap() = Some((files[blocked].id.to_string(), block_at));

    let asked = hub.asked.notified();
    tokio::pin!(asked);
    asked.as_mut().enable();
    let mut message = turn_of(&thread, files.clone());
    let mut stopped = Stopped::never();
    let copying = staging::stage_message_with(&mut message, &thread, &root, hub.fetch(), &mut stopped, Duration::from_secs(600), no_preview);
    let sweeping = async {
        tokio::time::timeout(Duration::from_secs(60), asked).await.unwrap_or_else(|_| panic!("seed {seed}: the copy never asked for the gated piece"));
        // Mid-copy: the folder holds the turn's `.part` (and any a crash
        // left). Its bytes may still be landing, so its names are compared.
        let held = names_in(&blocked_dir);
        assert!(held.iter().any(|name| name.starts_with('.') && name.ends_with(".part") && name != ".0ldcrash.part"), "seed {seed}: no copy under way in {held:?}");
        let done_before: Vec<PathBuf> = (0..blocked).map(|i| root.join(files[i].id.as_str())).collect();
        let at = root.clone();
        let swept = tokio::task::spawn_blocking(move || sweep(&at, SystemTime::now(), &eager())).await.unwrap();
        assert_eq!(names_in(&blocked_dir), held, "seed {seed}: a node-start sweep touched the folder being copied into ({swept:?})");
        assert!(!victim.exists(), "seed {seed}: an old copy beside it was kept ({swept:?})");
        for dir in &done_before {
            assert!(dir.exists(), "seed {seed}: a copy this turn just made was swept by a node-start sweep");
        }
        let at = root.clone();
        let swept = tokio::task::spawn_blocking(move || sweep(&at, SystemTime::now(), &everything())).await.unwrap();
        assert_eq!(names_in(&blocked_dir), held, "seed {seed}: the most eager sweep touched the folder being copied into ({swept:?})");
        hub.open_gate();
    };
    let (came, ()) = tokio::time::timeout(Duration::from_secs(120), async { tokio::join!(copying, sweeping) }).await.unwrap_or_else(|_| panic!("seed {seed}: the copy never finished"));
    let Staged::Done(done, _) = came else { panic!("seed {seed}: stopped") };
    assert_eq!(done.len(), count);
    for (i, local) in done.iter().enumerate() {
        let local = local.as_ref().unwrap_or_else(|why| panic!("seed {seed}: file {i} not copied: {why}"));
        // The everything-sweep may take copies made before the gated one.
        if i < blocked {
            continue;
        }
        assert_eq!(std::fs::read(local).unwrap(), bodies[i], "seed {seed}: file {i}'s copy");
        let listed = std::fs::read_to_string(local.parent().unwrap().join(STAGED_LIST)).unwrap();
        assert!(listed.lines().any(|name| Some(name) == local.file_name().and_then(|n| n.to_str())), "seed {seed}: file {i}'s copy is not listed: {listed:?}");
    }
    assert_eq!(message.staged.len(), count);
    // Its turn's `.part` was put in place; a crash's goes with the next sweep.
    let left: Vec<String> = names_in(&blocked_dir).into_iter().filter(|n| n.ends_with(".part")).collect();
    assert_eq!(left, if crashed { vec![".0ldcrash.part".to_owned()] } else { Vec::new() }, "seed {seed}");
    let after = sweep(&root, SystemTime::now(), &Keep::default());
    assert_eq!(after, Swept { folders: 0, parts: usize::from(crashed), bytes: if crashed { 4 } else { 0 } }, "seed {seed}: just used, only a crash's `.part` goes");
    // A month on, unused: every copy goes, and every folder with it.
    let later = sweep(&root, SystemTime::now() + Duration::from_secs(31 * DAY), &Keep::default());
    let remaining = count - blocked;
    assert_eq!(later.folders, remaining, "seed {seed}: {later:?}");
    assert!(names_in(&root).is_empty(), "seed {seed}: {:?} left", names_in(&root));
}

/// A turn copying a file holds its folder: sweeps as eager as a node's
/// start, or more, run while the copy waits on the hub mid-file and never
/// touch that folder (its `.part`, a crash's `.part` beside it), while an
/// old copy beside it goes; the copy then lands whole and listed, and the
/// next sweeps take only what the contract says.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_folder_being_copied_into_is_never_swept_whatever_the_sweep() {
    for seed in 1..=40 {
        race_trial(seed).await;
    }
}

// --- a commit racing prune_stale ------------------------------------------------

fn stage_files_in(dir: &Path) -> Vec<String> {
    names_in(dir).into_iter().filter(|name| fw::is_stage_name(name)).collect()
}

/// One race; whether the commit won it. Odd seeds hold the committer back
/// and even ones the pruner, by up to 200 µs after both are released, so
/// each side gets runs where it starts first.
fn store_trial(seed: u64) -> bool {
    let mut rng = Rng::new(seed ^ 0x5EED);
    let scratch = Scratch::new("store", seed);
    let work = scratch.0.join("work");
    let history = scratch.0.join("history");
    std::fs::create_dir_all(&work).unwrap();
    let path = work.join("doc.txt");
    let old_len = rng.range(1, 256 << 10) as usize;
    let old = rng.chance(70).then(|| bytes_of(&mut rng, old_len));
    if let Some(old) = &old {
        std::fs::write(&path, old).unwrap();
    }
    let target = fw::target_unrestricted(&path.to_string_lossy()).unwrap();
    let store = Arc::new(StageStore::default());
    // Other saves, idle: the prune may take any of them.
    let other = fw::target_unrestricted(&work.join("other.txt").to_string_lossy()).unwrap();
    for _ in 0..rng.below(3) {
        let token = store.begin(&other, "thread-b").unwrap();
        if rng.chance(50) {
            store.chunk(&token, "thread-b", 0, b"idle").unwrap();
        }
    }
    let token = store.begin(&target, "member").unwrap();
    let mut staged = Vec::new();
    for _ in 0..rng.range(1, 4) {
        let len = rng.range(1, 64 << 10) as usize;
        let piece = bytes_of(&mut rng, len);
        store.chunk(&token, "member", staged.len() as u64, &piece).unwrap();
        staged.extend(piece);
    }
    let prunes = rng.range(1, 400) as usize;
    let lag = Duration::from_micros(rng.below(200));
    let (commit_lag, prune_lag) = if seed % 2 == 1 { (lag, Duration::ZERO) } else { (Duration::ZERO, lag) };
    let start = Arc::new(Barrier::new(2));
    let committer = std::thread::spawn({
        let (store, start, target, token, history) = (store.clone(), start.clone(), target.clone(), token.clone(), history.clone());
        move || {
            start.wait();
            hold_back(commit_lag);
            fw::commit_staged(&store, CommitRequest::new(target, token, "member", history))
        }
    });
    let pruner = std::thread::spawn({
        let (store, start) = (store.clone(), start.clone());
        move || {
            start.wait();
            hold_back(prune_lag);
            (0..prunes).map(|_| store.prune_stale(Duration::ZERO)).sum::<usize>()
        }
    });
    let outcome = committer.join().unwrap();
    pruner.join().unwrap();
    // Nothing is left behind: the store holds nothing once pruned, and no
    // staged file is left in the folder.
    store.prune_stale(Duration::ZERO);
    assert!(store.is_empty(), "seed {seed}: {} saves left", store.len());
    assert_eq!(stage_files_in(&work), Vec::<String>::new(), "seed {seed}: a staged save's file was left behind");
    let now_there = std::fs::read(&path).ok();
    match &outcome {
        Ok(CommitOutcome::Committed { .. }) => assert_eq!(now_there.as_deref(), Some(staged.as_slice()), "seed {seed}: committed, yet the file is not the staged bytes"),
        Ok(other) => panic!("seed {seed}: no lease or version was named, yet {other:?}"),
        Err(WriteError::NoStage | WriteError::StageChanged | WriteError::Io(_)) => assert_eq!(now_there, old, "seed {seed}: the commit lost ({outcome:?}), yet the file changed"),
        Err(other) => panic!("seed {seed}: {other:?}"),
    }
    matches!(outcome, Ok(CommitOutcome::Committed { .. }))
}

/// A commit races a store pruning everything idle, on real threads: the
/// prune skips a stage a commit holds (`try_lock`), so whoever wins, the
/// file is its old bytes or the staged ones whole, never a mix or nothing,
/// and no save or staged file is left behind.
#[test]
fn a_commit_racing_prune_stale_lands_whole_or_not_at_all() {
    // At least 120 races, and on until each side has won one (at most
    // 4000), so the race is really run both ways, not just checked.
    let (mut won, mut lost, mut trials) = (0usize, 0usize, 0u64);
    while trials < 4000 && (trials < 120 || won == 0 || lost == 0) {
        trials += 1;
        if store_trial(trials) {
            won += 1;
        } else {
            lost += 1;
        }
    }
    eprintln!("race outcomes: commit won {won}, prune won {lost}, in {trials} trials");
    assert!(won > 0, "in {trials} races the commit never won: the race was never run that way");
    assert!(lost > 0, "in {trials} races the prune never won: the try_lock skip was never raced");
}

/// Spins (not sleeps) for `lag`, so a few microseconds are kept.
fn hold_back(lag: Duration) {
    let until = std::time::Instant::now() + lag;
    while std::time::Instant::now() < until {
        std::hint::spin_loop();
    }
}

/// The same race's two ends, in order: a prune of saves idle for a while
/// never takes one just added to, so it commits; a prune of every idle save
/// before the commit takes it, the commit then finds none and the file
/// stays as it was, with no staged file left.
#[test]
fn prune_stale_takes_only_saves_idle_for_its_age() {
    for seed in 1..=30 {
        let mut rng = Rng::new(seed ^ 0x0D0D);
        let scratch = Scratch::new("store-seq", seed);
        let work = scratch.0.join("work");
        std::fs::create_dir_all(&work).unwrap();
        let path = work.join("doc.txt");
        std::fs::write(&path, b"before").unwrap();
        let target = fw::target_unrestricted(&path.to_string_lossy()).unwrap();
        let store = StageStore::default();
        let len = rng.range(1, 10_000) as usize;
        let body = bytes_of(&mut rng, len);

        let token = store.begin(&target, "member").unwrap();
        store.chunk(&token, "member", 0, &body).unwrap();
        assert_eq!(store.prune_stale(Duration::from_secs(HOUR)), 0, "seed {seed}: a save just added to is not idle");
        let done = fw::commit_staged(&store, CommitRequest::new(target.clone(), token, "member", scratch.0.join("history")));
        assert!(matches!(done, Ok(CommitOutcome::Committed { .. })), "seed {seed}: {done:?}");
        assert_eq!(std::fs::read(&path).unwrap(), body);

        let token = store.begin(&target, "member").unwrap();
        store.chunk(&token, "member", 0, b"never lands").unwrap();
        assert_eq!(store.prune_stale(Duration::ZERO), 1, "seed {seed}");
        assert_eq!(stage_files_in(&work), Vec::<String>::new(), "seed {seed}: the pruned save's file went with it");
        let done = fw::commit_staged(&store, CommitRequest::new(target.clone(), token, "member", scratch.0.join("history")));
        assert!(matches!(done, Err(WriteError::NoStage)), "seed {seed}: {done:?}");
        assert_eq!(std::fs::read(&path).unwrap(), body, "seed {seed}: the file stays as it was");
    }
}

/// `staged_root` puts a thread's copies under its own folder, and
/// `sweep_all` reaches each thread's.
#[test]
fn staged_root_is_under_the_threads_own_folder() {
    let data = Path::new("/data");
    let thread = thread_id(5);
    assert_eq!(staged_root(data, &thread), data.join("threads").join(thread.as_str()).join(STAGED_DIR));
}
