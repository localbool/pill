//! A uv install's version is checked by `uv tool list`, not the program's
//! `--version` (`edgartools --version` exits 1): spec #11748, Minor 5.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use pill_plugin::installer::{
    build_package_install_argv, check_git_rev, check_git_url, check_install_spec, check_component, check_uv_constraints, check_uv_git_source, check_uv_with, constraints_digest, extras_digest, install_key, with_digest, versioned_install_dir, GIT_URL_LEN_MOST, INSTALL_COMPONENT_MAX_LEN, INSTALL_KEY_CONSTRAINTS_LEN, INSTALL_KEY_EXTRAS_LEN, INSTALL_KEY_REV_LEN, INSTALL_KEY_WITH_LEN, check_uv_tool_list, normalize_pep440, parse_uv_tool_list, uv_base_package_name, InstallPlan, InstallSpec, InstallStrategy, PlatformTarget, VersionCheck, UV_CONSTRAINTS_MOST,
    UV_CONSTRAINT_LEN_MOST, UV_WITH_LEN_MOST, UV_WITH_MOST,
};

const INSTALL_DIR: &str = "/opt/pill/installs/dev.example.tool/1.0.0";

const LIST: &str = "\
warning: Ignoring malformed tool `broken` (run `uv tool uninstall broken` to remove)
EdgarTools v3.14.2
- edgar
ruff v0.6.9 [required: ==0.6.9]
- ruff
black v24.8.0 (from git+https://github.com/psf/black)
- black
- blackd
foo_bar.baz v1.0.0
- v2tool
";

fn pairs(items: &[(&str, &str)]) -> Vec<(String, String)> {
    items.iter().map(|(name, version)| (name.to_string(), version.to_string())).collect()
}

fn spec(strategy: InstallStrategy, version: &str, package: &str) -> InstallSpec {
    InstallSpec { strategy, version: Some(version.into()), sha256: BTreeMap::new(), download_urls: BTreeMap::new(), package_spec: Some(package.into()), asset_pattern: None, asset_patterns: BTreeMap::new(), no_auto_update: true, allow_scripts: false, constraints: Vec::new(), with: Vec::new(), git_url: None, git_rev: None, max_download_bytes: None, max_unpacked_bytes: None, python: None }
}

#[test]
fn parses_tool_lines_and_skips_the_rest() {
    assert_eq!(parse_uv_tool_list(LIST), pairs(&[("edgartools", "3.14.2"), ("ruff", "0.6.9"), ("black", "24.8.0"), ("foo-bar-baz", "1.0.0")]));
    assert!(parse_uv_tool_list("").is_empty());
    assert!(parse_uv_tool_list("No tools installed\n").is_empty());
    assert!(parse_uv_tool_list("warning: v1.0 is odd\nerror: v2 too\n- v3tool\n\n").is_empty());
    assert_eq!(parse_uv_tool_list("ruff v0.6.9\r\n- ruff\r\n"), pairs(&[("ruff", "0.6.9")]));
}

#[test]
fn base_name_drops_extras_versions_and_markers() {
    assert_eq!(uv_base_package_name("edgartools[ai]"), "edgartools");
    assert_eq!(uv_base_package_name("pkg[a,b-c]"), "pkg");
    assert_eq!(uv_base_package_name("ruff==0.6.9"), "ruff");
    assert_eq!(uv_base_package_name("foo_bar.baz>=1,<2"), "foo_bar.baz");
    assert_eq!(uv_base_package_name("pkg[ai]==1.2; python_version < \"3.12\""), "pkg");
    assert_eq!(uv_base_package_name("pkg ; sys_platform == 'linux'"), "pkg");
    assert_eq!(uv_base_package_name("huggingface_hub"), "huggingface_hub");
}

#[test]
fn names_match_once_normalized() {
    check_uv_tool_list(LIST, "edgartools", "3.14.2").unwrap();
    check_uv_tool_list(LIST, "EdgarTools[ai]", "3.14.2").unwrap();
    check_uv_tool_list(LIST, "Foo-Bar-Baz", "1.0.0").unwrap();
    check_uv_tool_list("Foo-Bar-Baz v1.0.0\n", "foo_bar.baz", "1.0.0").unwrap();
}

#[test]
fn versions_match_with_or_without_a_leading_v() {
    check_uv_tool_list(LIST, "ruff", "0.6.9").unwrap();
    check_uv_tool_list(LIST, "ruff", "v0.6.9").unwrap();
    check_uv_tool_list(LIST, "black", "24.8.0").unwrap();
}

#[test]
fn another_version_is_refused() {
    let wrong = check_uv_tool_list(LIST, "edgartools[ai]", "3.14.1").unwrap_err().to_string();
    assert!(wrong.contains("3.14.2") && wrong.contains("3.14.1") && wrong.contains("edgartools"), "{wrong}");
    assert!(check_uv_tool_list(LIST, "ruff", "0.6.90").is_err());
    assert!(check_uv_tool_list(LIST, "ruff", "0.6").is_err());
}

#[test]
fn a_missing_package_is_refused() {
    let missing = check_uv_tool_list(LIST, "huggingface_hub", "0.11.0").unwrap_err().to_string();
    assert!(missing.contains("huggingface_hub") && missing.contains("not installed"), "{missing}");
    assert!(check_uv_tool_list("", "edgartools", "3.14.2").is_err());
    // A program's name is not the package's.
    assert!(check_uv_tool_list(LIST, "edgar", "3.14.2").is_err());
    assert!(check_uv_tool_list(LIST, "blackd", "24.8.0").is_err());
}

#[test]
fn only_uv_plans_check_by_uv_tool_list() {
    let InstallPlan::Command { version_check, expected_version, .. } = build_package_install_argv(&spec(InstallStrategy::Uv, "v6.6.0", "edgartools[ai]"), PlatformTarget::DarwinArm64, Path::new(INSTALL_DIR)).unwrap() else { panic!("a command") };
    assert_eq!(expected_version, "6.6.0");
    assert_eq!(version_check, VersionCheck::UvToolList { argv: vec!["uv".into(), "tool".into(), "list".into()], package: "edgartools".into() });
    // npm is checked by `node_modules/<package>/package.json`, scoped or not.
    for (version, package) in [("10.2.0", "@heroku/cli"), ("39.3.0", "vercel")] {
        let InstallPlan::Command { argv, version_check, .. } = build_package_install_argv(&spec(InstallStrategy::Npm, version, package), PlatformTarget::DarwinArm64, Path::new(INSTALL_DIR)).unwrap() else { panic!("a command") };
        assert_eq!(version_check, VersionCheck::NpmPackageJson { package: package.into() }, "{package}");
        assert_eq!(argv.last().map(String::as_str), Some(format!("{package}@{version}").as_str()));
    }
    for (strategy, version, package) in [(InstallStrategy::Cargo, "3.0.1", "linear-cli"), (InstallStrategy::BrewFallback, "7.1.1", "imagemagick")] {
        let InstallPlan::Command { version_check, .. } = build_package_install_argv(&spec(strategy, version, package), PlatformTarget::DarwinArm64, Path::new(INSTALL_DIR)).unwrap() else { panic!("a command") };
        assert_eq!(version_check, VersionCheck::Program, "{strategy:?}");
    }
}

/// A3b-2 Review 1 Minor 12: versions compare as PEP 440 normalizes them.
#[test]
fn versions_compare_as_pep_440_normalizes_them() {
    for (a, b) in [("1.0.0-rc1", "1.0.0rc1"), ("1.0.0.RC1", "1.0.0rc1"), ("1.0.0c1", "1.0.0rc1"), ("1.0.0-alpha1", "1.0.0a1"), ("1.0.0.beta.2", "1.0.0b2"), ("1.0-post1", "1.0.post1"), ("1.0.0_dev3", "1.0.0.dev3"), ("v2.1.0", "2.1.0"), ("2024.01.05", "2024.1.5"), ("1.0+Local-Build", "1.0+local.build")] {
        assert_eq!(normalize_pep440(a), normalize_pep440(b), "{a} {b}");
    }
    for (a, b) in [("1.0.0", "1.0.1"), ("1.0.0rc1", "1.0.0rc2"), ("1.0.0", "1.0.0rc1"), ("1.0.0a1", "1.0.0b1")] {
        assert_ne!(normalize_pep440(a), normalize_pep440(b), "{a} {b}");
    }
    assert!(check_uv_tool_list("tool v1.0.0rc1\n- tool\n", "tool", "1.0.0-rc1").is_ok());
    assert!(check_uv_tool_list("tool v1.0.0rc2\n- tool\n", "tool", "1.0.0-rc1").is_err());
}

// ------------------------------------- uv dependency bounds (`constraints`)
// Plugin Validator & Installer Hardening (`waves/active` #13283 §2.3): a uv
// install may bound its dependencies (`mcp<2`), each passed as `--with`.

fn bounded(package: &str, constraints: &[&str]) -> InstallSpec {
    let mut spec = spec(InstallStrategy::Uv, "0.1.0", package);
    spec.constraints = constraints.iter().map(|c| c.to_string()).collect();
    spec
}

/// The plan's argument vector and the files it writes first.
fn plan_of(spec: &InstallSpec) -> (Vec<String>, BTreeMap<PathBuf, String>) {
    match build_package_install_argv(spec, PlatformTarget::LinuxX86_64, Path::new(INSTALL_DIR)).unwrap() {
        InstallPlan::Command { argv, files, .. } => (argv, files),
        other => panic!("a command, not {other:?}"),
    }
}

/// `<INSTALL_DIR>/constraints.txt`, as the plan names it.
fn constraints_file() -> PathBuf {
    Path::new(INSTALL_DIR).join("constraints.txt")
}

/// Review 1 P1-1 (#13527), amended in #13543: bounds go to uv as a
/// constraints file (`--constraints`), which only bounds what the package
/// installs anyway; never as `--with`, which would install whatever it names.
#[test]
fn uv_constraints_are_a_constraints_file_before_the_pinned_package() {
    let file = constraints_file().to_str().unwrap().to_string();
    assert_eq!(file, format!("{INSTALL_DIR}/constraints.txt"));
    let one = bounded("inbody-api-mcp", &["mcp<2"]);
    assert_eq!(check_install_spec(&one), Vec::<String>::new());
    let (argv, files) = plan_of(&one);
    assert_eq!(argv, vec!["uv", "tool", "install", "--no-cache", "--python", "3.12", "--no-build", "--constraints", file.as_str(), "inbody-api-mcp==0.1.0"]);
    assert_eq!(files, BTreeMap::from([(constraints_file(), "mcp<2\n".to_string())]));
    assert!(!argv.iter().any(|arg| arg == "--with" || arg == "-w" || arg.starts_with("--with=")), "{argv:?}");

    let many = bounded("inbody-api-mcp", &["mcp>=1.0,<2", "pydantic~=2.9.0", "httpx!=0.28.0", "anyio>=4.0.0rc1,<5.dev0", "Foo.Bar==1.0.post2"]);
    assert_eq!(check_install_spec(&many), Vec::<String>::new());
    let (argv, files) = plan_of(&many);
    assert_eq!(argv, vec!["uv", "tool", "install", "--no-cache", "--python", "3.12", "--no-build", "--constraints", file.as_str(), "inbody-api-mcp==0.1.0"]);
    assert_eq!(files, BTreeMap::from([(constraints_file(), "mcp>=1.0,<2\npydantic~=2.9.0\nhttpx!=0.28.0\nanyio>=4.0.0rc1,<5.dev0\nFoo.Bar==1.0.post2\n".to_string())]));
    // Every file is inside the version's own folder.
    assert!(files.keys().all(|path| path.starts_with(INSTALL_DIR) && path.parent() == Some(Path::new(INSTALL_DIR))));

    // With scripts allowed, still bounded; the version check is the package's own.
    let mut scripts = bounded("edgartools[ai]", &["mcp<2"]);
    scripts.allow_scripts = true;
    let InstallPlan::Command { argv, version_check, files, .. } = build_package_install_argv(&scripts, PlatformTarget::LinuxX86_64, Path::new(INSTALL_DIR)).unwrap() else { panic!("a command") };
    assert_eq!(argv, vec!["uv", "tool", "install", "--no-cache", "--python", "3.12", "--constraints", file.as_str(), "edgartools[ai]==0.1.0"]);
    assert_eq!(files, BTreeMap::from([(constraints_file(), "mcp<2\n".to_string())]));
    assert_eq!(version_check, VersionCheck::UvToolList { argv: vec!["uv".into(), "tool".into(), "list".into()], package: "edgartools".into() });
    // Wheels only and uv's own list, with bounds as without.
    let InstallPlan::Command { argv, version_check, .. } = build_package_install_argv(&many, PlatformTarget::DarwinArm64, Path::new(INSTALL_DIR)).unwrap() else { panic!("a command") };
    assert!(argv.contains(&"--no-build".to_string()), "{argv:?}");
    assert_eq!(version_check, VersionCheck::UvToolList { argv: vec!["uv".into(), "tool".into(), "list".into()], package: "inbody-api-mcp".into() });

    // None given: no flag, no file.
    let (argv, files) = plan_of(&bounded("tool", &[]));
    assert_eq!(argv, vec!["uv", "tool", "install", "--no-cache", "--python", "3.12", "--no-build", "tool==0.1.0"]);
    assert!(files.is_empty());
    // Nor does any other package manager write a file.
    for (strategy, version, package) in [(InstallStrategy::Npm, "10.2.0", "@heroku/cli"), (InstallStrategy::Cargo, "3.0.1", "linear-cli"), (InstallStrategy::BrewFallback, "7.1.1", "imagemagick")] {
        let InstallPlan::Command { files, .. } = build_package_install_argv(&spec(strategy, version, package), PlatformTarget::LinuxX86_64, Path::new(INSTALL_DIR)).unwrap() else { panic!("a command") };
        assert!(files.is_empty(), "{strategy:?}");
    }
}

/// Review 1 M1 (#13527): `~=` takes two release segments at least.
#[test]
fn a_compatible_release_bound_takes_two_segments() {
    for good in ["pydantic~=2.9", "pydantic~=2.9.0", "mcp~=1.2a1", "mcp>=1.0,~=1.2", "mcp~=1.2.post1"] {
        assert_eq!(check_install_spec(&bounded("tool", &[good])), Vec::<String>::new(), "{good}");
    }
    for bad in ["mcp~=1", "mcp~=1a1", "mcp>=1.0,~=2", "mcp~=1.post1", "mcp~=", "mcp~=.1"] {
        let wrong = check_install_spec(&bounded("tool", &[bad]));
        assert_eq!(wrong.len(), 1, "{bad}: {wrong:?}");
        assert!(wrong[0].contains("not a PyPI name with bounded PEP 440 comparators"), "{bad}: {wrong:?}");
    }
}

#[test]
fn uv_constraints_are_bounded_pypi_specifiers_only() {
    let long_name = format!("{}<2", "a".repeat(UV_CONSTRAINT_LEN_MOST - 1));
    for bad in [
        // A bare package: no bound at all.
        "mcp",
        "-r requirements.txt",
        "--index-url=https://evil.example.com",
        "-emcp<2",
        "mcp @ https://evil.example.com/mcp.whl",
        "mcp@https://evil.example.com/mcp.whl",
        "./mcp",
        "/tmp/mcp<2",
        "C:\\mcp<2",
        "mcp<2;python_version<'3.12'",
        "mcp<2 ; sys_platform == 'linux'",
        "mcp < 2",
        "mcp<2\t",
        "mcp<2\n",
        "mcp[cli]<2",
        "mcp==1.*",
        "mcp==*",
        "mcp<",
        "mcp<2,",
        "mcp=2",
        "mcp===2",
        "mcp<v2",
        "mcp-<2",
        "",
        long_name.as_str(),
    ] {
        let wrong = check_install_spec(&bounded("tool", &[bad]));
        assert_eq!(wrong.len(), 1, "{bad:?}: {wrong:?}");
        assert!(wrong[0].starts_with("install.constraints"), "{bad:?}: {wrong:?}");
        assert!(build_package_install_argv(&bounded("tool", &[bad]), PlatformTarget::LinuxX86_64, Path::new(INSTALL_DIR)).is_err(), "{bad:?}");
    }
    // At the longest, still taken.
    let longest = format!("{}<2", "a".repeat(UV_CONSTRAINT_LEN_MOST - 2));
    assert_eq!(longest.len(), UV_CONSTRAINT_LEN_MOST);
    assert_eq!(check_install_spec(&bounded("tool", &[&longest])), Vec::<String>::new());
}

#[test]
fn uv_constraints_bound_each_other_package_once() {
    // One package, twice, however its name is written (PEP 503).
    for (a, b) in [("mcp>=1.0", "mcp<2"), ("foo_bar<2", "Foo.Bar>=1"), ("foo-bar<2", "FOO__BAR!=1.5")] {
        let wrong = check_uv_constraints(&[a.to_string(), b.to_string()], Some("tool"));
        assert_eq!(wrong.len(), 1, "{a} {b}: {wrong:?}");
        assert!(wrong[0].contains("twice"), "{wrong:?}");
    }
    // Never the package itself, which version already pins, extras or not.
    for (package, own) in [("inbody-api-mcp", "inbody-api-mcp<1"), ("inbody-api-mcp", "Inbody_API.mcp>=0.1"), ("edgartools[ai]", "edgartools<4")] {
        let wrong = check_install_spec(&bounded(package, &[own]));
        assert_eq!(wrong.len(), 1, "{package} {own}: {wrong:?}");
        assert!(wrong[0].contains("bounds the package itself"), "{wrong:?}");
    }
    // At most UV_CONSTRAINTS_MOST, said in one short line past it.
    let names: Vec<String> = (0..UV_CONSTRAINTS_MOST).map(|n| format!("p{n}<2")).collect();
    let refs: Vec<&str> = names.iter().map(String::as_str).collect();
    assert_eq!(check_install_spec(&bounded("tool", &refs)), Vec::<String>::new());
    let flood: Vec<String> = (0..10_000).map(|n| format!("p{n}<2")).collect();
    let started = std::time::Instant::now();
    let wrong = check_uv_constraints(&flood, Some("tool"));
    assert!(started.elapsed() < std::time::Duration::from_millis(200), "took {:?}", started.elapsed());
    assert_eq!(wrong, vec![format!("install.constraints gives 10000: at most {UV_CONSTRAINTS_MOST}")]);
    let over: Vec<&str> = (0..=UV_CONSTRAINTS_MOST).map(|n| refs.get(n).copied().unwrap_or("q<2")).collect();
    assert_eq!(check_install_spec(&bounded("tool", &over)), vec![format!("install.constraints gives {}: at most {UV_CONSTRAINTS_MOST}", UV_CONSTRAINTS_MOST + 1)]);
}

#[test]
fn constraints_are_for_uv_only() {
    for strategy in [InstallStrategy::Npm, InstallStrategy::Cargo, InstallStrategy::BrewFallback, InstallStrategy::SystemBinary] {
        let mut spec = spec(strategy, "1.0.0", "tool");
        spec.constraints = vec!["mcp<2".into()];
        let wrong = check_install_spec(&spec);
        assert!(wrong.iter().any(|w| w.starts_with("constraints is for uv only")), "{strategy:?}: {wrong:?}");
        if strategy != InstallStrategy::SystemBinary {
            assert!(build_package_install_argv(&spec, PlatformTarget::LinuxX86_64, Path::new(INSTALL_DIR)).is_err(), "{strategy:?}");
        }
    }
    let remote = InstallSpec { strategy: InstallStrategy::RemoteMcp, version: None, sha256: BTreeMap::new(), download_urls: BTreeMap::new(), package_spec: None, asset_pattern: None, asset_patterns: BTreeMap::new(), no_auto_update: true, allow_scripts: false, constraints: vec!["mcp<2".into()], with: Vec::new(), git_url: None, git_rev: None, max_download_bytes: None, max_unpacked_bytes: None, python: None };
    assert!(check_install_spec(&remote).iter().any(|w| w.starts_with("constraints is for uv only")));
    let mut release = remote.clone();
    release.strategy = InstallStrategy::GithubRelease;
    assert!(check_install_spec(&release).iter().any(|w| w.starts_with("constraints is for uv only")));
    // Read from JSON: left out it is empty, and an empty list is not written back.
    let read: InstallSpec = serde_json::from_value(serde_json::json!({ "strategy": "uv", "version": "0.1.0", "package_spec": "tool", "constraints": ["mcp<2"] })).unwrap();
    assert_eq!(read.constraints, vec!["mcp<2".to_string()]);
    let bare: InstallSpec = serde_json::from_value(serde_json::json!({ "strategy": "uv", "version": "0.1.0", "package_spec": "tool" })).unwrap();
    assert!(bare.constraints.is_empty());
    assert!(serde_json::to_value(&bare).unwrap().get("constraints").is_none());
}

// ------------------------------- commit-pinned git sources (`git_url` + `git_rev`)
// Integrations D2-c follow-up (`waves/active` #21780, Scope A): a package not
// on PyPI (telegram-mcp) installs from one commit of its upstream's own
// repository, built-in manifests only, always with `allow_scripts`.

const TG_URL: &str = "https://github.com/chigwell/telegram-mcp.git";
const TG_REV: &str = "36a598f5abd11036e186bf04ba63a2981d9874d1";

fn git_pinned(package: &str, url: &str, rev: &str) -> InstallSpec {
    let mut spec = spec(InstallStrategy::Uv, "3.5.33", package);
    spec.git_url = Some(url.into());
    spec.git_rev = Some(rev.into());
    spec.allow_scripts = true;
    spec
}

#[test]
fn a_git_pinned_uv_install_is_one_pep_508_direct_reference_checked_by_uvs_list() {
    let pinned = git_pinned("telegram-mcp", TG_URL, TG_REV);
    assert_eq!(check_install_spec(&pinned), Vec::<String>::new());
    assert_eq!(check_uv_git_source(&pinned), Vec::<String>::new());
    let InstallPlan::Command { argv, env, expected_version, version_check, install_dir, bin_dir, files } = build_package_install_argv(&pinned, PlatformTarget::LinuxX86_64, Path::new(INSTALL_DIR)).unwrap() else { panic!("a command") };
    // Built from source: never `--no-build` (it could not work), never `--with`.
    assert_eq!(argv, vec!["uv", "tool", "install", "--no-cache", "--python", "3.12", format!("telegram-mcp @ git+{TG_URL}@{TG_REV}").as_str()]);
    assert_eq!(expected_version, "3.5.33");
    assert_eq!(version_check, VersionCheck::UvToolList { argv: vec!["uv".into(), "tool".into(), "list".into()], package: "telegram-mcp".into() });
    assert_eq!(env.get("UV_TOOL_DIR").map(String::as_str), Some(format!("{INSTALL_DIR}/tools").as_str()));
    assert_eq!(env.get("UV_TOOL_BIN_DIR").map(String::as_str), Some(format!("{INSTALL_DIR}/bin").as_str()));
    assert_eq!((install_dir.as_deref(), bin_dir.as_deref()), (Some(Path::new(INSTALL_DIR)), Some(Path::new(INSTALL_DIR).join("bin").as_path())));
    assert!(files.is_empty());
    // One word: never split, never a second option.
    assert_eq!(argv.iter().filter(|word| word.contains("git+")).count(), 1);

    // Extras and constraints work as for a PyPI pin; the version check is the base package's.
    let mut extras = git_pinned("telegram-mcp[proxy]", TG_URL, TG_REV);
    extras.constraints = vec!["mcp>=1.30,<2".into()];
    assert_eq!(check_install_spec(&extras), Vec::<String>::new());
    let InstallPlan::Command { argv, version_check, files, .. } = build_package_install_argv(&extras, PlatformTarget::DarwinArm64, Path::new(INSTALL_DIR)).unwrap() else { panic!("a command") };
    let file = constraints_file().to_str().unwrap().to_string();
    assert_eq!(argv, vec!["uv", "tool", "install", "--no-cache", "--python", "3.12", "--constraints", file.as_str(), format!("telegram-mcp[proxy] @ git+{TG_URL}@{TG_REV}").as_str()]);
    assert_eq!(files, BTreeMap::from([(constraints_file(), "mcp>=1.30,<2\n".to_string())]));
    assert_eq!(version_check, VersionCheck::UvToolList { argv: vec!["uv".into(), "tool".into(), "list".into()], package: "telegram-mcp".into() });

    // Every other address shape that passes: no .git suffix, other public forges, deeper paths.
    for url in ["https://github.com/chigwell/telegram-mcp", "https://gitlab.com/group/sub_group/repo.git", "https://codeberg.org/o/r", "https://git.example.co.uk/a"] {
        assert_eq!(check_install_spec(&git_pinned("telegram-mcp", url, TG_REV)), Vec::<String>::new(), "{url}");
    }

    // Read from JSON, and written back the same; left out, neither is written.
    let read: InstallSpec = serde_json::from_value(serde_json::json!({ "strategy": "uv", "version": "3.5.33", "package_spec": "telegram-mcp", "git_url": TG_URL, "git_rev": TG_REV, "allow_scripts": true })).unwrap();
    assert_eq!(read, pinned);
    assert_eq!(serde_json::to_value(&read).unwrap()["git_rev"], TG_REV);
    let bare: InstallSpec = serde_json::from_value(serde_json::json!({ "strategy": "uv", "version": "0.1.0", "package_spec": "tool" })).unwrap();
    assert!(bare.git_url.is_none() && bare.git_rev.is_none());
    let written = serde_json::to_value(&bare).unwrap();
    assert!(written.get("git_url").is_none() && written.get("git_rev").is_none());
    // Without a git source, the PyPI pin is unchanged.
    assert_eq!(plan_of(&bare).0, vec!["uv", "tool", "install", "--no-cache", "--python", "3.12", "--no-build", "tool==0.1.0"]);
}

/// `itm_01MA1D4874SJ1Z8ADPM8MJXPY1` (`#21780` Review 1 P2-1): a git-pinned
/// install's folder is keyed by its commit too (`<version>+<rev12>`), so a
/// new commit pinned at the same version is installed anew, never found
/// "there already" by `uv tool list`, which says only the version.
#[test]
fn a_git_pinned_install_is_keyed_by_its_commit_as_well_as_its_version() {
    assert_eq!(INSTALL_KEY_REV_LEN, 12);
    let pinned = git_pinned("telegram-mcp", TG_URL, TG_REV);
    assert_eq!(install_key(&pinned).as_deref(), Some("3.5.33+36a598f5abd1.py312"));
    let hotfix = git_pinned("telegram-mcp", TG_URL, "0123456789abcdef0123456789abcdef01234567");
    assert_eq!(install_key(&hotfix).as_deref(), Some("3.5.33+0123456789ab.py312"));
    assert_ne!(install_key(&pinned), install_key(&hotfix), "a new commit at the same version is a new folder");
    // Extras install more: the same commit asking for them is its own
    // folder (`e-<digest12>`), never the one installed without them.
    let extras = git_pinned("telegram-mcp[proxy]", TG_URL, TG_REV);
    assert_eq!(install_key(&extras).as_deref(), Some("3.5.33+36a598f5abd1.e-3d3e8779d03f.py312"));
    assert_ne!(install_key(&extras), install_key(&pinned));
    // A PyPI pin, a release, a program looked for: the version alone (uv adds its Python, `py312`).
    assert_eq!(install_key(&spec(InstallStrategy::Uv, "0.267.1", "nextcloud-mcp-server")).as_deref(), Some("0.267.1+py312"));
    assert_eq!(install_key(&spec(InstallStrategy::Npm, "1.2.3", "acme")).as_deref(), Some("1.2.3"));
    let mut unpinned = spec(InstallStrategy::SystemBinary, "1.0.0", "tool");
    unpinned.version = None;
    assert_eq!(install_key(&unpinned), None);
    // A rev that is not a full commit SHA adds nothing (and never panics on
    // a short or non-ASCII one): the plan refuses it. Its `allow_scripts`,
    // with no commit pinned, still marks the folder (`s`).
    for bad in ["main".to_owned(), "36a598f".to_owned(), "é".repeat(20), TG_REV.to_uppercase()] {
        let wrong = git_pinned("telegram-mcp", TG_URL, &bad);
        assert_eq!(install_key(&wrong).as_deref(), Some("3.5.33+s.py312"), "{bad:?}");
        assert!(build_package_install_argv(&wrong, PlatformTarget::LinuxX86_64, Path::new(INSTALL_DIR)).is_err(), "{bad:?}");
    }
}

/// `itm_01M9VEWMWDR2VVCFWJ937P7CWW` (N4): a uv install's `constraints`
/// key its folder too (`<version>+c-<digest12>`, `<version>+<rev12>.c-
/// <digest12>` with a commit), so a tightened dependency bound at the same
/// version and commit is installed anew, never found "there already".
#[test]
fn a_uv_installs_constraints_key_its_folder_as_well() {
    assert_eq!(INSTALL_KEY_CONSTRAINTS_LEN, 12);
    // Known answers: SHA-256 over each entry's length (u64, little-endian)
    // then its bytes, in order; the first 12 lowercase hex characters.
    assert_eq!(constraints_digest(&[]), "e3b0c44298fc", "nothing hashed: SHA-256 of no bytes");
    assert_eq!(constraints_digest(&["mcp<2".into()]), "18b900285e4e");
    assert_eq!(constraints_digest(&["mcp<2".into(), "httpx>=0.27,<1".into()]), "a49d1068efeb");
    let telegram_bounds: Vec<String> = ["telethon>=1.45,<2", "mcp>=1.30,<2", "python-dotenv>=1.2.2,<2", "cryptography>=50"].map(String::from).to_vec();
    assert_eq!(constraints_digest(&telegram_bounds), "0fc4c169fb4d");
    // Length-prefixed: entries never run together, and order counts.
    assert_eq!(constraints_digest(&["ab".into()]), "5dff2b3fa797");
    assert_eq!(constraints_digest(&["a".into(), "b".into()]), "cf6ab613e394");
    assert_ne!(constraints_digest(&["a".into(), "b".into()]), constraints_digest(&["b".into(), "a".into()]));
    assert!(constraints_digest(&telegram_bounds).bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));

    let bounded = |mut spec: InstallSpec, constraints: &[&str]| {
        spec.constraints = constraints.iter().map(|c| (*c).to_owned()).collect();
        spec
    };
    // The four shapes.
    let plain = spec(InstallStrategy::Uv, "0.1.0", "inbody-api-mcp");
    let pypi = bounded(plain.clone(), &["mcp<2"]);
    let git = git_pinned("telegram-mcp", TG_URL, TG_REV);
    let both = bounded(git.clone(), &telegram_bounds.iter().map(String::as_str).collect::<Vec<_>>());
    assert_eq!(install_key(&plain).as_deref(), Some("0.1.0+py312"));
    assert_eq!(install_key(&git).as_deref(), Some("3.5.33+36a598f5abd1.py312"));
    assert_eq!(install_key(&pypi).as_deref(), Some("0.1.0+c-18b900285e4e.py312"));
    assert_eq!(install_key(&both).as_deref(), Some("3.5.33+36a598f5abd1.c-0fc4c169fb4d.py312"));
    for spec in [&plain, &pypi, &git, &both] {
        let key = install_key(spec).unwrap();
        check_component(&key).unwrap_or_else(|why| panic!("{key}: {why}"));
        // The node's own rule for a folder's name (`install_component`).
        assert!(key.len() <= 128 && !key.starts_with(['.', '-']) && !key.contains("..") && key.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'+')), "{key}");
        // The plan puts it in that folder.
        let InstallPlan::Command { argv, files, .. } = build_package_install_argv(spec, PlatformTarget::LinuxX86_64, Path::new(INSTALL_DIR)).unwrap() else { panic!("a command") };
        assert_eq!(files.is_empty(), spec.constraints.is_empty(), "{argv:?}");
    }
    // Added, changed, removed: a new folder, the version and commit as they were.
    let added = bounded(pypi.clone(), &["mcp<2", "httpx>=0.27,<1"]);
    let changed = bounded(pypi.clone(), &["mcp<1.9"]);
    let removed = bounded(pypi.clone(), &[]);
    assert_eq!(install_key(&added).as_deref(), Some("0.1.0+c-a49d1068efeb.py312"));
    assert_ne!(install_key(&changed), install_key(&pypi));
    assert_eq!(install_key(&removed), install_key(&plain));
    let keys: Vec<Option<String>> = [&pypi, &added, &changed, &removed].map(install_key).to_vec();
    for (i, a) in keys.iter().enumerate() {
        for b in &keys[i + 1..] {
            assert_ne!(a, b);
        }
    }
    let mut tightened_both = both.clone();
    *tightened_both.constraints.last_mut().unwrap() = "cryptography>=51".into();
    assert_eq!(install_key(&tightened_both).as_deref(), Some("3.5.33+36a598f5abd1.c-f91cc80fa035.py312"));
    assert_eq!((tightened_both.version.as_deref(), tightened_both.git_rev.as_deref()), (both.version.as_deref(), both.git_rev.as_deref()));
    // Extras, the same constraints: a folder of their own after the
    // constraints' (`e-<digest12>`).
    let extras = bounded(spec(InstallStrategy::Uv, "0.1.0", "inbody-api-mcp[cli]"), &["mcp<2"]);
    assert_eq!(install_key(&extras).as_deref(), Some("0.1.0+c-18b900285e4e.e-91aab043c805.py312"));
    assert_ne!(install_key(&extras), install_key(&pypi));
    let git_extras = bounded(git_pinned("telegram-mcp[proxy]", TG_URL, TG_REV), &telegram_bounds.iter().map(String::as_str).collect::<Vec<_>>());
    assert_eq!(install_key(&git_extras).as_deref(), Some("3.5.33+36a598f5abd1.c-0fc4c169fb4d.e-3d3e8779d03f.py312"));
    assert_ne!(install_key(&git_extras), install_key(&both));
    // A rev that is not a full commit SHA adds nothing; the constraints
    // still do, and its scripts with no commit pinned (`s`).
    let bad_rev = bounded(git_pinned("telegram-mcp", TG_URL, "main"), &["mcp<2"]);
    assert_eq!(install_key(&bad_rev).as_deref(), Some("3.5.33+c-18b900285e4e.s.py312"));
    // Other strategies refuse constraints, and their folder ignores them.
    for strategy in [InstallStrategy::Npm, InstallStrategy::Cargo, InstallStrategy::SystemBinary] {
        let other = bounded(spec(strategy, "1.2.3", "acme"), &["mcp<2"]);
        assert_eq!(install_key(&other).as_deref(), Some("1.2.3"), "{strategy:?}");
    }
}

