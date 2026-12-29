//! What stock OpenSSH and git make of the release keys: the allowed signers
//! `install.sh` bakes in (`pill-release allowed-signers`), `install.sh`'s own
//! check of a YubiKey signature's PIN flag, and the maintainers' tag keys
//! (`pill/scripts/maintainers_allowed_signers`) as the release workflow
//! checks a tag with them (`git verify-tag`).
//!
//! No YubiKey signs here: a YubiKey's `sk-ssh-ed25519` signature is made
//! from a test seed with the flags asked for ([`sign_sk_for_tests`]), which
//! `ssh-keygen -Y verify` checks as it checks a real one (no FIDO provider
//! is needed to verify). Each test needs `ssh-keygen` (and `git`, `bash`)
//! and says so when one is missing.

use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use ed25519_dalek::SigningKey;
use pill_release::keys::test;
use pill_release::root::{Root, RootKey};
use pill_release::sshsig::{sign_ed25519, sign_sk_for_tests, PublicKey, FLAG_USER_PRESENT, FLAG_USER_VERIFIED};
use pill_release::MANIFEST_NAMESPACE;

const PILL_DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
const UP_UV: u8 = FLAG_USER_PRESENT | FLAG_USER_VERIFIED;

/// The maintainers' two tag keys, as enrolled: fingerprints.
const TAG_KEYS: [&str; 2] = ["SHA256:uQ9p7tNCTPOgnbi5ZeCcoQ05hmB/7LSru04XUVWHCMw", "SHA256:LeGKgsExjipQn+izFytv2AQAh7dN3n0m0lGs+csppiU"];

fn have(program: &str) -> bool {
    let found = Command::new(program).arg("-?").stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok();
    if !found {
        eprintln!("skipped: no {program} on PATH");
    }
    found
}

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("pill-release-openssh-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn run(program: &str, args: &[&str], stdin: &[u8], dir: &Path) -> Output {
    let mut child = Command::new(program).args(args).current_dir(dir).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
    child.stdin.take().unwrap().write_all(stdin).unwrap();
    child.wait_with_output().unwrap()
}

fn said(out: &Output) -> String {
    format!("exit {:?}\nstdout: {}\nstderr: {}", out.status.code(), String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr))
}

/// A YubiKey's public key, of a test seed, under `application`.
fn sk(key: &SigningKey, application: &str) -> PublicKey {
    PublicKey::SkEd25519 { key: key.verifying_key().to_bytes(), application: application.into() }
}

/// A root like `keys/root.json`'s: two YubiKeys whose PIN is required.
fn yubikey_root() -> Root {
    Root {
        schema: 1,
        root_version: 1,
        threshold: 1,
        keys: vec![
            RootKey { id: "yubikey-primary".into(), key: sk(&test::primary(), "ssh:pill-release").to_openssh(), require_uv: true, device: None },
            RootKey { id: "yubikey-backup".into(), key: sk(&test::backup(), "ssh:pill-release").to_openssh(), require_uv: true, device: None },
        ],
        revoked: vec![],
        test: false,
    }
}

/// `ssh-keygen -Y verify` of `message` against an allowed signers file.
fn ssh_verify(dir: &Path, signers: &str, principal: &str, namespace: &str, sig: &str, message: &[u8]) -> Output {
    std::fs::write(dir.join("allowed_signers"), signers).unwrap();
    std::fs::write(dir.join("message.sig"), sig).unwrap();
    run("ssh-keygen", &["-Y", "verify", "-f", "allowed_signers", "-I", principal, "-n", namespace, "-s", "message.sig"], message, dir)
}

