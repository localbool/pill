//! The pinned supply chain: how an integration's program is installed.
//!
//! Every install names an exact version: for npm and cargo, a strict
//! `MAJOR.MINOR.PATCH` (npm reads `1.40` as a range and `1.2.3.4` as a
//! movable dist-tag). A downloaded artifact carries a SHA-256 per platform,
//! checked in constant time before anything is written where it would run,
//! then staged in a private folder and renamed into place in one step; on
//! any failure nothing is left behind. Package managers get argument
//! vectors that pin the version, skip install scripts and update checks,
//! and never pass through a shell; npm, uv and cargo each install into the
//! version's own folder ([`versioned_install_dir`]), never a global or
//! per-user tool folder. A release archive (tar, tar.gz, tar.xz, tar.zst,
//! zip, or a macOS flat `.pkg`, of which only the payload is read and no
//! script is) is checked
//! by SHA-256 before a single entry is read, then unpacked by
//! [`extract_verified_archive`] (or [`extract_verified_archive_asset`],
//! which also finds the program in it), which refuses any entry that would
//! land outside its folder and bounds what it unpacks to. Nothing is ever
//! updated on its own: `no_auto_update` is always true.
//!
//! `install_root` must be a folder pill owns and no one else can write to
//! (`0700`; it is made so on every install): what is under it is run.

use std::collections::{BTreeMap, HashSet};
use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::integration::{IntegrationManifest, IntegrationTier, RuntimeMode};

/// A platform an artifact is built for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub enum PlatformTarget {
    #[serde(rename = "darwin_arm64")]
    DarwinArm64,
    #[serde(rename = "darwin_x86_64")]
    DarwinX86_64,
    #[serde(rename = "linux_x86_64")]
    LinuxX86_64,
    #[serde(rename = "linux_arm64")]
    LinuxArm64,
    #[serde(rename = "windows_x86_64")]
    WindowsX86_64,
}

impl PlatformTarget {
    pub const ALL: [PlatformTarget; 5] = [Self::DarwinArm64, Self::DarwinX86_64, Self::LinuxX86_64, Self::LinuxArm64, Self::WindowsX86_64];

    /// The platform this program was built for, if it is one of these.
    pub fn current() -> Option<Self> {
        match (std::env::consts::OS, std::env::consts::ARCH) {
            ("macos", "aarch64") => Some(Self::DarwinArm64),
            ("macos", "x86_64") => Some(Self::DarwinX86_64),
            ("linux", "x86_64") => Some(Self::LinuxX86_64),
            ("linux", "aarch64") => Some(Self::LinuxArm64),
            ("windows", "x86_64") => Some(Self::WindowsX86_64),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::DarwinArm64 => "darwin_arm64",
            Self::DarwinX86_64 => "darwin_x86_64",
            Self::LinuxX86_64 => "linux_x86_64",
            Self::LinuxArm64 => "linux_arm64",
            Self::WindowsX86_64 => "windows_x86_64",
        }
    }

    /// The OS as release assets name it (`{os}` in an `asset_pattern`):
    /// `darwin`, `linux` or `windows`.
    pub fn os(self) -> &'static str {
        match self {
            Self::DarwinArm64 | Self::DarwinX86_64 => "darwin",
            Self::LinuxX86_64 | Self::LinuxArm64 => "linux",
            Self::WindowsX86_64 => "windows",
        }
    }

    /// The CPU as Go-built release assets name it (`{arch}` in an
    /// `asset_pattern`): `arm64` or `amd64`.
    pub fn arch(self) -> &'static str {
        match self {
            Self::DarwinArm64 | Self::LinuxArm64 => "arm64",
            Self::DarwinX86_64 | Self::LinuxX86_64 | Self::WindowsX86_64 => "amd64",
        }
    }
}

impl fmt::Display for PlatformTarget {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Where the program comes from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InstallStrategy {
    /// A release artifact downloaded over HTTPS and checked by SHA-256.
    GithubRelease,
    /// `npm install`, scripts off.
    Npm,
    /// `uv tool install`.
    Uv,
    /// `cargo install --locked`.
    Cargo,
    /// Homebrew, where nothing else ships the tool. Homebrew installs its
    /// formula's current release, so for a homebrew-core formula `version`
    /// is the oldest release taken; a third-party tap's (`owner/tap/name`)
    /// is held to it exactly. The node reads the version from the keg the
    /// program that runs is in (`<prefix>/Cellar/<formula>/<version>`).
    BrewFallback,
    /// Already on the machine: only looked for on the `PATH`.
    SystemBinary,
    /// A hosted MCP server: nothing installed.
    RemoteMcp,
}

impl InstallStrategy {
    fn as_str(self) -> &'static str {
        match self {
            Self::GithubRelease => "github_release",
            Self::Npm => "npm",
            Self::Uv => "uv",
            Self::Cargo => "cargo",
            Self::BrewFallback => "brew_fallback",
            Self::SystemBinary => "system_binary",
            Self::RemoteMcp => "remote_mcp",
        }
    }
}

/// How to install one integration's program.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InstallSpec {
    pub strategy: InstallStrategy,
    /// The exact version: never `latest`, `*` or a range. Required but for
    /// `system_binary` (where, given, it is the version expected) and
    /// `remote_mcp` (which takes none).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// SHA-256 per platform, 64 lowercase hex characters (`github_release`).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub sha256: BTreeMap<PlatformTarget, String>,
    /// The artifact per platform, `https://` only (`github_release`).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub download_urls: BTreeMap<PlatformTarget, String>,
    /// The package (npm, uv, cargo, brew) or the program looked for
    /// (system_binary). For uv, a PyPI name with optional PEP 508 extras
    /// (`edgartools[ai]`), installed as `<spec>==<version>`, or, with
    /// `git_url` and `git_rev`, as `<spec> @ git+<git_url>@<git_rev>`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub package_spec: Option<String>,
    /// The program's path inside a downloaded archive (`github_release`).
    /// May hold `{os}`, `{arch}`, `{goarch}`, `{platform}` and `{version}`, filled in
    /// per platform by [`expand_asset_pattern`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset_pattern: Option<String>,
    /// `asset_pattern` for one platform, where its archive lays the program
    /// out differently (`aws-cli/aws` in the AWS CLI's macOS `.pkg`,
    /// `aws/dist/aws` in its Linux zip): for that platform it replaces
    /// `asset_pattern`. Each platform named has a `download_urls` entry; the
    /// same placeholders and rules hold (`github_release`). Given, it names
    /// at least one platform: `{}` is refused as the schema refuses it.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty", deserialize_with = "non_empty_asset_patterns")]
    pub asset_patterns: BTreeMap<PlatformTarget, String>,
    /// Always true: pill never lets a tool update itself.
    #[serde(default = "yes")]
    pub no_auto_update: bool,
    /// npm and uv only: run the package's install scripts (npm) or build
    /// it from source, running its build code (uv). Off unless audited.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub allow_scripts: bool,
    /// uv only: bounds on the versions of the package's dependencies
    /// (`mcp<2`, `mcp>=1.0,<2`), written one per line to
    /// `<install_dir>/constraints.txt` and passed to `uv tool install` as
    /// `--constraints <that file>`. A constraint only bounds what is
    /// installed anyway: naming a package the pin does not depend on
    /// installs nothing. A PyPI name and one or more PEP 440 comparators,
    /// never a bare name, a URL, a path, a marker, extras or a wildcard
    /// ([`check_uv_constraints`]).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub constraints: Vec<String>,
    /// uv only, and only in an audited built-in Pill ships
    /// ([`build_manifest_install_plan`], [`UV_WITH_BUILT_IN_ONLY`]): other
    /// PyPI packages installed beside the package, each pinned exactly
    /// (`markdown==3.11.4`), for one its program imports but does not
    /// declare. Passed to `uv tool install` as `--with <entry>`, wheels only
    /// as the package itself. Never a bare name, a range, a wildcard,
    /// extras, a URL, a path or a marker; never the package itself, one
    /// `constraints` bounds, or one package twice ([`check_uv_with`]).
    /// Given, it names at least one: `[]` is refused as the schema refuses
    /// it (`minItems: 1`).
    #[serde(default, skip_serializing_if = "Vec::is_empty", deserialize_with = "non_empty_with")]
    pub with: Vec<String>,
    /// uv only, with `git_rev` and `allow_scripts`: the upstream's own git
    /// repository, for a package not published on PyPI. A plain public
    /// `https://` address with a path and nothing else: no user (`@`), no
    /// query, fragment or percent-escape, no port, no whitespace
    /// ([`check_uv_git_source`]). Installed as
    /// `<package_spec> @ git+<git_url>@<git_rev>`. Built-in manifests only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git_url: Option<String>,
    /// uv only, with `git_url`: the one commit installed, as its full SHA-1,
    /// 40 lowercase hex characters. Never a branch, a tag or a short SHA,
    /// which can move or be ambiguous.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git_rev: Option<String>,
    /// `github_release` only, and only in an audited built-in Pill ships
    /// ([`build_manifest_install_plan`]): the most bytes its release may
    /// download, in place of a machine's 512 MiB, at most
    /// [`RELEASE_DOWNLOAD_CEILING`] (2 GiB). Left out: the default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_download_bytes: Option<u64>,
    /// `github_release` only, and only in an audited built-in: the most its
    /// release may unpack to in all, in place of a machine's 1 GiB, at most
    /// [`RELEASE_UNPACK_CEILING`] (4 GiB). Each file and the count of files
    /// keep a machine's own caps. Left out: the default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_unpacked_bytes: Option<u64>,
    /// uv only: the Python minor version the tool's own environment is made
    /// with (`3.13`), passed to `uv tool install` as `--python`, for a
    /// package that needs a newer one than [`DEFAULT_UV_PYTHON`]. Left out:
    /// [`DEFAULT_UV_PYTHON`], never whatever newest Python uv finds (a
    /// release a package's wheels or startup do not support yet).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub python: Option<String>,
}

/// The Python a `uv` install's environment is made with where its manifest
/// names none (`install.python`): one every pinned uv built-in installs
/// wheels for and starts on, uv fetching it where the machine has none. Left
/// to uv, a machine's newest Python (3.14) was taken, on which `prowler`
/// fails at startup and `opentimelineio` has no wheels.
pub const DEFAULT_UV_PYTHON: &str = "3.12";

/// The Python a uv install's environment is made with: its manifest's
/// `install.python`, else [`DEFAULT_UV_PYTHON`].
pub fn uv_python(spec: &InstallSpec) -> &str {
    spec.python.as_deref().unwrap_or(DEFAULT_UV_PYTHON)
}

/// Whether `python` is a Python minor version a uv install may ask for:
/// `3.<minor>`, 3.11 or later ([`UV_PYTHON_FLOOR_MINOR`]), no patch, range
/// or other word.
fn python_minor_ok(python: &str) -> bool {
    python.strip_prefix("3.").is_some_and(|minor| (2..=3).contains(&minor.len()) && !minor.starts_with('0') && minor.bytes().all(|b| b.is_ascii_digit()) && minor.parse::<u32>().is_ok_and(|n| n >= UV_PYTHON_FLOOR_MINOR))
}

pub use pill_proto::integrations_exec::{RELEASE_DOWNLOAD_CEILING, RELEASE_UNPACK_CEILING};

/// Why a manifest's own release caps were refused: they are for audited
/// built-ins alone ([`InstallSpec::overrides_release_caps`]).
pub const RELEASE_CAPS_BUILT_IN_ONLY: &str = "install.max_download_bytes and install.max_unpacked_bytes are only for audited built-in packages Pill ships: an untrusted or custom manifest keeps a machine's default caps";

/// Why a manifest's `install.with` was refused: it is for audited
/// built-ins alone.
pub const UV_WITH_BUILT_IN_ONLY: &str = "install.with is only for audited built-in packages Pill ships: an untrusted or custom manifest installs only what its package declares";

impl InstallSpec {
    /// Whether it installs packages beside its own (`with`): only an
    /// audited built-in may.
    pub fn installs_with(&self) -> bool {
        !self.with.is_empty()
    }

    /// Whether it asks for caps of its own on its release
    /// (`max_download_bytes`, `max_unpacked_bytes`): only an audited
    /// built-in may.
    pub fn overrides_release_caps(&self) -> bool {
        self.max_download_bytes.is_some() || self.max_unpacked_bytes.is_some()
    }
}

fn yes() -> bool {
    true
}

/// `asset_patterns` as written, refused when it names no platform
/// (`minProperties: 1` in the schema): an empty map reads as a per-platform
/// override that was meant and lost.
fn non_empty_asset_patterns<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<BTreeMap<PlatformTarget, String>, D::Error> {
    let map = BTreeMap::<PlatformTarget, String>::deserialize(deserializer)?;
    if map.is_empty() {
        return Err(serde::de::Error::custom("asset_patterns is empty: name at least one platform, or leave it out"));
    }
    Ok(map)
}

/// `with` as written, refused when it names nothing (`minItems: 1` in the
/// schema): an empty list reads as a pin that was meant and lost.
fn non_empty_with<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Vec<String>, D::Error> {
    let with = Vec::<String>::deserialize(deserializer)?;
    if with.is_empty() {
        return Err(serde::de::Error::custom("install.with is empty: pin at least one package, or leave it out"));
    }
    Ok(with)
}

/// What can go wrong installing.
#[derive(Debug)]
pub enum InstallError {
    /// The version is missing, `latest`, a wildcard or a range.
    Unpinned(String),
    /// `no_auto_update` was false.
    AutoUpdateAllowed,
    /// An expected SHA-256 that is not 64 lowercase hex characters.
    BadSha256(String),
    /// The bytes are not the ones pinned.
    Sha256Mismatch { expected: String, actual: String },
    /// A name that would leave its folder, or that Windows reserves.
    PathTraversal(String),
    /// Nothing is pinned for this platform.
    UnsupportedPlatform(PlatformTarget),
    /// Anything else wrong with the spec.
    Invalid(String),
    Io(io::Error),
}

impl fmt::Display for InstallError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unpinned(why) => write!(f, "unpinned version: {why}"),
            Self::AutoUpdateAllowed => f.write_str("no_auto_update is false: pill never lets a tool update itself"),
            Self::BadSha256(why) => write!(f, "bad SHA-256: {why}"),
            Self::Sha256Mismatch { expected, actual } => write!(f, "SHA-256 mismatch: expected {expected}, got {actual}"),
            Self::PathTraversal(name) => write!(f, "{name:?} would leave its folder or is a name Windows reserves"),
            Self::UnsupportedPlatform(target) => write!(f, "nothing is pinned for {target}"),
            Self::Invalid(why) => f.write_str(why),
            Self::Io(err) => write!(f, "{err}"),
        }
    }
}

impl std::error::Error for InstallError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Io(err) => Some(err),
            _ => None,
        }
    }
}

impl From<io::Error> for InstallError {
    fn from(err: io::Error) -> Self {
        Self::Io(err)
    }
}

fn regex(cell: &'static OnceLock<Regex>, pattern: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pattern).expect("a fixed pattern compiles"))
}

macro_rules! pattern {
    ($name:ident, $pattern:expr) => {
        fn $name() -> &'static Regex {
            static CELL: OnceLock<Regex> = OnceLock::new();
            regex(&CELL, $pattern)
        }
    };
}

