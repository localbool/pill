//! Where an installed `@openai/codex-security` keeps what the driver runs:
//! its `codex-security` launcher (`CODEX_SECURITY_EXECUTABLE`, PATH, the
//! login shell's PATH, `~/.npm-global/bin`, `/opt/homebrew/bin`,
//! `/usr/local/bin`), the package it launches, the native Codex it bundles
//! (`@openai/codex-<platform>-<arch>/vendor/<target>/bin/codex` and its
//! `codex-path` tools), and its bundled security plugin (`_bundled_plugin/`:
//! `.codex-plugin/plugin.json`, skills, the `codex_security` stdio MCP
//! server). Each is found the way the package itself finds it
//! (`dist/codex-sdk-environment.js` `resolveBundledCodexExecutable`, 0.13.0).
//! Anything missing fails closed with how to install it.

use std::path::{Component, Path, PathBuf};

use serde_json::Value;

use crate::HarnessError;

/// The launcher's name on PATH.
pub const CLI: &str = "codex-security";
/// The npm package.
pub const PACKAGE: &str = "@openai/codex-security";
/// An explicit launcher, ahead of every search.
pub const EXECUTABLE_ENV: &str = "CODEX_SECURITY_EXECUTABLE";
/// How a person installs it.
pub const INSTALL: &str = "npm install -g @openai/codex-security";
/// The plugin's folder in the package.
pub const PLUGIN_DIR: &str = "_bundled_plugin";
/// The plugin's stdio MCP server, as Codex names it (its tools are
/// `mcp__codex_security__*`).
pub const MCP_SERVER: &str = "codex_security";
/// The plugin's own name for that server in its `.mcp.json`.
const PLUGIN_MCP_KEY: &str = "codex-security";
/// The plugin server's start-up bound, as the plugin asks for it.
pub const MCP_STARTUP_TIMEOUT_SEC: u64 = 120;
/// The plugin server's tool bound (a whole Standard scan's workbench call).
pub const MCP_TOOL_TIMEOUT_SEC: u64 = 349_200;

/// Everything an installed Codex Security runs from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Install {
    /// The `codex-security` launcher.
    pub cli: PathBuf,
    /// The package's own folder (`…/node_modules/@openai/codex-security`).
    pub package_root: PathBuf,
    /// The package's version, as its `package.json` says.
    pub version: Option<String>,
    /// The bundled native `codex` the app-server runs as.
    pub codex: PathBuf,
    /// That Codex's version, as its package says.
    pub codex_version: Option<semver::Version>,
    /// The bundled tools folder (`<target>/codex-path`), put on PATH first.
    pub codex_path: Option<PathBuf>,
    /// The bundled plugin (`_bundled_plugin/`).
    pub plugin: Plugin,
}

/// The bundled security plugin.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Plugin {
    pub root: PathBuf,
    pub version: Option<String>,
    /// Its folder of skills (`skills: "./skills/"`).
    pub skills: PathBuf,
    pub mcp: PluginMcp,
}

/// The plugin's stdio MCP server, resolved against the plugin's folder.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PluginMcp {
    pub command: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    /// Variables the server is handed from Codex's environment by name
    /// (`env_vars`), less every host API key ([`super::home::SCRUBBED`]).
    pub env_vars: Vec<String>,
    pub startup_timeout_sec: u64,
    pub tool_timeout_sec: u64,
}

/// What failed, worded for the member, with how to install.
fn missing(what: impl std::fmt::Display) -> HarnessError {
    HarnessError::NotInstalled(format!(
        "Codex Security: {what}. Install it with `{INSTALL}` (Node 22.13+ and Python 3.10+), \
         or set {EXECUTABLE_ENV} to its `codex-security` launcher"
    ))
}