/// `itm_01MA7D06GB9DH7QM5XJ9843TM6` (N1): a uv `package_spec`'s extras
/// key its folder as a set (`e-<digest12>`): normalized as PEP 685
/// compares them, in any order, each set its own digest, framed so names
/// never run together.
#[test]
fn a_uv_installs_extras_digest_is_of_the_normalized_set() {
    assert_eq!(INSTALL_KEY_EXTRAS_LEN, 12);
    // Known answers: SHA-256 over each normalized, sorted, deduplicated
    // extra's length (u64, little-endian) then its bytes; 12 hex characters.
    assert_eq!(extras_digest(&[]), "e3b0c44298fc", "nothing hashed: SHA-256 of no bytes");
    assert_eq!(extras_digest(&["ai"]), "29b650c270d1");
    assert_eq!(extras_digest(&["cli"]), "91aab043c805");
    assert_eq!(extras_digest(&["proxy"]), "3d3e8779d03f");
    assert_eq!(extras_digest(&["a_b"]), "8ca25a299418");
    // The same framing as constraints: one entry is not two.
    assert_eq!(extras_digest(&["a", "b"]), constraints_digest(&["a".into(), "b".into()]));
    assert_eq!(extras_digest(&["ab"]), "5dff2b3fa797");
    assert_eq!(extras_digest(&["a", "b"]), "cf6ab613e394");
    assert_ne!(extras_digest(&["ab"]), extras_digest(&["a", "b"]));
    // Case, separators, order and repeats do not count.
    assert_eq!(extras_digest(&["AI"]), extras_digest(&["ai"]));
    assert_eq!(extras_digest(&["ai", "AI"]), extras_digest(&["ai"]));
    for same in [["a_b"], ["A.B"], ["a-b"], ["a__b"]] {
        assert_eq!(extras_digest(&same), "8ca25a299418", "{same:?}");
    }
    assert_eq!(extras_digest(&["b", "a"]), extras_digest(&["a", "b"]));
    assert_eq!(extras_digest(&["Proxy", "cli", "AI"]), extras_digest(&["ai", "proxy", "cli"]));
    // Each other set is its own digest.
    let sets: [&[&str]; 6] = [&[], &["ai"], &["cli"], &["ai", "cli"], &["ab"], &["a", "b"]];
    let digests: Vec<String> = sets.iter().map(|set| extras_digest(set)).collect();
    for (i, a) in digests.iter().enumerate() {
        assert!(a.len() == INSTALL_KEY_EXTRAS_LEN && a.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)), "{a}");
        for b in &digests[i + 1..] {
            assert_ne!(a, b);
        }
    }

    // In the key: the same set however written is the same folder.
    let key = |package: &str| install_key(&spec(InstallStrategy::Uv, "6.6.0", package));
    assert_eq!(key("edgartools").as_deref(), Some("6.6.0+py312"));
    assert_eq!(key("edgartools[ai]").as_deref(), Some("6.6.0+e-29b650c270d1.py312"));
    assert_eq!(key("EdgarTools[AI]"), key("edgartools[ai]"));
    assert_eq!(key("pkg[b,a]"), key("pkg[a,b]"));
    assert_eq!(key("pkg[a_b]"), key("pkg[A.B]"));
    assert_ne!(key("pkg[ab]"), key("pkg[a,b]"));
    assert_ne!(key("pkg[a]"), key("pkg[a,b]"));
    // A package_spec uv would refuse adds nothing: the plan refuses it.
    assert_eq!(key("pkg[a] ; python_version<'3.12'").as_deref(), Some("6.6.0+py312"));
    assert_eq!(key("pkg[]").as_deref(), Some("6.6.0+py312"));
}

