//! Shell updates: rare, and nothing to look at. At most once a day the
//! signed manifest of the shell's channel ([`release_channel`]:
//! `PILL_RELEASE_CHANNEL`, `stable` unless said) is fetched and checked as
//! every install checks it ([`pill_release::TrustState`], kept in the app's
//! data folder: signature by that channel's own root, channel, expiry,
//! sequence, no downgrade). A newer desktop build for this
//! system is downloaded, its size and SHA-256 checked, and staged under
//! `shell-update/<version>/`. It replaces the app after the next quit:
//!
//! - macOS: a small helper waits for the app to exit, then swaps `Pill.app`
//!   for the staged one (renames on one volume).
//! - Linux AppImage: the same helper swaps the file `$APPIMAGE` names.
//! - Linux .deb and .rpm: left staged; their package manager updates them.
//!
//! The old app is kept beside the new one (`.<name>.pill-old`) until the new
//! one's first launch has its hub up and through the watchdog's probation
//! (a new hub runs on probation after a snapshot of its databases). If it
//! does not come up, the old app is put back and started again; the
//! watchdog has put the databases back already.
//!
//! The hub, its node and the web app update apart from this (Settings, the
//! hub's own updates): the shell only changes when its WebView side does.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use pill_release::manifest::{this_arch, this_os};
use pill_release::trust::{sha256_file, verify_file, write_atomic};
use pill_release::{Artifact, Check, Manifest, TrustState, Version};

/// Where each channel's manifest is published (`channels/<channel>.json`).
pub const RELEASES_BASE: &str = "https://releases.pill.dev";
/// The channel the shell follows unless `PILL_RELEASE_CHANNEL` says another.
pub const DEFAULT_CHANNEL: &str = pill_release::keys::STABLE_CHANNEL;
pub const EVERY: u64 = 86_400;
/// The largest manifest read: it is a page of text.
const MANIFEST_MAX: u64 = 1 << 20;

/// The shell's own version.
pub fn current() -> &'static str {
    option_env!("PILL_DESKTOP_VERSION").unwrap_or(env!("CARGO_PKG_VERSION"))
}

/// The release channel the shell takes updates from: `PILL_RELEASE_CHANNEL`,
/// `stable` unless said. A channel this build has no root for is an error,
/// never a fallback to another channel.
pub fn release_channel() -> Result<String, String> {
    channel_from(std::env::var("PILL_RELEASE_CHANNEL").ok().as_deref())
}

/// [`release_channel`] of a given setting.
pub fn channel_from(given: Option<&str>) -> Result<String, String> {
    let channel = given.map(str::trim).filter(|c| !c.is_empty()).unwrap_or(DEFAULT_CHANNEL);
    if !pill_release::keys::CHANNELS.contains(&channel) {
        return Err(format!("PILL_RELEASE_CHANNEL `{channel}` is not one of {}", pill_release::keys::CHANNELS.join(", ")));
    }
    Ok(channel.to_owned())
}

/// The manifest of `channel`'s newest release.
pub fn channel_url(channel: &str) -> String {
    format!("{RELEASES_BASE}/channels/{channel}.json")
}

/// Whether a check is due: none yet, a day since the last, or a clock that
/// went back.
pub fn due(last: Option<u64>, now: u64) -> bool {
    match last {
        None => true,
        Some(last) => now < last || now - last >= EVERY,
    }
}

/// The desktop build for a system: its own arch, else macOS's universal one.
pub fn pick<'a>(manifest: &'a Manifest, os: &str, arch: &str) -> Option<&'a Artifact> {
    manifest.artifact(os, arch, "desktop").or_else(|| (os == "macos").then(|| manifest.artifact("macos", "universal", "desktop")).flatten())
}

#[derive(Debug, PartialEq, Eq)]
pub enum Decision {
    UpToDate,
    Stage(Artifact),
}

/// The check, without the network: the manifest's bytes and signature
/// against the kept state, for `channel` alone (its own root, its own
/// sequence floor).
#[allow(clippy::too_many_arguments)]
pub fn decide(state: &TrustState, channel: &str, bytes: &[u8], sig: &str, now: u64, current: &str, os: &str, arch: &str) -> Result<(Manifest, Decision), pill_release::Error> {
    let manifest = state.verify(bytes, &[sig.to_owned()], &Check { channel, now, current: Some(current), allow_downgrade: false })?;
    if Version::parse(&manifest.version)? <= Version::parse(current)? {
        return Ok((manifest, Decision::UpToDate));
    }
    let artifact = pick(&manifest, os, arch).cloned().ok_or_else(|| pill_release::Error::Malformed(format!("release {} has no desktop build for {os} {arch}", manifest.version)))?;
    Ok((manifest, Decision::Stage(artifact)))
}