pattern!(pinned_pattern, r"^v?[0-9]+(\.[0-9]+){1,3}(-[0-9A-Za-z][0-9A-Za-z.-]*)?(\+[0-9A-Za-z][0-9A-Za-z.-]*)?$");
pattern!(exact_semver, r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$");
pattern!(npm_package, r"^(@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*$");
// A PyPI name, with optional PEP 508 extras (`edgartools[ai]`,
// `pkg[a,b-c]`): no spaces, no empty or trailing extra, no version, marker,
// URL or path.
pattern!(uv_package, r"^[A-Za-z0-9][A-Za-z0-9._-]*(\[[A-Za-z0-9][A-Za-z0-9._-]*(,[A-Za-z0-9][A-Za-z0-9._-]*)*\])?$");
pattern!(cargo_package, r"^[A-Za-z0-9][A-Za-z0-9_-]*$");
pattern!(brew_package, r"^[a-z0-9][a-z0-9._-]*(/[a-z0-9][a-z0-9._-]*/[a-z0-9][a-z0-9._-]*)?$");
pattern!(program_name, r"^[A-Za-z0-9][A-Za-z0-9._-]*$");
pattern!(asset_path, r"^[A-Za-z0-9._{}][A-Za-z0-9._{}/-]*$");

/// The oldest Python minor (`3.11`) a `uv tool install` may be pinned to
/// ([`DEFAULT_UV_PYTHON`], `install.python`): the first whose
/// `PYTHONSAFEPATH` (set on every run by the node) keeps the working folder
/// off `sys.path`. No built-in `uv` package needs an older one.
pub const UV_PYTHON_FLOOR_MINOR: u32 = 11;

/// The most extras a `uv` `package_spec` may ask for (`name[a,b,...]`).
pub const UV_EXTRAS_MOST: usize = 16;

/// The most `install.constraints` a `uv` install may give.
pub const UV_CONSTRAINTS_MOST: usize = 16;

/// The longest one `install.constraints` entry may be, in bytes.
pub const UV_CONSTRAINT_LEN_MOST: usize = 128;

// A PyPI name and one or more comma-separated PEP 440 comparators: no bare
// name, URL (`@`), path, marker (`;`), extras (`[...]`) or wildcard (`*`).
// `~=` takes two release segments at least (`~=2.9`), as PEP 440 says.
pattern!(
    uv_constraint,
    r"^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?((==|!=|<=|>=|<|>)[0-9]+(\.[0-9]+)*|~=[0-9]+(\.[0-9]+)+)((a|b|rc)[0-9]+)?(\.post[0-9]+)?(\.dev[0-9]+)?(,((==|!=|<=|>=|<|>)[0-9]+(\.[0-9]+)*|~=[0-9]+(\.[0-9]+)+)((a|b|rc)[0-9]+)?(\.post[0-9]+)?(\.dev[0-9]+)?)*$"
);

/// The most `install.with` packages a `uv` install may add.
pub const UV_WITH_MOST: usize = 8;

/// The longest one `install.with` entry may be, in bytes.
pub const UV_WITH_LEN_MOST: usize = 128;

// A PyPI name pinned to one exact PEP 440 release: `==` and a version, no
// other comparator, wildcard (`*`), local part (`+`), URL (`@`), path,
// marker (`;`), extras (`[...]`) or space.
pattern!(uv_with_pin, r"^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?==[0-9]+(\.[0-9]+)*((a|b|rc)[0-9]+)?(\.post[0-9]+)?(\.dev[0-9]+)?$");

/// A `uv` `package_spec`'s extras as written: `pkg[a,b]` is `["a", "b"]`,
/// `pkg` is none.
pub fn uv_extras(spec: &str) -> Vec<&str> {
    match spec.split_once('[') {
        Some((_, rest)) => rest.strip_suffix(']').unwrap_or(rest).split(',').collect(),
        None => Vec::new(),
    }
}

pub use pill_proto::integrations_exec::{normalize_pep440, normalize_python_name, parse_uv_tool_list, uv_base_package_name};

/// Whether `uv tool list`'s `stdout` shows `package` (a `package_spec`;
/// its extras are left off) installed at exactly `expected_version`
/// ([`pill_proto::integrations_exec::check_uv_tool_list`], the check the
/// node makes of what it installed too). Missing, at another version, or
/// either version not a PEP 440 one, the install failed.
pub fn check_uv_tool_list(stdout: &str, package: &str, expected_version: &str) -> Result<(), InstallError> {
    pill_proto::integrations_exec::check_uv_tool_list(stdout, package, expected_version).map_err(InstallError::Invalid)
}

#[cfg(test)]
fn parse_pep440(version: &str) -> Option<String> {
    let normal = normalize_pep440(version);
    (!normal.starts_with("invalid:")).then_some(normal)
}

/// What is wrong with a well-formed `uv` `package_spec`'s extras: more than
/// [`UV_EXTRAS_MOST`], or one asked for twice once normalized (`[ai,AI]`,
/// `[foo_bar,foo-bar]`). Bounded however long the spec: past the most it
/// says so in one short line and looks no further, and it names the first
/// repeat only.
fn check_uv_extras(spec: &str) -> Vec<String> {
    let count = spec.split_once('[').map_or(0, |(_, rest)| rest.matches(',').count() + 1);
    if count > UV_EXTRAS_MOST {
        return vec![format!("package_spec asks for {count} extras: at most {UV_EXTRAS_MOST}")];
    }
    let mut seen = std::collections::BTreeSet::new();
    for extra in uv_extras(spec) {
        if !seen.insert(normalize_python_name(extra)) {
            return vec![format!("package_spec {spec:?} asks for the extra {extra:?} twice (extras compare in lower case, with -, _ and . alike)")];
        }
    }
    Vec::new()
}

/// What is wrong with a `uv` install's `constraints`: more than
/// [`UV_CONSTRAINTS_MOST`]; an entry empty, over
/// [`UV_CONSTRAINT_LEN_MOST`] bytes, starting with `-`, holding a space or a
/// control character, or not a PyPI name with bounded PEP 440 comparators;
/// one package bounded twice (PEP 503 names: write `mcp>=1.0,<2` once); or
/// `package`'s own base package, which `version` already pins. Bounded
/// however many there are: past the most it says so in one short line and
/// looks no further.
pub fn check_uv_constraints(constraints: &[String], package: Option<&str>) -> Vec<String> {
    if constraints.len() > UV_CONSTRAINTS_MOST {
        return vec![format!("install.constraints gives {}: at most {UV_CONSTRAINTS_MOST}", constraints.len())];
    }
    let own = package.map(|package| normalize_python_name(uv_base_package_name(package)));
    let mut wrong = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    for constraint in constraints {
        if constraint.is_empty() {
            wrong.push("install.constraints has an empty entry".into());
            continue;
        }
        if constraint.len() > UV_CONSTRAINT_LEN_MOST {
            wrong.push(format!("install.constraints has an entry of {} bytes: at most {UV_CONSTRAINT_LEN_MOST}", constraint.len()));
            continue;
        }
        if constraint.starts_with('-') || constraint.chars().any(|c| c.is_whitespace() || c.is_control()) || !uv_constraint().is_match(constraint) {
            wrong.push(format!("install.constraints {constraint:?} is not a PyPI name with bounded PEP 440 comparators (mcp<2, mcp>=1.0,<2): no bare names, URLs, paths, markers, extras, wildcards or spaces"));
            continue;
        }
        let name = normalize_python_name(uv_base_package_name(constraint));
        if own.as_deref() == Some(name.as_str()) {
            wrong.push(format!("install.constraints {constraint:?} bounds the package itself, which version already pins"));
        } else if !seen.insert(name) {
            wrong.push(format!("install.constraints bounds {:?} twice (names compare in lower case, with -, _ and . alike): give its clauses in one entry, mcp>=1.0,<2", uv_base_package_name(constraint)));
        }
    }
    wrong
}

/// What is wrong with a `uv` install's `with`: more than [`UV_WITH_MOST`];
/// an entry empty, over [`UV_WITH_LEN_MOST`] bytes, starting with `-`,
/// holding a space or a control character, or not a PyPI name pinned to one
/// exact PEP 440 version (`markdown==3.11.4`); one package named twice (PEP
/// 503 names); `package`'s own base package, which `version` already pins;
/// or a package `constraints` bounds, which would then be both pinned and
/// bounded. Bounded however many there are: past the most it says so in
/// one short line and looks no further.
pub fn check_uv_with(with: &[String], package: Option<&str>, constraints: &[String]) -> Vec<String> {
    if with.len() > UV_WITH_MOST {
        return vec![format!("install.with gives {}: at most {UV_WITH_MOST}", with.len())];
    }
    let own = package.map(|package| normalize_python_name(uv_base_package_name(package)));
    let bounded: std::collections::BTreeSet<String> = constraints.iter().map(|constraint| normalize_python_name(uv_base_package_name(constraint))).collect();
    let mut wrong = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    for entry in with {
        if entry.is_empty() {
            wrong.push("install.with has an empty entry".into());
            continue;
        }
        if entry.len() > UV_WITH_LEN_MOST {
            wrong.push(format!("install.with has an entry of {} bytes: at most {UV_WITH_LEN_MOST}", entry.len()));
            continue;
        }
        if entry.starts_with('-') || entry.chars().any(|c| c.is_whitespace() || c.is_control()) || !uv_with_pin().is_match(entry) {
            wrong.push(format!("install.with {entry:?} is not a PyPI name pinned to one exact version (markdown==3.11.4): no bare names, ranges, wildcards, extras, URLs, paths, markers or spaces"));
            continue;
        }
        let name = normalize_python_name(uv_base_package_name(entry));
        if own.as_deref() == Some(name.as_str()) {
            wrong.push(format!("install.with {entry:?} names the package itself, which version already pins"));
        } else if bounded.contains(&name) {
            wrong.push(format!("install.with {entry:?} names a package install.constraints bounds: pin it in one place"));
        } else if !seen.insert(name) {
            wrong.push(format!("install.with names {:?} twice (names compare in lower case, with -, _ and . alike)", uv_base_package_name(entry)));
        }
    }
    wrong
}

/// The longest `install.git_url`, in bytes.
pub const GIT_URL_LEN_MOST: usize = 256;

// A public https:// git address: a dotted host name of letters, digits, `.`
// and `-` (no port, no user), then one or more path segments that start with
// a letter, digit or `_` (never `.`, `..` or `-`), and nothing after: no `@`,
// `?`, `#`, `%`, `+`, `:`, `\`, whitespace or anything not ASCII.
pattern!(git_url_pattern, r"^https://[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+(/[A-Za-z0-9_][A-Za-z0-9._-]*)+$");

/// Whether `rev` is a full git commit SHA-1: exactly 40 lowercase hex
/// characters. A branch, a tag, `HEAD`, a short SHA or upper-case hex is
/// refused: each can move, or name more than one commit.
pub fn check_git_rev(rev: &str) -> Result<(), String> {
    if rev.len() == 40 && rev.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        Ok(())
    } else {
        Err(format!("install.git_rev {rev:?} is not a full commit SHA (40 lowercase hex characters): never a branch, a tag, HEAD or a short SHA"))
    }
}

/// Whether `url` is a git repository address a uv install may pin: a public
/// `https://` address ([`crate::integration::check_runtime_public_https`]) of at
/// most [`GIT_URL_LEN_MOST`] bytes, a dotted host with no port or user, and
/// a path of one or more plain segments. No `@` (a user, or a second ref
/// that would read as the revision), `?`, `#`, `%` (nothing smuggled
/// percent-encoded), `+`, `:` past the scheme, `\`, whitespace, control or
/// non-ASCII character, and no `.`/`..` segment or one starting with `-`.
pub fn check_git_url(url: &str) -> Result<(), String> {
    if url.len() > GIT_URL_LEN_MOST {
        return Err(format!("install.git_url is longer than {GIT_URL_LEN_MOST} bytes"));
    }
    if url.chars().any(|c| !c.is_ascii() || c.is_ascii_whitespace() || c.is_ascii_control() || matches!(c, '@' | '?' | '#' | '%' | '\\')) {
        return Err(format!("install.git_url {url:?} holds a user or ref (@), a query (?), a fragment (#), a percent-escape (%), a backslash, whitespace, a control or a non-ASCII character"));
    }
    // The node itself fetches it: held as tightly as an address pill is sent to
    // (no private, loopback or link-local address, no `*.local`, `*.internal`,
    // `*.home.arpa` or single-label host).
    crate::integration::check_runtime_public_https("install.git_url", url)?;
    if !git_url_pattern().is_match(url) {
        return Err(format!("install.git_url {url:?} is not a plain https:// repository address: a dotted host with no port, then a path (https://github.com/owner/repo.git)"));
    }
    Ok(())
}

/// What is wrong with an install's git source (`git_url` + `git_rev`):
/// set for any strategy but uv; one without the other; either malformed
/// ([`check_git_url`], [`check_git_rev`]); or set without `allow_scripts`,
/// which building from a git checkout needs (uv runs the package's build
/// backend: a `--no-build` install of a git source cannot work, so it is
/// never claimed). Nothing when neither is set.
pub fn check_uv_git_source(spec: &InstallSpec) -> Vec<String> {
    let mut wrong = Vec::new();
    if spec.git_url.is_none() && spec.git_rev.is_none() {
        return wrong;
    }
    if spec.strategy != InstallStrategy::Uv {
        wrong.push(format!("git_url and git_rev are for uv only, not {}", spec.strategy.as_str()));
        return wrong;
    }
    match (&spec.git_url, &spec.git_rev) {
        (Some(url), Some(rev)) => {
            if let Err(why) = check_git_url(url) {
                wrong.push(why);
            }
            if let Err(why) = check_git_rev(rev) {
                wrong.push(why);
            }
        }
        (Some(_), None) => wrong.push("install.git_url needs install.git_rev: pin the one commit installed".into()),
        (None, Some(_)) => wrong.push("install.git_rev needs install.git_url: name the repository it is a commit of".into()),
        (None, None) => {}
    }
    if !spec.allow_scripts {
        wrong.push("install.git_url builds the package from its source: set allow_scripts true (audited built-ins only)".into());
    }
    wrong
}

/// Whether `version` is one exact version as the schema allows it:
/// `1.2.3`, `v2.0.1`, `7.1.1-41`, `1.40`, ASCII digits only. Refuses
/// `latest`, `*`, `x` parts, `^`, `~`, `>=`, `<`, `||` and anything else
/// that could resolve to more than one release. npm and cargo take only
/// [`check_exact_semver`].
pub fn check_pinned_version(version: &str) -> Result<(), InstallError> {
    if pinned_pattern().is_match(version) {
        Ok(())
    } else {
        Err(InstallError::Unpinned(format!("{version:?} is not one exact version (e.g. 1.2.3)")))
    }
}

/// Whether `version` is a strict `MAJOR.MINOR.PATCH[-pre][+build]`, no
/// `v`, no leading zeros: the only form npm resolves to exactly one
/// release (`1.40` is a range there, `1.2.3.4` a dist-tag its publisher
/// can move) and the only one `cargo install --version` pins.
pub fn check_exact_semver(version: &str) -> Result<(), InstallError> {
    if exact_semver().is_match(version) {
        Ok(())
    } else {
        Err(InstallError::Unpinned(format!("{version:?} is not an exact MAJOR.MINOR.PATCH version (e.g. 1.2.3, no v, no 2- or 4-part versions)")))
    }
}

fn check_version_for(strategy: InstallStrategy, version: &str) -> Result<(), InstallError> {
    match strategy {
        InstallStrategy::Npm | InstallStrategy::Cargo => check_exact_semver(version),
        _ => check_pinned_version(version),
    }
}

/// Whether `hex` is a SHA-256 written as 64 lowercase hex characters.
pub fn check_sha256_hex(hex: &str) -> Result<(), InstallError> {
    if hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        Ok(())
    } else {
        Err(InstallError::BadSha256(format!("{hex:?} is not 64 lowercase hex characters")))
    }
}

fn compare(actual: [u8; 32], expected_hex: &str) -> Result<(), InstallError> {
    let actual = crate::hex(&actual);
    if crate::same(actual.as_bytes(), expected_hex.as_bytes()) {
        Ok(())
    } else {
        Err(InstallError::Sha256Mismatch { expected: expected_hex.to_string(), actual })
    }
}

/// Checks `bytes` against a pinned SHA-256, in constant time.
pub fn verify_sha256_bytes(bytes: &[u8], expected_hex: &str) -> Result<(), InstallError> {
    check_sha256_hex(expected_hex)?;
    compare(Sha256::digest(bytes).into(), expected_hex)
}

/// Checks a file against a pinned SHA-256, reading it in pieces.
pub fn verify_sha256_file(path: &Path, expected_hex: &str) -> Result<(), InstallError> {
    check_sha256_hex(expected_hex)?;
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    compare(hasher.finalize().into(), expected_hex)
}

/// Names Windows keeps for devices, with or without an extension.
const WINDOWS_RESERVED: &[&str] = &["con", "prn", "aux", "nul", "conin$", "conout$"];

/// Whether `name` is one plain path component on every OS: not empty, not
/// `.` or `..`, no `..` anywhere, no separator, no NUL or control
/// character, none of `<>:"|?*`, not starting with `-`, not ending in `.`
/// or a space, and not a device name Windows reserves (`CON`, `NUL`,
/// `COM1`, `LPT1.txt`).
pub fn check_component(name: &str) -> Result<(), InstallError> {
    let stem = name.split('.').next().unwrap_or("").to_ascii_lowercase();
    let reserved = WINDOWS_RESERVED.contains(&stem.as_str()) || ((stem.starts_with("com") || stem.starts_with("lpt")) && stem.len() == 4 && stem.as_bytes()[3].is_ascii_digit());
    let bad = name.is_empty()
        || name == "."
        || name.contains("..")
        || name.chars().any(|c| c.is_control() || matches!(c, '/' | '\\' | ':' | '<' | '>' | '"' | '|' | '?' | '*'))
        || name.starts_with('-')
        || name.ends_with('.')
        || name.ends_with(' ')
        || reserved;
    if bad {
        Err(InstallError::PathTraversal(name.to_string()))
    } else {
        Ok(())
    }
}

/// Makes each folder and its parents private: created `0700` on Unix
/// (never a moment at the default mode), and set to `0700` when they were
/// already there. On Windows, the owner-only DACL the same way
/// (`OsStorage::ensure_dir_private`), and a link or junction at a folder's
/// name is refused, never followed.
pub(crate) fn private_dirs(dirs: &[&Path]) -> io::Result<()> {
    for dir in dirs {
        #[cfg(unix)]
        {
            use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
            let mut builder = fs::DirBuilder::new();
            builder.recursive(true);
            builder.mode(0o700);
            builder.create(dir)?;
            fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
        }
        #[cfg(windows)]
        {
            use pill_platform::storage::{OsStorage, PrivateStorage};
            refuse_link(dir)?;
            OsStorage.ensure_dir_private(dir)?;
        }
        #[cfg(not(any(unix, windows)))]
        fs::DirBuilder::new().recursive(true).create(dir)?;
    }
    Ok(())
}

/// Refuses a link (on Windows a symbolic link or a junction), or anything
/// but a folder, at `path`. Nothing there is fine: it is to be made.
#[cfg(windows)]
fn refuse_link(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => Err(io::Error::new(io::ErrorKind::InvalidInput, format!("{} is a link: refused", path.display()))),
        Ok(meta) if !meta.is_dir() => Err(io::Error::new(io::ErrorKind::InvalidInput, format!("{} is not a folder", path.display()))),
        Ok(_) => Ok(()),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err),
    }
}

/// Makes `root` and each of `dirs` (every one `root` itself or inside it)
/// private, `0700`, never through a link: a profile's folders.
///
/// On Unix, the folders above `root` are the host's: any that are missing
/// are made (`0700`, recursively), but none already there is opened for
/// reading or has its mode changed, unlike [`private_dirs`] (macOS's `/var`
/// is a link to `/private/var`, and that is fine). `root` is opened by its
/// own path, `O_NOFOLLOW | O_DIRECTORY`, with no trailing `/` or `/.`
/// (which would have the kernel follow a link at that name), and made
/// `0700` where it is new: a link (or anything but a folder) there is
/// refused. So a parent that can be searched but not read is enough:
/// `0311` (search and write) when `root` is to be made, `0111` (search
/// alone) when it is already there. From `root`, each folder is walked one
/// part at a time relative to its parent's descriptor: made with
/// `mkdirat(.., 0700)`, opened `openat(.., O_NOFOLLOW | O_DIRECTORY |
/// O_CLOEXEC)` and made `0700` with `fchmod` on that descriptor; a link
/// swapped in while the walk runs is never followed, and no mode is ever
/// changed through one. A `root` with a `..` in it, or one that names no
/// folder of its own (`/`), is refused before anything is made. A part
/// that is a file, a link, or `..` is refused with
/// [`io::ErrorKind::InvalidInput`]. Elsewhere (not Unix), as
/// [`private_dirs`]: folders made recursively, no descriptor walk; on
/// Windows each part from `root` down is first refused if it is a link, a
/// junction or a file ([`io::ErrorKind::InvalidInput`]).
pub(crate) fn private_dirs_under_root(root: &Path, dirs: &[&Path]) -> io::Result<()> {
    if root.components().any(|part| matches!(part, std::path::Component::ParentDir)) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, format!("{} climbs with ..: name the profiles folder itself", root.display())));
    }
    if root.file_name().is_none() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, format!("{} names no folder of its own", root.display())));
    }
    // `/x/profiles/` and `/x/profiles/.` are `/x/profiles`.
    let root: PathBuf = root.components().collect();
    let root = root.as_path();
    let mut walks = Vec::with_capacity(dirs.len());
    for dir in dirs {
        let rel = dir.strip_prefix(root).map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, format!("{} is not inside {}", dir.display(), root.display())))?;
        let mut parts = Vec::new();
        for part in rel.components() {
            match part {
                std::path::Component::Normal(name) => parts.push(name),
                std::path::Component::CurDir => {}
                _ => return Err(io::Error::new(io::ErrorKind::InvalidInput, format!("{} climbs out of {}", dir.display(), root.display()))),
            }
        }
        walks.push(parts);
    }
    #[cfg(unix)]
    {
        unix_walk::private_walk(root, &walks)
    }
    // On Windows, every part from `root` down is looked at before anything
    // is made: a link, a junction or a file there is refused.
    #[cfg(windows)]
    for parts in &walks {
        let mut at = root.to_path_buf();
        refuse_link(&at)?;
        for part in parts {
            at.push(part);
            refuse_link(&at)?;
        }
    }
    #[cfg(not(unix))]
    {
        let _ = walks;
        let mut all: Vec<&Path> = vec![root];
        all.extend_from_slice(dirs);
        private_dirs(&all)
    }
}