/// `itm_01MA7D06GB9DH7QM5XJ9843TM6` (N1): `allow_scripts` keys an npm or
/// uv install's folder (`s`) unless a commit is pinned (which always
/// allows scripts); extras and constraints are uv's alone; every other
/// strategy adds nothing.
#[test]
fn install_scripts_and_extras_key_only_the_strategies_that_take_them() {
    let scripted = |mut spec: InstallSpec| {
        spec.allow_scripts = true;
        spec
    };
    assert_eq!(install_key(&scripted(spec(InstallStrategy::Npm, "1.2.3", "acme"))).as_deref(), Some("1.2.3+s"));
    assert_eq!(install_key(&scripted(spec(InstallStrategy::Uv, "0.1.0", "tool"))).as_deref(), Some("0.1.0+s.py312"));
    assert_ne!(install_key(&scripted(spec(InstallStrategy::Npm, "1.2.3", "acme"))), install_key(&spec(InstallStrategy::Npm, "1.2.3", "acme")));
    let mut all = scripted(spec(InstallStrategy::Uv, "0.1.0", "tool[ai]"));
    all.constraints = vec!["mcp<2".into()];
    assert_eq!(install_key(&all).as_deref(), Some("0.1.0+c-18b900285e4e.e-29b650c270d1.s.py312"));
    // A commit pinned: scripts are a given, the key as it always was.
    assert_eq!(install_key(&git_pinned("telegram-mcp", TG_URL, TG_REV)).as_deref(), Some("3.5.33+36a598f5abd1.py312"));
    // Other strategies refuse scripts, extras and constraints; their
    // folder ignores them.
    for strategy in [InstallStrategy::Cargo, InstallStrategy::SystemBinary, InstallStrategy::BrewFallback, InstallStrategy::GithubRelease] {
        let mut other = scripted(spec(strategy, "1.2.3", "acme[ai]"));
        other.constraints = vec!["mcp<2".into()];
        assert_eq!(install_key(&other).as_deref(), Some("1.2.3"), "{strategy:?}");
    }
    // npm has no extras: a bracket is not a name it takes, and adds nothing.
    assert_eq!(install_key(&spec(InstallStrategy::Npm, "1.2.3", "acme[ai]")).as_deref(), Some("1.2.3"));
}

