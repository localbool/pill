//! A folder packed for a sandbox job, through a real node: the hub's pack
//! runs on the node as a job of the hub's own and says one line; the
//! archive it wrote in the thread's own folder of archives in the node's
//! state (`sandbox-packs/<thread>`: never the folder the thread works in,
//! nor its own folder under `threads`) is read back, for that thread
//! alone, a piece at a time
//! with `ReadFile` orders, whole, its size and SHA-256 as the pack said,
//! though it is several MiB (a job's output on the node's line holds only
//! `JOB_HELD` of what it prints, so it could never carry it); and the hub's
//! clean-up removes it.
//!
//! The node's own program packs it, never through a link: a folder swapped
//! for one between the listing and the packing sends nothing from outside.
//!
//! Run with `cargo test -p pill-node --test sandbox_pack`.

mod common;

use std::io::Read;
use std::time::Duration;

use common::*;
use pill_proto::sandbox_jobs::{pack_clean_line, pack_line, pack_said};
use pill_proto::wire::{HubFrame, JobOutKind, JobStream, ReadFile, RunJob};
use pill_proto::{IdGen, JobId};
use sha2::Digest;

const SOON: Duration = Duration::from_secs(60);
const STAND_IN: &str = "mock";

/// Bytes no compressor shrinks.
fn noise(len: usize, mut seed: u64) -> Vec<u8> {
    (0..len)
        .map(|_| {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (seed >> 33) as u8
        })
        .collect()
}

