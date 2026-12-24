//! macOS flat installer packages (`.pkg`) as release archives, and the
//! built-in AWS CLI (`dev.pill.aws`) on macOS (`itm_01M9XH2262XCADN79PH9AQBE2G`,
//! `waves/active #17060`).
//!
//! Only a package's one `Payload` is unpacked, through the same
//! `SafeExtractor` as a tar or zip; its scripts are never read or run.
//! Per-platform `asset_patterns` name the program where an archive lays it
//! out differently on one platform.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use pill_macpkg::fixtures::{cpio, dir, file, gzip, pkg, pkg_with_payload, stored, symlink, xar, CpioEntry};
use pill_plugin::installer::{
    build_manifest_install_plan, build_package_install_argv, check_install_spec, extract_verified_archive, extract_verified_archive_asset, ArchiveFormat, ArchiveLimits, InstallError, InstallPlan, InstallSpec, InstallStrategy, PlatformTarget,
};
use pill_plugin::integration::{IntegrationManifest, OsKind};

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        use std::sync::atomic::{AtomicU64, Ordering};
        static COUNT: AtomicU64 = AtomicU64::new(0);
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("pill-macpkg-{label}-{}-{nanos}-{}", std::process::id(), COUNT.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn sha_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    pill_plugin::hex(&Sha256::digest(bytes))
}

const ID: &str = "dev.pill.aws";
const VERSION: &str = "2.43.7";

fn version_dir(root: &Path) -> PathBuf {
    root.join(ID).join(VERSION)
}

/// Every path under `dir`, relative, sorted.
fn tree(dir: &Path) -> Vec<String> {
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(at) = stack.pop() {
        let Ok(read) = std::fs::read_dir(&at) else { continue };
        for entry in read {
            let path = entry.unwrap().path();
            out.push(path.strip_prefix(dir).unwrap().to_string_lossy().into_owned());
            if std::fs::symlink_metadata(&path).unwrap().is_dir() {
                stack.push(path);
            }
        }
    }
    out.sort();
    out
}

/// The AWS CLI's layout in miniature: the program, a library and data
/// files it loads from beside it.
fn aws_like() -> Vec<CpioEntry> {
    vec![
        dir("."),
        dir("./aws-cli"),
        file("./aws-cli/aws", 0o755, b"\xca\xfe\xba\xbe universal"),
        file("./aws-cli/aws_completer", 0o755, b"\xca\xfe\xba\xbe completer"),
        file("./aws-cli/_awscrt.abi3.so", 0o755, b"\xcf\xfa\xed\xfe lib"),
        dir("./aws-cli/awscli/data"),
        file("./aws-cli/awscli/data/ac.index", 0o644, &[1u8; 50_000]),
        file("./aws-cli/setuptools/_vendor/jaraco/text/Lorem ipsum.txt", 0o644, b"lorem"),
    ]
}

#[track_caller]
fn refused(what: &str, archive: &[u8], limits: ArchiveLimits, says: &str) {
    let tmp = TempDir::new("refused");
    let root = tmp.0.join("installs");
    let err = match extract_verified_archive(&root, ID, VERSION, "aws", archive, &sha_hex(archive), limits) {
        Ok(dest) => panic!("{what} was unpacked: {:?}", tree(&dest)),
        Err(err) => err,
    };
    assert!(err.to_string().contains(says), "{what}: expected {says:?} in {err}");
    assert!(tree(&version_dir(&root)).is_empty(), "{what}: left {:?}", tree(&version_dir(&root)));
    assert_eq!(tree(&tmp.0), ["installs", "installs/dev.pill.aws", "installs/dev.pill.aws/2.43.7"], "{what}: nothing beside the install root");
}

#[test]
fn a_pkg_is_told_apart_by_its_magic_number() {
    assert_eq!(ArchiveFormat::sniff(&pkg(&aws_like())).unwrap(), ArchiveFormat::Pkg);
}