/// `itm_01MA7D06GB9DH7QM5XJ9843TM6` (M1): a plugin id and a version's
/// folder are at most [`INSTALL_COMPONENT_MAX_LEN`] bytes on the hub, as
/// on the node (`install_component`), and a version whose suffix carries
/// it past that is refused by the spec check before any plan.
#[test]
fn an_installs_folder_names_are_at_most_128_bytes() {
    assert_eq!(INSTALL_COMPONENT_MAX_LEN, 128);
    let root = Path::new("/r");
    let long = |len: usize| format!("1.0.0-{}", "a".repeat(len - "1.0.0-".len()));
    // A bare version: 128 bytes is a folder, 129 is not.
    assert_eq!(long(128).len(), 128);
    assert!(versioned_install_dir(root, "dev.example.x", &long(128)).is_ok());
    assert!(matches!(versioned_install_dir(root, "dev.example.x", &long(129)), Err(pill_plugin::installer::InstallError::Invalid(_))));
    // A plugin id, the same.
    let id = |len: usize| format!("dev.example.{}", "x".repeat(len - "dev.example.".len()));
    assert!(versioned_install_dir(root, &id(128), "1.0.0").is_ok());
    assert!(matches!(versioned_install_dir(root, &id(129), "1.0.0"), Err(pill_plugin::installer::InstallError::Invalid(_))));
    // Archive entry names are not held to it.
    check_component(&"a".repeat(300)).unwrap();

    // The spec check holds the whole key to it: a uv version and its
    // Python (`+py312`, 6 bytes) at 128 bytes is fine, at 129 it is not.
    let too_long = |spec: &InstallSpec| check_install_spec(spec).iter().any(|why| why.contains("folder name") && why.contains("at most 128"));
    assert!(!too_long(&spec(InstallStrategy::Uv, &long(122), "tool")));
    assert!(too_long(&spec(InstallStrategy::Uv, &long(123), "tool")));
    // A version under it whose suffix (`+c-<digest12>.py312`, 21 bytes)
    // carries the key past it: refused, and the plan never made.
    let mut bounded = spec(InstallStrategy::Uv, &long(107), "tool");
    bounded.constraints = vec!["mcp<2".into()];
    assert_eq!(install_key(&bounded).unwrap().len(), 128);
    assert!(!too_long(&bounded), "{:?}", check_install_spec(&bounded));
    bounded.version = Some(long(108));
    assert_eq!(install_key(&bounded).unwrap().len(), 129);
    assert!(too_long(&bounded));
    assert!(versioned_install_dir(root, "dev.example.x", &install_key(&bounded).unwrap()).is_err());
    // Every suffix part counts: extras, scripts and the Python too.
    let mut all = spec(InstallStrategy::Uv, &long(128 - "+e-29b650c270d1.s.py312".len()), "tool[ai]");
    all.allow_scripts = true;
    assert_eq!(install_key(&all).unwrap().len(), 128);
    assert!(!too_long(&all), "{:?}", check_install_spec(&all));
    all.version = Some(long(129 - "+e-29b650c270d1.s.py312".len()));
    assert!(too_long(&all));
    // #33009 M4: crossed by a commit pin (`<rev12>`, which takes the place
    // of `s`: a git source always builds with its scripts).
    let tail = "+36a598f5abd1.py312";
    let mut pinned = git_pinned("telegram-mcp", TG_URL, TG_REV);
    pinned.version = Some(long(128 - tail.len()));
    assert!(pinned.allow_scripts, "a git pin allows scripts");
    let key = install_key(&pinned).unwrap();
    assert_eq!((key.len(), key.ends_with(tail)), (128, true), "{key}");
    assert!(!too_long(&pinned), "{:?}", check_install_spec(&pinned));
    assert!(versioned_install_dir(root, "dev.example.x", &key).is_ok());
    pinned.version = Some(long(129 - tail.len()));
    let key = install_key(&pinned).unwrap();
    assert_eq!(key.len(), 129, "{key}");
    assert!(too_long(&pinned));
    assert!(versioned_install_dir(root, "dev.example.x", &key).is_err());
}