#[test]
fn openssh_takes_the_allowed_signers_of_a_yubikey_root() {
    if !have("ssh-keygen") {
        return;
    }
    let dir = scratch("allowed");
    let root = yubikey_root();
    let signers = root.allowed_signers("pill-release");
    assert!(!signers.contains("verify-required"), "OpenSSH refuses a line with verify-required:\n{signers}");
    let message = b"{\"a\": \"manifest\"}\n";
    for (key, flags) in [(test::primary(), UP_UV), (test::backup(), UP_UV), (test::primary(), FLAG_USER_PRESENT)] {
        let sig = sign_sk_for_tests(&key, "ssh:pill-release", flags, 3, message, MANIFEST_NAMESPACE);
        let out = ssh_verify(&dir, &signers, "pill-release", MANIFEST_NAMESPACE, &sig, message);
        assert!(out.status.success(), "a YubiKey of the root, flags {flags:#x}: {}", said(&out));
        // pill-release takes it only with its PIN.
        let taken = root.check(message, MANIFEST_NAMESPACE, &[sig]);
        assert_eq!(taken.is_ok(), flags == UP_UV, "{taken:?}");
    }
    // A key the root does not name, another namespace, other bytes: refused.
    let stranger = sign_sk_for_tests(&test::stranger(), "ssh:pill-release", UP_UV, 1, message, MANIFEST_NAMESPACE);
    assert!(!ssh_verify(&dir, &signers, "pill-release", MANIFEST_NAMESPACE, &stranger, message).status.success());
    let other_ns = sign_sk_for_tests(&test::primary(), "ssh:pill-release", UP_UV, 1, message, "git");
    assert!(!ssh_verify(&dir, &signers, "pill-release", MANIFEST_NAMESPACE, &other_ns, message).status.success());
    let good = sign_sk_for_tests(&test::primary(), "ssh:pill-release", UP_UV, 1, message, MANIFEST_NAMESPACE);
    assert!(!ssh_verify(&dir, &signers, "pill-release", MANIFEST_NAMESPACE, &good, b"another manifest").status.success());
    // The line OpenSSH would refuse, to show why it is never written.
    let refused = signers.replace("namespaces=\"pill-release\"", "namespaces=\"pill-release\",verify-required");
    let out = ssh_verify(&dir, &refused, "pill-release", MANIFEST_NAMESPACE, &good, message);
    assert!(!out.status.success(), "this OpenSSH takes verify-required in allowed signers now: {}", said(&out));
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn the_pinned_roots_allowed_signers_parse_in_openssh() {
    if !have("ssh-keygen") {
        return;
    }
    let dir = scratch("pinned");
    let root = pill_release::keys::pinned_root();
    let signers = root.allowed_signers("pill-release");
    let expected_ssh = root
        .keys
        .iter()
        .filter(|k| matches!(pill_release::root::ReleaseKey::parse(&k.key), Ok(pill_release::root::ReleaseKey::OpenSsh(_))))
        .count();
    assert_eq!(signers.lines().count(), expected_ssh);
    // No key here signs for it; every line must still parse, or the real
    // release would be refused as this one is.
    let message = b"m";
    let sig = sign_sk_for_tests(&test::stranger(), "ssh:pill-release", UP_UV, 1, message, MANIFEST_NAMESPACE);
    let out = ssh_verify(&dir, &signers, "pill-release", MANIFEST_NAMESPACE, &sig, message);
    assert!(!out.status.success());
    let err = String::from_utf8_lossy(&out.stderr);
    assert!(!err.contains("bad options") && !err.contains("invalid"), "a line of the baked keys does not parse: {}", said(&out));
    let _ = std::fs::remove_dir_all(dir);
}

/// `install.sh`'s signature check, run alone: `ssh-keygen -vv -Y verify`
/// against `signers`, then its own `pin_given` on what that said, as
/// install.sh runs them (`… || die`).
fn install_sh_takes(dir: &Path, signers: &str, sig: &str, message: &[u8]) -> bool {
    let script = std::fs::read_to_string(format!("{PILL_DIR}/scripts/install.sh")).unwrap();
    let start = script.find("\npin_given() {").expect("install.sh defines pin_given") + 1;
    let end = start + script[start..].find("\n}\n").expect("pin_given ends") + 3;
    std::fs::write(dir.join("allowed_signers"), signers).unwrap();
    std::fs::write(dir.join("m"), message).unwrap();
    std::fs::write(dir.join("m.sig"), sig).unwrap();
    let program = format!(
        "set -euo pipefail\n{}ssh-keygen -vv -Y verify -f allowed_signers -I pill-release -n pill-release -s m.sig <m >verify.log 2>&1 || exit 2\npin_given verify.log || exit 1\n",
        &script[start..end]
    );
    run("bash", &["-c", &program], b"", dir).status.success()
}

/// Armors a blob as `ssh-keygen` does.
fn armor(blob: &[u8]) -> String {
    let b64 = STANDARD.encode(blob);
    let lines: Vec<&str> = b64.as_bytes().chunks(70).map(|c| std::str::from_utf8(c).unwrap()).collect();
    format!("-----BEGIN SSH SIGNATURE-----\n{}\n-----END SSH SIGNATURE-----\n", lines.join("\n"))
}

fn unarmor(sig: &str) -> Vec<u8> {
    STANDARD.decode(sig.lines().filter(|l| !l.starts_with("-----")).collect::<String>()).unwrap()
}

#[test]
fn install_sh_takes_a_yubikey_signature_only_with_its_touch_and_pin() {
    if !have("bash") || !have("ssh-keygen") {
        return;
    }
    let dir = scratch("pin");
    let signers = yubikey_root().allowed_signers("pill-release");
    let m = b"manifest";
    let sk_sig = |flags| sign_sk_for_tests(&test::primary(), "ssh:pill-release", flags, 0x0102_0304, m, MANIFEST_NAMESPACE);
    // ssh-keygen -Y verify alone takes every one of these: the flags are
    // install.sh's to check.
    for flags in [UP_UV, FLAG_USER_PRESENT, FLAG_USER_VERIFIED, 0] {
        let out = ssh_verify(&dir, &signers, "pill-release", MANIFEST_NAMESPACE, &sk_sig(flags), m);
        assert!(out.status.success(), "flags {flags:#x}: {}", said(&out));
    }
    assert!(install_sh_takes(&dir, &signers, &sk_sig(UP_UV), m), "touched, PIN given");
    assert!(install_sh_takes(&dir, &signers, &sk_sig(UP_UV | 0x40), m), "other flags beside them");
    assert!(!install_sh_takes(&dir, &signers, &sk_sig(FLAG_USER_PRESENT), m), "touched, no PIN");
    assert!(!install_sh_takes(&dir, &signers, &sk_sig(FLAG_USER_VERIFIED), m), "PIN, no touch");
    assert!(!install_sh_takes(&dir, &signers, &sk_sig(0), m), "neither");
    // A plain Ed25519 key of the root's (the test keys') has no flags.
    let plain = test::root().allowed_signers("pill-release");
    assert!(install_sh_takes(&dir, &plain, &sign_ed25519(&test::primary(), m, MANIFEST_NAMESPACE), m));
    // Bytes after the signature that would read as a PIN: never taken.
    let mut padded = unarmor(&sk_sig(FLAG_USER_PRESENT));
    padded.extend_from_slice(&[UP_UV, 0, 0, 0, 9]);
    assert!(!install_sh_takes(&dir, &signers, &armor(&padded), m), "trailing bytes");
    // A key the root does not name, with its PIN: refused by ssh-keygen.
    let stranger = sign_sk_for_tests(&test::stranger(), "ssh:pill-release", UP_UV, 1, m, MANIFEST_NAMESPACE);
    assert!(!install_sh_takes(&dir, &signers, &stranger, m));
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn pin_given_fails_closed_on_what_it_cannot_read() {
    if !have("bash") {
        return;
    }
    let dir = scratch("pin-closed");
    let script = std::fs::read_to_string(format!("{PILL_DIR}/scripts/install.sh")).unwrap();
    let start = script.find("\npin_given() {").unwrap() + 1;
    let end = start + script[start..].find("\n}\n").unwrap() + 3;
    let good_sk = "Good \"pill-release\" signature for pill-release with ED25519-SK key SHA256:x\n";
    // As ssh-keygen logs to stderr: lines ending in \r\n.
    let details = |flags: &str| format!("debug2: sig_verify: signature details: counter = 7, flags = 0x{flags}\r\n");
    let takes = |log: String| {
        std::fs::write(dir.join("verify.log"), log).unwrap();
        run("bash", &["-c", &format!("set -euo pipefail\n{}pin_given verify.log || exit 1\n", &script[start..end])], b"", &dir).status.success()
    };
    assert!(takes(format!("{}{good_sk}", details("05"))));
    assert!(takes(format!("{}{good_sk}", details("05").replace('\r', ""))), "\\n alone too");
    assert!(!takes(format!("{}{good_sk}", details("01"))), "touched, no PIN");
    assert!(!takes(good_sk.to_owned()), "no flags printed (an OpenSSH before 8.2)");
    assert!(!takes(format!("{}{}{good_sk}", details("05"), details("01"))), "two signatures' flags");
    assert!(!takes(format!("{}Good \"pill-release\" signature for pill-release with ECDSA-SK key SHA256:x\n", details("05"))), "another kind of key");
    assert!(!takes(format!("x{}{good_sk}", details("05"))), "a details line not ssh-keygen's own");
    assert!(!takes(String::new()), "nothing verified");
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn install_ps1_takes_a_yubikey_signature_only_with_its_touch_and_pin() {
    if !have("ssh-keygen") || !have("pwsh") {
        return;
    }
    let dir = scratch("pin-ps1");
    let script = std::fs::read_to_string(format!("{PILL_DIR}/scripts/install.ps1")).unwrap();
    let start = script.find("\nfunction Test-PinGiven(").expect("install.ps1 defines Test-PinGiven") + 1;
    let end = start + script[start..].find("\n}\n").expect("Test-PinGiven ends") + 3;
    std::fs::write(dir.join("pin.ps1"), format!("{}if (Test-PinGiven ([IO.File]::ReadAllText($args[0]))) {{ exit 0 }} else {{ exit 1 }}\n", &script[start..end])).unwrap();
    let signers = yubikey_root().allowed_signers("pill-release");
    let m = b"manifest";
    let takes = |signers: &str, sig: String| {
        let out = ssh_verify(&dir, signers, "pill-release", MANIFEST_NAMESPACE, &sig, m);
        assert!(out.status.success(), "{}", said(&out));
        // As install.ps1 runs it: -vv, stdout then stderr.
        let out = run("ssh-keygen", &["-vv", "-Y", "verify", "-f", "allowed_signers", "-I", "pill-release", "-n", "pill-release", "-s", "message.sig"], m, &dir);
        let mut log = out.stdout.clone();
        log.extend_from_slice(&out.stderr);
        std::fs::write(dir.join("verify.log"), log).unwrap();
        run("pwsh", &["-NoProfile", "-NonInteractive", "-File", "pin.ps1", "verify.log"], b"", &dir).status.success()
    };
    let sk_sig = |flags| sign_sk_for_tests(&test::primary(), "ssh:pill-release", flags, 9, m, MANIFEST_NAMESPACE);
    assert!(takes(&signers, sk_sig(UP_UV)), "touched, PIN given");
    assert!(!takes(&signers, sk_sig(FLAG_USER_PRESENT)), "touched, no PIN");
    assert!(!takes(&signers, sk_sig(FLAG_USER_VERIFIED)), "PIN, no touch");
    assert!(!takes(&signers, sk_sig(0)), "neither");
    assert!(takes(&test::root().allowed_signers("pill-release"), sign_ed25519(&test::primary(), m, MANIFEST_NAMESPACE)), "a plain key");
    let _ = std::fs::remove_dir_all(dir);
}

/// The maintainers file's key lines: (principal, options, key, rest).
fn maintainer_lines() -> Vec<(String, String, String, String)> {
    let text = std::fs::read_to_string(format!("{PILL_DIR}/scripts/maintainers_allowed_signers")).unwrap();
    text.lines()
        .filter(|l| !l.trim().is_empty() && !l.trim_start().starts_with('#'))
        .map(|l| {
            let w: Vec<&str> = l.split_whitespace().collect();
            assert!(w.len() >= 4, "`{l}` is not `<principal> <options> <type> <key> [comment]`");
            (w[0].to_owned(), w[1].to_owned(), format!("{} {}", w[2], w[3]), w[4..].join(" "))
        })
        .collect()
}

#[test]
fn the_maintainers_file_is_the_two_yubikey_tag_keys() {
    let lines = maintainer_lines();
    assert_eq!(lines.len(), TAG_KEYS.len(), "{lines:?}");
    for ((principal, options, key, _), fingerprint) in lines.iter().zip(TAG_KEYS) {
        assert_eq!(principal, "abdullah@pill.dev");
        assert_eq!(options, "namespaces=\"git\"", "OpenSSH's allowed signers take no verify-required");
        let public = PublicKey::parse_openssh(key).unwrap();
        assert_eq!(public.fingerprint(), fingerprint);
        assert!(matches!(&public, PublicKey::SkEd25519 { application, .. } if application == "ssh:pill-tags"), "{public:?}");
    }
}

/// A signed tag on a new commit in a new repository at `dir`, its
/// signature made by `sign` over the tag's payload.
fn signed_tag(dir: &Path, sign: impl Fn(&[u8]) -> String) {
    let git = |args: &[&str]| {
        let out = Command::new("git")
            .args(["-c", "user.name=T", "-c", "user.email=t@pill.dev", "-c", "init.defaultBranch=main", "-c", "commit.gpgsign=false"])
            .args(args)
            .current_dir(dir)
            .output()
            .unwrap();
        assert!(out.status.success(), "git {args:?}: {}", said(&out));
        String::from_utf8(out.stdout).unwrap().trim().to_owned()
    };
    git(&["init", "-q"]);
    git(&["commit", "-q", "--allow-empty", "-m", "a release"]);
    let commit = git(&["rev-parse", "HEAD"]);
    let payload = format!("object {commit}\ntype commit\ntag v0.0.1\ntagger T <t@pill.dev> 1796000000 +0000\n\nv0.0.1\n");
    let tag = format!("{payload}{}", sign(payload.as_bytes()));
    let out = run("git", &["mktag"], tag.as_bytes(), dir);
    assert!(out.status.success(), "git mktag: {}", said(&out));
    git(&["update-ref", "refs/tags/v0.0.1", String::from_utf8_lossy(&out.stdout).trim()]);
}

/// `git verify-tag` as the release workflow runs it.
fn verify_tag(dir: &Path, signers: &str) -> Output {
    std::fs::write(dir.join("signers"), signers).unwrap();
    let file = dir.join("signers");
    let file = file.to_str().unwrap();
    let config = format!("gpg.ssh.allowedSignersFile={file}");
    run("git", &["-c", "gpg.format=ssh", "-c", &config, "verify-tag", "v0.0.1"], b"", dir)
}

#[test]
fn a_tag_signed_by_a_yubikey_in_the_maintainers_file_verifies_as_the_release_workflow_checks_it() {
    if !have("ssh-keygen") || !have("git") {
        return;
    }
    let real = std::fs::read_to_string(format!("{PILL_DIR}/scripts/maintainers_allowed_signers")).unwrap();
    // The maintainers file, its keys swapped for test YubiKeys, nothing else.
    let swapped = |keys: [&SigningKey; 2]| {
        let mut text = real.clone();
        for ((_, _, key, _), with) in maintainer_lines().iter().zip(keys) {
            text = text.replace(key.as_str(), &sk(with, "ssh:pill-tags").to_openssh());
        }
        text
    };
    let signers = swapped([&test::primary(), &test::backup()]);
    assert_ne!(signers, real);
    for (name, key) in [("primary", test::primary()), ("backup", test::backup())] {
        let dir = scratch(&format!("tag-{name}"));
        signed_tag(&dir, |payload| sign_sk_for_tests(&key, "ssh:pill-tags", UP_UV, 7, payload, "git"));
        let out = verify_tag(&dir, &signers);
        assert!(out.status.success(), "the {name} tag key's tag: {}", said(&out));
        assert!(String::from_utf8_lossy(&out.stderr).contains("abdullah@pill.dev"), "{}", said(&out));
        // The real file parses (every line), and names no test key.
        let out = verify_tag(&dir, &real);
        assert!(!out.status.success(), "a test key's tag verified against the real maintainers' keys");
        let err = String::from_utf8_lossy(&out.stderr);
        assert!(!err.contains("bad options") && !err.contains("invalid"), "a line of maintainers_allowed_signers does not parse: {}", said(&out));
        let _ = std::fs::remove_dir_all(dir);
    }
    // A tag signed by a key it does not name, or for another namespace.
    let dir = scratch("tag-stranger");
    signed_tag(&dir, |payload| sign_sk_for_tests(&test::stranger(), "ssh:pill-tags", UP_UV, 7, payload, "git"));
    assert!(!verify_tag(&dir, &signers).status.success());
    let _ = std::fs::remove_dir_all(dir);
    let dir = scratch("tag-namespace");
    signed_tag(&dir, |payload| sign_sk_for_tests(&test::primary(), "ssh:pill-tags", UP_UV, 7, payload, MANIFEST_NAMESPACE));
    assert!(!verify_tag(&dir, &signers).status.success());
    let _ = std::fs::remove_dir_all(dir);
}