fn now_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// The `User-Agent` the shell sends where releases are published (the
/// channel manifests and the desktop builds): `pill-desktop/<version>`, the
/// release alone, as `pill-hub` sends its own (`release_user_agent` in
/// `crates/hub/src/release.rs`, the same rules). A leading `v` or `V` goes,
/// build metadata (`+…`) is dropped, and so is a commit in the pre-release
/// (12 or more hex digits, either case, `git describe`'s `g` before them or
/// not) with everything after it, a `.dirty` behind it too. A pre-release
/// that names no such commit (`-dirty`, `-abc1234`) is kept as it is. A
/// version that is no release's sends `pill-desktop` alone.
pub fn release_user_agent(version: &str) -> String {
    let version = version.trim().trim_start_matches(['v', 'V']).trim();
    let release = version.split_once('+').map_or(version, |(release, _)| release).trim();
    // A commit left in a pre-release (`0.2.0-1a2b3c4d5e6f.dirty`,
    // `0.2.0-rc.1-1a2b3c4d5e6f`): it and all after it go.
    let release = match release.split_once('-') {
        Some((core, pre)) => match without_commit(pre) {
            "" => core.to_owned(),
            pre => format!("{core}-{pre}"),
        },
        None => release.to_owned(),
    };
    let token = !release.is_empty() && release.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-');
    if token && Version::parse(&release).is_ok() {
        format!("pill-desktop/{release}")
    } else {
        "pill-desktop".to_owned()
    }
}

/// A pre-release up to the first commit it names, and the `.` or `-`
/// before it: `rc.1-1a2b3c4d5e6f.dirty` is `rc.1`.
fn without_commit(pre: &str) -> &str {
    let mut start: usize = 0;
    for part in pre.split(['.', '-']) {
        if looks_like_commit(part) {
            return &pre[..start.saturating_sub(1)];
        }
        start += part.len() + 1;
    }
    pre
}

/// A commit as a build names one (`--short=12`) or longer: 12 or more hex
/// digits, either case, `git describe`'s `g` before them or not.
fn looks_like_commit(part: &str) -> bool {
    let hex = part.strip_prefix('g').unwrap_or(part);
    hex.len() >= 12 && hex.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Every request to the release mirror (manifests, signatures, builds)
/// carries [`release_user_agent`] of [`current`].
fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new().user_agent(&release_user_agent(current())).timeout_connect(Duration::from_secs(20)).timeout_read(Duration::from_secs(60)).redirects(5).https_only(true).build()
}

fn get(url: &str, max: u64) -> Result<Vec<u8>, String> {
    if !url.starts_with("https://") {
        return Err(format!("{url} is not https"));
    }
    let resp = agent().get(url).call().map_err(|e| format!("{url}: {e}"))?;
    let mut out = Vec::new();
    resp.into_reader().take(max + 1).read_to_end(&mut out).map_err(|e| format!("{url}: {e}"))?;
    if out.len() as u64 > max {
        return Err(format!("{url} is larger than {max} bytes"));
    }
    Ok(out)
}

fn download(url: &str, to: &Path, size: u64) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err(format!("{url} is not https"));
    }
    let resp = agent().get(url).call().map_err(|e| format!("{url}: {e}"))?;
    let mut file = std::fs::File::create(to).map_err(|e| e.to_string())?;
    std::io::copy(&mut resp.into_reader().take(size + 1), &mut file).map_err(|e| format!("{url}: {e}"))?;
    file.sync_all().map_err(|e| e.to_string())
}

pub fn folder(data: &Path) -> PathBuf {
    data.join("shell-update")
}

/// The env that turns the hub's own release checks off (`0`), which turns
/// the shell's off too: one variable quiets both during a benchmark or an
/// offline run.
pub const RELEASE_CHECK_MS_ENV: &str = "PILL_HUB_RELEASE_CHECK_MS";

/// Whether [`RELEASE_CHECK_MS_ENV`]'s value turns background checks off:
/// a number that is 0, read as `pill-hub` reads it (trimmed, a `u64`), so
/// `0`, ` 0 ` and `00` do and nothing else (unset, empty, another number,
/// a word) does.
pub fn background_checks_disabled(given: Option<&str>) -> bool {
    given.and_then(|value| value.trim().parse::<u64>().ok()) == Some(0)
}