#[cfg(unix)]
#[test]
fn a_pkgs_payload_is_unpacked_whole_and_its_scripts_never_are() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = TempDir::new("aws");
    let root = tmp.0.join("installs");
    let archive = pkg(&aws_like());
    let (extracted, program) = extract_verified_archive_asset(&root, ID, VERSION, "aws", &archive, &sha_hex(&archive), "aws-cli/aws", ArchiveLimits::default()).unwrap();
    assert_eq!(extracted, version_dir(&root).join("aws"));
    assert_eq!(program, extracted.join("aws-cli/aws"));
    assert_eq!(std::fs::read(&program).unwrap(), b"\xca\xfe\xba\xbe universal");
    assert_eq!(std::fs::metadata(&program).unwrap().permissions().mode() & 0o7777, 0o755);
    // The runtime the program loads from beside it is all there: the whole
    // payload is kept, not the program alone.
    assert_eq!(
        tree(&extracted),
        [
            "aws-cli",
            "aws-cli/_awscrt.abi3.so",
            "aws-cli/aws",
            "aws-cli/aws_completer",
            "aws-cli/awscli",
            "aws-cli/awscli/data",
            "aws-cli/awscli/data/ac.index",
            "aws-cli/setuptools",
            "aws-cli/setuptools/_vendor",
            "aws-cli/setuptools/_vendor/jaraco",
            "aws-cli/setuptools/_vendor/jaraco/text",
            "aws-cli/setuptools/_vendor/jaraco/text/Lorem ipsum.txt",
        ]
    );
    assert_eq!(std::fs::metadata(extracted.join("aws-cli/awscli/data/ac.index")).unwrap().permissions().mode() & 0o7777, 0o644);
    // Nothing of the package's own: no postinstall, no Distribution.
    assert!(!tree(&tmp.0).iter().any(|path| path.contains("postinstall") || path.contains("Distribution") || path.contains("Scripts")), "{:?}", tree(&tmp.0));
    // Asked for where the Linux zip keeps it: the .pkg holds no such thing.
    let err = extract_verified_archive_asset(&tmp.0.join("other"), ID, VERSION, "aws", &archive, &sha_hex(&archive), "aws/dist/aws", ArchiveLimits::default()).unwrap_err();
    assert!(err.to_string().contains("holds no"), "{err}");
}

#[test]
fn a_pkg_not_the_one_pinned_is_never_opened() {
    let tmp = TempDir::new("sha");
    let archive = pkg(&aws_like());
    let err = extract_verified_archive(&tmp.0, ID, VERSION, "aws", &archive, &"0".repeat(64), ArchiveLimits::default()).unwrap_err();
    assert!(matches!(err, InstallError::Sha256Mismatch { .. }), "{err}");
}

#[test]
fn a_hostile_pkg_writes_nothing_outside_its_folder_and_leaves_nothing() {
    let limits = ArchiveLimits::default();
    refused("a name that climbs out", &pkg(&[dir("."), file("./../../evil", 0o755, b"x")]), limits, "would leave its folder");
    refused("an absolute name", &pkg(&[file("/etc/evil", 0o644, b"x")]), limits, "would leave its folder");
    refused("a link out", &pkg(&[dir("./aws-cli"), symlink("./aws-cli/etc", "../../../../etc")]), limits, "would leave its folder");
    refused("an absolute link", &pkg(&[symlink("./etc", "/etc")]), limits, "would leave its folder");
    refused("a write through a link", &pkg(&[dir("./a"), symlink("./b", "a"), file("./b/evil", 0o644, b"x")]), limits, "is a link or a file, not a folder");
    let fifo = CpioEntry { name: "./aws-cli/pipe".into(), mode: 0o010_644, nlink: 1, body: Vec::new() };
    refused("a FIFO", &pkg(&[fifo]), limits, "is a FIFO");
    let device = CpioEntry { name: "./aws-cli/disk".into(), mode: 0o060_600, nlink: 1, body: Vec::new() };
    refused("a device", &pkg(&[device]), limits, "is a block device");
    let hard = CpioEntry { nlink: 2, ..file("./aws-cli/aws", 0o755, b"x") };
    refused("a hard link", &pkg(&[hard]), limits, "hard-linked file");
    refused("a duplicate", &pkg(&[file("./aws", 0o755, b"one"), file("./aws", 0o755, b"two")]), limits, "exists");
    refused("a Windows device name", &pkg(&[file("./aux.txt", 0o644, b"x")]), limits, "would leave its folder");
    refused("a product of two packages", &xar(&[stored("a.pkg/Payload", &gzip(&cpio(&[]))), stored("b.pkg/Payload", &gzip(&cpio(&[])))]), limits, "holds 2 Payloads");
    refused("a pbzx payload", &pkg_with_payload(b"pbzx\0\0\0\0"), limits, "pbzx");
    let mut smuggled = cpio(&aws_like());
    smuggled.extend_from_slice(b"more");
    refused("data after the trailer", &pkg_with_payload(&gzip(&smuggled)), limits, "after its cpio's end");
    let packed = gzip(&cpio(&aws_like()));
    refused("a payload cut short", &pkg_with_payload(&packed[..packed.len() - 12]), limits, "");
}

