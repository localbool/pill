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