#[cfg(unix)]
mod unix_walk {
    use std::ffi::{CString, OsStr};
    use std::io;
    use std::os::unix::ffi::OsStrExt;
    use std::path::Path;

    /// A folder's descriptor, closed when dropped.
    struct Fd(libc::c_int);

    impl Drop for Fd {
        fn drop(&mut self) {
            // SAFETY: closing a descriptor this module opened and owns.
            unsafe { libc::close(self.0) };
        }
    }

    const DIR_FLAGS: libc::c_int = libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;

    fn c_name(bytes: &[u8]) -> io::Result<CString> {
        CString::new(bytes).map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "a NUL in a path"))
    }

    /// The error a refused open gives, saying what it was and why: a link
    /// (`ELOOP`; Linux says `ENOTDIR` for a link under `O_DIRECTORY`, and
    /// some systems `EMLINK`, so the name itself is looked at, never
    /// followed) or not a folder, each `InvalidInput`: a refusal, not a
    /// failing disk.
    fn refused(what: &Path, err: io::Error) -> io::Error {
        let refusal = matches!(err.raw_os_error(), Some(libc::ELOOP | libc::EMLINK | libc::ENOTDIR));
        if !refusal {
            return io::Error::new(err.kind(), format!("{:?} could not be opened as a folder of the profile's own ({err})", what.to_string_lossy()));
        }
        let link = err.raw_os_error() == Some(libc::ELOOP) || std::fs::symlink_metadata(what).is_ok_and(|meta| meta.file_type().is_symlink());
        let why = if link { "is a link: a profile's folders are never links" } else { "is not a folder: a profile's folders are its own" };
        io::Error::new(io::ErrorKind::InvalidInput, format!("{:?} {why} ({err})", what.to_string_lossy()))
    }

    fn private(fd: &Fd, what: &Path) -> io::Result<()> {
        // SAFETY: fchmod on a descriptor this module holds open.
        if unsafe { libc::fchmod(fd.0, 0o700) } != 0 {
            let err = io::Error::last_os_error();
            return Err(io::Error::new(err.kind(), format!("{:?} could not be made private: {err}", what.to_string_lossy())));
        }
        Ok(())
    }

    /// `root` (normalized: no `..`, no trailing `/` or `/.`, a name of its
    /// own), opened by its own path, never through a link at its own name
    /// (`O_NOFOLLOW`; the host's folders above it may be links, macOS's
    /// `/var`). Its parent is never opened for reading, nor its mode
    /// changed: searching it is enough to open a `root` already there
    /// (`0111`), and searching and writing it to make one (`0311`). Only
    /// where `root` is not there are the missing folders above it made
    /// (`DirBuilder`, `0700`, those already there left as they are), then
    /// `root` itself (`0700`), and it is opened again; anything but a
    /// folder there (a link, dangling or not, a file, a FIFO) is refused.
    fn open_root(root: &Path) -> io::Result<Fd> {
        let root_name = c_name(root.as_os_str().as_bytes())?;
        let open = || {
            // SAFETY: open(2) of a NUL-terminated path; the descriptor is
            // owned by `Fd`.
            let fd = unsafe { libc::open(root_name.as_ptr(), DIR_FLAGS) };
            if fd < 0 { Err(io::Error::last_os_error()) } else { Ok(Fd(fd)) }
        };
        match open() {
            Ok(fd) => return Ok(fd),
            Err(err) if err.raw_os_error() == Some(libc::ENOENT) => {}
            Err(err) => return Err(refused(root, err)),
        }
        if let Some(parent) = root.parent().filter(|parent| !parent.as_os_str().is_empty()) {
            use std::os::unix::fs::DirBuilderExt;
            if let Err(err) = std::fs::DirBuilder::new().recursive(true).mode(0o700).create(parent) {
                return Err(io::Error::new(err.kind(), format!("{:?} could not be made: {err}", parent.to_string_lossy())));
            }
        }
        // SAFETY: mkdir(2) of a NUL-terminated path.
        if unsafe { libc::mkdir(root_name.as_ptr(), 0o700) } != 0 {
            let err = io::Error::last_os_error();
            if err.raw_os_error() != Some(libc::EEXIST) {
                return Err(io::Error::new(err.kind(), format!("{:?} could not be made: {err}", root.to_string_lossy())));
            }
        }
        open().map_err(|err| refused(root, err))
    }

    /// `part` inside the folder `at` holds: made `0700` where it is new,
    /// then opened, never through a link.
    fn open_child(at: &Fd, part: &OsStr, what: &Path) -> io::Result<Fd> {
        let name = c_name(part.as_bytes())?;
        // SAFETY: mkdirat/openat relative to a descriptor this module holds,
        // with a NUL-terminated name of one part; owned by `Fd`.
        unsafe {
            if libc::mkdirat(at.0, name.as_ptr(), 0o700) != 0 && io::Error::last_os_error().raw_os_error() != Some(libc::EEXIST) {
                let err = io::Error::last_os_error();
                return Err(io::Error::new(err.kind(), format!("{:?} could not be made: {err}", what.to_string_lossy())));
            }
            let fd = libc::openat(at.0, name.as_ptr(), DIR_FLAGS);
            if fd < 0 {
                return Err(refused(what, io::Error::last_os_error()));
            }
            Ok(Fd(fd))
        }
    }

    /// `root` is normalized ([`super::private_dirs_under_root`]).
    pub(super) fn private_walk(root: &Path, walks: &[Vec<&OsStr>]) -> io::Result<()> {
        let held = open_root(root)?;
        private(&held, root)?;
        for parts in walks {
            let mut path = root.to_path_buf();
            let mut at: Option<Fd> = None;
            for part in parts {
                path.push(part);
                let next = open_child(at.as_ref().unwrap_or(&held), part, &path)?;
                private(&next, &path)?;
                at = Some(next);
            }
        }
        Ok(())
    }
}

/// A name no one can guess: randomly keyed hashes (the standard library
/// seeds them from the OS), the process and the time.
pub(crate) fn unguessable() -> String {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNT: AtomicU64 = AtomicU64::new(0);
    let mut out = String::new();
    for round in 0..2u64 {
        let mut hasher = RandomState::new().build_hasher();
        hasher.write_u64(round);
        hasher.write_u32(std::process::id());
        hasher.write_u64(COUNT.fetch_add(1, Ordering::Relaxed));
        hasher.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
        out.push_str(&crate::hex(&hasher.finish().to_be_bytes()));
    }
    out
}

/// Removes the staging file when dropped, unless it was promoted.
struct Staging {
    path: PathBuf,
    promoted: bool,
}

impl Drop for Staging {
    fn drop(&mut self) {
        if !self.promoted {
            let _ = fs::remove_file(&self.path);
        }
    }
}

/// The longest a plugin's id or a version's folder name ([`install_key`])
/// may be, in bytes: the node's own rule for an install's folder
/// (`install_component`), kept once in `pill-proto`, so a plan the hub
/// makes is never one a node refuses. Archive entry names are not held to
/// it ([`check_component`]).
pub use pill_proto::integrations_exec::INSTALL_COMPONENT_MAX_LEN;

/// `<install_root>/<plugin_id>/<version>`: where one version of one
/// integration is installed, whatever the strategy. Each part is one plain
/// path component ([`check_component`]) of at most
/// [`INSTALL_COMPONENT_MAX_LEN`] bytes. Nothing is made.
///
/// `install_root` must be pill's own folder (`0700`), never one a program
/// or another user can write to.
pub fn versioned_install_dir(install_root: &Path, plugin_id: &str, version: &str) -> Result<PathBuf, InstallError> {
    check_component(plugin_id)?;
    check_component(version)?;
    for (what, part) in [("plugin id", plugin_id), ("version folder", version)] {
        if part.len() > INSTALL_COMPONENT_MAX_LEN {
            return Err(InstallError::Invalid(format!("the {what} is {} bytes: at most {INSTALL_COMPONENT_MAX_LEN}", part.len())));
        }
    }
    Ok(install_root.join(plugin_id).join(version))
}

/// How many of a `git_rev`'s hex characters [`install_key`] keeps.
pub const INSTALL_KEY_REV_LEN: usize = 12;

/// How many hex characters of a `uv` install's [`constraints_digest`]
/// [`install_key`] keeps.
pub const INSTALL_KEY_CONSTRAINTS_LEN: usize = 12;

/// The first [`INSTALL_KEY_CONSTRAINTS_LEN`] lowercase hex characters of
/// the SHA-256 of `constraints`, in the order given (the order they are
/// written to `constraints.txt` in): each entry as its length in bytes
/// (eight, little-endian) then its bytes, so no two lists hash the same
/// bytes.
pub fn constraints_digest(constraints: &[String]) -> String {
    let mut hasher = Sha256::new();
    for entry in constraints {
        hasher.update((entry.len() as u64).to_le_bytes());
        hasher.update(entry.as_bytes());
    }
    let mut hex = crate::hex(&hasher.finalize());
    hex.truncate(INSTALL_KEY_CONSTRAINTS_LEN);
    hex
}

/// How many hex characters of a `uv` install's [`with_digest`]
/// [`install_key`] keeps.
pub const INSTALL_KEY_WITH_LEN: usize = 12;

/// The first [`INSTALL_KEY_WITH_LEN`] lowercase hex characters of the
/// SHA-256 of `with`, in the order given (the order they are passed to uv
/// in), hashed as [`constraints_digest`] hashes: each entry as its length
/// in bytes (eight, little-endian) then its bytes.
pub fn with_digest(with: &[String]) -> String {
    let mut hasher = Sha256::new();
    for entry in with {
        hasher.update((entry.len() as u64).to_le_bytes());
        hasher.update(entry.as_bytes());
    }
    let mut hex = crate::hex(&hasher.finalize());
    hex.truncate(INSTALL_KEY_WITH_LEN);
    hex
}

/// How many hex characters of a `uv` install's [`extras_digest`]
/// [`install_key`] keeps.
pub const INSTALL_KEY_EXTRAS_LEN: usize = 12;

/// The first [`INSTALL_KEY_EXTRAS_LEN`] lowercase hex characters of the
/// SHA-256 of a `uv` `package_spec`'s `extras` ([`uv_extras`]) as a set:
/// each normalized as PEP 685 compares them ([`normalize_python_name`]:
/// `AI`, `a_i` and `a.i` alike), repeats dropped, sorted, then hashed as
/// [`constraints_digest`] hashes (each as its length in bytes, eight,
/// little-endian, then its bytes). The same extras in any order or case
/// are the same digest; another set never is.
pub fn extras_digest(extras: &[&str]) -> String {
    let set: std::collections::BTreeSet<String> = extras.iter().map(|extra| normalize_python_name(extra)).collect();
    let mut hasher = Sha256::new();
    for entry in &set {
        hasher.update((entry.len() as u64).to_le_bytes());
        hasher.update(entry.as_bytes());
    }
    let mut hex = crate::hex(&hasher.finalize());
    hex.truncate(INSTALL_KEY_EXTRAS_LEN);
    hex
}

/// The name of the folder one pinned install goes in, under its plugin's
/// ([`versioned_install_dir`]): its `version`, then after a `+` what else
/// decides what is installed, joined by `.` in this order:
///
/// 1. a commit-pinned git source: the first [`INSTALL_KEY_REV_LEN`]
///    characters of its `git_rev` (`<rev12>`). A new commit pinned at the
///    same version (an upstream fix before its version is bumped) is then a
///    new folder, installed anew, never taken for the one already there:
///    `uv tool list` says only the version. A `git_rev` that is not a full
///    commit SHA ([`check_git_rev`]) adds nothing here: the plan refuses it.
/// 2. a `uv` install's `constraints`: `c-` and their
///    [`constraints_digest`] (`c-<digest12>`), so tightening a dependency
///    bound (a security fix in a transitive dependency) without bumping the
///    version is a new folder too.
/// 3. a `uv` `package_spec`'s extras (`pkg[a,b]`): `e-` and their
///    [`extras_digest`] (`e-<digest12>`), so asking for another set of
///    extras (more dependencies) is a new folder, never found "there
///    already" without them.
/// 4. a `uv` install's `with`: `w-` and their [`with_digest`]
///    (`w-<digest12>`), so pinning another version of a package installed
///    beside it, or another package, is a new folder too.
/// 5. an `npm` or `uv` install with `allow_scripts` and no commit pinned:
///    `s`, so the same version installed with and without its install
///    scripts never share a folder. A commit-pinned git source always
///    allows scripts ([`check_uv_git_source`]), so it adds nothing more.
///
/// 6. a `uv` install: `py` and the Python its environment is made with,
///    its dot left out ([`uv_python`]: `py312`), last, so a tool first
///    installed on whatever Python uv found (a 3.14 its package does not
///    start on) is installed anew on the one pinned, never found "there
///    already".
///
/// Other strategies refuse `constraints`, `with` and `allow_scripts` and
/// have no extras: they add nothing for them here. So
/// `<version>+<rev12>.c-<digest12>.e-<digest12>.w-<digest12>.py312` for a
/// uv install with a commit, constraints, extras and packages beside it,
/// `<version>+c-<digest12>.s.py312` for one with constraints and scripts,
/// `<version>+py312` for one with none of them, `<version>+s` for an npm
/// install with scripts, and the version alone for an npm install without
/// them and for every other strategy. None when nothing is pinned. [`check_install_spec`] holds the whole name to
/// [`INSTALL_COMPONENT_MAX_LEN`] bytes.
pub fn install_key(spec: &InstallSpec) -> Option<String> {
    let version = spec.version.as_deref()?;
    let strategy = spec.strategy;
    let mut parts = Vec::new();
    let valid_rev = spec.git_rev.as_deref().filter(|rev| check_git_rev(rev).is_ok());
    if let Some(rev) = valid_rev {
        parts.push(rev[..INSTALL_KEY_REV_LEN].to_owned());
    }
    if strategy == InstallStrategy::Uv && !spec.constraints.is_empty() {
        parts.push(format!("c-{}", constraints_digest(&spec.constraints)));
    }
    if strategy == InstallStrategy::Uv {
        let extras = spec.package_spec.as_deref().filter(|package| uv_package().is_match(package)).map(uv_extras).unwrap_or_default();
        if !extras.is_empty() {
            parts.push(format!("e-{}", extras_digest(&extras)));
        }
        if !spec.with.is_empty() {
            parts.push(format!("w-{}", with_digest(&spec.with)));
        }
    }
    if matches!(strategy, InstallStrategy::Npm | InstallStrategy::Uv) && spec.allow_scripts && valid_rev.is_none() {
        parts.push("s".to_owned());
    }
    if strategy == InstallStrategy::Uv {
        parts.push(format!("py{}", uv_python(spec).replace('.', "")));
    }
    Some(if parts.is_empty() { version.to_owned() } else { format!("{version}+{}", parts.join(".")) })
}

/// Puts a downloaded program at
/// `<install_root>/<plugin_id>/<version>/<binary_name>` once its SHA-256
/// is the one pinned, and returns its path. An archive (anything
/// [`archive_kind`] recognizes) is refused: it is never the program.
///
/// The bytes are checked before anything is written. They go to a staging
/// file with an unguessable name, created new (never following an existing
/// file), in the version's private folder (the root, the plugin's and the
/// version's folders are all `0700`); it is synced, made executable
/// (`0755`), checked again from disk, and renamed over the final name in
/// one step. On any failure the staging file is removed and nothing is
/// left beside the final name.
pub fn stage_verified_binary(install_root: &Path, plugin_id: &str, version: &str, binary_name: &str, payload: &[u8], expected_sha256: &str) -> Result<PathBuf, InstallError> {
    let version_dir = versioned_install_dir(install_root, plugin_id, version)?;
    check_component(binary_name)?;
    verify_sha256_bytes(payload, expected_sha256)?;
    if let Some(what) = archive_kind(payload) {
        return Err(InstallError::Invalid(format!("the download is {what}: unpack it with extract_verified_archive, never staged as the program itself")));
    }

    let plugin_dir = install_root.join(plugin_id);
    private_dirs(&[install_root, &plugin_dir, &version_dir])?;
    let final_path = version_dir.join(binary_name);

    let mut staging = Staging { path: version_dir.join(format!(".{binary_name}.stage-{}", unguessable())), promoted: false };
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&staging.path)?;
    file.write_all(payload)?;
    file.sync_all()?;
    drop(file);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&staging.path, fs::Permissions::from_mode(0o755))?;
    }
    verify_sha256_file(&staging.path, expected_sha256)?;
    fs::rename(&staging.path, &final_path)?;
    staging.promoted = true;
    #[cfg(unix)]
    {
        // The rename itself, made durable.
        if let Ok(dir) = File::open(&version_dir) {
            let _ = dir.sync_all();
        }
    }
    Ok(final_path)
}

