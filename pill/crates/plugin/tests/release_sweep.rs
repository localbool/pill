//! The bundled `github_release` sweep: every built-in that installs from a
//! GitHub release, on every platform it pins, planned by the installer as
//! the hub plans it, its download checked against its pinned SHA-256,
//! unpacked by [`extract_verified_archive`] under the node's caps (what a
//! node's install unpacks to: [`NODE_LIMITS`]), and
//! its program found where the manifest pins it (or, pinning none, by its
//! name). A program released bare (a JAR among them) is one file, never
//! unpacked ([`bare_release`]).
//!
//! Both sweep tests are `#[ignore]`d: they need the releases themselves,
//! fetched beforehand into `PILL_RELEASE_SWEEP_DIR` (named by their
//! SHA-256), so they run only where asked (`scripts/release-sweep.sh`, on
//! Boat):
//!
//! 1. `sweep_plan` writes `plan.json` there: one row per release (the
//!    hub's `InstallStep::Download` asset, its program and platform);
//! 2. the script downloads each row's URL to `<dir>/<sha256>`;
//! 3. `sweep_unpack` unpacks each and finds its program, and the node's own
//!    sweep (`pill-node`, `integrations::tests::release_sweep`) stages each
//!    as an install does.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use pill_plugin::installer::{archive_kind, build_package_install_argv, extract_verified_archive, extract_verified_archive_asset, verify_sha256_bytes, ArchiveLimits, InstallPlan, InstallStrategy, PlatformTarget, RELEASE_DOWNLOAD_CEILING, RELEASE_UNPACK_CEILING};
use pill_plugin::integration::IntegrationManifest;
use serde_json::{json, Value};

/// Every built-in under plugins/integrations/ that installs from a GitHub
/// release, by folder.
fn released() -> Vec<(String, IntegrationManifest)> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins/integrations");
    let mut all: Vec<(String, IntegrationManifest)> = std::fs::read_dir(&root)
        .unwrap()
        .flatten()
        .filter(|entry| entry.path().join("pill-plugin.json").is_file())
        .map(|entry| {
            let folder = entry.file_name().to_string_lossy().into_owned();
            let text = std::fs::read_to_string(entry.path().join("pill-plugin.json")).unwrap();
            let manifest = IntegrationManifest::from_json(&text).unwrap_or_else(|err| panic!("{folder}: {err}"));
            (folder, manifest)
        })
        .filter(|(_, manifest)| manifest.install.as_ref().is_some_and(|spec| spec.strategy == InstallStrategy::GithubRelease))
        .collect();
    all.sort_by(|a, b| a.0.cmp(&b.0));
    all
}

/// What a node's install may unpack a release to (`pill-node`'s
/// `RELEASE_CAPS`): Baku's and Quarto's releases unpack past
/// [`ArchiveLimits::default`]'s 512 MiB.
const NODE_LIMITS: ArchiveLimits = ArchiveLimits { max_total_bytes: 1024 * 1024 * 1024, max_entry_bytes: 512 * 1024 * 1024, max_entries: 20_000 };
/// What a node downloads of a release (`pill-node`'s `DOWNLOAD_MOST`).
const NODE_DOWNLOAD_MOST: u64 = 512 * 1024 * 1024;

/// A plan row's caps as a node holds them (`pill-node`'s `release_caps`):
/// [`NODE_DOWNLOAD_MOST`] and [`NODE_LIMITS`], or the built-in's own
/// (`install.max_download_bytes`, `install.max_unpacked_bytes`), held to
/// the ceilings; each file's cap and the count of files the node's own.
fn node_caps(row: &Value) -> (u64, ArchiveLimits) {
    let download = row["max_download_bytes"].as_u64().map_or(NODE_DOWNLOAD_MOST, |asked| asked.min(RELEASE_DOWNLOAD_CEILING));
    let total = row["max_unpacked_bytes"].as_u64().map_or(NODE_LIMITS.max_total_bytes, |asked| asked.min(RELEASE_UNPACK_CEILING));
    (download, ArchiveLimits { max_total_bytes: total, ..NODE_LIMITS })
}

/// Whether an install's program is a JAR (`pill-node`'s `is_jar`).
fn is_jar(program: &str) -> bool {
    let lower = program.to_ascii_lowercase();
    lower.len() > ".jar".len() && lower.ends_with(".jar")
}

/// What a release is when a node installs it as the one file it is, never
/// unpacked, or `None` for one it unpacks (`pill-node`'s
/// `stage_release_within`): an archive, or any release the manifest pins a
/// path in, which fails to unpack if it is no archive. A JAR with no path
/// pinned is the release itself, though it starts as a zip does; one that
/// starts otherwise is refused. Either is held to a file's cap.
fn bare_release(bytes: &[u8], asset_path: Option<&str>, program: &str, limits: ArchiveLimits) -> Result<Option<&'static str>, String> {
    if asset_path.is_some() {
        return Ok(None);
    }
    let jar = is_jar(program);
    if !jar && archive_kind(bytes).is_some() {
        return Ok(None);
    }
    let most = limits.max_entry_bytes.min(limits.max_total_bytes);
    if bytes.len() as u64 > most {
        return Err(format!("{} bytes, past the {most} a node installs as one file", bytes.len()));
    }
    if jar && !bytes.starts_with(b"PK\x03\x04") {
        return Err(format!("not a JAR, as {program} says it is"));
    }
    Ok(Some(if jar { "a bare JAR" } else { "a bare program" }))
}

