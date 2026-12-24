//! `tear_pbt` properties of the seams the W9 hosts drive, under `cargo
//! test`: a staged save assembles exactly the chunks it took
//! (`pill_files::write::StageStore`), an attachment taken in is held to its
//! byte cap, hashed as it streams and kept once in place
//! (`pill_files::ingest`), and a feed frame never inflates past what its
//! reader allows (`pill_sync::codec`).
//!
//! The two that write files (a staged save, an attachment taken in) turn
//! off `tear_pbt`'s wall-clock health checks (`slow_case_ms`, 2 s a case
//! in its default `pr` profile, and the Phase 3 budget,
//! `total_generation_timeout_ms`): each case makes a folder, writes,
//! renames and reads files, so a disk shared with fifteen other test
//! threads made the third slow case, or the whole run, `TooSlow` while it
//! passed alone (TEAR-W9-FU2). `runs` still bounds the work, and neither
//! check ever changed what a case decides.
//! A `PBT_PROFILE` set in the environment outranks these per-property
//! settings (`tear_pbt`'s runner reads it last).

use std::path::{Path, PathBuf};

use pill_files::ingest::{ingest, IngestError, IngestOptions};
use pill_files::write::{commit_staged, stat_unrestricted, target_unrestricted, CommitOutcome, CommitRequest, StageStore, WriteError};
use pill_sync::codec::{pack, unpack, CodecError, Packing};
use tear_pbt::prelude::*;

use super::{fixed, Scratch};

fn ran<E: std::fmt::Display>(outcome: Result<impl Sized, Box<E>>) {
    if let Err(failure) = outcome {
        panic!("{failure}");
    }
}

/// Chunks of a save (some empty), a chunk said again at a wrong offset
/// before one of them, and whether the client names a wrong hash.
#[test]
fn a_staged_save_is_exactly_the_chunks_it_took() {
    let chunks = gen::vec(gen::vec(gen::u8_range(0..=255), 0..=300), 1..=6);
    let input = gen::tuple((chunks, gen::option(gen::usize_range(0..=5)), gen::bool()));
    let outcome = property(input, |_cx, (chunks, replay_at, wrong_hash): (Vec<Vec<u8>>, Option<usize>, bool)| {
        let scratch = Scratch::new("", "pbt-stage").expect("a scratch folder");
        let whole: Vec<u8> = chunks.concat();
        // The client's hash of what it sends, as the node reads one.
        let source = scratch.join("source.bin");
        std::fs::write(&source, &whole).expect("the source");
        let sha = stat_unrestricted(&source.to_string_lossy()).expect("the source's hash").version.sha256;
        let dst = scratch.join("saved.bin").to_string_lossy().into_owned();
        let target = target_unrestricted(&dst).expect("a target");
        let store = StageStore::new(1 << 20);
        let token = store.begin(&target, "a1").expect("a stage");
        let mut offset = 0u64;
        for (i, chunk) in chunks.iter().enumerate() {
            if replay_at == Some(i) && offset > 0 {
                let again = store.chunk(&token, "a1", offset - 1, chunk);
                prop_assert_eq!(again, Err(WriteError::BadOffset { expected: offset }), "a chunk at {} of a stage at {offset}", offset - 1);
            }
            prop_assert_eq!(store.chunk(&token, "a2", offset, chunk), Err(WriteError::NoStage), "another client's chunk");
            offset += chunk.len() as u64;
            prop_assert_eq!(store.chunk(&token, "a1", offset - chunk.len() as u64, chunk), Ok(offset));
        }
        if wrong_hash {
            let wrong = "0".repeat(64);
            let finished = store.finish(&token, "a1", Some(&wrong));
            prop_assert!(matches!(finished, Err(WriteError::HashMismatch { ref staged }) if *staged == sha), "a wrong hash finished as {finished:?}");
            let commit = commit_staged(&store, CommitRequest::new(target.clone(), token.clone(), "a1", scratch.join("history")));
            prop_assert_eq!(commit.err(), Some(WriteError::NoStage), "a stage dropped for its hash is committed");
            prop_assert!(std::fs::read(&dst).is_err(), "a stage dropped for its hash is in place");
            return;
        }
        let staged = store.finish(&token, "a1", Some(&sha)).expect("the stage finishes against its own hash");
        prop_assert_eq!(staged.received, whole.len() as u64);
        prop_assert_eq!(staged.sha256.as_deref(), Some(sha.as_str()));
        let late = store.chunk(&token, "a1", offset, b"late");
        prop_assert!(matches!(late, Err(WriteError::Refused(_))), "a chunk after finish gave {late:?}");
        let commit = commit_staged(&store, CommitRequest::new(target.clone(), token.clone(), "a1", scratch.join("history")));
        prop_assert!(matches!(commit, Ok(CommitOutcome::Committed { .. })), "the commit gave {commit:?}");
        prop_assert_eq!(std::fs::read(&dst).expect("the file in place"), whole, "what is in place is the chunks taken, in order");
        let again = commit_staged(&store, CommitRequest::new(target, token, "a1", scratch.join("history")));
        prop_assert_eq!(again.err(), Some(WriteError::NoStage), "a committed stage commits again");
    })
    .seed(9)
    .runs(120)
    .slow_case_ms(None)
    .total_generation_timeout_ms(None)
    .run();
    ran(outcome);
}