/// Runs a due check in the background; failures go to the log only. With
/// `PILL_HUB_RELEASE_CHECK_MS=0`, none: no thread, nothing fetched.
pub fn check_in_background(data: PathBuf) {
    if background_checks_disabled(std::env::var(RELEASE_CHECK_MS_ENV).ok().as_deref()) {
        return;
    }
    std::thread::spawn(move || {
        let checked = release_channel().and_then(|channel| check(&data, &channel, &channel_url(&channel)));
        if let Err(err) = checked {
            eprintln!("pill-desktop: shell update: {err}");
        }
    });
}

pub fn check(data: &Path, channel: &str, url: &str) -> Result<(), String> {
    let pinned = pill_release::keys::pinned_root_for(channel).map_err(|e| e.to_string())?;
    let dir = folder(data);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let now = now_secs();
    // Each channel's own day: a switch of tracks looks at once.
    let last_check = dir.join(last_check_file(channel));
    let last = std::fs::read_to_string(&last_check).ok().and_then(|t| t.trim().parse().ok());
    if !due(last, now) {
        return Ok(());
    }
    // Kept before the fetch: a mirror that fails is not asked again today.
    write_atomic(&last_check, format!("{now}\n").as_bytes()).map_err(|e| e.to_string())?;
    let state_path = dir.join("trust.json");
    // The channel's own root, reconciled with its own pin.
    let mut state = TrustState::load_channel_with(&state_path, channel, &pinned).map_err(|e| e.to_string())?;
    let bytes = get(url, MANIFEST_MAX)?;
    let sig = String::from_utf8(get(&format!("{url}.sig"), MANIFEST_MAX)?).map_err(|_| "the signature is not text")?;
    let (manifest, decision) = decide(&state, channel, &bytes, &sig, now, current(), this_os(), this_arch()).map_err(|e| format!("refused: {e} [{}]", e.code()))?;
    if let Decision::Stage(artifact) = decision {
        stage(&dir, channel, &manifest.version, &artifact)?;
    }
    state.accept(&manifest, &bytes);
    state.save(&state_path).map_err(|e| e.to_string())
}

/// When `channel` was last checked: `last-check` for `stable` (as it
/// always was), `last-check-<channel>` for another.
fn last_check_file(channel: &str) -> String {
    if channel == pill_release::keys::STABLE_CHANNEL {
        "last-check".into()
    } else {
        format!("last-check-{channel}")
    }
}

fn stage(dir: &Path, channel: &str, version: &str, artifact: &Artifact) -> Result<(), String> {
    let at = dir.join(version);
    if at.join("ready.json").is_file() {
        return Ok(());
    }
    std::fs::create_dir_all(&at).map_err(|e| e.to_string())?;
    let file = at.join(&artifact.name);
    let part = at.join(format!("{}.part", artifact.name));
    let mut last_err = String::from("no place to download it from");
    for url in std::iter::once(&artifact.url).chain(artifact.mirrors.iter()) {
        match download(url, &part, artifact.size).and_then(|_| verify_file(&part, artifact).map_err(|e| e.to_string())) {
            Ok(()) => {
                std::fs::rename(&part, &file).map_err(|e| e.to_string())?;
                let ready = serde_json::json!({ "version": version, "channel": channel, "name": artifact.name, "sha256": artifact.sha256, "size": artifact.size });
                return write_atomic(&at.join("ready.json"), ready.to_string().as_bytes()).map_err(|e| e.to_string());
            }
            Err(err) => {
                let _ = std::fs::remove_file(&part);
                last_err = err;
            }
        }
    }
    Err(last_err)
}