/// Runs a command on the node as the hub runs one for a thread, and waits
/// for its end: what it printed on stdout and stderr, and its exit code.
async fn run(hub: &Hub, thread: &pill_proto::ThreadId, command: String) -> (String, String, Option<i32>) {
    let job: JobId = IdGen::new().id(now_ms());
    assert!(hub.send(&HubFrame::RunJob(RunJob { job: job.clone(), thread: thread.clone(), command, isolated: false, env: Default::default(), folder: None, remote: false })));
    let wanted = job.clone();
    hub.wait("the command's end", SOON, move |seen| {
        let mine: Vec<_> = seen.job_out.iter().filter(|o| o.job == wanted).collect();
        let end = mine.iter().find_map(|o| match &o.out {
            JobOutKind::Ended { exit_code, .. } => Some(*exit_code),
            JobOutKind::Failed { reason } => panic!("the command failed: {reason}"),
            _ => None,
        })?;
        let text = |want: JobStream| mine.iter().filter_map(|o| match &o.out {
            JobOutKind::Printed { stream, text } if *stream == want => Some(text.as_str()),
            _ => None,
        }).collect::<String>();
        Some((text(JobStream::Stdout), text(JobStream::Stderr), end))
    })
    .await
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_folder_of_several_mib_is_packed_on_the_node_and_read_back_whole() {
    let scratch = Scratch::new("sandbox-pack");
    let work = scratch.dir.join("work");
    std::fs::create_dir_all(work.join("src")).unwrap();
    let big = noise(5 * 1024 * 1024 + 4321, 11);
    std::fs::write(work.join("src/big.bin"), &big).unwrap();
    std::fs::write(work.join("src/lib.rs"), "pub fn answer() -> u32 { 42 }\n").unwrap();
    std::fs::create_dir_all(work.join(".ssh")).unwrap();
    std::fs::write(work.join(".ssh/id_ed25519"), "a key").unwrap();
    let hub = Hub::start().await;
    let mut node = NodeProcess::start(&scratch.dir, &hub.address(), free_port(), &[]);
    hub.hellos(1, SOON).await;
    let thread = hub.create("Build", STAND_IN).await;

    // The node gives its jobs its own program to pack with.
    #[cfg(unix)]
    {
        let (packer, err, code) = run(&hub, &thread, format!("printf %s \"${}\"", pill_proto::sandbox_jobs::SANDBOX_PACKER_VAR)).await;
        assert_eq!(code, Some(0), "{err}");
        assert_eq!(std::fs::canonicalize(packer).unwrap(), std::fs::canonicalize(env!("CARGO_BIN_EXE_pill-node")).unwrap());
    }

    let archive = "sandbox-test.tgz";
    let (out, err, code) = run(&hub, &thread, pack_line(Some(&work.to_string_lossy()), thread.as_str(), archive)).await;
    assert_eq!(code, Some(0), "{err}");
    let (size, sha, path) = pack_said(&out).unwrap_or_else(|| panic!("the pack said no archive: {out} / {err}"));
    assert!(size > 4 * 256 * 1024, "past what a job's output on the line holds: {size}");
    assert!(path.ends_with(&format!("/sandbox-packs/{thread}/{archive}")), "in the node's own folder of archives for the thread: {path}");
    let real = std::fs::canonicalize(&path).unwrap();
    let real_of = |p: std::path::PathBuf| std::fs::canonicalize(&p).unwrap_or(p);
    assert_eq!(real, real_of(node.data.join("sandbox-packs").join(thread.as_str()).join(archive)), "in this node's own folder of archives for the thread");
    assert!(!real.starts_with(real_of(node.data.join("threads"))), "never in a thread's folder in the node's state: {path}");
    assert!(!real.starts_with(real_of(work.clone())), "never in the folder packed: {path}");

    // Read back a piece at a time, as the hub does, for the thread.
    let mut got = Vec::new();
    let mut n = 0;
    while (got.len() as u64) < size {
        n += 1;
        let id = format!("pull-{n}");
        let order = ReadFile { id: id.clone(), path: path.clone(), within: Vec::new(), offset: got.len() as u64, length: Some(1024 * 1024), thread: Some(thread.clone()), unrestricted: false, allowed_threads: None, ..ReadFile::default() };
        assert!(hub.send(&HubFrame::ReadFile(order)));
        let piece = hub.wait("a piece", SOON, |seen| seen.file_pieces.get(&id).cloned()).await;
        assert_eq!(piece.error, None);
        assert_eq!(piece.size, size);
        let bytes = match (piece.text, piece.base64) {
            (Some(text), _) => text.into_bytes(),
            (None, Some(b64)) => decode_b64(&b64),
            (None, None) => Vec::new(),
        };
        assert_eq!(bytes.len() as u64, piece.length);
        assert!(!bytes.is_empty());
        got.extend(bytes);
    }
    assert!(n >= 5, "read in pieces: {n}");
    // Another thread never reads it.
    let other = hub.create("Other", STAND_IN).await;
    let order = ReadFile { id: "pull-other".into(), path: path.clone(), within: Vec::new(), offset: 0, length: Some(1024), thread: Some(other.clone()), unrestricted: false, allowed_threads: None, ..ReadFile::default() };
    assert!(hub.send(&HubFrame::ReadFile(order)));
    let piece = hub.wait("another thread's read", SOON, |seen| seen.file_pieces.get("pull-other").cloned()).await;
    assert!(piece.error.as_deref().is_some_and(|why| why.contains("not inside a place this request may read")), "another thread read it, or was refused for another reason: {piece:?}");
    assert_eq!(got.len() as u64, size);
    let hex: String = sha2::Sha256::digest(&got).iter().map(|b| format!("{b:02x}")).collect();
    assert_eq!(hex, sha, "it arrived whole");

    // What it holds: the folder, byte for byte, never its keys.
    let mut names = Vec::new();
    let mut found = None;
    let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(&got[..]));
    for entry in tar.entries().unwrap() {
        let mut entry = entry.unwrap();
        let name = entry.path().unwrap().to_string_lossy().trim_start_matches("./").to_owned();
        if name == "src/big.bin" {
            let mut bytes = Vec::new();
            entry.read_to_end(&mut bytes).unwrap();
            found = Some(bytes);
        }
        names.push(name);
    }
    names.sort();
    assert_eq!(names, ["src/big.bin", "src/lib.rs"]);
    assert!(found.unwrap() == big, "the file arrived byte for byte");

    // The hub's clean-up removes it.
    let (_, err, code) = run(&hub, &thread, pack_clean_line(archive)).await;
    assert_eq!(code, Some(0), "{err}");
    assert!(!std::path::Path::new(&path).exists());
    node.stop();
}