#[test]
fn a_git_rev_is_a_full_lowercase_commit_sha_only() {
    check_git_rev(TG_REV).unwrap();
    check_git_rev(&"0".repeat(40)).unwrap();
    for bad in [
        "main",
        "master",
        "HEAD",
        "v3.5.33",
        "3.5.33",
        "refs/heads/main",
        "36a598f",
        "36a598f5abd11036e186bf04ba63a2981d9874d",
        "36a598f5abd11036e186bf04ba63a2981d9874d1a",
        "36A598F5ABD11036E186BF04BA63A2981D9874D1",
        "36a598f5abd11036e186bf04ba63a2981d9874dg",
        "36a598f5abd11036e186bf04ba63a2981d9874d ",
        " 36a598f5abd11036e186bf04ba63a2981d9874d",
        "36a598f5abd11036e186bf04ba63a2981d9874d\n",
        "",
    ] {
        assert!(check_git_rev(bad).is_err(), "{bad:?}");
        let wrong = check_install_spec(&git_pinned("telegram-mcp", TG_URL, bad));
        assert!(wrong.iter().any(|why| why.starts_with("install.git_rev")), "{bad:?}: {wrong:?}");
        assert!(build_package_install_argv(&git_pinned("telegram-mcp", TG_URL, bad), PlatformTarget::LinuxX86_64, Path::new(INSTALL_DIR)).is_err(), "{bad:?}");
    }
}

