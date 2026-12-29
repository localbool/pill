//! Codex Security's own home, state and scan output, each strictly outside
//! the scanned repository and any Git worktree enclosing it (upstream's
//! hard requirement): `CODEX_HOME` (the node's `<PILL_NODE_DATA>/homes/
//! codex-security`, `0700`), `CODEX_SECURITY_STATE_DIR` (`{home}/state`,
//! the workbench's SQLite), and a run's output
//! (`<PILL_NODE_DATA>/threads/<thread>/codex-security-out/<run>`). Every run
//! is also kept from every host API key and from telemetry.

use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};

/// Codex's home variable.
pub const HOME_ENV: &str = "CODEX_HOME";
/// The workbench's state folder.
pub const STATE_ENV: &str = "CODEX_SECURITY_STATE_DIR";
/// The node's folder, when a Pill node runs the driver.
pub const NODE_DATA_ENV: &str = "PILL_NODE_DATA";
/// The thread a run is for, as the node stamps it on every run.
pub const THREAD_ENV: &str = "PILL_THREAD";
/// The harness's folder under the node's `homes/`.
pub const HOME_NAME: &str = "codex-security";
/// The per-thread folder of scan output.
pub const OUTPUT_NAME: &str = "codex-security-out";

/// Host API keys, and the host's OpenAI endpoint, organisation and project
/// overrides, a Codex Security run never sees: its key comes through
/// `PILL_MODEL_KEY` (the gateway) or its home's sign-in alone, and no host
/// variable can point a ChatGPT-mode run's traffic anywhere else. The
/// same set as the hub's own scrub list.
pub const SCRUBBED: [&str; 10] = [
    "OPENAI_API_KEY",
    "OPENAI_BASE_URL",
    "OPENAI_API_BASE",
    "OPENAI_ORG_ID",
    "OPENAI_PROJECT_ID",
    "CODEX_API_KEY",
    "ANTHROPIC_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "GOOGLE_APPLICATION_CREDENTIALS",
];

/// Whether `name` is one of [`SCRUBBED`] (any case: Windows' variables).
pub fn scrubbed(name: &str) -> bool {
    SCRUBBED.iter().any(|key| key.eq_ignore_ascii_case(name))
}

/// The telemetry kill-switch every run carries in its environment.
pub const TELEMETRY_OFF_ENV: [(&str, &str); 5] = [
    ("OTEL_SDK_DISABLED", "1"),
    ("DO_NOT_TRACK", "1"),
    ("CODEX_SECURITY_TELEMETRY", "0"),
    ("CODEX_SECURITY_NO_UPDATE_NOTICE", "1"),
    ("NO_UPDATE_NOTIFIER", "1"),
];

/// The telemetry tables every home's `config.toml` holds.
pub const TELEMETRY_OFF_TOML: [(&str, &str); 2] = [
    ("analytics", "[analytics]\nenabled = false\n"),
    ("otel", "[otel]\nexporter = \"none\"\nlog_user_prompt = false\n"),
];

/// The same switches as `thread/start` config overrides.
pub fn telemetry_off_overrides() -> [(String, serde_json::Value); 3] {
    [
        ("analytics.enabled".into(), false.into()),
        ("otel.exporter".into(), "none".into()),
        ("otel.log_user_prompt".into(), false.into()),
    ]
}

/// Where one run keeps its home, state and output.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Homes {
    pub home: PathBuf,
    pub state: PathBuf,
    /// The folder each run's output goes in, one folder a run.
    pub output_root: PathBuf,
}

/// The home a run uses: the host's (`CODEX_HOME` in the run's env, the
/// node's manifest home), else the node's `homes/codex-security`, else
/// `~/.zeron/homes/codex-security`. Never `~/.codex`: Codex's own sign-in
/// and refresh token are never shared with it.
pub fn home(env: &BTreeMap<String, String>, node_data: Option<&Path>, user_home: Option<&Path>) -> Option<PathBuf> {
    if let Some(given) = env.get(HOME_ENV).map(PathBuf::from).filter(|p| p.is_absolute()) {
        return Some(given);
    }
    if let Some(data) = node_data.filter(|p| p.is_absolute()) {
        return Some(data.join("homes").join(HOME_NAME));
    }
    user_home.map(|home| home.join(".zeron").join("homes").join(HOME_NAME))
}