/// Everything wrong with an install spec, in words: the schema's rules per
/// strategy, and nothing set that the strategy would ignore (a `sha256` on
/// npm would read as a checksum that is never checked).
pub fn check_install_spec(spec: &InstallSpec) -> Vec<String> {
    let mut wrong = Vec::new();
    let strategy = spec.strategy;
    let name = strategy.as_str();
    if !spec.no_auto_update {
        wrong.push(InstallError::AutoUpdateAllowed.to_string());
    }
    match (&spec.version, strategy) {
        (Some(_), InstallStrategy::RemoteMcp) => wrong.push("remote_mcp takes no version: it installs nothing".into()),
        (Some(version), _) => {
            if let Err(err) = check_version_for(strategy, version) {
                wrong.push(err.to_string());
            }
        }
        (None, InstallStrategy::RemoteMcp | InstallStrategy::SystemBinary) => {}
        (None, _) => wrong.push("version is missing: pin one exact version".into()),
    }
    let github = strategy == InstallStrategy::GithubRelease;
    if !github {
        for (field, set) in [("sha256", !spec.sha256.is_empty()), ("download_urls", !spec.download_urls.is_empty()), ("asset_pattern", spec.asset_pattern.is_some()), ("asset_patterns", !spec.asset_patterns.is_empty())] {
            if set {
                wrong.push(format!("{field} is for github_release, not {name}"));
            }
        }
    }
    if spec.allow_scripts && !matches!(strategy, InstallStrategy::Npm | InstallStrategy::Uv) {
        wrong.push("allow_scripts is for npm and uv only".into());
    }
    for (field, asked, ceiling) in [("max_download_bytes", spec.max_download_bytes, RELEASE_DOWNLOAD_CEILING), ("max_unpacked_bytes", spec.max_unpacked_bytes, RELEASE_UNPACK_CEILING)] {
        match asked {
            None => {}
            Some(_) if !github => wrong.push(format!("{field} is for github_release, not {name}")),
            Some(0) => wrong.push(format!("{field} is 0: leave it out for the default")),
            Some(bytes) if bytes > ceiling => wrong.push(format!("{field} {bytes} is over the most a release may take, {ceiling} bytes")),
            Some(_) => {}
        }
    }
    if strategy == InstallStrategy::Uv {
        wrong.extend(check_uv_constraints(&spec.constraints, spec.package_spec.as_deref()));
        wrong.extend(check_uv_with(&spec.with, spec.package_spec.as_deref(), &spec.constraints));
    } else {
        if !spec.constraints.is_empty() {
            wrong.push(format!("constraints is for uv only, not {name}"));
        }
        if !spec.with.is_empty() {
            wrong.push(format!("with is for uv only, not {name}"));
        }
    }
    match &spec.python {
        Some(_) if strategy != InstallStrategy::Uv => wrong.push(format!("python is for uv only, not {name}")),
        Some(python) if !python_minor_ok(python) => wrong.push(format!("python {python:?} is not a Python minor version such as 3.13 (3.11 or later)")),
        _ => {}
    }
    wrong.extend(check_uv_git_source(spec));
    if let Some(key) = install_key(spec).filter(|key| key.len() > INSTALL_COMPONENT_MAX_LEN) {
        wrong.push(format!("the install's folder name (its version and what else pins it) is {} bytes: at most {INSTALL_COMPONENT_MAX_LEN}", key.len()));
    }
    let package_rule = match strategy {
        InstallStrategy::Npm => Some(npm_package()),
        InstallStrategy::Uv => Some(uv_package()),
        InstallStrategy::Cargo => Some(cargo_package()),
        InstallStrategy::BrewFallback => Some(brew_package()),
        InstallStrategy::SystemBinary => Some(program_name()),
        InstallStrategy::GithubRelease | InstallStrategy::RemoteMcp => None,
    };
    match (&spec.package_spec, package_rule) {
        (Some(package), Some(rule)) if !rule.is_match(package) => wrong.push(format!("package_spec {package:?} is not a {name} package name")),
        (Some(package), Some(_)) if strategy == InstallStrategy::Uv => wrong.extend(check_uv_extras(package)),
        (Some(_), None) => wrong.push(format!("package_spec is not for {name}")),
        (None, Some(_)) if strategy != InstallStrategy::SystemBinary => wrong.push("package_spec is missing".into()),
        _ => {}
    }
    if github {
        if spec.download_urls.is_empty() || spec.sha256.is_empty() {
            wrong.push("github_release needs download_urls and sha256".into());
        }
        for target in spec.download_urls.keys().filter(|target| !spec.sha256.contains_key(target)) {
            wrong.push(format!("download_urls.{target} has no sha256.{target}"));
        }
        for target in spec.sha256.keys().filter(|target| !spec.download_urls.contains_key(target)) {
            wrong.push(format!("sha256.{target} has no download_urls.{target}"));
        }
        for (target, hex) in &spec.sha256 {
            if let Err(err) = check_sha256_hex(hex) {
                wrong.push(format!("sha256.{target}: {err}"));
            }
        }
        for (target, url) in &spec.download_urls {
            if let Err(why) = crate::integration::check_public_https(&format!("download_urls.{target}"), url) {
                wrong.push(why);
            }
        }
        let version = spec.version.as_deref().filter(|version| check_pinned_version(version).is_ok());
        // Filled in, each must still be a path inside the archive on every
        // platform it is for: `asset_pattern` on those `asset_patterns`
        // leaves to it, an `asset_patterns` entry on its own.
        let shared: Vec<PlatformTarget> = spec.download_urls.keys().filter(|target| !spec.asset_patterns.contains_key(target)).copied().collect();
        if let Some(pattern) = &spec.asset_pattern {
            check_pattern(&mut wrong, "asset_pattern", pattern, &shared, version);
        }
        for (target, pattern) in &spec.asset_patterns {
            if !spec.download_urls.contains_key(target) {
                wrong.push(format!("asset_patterns.{target} has no download_urls.{target}"));
            }
            check_pattern(&mut wrong, &format!("asset_patterns.{target}"), pattern, &[*target], version);
        }
    }
    wrong
}

/// What is wrong with `pattern`, the asset path `field` names, filled in
/// for each of `targets` at `version` (when it is pinned).
fn check_pattern(wrong: &mut Vec<String>, field: &str, pattern: &str, targets: &[PlatformTarget], version: Option<&str>) {
    if !asset_path().is_match(pattern) || pattern.split('/').any(|part| part == ".." || part.is_empty()) {
        wrong.push(format!("{field} {pattern:?} is not a path inside the archive (no leading - or /, no .., no \\)"));
    } else if let Err(why) = check_asset_placeholders(field, pattern) {
        wrong.push(why);
    } else if let Some(version) = version {
        for target in targets {
            if let Err(err) = expand_asset_pattern(pattern, *target, version) {
                wrong.push(format!("{field} {pattern:?} for {target}: {err}"));
            }
        }
    }
}

/// The placeholders an `asset_pattern` may hold.
pub const ASSET_PLACEHOLDERS: &[&str] = &["os", "arch", "goarch", "platform", "version"];

/// Whether every `{` and `}` in `pattern` makes one known placeholder
/// ([`ASSET_PLACEHOLDERS`]): balanced, never nested, never empty. `field`
/// names it in the error (`asset_pattern`, `asset_patterns.darwin_arm64`).
fn check_asset_placeholders(field: &str, pattern: &str) -> Result<(), String> {
    let mut rest = pattern;
    while let Some(at) = rest.find(['{', '}']) {
        if rest[at..].starts_with('}') {
            return Err(format!("{field} {pattern:?} has a }} with no {{ before it"));
        }
        let after = &rest[at + 1..];
        let close = match after.find(['{', '}']) {
            Some(close) if after[close..].starts_with('}') => close,
            _ => return Err(format!("{field} {pattern:?} has a {{ that is never closed")),
        };
        let name = &after[..close];
        if !ASSET_PLACEHOLDERS.contains(&name) {
            return Err(format!("{field} {pattern:?} has {{{name}}}: the placeholders are {{os}}, {{arch}}, {{goarch}}, {{platform}} and {{version}}"));
        }
        rest = &after[close + 1..];
    }
    Ok(())
}

/// An asset path, placeholders filled in, as a relative path inside the
/// archive: the schema's form (no leading `-` or `/`, no empty or `..`
/// part, no `\`), no placeholder left, every part a plain name
/// ([`check_archive_entry_name`]), and not the archive's root.
fn asset_relative(asset: &str) -> Result<PathBuf, InstallError> {
    if asset.contains(['{', '}']) {
        return Err(InstallError::Invalid(format!("asset path {asset:?} still has a placeholder: fill it in with expand_asset_pattern")));
    }
    if !asset_path().is_match(asset) || asset.split('/').any(|part| part == ".." || part.is_empty()) {
        return Err(InstallError::PathTraversal(asset.to_string()));
    }
    let relative = check_archive_entry_name(asset)?;
    if relative.as_os_str().is_empty() {
        return Err(InstallError::PathTraversal(asset.to_string()));
    }
    Ok(relative)
}

/// `pattern` with its placeholders filled in for `target` and `version`, as
/// a relative path inside the archive:
///
/// - `{os}`: [`PlatformTarget::os`] (`darwin`, `linux`, `windows`);
/// - `{arch}`: [`PlatformTarget::arch`] (`arm64`, `amd64`);
/// - `{goarch}`: the same, named for the Go release archives it matches
///   (`helm-v4.3.3-darwin-amd64.tar.gz`), for a pattern that wants to say so;
/// - `{platform}`: [`PlatformTarget::as_str`] (`darwin_arm64`);
/// - `{version}`: the pinned version, as written (`v` and all).
///
/// `"{os}-{arch}/helm"` is `darwin-arm64/helm` on `darwin_arm64`; a pattern
/// with no placeholder (`"stripe"`) is itself. Refused: an unknown or
/// unbalanced placeholder, an unpinned version, and anything that, filled
/// in, would not be a plain path inside the archive.
pub fn expand_asset_pattern(pattern: &str, target: PlatformTarget, version: &str) -> Result<PathBuf, InstallError> {
    check_asset_placeholders("asset_pattern", pattern).map_err(InstallError::Invalid)?;
    check_pinned_version(version)?;
    let filled = pattern.replace("{os}", target.os()).replace("{arch}", target.arch()).replace("{goarch}", target.arch()).replace("{platform}", target.as_str()).replace("{version}", version);
    asset_relative(&filled)
}

/// A relative path as `/`-separated text, whatever the OS.
fn slash_path(path: &Path) -> Result<String, InstallError> {
    let parts = path.components().map(|part| part.as_os_str().to_str()).collect::<Option<Vec<_>>>().ok_or_else(|| InstallError::Invalid(format!("{} is not UTF-8", path.display())))?;
    Ok(parts.join("/"))
}

/// What installing takes, for one platform.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum InstallPlan {
    /// Run this argument vector (never through a shell), then check
    /// `expected_version` as `version_check` says. The executor starts from an
    /// empty environment (`env_clear()`), passes through only the host
    /// variables named in [`INSTALL_PASSTHROUGH_ENV`] that are set, and
    /// overlays `env` ([`INSTALL_ENV`] plus the isolated tool folders): the
    /// hub's and node's own variables (tokens, keys, sockets) never reach
    /// the package manager or any code an install runs: npm's and uv's
    /// install and build scripts (only with `allow_scripts`), cargo's
    /// `build.rs` and proc macros, a Homebrew formula. For npm, uv and
    /// cargo, `install_dir` is the version's own folder everything lands in
    /// (make it private first) and `bin_dir` where its programs are; brew
    /// installs where Homebrew does, and has neither.
    ///
    /// `files` are written before `argv` runs: the executor creates
    /// `install_dir` (`0700`) and writes each file `0600` at its path, every
    /// one inside `install_dir`, never following a symbolic link (a uv
    /// install's `constraints.txt`, named by `--constraints`). Empty for
    /// every other install.
    Command { argv: Vec<String>, env: BTreeMap<String, String>, expected_version: String, version_check: VersionCheck, install_dir: Option<PathBuf>, bin_dir: Option<PathBuf>, files: BTreeMap<PathBuf, String> },
    /// Download over HTTPS and stage with [`stage_verified_binary`], or,
    /// an archive, unpack it with [`extract_verified_archive_asset`].
    /// `asset_pattern` is the program's path in the archive for this
    /// platform, placeholders filled in ([`expand_asset_pattern`]).
    Download { url: String, sha256: String, version: String, asset_pattern: Option<String> },
    /// Look for the program on the `PATH`; install nothing.
    PathCheck { program: Option<String>, expected_version: Option<String> },
    /// A hosted MCP server: nothing to install.
    Remote,
}

/// How an [`InstallPlan::Command`] checks the version it installed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum VersionCheck {
    /// The program reports `expected_version` itself (`program --version`).
    /// For a Homebrew install (`argv` starting `brew`), the node reads the
    /// version from the keg the program that runs is in
    /// (`<prefix>/Cellar/<formula>/<version>`), refusing one outside it:
    /// `expected_version` or any later release for a homebrew-core formula
    /// (Homebrew installs its current one; some programs have no
    /// `--version`: `diff-pdf`'s prints its usage and exits 2), exactly it
    /// for a tap's (`owner/tap/name`), whose `--version` is asked too.
    Program,
    /// Read `node_modules/<package>/package.json` under the version's install
    /// folder (never through a link), check its `name` and `version`, and
    /// confirm the installed program resolves inside `node_modules/<package>`,
    /// never asking the program `--version`.
    NpmPackageJson { package: String },
    /// Run `argv` (`uv tool list`, the same `uv` as the install) with the
    /// install's own environment, never through a shell, and hand its
    /// stdout to [`check_uv_tool_list`] with `package`. uv's record of what
    /// it installed: some tools' `--version` fails (`edgartools --version`
    /// exits 1).
    UvToolList { argv: Vec<String>, package: String },
}

/// The environment every package-manager install runs with: no
/// telemetry, no update checks, no auto-update.
pub const INSTALL_ENV: &[(&str, &str)] = pill_proto::integrations_exec::INSTALL_ENV;

/// The only host variables an install inherits: what a package manager
/// needs to find its toolchain (`RUSTUP_HOME`/`CARGO_HOME` where rustup
/// lives outside `$HOME`), a home and temporary folder, a locale and time
/// zone, Windows' own folders and shell (without them Winsock does not
/// start and `npm.cmd` does not run), the host's proxy, and the host's
/// extra TLS roots (`NODE_EXTRA_CA_CERTS` is npm's `SSL_CERT_FILE`).
/// Everything else in the ambient environment is cleared before an
/// [`InstallPlan::Command`] runs; its `env` is laid over these.
pub const INSTALL_PASSTHROUGH_ENV: &[&str] = pill_proto::integrations_exec::INSTALL_PASSTHROUGH_ENV;

/// The npm user config an npm install reads instead of `~/.npmrc`: a file
/// of the version's own folder.
///
/// The trade-off: a setting the host keeps only in `~/.npmrc` or the global
/// npmrc (`proxy`/`https-proxy`, `cafile`, a `registry` mirror, a
/// `min-release-age` quarantine) does not reach the install either. The
/// host's proxy and extra TLS roots still do, as the environment
/// [`INSTALL_PASSTHROUGH_ENV`] keeps (`HTTPS_PROXY`, `NODE_EXTRA_CA_CERTS`,
/// ...); a mirror or a quarantine has no such way in. The pinned
/// `<package>@<version>` stands in for the quarantine for that top-level
/// package alone: its transitive dependencies still resolve to whatever
/// their ranges allow on the day it installs.
pub const NPM_USERCONFIG: &str = ".npmrc";

/// The npm global config an npm install reads instead of npm's own: a file
/// of the version's own folder, never [`NPM_USERCONFIG`].
pub const NPM_GLOBALCONFIG: &str = ".npmrc.global";

/// The plan to install `spec` on `target`: pinned, never auto-updating,
/// never through a shell, and for npm, uv and cargo kept to `install_dir`
/// (absolute; from [`versioned_install_dir`]):
///
/// - npm: `--prefix <install_dir>`, its own `--userconfig` and
///   `--globalconfig` there too (never `~/.npmrc`; see [`NPM_USERCONFIG`]),
///   programs in `node_modules/.bin`, the version then checked by
///   `node_modules/<package>/package.json` ([`VersionCheck::NpmPackageJson`]);
/// - uv: `UV_TOOL_DIR=<install_dir>/tools`, `UV_TOOL_BIN_DIR=<install_dir>/bin`,
///   wheels only (`--no-build`) unless `allow_scripts`, any `constraints`
///   written to `<install_dir>/constraints.txt` (in the plan's `files`) and
///   passed as `--constraints <that file>`, each `with` pin as
///   `--with <name>==<version>`, the package as
///   `<package_spec>==<version>`, or `<package_spec> @ git+<git_url>@<git_rev>`
///   for a commit-pinned git source ([`check_uv_git_source`]), the version
///   then checked by `uv tool list` ([`VersionCheck::UvToolList`]);
/// - cargo: `--root <install_dir>`, programs in `bin`.
///
/// None of them touches the user's global tool folders (`~/.local/bin`,
/// `~/.cargo/bin`, npm's global prefix), so one version never replaces
/// another, nor anything the user installed. Homebrew has no such switch:
/// it is the fallback for tools nothing else ships.
///
/// Residual: npm's and uv's transitive dependencies are resolved at install
/// (no lockfile is pinned), and uv may fetch a managed Python into its
/// shared Python folder.
pub fn build_package_install_argv(spec: &InstallSpec, target: PlatformTarget, install_dir: &Path) -> Result<InstallPlan, InstallError> {
    if !spec.no_auto_update {
        return Err(InstallError::AutoUpdateAllowed);
    }
    if let Some(version) = &spec.version {
        check_version_for(spec.strategy, version)?;
    }
    let wrong = check_install_spec(spec);
    if !wrong.is_empty() {
        return Err(InstallError::Invalid(wrong.join("; ")));
    }
    let version = || spec.version.clone().ok_or_else(|| InstallError::Unpinned("version is missing".into()));
    // uv and brew take the bare number; npm and cargo were never given a v.
    let bare = |v: String| match v.strip_prefix('v') {
        Some(rest) => rest.to_string(),
        None => v,
    };
    let package = || spec.package_spec.clone().ok_or_else(|| InstallError::Invalid("package_spec is missing".into()));
    let mut env: BTreeMap<String, String> = INSTALL_ENV.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
    let words = |items: &[&str]| items.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    // The version's own folder, as text for an argument or a variable.
    let isolated = || -> Result<String, InstallError> {
        if !install_dir.is_absolute() {
            return Err(InstallError::Invalid(format!("install folder {:?} is not an absolute path", install_dir.display().to_string())));
        }
        if install_dir.components().any(|part| matches!(part, std::path::Component::ParentDir | std::path::Component::CurDir)) {
            return Err(InstallError::PathTraversal(install_dir.display().to_string()));
        }
        match install_dir.to_str() {
            Some(text) if !text.starts_with('-') && !text.chars().any(char::is_control) => Ok(text.to_string()),
            _ => Err(InstallError::Invalid(format!("install folder {:?} is not plain UTF-8 text", install_dir.display().to_string()))),
        }
    };
    let text = |path: PathBuf| path.to_str().map(str::to_string).ok_or_else(|| InstallError::Invalid("install folder is not UTF-8".into()));
    Ok(match spec.strategy {
        InstallStrategy::Npm => {
            let version = version()?;
            let prefix = isolated()?;
            let mut argv = words(&["npm", "install", "--prefix", &prefix]);
            if !spec.allow_scripts {
                argv.push("--ignore-scripts".into());
            }
            argv.extend(words(&["--no-audit", "--no-fund", "--save-exact"]));
            // Neither the person's `~/.npmrc` nor the global npmrc applies:
            // either may hold a `min-release-age` that hides the pinned
            // version (`notarget`), a private registry, `ignore-scripts`
            // off, or someone's auth token. Two distinct files of the
            // version's own folder, never there unless a tool writes them
            // (one file for both makes npm refuse with "double-loading
            // config"). Arguments, not `NPM_CONFIG_*`, so an older node that
            // forces `INSTALL_ENV` runs it as said.
            argv.extend(["--userconfig".to_owned(), format!("{prefix}/{NPM_USERCONFIG}"), "--globalconfig".to_owned(), format!("{prefix}/{NPM_GLOBALCONFIG}")]);
            let pkg = package()?;
            // `VersionCheck::NpmPackageJson` carries the package explicitly
            // (on the wire, `InstallStep::Command.npm_package`); pill-node
            // still requires `argv[1] == "install"` and `<package>@<version>`
            // as this last word, both to match `npm_package` and as the
            // fallback for an older hub that sends none (#20157 m4b).
            argv.push(format!("{pkg}@{version}"));
            InstallPlan::Command { argv, env, expected_version: version, version_check: VersionCheck::NpmPackageJson { package: pkg }, install_dir: Some(install_dir.to_path_buf()), bin_dir: Some(install_dir.join("node_modules").join(".bin")), files: BTreeMap::new() }
        }
        InstallStrategy::Uv => {
            let version = bare(version()?);
            isolated()?;
            env.insert("UV_TOOL_DIR".into(), text(install_dir.join("tools"))?);
            env.insert("UV_TOOL_BIN_DIR".into(), text(install_dir.join("bin"))?);
            // Its environment's Python pinned ([`uv_python`]), never the
            // newest uv finds, and always 3.11 or later
            // ([`UV_PYTHON_FLOOR_MINOR`]), never an older one on the
            // machine: the node runs every program with `PYTHONSAFEPATH=1`,
            // which keeps the run's working folder off `sys.path` (a
            // downloaded `yaml.py` is never imported) on 3.11 and later alone.
            let mut argv = words(&["uv", "tool", "install", "--no-cache", "--python", uv_python(spec)]);
            if !spec.allow_scripts {
                // Wheels only: building an sdist runs its build code.
                argv.push("--no-build".into());
            }
            // Bounds on dependencies, checked above, go in a file of the
            // version's own folder: `--constraints` only bounds what the
            // package needs, where `--with` would install whatever it names.
            let mut files = BTreeMap::new();
            if !spec.constraints.is_empty() {
                let path = install_dir.join("constraints.txt");
                argv.push("--constraints".into());
                argv.push(text(path.clone())?);
                files.insert(path, format!("{}\n", spec.constraints.join("\n")));
            }
            // Packages it imports but does not declare, each pinned exactly
            // (checked above): installed beside it, wheels only as it is.
            for entry in &spec.with {
                argv.push("--with".into());
                argv.push(entry.clone());
            }
            let package = package()?;
            match (&spec.git_url, &spec.git_rev) {
                // A commit of the upstream's own repository, for a package
                // not on PyPI: checked again here, as it is what runs.
                (Some(url), Some(rev)) => {
                    let wrong = check_uv_git_source(spec);
                    if !wrong.is_empty() || !spec.allow_scripts {
                        return Err(InstallError::Invalid(if wrong.is_empty() { "install.git_url needs allow_scripts".into() } else { wrong.join("; ") }));
                    }
                    argv.push(format!("{package} @ git+{url}@{rev}"));
                }
                (None, None) => argv.push(format!("{package}=={version}")),
                _ => return Err(InstallError::Invalid("install.git_url and install.git_rev go together".into())),
            }
            // Checked by uv's own list, not the program's `--version`.
            let version_check = VersionCheck::UvToolList { argv: words(&["uv", "tool", "list"]), package: uv_base_package_name(&package).to_string() };
            InstallPlan::Command { argv, env, expected_version: version, version_check, install_dir: Some(install_dir.to_path_buf()), bin_dir: Some(install_dir.join("bin")), files }
        }
        InstallStrategy::Cargo => {
            let version = version()?;
            let root = isolated()?;
            let mut argv = words(&["cargo", "install", "--locked", "--root", &root, "--version"]);
            argv.push(version.clone());
            argv.push(package()?);
            InstallPlan::Command { argv, env, expected_version: version, version_check: VersionCheck::Program, install_dir: Some(install_dir.to_path_buf()), bin_dir: Some(install_dir.join("bin")), files: BTreeMap::new() }
        }
        InstallStrategy::BrewFallback => {
            let version = bare(version()?);
            let mut argv = words(&["brew", "install", "--formula"]);
            argv.push(package()?);
            InstallPlan::Command { argv, env, expected_version: version, version_check: VersionCheck::Program, install_dir: None, bin_dir: None, files: BTreeMap::new() }
        }
        InstallStrategy::GithubRelease => {
            let url = spec.download_urls.get(&target).ok_or(InstallError::UnsupportedPlatform(target))?.clone();
            let sha256 = spec.sha256.get(&target).ok_or(InstallError::UnsupportedPlatform(target))?.clone();
            let version = version()?;
            let asset_pattern = match spec.asset_patterns.get(&target).or(spec.asset_pattern.as_ref()) {
                Some(pattern) => Some(slash_path(&expand_asset_pattern(pattern, target, &version)?)?),
                None => None,
            };
            InstallPlan::Download { url, sha256, version, asset_pattern }
        }
        InstallStrategy::SystemBinary => InstallPlan::PathCheck { program: spec.package_spec.clone(), expected_version: spec.version.clone() },
        InstallStrategy::RemoteMcp => InstallPlan::Remote,
    })
}