/// Packs `<scratch>/work` as a node does, by the node's own program
/// (`packer`) or as on a node from before, with an `awk` that meddles: once
/// the names are listed (the listing's last command) and before any is
/// packed, `then` runs in `work`.
#[cfg(unix)]
fn pack_meddled(scratch: &std::path::Path, packer: bool, then: &str) -> (Option<i32>, String, Vec<(String, String)>) {
    // Only the listing's own `awk` is given `P`.
    pack_with(scratch, packer, "awk", &format!("awk \"$@\"; r=$?\nif [ -n \"$P\" ]; then cd \"$WORK\" && {{ {then}; }}; fi\nexit $r"))
}

/// As [`pack_meddled`], `script` run in the place of the pack's `tool` (which
/// it runs itself by that name), `$WORK` the folder packed. What the pack
/// exited with, what it said on stderr, and what it sent: each name with its
/// text.
#[cfg(unix)]
fn pack_with(scratch: &std::path::Path, packer: bool, tool: &str, script: &str) -> (Option<i32>, String, Vec<(String, String)>) {
    use pill_proto::sandbox_jobs::{SANDBOX_PACKER_VAR, SANDBOX_PACKS_DIR, SANDBOX_PACKS_VAR, THREAD_STATE_VAR, sh_quote};
    const THREAD: &str = "thr_01JD0000000000000000000001";
    let (bin, home, data, work) = (scratch.join("bin"), scratch.join("home"), scratch.join("node"), scratch.join("work"));
    for dir in [&bin, &home] {
        std::fs::create_dir_all(dir).unwrap();
    }
    let path = std::env::var("PATH").unwrap();
    let script = format!("#!/bin/sh\nPATH={}\nWORK={}\n{script}\n", sh_quote(&path), sh_quote(&work.to_string_lossy()));
    // Written by a program of its own, so no other test's child holds it open
    // to write as it is run.
    let wrote = std::process::Command::new("sh").args(["-c", "printf '%s' \"$1\" > \"$2\" && chmod 755 \"$2\"", "sh", &script]).arg(bin.join(tool)).status().unwrap();
    assert!(wrote.success());
    let mut sh = std::process::Command::new("sh");
    sh.arg("-c").arg(pack_line(Some(&work.to_string_lossy()), THREAD, "sandbox-test.tgz")).current_dir(&home);
    sh.env("HOME", &home).env("PATH", format!("{}:{path}", bin.display())).env_remove(SANDBOX_PACKER_VAR);
    sh.env(THREAD_STATE_VAR, data.join("threads").join(THREAD)).env(SANDBOX_PACKS_VAR, data.join(SANDBOX_PACKS_DIR).join(THREAD));
    if packer {
        sh.env(SANDBOX_PACKER_VAR, env!("CARGO_BIN_EXE_pill-node"));
    }
    let out = sh.output().unwrap();
    let mut sent = Vec::new();
    if let Some((_, _, archive)) = pack_said(&String::from_utf8_lossy(&out.stdout)) {
        let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(std::fs::File::open(archive).unwrap()));
        for entry in tar.entries().unwrap() {
            let mut entry = entry.unwrap();
            let name = entry.path().unwrap().to_string_lossy().trim_start_matches("./").to_owned();
            let mut text = String::new();
            entry.read_to_string(&mut text).unwrap();
            sent.push((name, text));
        }
    }
    sent.sort();
    (out.status.code(), String::from_utf8_lossy(&out.stderr).into_owned(), sent)
}

/// A folder to pack, and one outside it with a file of the same name.
#[cfg(unix)]
fn work_and_outside(name: &str) -> Scratch {
    let scratch = Scratch::new(name);
    for (at, text) in [("work/a.txt", "a"), ("work/sub/f.txt", "inside"), ("outside/f.txt", "OUTSIDE")] {
        let at = scratch.dir.join(at);
        std::fs::create_dir_all(at.parent().unwrap()).unwrap();
        std::fs::write(at, text).unwrap();
    }
    scratch
}