fn sweep_dir() -> PathBuf {
    PathBuf::from(std::env::var("PILL_RELEASE_SWEEP_DIR").expect("PILL_RELEASE_SWEEP_DIR names the sweep's folder"))
}

/// One row per release, as the hub's planner (`integrations::plan_install`)
/// makes it: the program (`binary_name`, else `runtime.command`) and, per
/// platform, the URL, SHA-256 and program's path in the archive.
fn plan() -> Vec<Value> {
    let mut rows = Vec::new();
    for (folder, manifest) in released() {
        let spec = manifest.install.as_ref().unwrap();
        let program = manifest.binary_name.clone().or_else(|| manifest.runtime.command.clone());
        for target in PlatformTarget::ALL {
            if !spec.download_urls.contains_key(&target) {
                continue;
            }
            match build_package_install_argv(spec, target, Path::new("/install")) {
                Ok(InstallPlan::Download { url, sha256, asset_pattern, .. }) => rows.push(json!({
                    "folder": folder, "id": manifest.id, "version": spec.version, "program": program,
                    "target": target.as_str(), "url": url, "sha256": sha256, "asset_path": asset_pattern,
                    "max_download_bytes": spec.max_download_bytes, "max_unpacked_bytes": spec.max_unpacked_bytes,
                })),
                Ok(other) => panic!("{folder} {target}: planned as {other:?}, not a download"),
                Err(err) => panic!("{folder} {target}: {err}"),
            }
        }
    }
    rows
}

#[test]
#[ignore = "writes the release sweep's plan: scripts/release-sweep.sh"]
fn sweep_plan() {
    let rows = plan();
    let folders: BTreeSet<&str> = rows.iter().filter_map(|row| row["folder"].as_str()).collect();
    println!("{} releases across {} built-ins", rows.len(), folders.len());
    let dir = sweep_dir();
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("plan.json"), serde_json::to_vec_pretty(&rows).unwrap()).unwrap();
}

/// The shallowest regular file named `program` (or `program.exe` for
/// Windows) under `root`, never through a link, as the node finds one.
fn found_by_name(root: &Path, program: &str, windows: bool) -> Result<PathBuf, String> {
    let names: Vec<String> = if windows { vec![program.to_owned(), format!("{program}.exe")] } else { vec![program.to_owned()] };
    let mut found: Vec<(usize, PathBuf)> = Vec::new();
    let mut folders = vec![(root.to_path_buf(), 0usize)];
    while let Some((folder, depth)) = folders.pop() {
        if depth > 8 {
            continue;
        }
        for entry in std::fs::read_dir(&folder).map_err(|err| err.to_string())?.flatten() {
            let meta = std::fs::symlink_metadata(entry.path()).map_err(|err| err.to_string())?;
            if meta.is_dir() {
                folders.push((entry.path(), depth + 1));
            } else if meta.is_file() && names.iter().any(|name| entry.file_name().to_str() == Some(name)) {
                found.push((depth, entry.path()));
            }
        }
    }
    found.sort();
    match found.as_slice() {
        [] => Err(format!("holds no {program}")),
        [(depth, a), (next, b), ..] if depth == next => Err(format!("holds two {program} as shallow: {} and {}", a.display(), b.display())),
        [(_, at), ..] => Ok(at.clone()),
    }
}