/// A body packed at any threshold and level unpacks to itself when it
/// fits what the reader allows, and is refused, never inflated past it,
/// when it does not: a deflated frame is no bomb.
#[test]
fn a_frame_never_inflates_past_what_its_reader_allows() {
    let body = gen::vec(gen::u8_range(b'a'..=b'c'), 0..=4096);
    let input = gen::tuple((body, gen::usize_range(0..=1024), gen::u32_range(1..=9), gen::usize_range(0..=4096)));
    let outcome = property(input, |_cx, (body, deflate_over, level, most): (Vec<u8>, usize, u32, usize)| {
        let message = pack(&body, Packing { deflate_over, level });
        match unpack(&message, most) {
            Ok(json) => {
                prop_assert!(body.len() <= most, "{} bytes unpacked past a bound of {most}", body.len());
                prop_assert_eq!(json, body);
            }
            Err(CodecError::TooLarge(bound)) => {
                prop_assert!(body.len() > most, "{} bytes refused under a bound of {most}", body.len());
                prop_assert_eq!(bound, most);
            }
            Err(other) => prop_assert!(false, "a packed body did not unpack: {other}"),
        }
    })
    .seed(9)
    .runs(300)
    .run();
    ran(outcome);
}

/// Every file under `dir`, at any depth.
fn files_under(dir: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut folders = vec![dir.to_path_buf()];
    while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(&folder).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.is_dir() {
                folders.push(path);
            } else {
                found.push(path);
            }
        }
    }
    found.sort();
    found
}

/// An attachment taken in (`pill_files::ingest`): refused when empty or
/// past its cap, with nothing left behind; otherwise its size and SHA-256
/// are its bytes' (hashed as they streamed), it lies at
/// `<uploads>/<sha[0:2]>/<sha>/<one safe name>` holding exactly those
/// bytes, nothing is left in `.incoming`, and the same bytes under the same
/// name taken in again are the same file.
#[test]
fn an_attachment_taken_in_is_its_bytes_once_under_its_hash() {
    let names = gen::one_of([gen::constant("notes.txt"), gen::constant("../../etc/passwd.txt"), gen::constant("a/b\\c.txt"), gen::constant("..")]);
    let input = gen::tuple((gen::vec(gen::u8_range(b'a'..=b'c'), 0..=3000), gen::u64_range(0..=4096), names));
    let outcome = property(input, |_cx, (bytes, max_bytes, name): (Vec<u8>, u64, &str)| {
        let scratch = Scratch::new("", "pbt-ingest").expect("a scratch folder");
        let uploads = scratch.join("uploads");
        let opts = IngestOptions { uploads: &uploads, max_bytes, declared_mime: Some("text/plain"), name: Some(name), id: fixed("att_", 1), runs_at: None, allow_oversized_images: false };
        let first = ingest(&mut bytes.as_slice(), &opts);
        let incoming = uploads.join(".incoming");
        prop_assert!(files_under(&incoming).is_empty(), "{:?} left in .incoming after {first:?}", files_under(&incoming));
        if bytes.is_empty() {
            prop_assert_eq!(first.as_ref().err(), Some(&IngestError::Empty));
            prop_assert!(files_under(&uploads).is_empty(), "an empty attachment left {:?}", files_under(&uploads));
            return;
        }
        if bytes.len() as u64 > max_bytes {
            prop_assert_eq!(first.as_ref().err(), Some(&IngestError::TooLarge { max: max_bytes }));
            prop_assert!(files_under(&uploads).is_empty(), "an attachment past its cap left {:?}", files_under(&uploads));
            return;
        }
        let meta = match first {
            Ok(meta) => meta,
            Err(err) => {
                prop_assert!(false, "{} bytes under a cap of {max_bytes} were refused: {err}", bytes.len());
                return;
            }
        };
        let source = scratch.join("source.bin");
        std::fs::write(&source, &bytes).expect("the source");
        let sha = stat_unrestricted(&source.to_string_lossy()).expect("the source's hash").version.sha256;
        prop_assert_eq!(meta.size, bytes.len() as u64);
        prop_assert_eq!(&meta.sha256, &sha, "the hash taken as the bytes streamed");
        let at = PathBuf::from(&meta.path);
        let root = std::fs::canonicalize(&uploads).expect("the uploads folder");
        let named = at.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        prop_assert!(!named.is_empty() && named != ".." && !named.contains(['/', '\\']), "kept as {named:?}");
        prop_assert_eq!(at.parent().map(Path::to_path_buf), Some(root.join(&sha[..2]).join(&sha)), "kept at {}", at.display());
        prop_assert_eq!(std::fs::read(&at).expect("the file kept"), bytes.clone(), "what is kept is the bytes taken in");
        let again = ingest(&mut bytes.as_slice(), &IngestOptions { id: fixed("att_", 2), ..opts.clone() });
        prop_assert_eq!(again.map(|m| m.path), Ok(meta.path.clone()), "the same bytes under the same name are one file");
        prop_assert_eq!(files_under(&uploads), vec![at], "one file kept, nothing else");
    })
    .seed(9)
    .runs(150)
    .slow_case_ms(None)
    .total_generation_timeout_ms(None)
    .run();
    ran(outcome);
}