#[test]
fn a_git_url_is_a_plain_public_https_repository_address() {
    let long = format!("https://github.com/{}", "a".repeat(GIT_URL_LEN_MOST));
    for bad in [
        // Not https, or not a URL.
        "http://github.com/chigwell/telegram-mcp.git",
        "git://github.com/chigwell/telegram-mcp.git",
        "ssh://git@github.com/chigwell/telegram-mcp.git",
        "git@github.com:chigwell/telegram-mcp.git",
        "file:///tmp/repo",
        "/tmp/repo",
        "../repo",
        "github.com/chigwell/telegram-mcp",
        "git+https://github.com/chigwell/telegram-mcp.git",
        // A user, or a second ref that would read as the revision.
        "https://user@github.com/chigwell/telegram-mcp.git",
        "https://user:token@github.com/chigwell/telegram-mcp.git",
        "https://github.com/chigwell/telegram-mcp.git@main",
        "https://evil.example.com@github.com/chigwell/telegram-mcp.git",
        // Query, fragment, percent-escapes.
        "https://github.com/chigwell/telegram-mcp.git?ref=main",
        "https://github.com/chigwell/telegram-mcp.git#egg=evil",
        "https://github.com/chigwell/telegram-mcp.git#subdirectory=x",
        "https://github.com/chigwell/%74elegram-mcp.git",
        "https://github.com/chigwell/telegram-mcp%40evil",
        // Whitespace, control, non-ASCII, backslash.
        "https://github.com/chigwell/telegram mcp.git",
        "https://github.com/chigwell/telegram-mcp.git ",
        " https://github.com/chigwell/telegram-mcp.git",
        "https://github.com/chigwell/telegram-mcp.git\n--index-url=https://evil.example.com",
        "https://github.com/chigwell/telegram-mcp.git\t",
        "https://github.com/chigwell/tëlegram-mcp.git",
        "https://gіthub.com/chigwell/telegram-mcp.git",
        "https://github.com\\chigwell\\telegram-mcp.git",
        // A bare host, a trailing slash, an empty, dot or dash segment.
        "https://github.com",
        "https://github.com/",
        "https://github.com/chigwell/telegram-mcp/",
        "https://github.com//telegram-mcp",
        "https://github.com/chigwell/../telegram-mcp",
        "https://github.com/./telegram-mcp",
        "https://github.com/-chigwell/telegram-mcp",
        // A port, a plus, a colon in the path.
        "https://github.com:443/chigwell/telegram-mcp.git",
        "https://github.com/chigwell/telegram+mcp.git",
        "https://github.com/chigwell:x/telegram-mcp.git",
        // This machine, link-local, metadata, a numeric host, a single label.
        "https://localhost/repo.git",
        "https://127.0.0.1/repo.git",
        "https://169.254.169.254/latest/meta-data",
        "https://metadata.google.internal/repo",
        "https://0x7f000001/repo.git",
        "https://2130706433/repo.git",
        "https://gitserver/repo.git",
        "https://[::1]/repo.git",
        // Private, link-local or this network's own hosts: the node fetches it (Review 1 M4).
        "https://10.0.0.5/repo.git",
        "https://192.168.1.10/repo.git",
        "https://172.16.0.1/repo.git",
        "https://100.64.0.1/repo.git",
        "https://git.local/repo.git",
        "https://gitea.corp.internal/o/r.git",
        "https://forge.home.arpa/o/r.git",
        "https://dev.localhost/o/r.git",
        "https://github.com./chigwell/telegram-mcp.git",
        // Too long.
        long.as_str(),
        "",
    ] {
        assert!(check_git_url(bad).is_err(), "{bad:?}");
        let wrong = check_install_spec(&git_pinned("telegram-mcp", bad, TG_REV));
        assert!(wrong.iter().any(|why| why.starts_with("install.git_url")), "{bad:?}: {wrong:?}");
        assert!(build_package_install_argv(&git_pinned("telegram-mcp", bad, TG_REV), PlatformTarget::LinuxX86_64, Path::new(INSTALL_DIR)).is_err(), "{bad:?}");
    }
    // At the longest, still taken.
    let longest = format!("https://github.com/{}", "a".repeat(GIT_URL_LEN_MOST - "https://github.com/".len()));
    assert_eq!(longest.len(), GIT_URL_LEN_MOST);
    check_git_url(&longest).unwrap();
}