/// The plan for a whole manifest on `target`: [`build_package_install_argv`]
/// for its `install`, into `<install_root>/<id>/<version>`
/// ([`versioned_install_dir`]; `<version>` then, after a `+`, `<rev12>`
/// for a commit-pinned git source, `c-<digest12>` for a uv install's
/// `constraints`, `e-<digest12>` for its extras, `w-<digest12>` for its
/// `with` pins and `s` for install scripts without a pinned commit, joined
/// by `.`: [`install_key`]), with
/// a `system_binary`'s program falling
/// back to `binary_name`, then `runtime.command`; a remote MCP server with
/// no `install` plans nothing. `install_root` must be pill's own (`0700`).
/// `allow_built_in` is what [`IntegrationManifest::check`] was given: true
/// only for the packages pill itself ships. A manifest asking for
/// `allow_scripts` is refused here too unless it is one of those and not
/// `custom`, even if it got past the checks: install scripts are for
/// audited packages pill ships only. So are a release's own caps
/// (`max_download_bytes`, `max_unpacked_bytes`) and packages installed
/// beside it (`with`), which also need the manifest to say `built_in`. Not
/// one of those, a manifest that says `built_in` or takes an id in pill's
/// own namespace (`dev.pill.`, [`crate::integration::is_reserved_built_in_id`])
/// is refused before any folder is named.
pub fn build_manifest_install_plan(manifest: &IntegrationManifest, target: PlatformTarget, install_root: &Path, allow_built_in: bool) -> Result<InstallPlan, InstallError> {
    let Some(spec) = &manifest.install else {
        return if manifest.runtime.mode == RuntimeMode::RemoteMcp { Ok(InstallPlan::Remote) } else { Err(InstallError::Invalid("install is missing".into())) };
    };
    if spec.allow_scripts && (!allow_built_in || manifest.tier == IntegrationTier::Custom) {
        return Err(InstallError::Invalid("allow_scripts is only for audited built-in packages pill ships: an untrusted or custom manifest installs with scripts off".into()));
    }
    if (spec.git_url.is_some() || spec.git_rev.is_some()) && (!allow_built_in || manifest.tier == IntegrationTier::Custom) {
        return Err(InstallError::Invalid("install.git_url is only for audited packages pill ships: a custom manifest installs from PyPI".into()));
    }
    if spec.overrides_release_caps() && !(allow_built_in && manifest.built_in && manifest.tier != IntegrationTier::Custom) {
        return Err(InstallError::Invalid(RELEASE_CAPS_BUILT_IN_ONLY.into()));
    }
    if spec.installs_with() && !(allow_built_in && manifest.built_in && manifest.tier != IntegrationTier::Custom) {
        return Err(InstallError::Invalid(UV_WITH_BUILT_IN_ONLY.into()));
    }
    // Not pill's own: never a built-in's folder (`<install_root>/dev.pill.<name>`),
    // even if a caller skipped the checks.
    if !allow_built_in && (manifest.built_in || crate::integration::is_reserved_built_in_id(&manifest.id)) {
        let why = if manifest.built_in { crate::integration::built_in_refused(&manifest.id) } else { crate::integration::reserved_id_refused() };
        return Err(InstallError::Invalid(why));
    }
    let install_dir = match install_key(spec) {
        Some(key) => versioned_install_dir(install_root, &manifest.id, &key)?,
        // Nothing is installed (system_binary, remote_mcp): no folder is used.
        None => install_root.to_path_buf(),
    };
    match build_package_install_argv(spec, target, &install_dir)? {
        InstallPlan::PathCheck { program: None, expected_version } => {
            let program = manifest.binary_name.clone().or_else(|| manifest.runtime.command.clone().filter(|command| program_name().is_match(command)));
            Ok(InstallPlan::PathCheck { program, expected_version })
        }
        plan => Ok(plan),
    }
}

// ------------------------------------------------------------- archives

/// How much an archive may unpack to: a bound on the total, on any one
/// entry, and on how many entries, so a small archive cannot fill the
/// disk (a zip or tar bomb) or the folder table.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ArchiveLimits {
    pub max_total_bytes: u64,
    pub max_entry_bytes: u64,
    pub max_entries: usize,
}

impl Default for ArchiveLimits {
    fn default() -> Self {
        Self { max_total_bytes: 512 * 1024 * 1024, max_entry_bytes: 256 * 1024 * 1024, max_entries: 20_000 }
    }
}

/// What one archive entry is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ArchiveEntryKind {
    /// A regular file; made `0755` when executable, `0644` otherwise
    /// (never setuid, setgid or sticky).
    File { executable: bool },
    Dir,
    /// A symbolic link to this target, which must stay inside the archive.
    Symlink(String),
    /// A hard link to an earlier regular file in the archive: copied, never
    /// linked.
    Hardlink(String),
    /// A FIFO, a device or anything else: always refused.
    Special(&'static str),
}

/// An archive entry's name as a relative path inside the folder it is
/// unpacked to: `/`-separated, `.` parts and a trailing `/` dropped (the
/// archive's own root is the empty path). Refused: an absolute path
/// (`/etc/passwd`, `\\server\share`), a `\`, a drive (`C:`), a `..` part,
/// a NUL, and any part [`check_component`] refuses (Windows device names
/// such as `CON` or `nul.txt`, names ending in `.` or a space, `<>:"|?*`).
pub fn check_archive_entry_name(name: &str) -> Result<PathBuf, InstallError> {
    let refuse = || InstallError::PathTraversal(name.to_string());
    if name.is_empty() || name.starts_with('/') || name.contains(['\\', '\0']) {
        return Err(refuse());
    }
    let mut path = PathBuf::new();
    for part in name.split('/') {
        match part {
            "" | "." => continue,
            ".." => return Err(refuse()),
            part => {
                check_component(part).map_err(|_| refuse())?;
                path.push(part);
            }
        }
    }
    Ok(path)
}

/// Writes archive entries into one folder and nowhere else, whatever
/// decoder reads the archive: every name goes through
/// [`check_archive_entry_name`]; no write ever goes through a link (each
/// parent is checked to be a real folder, files are created new); link
/// targets must stay inside the folder, read as written and again, links
/// followed, once all is unpacked ([`SafeExtractor::finish`]); FIFOs and
/// devices are refused; and [`ArchiveLimits`] holds.
pub struct SafeExtractor {
    root: PathBuf,
    limits: ArchiveLimits,
    written: u64,
    entries: usize,
}

impl SafeExtractor {
    /// Over `root`, an existing folder (not a link) that is empty and
    /// private to this unpacking.
    pub fn new(root: &Path, limits: ArchiveLimits) -> Result<Self, InstallError> {
        let meta = fs::symlink_metadata(root)?;
        if !meta.file_type().is_dir() {
            return Err(InstallError::Invalid(format!("{} is not a folder", root.display())));
        }
        Ok(Self { root: root.to_path_buf(), limits, written: 0, entries: 0 })
    }

    /// How many bytes were written so far.
    pub fn written(&self) -> u64 {
        self.written
    }

    /// How many more bytes the next entry may unpack to.
    fn room(&self) -> u64 {
        self.limits.max_entry_bytes.min(self.limits.max_total_bytes.saturating_sub(self.written))
    }

    fn over_limits(&self) -> InstallError {
        InstallError::Invalid(format!("the archive unpacks to more than its limits ({} bytes in all, {} per entry)", self.limits.max_total_bytes, self.limits.max_entry_bytes))
    }

    /// Makes (or finds) each folder of `parts` under the root, refusing any
    /// that is a link or not a folder; returns the last.
    fn real_dirs(&self, parts: &Path) -> Result<PathBuf, InstallError> {
        let mut here = self.root.clone();
        for part in parts.components() {
            here.push(part);
            match fs::symlink_metadata(&here) {
                Ok(meta) if meta.file_type().is_dir() => {}
                Ok(_) => return Err(InstallError::PathTraversal(format!("{} is a link or a file, not a folder", parts.display()))),
                Err(err) if err.kind() == io::ErrorKind::NotFound => {
                    #[cfg_attr(not(unix), allow(unused_mut))]
                    let mut builder = fs::DirBuilder::new();
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::DirBuilderExt;
                        builder.mode(0o755);
                    }
                    builder.create(&here)?;
                }
                Err(err) => return Err(err.into()),
            }
        }
        Ok(here)
    }

    /// The parent folder of `relative`, made real, and the entry's path.
    fn place(&self, relative: &Path) -> Result<PathBuf, InstallError> {
        let parent = relative.parent().unwrap_or(Path::new(""));
        let name = relative.file_name().ok_or_else(|| InstallError::PathTraversal(relative.display().to_string()))?;
        Ok(self.real_dirs(parent)?.join(name))
    }

    /// Copies `data` to a new file at `path`, within the limits.
    fn write_new(&mut self, path: &Path, data: &mut dyn Read, executable: bool) -> Result<(), InstallError> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(if executable { 0o755 } else { 0o644 });
        }
        #[cfg(not(unix))]
        let _ = executable;
        let mut file = options.open(path)?;
        #[cfg(unix)]
        {
            // Whatever the umask: never setuid, setgid or sticky.
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(if executable { 0o755 } else { 0o644 }))?;
        }
        let room = self.room();
        let mut limited = data.take(room.saturating_add(1));
        let mut buffer = vec![0u8; 64 * 1024];
        let mut copied: u64 = 0;
        loop {
            let read = limited.read(&mut buffer)?;
            if read == 0 {
                break;
            }
            copied += read as u64;
            if copied > room {
                return Err(self.over_limits());
            }
            file.write_all(&buffer[..read])?;
        }
        self.written += copied;
        Ok(())
    }

    /// Writes one entry named `name` (as the archive says it).
    pub fn add(&mut self, name: &str, kind: ArchiveEntryKind, data: &mut dyn Read) -> Result<(), InstallError> {
        let relative = check_archive_entry_name(name)?;
        self.entries += 1;
        if self.entries > self.limits.max_entries {
            return Err(InstallError::Invalid(format!("the archive has more than {} entries", self.limits.max_entries)));
        }
        if relative.as_os_str().is_empty() {
            return match kind {
                ArchiveEntryKind::Dir => Ok(()),
                _ => Err(InstallError::PathTraversal(name.to_string())),
            };
        }
        match kind {
            ArchiveEntryKind::Dir => {
                self.real_dirs(&relative)?;
            }
            ArchiveEntryKind::File { executable } => {
                let path = self.place(&relative)?;
                self.write_new(&path, data, executable)?;
            }
            ArchiveEntryKind::Symlink(target) => {
                check_link_target(&relative, &target).map_err(|_| InstallError::PathTraversal(format!("{name} -> {target}")))?;
                let path = self.place(&relative)?;
                #[cfg(unix)]
                std::os::unix::fs::symlink(&target, &path)?;
                #[cfg(not(unix))]
                {
                    let _ = path;
                    return Err(InstallError::Invalid(format!("{name} is a symbolic link: not unpacked on this platform")));
                }
            }
            ArchiveEntryKind::Hardlink(target) => {
                let source_relative = check_archive_entry_name(&target)?;
                let parent = source_relative.parent().unwrap_or(Path::new(""));
                // Each folder on the way must already be real: never made,
                // never a link.
                let mut here = self.root.clone();
                for part in parent.components() {
                    here.push(part);
                    if !fs::symlink_metadata(&here).map(|meta| meta.file_type().is_dir()).unwrap_or(false) {
                        return Err(InstallError::PathTraversal(format!("{name} => {target}")));
                    }
                }
                let source = self.root.join(&source_relative);
                let mut file = crate::integration::open_no_follow(&source).map_err(|_| InstallError::PathTraversal(format!("{name} => {target}")))?;
                let meta = file.metadata()?;
                if !meta.is_file() {
                    return Err(InstallError::PathTraversal(format!("{name} => {target} is not an earlier regular file")));
                }
                #[cfg(unix)]
                let executable = {
                    use std::os::unix::fs::PermissionsExt;
                    meta.permissions().mode() & 0o111 != 0
                };
                #[cfg(not(unix))]
                let executable = false;
                let path = self.place(&relative)?;
                self.write_new(&path, &mut file, executable)?;
            }
            ArchiveEntryKind::Special(what) => return Err(refuse_special(name, what)),
        }
        Ok(())
    }

    /// Checks what was unpacked as it now is: only files, folders and
    /// links, and every link resolving (links followed) inside the root.
    /// Catches a link whose target was written through another link made
    /// later in the archive.
    pub fn finish(self) -> Result<(), InstallError> {
        let root = fs::canonicalize(&self.root)?;
        let mut stack = vec![self.root.clone()];
        while let Some(dir) = stack.pop() {
            for entry in fs::read_dir(&dir)? {
                let path = entry?.path();
                let kind = fs::symlink_metadata(&path)?.file_type();
                if kind.is_symlink() {
                    match fs::canonicalize(&path) {
                        Ok(real) if real.starts_with(&root) => {}
                        _ => return Err(InstallError::PathTraversal(format!("{} is a link out of the archive, or to nothing", path.display()))),
                    }
                } else if kind.is_dir() {
                    stack.push(path);
                } else if !kind.is_file() {
                    return Err(InstallError::Invalid(format!("{} is not a file, folder or link", path.display())));
                }
            }
        }
        Ok(())
    }
}

/// The refusal of a FIFO, device, socket or other special file.
fn refuse_special(name: &str, what: &str) -> InstallError {
    InstallError::Invalid(format!("{name} is a {what}: archives may hold only files, folders and links inside them"))
}

/// Whether the link at `link` (relative to the root) to `target` stays in
/// the root, read as written: relative, no `\` or drive, `..` never above
/// the root, every other part a plain name.
fn check_link_target(link: &Path, target: &str) -> Result<(), ()> {
    if target.is_empty() || target.starts_with('/') || target.contains(['\\', '\0']) {
        return Err(());
    }
    let mut depth: Vec<&str> = link.parent().map(|parent| parent.components().filter_map(|part| part.as_os_str().to_str()).collect()).unwrap_or_default();
    for part in target.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                depth.pop().ok_or(())?;
            }
            part => {
                check_component(part).map_err(|_| ())?;
                depth.push(part);
            }
        }
    }
    Ok(())
}