#[test]
fn a_pkg_bomb_stops_at_the_limits() {
    let big = ArchiveLimits { max_total_bytes: 1 << 20, max_entry_bytes: 600 << 10, max_entries: 8 };
    // One entry over its limit, from a payload a few KiB gzipped.
    refused("one entry too large", &pkg(&[file("./zeros", 0o644, &vec![0u8; 700 << 10])]), big, "more than its limits");
    // In all over the total.
    refused("too much in all", &pkg(&[file("./a", 0o644, &vec![0u8; 500 << 10]), file("./b", 0o644, &vec![0u8; 500 << 10]), file("./c", 0o644, &vec![0u8; 100 << 10])]), big, "more than its limits");
    // Too many entries.
    let many: Vec<CpioEntry> = (0..9).map(|n| file(&format!("./f{n}"), 0o644, b"")).collect();
    refused("too many entries", &pkg(&many), big, "more than 8 entries");
}

// ------------------------------------------------- per-platform asset paths

fn aws_spec() -> InstallSpec {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins/integrations/aws/pill-plugin.json");
    let manifest = IntegrationManifest::from_json(&std::fs::read_to_string(path).unwrap()).unwrap();
    manifest.install.unwrap()
}

#[test]
fn asset_patterns_replace_asset_pattern_on_their_platform_only() {
    let mut spec = aws_spec();
    assert!(check_install_spec(&spec).is_empty(), "{:?}", check_install_spec(&spec));
    let plan = |spec: &InstallSpec, target| match build_package_install_argv(spec, target, Path::new("/opt/pill/installs/dev.pill.aws/2.43.7")) {
        Ok(InstallPlan::Download { url, asset_pattern, .. }) => (url, asset_pattern),
        other => panic!("{target}: {other:?}"),
    };
    assert_eq!(plan(&spec, PlatformTarget::DarwinArm64).1.as_deref(), Some("aws-cli/aws"));
    assert_eq!(plan(&spec, PlatformTarget::LinuxX86_64).1.as_deref(), Some("aws/dist/aws"));

    // A platform it names must be one that downloads.
    spec.asset_patterns.insert(PlatformTarget::WindowsX86_64, "aws.exe".into());
    let wrong = check_install_spec(&spec);
    assert!(wrong.iter().any(|why| why == "asset_patterns.windows_x86_64 has no download_urls.windows_x86_64"), "{wrong:?}");
    // Each held to asset_pattern's rules, placeholders filled in for its
    // own platform.
    for (pattern, says) in [("../aws", "not a path inside the archive"), ("/aws", "not a path inside the archive"), ("-aws", "not a path inside the archive"), ("{target}/aws", "asset_patterns.darwin_arm64 \"{target}/aws\" has {target}"), ("{os/aws", "asset_patterns.darwin_arm64 \"{os/aws\" has a { that is never closed"), ("aws-{os}.", "darwin_arm64")] {
        let mut spec = aws_spec();
        spec.asset_patterns.insert(PlatformTarget::DarwinArm64, pattern.into());
        let wrong = check_install_spec(&spec);
        assert!(wrong.iter().any(|why| why.contains(says)), "{pattern}: {wrong:?}");
        assert!(wrong.iter().all(|why| !why.contains("linux")), "the Linux pattern is not blamed: {wrong:?}");
        assert!(build_package_install_argv(&spec, PlatformTarget::DarwinArm64, Path::new("/opt/x")).is_err(), "{pattern}");
    }
    let mut filled = aws_spec();
    filled.asset_patterns.insert(PlatformTarget::DarwinArm64, "{os}-{arch}/aws-{version}/{platform}".into());
    assert_eq!(plan(&filled, PlatformTarget::DarwinArm64).1.as_deref(), Some("darwin-arm64/aws-2.43.7/darwin_arm64"));

    // Not for a package manager.
    let npm = InstallSpec { strategy: InstallStrategy::Npm, version: Some("1.2.3".into()), sha256: BTreeMap::new(), download_urls: BTreeMap::new(), package_spec: Some("acme".into()), asset_pattern: None, asset_patterns: BTreeMap::from([(PlatformTarget::DarwinArm64, "acme".into())]), no_auto_update: true, allow_scripts: false, constraints: Vec::new(), with: Vec::new(), git_url: None, git_rev: None, max_download_bytes: None, max_unpacked_bytes: None, python: None };
    assert!(check_install_spec(&npm).iter().any(|why| why == "asset_patterns is for github_release, not npm"), "{:?}", check_install_spec(&npm));
}

