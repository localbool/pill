//! `pill`: this machine's hub at a terminal, and what a person or an agent
//! writing a plugin runs.
//!
//! ```text
//! pill                              the dashboard, or setup where there is no
//!                                   hub yet; without a terminal, the usage
//! pill setup | pair | join | status | service   (`crates/tui`; not on Windows)
//! pill plugin test <path> [--setting name=value]... [--secret name=value]...
//!                         [--allow host]... [--built-in] [--json]
//! pill plugin check <path>         the manifest alone
//! pill usage [--range 30d] [--tz <IANA>] [--group-by model] [--json]
//! pill usage rebuild
//! pill board <verb> ...             the agent board: `pill-hub board`, run as it is
//! pill --version                    `pill <version>`, what install.sh checks
//! ```
//!
//! `usage` is the hub's (`pill-hub usage`): it is handed to the `pill-hub`
//! beside this program, or else the one on the path.
//!
//! `test` runs the package against a stand-in hub and checks every
//! capability it declares (see `docs/plugins/channel.md`). The exit status
//! says whether every check passed.

use std::path::PathBuf;
use std::process::ExitCode;

use pill_plugin::conformance::{self, Options};
use pill_plugin::manifest::Package;
use serde_json::{json, Value};

const USAGE: &str = "usage: pill [setup|pair|join|status|service] [--help]\n       pill plugin test <path> [--setting name=value]... [--secret name=value]... [--allow host]... [--built-in] [--json]\n       pill plugin check <path>\n       pill usage [--range 24h|7d|30d|90d|all] [--tz <IANA>] [--group-by model|provider|harness|role|project|thread|outcome] [--json]\n       pill usage rebuild\n       pill board <verb> ...\n       pill --version";

fn pair(text: &str) -> Result<(String, String), String> {
    text.split_once('=').map(|(name, value)| (name.to_owned(), value.to_owned())).ok_or_else(|| format!("{text:?} is not name=value"))
}

/// `pill board ...` is `pill-hub board ...`: the hub's program beside this
/// one, or on the PATH.
fn board(args: &[String]) -> ExitCode {
    let beside = std::env::current_exe().ok().and_then(|exe| exe.parent().map(|dir| dir.join("pill-hub"))).filter(|path| path.exists());
    let program = beside.unwrap_or_else(|| PathBuf::from("pill-hub"));
    match std::process::Command::new(&program).args(args).status() {
        Ok(status) => ExitCode::from(status.code().unwrap_or(1).clamp(0, 255) as u8),
        Err(why) => {
            eprintln!("pill board: {} could not be run: {why}", program.display());
            ExitCode::from(2)
        }
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    // Before a runtime starts its threads: the screens have their own.
    #[cfg(unix)]
    if pill_tui::takes(&args) {
        return pill_tui::run(&args, env!("PILL_STAMPED_VERSION"));
    }
    commands(args)
}

#[tokio::main]
async fn commands(args: Vec<String>) -> ExitCode {
    if matches!(args.first().map(String::as_str), Some("--version" | "-V")) {
        println!("{}", version_line());
        return ExitCode::SUCCESS;
    }
    if args.first().map(String::as_str) == Some("usage") {
        return hub_usage(&args);
    }
    if args.first().map(String::as_str) == Some("board") {
        return board(&args);
    }
    match run(&args).await {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::from(1),
        Err(why) => {
            eprintln!("{why}\n{USAGE}");
            ExitCode::from(2)
        }
    }
}

async fn run(args: &[String]) -> Result<bool, String> {
    let (Some("plugin"), Some(what)) = (args.first().map(String::as_str), args.get(1).map(String::as_str)) else {
        // With a terminal, `pill` alone never comes here (`pill_tui::takes`).
        // Windows has no screens for it to say so of.
        let alone = cfg!(unix) && args.is_empty();
        return Err(if alone { "No terminal here. Try pill status" } else { "nothing to do" }.into());
    };
    let mut path = None;
    let mut options = Options::default();
    let mut as_json = false;
    let mut rest = args[2..].iter();
    while let Some(word) = rest.next() {
        match word.as_str() {
            "--setting" => {
                let (name, value) = pair(rest.next().ok_or("--setting needs name=value")?)?;
                let value = serde_json::from_str::<Value>(&value).unwrap_or(Value::String(value));
                options.settings.insert(name, value);
            }
            "--secret" => {
                let (name, value) = pair(rest.next().ok_or("--secret needs name=value")?)?;
                options.secrets.insert(name, value);
            }
            "--allow" => options.allow.push(rest.next().ok_or("--allow needs a host")?.clone()),
            "--built-in" => options.built_in = true,
            "--json" => as_json = true,
            other if path.is_none() && !other.starts_with("--") => path = Some(PathBuf::from(other)),
            other => return Err(format!("{other:?} is not an option")),
        }
    }
    let path = path.ok_or("no package path")?;
    match what {
        "check" => {
            let package = Package::open(&path)?;
            let wrong = package.manifest.check(Some(&path));
            if as_json {
                println!("{}", json!({ "plugin": package.manifest.id, "ok": wrong.is_empty(), "wrong": wrong }));
            } else if wrong.is_empty() {
                println!("{} {}: sound", package.manifest.id, package.manifest.version);
                for line in conformance::permissions_text(&package.manifest.permissions) {
                    println!("  asks to {line}");
                }
            } else {
                for line in &wrong {
                    println!("  {line}");
                }
            }
            Ok(wrong.is_empty())
        }
        "test" => {
            let report = conformance::run(&path, options).await;
            if as_json {
                let checks: Vec<Value> = report.checks.iter().map(|check| json!({ "name": check.name, "ok": check.ok, "detail": check.detail })).collect();
                println!("{}", json!({ "plugin": report.plugin, "passed": report.passed(), "checks": checks }));
            } else {
                print!("{}", report.text());
            }
            Ok(report.passed())
        }
        other => Err(format!("`plugin {other}` is not something pill does")),
    }
}

/// What `pill --version` says: `pill <version>`, nothing after it. The
/// install scripts and the updates compare it with a manifest's version.
/// The version is the one `PILL_BUILD_VERSION` stamped the build with (a
/// Redpill build's `0.1.1-redpill.1`), else the crate's own.
fn version_line() -> String {
    format!("pill {}", env!("PILL_STAMPED_VERSION"))
}

/// `pill usage …` is `pill-hub usage …`.
fn hub_usage(args: &[String]) -> ExitCode {
    let beside = std::env::current_exe().ok().and_then(|exe| exe.parent().map(|dir| dir.join("pill-hub"))).filter(|hub| hub.exists());
    let program = beside.unwrap_or_else(|| PathBuf::from("pill-hub"));
    match std::process::Command::new(&program).args(args).status() {
        Ok(status) => ExitCode::from(status.code().unwrap_or(1).clamp(0, 255) as u8),
        Err(err) => {
            eprintln!("pill usage: {}: {err}", program.display());
            ExitCode::from(2)
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_version_line_is_pill_and_the_crate_version_alone() {
        assert_eq!(super::version_line(), format!("pill {}", env!("PILL_STAMPED_VERSION")));
        if env!("PILL_BUILD_VERSION_SET").is_empty() {
            assert_eq!(super::version_line(), format!("pill {}", env!("CARGO_PKG_VERSION")), "unstamped, the crate's own version");
        }
        assert!(!super::version_line().contains('('), "no commit or build suffix");
        assert!(!super::version_line().contains('+'), "no build metadata");
    }
}