#[test]
fn a_git_source_is_uv_only_paired_and_built_with_scripts_allowed() {
    // One without the other.
    let mut url_only = git_pinned("telegram-mcp", TG_URL, TG_REV);
    url_only.git_rev = None;
    assert!(check_install_spec(&url_only).iter().any(|why| why.contains("git_url needs install.git_rev")), "{:?}", check_install_spec(&url_only));
    assert!(build_package_install_argv(&url_only, PlatformTarget::LinuxX86_64, Path::new(INSTALL_DIR)).is_err());
    let mut rev_only = git_pinned("telegram-mcp", TG_URL, TG_REV);
    rev_only.git_url = None;
    assert!(check_install_spec(&rev_only).iter().any(|why| why.contains("git_rev needs install.git_url")), "{:?}", check_install_spec(&rev_only));
    assert!(build_package_install_argv(&rev_only, PlatformTarget::LinuxX86_64, Path::new(INSTALL_DIR)).is_err());

    // Wheels only cannot build a git checkout: never claimed.
    let mut no_scripts = git_pinned("telegram-mcp", TG_URL, TG_REV);
    no_scripts.allow_scripts = false;
    assert_eq!(check_install_spec(&no_scripts), vec!["install.git_url builds the package from its source: set allow_scripts true (audited built-ins only)".to_string()]);
    assert!(build_package_install_argv(&no_scripts, PlatformTarget::LinuxX86_64, Path::new(INSTALL_DIR)).is_err());

    // package_spec and version stay required, and are checked as for PyPI.
    let mut unpinned = git_pinned("telegram-mcp", TG_URL, TG_REV);
    unpinned.version = None;
    assert!(check_install_spec(&unpinned).iter().any(|why| why.starts_with("version is missing")));
    let mut ranged = git_pinned("telegram-mcp", TG_URL, TG_REV);
    ranged.version = Some(">=3".into());
    assert!(build_package_install_argv(&ranged, PlatformTarget::LinuxX86_64, Path::new(INSTALL_DIR)).is_err());
    let mut nameless = git_pinned("telegram-mcp", TG_URL, TG_REV);
    nameless.package_spec = None;
    assert!(check_install_spec(&nameless).iter().any(|why| why == "package_spec is missing"));
    for spec_text in ["telegram-mcp @ git+https://evil.example.com/x", "telegram-mcp==3.5.33", "./telegram-mcp", "telegram-mcp[a,A]"] {
        let mut odd = git_pinned("telegram-mcp", TG_URL, TG_REV);
        odd.package_spec = Some(spec_text.into());
        assert!(!check_install_spec(&odd).is_empty(), "{spec_text}");
        assert!(build_package_install_argv(&odd, PlatformTarget::LinuxX86_64, Path::new(INSTALL_DIR)).is_err(), "{spec_text}");
    }

    // Any other strategy refuses it, said once.
    for (strategy, name, version, package) in [(InstallStrategy::Npm, "npm", "1.0.0", "tool"), (InstallStrategy::Cargo, "cargo", "1.0.0", "tool"), (InstallStrategy::BrewFallback, "brew_fallback", "1.0.0", "tool"), (InstallStrategy::SystemBinary, "system_binary", "1.0.0", "tool")] {
        let mut other = spec(strategy, version, package);
        other.git_url = Some(TG_URL.into());
        other.git_rev = Some(TG_REV.into());
        let wrong = check_install_spec(&other);
        assert!(wrong.iter().any(|why| *why == format!("git_url and git_rev are for uv only, not {name}")), "{strategy:?}: {wrong:?}");
        assert!(check_uv_git_source(&other).len() == 1, "{strategy:?}");
        // system_binary installs nothing, and is still refused a git source (Review 1 M7).
        assert!(build_package_install_argv(&other, PlatformTarget::LinuxX86_64, Path::new(INSTALL_DIR)).is_err(), "{strategy:?}");
    }
    let remote = InstallSpec { strategy: InstallStrategy::RemoteMcp, version: None, sha256: BTreeMap::new(), download_urls: BTreeMap::new(), package_spec: None, asset_pattern: None, asset_patterns: BTreeMap::new(), no_auto_update: true, allow_scripts: false, constraints: Vec::new(), with: Vec::new(), git_url: Some(TG_URL.into()), git_rev: Some(TG_REV.into()), max_download_bytes: None, max_unpacked_bytes: None, python: None };
    assert!(check_install_spec(&remote).iter().any(|why| why == "git_url and git_rev are for uv only, not remote_mcp"));
    let mut release = remote.clone();
    release.strategy = InstallStrategy::GithubRelease;
    assert!(check_install_spec(&release).iter().any(|why| why == "git_url and git_rev are for uv only, not github_release"));
    // Neither set: nothing to say.
    assert!(check_uv_git_source(&spec(InstallStrategy::Npm, "1.0.0", "tool")).is_empty());
}

// ------------------------------------------------------------ install.with
// Packages a uv install adds beside its own (`install.with`), for one its
// program imports but does not declare (CiteURL's `markdown`): each pinned
// exactly and passed as `--with <name>==<version>`, wheels only; never a
// range, extras, a URL, a path or a marker. Built-ins only: the manifest's
// checks and the install planner refuse it for any other
// (`integration_manifest.rs`).

fn with(package: &str, with: &[&str]) -> InstallSpec {
    let mut spec = spec(InstallStrategy::Uv, "12.0.4", package);
    spec.with = with.iter().map(|w| w.to_string()).collect();
    spec
}

fn strings(words: &[&str]) -> Vec<String> {
    words.iter().map(|w| w.to_string()).collect()
}

#[test]
fn uv_with_pins_go_to_uv_as_with_flags_before_the_package_wheels_only() {
    let one = with("citeurl", &["markdown==3.11.4"]);
    assert_eq!(check_install_spec(&one), Vec::<String>::new());
    let (argv, files) = plan_of(&one);
    assert_eq!(argv, vec!["uv", "tool", "install", "--no-cache", "--python", "3.12", "--no-build", "--with", "markdown==3.11.4", "citeurl==12.0.4"]);
    assert!(files.is_empty(), "no constraints file: {files:?}");
    // With constraints too: the bounds stay a file, never `--with`; the
    // pins follow it, each its own `--with`, in the order given.
    let mut both = with("citeurl", &["markdown==3.11.4", "Foo_Bar.baz==1.0.post2", "pre==2.0rc1", "dev==1.0.dev3"]);
    both.constraints = strings(&["pyyaml>=6,<7"]);
    assert_eq!(check_install_spec(&both), Vec::<String>::new());
    let (argv, files) = plan_of(&both);
    let file = constraints_file().to_str().unwrap().to_string();
    assert_eq!(
        argv,
        vec!["uv", "tool", "install", "--no-cache", "--python", "3.12", "--no-build", "--constraints", file.as_str(), "--with", "markdown==3.11.4", "--with", "Foo_Bar.baz==1.0.post2", "--with", "pre==2.0rc1", "--with", "dev==1.0.dev3", "citeurl==12.0.4"]
    );
    assert_eq!(files, BTreeMap::from([(constraints_file(), "pyyaml>=6,<7\n".to_string())]));
    assert!(!files.values().any(|text| text.contains("markdown")), "a pin is never a constraint");
    // The version uv's list is held to is the package's own, never a pin's.
    let InstallPlan::Command { version_check, expected_version, .. } = build_package_install_argv(&one, PlatformTarget::DarwinArm64, Path::new(INSTALL_DIR)).unwrap() else { panic!("a command") };
    assert_eq!((version_check, expected_version.as_str()), (VersionCheck::UvToolList { argv: strings(&["uv", "tool", "list"]), package: "citeurl".into() }, "12.0.4"));
    // None given: no flag.
    let (argv, _) = plan_of(&spec(InstallStrategy::Uv, "12.0.4", "citeurl"));
    assert!(!argv.iter().any(|arg| arg == "--with"), "{argv:?}");
}

#[test]
fn uv_with_takes_only_exact_pypi_pins() {
    for good in ["markdown==3.11.4", "a==1", "Foo_Bar.baz==1.0.post2", "pkg==2.0rc1", "pkg==1.0a3.dev4", "x-y==10.20.30.40"] {
        assert_eq!(check_uv_with(&strings(&[good]), Some("citeurl"), &[]), Vec::<String>::new(), "{good}");
    }
    for bad in [
        "markdown",
        "markdown>=3.11",
        "markdown<4",
        "markdown~=3.11",
        "markdown!=3.11.4",
        "markdown===3.11.4",
        "markdown==3.*",
        "markdown==3.11.4+local",
        "markdown[extra]==3.11.4",
        "markdown==3.11.4; python_version<'3.13'",
        "markdown @ https://example.com/markdown.whl",
        "markdown@https://example.com/markdown.whl",
        "./markdown-3.11.4-py3-none-any.whl",
        "/tmp/markdown.whl",
        "-e markdown==3.11.4",
        "--index-url=https://evil.example==1",
        "-rreqs.txt",
        " markdown==3.11.4",
        "markdown ==3.11.4",
        "markdown==3.11.4\n",
        "markdown==v3.11.4",
        "markdown==",
        "==3.11.4",
        "-markdown==3.11.4",
        "markdown-==3.11.4",
    ] {
        let wrong = check_uv_with(&strings(&[bad]), Some("citeurl"), &[]);
        assert_eq!(wrong.len(), 1, "{bad:?}: {wrong:?}");
        let spec = with("citeurl", &[bad]);
        assert!(!check_install_spec(&spec).is_empty(), "{bad:?}");
        assert!(build_package_install_argv(&spec, PlatformTarget::LinuxX86_64, Path::new(INSTALL_DIR)).is_err(), "{bad:?}");
    }
    let empty = check_uv_with(&strings(&[""]), None, &[]);
    assert_eq!(empty, vec!["install.with has an empty entry".to_owned()]);
    let long = format!("{}==1", "a".repeat(UV_WITH_LEN_MOST));
    assert_eq!(check_uv_with(&[long], None, &[]), vec![format!("install.with has an entry of {} bytes: at most {UV_WITH_LEN_MOST}", UV_WITH_LEN_MOST + 3)]);
    // At most UV_WITH_MOST, said in one line.
    let eight: Vec<String> = (0..UV_WITH_MOST).map(|i| format!("p{i}==1")).collect();
    assert!(check_uv_with(&eight, None, &[]).is_empty());
    let nine: Vec<String> = (0..=UV_WITH_MOST).map(|i| format!("p{i}==1")).collect();
    assert_eq!(check_uv_with(&nine, None, &[]), vec![format!("install.with gives {}: at most {UV_WITH_MOST}", UV_WITH_MOST + 1)]);
}