/// The `codex-security` launcher: [`EXECUTABLE_ENV`], else PATH, the login
/// shell's PATH and the npm global bins.
pub fn resolve_cli() -> Result<PathBuf, HarnessError> {
    if let Some(p) = std::env::var_os(EXECUTABLE_ENV).filter(|p| !p.is_empty()) {
        return crate::executable::validate_native_override(&PathBuf::from(p)).map_err(|_| {
            missing(format_args!("{EXECUTABLE_ENV} names no launcher ({})", PathBuf::from(std::env::var_os(EXECUTABLE_ENV).unwrap_or_default()).display()))
        });
    }
    let mut extra = Vec::new();
    if let Some(home) = crate::executable::home_dir() {
        extra.push(home.join(".npm-global").join("bin").join(CLI));
    }
    extra.push(PathBuf::from("/opt/homebrew/bin").join(CLI));
    extra.push(PathBuf::from("/usr/local/bin").join(CLI));
    crate::executable::find_on_paths(CLI, extra).ok_or_else(|| {
        missing("the `codex-security` launcher is not installed (searched PATH, the login shell's PATH, ~/.npm-global/bin, /opt/homebrew/bin and /usr/local/bin)")
    })
}

/// The whole install this machine runs: [`resolve_cli`], then
/// [`resolve_from_cli`] for this platform.
pub fn resolve() -> Result<Install, HarnessError> {
    let cli = resolve_cli()?;
    resolve_from_cli(&cli, std::env::consts::OS, std::env::consts::ARCH)
}

/// The install `cli` launches, on `os`/`arch` (Rust's names: `linux`,
/// `macos`, `windows`; `x86_64`, `aarch64`).
pub fn resolve_from_cli(cli: &Path, os: &str, arch: &str) -> Result<Install, HarnessError> {
    let package_root = package_root(cli).ok_or_else(|| {
        missing(format_args!("{} is not the launcher of an installed {PACKAGE}", cli.display()))
    })?;
    let version = read_json(&package_root.join("package.json"))
        .and_then(|pkg| pkg.get("version").and_then(Value::as_str).map(str::to_owned));
    let (codex, codex_path) = bundled_codex(&package_root, os, arch)?;
    let codex_version = node_resolve(&package_root, "@openai/codex")
        .and_then(|codex| read_json(&codex.join("package.json")))
        .and_then(|pkg| semver::Version::parse(pkg.get("version")?.as_str()?).ok());
    let plugin = plugin(&package_root.join(PLUGIN_DIR), os)?;
    Ok(Install { cli: cli.to_owned(), package_root, version, codex, codex_version, codex_path, plugin })
}

/// The package a launcher belongs to: the one its real file is in (npm's
/// `bin/codex-security.mjs`, linked from the prefix's bin), else npm's
/// global layouts beside it (`<prefix>/node_modules/…` on Windows,
/// `<prefix>/lib/node_modules/…` elsewhere). A Pill node's managed
/// launcher (`pill-node install-harness`) is a small `sh` wrapper that
/// names its real file ([`crate::MANAGED_WRAPPER_TARGET`]): that file's
/// package is looked at too.
fn package_root(cli: &Path) -> Option<PathBuf> {
    let real = std::fs::canonicalize(cli).unwrap_or_else(|_| cli.to_owned());
    let mut candidates: Vec<PathBuf> = real.ancestors().skip(1).take(3).map(Path::to_path_buf).collect();
    if let Some(target) = crate::executable::managed_wrapper_target(&real).and_then(|target| std::fs::canonicalize(target).ok()) {
        candidates.extend(target.ancestors().skip(1).take(3).map(Path::to_path_buf));
    }
    if let Some(bin) = cli.parent() {
        candidates.push(bin.join("node_modules").join(PACKAGE));
        if let Some(prefix) = bin.parent() {
            candidates.push(prefix.join("lib").join("node_modules").join(PACKAGE));
            candidates.push(prefix.join("node_modules").join(PACKAGE));
        }
    }
    candidates.into_iter().find(|dir| {
        read_json(&dir.join("package.json")).is_some_and(|pkg| pkg.get("name").and_then(Value::as_str) == Some(PACKAGE))
    })
}