/// A staged build of `channel` newer than this one, checked again before it
/// is used. A build staged for another channel (before a switch of tracks)
/// is never swapped in; one staged before channels were named is `stable`'s.
pub fn staged(data: &Path, channel: &str) -> Option<(String, PathBuf)> {
    let mut best: Option<(Version, String, PathBuf)> = None;
    for entry in std::fs::read_dir(folder(data)).ok()?.flatten() {
        let Ok(text) = std::fs::read_to_string(entry.path().join("ready.json")) else { continue };
        let Ok(ready) = serde_json::from_str::<serde_json::Value>(&text) else { continue };
        let (Some(version), Some(name), Some(sha)) = (ready["version"].as_str(), ready["name"].as_str(), ready["sha256"].as_str()) else { continue };
        if ready["channel"].as_str().unwrap_or(pill_release::keys::STABLE_CHANNEL) != channel {
            continue;
        }
        let Ok(v) = Version::parse(version) else { continue };
        if name.contains('/') || name.contains('\\') || Version::parse(current()).is_ok_and(|c| v <= c) {
            continue;
        }
        let file = entry.path().join(name);
        if sha256_file(&file).ok().as_deref() != Some(sha) {
            continue;
        }
        if best.as_ref().is_none_or(|(b, _, _)| v > *b) {
            best = Some((v, version.to_owned(), file));
        }
    }
    best.map(|(_, version, file)| (version, file))
}

/// What the swap replaces on this system, if the shell can replace itself.
pub fn swap_target() -> Option<PathBuf> {
    match this_os() {
        "macos" => {
            // …/Pill.app/Contents/MacOS/pill-desktop
            let exe = std::env::current_exe().ok()?;
            let app = exe.parent()?.parent()?.parent()?.to_path_buf();
            app.extension().is_some_and(|e| e == "app").then_some(app)
        }
        "linux" => std::env::var_os("APPIMAGE").map(PathBuf::from),
        _ => None,
    }
}

/// The helper that swaps after this process exits: `sh -c <script> pill-swap <pid> <tarball> <target> <stage dir>`.
/// The old app is kept as `.<name>.pill-old` beside the new one, for
/// [`settle`] to drop once the new one has come up, or to put back.
pub const SWAP_SCRIPT: &str = r#"set -eu
pid="$1" tarball="$2" target="$3" stage="$4"
while kill -0 "$pid" 2>/dev/null; do sleep 0.2; done
rm -rf "$stage/unpacked" && mkdir -p "$stage/unpacked"
tar -xzf "$tarball" -C "$stage/unpacked"
new="$stage/unpacked/$(basename "$target")"
[ -e "$new" ] || new="$(find "$stage/unpacked" -maxdepth 2 \( -name '*.app' -o -name '*.AppImage' \) | head -n 1)"
[ -n "$new" ] && [ -e "$new" ] || exit 1
dir="$(dirname "$target")"
old="$dir/.$(basename "$target").pill-old"
rm -rf "$dir/.pill-swap.$$" "$old" && cp -R "$new" "$dir/.pill-swap.$$"
mv "$target" "$old"
mv "$dir/.pill-swap.$$" "$target"
rm -rf "$stage"
"#;

/// Where the old app waits while the new one is on probation.
pub fn old_of(target: &Path) -> PathBuf {
    let name = target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    target.with_file_name(format!(".{name}.pill-old"))
}

/// The old app, when this is the first launch of a new one.
pub fn on_probation(target: &Path) -> Option<PathBuf> {
    let old = old_of(target);
    (old.exists() || old.is_symlink()).then_some(old)
}

/// Ends the probation: the old app is dropped when the new one came up,
/// else put back in its place (the new one kept nowhere).
pub fn settle(target: &Path, came_up: bool) -> Result<(), String> {
    let Some(old) = on_probation(target) else { return Ok(()) };
    let remove = |path: &Path| {
        if path.is_dir() && !path.is_symlink() {
            std::fs::remove_dir_all(path)
        } else if path.exists() || path.is_symlink() {
            std::fs::remove_file(path)
        } else {
            Ok(())
        }
    };
    if came_up {
        return remove(&old).map_err(|e| format!("{}: {e}", old.display()));
    }
    let name = target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let failed = target.with_file_name(format!(".{name}.pill-failed"));
    remove(&failed).map_err(|e| e.to_string())?;
    std::fs::rename(target, &failed).map_err(|e| format!("{}: {e}", target.display()))?;
    if let Err(err) = std::fs::rename(&old, target) {
        let _ = std::fs::rename(&failed, target);
        return Err(format!("{}: {err}", old.display()));
    }
    let _ = remove(&failed);
    Ok(())
}

/// Starts the app at `target` again, apart from this process.
pub fn relaunch(target: &Path) -> Result<(), String> {
    let mut command = if this_os() == "macos" {
        let mut c = std::process::Command::new("open");
        c.arg("-n").arg(target);
        c
    } else {
        std::process::Command::new(target)
    };
    command
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("{}: {e}", target.display()))
}