#[test]
#[ignore = "needs the releases fetched: scripts/release-sweep.sh"]
fn sweep_unpack() {
    let dir = sweep_dir();
    let rows: Vec<Value> = serde_json::from_slice(&std::fs::read(dir.join("plan.json")).unwrap()).unwrap();
    let mut failed = Vec::new();
    for row in &rows {
        let text = |key: &str| row[key].as_str().unwrap_or_default().to_owned();
        let (folder, target, sha256, version, id) = (text("folder"), text("target"), text("sha256"), text("version"), text("id"));
        let label = format!("{folder} {target}");
        let outcome = (|| -> Result<String, String> {
            let bytes = std::fs::read(dir.join(&sha256)).map_err(|err| format!("not downloaded: {err}"))?;
            verify_sha256_bytes(&bytes, &sha256).map_err(|err| err.to_string())?;
            let (download_most, limits) = node_caps(row);
            if bytes.len() as u64 > download_most {
                return Err(format!("{} bytes, past the {download_most} a node downloads", bytes.len()));
            }
            if let Some(bare) = bare_release(&bytes, row["asset_path"].as_str(), &text("program"), limits)? {
                return Ok(format!("{bare}, {} bytes", bytes.len()));
            }
            let kind = archive_kind(&bytes).ok_or("not an archive")?;
            let root = tempdir(&format!("{folder}-{target}"));
            let result = match row["asset_path"].as_str() {
                Some(asset) => extract_verified_archive_asset(&root, &id, &version, "pkg", &bytes, &sha256, asset, limits)
                    .map(|(_, program)| format!("{kind}: {asset}, {} bytes", std::fs::metadata(&program).map(|meta| meta.len()).unwrap_or(0)))
                    .map_err(|err| format!("{kind}: {err}")),
                None => {
                    let program = row["program"].as_str().ok_or("names no program")?;
                    extract_verified_archive(&root, &id, &version, "pkg", &bytes, &sha256, limits).map_err(|err| format!("{kind}: {err}")).and_then(|extracted| {
                        found_by_name(&extracted, program, target.starts_with("windows")).map(|at| format!("{kind}: found {}", at.strip_prefix(&extracted).unwrap_or(&at).display())).map_err(|err| format!("{kind}: {err}"))
                    })
                }
            };
            let _ = std::fs::remove_dir_all(&root);
            result
        })();
        match outcome {
            Ok(said) => println!("PASS {label}: {said}"),
            Err(why) => {
                println!("FAIL {label}: {why}");
                failed.push(format!("{label}: {why}"));
            }
        }
    }
    println!("{} of {} releases pass", rows.len() - failed.len(), rows.len());
    assert!(failed.is_empty(), "{} releases fail:\n{}", failed.len(), failed.join("\n"));
}

/// A JAR released bare is one file, as a node installs it, though it starts
/// as a zip does; a zip of any other program, or one the manifest pins a
/// JAR's path in, is still unpacked.
#[test]
fn a_bare_jar_is_one_file_and_an_archive_is_unpacked() {
    let zip = b"PK\x03\x04 a zip, or a JAR";
    let jar = "Mustang-CLI-2.27.0.jar";
    assert!(archive_kind(zip).is_some(), "a JAR is a zip");
    assert_eq!(bare_release(zip, None, jar, NODE_LIMITS), Ok(Some("a bare JAR")));
    assert_eq!(bare_release(zip, None, "TOOL.JAR", NODE_LIMITS), Ok(Some("a bare JAR")));
    // Archives: a JAR at a pinned path, and programs that are no JAR.
    assert_eq!(bare_release(zip, Some("lib/tool.jar"), "tool.jar", NODE_LIMITS), Ok(None));
    assert_eq!(bare_release(b"\x1f\x8b a tar.gz", Some("lib/tool.jar"), "tool.jar", NODE_LIMITS), Ok(None));
    for program in ["tool", ".jar", "tool.jar.sh"] {
        assert_eq!(bare_release(zip, None, program, NODE_LIMITS), Ok(None), "{program}");
    }
    assert_eq!(bare_release(b"\x7fELF", None, "tool", NODE_LIMITS), Ok(Some("a bare program")));
    // Said to be a bare JAR, but none: an empty zip's first bytes, too.
    for other in [&b"\x7fELF"[..], b"\x1f\x8b a tar.gz", b"PK\x05\x06", b""] {
        assert!(bare_release(other, None, jar, NODE_LIMITS).unwrap_err().contains("not a JAR"));
    }
    // Held to a file's cap and the whole's, whichever is less.
    let size = zip.len() as u64;
    for (max_entry_bytes, max_total_bytes, fits) in [(size, size, true), (size - 1, size, false), (size, size - 1, false)] {
        let limits = ArchiveLimits { max_entry_bytes, max_total_bytes, ..NODE_LIMITS };
        assert_eq!(bare_release(zip, None, jar, limits).is_ok(), fits);
    }
}

/// A bare program that is no JAR is held to a file's cap and the whole's,
/// whichever is less, as a node holds it.
#[test]
fn a_bare_program_is_held_to_a_files_cap() {
    let elf = b"\x7fELF a program";
    let size = elf.len() as u64;
    for (max_entry_bytes, max_total_bytes, fits) in [(size, size, true), (size - 1, size, false), (size, size - 1, false)] {
        let limits = ArchiveLimits { max_entry_bytes, max_total_bytes, ..NODE_LIMITS };
        let said = bare_release(elf, None, "tool", limits);
        if fits {
            assert_eq!(said, Ok(Some("a bare program")));
        } else {
            assert!(said.unwrap_err().contains("a node installs as one file"));
        }
    }
}

/// A release the manifest pins a path in is always unpacked, as a node
/// unpacks it: one that is no archive never passes as a bare program (or
/// JAR), so the sweep refuses it as "not an archive".
#[test]
fn a_pinned_path_in_no_archive_is_refused() {
    for bytes in [&b"\x7fELF a program"[..], b"#!/bin/sh\n", b""] {
        assert_eq!(archive_kind(bytes), None);
        for (asset, program) in [("bin/tool", "tool"), ("lib/tool.jar", "tool.jar")] {
            assert_eq!(bare_release(bytes, Some(asset), program, NODE_LIMITS), Ok(None), "{asset}");
        }
    }
}

fn tempdir(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("pill-release-sweep-{label}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}