/// `name`'s folder as Node's resolver finds it from `from`: `node_modules`
/// in `from` and each folder above it (never inside a `node_modules`
/// folder's own `node_modules`).
fn node_resolve(from: &Path, name: &str) -> Option<PathBuf> {
    from.ancestors()
        .filter(|dir| dir.file_name().is_none_or(|n| n != "node_modules"))
        .map(|dir| dir.join("node_modules").join(name))
        .find(|dir| dir.join("package.json").is_file())
}

/// npm's platform and arch for Rust's (and the arch of Codex's legacy
/// vendor triple), where Codex ships one.
fn npm_platform(os: &str, arch: &str) -> Option<(&'static str, &'static str, &'static str)> {
    let platform = match os {
        "linux" | "android" => "linux",
        "macos" => "darwin",
        "windows" => "win32",
        _ => return None,
    };
    let (npm_arch, triple_arch) = match arch {
        "x86_64" => ("x64", "x86_64"),
        "aarch64" => ("arm64", "aarch64"),
        _ => return None,
    };
    Some((platform, npm_arch, triple_arch))
}

/// The bundled native Codex and its `codex-path` tools: the platform
/// package's `vendor/<target>/bin/codex`, else the legacy layout inside
/// `@openai/codex` itself (`vendor/<triple>/codex/codex`).
fn bundled_codex(package_root: &Path, os: &str, arch: &str) -> Result<(PathBuf, Option<PathBuf>), HarnessError> {
    let (platform, npm_arch, triple_arch) = npm_platform(os, arch)
        .ok_or_else(|| missing(format_args!("its bundled Codex does not run on {os}/{arch}")))?;
    let codex_pkg = node_resolve(package_root, "@openai/codex")
        .ok_or_else(|| missing("its bundled Codex (`@openai/codex`) is missing; reinstall it with optional dependencies"))?;
    let platform_pkg = format!("@openai/codex-{platform}-{npm_arch}");
    let binary = if platform == "win32" { "codex.exe" } else { "codex" };
    let found = if let Some(pkg) = node_resolve(&codex_pkg, &platform_pkg) {
        let vendor = pkg.join("vendor");
        let mut targets: Vec<PathBuf> = std::fs::read_dir(&vendor)
            .into_iter()
            .flatten()
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.is_dir())
            .collect();
        targets.sort();
        targets.into_iter().find_map(|target| {
            let command = target.join("bin").join(binary);
            command.is_file().then(|| {
                let tools = target.join("codex-path");
                (command, tools.is_dir().then_some(tools))
            })
        })
    } else {
        let os_triple = match platform {
            "darwin" => "apple-darwin",
            "win32" => "pc-windows-msvc",
            _ => "unknown-linux-musl",
        };
        let target = codex_pkg.join("vendor").join(format!("{triple_arch}-{os_triple}"));
        [target.join("bin").join(binary), target.join("codex").join(binary)]
            .into_iter()
            .find(|command| command.is_file())
            .map(|command| {
                let tools = target.join("codex-path");
                (command, tools.is_dir().then_some(tools))
            })
    };
    found.ok_or_else(|| missing(format_args!("{platform_pkg} holds no Codex executable; reinstall it with optional dependencies")))
}