/// The kinds of archive [`extract_verified_archive`] reads. Anything else
/// (`.tar.bz2`, `.7z`) is named and refused here. This extractor is not the
/// node's: a node installs releases with its own unpacking (`pill-node`'s
/// `integrations::unpack`), which reads the same compressed tars under the
/// same kind of caps.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ArchiveFormat {
    /// POSIX ustar, GNU tar (long names) and pax (`path`, `linkpath`,
    /// `size`), uncompressed.
    Tar,
    /// The same tar, gzip-compressed (one gzip member or several), read as
    /// a stream: never inflated whole in memory, and never past what
    /// [`ArchiveLimits`] allows.
    TarGz,
    /// The same tar, xz-compressed (every stream of it, as `xz -d` reads
    /// them), read as a stream under the same bound as a `.tar.gz`; a block
    /// that asks for more than [`XZ_MEMORY_MOST_KIB`] to decode is refused
    /// before anything is allocated for it.
    TarXz,
    /// The same tar, zstd-compressed (every frame of it, skippable frames
    /// passed over, as `zstd -d` reads them), read as a stream under the
    /// same bound as a `.tar.gz`; a frame whose window is over
    /// [`ZSTD_WINDOW_MOST`] is refused before anything is allocated for it.
    TarZst,
    /// A zip of stored and deflated entries: no encryption, no other
    /// compression, names and kinds checked before a byte is unpacked.
    Zip,
    /// A macOS flat installer package (`.pkg`, a XAR archive) of one
    /// component: only its `Payload` (a gzip `odc` cpio) is unpacked, read
    /// as a stream by `pill_macpkg`. Its preinstall and postinstall scripts
    /// and its installer JavaScript are never read, let alone run; nothing
    /// is installed where macOS' `installer` would put it.
    Pkg,
}

/// What kind of archive or compressed stream `bytes` are, by their magic
/// numbers, if any: a tar, gzip, zip, macOS `.pkg` (XAR), xz, zstd, bzip2
/// or 7-Zip.
pub fn archive_kind(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 263 && &bytes[257..262] == b"ustar" {
        Some("a tar archive")
    } else if bytes.starts_with(&[0x1f, 0x8b]) {
        Some("a gzip stream")
    } else if bytes.starts_with(b"PK\x03\x04") || bytes.starts_with(b"PK\x05\x06") || bytes.starts_with(b"PK\x07\x08") {
        Some("a zip archive")
    } else if pill_macpkg::is_pkg(bytes) {
        Some("a macOS installer package")
    } else if bytes.starts_with(&[0xfd, b'7', b'z', b'X', b'Z', 0x00]) {
        Some("an xz stream")
    } else if bytes.starts_with(&[0x28, 0xb5, 0x2f, 0xfd]) || bytes.get(..4).is_some_and(|b| b[0] & 0xf0 == 0x50 && b[1..] == [0x2a, 0x4d, 0x18]) {
        // A frame, or a skippable frame (`pzstd` writes one first).
        Some("a zstd stream")
    } else if bytes.starts_with(b"BZh") {
        Some("a bzip2 stream")
    } else if bytes.starts_with(&[b'7', b'z', 0xbc, 0xaf, 0x27, 0x1c]) {
        Some("a 7-Zip archive")
    } else {
        None
    }
}

impl ArchiveFormat {
    /// What `bytes` are, by their magic numbers. A gzip, xz or zstd stream
    /// is read as a compressed tar: what it holds must be a tar.
    pub fn sniff(bytes: &[u8]) -> Result<Self, InstallError> {
        match archive_kind(bytes) {
            Some("a tar archive") => Ok(Self::Tar),
            Some("a gzip stream") => Ok(Self::TarGz),
            Some("an xz stream") => Ok(Self::TarXz),
            Some("a zstd stream") => Ok(Self::TarZst),
            Some("a zip archive") => Ok(Self::Zip),
            Some("a macOS installer package") => Ok(Self::Pkg),
            Some(what) => Err(InstallError::Invalid(format!("the archive is {what}: only tar, tar.gz, tar.xz, tar.zst and zip archives and macOS .pkg installers are unpacked here"))),
            None => Err(InstallError::Invalid("the archive is not an archive pill reads: only tar, tar.gz, tar.xz, tar.zst and zip archives and macOS .pkg installers are unpacked here".into())),
        }
    }
}

/// Removes an unpacking folder when dropped, unless it was promoted.
struct StagingDir {
    path: PathBuf,
    promoted: bool,
}

impl Drop for StagingDir {
    fn drop(&mut self) {
        if !self.promoted {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}

/// Unpacks a downloaded archive (tar, tar.gz, tar.xz, tar.zst, zip, or a
/// `.pkg`'s payload) to
/// `<install_root>/<plugin_id>/<version>/<dest_name>` once its SHA-256 is
/// the one pinned, and returns that folder.
///
/// The bytes are checked before a single entry is read. Entries go through
/// a [`SafeExtractor`] into a new private folder with an unguessable name
/// beside the final one; only when all of it is unpacked and checked is it
/// renamed into place (a folder already there is moved aside first, then
/// removed). On any failure the unpacking folder is removed and nothing
/// else changes. `install_root` must be pill's own folder (`0700`).
pub fn extract_verified_archive(install_root: &Path, plugin_id: &str, version: &str, dest_name: &str, archive: &[u8], expected_sha256: &str, limits: ArchiveLimits) -> Result<PathBuf, InstallError> {
    unpack_and_promote(install_root, plugin_id, version, dest_name, archive, expected_sha256, limits, |_| Ok(()))
}

/// [`extract_verified_archive`], then the program in it: `asset_pattern`
/// is its path in the archive, placeholders already filled in
/// ([`expand_asset_pattern`]; [`InstallPlan::Download`] carries it so).
/// Returns the unpacked folder and the program's path in it.
///
/// The program is looked for in the unpacking folder, before it is renamed
/// into place: an archive without it (or where it is a folder, or a link
/// out of the archive) changes nothing, and an older install stays. A
/// program that is not executable (a zip made on Windows has no Unix mode)
/// is made `0755`.
#[allow(clippy::too_many_arguments)]
pub fn extract_verified_archive_asset(install_root: &Path, plugin_id: &str, version: &str, dest_name: &str, archive: &[u8], expected_sha256: &str, asset_pattern: &str, limits: ArchiveLimits) -> Result<(PathBuf, PathBuf), InstallError> {
    let relative = asset_relative(asset_pattern)?;
    let extracted = unpack_and_promote(install_root, plugin_id, version, dest_name, archive, expected_sha256, limits, |staging| {
        let (_, real) = resolve_asset(staging, asset_pattern)?;
        make_executable(&real)
    })?;
    // Checked in staging before the rename: the rename moved it as it was.
    let asset = extracted.join(relative);
    Ok((extracted, asset))
}

/// The program at `asset_pattern` (placeholders filled in) in an unpacked
/// archive: a relative path of plain names, which, links followed, is a
/// regular file inside `extracted_dir`. Returns its path as named there.
pub fn resolve_extracted_asset(extracted_dir: &Path, asset_pattern: &str) -> Result<PathBuf, InstallError> {
    resolve_asset(extracted_dir, asset_pattern).map(|(path, _)| path)
}

/// The asset's path as named, and as it really is (links followed).
fn resolve_asset(extracted_dir: &Path, asset_pattern: &str) -> Result<(PathBuf, PathBuf), InstallError> {
    let relative = asset_relative(asset_pattern)?;
    let root = fs::canonicalize(extracted_dir)?;
    let path = extracted_dir.join(&relative);
    let real = match fs::canonicalize(&path) {
        Ok(real) => real,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Err(InstallError::Invalid(format!("the archive holds no {asset_pattern:?}"))),
        Err(err) => return Err(err.into()),
    };
    if !real.starts_with(&root) || real == root {
        return Err(InstallError::PathTraversal(format!("{asset_pattern} leads out of the archive")));
    }
    if !fs::metadata(&real)?.is_file() {
        return Err(InstallError::Invalid(format!("{asset_pattern:?} in the archive is not a regular file")));
    }
    Ok((path, real))
}

/// Makes a file `0755` unless someone can already run it (Unix only).
fn make_executable(path: &Path) -> Result<(), InstallError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if fs::metadata(path)?.permissions().mode() & 0o111 == 0 {
            fs::set_permissions(path, fs::Permissions::from_mode(0o755))?;
        }
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

/// Checks, unpacks into a private staging folder, runs `check` on it, and
/// only then renames it into place.
#[allow(clippy::too_many_arguments)]
fn unpack_and_promote(install_root: &Path, plugin_id: &str, version: &str, dest_name: &str, archive: &[u8], expected_sha256: &str, limits: ArchiveLimits, check: impl FnOnce(&Path) -> Result<(), InstallError>) -> Result<PathBuf, InstallError> {
    let version_dir = versioned_install_dir(install_root, plugin_id, version)?;
    check_component(dest_name)?;
    verify_sha256_bytes(archive, expected_sha256)?;
    let format = ArchiveFormat::sniff(archive)?;

    let plugin_dir = install_root.join(plugin_id);
    private_dirs(&[install_root, &plugin_dir, &version_dir])?;
    let mut staging = StagingDir { path: version_dir.join(format!(".{dest_name}.stage-{}", unguessable())), promoted: false };
    #[cfg_attr(not(unix), allow(unused_mut))]
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(&staging.path)?;

    let mut extractor = SafeExtractor::new(&staging.path, limits)?;
    match format {
        ArchiveFormat::Tar => read_tar(&mut TarStream::plain(archive), &mut extractor)?,
        ArchiveFormat::TarGz => read_tar(&mut TarStream::compressed(flate2::bufread::MultiGzDecoder::new(archive), &limits, "gzip"), &mut extractor)?,
        ArchiveFormat::TarXz => read_tar(&mut TarStream::compressed(lzma_rust2::XzReader::new_mem_limit(archive, true, XZ_MEMORY_MOST_KIB), &limits, "xz"), &mut extractor)?,
        ArchiveFormat::TarZst => read_tar(&mut TarStream::compressed(ZstdFrames::new(archive), &limits, "zstd"), &mut extractor)?,
        ArchiveFormat::Zip => read_zip(archive, &mut extractor)?,
        ArchiveFormat::Pkg => read_pkg(archive, &mut extractor)?,
    }
    extractor.finish()?;
    check(&staging.path)?;

    let final_path = version_dir.join(dest_name);
    let old = version_dir.join(format!(".{dest_name}.old-{}", unguessable()));
    let had_old = match fs::symlink_metadata(&final_path) {
        Ok(_) => {
            fs::rename(&final_path, &old)?;
            true
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => false,
        Err(err) => return Err(err.into()),
    };
    if let Err(err) = fs::rename(&staging.path, &final_path) {
        if had_old {
            let _ = fs::rename(&old, &final_path);
        }
        return Err(err.into());
    }
    staging.promoted = true;
    if had_old {
        let _ = match fs::symlink_metadata(&old) {
            Ok(meta) if meta.file_type().is_dir() => fs::remove_dir_all(&old),
            _ => fs::remove_file(&old),
        };
    }
    #[cfg(unix)]
    {
        if let Ok(dir) = File::open(&version_dir) {
            let _ = dir.sync_all();
        }
    }
    Ok(final_path)
}

impl From<pill_macpkg::Error> for InstallError {
    fn from(err: pill_macpkg::Error) -> Self {
        InstallError::Invalid(err.to_string())
    }
}

/// Unpacks a `.pkg`'s one payload through `extractor`, entry by entry as it
/// streams out ([`ArchiveFormat::Pkg`]): names, links, special files and
/// limits judged by the [`SafeExtractor`] as for any other archive.
fn read_pkg(archive: &[u8], extractor: &mut SafeExtractor) -> Result<(), InstallError> {
    pill_macpkg::read_payload(archive, |name, kind, data| {
        let kind = match kind {
            pill_macpkg::EntryKind::File { executable } => ArchiveEntryKind::File { executable },
            pill_macpkg::EntryKind::Dir => ArchiveEntryKind::Dir,
            pill_macpkg::EntryKind::Symlink(target) => ArchiveEntryKind::Symlink(target),
            pill_macpkg::EntryKind::Special(what) => ArchiveEntryKind::Special(what),
        };
        extractor.add(name, kind, data)
    })
}

/// The largest GNU long name or pax header read.
const TAR_META_MOST: u64 = 1024 * 1024;

fn tar_error(why: impl Into<String>) -> InstallError {
    InstallError::Invalid(format!("bad tar: {}", why.into()))
}

/// A NUL- or space-terminated octal field.
fn tar_octal(field: &[u8]) -> Result<u64, InstallError> {
    if field.first().is_some_and(|b| b & 0x80 != 0) {
        return Err(tar_error("a base-256 number (an entry too large to unpack)"));
    }
    let mut value: u64 = 0;
    let mut digits = false;
    for &b in field {
        match b {
            b'0'..=b'7' => {
                value = value.checked_mul(8).and_then(|v| v.checked_add(u64::from(b - b'0'))).ok_or_else(|| tar_error("a number overflows"))?;
                digits = true;
            }
            b' ' if !digits => {}
            b'\0' | b' ' => break,
            _ => return Err(tar_error("a number that is not octal")),
        }
    }
    Ok(value)
}

/// Text up to the first NUL.
fn tar_text(field: &[u8]) -> Result<String, InstallError> {
    let end = field.iter().position(|b| *b == 0).unwrap_or(field.len());
    String::from_utf8(field[..end].to_vec()).map_err(|_| tar_error("a name that is not UTF-8"))
}

/// The records of a pax extended header that matter here.
#[derive(Default)]
struct Pax {
    path: Option<String>,
    linkpath: Option<String>,
    size: Option<u64>,
}

fn read_pax(body: &[u8]) -> Result<Pax, InstallError> {
    let mut pax = Pax::default();
    let mut rest = body;
    while !rest.is_empty() {
        if rest.iter().all(|b| *b == 0) {
            break;
        }
        let space = rest.iter().position(|b| *b == b' ').ok_or_else(|| tar_error("a pax record with no length"))?;
        let len: usize = std::str::from_utf8(&rest[..space]).ok().and_then(|text| text.parse().ok()).ok_or_else(|| tar_error("a pax record length"))?;
        if len <= space + 1 || len > rest.len() || rest[len - 1] != b'\n' {
            return Err(tar_error("a pax record runs past its header"));
        }
        // Only the records read here must be UTF-8: others may hold any
        // bytes (macOS tar writes extended attributes, `SCHILY.xattr.*` and
        // `LIBARCHIVE.xattr.*`, as raw binary values).
        let record = &rest[space + 1..len - 1];
        let equals = record.iter().position(|b| *b == b'=').ok_or_else(|| tar_error("a pax record with no ="))?;
        let (key, value) = (&record[..equals], &record[equals + 1..]);
        let text = |what: &str| std::str::from_utf8(value).map(str::to_string).map_err(|_| tar_error(format!("a pax {what} that is not UTF-8")));
        match key {
            b"path" => pax.path = Some(text("path")?),
            b"linkpath" => pax.linkpath = Some(text("linkpath")?),
            b"size" => pax.size = Some(text("size")?.parse().map_err(|_| tar_error("a pax size"))?),
            _ => {}
        }
        rest = &rest[len..];
    }
    Ok(pax)
}

/// A tar block: a header, or a piece of an entry's body.
const TAR_BLOCK: usize = 512;

/// How many pax, global pax, GNU long-name and long-link headers may come
/// in a row before an entry (`g`, `x`, `L`, `K`: four at most in practice).
const TAR_META_CHAIN: usize = 4;

/// The most pax and long-name header bytes a whole tar may hold.
const TAR_META_TOTAL: u64 = 16 * 1024 * 1024;

/// The most zero padding read after a compressed tar's end-of-archive
/// block: tar pads to its record size (10 KiB by default), never more.
const TAR_TRAILER_MOST: u64 = 1024 * 1024;

/// The most memory one block of an `.tar.xz` may ask for to be decoded
/// (its dictionary and the decoder's own), in KiB: 256 MiB, four times
/// what `xz -9` uses, as the node holds it to.
pub const XZ_MEMORY_MOST_KIB: u32 = 256 * 1024;

/// The largest window a `.tar.zst` frame may ask for: 128 MiB, what `zstd
/// -d` decodes without `--long` or `--memory` (`ZSTD_WINDOWLOG_LIMIT_DEFAULT`,
/// 2^27), and the most the decoder holds for one frame.
pub const ZSTD_WINDOW_MOST: u64 = 128 * 1024 * 1024;

/// The zstd frame magic number, little-endian.
const ZSTD_MAGIC: u32 = 0xfd2f_b528;

/// A zstd stream read as `zstd -d` reads it: every frame one after the
/// other, as one stream; skippable frames (magic `0x184D2A50` to
/// `0x184D2A5F`) passed over; each frame's window held to
/// [`ZSTD_WINDOW_MOST`]. Anything else between frames (trailing garbage, a
/// frame cut short) is an error, never a clean end.
struct ZstdFrames<'a> {
    rest: &'a [u8],
    frame: Option<ruzstd::decoding::StreamingDecoder<&'a [u8], ruzstd::decoding::FrameDecoder>>,
}

impl<'a> ZstdFrames<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { rest: bytes, frame: None }
    }

    /// Starts the next frame, if there is one: false at the end.
    fn next_frame(&mut self) -> io::Result<bool> {
        loop {
            if self.rest.is_empty() {
                return Ok(false);
            }
            let Some(magic) = self.rest.get(..4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])) else {
                return Err(io::Error::new(io::ErrorKind::InvalidData, "a frame cut short"));
            };
            if magic & 0xffff_fff0 == 0x184d_2a50 {
                let length = self.rest.get(4..8).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize).ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "a skippable frame cut short"))?;
                self.rest = length.checked_add(8).and_then(|end| self.rest.get(end..)).ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "a skippable frame cut short"))?;
                continue;
            }
            if magic != ZSTD_MAGIC {
                return Err(io::Error::new(io::ErrorKind::InvalidData, "data that is not a zstd frame"));
            }
            let source: &'a [u8] = std::mem::take(&mut self.rest);
            let frame = ruzstd::decoding::StreamingDecoder::new_with_max_window_size(source, ZSTD_WINDOW_MOST).map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err.to_string()))?;
            self.frame = Some(frame);
            return Ok(true);
        }
    }
}

impl Read for ZstdFrames<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        loop {
            if let Some(frame) = self.frame.as_mut() {
                let read = frame.read(buf)?;
                if read > 0 {
                    return Ok(read);
                }
                // This frame is done: what it did not read is the rest.
                let done = self.frame.take().expect("a frame is being read");
                self.rest = done.into_inner();
            }
            if !self.next_frame()? {
                return Ok(0);
            }
        }
    }
}

/// A tar's bytes, read as a stream (from memory, or decompressed from gzip,
/// xz or zstd as they are read), never past `most` bytes in all: a compressed stream
/// cannot inflate to more than the archive's limits allow, plus the
/// headers, padding and metadata a tar of that many entries needs.
struct TarStream<R> {
    inner: R,
    read: u64,
    most: u64,
    /// The compression the tar is read through, named in its errors
    /// (`bad gzip: ...`, `bad xz: ...`, `bad zstd: ...`); `None` for an
    /// uncompressed tar.
    decoder: Option<&'static str>,
}

impl<'a> TarStream<&'a [u8]> {
    fn plain(data: &'a [u8]) -> Self {
        Self { inner: data, read: 0, most: u64::MAX, decoder: None }
    }
}