/// `asset_patterns: {}` is refused when the manifest is read, as the
/// schema's `minProperties: 1` refuses it: an override that names no
/// platform was meant and lost.
#[test]
fn an_empty_asset_patterns_is_refused() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins/integrations/aws/pill-plugin.json");
    let mut value: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    value["install"]["asset_patterns"] = serde_json::json!({});
    let err = IntegrationManifest::from_value(value.clone()).expect_err("an empty asset_patterns is refused");
    assert!(err.contains("asset_patterns is empty"), "{err}");
    let spec: Result<InstallSpec, _> = serde_json::from_value(value["install"].clone());
    assert!(spec.unwrap_err().to_string().contains("asset_patterns is empty"));
    // Left out, it is no override at all.
    value["install"].as_object_mut().unwrap().remove("asset_patterns");
    let spec: InstallSpec = serde_json::from_value(value["install"].clone()).unwrap();
    assert!(spec.asset_patterns.is_empty());
}

/// The `configure` commands that read the node user's own `~/.aws` files
/// are refused: on macOS a local run's `HOME` is the owner's real one, so
/// `aws configure get default.aws_secret_access_key` would print the owner's
/// long-term key (Review 1 #17257 P2-2). Its test call still runs.
#[test]
fn the_aws_cli_refuses_configure_commands_that_read_the_users_own_files() {
    use pill_plugin::runner::{check_blocked_subcommands, RunnerError};
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins/integrations/aws/pill-plugin.json");
    let manifest = IntegrationManifest::from_json(&std::fs::read_to_string(path).unwrap()).unwrap();
    let words = |args: &[&str]| args.iter().map(|word| word.to_string()).collect::<Vec<_>>();
    for read in [["configure", "get"], ["configure", "list"], ["configure", "list-profiles"], ["configure", "export-credentials"]] {
        assert!(manifest.runtime.blocked_subcommands.iter().any(|entry| entry == &read), "{read:?} is blocked");
    }
    for argv in [
        &["configure", "get", "default.aws_secret_access_key"][..],
        &["configure", "get", "profile.work.aws_access_key_id"],
        &["configure", "list"],
        &["configure", "list-profiles"],
        &["configure", "export-credentials", "--format", "env"],
        &["--region", "us-east-1", "configure", "get", "aws_secret_access_key"],
        &["--output", "json", "configure", "export-credentials"],
    ] {
        assert!(matches!(check_blocked_subcommands(&manifest, &words(argv)), Err(RunnerError::Blocked { .. })), "{argv:?}");
    }
    for argv in [&["sts", "get-caller-identity", "--region", "us-east-1", "--output", "json"][..], &["s3", "ls", "--region", "us-east-1"], &["ec2", "describe-instances", "--region", "eu-west-1"]] {
        assert!(check_blocked_subcommands(&manifest, &words(argv)).is_ok(), "{argv:?}");
    }
    assert!(check_blocked_subcommands(&manifest, &manifest.auth.test_args).is_ok(), "test_args still runs");
}