/// On quit: hands a staged build to the swap helper.
pub fn apply_on_quit(data: &Path) {
    let channel = match release_channel() {
        Ok(channel) => channel,
        Err(err) => {
            eprintln!("pill-desktop: no staged build is applied: {err}");
            return;
        }
    };
    let Some((version, tarball)) = staged(data, &channel) else { return };
    let Some(target) = swap_target() else {
        eprintln!("pill-desktop: {version} is staged; this install is updated by its package manager");
        return;
    };
    let Some(stage) = tarball.parent() else { return };
    let spawned = std::process::Command::new("/bin/sh")
        .arg("-c")
        .arg(SWAP_SCRIPT)
        .arg("pill-swap")
        .arg(std::process::id().to_string())
        .arg(&tarball)
        .arg(&target)
        .arg(stage)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn();
    if let Err(err) = spawned {
        eprintln!("pill-desktop: could not start the swap to {version}: {err}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pill_release::keys::test;
    use pill_release::manifest::ProtocolRange;
    use pill_release::sshsig::sign_ed25519;

    /// The shell names its release and nothing else to the mirror: no
    /// build metadata, no commit, no `.dirty`.
    #[test]
    fn user_agent_names_the_release_alone() {
        for (version, agent) in [
            ("1.0.0", "pill-desktop/1.0.0"),
            ("v1.0.0", "pill-desktop/1.0.0"),
            ("V1.0.0", "pill-desktop/1.0.0"),
            (" 1.0.0\n", "pill-desktop/1.0.0"),
            ("0.1.0", "pill-desktop/0.1.0"),
            ("1.0.1-redpill.2", "pill-desktop/1.0.1-redpill.2"),
            ("0.3.0-rc.1", "pill-desktop/0.3.0-rc.1"),
            ("1.0.0+abc.123", "pill-desktop/1.0.0"),
            ("1.0.1-redpill.2+1a2b3c4d5e6f", "pill-desktop/1.0.1-redpill.2"),
            ("1.0.0-rc.1-1a2b3c4d5e6f.dirty", "pill-desktop/1.0.0-rc.1"),
            ("1.0.0-g1a2b3c4d5e6f", "pill-desktop/1.0.0"),
            ("1.0.0-1a2b3c4d5e6f", "pill-desktop/1.0.0"),
            ("1.0.0-1A2B3C4D5E6F", "pill-desktop/1.0.0"),
            ("1.0.0-1a2b3c4d5e6f.dirty", "pill-desktop/1.0.0"),
            ("1.0.0-redpill.2.g1a2b3c4d5e6f0", "pill-desktop/1.0.0-redpill.2"),
            ("1.0.0-dirty", "pill-desktop/1.0.0-dirty"),
            ("1.0.0-abc1234", "pill-desktop/1.0.0-abc1234"),
            ("", "pill-desktop"),
            ("   ", "pill-desktop"),
            ("v", "pill-desktop"),
            ("not-a-version", "pill-desktop"),
            ("1.0", "pill-desktop"),
            ("1.0.0/bad", "pill-desktop"),
            ("1.0.0 bad", "pill-desktop"),
            ("1.0.0-rc.1\r\nX-Evil: 1", "pill-desktop"),
        ] {
            assert_eq!(release_user_agent(version), agent, "{version:?}");
        }
    }

    /// This build's own version makes a good agent, and the agent the
    /// mirror is reached with builds with it.
    #[test]
    fn this_build_sends_its_release() {
        let agent = release_user_agent(current());
        assert!(agent.starts_with("pill-desktop/"), "{agent}");
        assert!(Version::parse(agent.trim_start_matches("pill-desktop/")).is_ok(), "{agent}");
        let _ = super::agent();
    }

    /// Only a value `pill-hub` reads as 0 turns the shell's checks off.
    #[test]
    fn background_checks_are_off_only_when_the_hub_reads_zero() {
        assert_eq!(RELEASE_CHECK_MS_ENV, "PILL_HUB_RELEASE_CHECK_MS");
        for (given, off) in [
            (None, false),
            (Some(""), false),
            (Some("   "), false),
            (Some("60000"), false),
            (Some("1"), false),
            (Some("-0"), false),
            (Some("off"), false),
            (Some("0"), true),
            (Some(" 0 "), true),
            (Some("00"), true),
            (Some("0\n"), true),
        ] {
            assert_eq!(background_checks_disabled(given), off, "{given:?}");
        }
    }

    fn artifact(name: &str, os: &str, arch: &str, kind: &str) -> Artifact {
        Artifact { name: name.into(), os: os.into(), arch: arch.into(), kind: kind.into(), sha256: "0".repeat(64), size: 3, url: format!("https://releases.pill.dev/v0.3.0/{name}"), mirrors: vec![] }
    }

    fn manifest(version: &str, seq: u64, artifacts: Vec<Artifact>) -> Manifest {
        Manifest {
            schema: 1,
            channel: "stable".into(),
            version: version.into(),
            manifest_seq: seq,
            published_at: 1_800_000_000,
            expires_at: 1_800_000_000 + 30 * 86_400,
            root_version: 1,
            commit: String::new(),
            protocol_range: ProtocolRange { min: 1, max: 1 },
            min_node_version: "0.1.0".into(),
            interrupts_threads: None,
            node_version: String::new(),
            schema_version: 0,
            notes: String::new(),
            artifacts,
        }
    }

    fn all() -> Vec<Artifact> {
        vec![
            artifact("pill-v0.3.0-macos-universal.tar.gz", "macos", "universal", "cli"),
            artifact("pill-desktop-v0.3.0-macos-universal.tar.gz", "macos", "universal", "desktop"),
            artifact("pill-desktop-v0.3.0-linux-x86_64.tar.gz", "linux", "x86_64", "desktop"),
            artifact("Pill-v0.3.0-linux-x86_64.AppImage", "linux", "x86_64", "installer"),
        ]
    }

    fn signed(m: &Manifest, key: &str) -> (Vec<u8>, String) {
        let bytes = m.render().into_bytes();
        let sig = sign_ed25519(&test::by_name(key).unwrap(), &bytes, "pill-release");
        (bytes, sig)
    }

    #[test]
    fn the_desktop_build_for_this_system_is_picked() {
        let m = manifest("0.3.0", 1, all());
        assert_eq!(pick(&m, "macos", "aarch64").unwrap().name, "pill-desktop-v0.3.0-macos-universal.tar.gz");
        assert_eq!(pick(&m, "linux", "x86_64").unwrap().name, "pill-desktop-v0.3.0-linux-x86_64.tar.gz");
        assert!(pick(&m, "linux", "aarch64").is_none());
        assert!(pick(&m, "windows", "x86_64").is_none());
    }

    #[test]
    fn a_check_is_due_once_a_day() {
        assert!(due(None, 100));
        assert!(!due(Some(100), 100 + EVERY - 1));
        assert!(due(Some(100), 100 + EVERY));
        assert!(due(Some(500), 100), "a clock that went back");
    }

    #[test]
    fn a_newer_signed_release_is_staged_and_an_older_or_equal_one_is_not() {
        let state = TrustState::with_root(test::root());
        let now = 1_800_000_100;
        let (bytes, sig) = signed(&manifest("0.3.0", 2, all()), "primary");
        let (_, d) = decide(&state, "stable", &bytes, &sig, now, "0.2.0", "linux", "x86_64").unwrap();
        assert_eq!(d, Decision::Stage(all()[2].clone()));
        let (_, d) = decide(&state, "stable", &bytes, &sig, now, "0.3.0", "linux", "x86_64").unwrap();
        assert_eq!(d, Decision::UpToDate);
        // Older than the shell: refused as a downgrade, never staged.
        let err = decide(&state, "stable", &bytes, &sig, now, "0.4.0", "linux", "x86_64").unwrap_err();
        assert_eq!(err.code(), "downgrade");
        // Newer, but no build for this system.
        assert!(decide(&state, "stable", &bytes, &sig, now, "0.2.0", "linux", "aarch64").is_err());
    }

    #[test]
    fn every_install_check_holds_for_the_shell_too() {
        let mut state = TrustState::with_root(test::root());
        let now = 1_800_000_100;
        let m = manifest("0.3.0", 5, all());
        let (bytes, _) = signed(&m, "primary");
        let (_, stranger) = signed(&m, "stranger");
        assert_eq!(decide(&state, "stable", &bytes, &stranger, now, "0.2.0", "linux", "x86_64").unwrap_err().code(), "unknown_key");
        let (_, good) = signed(&m, "primary");
        let mut edited = bytes.clone();
        let at = edited.len() - 5;
        edited[at] ^= 1;
        assert!(decide(&state, "stable", &edited, &good, now, "0.2.0", "linux", "x86_64").is_err());
        assert_eq!(decide(&state, "stable", &bytes, &good, m.expires_at, "0.2.0", "linux", "x86_64").unwrap_err().code(), "expired");
        state.accept(&m, &bytes);
        let (older, older_sig) = signed(&manifest("0.3.1", 4, all()), "primary");
        assert_eq!(decide(&state, "stable", &older, &older_sig, now, "0.2.0", "linux", "x86_64").unwrap_err().code(), "stale_seq");
        let mut beta = manifest("0.3.0", 6, all());
        beta.channel = "beta".into();
        let (b, bs) = signed(&beta, "primary");
        assert_eq!(decide(&state, "stable", &b, &bs, now, "0.2.0", "linux", "x86_64").unwrap_err().code(), "wrong_channel");
    }

    #[test]
    fn the_channel_is_the_shells_own_setting_and_never_an_unknown_one() {
        assert_eq!(channel_from(None).unwrap(), "stable");
        assert_eq!(channel_from(Some("  ")).unwrap(), "stable");
        assert_eq!(channel_from(Some(" redpill ")).unwrap(), "redpill");
        for bad in ["beta", "Stable", "red pill"] {
            assert!(channel_from(Some(bad)).unwrap_err().contains("not one of"), "{bad}");
        }
        assert_eq!(channel_url("stable"), "https://releases.pill.dev/channels/stable.json");
        assert_eq!(channel_url("redpill"), "https://releases.pill.dev/channels/redpill.json");
    }

    #[test]
    fn a_shell_on_one_channel_never_takes_the_others_release() {
        // Stable on its test keys, Redpill on its own stand-ins: never one
        // of the other's.
        let mut state = TrustState::with_root(test::root());
        let mut redpill_root = test::root();
        redpill_root.keys = vec![pill_release::RootKey { id: "test-redpill-primary".into(), key: test::openssh(&test::redpill_primary()), require_uv: false }];
        state.set_channel_root("redpill", redpill_root).unwrap();
        let now = 1_800_000_100;
        let mut red = manifest("0.3.0-redpill.1", 3, all());
        red.channel = "redpill".into();
        let stable = manifest("0.3.0", 3, all());
        // Each by its own channel's key: taken on its own channel.
        let (rb, rs) = signed(&red, "redpill-primary");
        let (_, d) = decide(&state, "redpill", &rb, &rs, now, "0.2.0", "linux", "x86_64").unwrap();
        assert_eq!(d, Decision::Stage(all()[2].clone()));
        let (sb, ss) = signed(&stable, "primary");
        assert!(matches!(decide(&state, "stable", &sb, &ss, now, "0.2.0", "linux", "x86_64").unwrap().1, Decision::Stage(_)));
        // A Redpill release on a stable shell: not stable's key, nor its channel.
        assert_eq!(decide(&state, "stable", &rb, &rs, now, "0.2.0", "linux", "x86_64").unwrap_err().code(), "unknown_key");
        let (rb2, rs2) = signed(&red, "primary");
        assert_eq!(decide(&state, "stable", &rb2, &rs2, now, "0.2.0", "linux", "x86_64").unwrap_err().code(), "wrong_channel");
        // A stable release on a Redpill shell: likewise.
        assert_eq!(decide(&state, "redpill", &sb, &ss, now, "0.2.0", "linux", "x86_64").unwrap_err().code(), "unknown_key");
        let (sb2, ss2) = signed(&stable, "redpill-primary");
        assert_eq!(decide(&state, "redpill", &sb2, &ss2, now, "0.2.0", "linux", "x86_64").unwrap_err().code(), "wrong_channel");
        // A channel with no root: refused, never given another's.
        assert_eq!(decide(&state, "beta", &sb, &ss, now, "0.2.0", "linux", "x86_64").unwrap_err().code(), "unknown_channel");
    }

    #[test]
    fn the_old_app_is_kept_until_the_new_one_comes_up() {
        let dir = std::env::temp_dir().join(format!("pill-desktop-settle-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("Pill.app");
        let lay = |old: &str, new: &str| {
            std::fs::create_dir_all(&target).unwrap();
            std::fs::write(target.join("v"), new).unwrap();
            std::fs::create_dir_all(old_of(&target)).unwrap();
            std::fs::write(old_of(&target).join("v"), old).unwrap();
        };
        assert_eq!(old_of(&target), dir.join(".Pill.app.pill-old"));
        assert!(on_probation(&target).is_none());
        lay("0.1.0", "0.2.0");
        assert!(on_probation(&target).is_some());
        settle(&target, true).unwrap();
        assert_eq!(std::fs::read_to_string(target.join("v")).unwrap(), "0.2.0");
        assert!(on_probation(&target).is_none());
        // It did not come up: the old one is back in its place.
        lay("0.1.0", "0.2.0");
        settle(&target, false).unwrap();
        assert_eq!(std::fs::read_to_string(target.join("v")).unwrap(), "0.1.0");
        assert!(on_probation(&target).is_none());
        assert!(!dir.join(".Pill.app.pill-failed").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn the_swap_helper_keeps_the_old_app_beside_the_new() {
        let dir = std::env::temp_dir().join(format!("pill-desktop-swap-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let (apps, stage, pack) = (dir.join("Applications"), dir.join("stage"), dir.join("pack"));
        for d in [&apps, &stage, &pack] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::create_dir_all(apps.join("Pill.app")).unwrap();
        std::fs::write(apps.join("Pill.app/v"), "0.1.0").unwrap();
        std::fs::create_dir_all(pack.join("Pill.app")).unwrap();
        std::fs::write(pack.join("Pill.app/v"), "0.2.0").unwrap();
        let tarball = stage.join("pill-desktop.tar.gz");
        assert!(std::process::Command::new("tar").arg("-czf").arg(&tarball).arg("-C").arg(&pack).arg("Pill.app").status().unwrap().success());
        // A pid that is gone: the helper does not wait.
        let mut gone = std::process::Command::new("true").spawn().unwrap();
        let pid = gone.id();
        gone.wait().unwrap();
        let ran = std::process::Command::new("/bin/sh").arg("-c").arg(SWAP_SCRIPT).arg("pill-swap").arg(pid.to_string()).arg(&tarball).arg(apps.join("Pill.app")).arg(&stage).status().unwrap();
        assert!(ran.success());
        assert_eq!(std::fs::read_to_string(apps.join("Pill.app/v")).unwrap(), "0.2.0");
        assert_eq!(std::fs::read_to_string(apps.join(".Pill.app.pill-old/v")).unwrap(), "0.1.0");
        assert!(!stage.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn only_a_newer_build_whose_digest_still_matches_is_used() {
        let data = std::env::temp_dir().join(format!("pill-desktop-staged-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        let put = |version: &str, body: &[u8], sha: Option<&str>| {
            let at = folder(&data).join(version);
            std::fs::create_dir_all(&at).unwrap();
            let name = format!("pill-desktop-v{version}-linux-x86_64.tar.gz");
            std::fs::write(at.join(&name), body).unwrap();
            let sha = sha.map(str::to_owned).unwrap_or_else(|| sha256_file(&at.join(&name)).unwrap());
            std::fs::write(at.join("ready.json"), serde_json::json!({ "version": version, "name": name, "sha256": sha }).to_string()).unwrap();
        };
        put("99.0.0", b"good", None);
        put("99.1.0", b"swapped after staging", Some(&"0".repeat(64)));
        put("0.0.1", b"old", None);
        let (version, file) = staged(&data, "stable").unwrap();
        assert_eq!(version, "99.0.0");
        assert!(file.ends_with("pill-desktop-v99.0.0-linux-x86_64.tar.gz"));
        // Staged before channels were named: stable's, never redpill's.
        assert!(staged(&data, "redpill").is_none());
        // A Redpill build staged before a switch back to stable is left alone.
        let at = folder(&data).join("99.5.0-redpill.1");
        std::fs::create_dir_all(&at).unwrap();
        let name = "pill-desktop-v99.5.0-redpill.1-linux-x86_64.tar.gz";
        std::fs::write(at.join(name), b"red").unwrap();
        let sha = sha256_file(&at.join(name)).unwrap();
        std::fs::write(at.join("ready.json"), serde_json::json!({ "version": "99.5.0-redpill.1", "channel": "redpill", "name": name, "sha256": sha }).to_string()).unwrap();
        assert_eq!(staged(&data, "stable").unwrap().0, "99.0.0");
        assert_eq!(staged(&data, "redpill").unwrap().0, "99.5.0-redpill.1");
        assert_eq!((last_check_file("stable").as_str(), last_check_file("redpill").as_str()), ("last-check", "last-check-redpill"));
        std::fs::remove_dir_all(&data).unwrap();
    }
}