/// `path` under `root`, read lexically: `None` where it is absolute or
/// climbs out (`..`).
fn inside(root: &Path, path: &str) -> Option<PathBuf> {
    let relative = Path::new(path);
    let mut out = root.to_path_buf();
    for part in relative.components() {
        match part {
            Component::CurDir => {}
            Component::Normal(name) => out.push(name),
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    Some(out)
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

/// The bundled plugin at `root`: its manifest (`.codex-plugin/plugin.json`),
/// skills folder and MCP server, every path kept inside the plugin. `os`: where it
/// is to run, which for a VM's is not this machine's.
pub fn plugin(root: &Path, os: &str) -> Result<Plugin, HarnessError> {
    let manifest = read_json(&root.join(".codex-plugin").join("plugin.json"))
        .ok_or_else(|| missing(format_args!("its bundled plugin ({}) has no readable .codex-plugin/plugin.json", root.display())))?;
    let named = |key: &str, default: &str| -> Result<PathBuf, HarnessError> {
        let given = manifest.get(key).and_then(Value::as_str).unwrap_or(default);
        inside(root, given).ok_or_else(|| missing(format_args!("its plugin's `{key}` ({given}) leaves the plugin's folder")))
    };
    let skills = named("skills", "./skills/")?;
    if !skills.is_dir() {
        return Err(missing(format_args!("its plugin's skills ({}) are missing", skills.display())));
    }
    let mcp_file = named("mcpServers", "./.mcp.json")?;
    let mcp = plugin_mcp(root, read_json(&mcp_file).as_ref(), os)?;
    Ok(Plugin {
        root: root.to_owned(),
        version: manifest.get("version").and_then(Value::as_str).map(str::to_owned),
        skills,
        mcp,
    })
}

/// The plugin's `codex-security` stdio server from its `.mcp.json`, else
/// the one every release ships (`./scripts/launch_codex_security_mcp
/// --stdio`, run in the plugin's folder).
fn plugin_mcp(root: &Path, file: Option<&Value>, os: &str) -> Result<PluginMcp, HarnessError> {
    let servers = file.and_then(|f| f.get("mcpServers")).and_then(Value::as_object);
    let entry = servers.and_then(|s| s.get(PLUGIN_MCP_KEY).or_else(|| s.values().next()));
    let text = |key: &str| entry.and_then(|e| e.get(key)).and_then(Value::as_str);
    let cwd = inside(root, text("cwd").unwrap_or("."))
        .ok_or_else(|| missing("its plugin's MCP server runs outside the plugin's folder"))?;
    let launcher = if os == "windows" { "./scripts/launch_codex_security_mcp.cmd" } else { "./scripts/launch_codex_security_mcp" };
    let command = inside(&cwd, text("command").unwrap_or(launcher))
        .ok_or_else(|| missing("its plugin's MCP server command leaves the plugin's folder"))?;
    if !command.is_file() {
        return Err(missing(format_args!("its plugin's MCP server ({}) is missing", command.display())));
    }
    let args = entry
        .and_then(|e| e.get("args"))
        .and_then(Value::as_array)
        .map(|args| args.iter().filter_map(Value::as_str).map(str::to_owned).collect())
        .unwrap_or_else(|| vec!["--stdio".to_owned()]);
    let env_vars = entry
        .and_then(|e| e.get("env_vars"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|name| !super::home::scrubbed(name))
        .map(str::to_owned)
        .collect();
    let number = |key: &str, default: u64| entry.and_then(|e| e.get(key)).and_then(Value::as_u64).filter(|n| *n > 0).unwrap_or(default);
    Ok(PluginMcp {
        command,
        args,
        cwd,
        env_vars,
        startup_timeout_sec: number("startup_timeout_sec", MCP_STARTUP_TIMEOUT_SEC),
        tool_timeout_sec: number("tool_timeout_sec", MCP_TOOL_TIMEOUT_SEC),
    })
}

/// The plugin's skills, read off their `SKILL.md` front matter (`name`,
/// `description`), sorted by name: listed beside the app-server's own.
pub fn plugin_skills(plugin: &Plugin) -> Vec<zeron_proto::invocation::Skill> {
    let mut skills: Vec<_> = std::fs::read_dir(&plugin.skills)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let file = entry.path().join("SKILL.md");
            let text = std::fs::read_to_string(&file).ok()?;
            let (name, description) = front_matter(&text)?;
            let path = file.to_string_lossy().into_owned();
            let ok = zeron_proto::invocation::valid_invocation_name(&name) && zeron_proto::invocation::valid_skill_path(&path);
            ok.then_some(zeron_proto::invocation::Skill { name, path, description, enabled: true, command: None })
        })
        .collect();
    skills.sort_by(|a, b| a.name.cmp(&b.name));
    skills
}

/// A `SKILL.md`'s `name` and `description` from its leading `---` block.
fn front_matter(text: &str) -> Option<(String, String)> {
    let mut lines = text.lines();
    if lines.next()?.trim() != "---" {
        return None;
    }
    let (mut name, mut description) = (None, String::new());
    for line in lines {
        if line.trim() == "---" {
            break;
        }
        let Some((key, value)) = line.split_once(':') else { continue };
        let value = value.trim().trim_matches('"').trim_matches('\'').to_owned();
        match key.trim() {
            "name" => name = Some(value),
            "description" => description = value,
            _ => {}
        }
    }
    Some((name.filter(|n| !n.is_empty())?, description))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A global npm install of the package as 0.13.0 lays it out: the
    /// prefix's `bin/codex-security` linked into the package, `@openai/codex`
    /// nested in it, the platform package beside that, and the plugin.
    pub(crate) fn fake_install(prefix: &Path, platform_pkg: &str, target: &str) -> PathBuf {
        let root = prefix.join("lib/node_modules/@openai/codex-security");
        let write = |path: PathBuf, body: &str| {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, body).unwrap();
            path
        };
        write(root.join("package.json"), r#"{"name":"@openai/codex-security","version":"0.13.0"}"#);
        let launcher = write(root.join("bin/codex-security.mjs"), "#!/usr/bin/env node\n");
        write(root.join("node_modules/@openai/codex/package.json"), r#"{"name":"@openai/codex","version":"0.175.0"}"#);
        let vendor = root.join("node_modules/@openai").join(platform_pkg);
        write(vendor.join("package.json"), "{}");
        write(vendor.join("vendor").join(target).join("bin/codex"), "#!/bin/sh\n");
        std::fs::create_dir_all(vendor.join("vendor").join(target).join("codex-path")).unwrap();
        let plugin = root.join(PLUGIN_DIR);
        write(plugin.join(".codex-plugin/plugin.json"), r#"{"name":"codex-security","version":"0.1.95","skills":"./skills/","mcpServers":"./.mcp.json"}"#);
        write(
            plugin.join(".mcp.json"),
            r#"{"mcpServers":{"codex-security":{"command":"./scripts/launch_codex_security_mcp","args":["--stdio"],"cwd":".","env_vars":["CODEX_HOME","OPENAI_API_KEY","CODEX_API_KEY","PYTHON","CODEX_SECURITY_STATE_DIR","GOOGLE_API_KEY"],"startup_timeout_sec":120,"tool_timeout_sec":349200}}}"#,
        );
        write(plugin.join("scripts/launch_codex_security_mcp"), "#!/bin/sh\n");
        write(plugin.join("scripts/launch_codex_security_mcp.cmd"), "@echo off\n");
        write(plugin.join("skills/security-scan/SKILL.md"), "---\nname: security-scan\ndescription: \"Find vulnerabilities in a repository.\"\n---\n\n# Security Scan\n");
        write(plugin.join("skills/threat-model/SKILL.md"), "---\nname: threat-model\ndescription: Build a threat model.\n---\n");
        write(plugin.join("skills/not-a-skill/README.md"), "nothing");
        std::fs::create_dir_all(prefix.join("bin")).unwrap();
        let cli = prefix.join("bin").join(CLI);
        #[cfg(unix)]
        std::os::unix::fs::symlink(&launcher, &cli).unwrap();
        #[cfg(not(unix))]
        std::fs::copy(&launcher, &cli).unwrap();
        cli
    }

    #[test]
    fn resolves_the_launcher_its_bundled_codex_and_its_plugin() {
        let dir = tempfile::tempdir().unwrap();
        let cli = fake_install(dir.path(), "codex-linux-x64", "x86_64-unknown-linux-musl");
        let install = resolve_from_cli(&cli, "linux", "x86_64").unwrap();
        let root = dir.path().join("lib/node_modules/@openai/codex-security");
        assert_eq!(std::fs::canonicalize(&install.package_root).unwrap(), std::fs::canonicalize(&root).unwrap());
        assert_eq!(install.version.as_deref(), Some("0.13.0"));
        assert_eq!(install.codex_version, Some(semver::Version::new(0, 175, 0)));
        assert!(install.codex.ends_with("codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex"), "{:?}", install.codex);
        assert!(install.codex_path.as_ref().is_some_and(|p| p.ends_with("x86_64-unknown-linux-musl/codex-path")));
        assert_eq!(install.plugin.version.as_deref(), Some("0.1.95"));
        assert!(install.plugin.skills.ends_with("_bundled_plugin/skills"));
        let mcp = &install.plugin.mcp;
        assert!(mcp.command.ends_with("_bundled_plugin/scripts/launch_codex_security_mcp"));
        assert_eq!(mcp.args, ["--stdio"]);
        assert_eq!((mcp.startup_timeout_sec, mcp.tool_timeout_sec), (120, 349_200));
        assert_eq!(mcp.env_vars, ["CODEX_HOME", "PYTHON", "CODEX_SECURITY_STATE_DIR"], "no host API key is ever passed through");
        let skills: Vec<_> = plugin_skills(&install.plugin).into_iter().map(|s| (s.name, s.description)).collect();
        assert_eq!(skills, [("security-scan".into(), "Find vulnerabilities in a repository.".into()), ("threat-model".into(), "Build a threat model.".into())]);
    }

    /// A Pill node's managed install (`pill-node install-harness`): its
    /// command a `sh` wrapper naming `<version>/pkg/node_modules/.bin/…`,
    /// whose `pkg` may itself be a link into a read-only image.
    #[cfg(unix)]
    #[test]
    fn a_pill_managed_wrapper_resolves_through_its_target() {
        let dir = tempfile::tempdir().unwrap();
        let image = dir.path().join("image");
        fake_install(&image, "codex-linux-x64", "x86_64-unknown-linux-musl");
        // npm's `.bin` link inside the prefix's node_modules.
        let dot_bin = image.join("lib/node_modules/.bin");
        std::fs::create_dir_all(&dot_bin).unwrap();
        std::os::unix::fs::symlink("../@openai/codex-security/bin/codex-security.mjs", dot_bin.join(CLI)).unwrap();
        // The node's own folder: `pkg` linked into the image, as linking does.
        let version = dir.path().join("node/codex-security/0.14.1");
        std::fs::create_dir_all(&version).unwrap();
        std::os::unix::fs::symlink(image.join("lib"), version.join("pkg")).unwrap();
        let target = version.join("pkg/node_modules/.bin").join(CLI);
        let wrapper = dir.path().join("node/bin").join(CLI);
        std::fs::create_dir_all(wrapper.parent().unwrap()).unwrap();
        std::fs::write(&wrapper, format!("#!/bin/sh\n# pill-harness: codex-security 0.14.1 sha512-x\n# pill-harness-target: {}\nexec '{}' \"$@\"\n", target.display(), target.display())).unwrap();
        let install = resolve_from_cli(&wrapper, "linux", "x86_64").unwrap();
        let root = image.join("lib/node_modules/@openai/codex-security");
        assert_eq!(std::fs::canonicalize(&install.package_root).unwrap(), std::fs::canonicalize(&root).unwrap());
        assert_eq!(install.cli, wrapper, "the wrapper is what runs");
        // Any other small shell script is not followed.
        let other = dir.path().join("other");
        std::fs::write(&other, format!("#!/bin/sh\nexec '{}'\n", target.display())).unwrap();
        assert!(resolve_from_cli(&other, "linux", "x86_64").is_err());
    }

    #[test]
    fn a_hoisted_platform_package_and_darwin_arm64_resolve_too() {
        let dir = tempfile::tempdir().unwrap();
        let cli = fake_install(dir.path(), "codex-darwin-arm64", "aarch64-apple-darwin");
        // npm hoists the platform package beside the package itself.
        let nested = dir.path().join("lib/node_modules/@openai/codex-security/node_modules/@openai/codex-darwin-arm64");
        let hoisted = dir.path().join("lib/node_modules/@openai/codex-darwin-arm64");
        std::fs::rename(&nested, &hoisted).unwrap();
        let install = resolve_from_cli(&cli, "macos", "aarch64").unwrap();
        assert!(install.codex.starts_with(&hoisted), "{:?}", install.codex);
    }

    #[test]
    fn fails_closed_with_how_to_install() {
        let dir = tempfile::tempdir().unwrap();
        let cli = fake_install(dir.path(), "codex-linux-x64", "x86_64-unknown-linux-musl");
        let says = |err: HarnessError| {
            let text = err.to_string();
            assert!(matches!(err, HarnessError::NotInstalled(_)), "{text}");
            assert!(text.contains(INSTALL), "{text}");
            text
        };
        // Another platform's binary alone, an unsupported arch.
        assert!(says(resolve_from_cli(&cli, "windows", "x86_64").unwrap_err()).contains("codex-win32-x64"));
        assert!(says(resolve_from_cli(&cli, "linux", "riscv64").unwrap_err()).contains("riscv64"));
        // A launcher of something else.
        let stray = dir.path().join("stray");
        std::fs::write(&stray, "").unwrap();
        assert!(says(resolve_from_cli(&stray, "linux", "x86_64").unwrap_err()).contains("not the launcher"));
        // No plugin manifest, then skills that climb out of it.
        let plugin = dir.path().join("lib/node_modules/@openai/codex-security").join(PLUGIN_DIR);
        let manifest = plugin.join(".codex-plugin/plugin.json");
        let kept = std::fs::read_to_string(&manifest).unwrap();
        std::fs::remove_file(&manifest).unwrap();
        assert!(says(resolve_from_cli(&cli, "linux", "x86_64").unwrap_err()).contains("plugin.json"));
        std::fs::write(&manifest, kept.replace("./skills/", "../../../etc")).unwrap();
        assert!(says(resolve_from_cli(&cli, "linux", "x86_64").unwrap_err()).contains("leaves the plugin"));
        // No MCP launcher.
        std::fs::write(&manifest, kept).unwrap();
        std::fs::remove_file(plugin.join("scripts/launch_codex_security_mcp")).unwrap();
        assert!(says(resolve_from_cli(&cli, "linux", "x86_64").unwrap_err()).contains("MCP server"));
    }

    /// A plugin that names no command of its own is started by the one for where it
    /// runs, whatever this machine is.
    #[test]
    fn a_plugin_is_started_by_the_launcher_of_the_system_it_runs_on() {
        let dir = tempfile::tempdir().unwrap();
        let cli = fake_install(dir.path(), "codex-linux-x64", "x86_64-unknown-linux-musl");
        let root = dir.path().join("lib/node_modules/@openai/codex-security").join(PLUGIN_DIR);
        std::fs::remove_file(root.join(".mcp.json")).unwrap();
        assert!(resolve_from_cli(&cli, "linux", "x86_64").unwrap().plugin.mcp.command.ends_with("launch_codex_security_mcp"));
        assert!(plugin(&root, "windows").unwrap().mcp.command.ends_with("launch_codex_security_mcp.cmd"));
        // Without its own, never the other system's.
        std::fs::remove_file(root.join("scripts/launch_codex_security_mcp.cmd")).unwrap();
        assert!(plugin(&root, "windows").is_err(), "there is none for Windows");
        assert!(plugin(&root, "linux").unwrap().mcp.command.ends_with("launch_codex_security_mcp"));
    }

    #[test]
    fn front_matter_reads_name_and_description_alone() {
        assert_eq!(front_matter("---\nname: a\ndescription: 'b: c'\n---\nbody"), Some(("a".into(), "b: c".into())));
        assert_eq!(front_matter("no front matter"), None);
        assert_eq!(front_matter("---\ndescription: x\n---"), None);
    }
}