/// A thread id fit for a folder name.
fn folder_name(id: &str) -> Option<&str> {
    let id = id.trim();
    (!id.is_empty() && id != "." && id != ".." && !id.contains(['/', '\\', '\0']) && !id.chars().any(char::is_control)).then_some(id)
}

/// Where a run's scan output goes: the node's thread's
/// `codex-security-out`, else the home's `out` (per thread where one is
/// named).
pub fn output_root(env: &BTreeMap<String, String>, node_data: Option<&Path>, home: &Path) -> PathBuf {
    let thread = env.get(THREAD_ENV).and_then(|t| folder_name(t));
    match (node_data.filter(|p| p.is_absolute()), thread) {
        (Some(data), Some(thread)) => data.join("threads").join(thread).join(OUTPUT_NAME),
        (None, Some(thread)) => home.join("out").join(thread),
        _ => home.join("out"),
    }
}

/// `path` as the file system resolves it, part by part: each existing
/// prefix through its links before a `..` after it is read, so
/// `<elsewhere>/link/../x` (`link -> repo/sub`) is `repo/x`, never
/// `<elsewhere>/x`. A part not made yet is kept as given.
fn resolved(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => {
                out.push(other);
                if let Ok(real) = std::fs::canonicalize(&out) {
                    out = real;
                }
            }
        }
    }
    out
}

/// Whether `path` is `root` or inside it, both as the file system resolves
/// them ([`resolved`]).
pub fn within(path: &Path, root: &Path) -> bool {
    path.is_absolute() && resolved(path).starts_with(resolved(root))
}

/// Whether `a` and `b` are the same folder, as the file system resolves them.
pub fn same_place(a: &Path, b: &Path) -> bool {
    a.is_absolute() && b.is_absolute() && resolved(a) == resolved(b)
}

/// The repository a working folder is in: the nearest folder holding a
/// `.git` (a repository, or a worktree's `.git` file), else the folder.
pub fn enclosing_repository(cwd: &Path) -> PathBuf {
    let cwd = resolved(cwd);
    cwd.ancestors().find(|dir| dir.join(".git").exists()).map(Path::to_path_buf).unwrap_or(cwd)
}

/// Fails where `path` is inside the scanned folder or the repository or
/// worktree enclosing it.
pub fn ensure_outside(what: &str, path: &Path, cwd: &Path) -> Result<(), String> {
    if cwd.as_os_str().is_empty() {
        return Ok(());
    }
    let path = resolved(path);
    for root in [resolved(cwd), enclosing_repository(cwd)] {
        if path.starts_with(&root) {
            return Err(format!(
                "Codex Security keeps its {what} outside the scanned repository, but {} is inside {}",
                path.display(),
                root.display()
            ));
        }
    }
    Ok(())
}

/// The run's [`Homes`], each checked outside the repository at `cwd`. An
/// output root that would land in it (a thread whose own folder is the
/// one scanned) falls back to the home's `out/<thread>`.
pub fn homes(env: &BTreeMap<String, String>, cwd: &Path, node_data: Option<&Path>, user_home: Option<&Path>) -> Result<Homes, String> {
    let home = home(env, node_data, user_home).ok_or("Codex Security has no home: set CODEX_HOME or PILL_NODE_DATA")?;
    ensure_outside("home (CODEX_HOME)", &home, cwd)?;
    let state = home.join("state");
    ensure_outside("state", &state, cwd)?;
    let mut output_root = output_root(env, node_data, &home);
    if ensure_outside("scan output", &output_root, cwd).is_err() {
        let thread = env.get(THREAD_ENV).and_then(|t| folder_name(t)).unwrap_or("runs");
        output_root = home.join("out").join(thread);
        tracing::info!(target: "zeron_harness::codex_security", output = %output_root.display(), "the thread's own output folder is inside the scanned folder: scan output goes under the home");
    }
    Ok(Homes { home, state, output_root })
}