impl<R: Read> TarStream<R> {
    /// A tar decompressed from `inner` as it is read (gzip, xz or zstd,
    /// named `decoder` in its errors), never past what `limits` allows.
    fn compressed(inner: R, limits: &ArchiveLimits, decoder: &'static str) -> Self {
        // Per entry: its header, its body's padding, and as many metadata
        // headers (each with its padding) as may come before it.
        let per_entry = (TAR_BLOCK as u64) * 2 * (1 + TAR_META_CHAIN as u64);
        let headers = (limits.max_entries as u64).saturating_add(2).saturating_mul(per_entry);
        let most = limits.max_total_bytes.saturating_add(TAR_META_TOTAL).saturating_add(TAR_TRAILER_MOST).saturating_add(headers);
        Self { inner, read: 0, most, decoder: Some(decoder) }
    }

    /// Reads what there is, up to `buf`'s length; 0 only at the end.
    fn read_some(&mut self, buf: &mut [u8]) -> Result<usize, InstallError> {
        let read = loop {
            match self.inner.read(buf) {
                Ok(read) => break read,
                Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                Err(err) => {
                    return Err(match self.decoder {
                        Some(name) => InstallError::Invalid(format!("bad {name}: {err}")),
                        None => err.into(),
                    })
                }
            }
        };
        self.read = self.read.saturating_add(read as u64);
        if self.read > self.most {
            return Err(InstallError::Invalid(format!("the archive unpacks to more than its limits: the tar in it runs past {} bytes", self.most)));
        }
        Ok(read)
    }

    /// Fills `buf` as far as the stream goes; less only at its end.
    fn fill(&mut self, buf: &mut [u8]) -> Result<usize, InstallError> {
        let mut got = 0;
        while got < buf.len() {
            match self.read_some(&mut buf[got..])? {
                0 => break,
                read => got += read,
            }
        }
        Ok(got)
    }

    /// The next `size` bytes (at most [`TAR_META_MOST`]).
    fn body(&mut self, size: u64) -> Result<Vec<u8>, InstallError> {
        let size = usize::try_from(size).map_err(|_| tar_error("an entry runs past the end"))?;
        let mut body = vec![0u8; size];
        if self.fill(&mut body)? < size {
            return Err(tar_error("an entry runs past the end"));
        }
        Ok(body)
    }

    /// Skips `size` bytes; the stream ending first is an error unless
    /// `end_ok` (a last entry's padding may be cut short).
    fn skip(&mut self, mut size: u64, end_ok: bool) -> Result<(), InstallError> {
        let mut buffer = [0u8; 8192];
        while size > 0 {
            let want = usize::try_from(size.min(buffer.len() as u64)).unwrap_or(buffer.len());
            match self.read_some(&mut buffer[..want])? {
                0 if end_ok => return Ok(()),
                0 => return Err(tar_error("an entry runs past the end")),
                read => size -= read as u64,
            }
        }
        Ok(())
    }

    /// At the tar's end-of-archive block: a compressed stream is read to
    /// its very end, so its trailer (gzip's CRC-32 and length, xz's index
    /// and check, zstd's last block) is checked,
    /// and what follows the tar may only be a bounded run of zero padding.
    fn finish(&mut self) -> Result<(), InstallError> {
        let Some(name) = self.decoder else { return Ok(()) };
        let mut buffer = [0u8; 8192];
        let mut seen: u64 = 0;
        loop {
            let read = self.read_some(&mut buffer)?;
            if read == 0 {
                return Ok(());
            }
            if buffer[..read].iter().any(|b| *b != 0) {
                return Err(InstallError::Invalid(format!("bad {name}: data after the tar's end")));
            }
            seen += read as u64;
            if seen > TAR_TRAILER_MOST {
                return Err(InstallError::Invalid(format!("bad {name}: over {TAR_TRAILER_MOST} bytes of padding after the tar's end")));
            }
        }
    }
}

/// One tar entry's body, as a [`SafeExtractor`] reads it: exactly `left`
/// bytes of the stream. What reading it failed with is kept, to be
/// reported as itself rather than as an I/O error.
struct TarBody<'s, R> {
    stream: &'s mut TarStream<R>,
    left: u64,
    failed: Option<InstallError>,
}

impl<R: Read> Read for TarBody<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.left == 0 || buf.is_empty() {
            return Ok(0);
        }
        let want = buf.len().min(usize::try_from(self.left).unwrap_or(usize::MAX));
        let failure = match self.stream.read_some(&mut buf[..want]) {
            Ok(0) => tar_error("an entry runs past the end"),
            Ok(read) => {
                self.left -= read as u64;
                return Ok(read);
            }
            Err(err) => err,
        };
        let text = failure.to_string();
        self.failed = Some(failure);
        Err(io::Error::other(text))
    }
}

/// Reads a tar from `stream` into `extractor`, entry by entry, never
/// holding more than one metadata header in memory.
fn read_tar<R: Read>(stream: &mut TarStream<R>, extractor: &mut SafeExtractor) -> Result<(), InstallError> {
    let mut pax = Pax::default();
    let mut long_name: Option<String> = None;
    let mut long_link: Option<String> = None;
    let mut chain = 0usize;
    let mut meta_total: u64 = 0;
    let mut header = [0u8; TAR_BLOCK];
    loop {
        match stream.fill(&mut header)? {
            0 => return Ok(()),
            TAR_BLOCK => {}
            _ => return Err(tar_error("a header cut short")),
        }
        if header.iter().all(|b| *b == 0) {
            return stream.finish();
        }
        let stored = tar_octal(&header[148..156])?;
        let unsigned: u64 = header.iter().enumerate().map(|(i, b)| if (148..156).contains(&i) { u64::from(b' ') } else { u64::from(*b) }).sum();
        let signed: i64 = header.iter().enumerate().map(|(i, b)| if (148..156).contains(&i) { i64::from(b' ') } else { i64::from(*b as i8) }).sum();
        if stored != unsigned && i64::try_from(stored).ok() != Some(signed) {
            return Err(tar_error("a header checksum does not match"));
        }
        let kind = header[156];
        let size = match pax.size {
            Some(size) if !matches!(kind, b'x' | b'g') => size,
            _ => tar_octal(&header[124..136])?,
        };
        let block = TAR_BLOCK as u64;
        let padding = (block - size % block) % block;
        if matches!(kind, b'x' | b'g' | b'L' | b'K') {
            chain += 1;
            if chain > TAR_META_CHAIN {
                return Err(tar_error(format!("more than {TAR_META_CHAIN} pax or long-name headers in a row")));
            }
            let what = match kind {
                b'x' | b'g' => "pax header",
                b'L' => "long name",
                _ => "long link",
            };
            if size > TAR_META_MOST {
                return Err(tar_error(format!("a {what} over {TAR_META_MOST} bytes")));
            }
            meta_total = meta_total.saturating_add(size);
            if meta_total > TAR_META_TOTAL {
                return Err(tar_error(format!("over {TAR_META_TOTAL} bytes of pax and long-name headers")));
            }
            let body = stream.body(size)?;
            stream.skip(padding, true)?;
            match kind {
                b'x' => pax = read_pax(&body)?,
                b'g' => {}
                b'L' => long_name = Some(tar_text(&body)?),
                _ => long_link = Some(tar_text(&body)?),
            }
            continue;
        }
        chain = 0;
        let name = match (pax.path.take(), long_name.take()) {
            (Some(name), _) | (None, Some(name)) => name,
            (None, None) => {
                let name = tar_text(&header[0..100])?;
                let prefix = if &header[257..263] == b"ustar\0" { tar_text(&header[345..500])? } else { String::new() };
                if prefix.is_empty() { name } else { format!("{prefix}/{name}") }
            }
        };
        let link = match (pax.linkpath.take(), long_link.take()) {
            (Some(link), _) | (None, Some(link)) => link,
            (None, None) => tar_text(&header[157..257])?,
        };
        pax = Pax::default();
        let mode = tar_octal(&header[100..108])?;
        let entry = match kind {
            b'0' | b'\0' | b'7' if name.ends_with('/') => ArchiveEntryKind::Dir,
            b'0' | b'\0' | b'7' => ArchiveEntryKind::File { executable: mode & 0o111 != 0 },
            b'5' => ArchiveEntryKind::Dir,
            b'2' => ArchiveEntryKind::Symlink(link),
            b'1' => ArchiveEntryKind::Hardlink(link),
            b'3' => ArchiveEntryKind::Special("character device"),
            b'4' => ArchiveEntryKind::Special("block device"),
            b'6' => ArchiveEntryKind::Special("FIFO"),
            other => return Err(tar_error(format!("{name}: entry type {:?} is not unpacked", other as char))),
        };
        if matches!(entry, ArchiveEntryKind::File { .. }) {
            // Refused on what it claims, before a byte is inflated.
            if size > extractor.room() {
                return Err(extractor.over_limits());
            }
            let mut body = TarBody { stream: &mut *stream, left: size, failed: None };
            let added = extractor.add(&name, entry, &mut body);
            added.map_err(|err| body.failed.take().unwrap_or(err))?;
        } else {
            // Whatever a folder or link claims to hold is read past, never
            // unpacked; a compressed stream still counts it.
            extractor.add(&name, entry, &mut io::empty())?;
            stream.skip(size, false)?;
        }
        stream.skip(padding, true)?;
    }
}

// ------------------------------------------------------------------ zip

/// The longest link target a zip entry may hold.
const ZIP_LINK_MOST: u64 = 4096;

const S_IFMT: u32 = 0o170_000;
const S_IFSOCK: u32 = 0o140_000;
const S_IFLNK: u32 = 0o120_000;
const S_IFREG: u32 = 0o100_000;
const S_IFBLK: u32 = 0o060_000;
const S_IFDIR: u32 = 0o040_000;
const S_IFCHR: u32 = 0o020_000;
const S_IFIFO: u32 = 0o010_000;
/// The MS-DOS folder attribute, in the low byte of a zip entry's external
/// attributes.
const DOS_DIRECTORY: u32 = 0x10;

fn zip_error(why: impl fmt::Display) -> InstallError {
    InstallError::Invalid(format!("bad zip: {why}"))
}

/// What a zip entry is, by its name and its external attributes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ZipKind {
    File { executable: bool },
    Dir,
    Link,
    Special(&'static str),
}

/// A zip entry's kind, by its Unix file type, its name's trailing `/` and
/// its MS-DOS folder attribute. The file type is read twice: from the mode
/// the zip reader gives, and from the upper half of the attributes itself,
/// which the reader leaves out of an entry that says MS-DOS made it. The
/// stricter reading wins: a special file by either is refused whatever its
/// name says, a link by either is a link (never a folder too), and what
/// anything calls a folder is one, so may hold no bytes. Only the reader's
/// mode makes a file executable.
fn zip_kind(name: &str, unix_mode: Option<u32>, attributes: u32) -> Result<ZipKind, InstallError> {
    let formats = [unix_mode.unwrap_or(0) & S_IFMT, (attributes >> 16) & S_IFMT];
    let special = formats.iter().find_map(|format| match *format {
        0 | S_IFREG | S_IFDIR | S_IFLNK => None,
        S_IFIFO => Some("FIFO"),
        S_IFCHR => Some("character device"),
        S_IFBLK => Some("block device"),
        S_IFSOCK => Some("socket"),
        _ => Some("file of an unknown type"),
    });
    if let Some(what) = special {
        return Ok(ZipKind::Special(what));
    }
    let folder_name = name.ends_with('/');
    let folder = folder_name || attributes & DOS_DIRECTORY != 0 || formats.contains(&S_IFDIR);
    if formats.contains(&S_IFLNK) {
        return match (folder_name, folder) {
            (true, _) => Err(zip_error(format!("{name} is a link named like a folder"))),
            (false, true) => Err(zip_error(format!("{name} is a link marked as a folder"))),
            (false, false) => Ok(ZipKind::Link),
        };
    }
    if folder {
        return Ok(ZipKind::Dir);
    }
    Ok(ZipKind::File { executable: unix_mode.is_some_and(|mode| mode & 0o111 != 0) })
}

/// The name bytes of the record at `start` in `archive` with this
/// signature, whose name length is at `len_at` and name at `name_at`.
fn record_name<'a>(archive: &'a [u8], start: u64, signature: &[u8; 4], len_at: usize, name_at: usize) -> Option<&'a [u8]> {
    let start = usize::try_from(start).ok()?;
    let fixed = archive.get(start..start.checked_add(name_at)?)?;
    if &fixed[..4] != signature {
        return None;
    }
    let len = usize::from(u16::from_le_bytes([fixed[len_at], fixed[len_at + 1]]));
    archive.get(start + name_at..start + name_at + len)
}

/// Whether an entry is named by its raw bytes alone, the same in its
/// central directory record (at `central_start`) and its local file header
/// (at `local_start`): `name` (what the zip reader names it, after any
/// Info-ZIP Unicode Path field) must be those very bytes. A zip whose names
/// differ by header, or that a Unicode Path field renames, reads as one
/// archive to one tool and another to the next.
fn check_raw_names(archive: &[u8], central_start: u64, local_start: u64, name: &[u8]) -> Result<(), InstallError> {
    let shown = || String::from_utf8_lossy(name).into_owned();
    let central = record_name(archive, central_start, b"PK\x01\x02", 28, 46).ok_or_else(|| zip_error(format!("{:?} has no central directory record where the zip says", shown())))?;
    let local = record_name(archive, local_start, b"PK\x03\x04", 26, 30).ok_or_else(|| zip_error(format!("{:?} has no local header where the central directory says", shown())))?;
    if central != name {
        return Err(zip_error(format!("{:?} is renamed {:?} by a Unicode Path field: entries are named by their raw UTF-8 bytes", String::from_utf8_lossy(central), shown())));
    }
    if local != central {
        return Err(zip_error(format!("{:?} is named differently in its local header", shown())));
    }
    Ok(())
}

/// One zip entry's inflated bytes, never more than it declares. What
/// reading it failed with (a bad CRC-32, a corrupt deflate stream) is kept,
/// to be reported as itself rather than as an I/O error.
struct ZipBody<'n, R> {
    inner: R,
    name: &'n str,
    size: u64,
    seen: u64,
    failed: Option<InstallError>,
}

impl<R: Read> Read for ZipBody<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let why = match self.inner.read(buf) {
            Ok(read) => {
                self.seen = self.seen.saturating_add(read as u64);
                if self.seen <= self.size {
                    return Ok(read);
                }
                format!("{} inflates past the {} bytes it declares", self.name, self.size)
            }
            Err(err) if err.kind() == io::ErrorKind::Interrupted => return Err(err),
            Err(err) => format!("{}: {err}", self.name),
        };
        let failure = zip_error(why);
        let text = failure.to_string();
        self.failed = Some(failure);
        Err(io::Error::other(text))
    }
}