#[test]
fn the_aws_cli_installs_on_both_macs_and_both_linuxes() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins/integrations/aws/pill-plugin.json");
    let manifest = IntegrationManifest::from_json(&std::fs::read_to_string(path).unwrap()).unwrap();
    assert_eq!(manifest.check(None, true), Ok(()));
    assert_eq!(manifest.runtime.os_support, [OsKind::Linux, OsKind::Macos]);
    let root = Path::new("/opt/pill/installs");
    let plan = |target| match build_manifest_install_plan(&manifest, target, root, true) {
        Ok(InstallPlan::Download { url, sha256, version, asset_pattern }) => (url, sha256, version, asset_pattern.unwrap()),
        other => panic!("{target}: {other:?}"),
    };
    // One universal package (arm64 and x86_64 in one Mach-O) for both Macs.
    let pkg_url = "https://awscli.amazonaws.com/AWSCLIV2-2.43.7.pkg";
    let pkg_sum = "1b127928d0ab5383fbeba6af3ce03adb67b43d8a8d068c4873efbe9c627a8958";
    for target in [PlatformTarget::DarwinArm64, PlatformTarget::DarwinX86_64] {
        assert_eq!(plan(target), (pkg_url.into(), pkg_sum.into(), "2.43.7".into(), "aws-cli/aws".into()), "{target}");
    }
    assert_eq!(plan(PlatformTarget::LinuxX86_64), ("https://awscli.amazonaws.com/awscli-exe-linux-x86_64-2.43.7.zip".into(), "392c068dbe744158b8d78b799d45ce2cab314718a59c52ca87f1a023351260c7".into(), "2.43.7".into(), "aws/dist/aws".into()));
    assert_eq!(plan(PlatformTarget::LinuxArm64), ("https://awscli.amazonaws.com/awscli-exe-linux-aarch64-2.43.7.zip".into(), "823285d1dfb9ed0f1df8a5ac28591a58d574fbf4680df53d74452e9a44937557".into(), "2.43.7".into(), "aws/dist/aws".into()));
    assert!(matches!(build_manifest_install_plan(&manifest, PlatformTarget::WindowsX86_64, root, true), Err(InstallError::UnsupportedPlatform(PlatformTarget::WindowsX86_64))));
    // The telemetry and self-update switches are unchanged by the platform.
    let env = &manifest.runtime.env_overrides;
    for (name, value) in [("DO_NOT_TRACK", "1"), ("AWS_CLI_SESSION_ID_DISABLED", "true"), ("AWS_AMPLIFY_TELEMETRY", "0"), ("AWS_EC2_METADATA_DISABLED", "true"), ("AWS_CSM_ENABLED", "false")] {
        assert_eq!(env.get(name).map(String::as_str), Some(value), "{name}");
    }
    assert!(manifest.runtime.blocked_subcommands.iter().any(|words| words == &["update"]));
}

/// The real `AWSCLIV2-2.43.7.pkg`, where `PILL_AWS_PKG` names it (the
/// sandbox verification job downloads it): checked against the manifest's
/// pin and unpacked through the `SafeExtractor` with the default limits.
#[test]
#[ignore = "needs the real package: PILL_AWS_PKG=<path> cargo test -- --ignored"]
fn the_real_aws_pkg_unpacks_with_the_default_limits() {
    let Some(path) = std::env::var_os("PILL_AWS_PKG") else { return };
    let archive = std::fs::read(path).unwrap();
    let spec = aws_spec();
    let tmp = TempDir::new("real");
    let (extracted, program) = extract_verified_archive_asset(&tmp.0, ID, VERSION, "aws", &archive, &spec.sha256[&PlatformTarget::DarwinArm64], "aws-cli/aws", ArchiveLimits::default()).unwrap();
    let bytes = std::fs::read(&program).unwrap();
    assert_eq!(&bytes[..8], b"\xca\xfe\xba\xbe\x00\x00\x00\x02", "a universal binary of two slices");
    let all = tree(&extracted);
    println!("real pkg: {} entries unpacked", all.len());
    assert!(all.iter().any(|path| path == "aws-cli/_awscrt.abi3.so") && all.iter().any(|path| path == "aws-cli/awscli/data/ac.index"));
}