/// A folder only its owner reads (`0700`), made if missing.
pub fn private_dir(path: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// The home's `config.toml` with telemetry off: written whole where there
/// is none (a laptop's own home), each missing table appended where there
/// is one (the node writes its manifest's, which has them). A table there
/// already is left: the run's `thread/start` overrides switch it off too
/// ([`telemetry_off_overrides`]).
pub fn ensure_telemetry_off(home: &Path) -> std::io::Result<()> {
    let file = home.join("config.toml");
    let body = match std::fs::read_to_string(&file) {
        Ok(body) => body,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e),
    };
    let has = |table: &str| body.lines().any(|line| line.trim() == format!("[{table}]"));
    let missing: Vec<&str> = TELEMETRY_OFF_TOML.iter().filter(|(table, _)| !has(table)).map(|(_, text)| *text).collect();
    if missing.is_empty() {
        return Ok(());
    }
    let mut next = body;
    for text in missing {
        if !next.is_empty() && !next.ends_with("\n\n") {
            next.push_str(if next.ends_with('\n') { "\n" } else { "\n\n" });
        }
        next.push_str(text);
    }
    // Whole, never half-written: a concurrent run reads the old or the new.
    let partial = home.join(format!(".config.toml.{}.tmp", std::process::id()));
    std::fs::write(&partial, next)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&partial, std::fs::Permissions::from_mode(0o600))?;
    }
    std::fs::rename(&partial, &file)
}