/// Another writer of the folder (an Isolated VM's guest) swaps a folder in it
/// for a link once the names are listed. The node's program sends nothing
/// from where it leads; `tar`, on a node from before, does, which shows the
/// swap lands in the window it is for.
#[cfg(unix)]
#[test]
fn a_folder_swapped_for_a_link_after_the_listing_sends_nothing_from_outside() {
    let packed = |packer: bool| {
        let scratch = work_and_outside("sandbox-pack-swap");
        let (code, err, sent) = pack_meddled(&scratch.dir, packer, "mv sub moved && ln -s ../outside sub");
        assert_eq!(code, Some(0), "{err}");
        (err, sent)
    };
    let own = |all: &[(&str, &str)]| all.iter().map(|(n, t)| ((*n).to_owned(), (*t).to_owned())).collect::<Vec<_>>();
    assert_eq!(packed(false).1, own(&[("a.txt", "a"), ("sub/f.txt", "OUTSIDE")]));
    // And it says so, for the hub to say.
    let (err, sent) = packed(true);
    assert_eq!(sent, own(&[("a.txt", "a")]));
    assert_eq!(err, "pill-node: 1 file was not sent, reached through a link or no longer a file: ./sub/f.txt\n");
}

/// A file added to as the node's program reads it: the pack exits as one to
/// be tried again, says which file in `tar`'s words, and sends nothing.
#[cfg(unix)]
#[test]
fn a_file_changed_as_the_nodes_program_reads_it_is_a_pack_to_try_again() {
    let scratch = work_and_outside("sandbox-pack-changed");
    std::fs::remove_dir_all(scratch.dir.join("work/sub")).unwrap();
    std::fs::remove_file(scratch.dir.join("work/a.txt")).unwrap();
    std::fs::write(scratch.dir.join("work/big.bin"), noise(8 * 1024 * 1024, 5)).unwrap();
    // The archive goes through `head -c`. Its first byte comes with the file
    // half read: far more than a pipe holds is still to come, and waits.
    let head = "[ \"$1\" = -c ] || exec head \"$@\"\nfirst=$(mktemp) && dd bs=1 count=1 of=\"$first\" 2> /dev/null && printf more >> \"$WORK/big.bin\" && { cat \"$first\" -; rm -f \"$first\"; } | head \"$@\"";
    let (code, err, sent) = pack_with(&scratch.dir, true, "head", head);
    assert_eq!((code, sent), (Some(pill_proto::sandbox_jobs::PACK_FILE_CHANGED), Vec::new()), "{err}");
    assert_eq!(err, "pill-node: ./big.bin: file changed as we read it\n");
    let packs = scratch.dir.join("node").join(pill_proto::sandbox_jobs::SANDBOX_PACKS_DIR).join("thr_01JD0000000000000000000001");
    assert_eq!(std::fs::read_dir(packs).unwrap().count(), 0);
}

/// The node's program sends what `tar` does of a folder left alone, and a
/// pack it fails leaves no archive.
#[cfg(unix)]
#[test]
fn the_nodes_program_packs_as_tar_does_and_a_failed_pack_sends_nothing() {
    let scratch = work_and_outside("sandbox-pack-same");
    std::os::unix::fs::symlink("../outside/f.txt", scratch.dir.join("work/link")).unwrap();
    let (code, err, by_tar) = pack_meddled(&scratch.dir, false, ":");
    assert_eq!(code, Some(0), "{err}");
    let (code, err, by_node) = pack_meddled(&scratch.dir, true, ":");
    assert_eq!(code, Some(0), "{err}");
    assert_eq!(by_node, by_tar);
    assert_eq!(by_node.len(), 3, "{by_node:?}");

    let (code, err, sent) = pack_meddled(&scratch.dir, true, "rm a.txt");
    assert_eq!((code, sent), (Some(1), Vec::new()), "{err}");
    assert!(err.contains("a.txt"), "{err}");
    let packs = scratch.dir.join("node").join(pill_proto::sandbox_jobs::SANDBOX_PACKS_DIR).join("thr_01JD0000000000000000000001");
    assert_eq!(std::fs::read_dir(packs).unwrap().count(), 0);
}

fn decode_b64(text: &str) -> Vec<u8> {
    let value = |c: u8| match c {
        b'A'..=b'Z' => c - b'A',
        b'a'..=b'z' => c - b'a' + 26,
        b'0'..=b'9' => c - b'0' + 52,
        b'+' => 62,
        _ => 63,
    };
    let mut out = Vec::new();
    let (mut acc, mut bits) = (0u32, 0);
    for c in text.bytes().filter(|c| *c != b'=') {
        acc = (acc << 6) | u32::from(value(c));
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    out
}