/// Reads a zip into `extractor`. Every entry is checked before a byte is
/// unpacked: at most `max_entries`; no two with one name (as written or
/// once normalized, a file and a folder alike); every local header
/// consistent with its central directory record (name, Unicode Path field,
/// method, flags, CRC-32, sizes, time) with none overlapping and none
/// hidden in the gaps between them (zip's `validate_header_consistency`);
/// named by its raw UTF-8 bytes, never renamed by a Unicode Path field, and
/// staying inside the folder; stored or deflated and never encrypted; a
/// regular file, folder or link (FIFOs, devices and sockets refused); and
/// declared sizes within the limits. Then each is inflated through the
/// [`SafeExtractor`], counted as it really inflates (a size the headers
/// understate is caught on the bytes themselves) and read to its end, so
/// its CRC-32 is checked.
fn read_zip(archive: &[u8], extractor: &mut SafeExtractor) -> Result<(), InstallError> {
    let limits = extractor.limits;
    let mut zip = zip::ZipArchive::new(io::Cursor::new(archive)).map_err(zip_error)?;
    if zip.has_duplicate_names() {
        return Err(zip_error("two entries have the same name"));
    }
    if zip.len() > limits.max_entries {
        return Err(InstallError::Invalid(format!("the archive has more than {} entries", limits.max_entries)));
    }
    // Bounded by the two checks above: one pass over the entries, then the
    // gaps between them.
    zip.validate_header_consistency().map_err(zip_error)?;

    let mut seen: HashSet<PathBuf> = HashSet::new();
    let mut declared: u64 = 0;
    let mut plan: Vec<(String, ZipKind, u64)> = Vec::with_capacity(zip.len());
    for index in 0..zip.len() {
        let entry = zip.by_index_data(index).map_err(zip_error)?;
        let raw = entry.name_raw();
        let name = std::str::from_utf8(raw).map_err(|_| zip_error(format!("{:?} is not a UTF-8 name", String::from_utf8_lossy(raw))))?.to_string();
        check_raw_names(archive, entry.central_header_start(), entry.header_start(), raw)?;
        let relative = check_archive_entry_name(&name)?;
        if entry.encrypted() {
            return Err(zip_error(format!("{name} is encrypted")));
        }
        match entry.compression() {
            zip::CompressionMethod::Stored | zip::CompressionMethod::Deflated => {}
            other => return Err(zip_error(format!("{name} is compressed with {other:?}: only stored and deflated entries are read"))),
        }
        let kind = zip_kind(&name, entry.unix_mode(), entry.external_attributes())?;
        let size = entry.size();
        match kind {
            ZipKind::File { .. } => {
                declared = declared.saturating_add(size);
                if size > limits.max_entry_bytes || declared > limits.max_total_bytes {
                    return Err(extractor.over_limits());
                }
            }
            ZipKind::Link if size == 0 || size > ZIP_LINK_MOST => return Err(zip_error(format!("{name} is a link whose target is empty or over {ZIP_LINK_MOST} bytes"))),
            ZipKind::Dir if size != 0 => return Err(zip_error(format!("{name} is a folder that holds bytes"))),
            ZipKind::Special(what) => return Err(refuse_special(&name, what)),
            ZipKind::Link | ZipKind::Dir => {}
        }
        if !relative.as_os_str().is_empty() && !seen.insert(relative) {
            return Err(zip_error(format!("{name} is in the archive twice")));
        }
        plan.push((name, kind, size));
    }

    for (index, (name, kind, size)) in plan.iter().enumerate() {
        let file = zip.by_index(index).map_err(|err| zip_error(format!("{name}: {err}")))?;
        let mut body = ZipBody { inner: file, name, size: *size, seen: 0, failed: None };
        let entry = match *kind {
            ZipKind::File { executable } => {
                let added = extractor.add(name, ArchiveEntryKind::File { executable }, &mut body);
                added.map_err(|err| body.failed.take().unwrap_or(err))?;
                continue;
            }
            ZipKind::Dir => {
                let mut probe = [0u8; 1];
                match body.read(&mut probe) {
                    Ok(0) => {}
                    Ok(_) => return Err(zip_error(format!("{name} is a folder that holds bytes"))),
                    Err(err) => return Err(body.failed.take().unwrap_or(err.into())),
                }
                ArchiveEntryKind::Dir
            }
            ZipKind::Link => {
                let mut target = Vec::new();
                let read = (&mut body).take(ZIP_LINK_MOST + 1).read_to_end(&mut target);
                if let Err(err) = read {
                    return Err(body.failed.take().unwrap_or(err.into()));
                }
                if target.is_empty() || target.len() as u64 > ZIP_LINK_MOST || target.contains(&0) {
                    return Err(zip_error(format!("{name} is a link whose target is empty, over {ZIP_LINK_MOST} bytes or holds a NUL")));
                }
                let target = String::from_utf8(target).map_err(|_| zip_error(format!("{name} is a link whose target is not UTF-8")))?;
                ArchiveEntryKind::Symlink(target)
            }
            // Refused while planning: never reached.
            ZipKind::Special(what) => return Err(refuse_special(name, what)),
        };
        extractor.add(name, entry, &mut io::empty())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A `uv` install of `package` at 1.2.3, its scripts as said.
    fn uv_spec(package: &str, allow_scripts: bool) -> InstallSpec {
        InstallSpec {
            strategy: InstallStrategy::Uv,
            version: Some("1.2.3".into()),
            sha256: BTreeMap::new(),
            download_urls: BTreeMap::new(),
            package_spec: Some(package.into()),
            asset_pattern: None,
            asset_patterns: BTreeMap::new(),
            no_auto_update: true,
            allow_scripts,
            constraints: Vec::new(),
            with: Vec::new(),
            git_url: None,
            git_rev: None,
            max_download_bytes: None,
            max_unpacked_bytes: None,
            python: None,
        }
    }

    /// Every `uv tool install` puts its package on one pinned Python, 3.11
    /// or later (`--python 3.12`, right after `--no-cache`), whose
    /// `PYTHONSAFEPATH` keeps a run's working folder off `sys.path`; wheels
    /// only or not, bounded or not. An `install.python` older than 3.11 is
    /// refused. No other package manager is given it.
    #[test]
    fn a_uv_install_asks_for_python_3_11_or_later() {
        assert_eq!(UV_PYTHON_FLOOR_MINOR, 11);
        assert!(python_minor_ok(DEFAULT_UV_PYTHON), "{DEFAULT_UV_PYTHON}");
        for old in ["3.10", "3.9", "3.0", "2.7"] {
            assert!(!python_minor_ok(old), "{old}");
        }
        for ok in ["3.11", "3.12", "3.13", "3.14"] {
            assert!(python_minor_ok(ok), "{ok}");
        }
        let dir = Path::new("/opt/pill-test/integrations/tool/1.2.3");
        let argv_of = |spec: &InstallSpec| match build_package_install_argv(spec, PlatformTarget::LinuxX86_64, dir).unwrap() {
            InstallPlan::Command { argv, .. } => argv,
            other => panic!("a command, not {other:?}"),
        };
        assert_eq!(argv_of(&uv_spec("tool", false)), ["uv", "tool", "install", "--no-cache", "--python", "3.12", "--no-build", "tool==1.2.3"]);
        assert_eq!(argv_of(&uv_spec("azure-cli", true)), ["uv", "tool", "install", "--no-cache", "--python", "3.12", "azure-cli==1.2.3"]);
        let mut bounded = uv_spec("tool", false);
        bounded.constraints = vec!["mcp<2".into()];
        let argv = argv_of(&bounded);
        assert_eq!(&argv[..7], ["uv", "tool", "install", "--no-cache", "--python", "3.12", "--no-build"]);
        assert_eq!(argv.iter().filter(|word| *word == "--python").count(), 1, "{argv:?}");
        let mut npm = uv_spec("@scope/tool", false);
        npm.strategy = InstallStrategy::Npm;
        assert!(!argv_of(&npm).iter().any(|word| word == "--python" || word == "3.12"));
    }

    fn same(a: &str, b: &str) {
        assert_eq!(normalize_pep440(a), normalize_pep440(b), "{a} and {b} are one version");
    }

    fn differ(a: &str, b: &str) {
        assert_ne!(normalize_pep440(a), normalize_pep440(b), "{a} and {b} are two versions");
    }

    /// A3b-2 Review M3: versions compare as PEP 440 does, every spelling it
    /// allows of one version alike, and two versions never alike.
    #[test]
    fn an_epoch_of_zero_is_left_off_and_another_kept() {
        same("0!1.0", "1.0");
        same("0!1.0", "1");
        same("00!1.0", "1.0");
        differ("1!2.0", "2.0");
        same("1!2.0", "1!2");
        assert_eq!(normalize_pep440("1!2.0"), "1!2");
    }

    #[test]
    fn a_releases_trailing_zeros_are_left_off() {
        same("1.0", "1.0.0");
        same("1", "1.0.0");
        same("0", "0.0");
        same("2024.01.05", "2024.1.5");
        differ("1.0.1", "1.0");
        differ("1.0.1", "1");
        differ("1.10", "1.1");
        differ("0.6", "0.6.9");
        assert_eq!(normalize_pep440("1.0.0"), "1");
        assert_eq!(normalize_pep440("1.0.1"), "1.0.1");
    }

    #[test]
    fn an_implicit_post_release_is_a_post_release() {
        for spelling in ["1.0.post1", "1.0post1", "1.0.post-1", "1.0-post1", "1.0_r1", "1.0rev1", "1.0-r1", "1.0.post01", "1-1"] {
            same("1.0-1", spelling);
        }
        assert_eq!(normalize_pep440("1.0-1"), "1.post1");
        differ("1.0-1", "1.0");
        differ("1.0-1", "1.0.1");
        differ("1.0-1", "1.0.post2");
        // A post release with no number is post release 0.
        same("1.0.post", "1.0.post0");
        same("1.0-r", "1.0.post0");
        differ("1.0.post", "1.0");
    }

    #[test]
    fn pre_post_and_dev_spellings_are_made_one() {
        for (a, b) in [
            ("1.0alpha1", "1.0a1"),
            ("1.0-alpha-1", "1.0a1"),
            ("1.0.beta.2", "1.0b2"),
            ("1.0_b_2", "1.0b2"),
            ("1.0c1", "1.0rc1"),
            ("1.0pre1", "1.0rc1"),
            ("1.0preview1", "1.0rc1"),
            ("1.0-RC1", "1.0rc1"),
            ("1.0.0.RC1", "1.0rc1"),
            ("1.0a", "1.0a0"),
            ("1.0.a", "1.0a0"),
            ("1.0rc", "1.0rc0"),
            ("1.0.dev", "1.0.dev0"),
            ("1.0dev3", "1.0.dev3"),
            ("1.0.0_dev3", "1.0.dev3"),
            ("1.0-dev-3", "1.0.dev3"),
            ("1.0a1.post2.dev3", "1.0a1post2dev3"),
            ("1.0a1-2", "1.0a1.post2"),
            ("v1.0", "1.0"),
            ("V1.0", "1.0"),
            (" 1.0 ", "1.0"),
            ("1.0A1", "1.0a1"),
        ] {
            same(a, b);
        }
        assert_eq!(normalize_pep440("1.0.0-RC1"), "1rc1");
        assert_eq!(normalize_pep440("1.0a1.post2.dev3"), "1a1.post2.dev3");
        for (a, b) in [("1.0a1", "1.0b1"), ("1.0b1", "1.0rc1"), ("1.0rc1", "1.0rc2"), ("1.0", "1.0rc1"), ("1.0", "1.0.dev0"), ("1.0a1", "1.0a1.dev0"), ("1.0.post1", "1.0.dev1")] {
            differ(a, b);
        }
    }

    #[test]
    fn a_local_part_never_makes_two_public_versions_one() {
        same("1.0+Local-Build", "1.0+local.build");
        same("1.0+abc_01", "1.0.0+abc.1");
        differ("1.0+abc", "1.0");
        differ("1.0+abc", "1.0+abd");
        differ("1.0+abc", "1.0.1+abc");
        differ("1.0rc1+abc", "1.0+abc");
    }

    #[test]
    fn what_is_not_a_pep_440_version_is_never_another() {
        for wrong in ["", "v", "abc", "1.0.", ".1.0", "1..0", "!1.0", "x!1.0", "1.0!", "1.0+", "1.0+a..b", "1.0+a+b", "1.0-", "1.0a-", "1.0alphabet", "1.0rc1rc2", "1.0.post1.post2", "1.0 1", "1.0-1-1", "1.0ü"] {
            assert!(parse_pep440(wrong).is_none(), "{wrong:?} is not a version");
            for version in ["0", "1", "1.0", "1.0rc1", "1.0.post1"] {
                differ(wrong, version);
            }
        }
        differ("abc", "abd");
        // Never pinned, whatever uv says.
        assert!(check_uv_tool_list("tool v1.0\n- tool\n", "tool", "1.0.").is_err());
        assert!(check_uv_tool_list("tool v1.0.\n- tool\n", "tool", "1.0.").is_err());
    }

    /// #20735 M2: the profile folders' walk. Made `0700` (and made so where
    /// they were there), from a root whose own ancestors may be links
    /// (macOS's `/var`); never through a link at the root or below it, nor
    /// into a file, and never a `..` or a folder outside the root.
    #[cfg(unix)]
    #[test]
    fn profile_folders_are_walked_never_through_a_link() {
        use std::os::unix::fs::PermissionsExt;
        let mode = |path: &Path| fs::symlink_metadata(path).unwrap().permissions().mode() & 0o7777;
        let base = std::env::temp_dir().join(format!("pill-walk-{}", unguessable()));
        fs::create_dir_all(base.join("real")).unwrap();
        std::os::unix::fs::symlink(base.join("real"), base.join("alias")).unwrap();

        // A link above the root is the host's: followed. Every folder made `0700`.
        let root = base.join("alias/profiles");
        let deep = root.join("dev.example.x/work/config");
        fs::create_dir_all(root.join("dev.example.x")).unwrap();
        fs::set_permissions(root.join("dev.example.x"), fs::Permissions::from_mode(0o755)).unwrap();
        private_dirs_under_root(&root, &[&root, &root.join("dev.example.x"), &root.join("dev.example.x/work"), &deep]).unwrap();
        for dir in [base.join("real/profiles"), base.join("real/profiles/dev.example.x"), base.join("real/profiles/dev.example.x/work"), base.join("real/profiles/dev.example.x/work/config")] {
            assert!(dir.is_dir(), "{}", dir.display());
            assert_eq!(mode(&dir), 0o700, "{}", dir.display());
        }

        // The root itself a link: refused, nothing made or made private there.
        let target = base.join("target");
        fs::create_dir_all(&target).unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o755)).unwrap();
        let linked_root = base.join("linked-root");
        std::os::unix::fs::symlink(&target, &linked_root).unwrap();
        let err = private_dirs_under_root(&linked_root, &[&linked_root.join("dev.example.x")]).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidInput, "{err}");
        assert!(err.to_string().contains("is a link"), "{err}");
        assert_eq!(mode(&target), 0o755);
        assert_eq!(fs::read_dir(&target).unwrap().count(), 0);
        // #20735 P2-1: written with a trailing `/` or `/.` (the kernel
        // would follow a link at a path ending so): still the link, refused.
        for spelled in [format!("{}/", linked_root.display()), format!("{}/.", linked_root.display())] {
            let root = PathBuf::from(&spelled);
            let err = private_dirs_under_root(&root, &[&root, &root.join("dev.example.x")]).unwrap_err();
            assert_eq!(err.kind(), io::ErrorKind::InvalidInput, "{spelled}: {err}");
            assert!(err.to_string().contains("is a link"), "{spelled}: {err}");
            assert_eq!(mode(&target), 0o755, "{spelled}");
            assert_eq!(fs::read_dir(&target).unwrap().count(), 0, "{spelled}");
        }
        // No folder of its own (`/`), or a `..`: refused before anything is made.
        let err = private_dirs_under_root(Path::new("/"), &[Path::new("/pill-walk-never")]).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidInput, "{err}");
        assert!(!Path::new("/pill-walk-never").exists());
        let climbing = base.join("real/../climbed");
        let err = private_dirs_under_root(&climbing, &[&climbing]).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidInput, "{err}");
        assert!(!base.join("climbed").exists());
        // A real root written with a trailing `/`: walked as itself.
        let slashed = PathBuf::from(format!("{}/", base.join("real/slashed").display()));
        private_dirs_under_root(&slashed, &[&slashed, &slashed.join("a")]).unwrap();
        assert_eq!(mode(&base.join("real/slashed")), 0o700);
        assert_eq!(mode(&base.join("real/slashed/a")), 0o700);

        // A link below the root (as one swapped in after any check would be):
        // refused, its target's mode and contents untouched.
        let outside = base.join("outside");
        fs::create_dir_all(&outside).unwrap();
        fs::set_permissions(&outside, fs::Permissions::from_mode(0o755)).unwrap();
        let root = base.join("real/profiles");
        std::os::unix::fs::symlink(&outside, root.join("dev.example.y")).unwrap();
        let err = private_dirs_under_root(&root, &[&root.join("dev.example.y/work")]).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidInput, "{err}");
        assert!(err.to_string().contains("is a link"), "{err}");
        assert_eq!(mode(&outside), 0o755);
        assert_eq!(fs::read_dir(&outside).unwrap().count(), 0);

        // A file where a folder goes: refused, the file untouched.
        let file = root.join("dev.example.x/work/state");
        fs::write(&file, "kept").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o644)).unwrap();
        let err = private_dirs_under_root(&root, &[&file.join("inner")]).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidInput, "{err}");
        assert!(err.to_string().contains("is not a folder"), "{err}");
        assert_eq!(mode(&file), 0o644);
        assert_eq!(fs::read_to_string(&file).unwrap(), "kept");

        // Never outside the root, nor climbing out of it.
        assert!(private_dirs_under_root(&root, &[&base.join("elsewhere")]).is_err());
        assert!(private_dirs_under_root(&root, &[&root.join("dev.example.x/../../escape")]).is_err());
        assert!(!base.join("elsewhere").exists() && !base.join("real/escape").exists());
        let _ = fs::remove_dir_all(&base);
    }

    /// #22185 §1: a parent that can be searched but not read (`0311`, or
    /// `0111` with the root already there) still holds the profiles root:
    /// the parent is never opened for reading, nor made private, and a
    /// dangling link at the root is still refused. Root bypasses `EACCES`,
    /// so the boat.dev gate also runs this test as an unprivileged user.
    #[cfg(unix)]
    #[test]
    fn a_search_only_parent_still_holds_the_profiles_root() {
        use std::os::unix::fs::PermissionsExt;
        /// Gives the parent back its read bit, whatever the test did, so
        /// the temp folder is always removed.
        struct Restore(PathBuf);
        impl Drop for Restore {
            fn drop(&mut self) {
                let _ = fs::set_permissions(&self.0, fs::Permissions::from_mode(0o700));
                if let Some(base) = self.0.parent() {
                    let _ = fs::remove_dir_all(base);
                }
            }
        }
        let mode = |path: &Path| fs::symlink_metadata(path).unwrap().permissions().mode() & 0o7777;
        let unprivileged = unsafe { libc::geteuid() } != 0;
        for (parent_mode, made_before) in [(0o311, false), (0o111, true)] {
            let base = std::env::temp_dir().join(format!("pill-walk-x-{}", unguessable()));
            let parent = base.join("state");
            fs::create_dir_all(&parent).unwrap();
            let _restore = Restore(parent.clone());
            let root = parent.join("profiles");
            if made_before {
                fs::create_dir(&root).unwrap();
                fs::set_permissions(&root, fs::Permissions::from_mode(0o755)).unwrap();
            }
            fs::set_permissions(&parent, fs::Permissions::from_mode(parent_mode)).unwrap();
            if unprivileged {
                // The case this covers: the parent cannot be listed.
                assert!(fs::read_dir(&parent).is_err(), "{parent_mode:o}: the parent is readable");
            }
            let work = root.join("dev.example.x/work");
            private_dirs_under_root(&root, &[&root, &root.join("dev.example.x"), &work]).unwrap_or_else(|err| panic!("{parent_mode:o}: {err}"));
            for dir in [&root, &root.join("dev.example.x"), &work] {
                assert!(dir.is_dir(), "{parent_mode:o}: {}", dir.display());
                assert_eq!(mode(dir), 0o700, "{parent_mode:o}: {}", dir.display());
            }
            // The host's folder above the root keeps its mode.
            assert_eq!(mode(&parent), parent_mode, "{parent_mode:o}");
            // Again, now that it is all there: the same.
            private_dirs_under_root(&root, &[&work]).unwrap_or_else(|err| panic!("{parent_mode:o} again: {err}"));
        }

        // A dangling link at the root, under a search-only parent: refused,
        // nothing made at its target.
        let base = std::env::temp_dir().join(format!("pill-walk-x-{}", unguessable()));
        let parent = base.join("state");
        fs::create_dir_all(&parent).unwrap();
        let _restore = Restore(parent.clone());
        let nowhere = base.join("nowhere");
        std::os::unix::fs::symlink(&nowhere, parent.join("profiles")).unwrap();
        fs::set_permissions(&parent, fs::Permissions::from_mode(0o311)).unwrap();
        let root = parent.join("profiles");
        for spelled in [root.clone(), PathBuf::from(format!("{}/", root.display())), PathBuf::from(format!("{}/.", root.display()))] {
            let err = private_dirs_under_root(&spelled, &[&spelled.join("dev.example.x")]).unwrap_err();
            assert_eq!(err.kind(), io::ErrorKind::InvalidInput, "{}: {err}", spelled.display());
            assert!(err.to_string().contains("is a link"), "{}: {err}", spelled.display());
            assert!(!nowhere.exists(), "{}", spelled.display());
        }
        // A file at the root: refused as not a folder, left as it was.
        fs::set_permissions(&parent, fs::Permissions::from_mode(0o700)).unwrap();
        let file_root = parent.join("file-root");
        fs::write(&file_root, "kept").unwrap();
        fs::set_permissions(&parent, fs::Permissions::from_mode(0o311)).unwrap();
        let err = private_dirs_under_root(&file_root, &[&file_root.join("x")]).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidInput, "{err}");
        assert!(err.to_string().contains("is not a folder"), "{err}");
        assert_eq!(fs::read_to_string(&file_root).unwrap(), "kept");
    }

    #[test]
    fn uv_tool_list_compares_versions_as_pep_440_does() {
        assert!(check_uv_tool_list("tool v1.0.0\n- tool\n", "tool", "1.0").is_ok());
        assert!(check_uv_tool_list("tool v1.0.post1\n- tool\n", "tool", "1.0-1").is_ok());
        assert!(check_uv_tool_list("tool v2.0\n- tool\n", "tool", "0!2.0.0").is_ok());
        assert!(check_uv_tool_list("tool v2.0\n- tool\n", "tool", "1!2.0").is_err());
        assert!(check_uv_tool_list("tool v1.0.1\n- tool\n", "tool", "1.0").is_err());
        assert!(check_uv_tool_list("tool v1.0.post1\n- tool\n", "tool", "1.0").is_err());
    }
}