/// The run's environment: its home, state, the bundled Codex for the
/// plugin's helpers, telemetry off, and every host API key taken out
/// (from what the host gave, and named for [`crate::SCRUB_ENV`] so what the
/// child would inherit goes too).
pub fn run_env(env: &mut BTreeMap<String, String>, homes: &Homes, codex: &Path, plugin_root: &Path) {
    env.retain(|key, _| !scrubbed(key));
    env.insert(HOME_ENV.into(), homes.home.to_string_lossy().into_owned());
    env.insert(STATE_ENV.into(), homes.state.to_string_lossy().into_owned());
    env.insert("CODEX_CLI_PATH".into(), codex.to_string_lossy().into_owned());
    env.insert("CODEX_SECURITY_PLUGIN_ROOT".into(), plugin_root.to_string_lossy().into_owned());
    for (key, value) in TELEMETRY_OFF_ENV {
        env.insert(key.into(), value.into());
    }
    let mut scrub: Vec<String> = crate::scrubbed_env(env);
    for key in SCRUBBED {
        if !scrub.iter().any(|s| s == key) {
            scrub.push(key.to_owned());
        }
    }
    env.insert(crate::SCRUB_ENV.into(), scrub.join("\n"));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect()
    }

    /// The node's data folder: a whole path on the machine that runs this.
    fn data() -> &'static Path {
        Path::new(if cfg!(windows) { r"C:\data" } else { "/data" })
    }

    #[test]
    fn the_home_is_the_hosts_else_the_nodes_else_its_own_never_codexs() {
        let given = data().join("homes/codex-security");
        assert_eq!(home(&env(&[(HOME_ENV, given.to_str().unwrap())]), None, None).unwrap(), given);
        assert_eq!(home(&env(&[(HOME_ENV, "relative")]), Some(data()), None).unwrap(), given, "a relative home is never taken");
        assert_eq!(home(&env(&[]), None, Some(Path::new("/u"))).unwrap(), Path::new("/u/.zeron/homes/codex-security"));
        assert_eq!(home(&env(&[]), None, None), None);
    }

    #[test]
    fn output_goes_in_the_threads_folder_one_run_a_folder() {
        let home = data().join("homes/codex-security");
        assert_eq!(output_root(&env(&[(THREAD_ENV, "thr_1")]), Some(data()), &home), data().join("threads/thr_1/codex-security-out"));
        assert_eq!(output_root(&env(&[(THREAD_ENV, "../x")]), Some(data()), &home), home.join("out"), "a thread id that climbs is never a folder");
        assert_eq!(output_root(&env(&[]), Some(data()), &home), home.join("out"));
    }

    #[test]
    fn home_state_and_output_are_never_inside_the_scanned_repository() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("data");
        let repo = dir.path().join("repo");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        std::fs::create_dir_all(repo.join("src/deep")).unwrap();
        // Scanning a subfolder: the enclosing repository counts.
        let inside_home = env(&[(HOME_ENV, repo.join(".codex").to_str().unwrap())]);
        let err = homes(&inside_home, &repo.join("src/deep"), Some(data.as_path()), None).unwrap_err();
        assert!(err.contains("outside the scanned repository"), "{err}");
        // A `..` that lands inside it is read as it lands.
        let sneaky = env(&[(HOME_ENV, repo.join("src/../.codex-security").to_str().unwrap())]);
        assert!(homes(&sneaky, &repo.join("src"), Some(data.as_path()), None).is_err());
        // The node's home and the thread's output are outside it.
        let ok = homes(&env(&[(THREAD_ENV, "thr_1")]), &repo, Some(data.as_path()), None).unwrap();
        assert_eq!(ok.home, data.join("homes/codex-security"));
        assert_eq!(ok.state, data.join("homes/codex-security/state"));
        assert_eq!(ok.output_root, data.join("threads/thr_1/codex-security-out"));
        // A thread whose own folder is the one scanned: its output goes
        // under the home instead.
        let own = data.join("threads/thr_2");
        std::fs::create_dir_all(&own).unwrap();
        let fell_back = homes(&env(&[(THREAD_ENV, "thr_2")]), &own, Some(data.as_path()), None).unwrap();
        assert_eq!(fell_back.output_root, data.join("homes/codex-security/out/thr_2"));
        // A worktree (a `.git` file) is its own repository.
        let worktree = data.join("threads/thr_3/work");
        std::fs::create_dir_all(&worktree).unwrap();
        std::fs::write(worktree.join(".git"), "gitdir: /elsewhere").unwrap();
        assert_eq!(enclosing_repository(&worktree.join(".")), std::fs::canonicalize(&worktree).unwrap());
        assert!(homes(&env(&[(THREAD_ENV, "thr_3")]), &worktree, Some(data.as_path()), None).is_ok());
    }

    #[test]
    #[cfg(unix)]
    fn a_symlink_into_the_repository_is_inside_it() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("repo");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        let link = dir.path().join("link");
        std::os::unix::fs::symlink(&repo, &link).unwrap();
        assert!(ensure_outside("home", &link.join("home"), &repo).is_err());
    }

    /// Review 1 Minor (b): a link followed by `..` is read through the
    /// link first: `<elsewhere>/link/../x` with `link -> repo/sub` is
    /// `repo/x`, inside the repository.
    #[test]
    #[cfg(unix)]
    fn a_link_then_dot_dot_is_read_through_the_link() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("repo");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        std::fs::create_dir_all(repo.join("sub")).unwrap();
        let elsewhere = dir.path().join("elsewhere");
        std::fs::create_dir_all(&elsewhere).unwrap();
        std::os::unix::fs::symlink(repo.join("sub"), elsewhere.join("link")).unwrap();
        let sneaky = elsewhere.join("link/../codex-home");
        assert!(ensure_outside("home", &sneaky, &repo).is_err(), "{}", sneaky.display());
        let homed = env(&[(HOME_ENV, sneaky.to_str().unwrap())]);
        assert!(homes(&homed, &repo, None, None).is_err());
        assert!(within(&repo.join("sub/x"), &repo) && !within(&elsewhere, &repo));
        assert!(same_place(&elsewhere.join("link"), &repo.join("sub")));
    }

    #[test]
    fn telemetry_is_off_in_the_homes_config_whatever_was_there() {
        let dir = tempfile::tempdir().unwrap();
        ensure_telemetry_off(dir.path()).unwrap();
        let body = std::fs::read_to_string(dir.path().join("config.toml")).unwrap();
        assert_eq!(body, "[analytics]\nenabled = false\n\n[otel]\nexporter = \"none\"\nlog_user_prompt = false\n");
        // A manifest's config with one table: the other is appended, once.
        std::fs::write(dir.path().join("config.toml"), "model_provider = \"pill\"\n\n[analytics]\nenabled = false\n").unwrap();
        ensure_telemetry_off(dir.path()).unwrap();
        ensure_telemetry_off(dir.path()).unwrap();
        let body = std::fs::read_to_string(dir.path().join("config.toml")).unwrap();
        assert_eq!(body.matches("[otel]").count(), 1, "{body}");
        assert_eq!(body.matches("[analytics]").count(), 1, "{body}");
        assert!(body.starts_with("model_provider = \"pill\"\n"));
        let overrides = telemetry_off_overrides();
        assert!(overrides.contains(&("analytics.enabled".into(), false.into())) && overrides.contains(&("otel.exporter".into(), "none".into())));
    }

    /// CS-2 P2: no host variable can redirect a run's OpenAI traffic past
    /// Layers 1 and 2 (endpoint, organisation or project), in any case.
    #[test]
    fn every_scrubbed_key_is_taken_out_in_any_case() {
        for key in ["OPENAI_BASE_URL", "OPENAI_API_BASE", "OPENAI_ORG_ID", "OPENAI_PROJECT_ID"] {
            assert!(SCRUBBED.contains(&key), "{key}");
        }
        let homes = Homes { home: "/d/h".into(), state: "/d/h/state".into(), output_root: "/d/out".into() };
        for key in SCRUBBED {
            let lower = key.to_ascii_lowercase();
            let mixed: String = key.chars().enumerate().map(|(i, c)| if i % 2 == 0 { c.to_ascii_lowercase() } else { c }).collect();
            assert!(scrubbed(key) && scrubbed(&lower) && scrubbed(&mixed), "{key}");
            let mut given = env(&[(key, "host"), (lower.as_str(), "host"), (mixed.as_str(), "host"), ("KEEP_ME", "1")]);
            run_env(&mut given, &homes, Path::new("/pkg/codex"), Path::new("/pkg/plugin"));
            assert!(given.keys().all(|k| !k.eq_ignore_ascii_case(key)), "{key} survived: {given:?}");
            assert_eq!(given["KEEP_ME"], "1");
            assert!(crate::scrubbed_env(&given).iter().any(|s| s == key), "{key} is named for the child's scrub");
        }
        assert!(!scrubbed("OPENAI_MODEL") && !scrubbed("PILL_MODEL_KEY"));
    }

    #[test]
    fn a_run_never_sees_a_host_api_key_and_runs_with_telemetry_off() {
        let homes = Homes { home: "/d/homes/codex-security".into(), state: "/d/homes/codex-security/state".into(), output_root: "/d/out".into() };
        let mut given = env(&[("OPENAI_API_KEY", "sk-host"), ("google_api_key", "g"), ("PILL_MODEL_KEY", "seat"), (crate::SCRUB_ENV, "EXTRA_KEY")]);
        run_env(&mut given, &homes, Path::new("/pkg/codex"), Path::new("/pkg/_bundled_plugin"));
        assert!(!given.contains_key("OPENAI_API_KEY") && !given.contains_key("google_api_key"));
        assert_eq!(given["PILL_MODEL_KEY"], "seat", "the gateway's seat key is the run's own");
        assert_eq!(given[HOME_ENV], "/d/homes/codex-security");
        assert_eq!(given[STATE_ENV], "/d/homes/codex-security/state");
        assert_eq!(given["CODEX_CLI_PATH"], "/pkg/codex");
        for (key, value) in TELEMETRY_OFF_ENV {
            assert_eq!(given[key], value, "{key}");
        }
        let scrub = crate::scrubbed_env(&given);
        assert_eq!(scrub[0], "EXTRA_KEY", "a host's own scrub list is kept");
        for key in SCRUBBED {
            assert!(scrub.iter().any(|s| s == key), "{key}");
        }
    }
}