#[test]
fn uv_with_names_each_other_package_once() {
    // Twice, PEP 503 names alike.
    for pair in [["markdown==3.11.4", "markdown==3.11.5"], ["Foo_Bar==1", "foo-bar==1"], ["a.b==1", "A_B==2"]] {
        let wrong = check_uv_with(&strings(&pair), Some("citeurl"), &[]);
        assert_eq!(wrong.len(), 1, "{pair:?}: {wrong:?}");
        assert!(wrong[0].contains("twice"), "{wrong:?}");
    }
    // The package itself, extras or not, in any spelling.
    for package in ["citeurl", "CiteURL", "citeurl[full]"] {
        let wrong = check_uv_with(&strings(&["citeurl==12.0.3"]), Some(package), &[]);
        assert!(wrong.len() == 1 && wrong[0].contains("the package itself"), "{package}: {wrong:?}");
    }
    let mut own = with("Cite_URL", &["cite-url==12.0.4"]);
    assert!(check_install_spec(&own).iter().any(|why| why.contains("the package itself")));
    // A package the constraints bound: pinned in one place only.
    own = with("citeurl", &["PyYAML==6.0.5"]);
    own.constraints = strings(&["pyyaml>=6,<7"]);
    let wrong = check_install_spec(&own);
    assert!(wrong.iter().any(|why| why.contains("install.constraints bounds")), "{wrong:?}");
    // Other packages, each once: taken.
    assert!(check_uv_with(&strings(&["markdown==3.11.4", "regex==2026.1.1"]), Some("citeurl"), &strings(&["pyyaml>=6,<7"])).is_empty());
}

#[test]
fn uv_with_is_for_uv_only() {
    for (strategy, package) in [(InstallStrategy::Npm, "tool"), (InstallStrategy::Cargo, "tool"), (InstallStrategy::BrewFallback, "tool"), (InstallStrategy::SystemBinary, "tool")] {
        let mut spec = spec(strategy, "1.0.0", package);
        spec.with = strings(&["markdown==3.11.4"]);
        let wrong = check_install_spec(&spec);
        assert!(wrong.iter().any(|why| why.starts_with("with is for uv only")), "{strategy:?}: {wrong:?}");
        assert!(build_package_install_argv(&spec, PlatformTarget::LinuxX86_64, Path::new(INSTALL_DIR)).is_err(), "{strategy:?}");
        assert!(install_key(&spec).is_some_and(|key| !key.contains("w-")), "{strategy:?}: never keys a folder it refuses");
    }
}

#[test]
fn a_uv_installs_with_pins_key_its_folder_as_well() {
    let one = with("citeurl", &["markdown==3.11.4"]);
    assert_eq!(with_digest(&one.with), "079c78ed81bd");
    assert_eq!(with_digest(&one.with).len(), INSTALL_KEY_WITH_LEN);
    assert_eq!(install_key(&one).as_deref(), Some("12.0.4+w-079c78ed81bd.py312"));
    // Another version beside it, or another package: another folder.
    assert_eq!(install_key(&with("citeurl", &["markdown==3.11.5"])).as_deref(), Some("12.0.4+w-7cd4b390978f.py312"));
    assert_eq!(install_key(&with("citeurl", &["markdown==3.11.4", "regex==2026.1.1"])).as_deref(), Some("12.0.4+w-aa4f52fccef3.py312"));
    // Length-prefixed: no two lists hash the same bytes.
    assert_ne!(with_digest(&strings(&["ab==1", "c==2"])), with_digest(&strings(&["a", "b==1c==2"])));
    // After constraints and extras, before scripts and the Python (last),
    // joined by `.`.
    let mut all = with("citeurl[full]", &["markdown==3.11.4"]);
    all.constraints = strings(&["pyyaml>=6"]);
    all.allow_scripts = true;
    let key = install_key(&all).unwrap();
    assert_eq!(key, format!("12.0.4+c-{}.e-{}.w-079c78ed81bd.s.py312", constraints_digest(&all.constraints), extras_digest(&["full"])));
    assert!(check_component(&key).is_ok() && key.len() <= INSTALL_COMPONENT_MAX_LEN, "{key}");
    // The folder is the keyed one.
    assert_eq!(versioned_install_dir(Path::new("/opt/pill/installs"), "dev.pill.citeurl", &install_key(&one).unwrap()).unwrap(), Path::new("/opt/pill/installs/dev.pill.citeurl/12.0.4+w-079c78ed81bd.py312"));
}

/// Wave 2A (`itm_01MAC1DZZB3KSWEBMTTCGTRXJH`, P1 #6): a uv install's
/// environment is made with one pinned Python (`--python 3.12`), never the
/// newest uv finds (3.14, on which `prowler` fails at startup and
/// `opentimelineio` has no wheels); a manifest needing a newer one names it
/// (`install.python`), uv only, a minor version 3.11 or later (the
/// `PYTHONSAFEPATH` floor). The Python
/// keys the folder (`py312`), so a tool first installed on another is
/// installed anew.
#[test]
fn a_uv_install_pins_its_python_and_its_folder_says_which() {
    assert_eq!(pill_plugin::installer::DEFAULT_UV_PYTHON, "3.12");
    let plan_of = |spec: &InstallSpec| match build_package_install_argv(spec, PlatformTarget::LinuxX86_64, Path::new(INSTALL_DIR)).unwrap() {
        InstallPlan::Command { argv, .. } => argv,
        other => panic!("{other:?}"),
    };
    let plain = spec(InstallStrategy::Uv, "5.55.0", "prowler");
    assert_eq!(plan_of(&plain), vec!["uv", "tool", "install", "--no-cache", "--python", "3.12", "--no-build", "prowler==5.55.0"]);
    assert_eq!(install_key(&plain).as_deref(), Some("5.55.0+py312"));
    assert_eq!(check_install_spec(&plain), Vec::<String>::new());

    let mut newer = plain.clone();
    newer.python = Some("3.14".into());
    assert_eq!(check_install_spec(&newer), Vec::<String>::new());
    assert_eq!(plan_of(&newer), vec!["uv", "tool", "install", "--no-cache", "--python", "3.14", "--no-build", "prowler==5.55.0"]);
    assert_eq!(install_key(&newer).as_deref(), Some("5.55.0+py314"));
    assert_ne!(install_key(&newer), install_key(&plain), "another Python is another folder");

    for bad in ["3", "3.9", "3.10", "3.12.1", ">=3.11", "3.x", "2.7", "3.012", "python3.12", "", " 3.12"] {
        let mut wrong = plain.clone();
        wrong.python = Some(bad.into());
        assert!(check_install_spec(&wrong).iter().any(|why| why.contains("python")), "{bad:?}");
        assert!(build_package_install_argv(&wrong, PlatformTarget::LinuxX86_64, Path::new(INSTALL_DIR)).is_err(), "{bad:?}");
    }
    for strategy in [InstallStrategy::Npm, InstallStrategy::Cargo, InstallStrategy::BrewFallback] {
        let mut other = spec(strategy, "1.2.3", "acme");
        other.python = Some("3.13".into());
        assert!(check_install_spec(&other).iter().any(|why| why.contains("python is for uv only")), "{strategy:?}");
        other.python = None;
        assert_eq!(install_key(&other).as_deref(), Some("1.2.3"), "{strategy:?}: no Python in its folder");
    }
    // From a manifest: read, and refused on another strategy by the schema's words.
    let read: InstallSpec = serde_json::from_value(serde_json::json!({ "strategy": "uv", "version": "0.1.0", "package_spec": "inbody-api-mcp", "python": "3.14", "no_auto_update": true })).unwrap();
    assert_eq!(read.python.as_deref(), Some("3.14"));
}
