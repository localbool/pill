//! A profile's kept secret written to a file under the profile's own `HOME`
//! ([`IntegrationRunSpec::home_secret_files`]), for a program that reads its
//! sign-in there and nowhere else: `whoop-ai-mcp`'s `.whoop-mcp/tokens.json`.
//!
//! Written anew before each run ([`Runner::keep_home_secrets`]), `0600` in a
//! `0700` folder and moved into place in one step ([`super::seed_one`]), never
//! through a link; never where `HOME` is the person's. Where each one is, is
//! noted beside the profile's secrets, which no run may read or write, so the
//! file goes with its secret ([`Runner::drop_home_secrets`]) whoever clears it.
//! No secret is in the note, a log or an error.

use super::*;
use pill_proto::integrations_exec::home_secret_files_check;

/// The longest note read: a few variables and their paths.
const NOTE_MOST: u64 = 16 * 1024;
/// How often a file is written over again in one go, its secret renewed under
/// it each time: more than any hub renews.
const WRITES_MOST: usize = 5;
/// A secret an integration kept here before its sign-in was written to a home
/// file, by that integration and the file's variable: nothing reads it any
/// more. WHOOP's app secret is the hub's alone since.
const LEFT_OVER: &[(&str, &str, &str)] = &[("whoop", "WHOOP_TOKENS", "WHOOP_CLIENT_SECRET")];

/// Takes out of a profile's `kept` secrets what the sign-in just put among them
/// (`saved`) leaves with no use ([`LEFT_OVER`]).
pub(super) fn drop_left_over(integration: &str, saved: &BTreeMap<String, String>, kept: &mut BTreeMap<String, String>) {
    for (_, _, old) in LEFT_OVER.iter().filter(|(of, new, old)| *of == integration && saved.contains_key(*new) && !saved.contains_key(*old)) {
        kept.remove(*old);
    }
}

impl Runner {
    /// Where the note of a profile's files is kept: `<profile>.json.home`,
    /// beside its secrets.
    fn home_note(&self, integration: &str, profile: &str) -> Result<PathBuf, String> {
        Ok(self.secrets_file(integration, profile)?.with_extension("json.home"))
    }

    /// The files noted, by variable; none for one that is not there, and an
    /// error for one that does not read, so none is ever forgotten.
    fn noted_home_secrets(&self, integration: &str, profile: &str) -> Result<BTreeMap<String, String>, String> {
        const WHY: &str = "where the profile's sign-in files are could not be read";
        let note = self.home_note(integration, profile)?;
        match std::fs::symlink_metadata(&note) {
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(BTreeMap::new()),
            Ok(meta) if meta.is_file() && meta.len() <= NOTE_MOST => {}
            _ => return Err(WHY.into()),
        }
        let noted: BTreeMap<String, String> = std::fs::read(&note).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).ok_or(WHY)?;
        noted.values().try_for_each(|path| profile_file_check(path)).map_err(|_| WHY)?;
        Ok(noted)
    }

    fn note_home_secrets(&self, integration: &str, profile: &str, noted: &BTreeMap<String, String>) -> Result<(), String> {
        let note = self.home_note(integration, profile)?;
        if noted.is_empty() {
            return match std::fs::remove_file(&note) {
                Err(err) if err.kind() != std::io::ErrorKind::NotFound => Err(format!("the note of the profile's sign-in files could not be removed: {err}")),
                _ => Ok(()),
            };
        }
        let folder = note.parent().ok_or("no secrets folder")?;
        for dir in [self.data.join(DIR), self.data.join(DIR).join(SECRETS), folder.to_path_buf()] {
            private_dir(&dir)?;
        }
        let name = note.file_name().and_then(|name| name.to_str()).ok_or("no note file")?;
        let bytes = serde_json::to_vec(noted).map_err(|_| "the profile's sign-in files could not be noted".to_owned())?;
        seed_one(folder, name, &bytes, true).map_err(|why| format!("the profile's sign-in files could not be noted: {why}"))
    }

    /// Writes each secret `run` reads from its profile's home, out of `kept`
    /// (`own_home`: that home is the profile's, not the person's), and takes
    /// away one whose secret is not kept any more. One signed out as it was
    /// written is taken away again.
    pub(super) fn keep_home_secrets(&self, run: &IntegrationRunSpec, own_home: bool, kept: &BTreeMap<String, String>) -> Result<(), String> {
        if run.home_secret_files.is_empty() {
            return Ok(());
        }
        home_secret_files_check(run)?;
        if !own_home || cfg!(windows) {
            return Err(format!("{} reads its sign-in from a home folder of its own, which this run was not given", run.program));
        }
        let (integration, profile) = (run.integration_id.as_str(), run.profile.as_str());
        let value = |kept: &BTreeMap<String, String>, var: &String| kept.get(var).filter(|value| !value.is_empty()).cloned();
        let written: BTreeMap<String, String> = run.home_secret_files.iter().filter(|(var, _)| value(kept, var).is_some()).map(|(var, path)| (var.clone(), path.clone())).collect();
        self.drop_home_secrets(integration, profile, |var| !written.contains_key(var))?;
        if written.is_empty() {
            return Ok(());
        }
        // Noted first: a file that may be there is always known.
        let mut noted = self.noted_home_secrets(integration, profile)?;
        noted.extend(written.clone());
        self.note_home_secrets(integration, profile, &noted)?;
        let home = self.profile_dir(integration, profile)?.join(ISOLATED_HOME.1);
        let mut writing = kept.clone();
        for _ in 0..WRITES_MOST {
            for (var, path) in &written {
                let text = value(&writing, var).unwrap_or_default();
                seed_one(&home, path, text.as_bytes(), true).map_err(|why| format!("the profile's sign-in file could not be written: {why}"))?;
            }
            // A sign-out takes the secret away first, then the file; a
            // renewal writes the secret first. So it is read again now:
            // whichever came last, no file is left behind, nor one of a
            // token since renewed.
            let now = read_secrets(&self.secrets_file(integration, profile)?)?;
            if written.keys().any(|var| value(&now, var).is_none()) {
                self.drop_home_secrets(integration, profile, |var| value(&now, &var.to_owned()).is_none())?;
                return Err("the profile was signed out as this began: sign in again".into());
            }
            if written.keys().all(|var| value(&now, var) == value(&writing, var)) {
                return Ok(());
            }
            writing = now;
        }
        Err("the profile's sign-in kept being renewed as this began: try again".into())
    }

    /// Takes away the files of the secrets `gone` says, and what was noted of
    /// them. One that cannot be taken away stays noted, and is an error.
    pub(super) fn drop_home_secrets(&self, integration: &str, profile: &str, gone: impl Fn(&str) -> bool) -> Result<(), String> {
        let mut noted = self.noted_home_secrets(integration, profile)?;
        let leaving: Vec<(String, String)> = noted.iter().filter(|(var, _)| gone(var)).map(|(var, path)| (var.clone(), path.clone())).collect();
        if leaving.is_empty() {
            return Ok(());
        }
        let dir = self.profile_dir(integration, profile)?;
        for (var, path) in leaving {
            unlink_under(&dir, &format!("{}/{path}", ISOLATED_HOME.1)).map_err(|err| format!("the profile's sign-in file could not be removed: {err}"))?;
            noted.remove(&var);
        }
        self.note_home_secrets(integration, profile, &noted)
    }
}

/// Removes the file at `path` under a profile's folder `dir`, never through a
/// link on the way (its programs write there): a link where the file was goes
/// itself. Nothing there is no error.
fn unlink_under(dir: &Path, path: &str) -> std::io::Result<()> {
    let gone = |outcome: std::io::Result<()>| match outcome {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        other => other,
    };
    #[cfg(unix)]
    {
        use pill_platform::sealed_root::at;
        use std::ffi::OsStr;
        let parts: Vec<&str> = path.split('/').collect();
        let Some((name, folders)) = parts.split_last() else { return Ok(()) };
        gone((|| {
            let mut held = at::open_path(dir)?;
            for folder in folders {
                held = at::open_dir(&held, OsStr::new(folder))?;
            }
            at::remove_file(&held, OsStr::new(name))
        })())
    }
    #[cfg(not(unix))]
    gone(std::fs::remove_file(dir.join(path)))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    const VAR: &str = "EX_TOKENS";
    const FILE: &str = ".ex-mcp/tokens.json";

    fn mode(path: &Path) -> u32 {
        std::fs::symlink_metadata(path).unwrap().permissions().mode() & 0o777
    }

    /// A new folder, gone with the test.
    struct Folder(PathBuf);

    impl Folder {
        fn new(name: &str) -> Folder {
            let dir = std::env::temp_dir().join(format!("pill-node-home-secrets-{name}-{}-{}", std::process::id(), uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            Folder(std::fs::canonicalize(dir).unwrap())
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    struct At {
        _dir: Folder,
        runner: Runner,
        run: IntegrationRunSpec,
    }

    impl At {
        fn new() -> At {
            let dir = Folder::new("runner");
            let runner = Runner { data: dir.path().to_path_buf(), path: OsString::from("/usr/bin:/bin"), clipboard: Clipboard::Unavailable, mcp: None };
            let run = IntegrationRunSpec { integration_id: "example".into(), profile: "work".into(), program: "ex-mcp".into(), secret_envs: vec![VAR.into()], home_secret_files: [(VAR.to_owned(), FILE.to_owned())].into(), ..IntegrationRunSpec::default() };
            for made in [DIR, "integrations/profiles", "integrations/profiles/example", "integrations/profiles/example/work", "integrations/profiles/example/work/home"] {
                private_dir(&dir.path().join(made)).unwrap();
            }
            At { _dir: dir, runner, run }
        }
        fn home(&self) -> PathBuf {
            self.runner.profile_dir("example", "work").unwrap().join("home")
        }
        fn keep(&self, value: &str) -> BTreeMap<String, String> {
            self.runner.secrets_set("example", "work", &SecretMap([(VAR.to_owned(), value.to_owned())].into())).unwrap();
            self.kept()
        }
        fn kept(&self) -> BTreeMap<String, String> {
            read_secrets(&self.runner.secrets_file("example", "work").unwrap()).unwrap()
        }
        fn note(&self) -> PathBuf {
            self.runner.home_note("example", "work").unwrap()
        }
    }

    #[test]
    fn a_secret_is_written_private_to_the_profiles_home_and_written_anew() {
        let at = At::new();
        at.runner.keep_home_secrets(&at.run, true, &at.keep(r#"{"access_token":"first-token-value"}"#)).unwrap();
        let file = at.home().join(FILE);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), r#"{"access_token":"first-token-value"}"#);
        assert_eq!((mode(&file), mode(file.parent().unwrap())), (0o600, 0o700), "what doctor asks");
        assert_eq!(mode(&at.note()), 0o600);
        assert!(!std::fs::read_to_string(at.note()).unwrap().contains("first-token-value"), "the note names no secret");
        // What the program, or anyone, left there is written over.
        std::fs::write(&file, "tampered").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
        at.runner.keep_home_secrets(&at.run, true, &at.keep("second-token-value")).unwrap();
        assert_eq!((std::fs::read_to_string(&file).unwrap().as_str(), mode(&file)), ("second-token-value", 0o600));
        assert_eq!(std::fs::read_dir(file.parent().unwrap()).unwrap().count(), 1, "nothing half written is left");
    }

    #[test]
    fn a_link_is_never_followed_to_write_or_to_remove() {
        let at = At::new();
        let elsewhere = Folder::new("elsewhere");
        let theirs = elsewhere.path().join("tokens.json");
        std::fs::write(&theirs, "theirs").unwrap();
        std::os::unix::fs::symlink(elsewhere.path(), at.home().join(".ex-mcp")).unwrap();
        let why = at.runner.keep_home_secrets(&at.run, true, &at.keep("kept-token-value")).unwrap_err();
        assert!(!why.contains("kept-token-value"), "{why}");
        assert_eq!(std::fs::read_to_string(&theirs).unwrap(), "theirs");
        assert!(at.runner.drop_home_secrets("example", "work", |_| true).is_err(), "not said to be gone");
        assert!(theirs.exists() && at.note().exists());
        // A link in the file's own place is replaced, and removed, itself.
        std::fs::remove_file(at.home().join(".ex-mcp")).unwrap();
        std::fs::create_dir(at.home().join(".ex-mcp")).unwrap();
        std::os::unix::fs::symlink(&theirs, at.home().join(FILE)).unwrap();
        at.runner.keep_home_secrets(&at.run, true, &at.kept()).unwrap();
        assert!(std::fs::symlink_metadata(at.home().join(FILE)).unwrap().is_file());
        assert_eq!(std::fs::read_to_string(&theirs).unwrap(), "theirs");
    }

    #[test]
    fn the_file_goes_with_its_secret() {
        let at = At::new();
        let file = at.home().join(FILE);
        let written = |value: &str| at.runner.keep_home_secrets(&at.run, true, &at.keep(value)).unwrap();
        // Cleared by its name, by all of them, and with the profile.
        for keys in [vec![VAR.to_owned()], Vec::new()] {
            written("a-token-value");
            assert!(file.exists());
            at.runner.secrets_clear("example", "work", &keys).unwrap();
            assert!(!file.exists() && !at.note().exists(), "{keys:?}");
        }
        written("a-token-value");
        at.runner.secrets_clear("example", "work", &["OTHER".to_owned()]).unwrap();
        assert!(file.exists(), "another secret's going leaves it");
        at.runner.profile_wipe("example", "work").unwrap();
        assert!(!file.exists() && !at.note().exists());
    }

    #[test]
    fn a_sign_out_as_it_is_written_leaves_none_behind() {
        let at = At::new();
        let read_before = at.keep("a-token-value");
        at.runner.secrets_clear("example", "work", &[VAR.to_owned()]).unwrap();
        let why = at.runner.keep_home_secrets(&at.run, true, &read_before).unwrap_err();
        assert!(why.contains("signed out"), "{why}");
        assert!(!at.home().join(FILE).exists() && !at.note().exists());
    }

    /// A run that read the token before it was renewed never leaves the older
    /// one in the file: it is written over with the one kept now.
    #[test]
    fn a_token_renewed_as_it_is_written_is_the_one_left() {
        let at = At::new();
        let read_before = at.keep("the-older-token");
        at.runner.keep_home_secrets(&at.run, true, &at.keep("the-renewed-token")).unwrap();
        at.runner.keep_home_secrets(&at.run, true, &read_before).unwrap();
        assert_eq!(std::fs::read_to_string(at.home().join(FILE)).unwrap(), "the-renewed-token");
    }

    /// WHOOP's app secret from before the hub kept it: gone from the machine
    /// with the first sign-in the hub hands over; no other secret, and no
    /// other integration's.
    #[test]
    fn whoops_app_secret_leaves_the_machine_with_its_new_sign_in() {
        let at = At::new();
        let set = |integration: &str, pairs: &[(&str, &str)]| at.runner.secrets_set(integration, "work", &SecretMap(pairs.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect())).unwrap();
        let names = |integration: &str| read_secrets(&at.runner.secrets_file(integration, "work").unwrap()).unwrap().into_keys().collect::<Vec<_>>();
        for (integration, left) in [("whoop", vec!["OTHER", "WHOOP_TOKENS"]), ("example", vec!["OTHER", "WHOOP_CLIENT_SECRET", "WHOOP_TOKENS"])] {
            set(integration, &[("WHOOP_CLIENT_SECRET", "the-app-secret"), ("OTHER", "kept")]);
            assert_eq!(names(integration), ["OTHER", "WHOOP_CLIENT_SECRET"]);
            set(integration, &[("WHOOP_TOKENS", "{}")]);
            assert_eq!(names(integration), left, "{integration}");
        }
        assert!(!std::fs::read_to_string(at.runner.secrets_file("whoop", "work").unwrap()).unwrap().contains("the-app-secret"));
    }

    /// The note outlives a folder that cannot be removed, so a wipe asked for
    /// again still knows of the file.
    #[test]
    fn a_wipe_that_fails_keeps_the_note() {
        let at = At::new();
        at.runner.keep_home_secrets(&at.run, true, &at.keep("a-token-value")).unwrap();
        // Not a folder: refused, whoever runs this.
        let dir = at.runner.profile_dir("example", "work").unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        std::fs::write(&dir, "in its way").unwrap();
        assert!(at.runner.profile_wipe("example", "work").is_err());
        assert!(at.note().exists());
        std::fs::remove_file(&dir).unwrap();
        at.runner.profile_wipe("example", "work").unwrap();
        assert!(!at.note().exists());
    }

    #[test]
    fn it_is_never_written_to_the_persons_home() {
        let at = At::new();
        let why = at.runner.keep_home_secrets(&at.run, false, &at.keep("a-token-value")).unwrap_err();
        assert!(why.contains("home folder of its own"), "{why}");
        assert!(!at.home().join(FILE).exists() && !at.note().exists());
    }

    /// WHOOP's own server, as the hub runs it: `doctor` passes on the file
    /// written for the run, on macOS as on Linux, and fails once it is signed
    /// out. Run with
    /// `PILL_WHOOP_MCP=<whoop-ai-mcp 1.1.0's dist/index.js>`.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "needs whoop-ai-mcp installed: PILL_WHOOP_MCP"]
    async fn whoops_own_doctor_passes_on_the_file_written_for_it() {
        let server = std::env::var("PILL_WHOOP_MCP").expect("PILL_WHOOP_MCP: whoop-ai-mcp's dist/index.js");
        let mut at = At::new();
        at.runner.path = std::env::var_os("PATH").unwrap();
        std::fs::create_dir_all(at.runner.bin()).unwrap();
        crate::test_files::write_executable(&at.runner.bin().join("whoop-ai-mcp"), format!("#!/bin/sh\nexec node '{server}' \"$@\"\n"));
        let set = |pairs: &[(&str, &str)]| pairs.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect::<BTreeMap<_, _>>();
        at.run = IntegrationRunSpec {
            program: "whoop-ai-mcp".into(),
            argv: vec!["doctor".into()],
            secret_envs: vec!["WHOOP_TOKENS".into()],
            required_secret_envs: vec!["WHOOP_TOKENS".into()],
            home_secret_files: set(&[("WHOOP_TOKENS", ".whoop-mcp/tokens.json")]),
            env_defaults: set(&[("WHOOP_MCP_TELEMETRY", "0"), ("WHOOP_CLIENT_SECRET", "none"), ("WHOOP_REDIRECT_URI", "none")]),
            profile_env: set(&[("WHOOP_CLIENT_ID", "client-0123")]),
            isolate_home: true,
            ..at.run.clone()
        };
        let ran = |run: IntegrationRunSpec| at.runner.answer(IntegrationOp::Exec { run, timeout_ms: 30_000, max_output_bytes: 64 * 1024, stdin: None, raw_stdout: false, ephemeral_secrets: Default::default(), input_files: Vec::new(), input_spool: None });
        at.runner.secrets_set("example", "work", &SecretMap(set(&[("WHOOP_TOKENS", r#"{"access_token":"whoop-access-0123456789","refresh_token":"renewed-by-pill","expires_at":4102444800000}"#)]))).unwrap();
        let IntegrationResult::Ran(output) = ran(at.run.clone()).await else { panic!("doctor ran") };
        assert_eq!(output.exit_code, Some(0), "{output:?}");
        assert!(output.stdout.contains("private_token_file: pass") && output.stdout.contains("credentials_configured: pass"), "{output:?}");
        assert!(!format!("{output:?}").contains("whoop-access-0123456789"));
        // Signed out, it is never run at all; run by hand with the file gone,
        // `doctor` says so.
        at.runner.secrets_clear("example", "work", &[]).unwrap();
        assert!(matches!(ran(at.run.clone()).await, IntegrationResult::Refused { .. }));
        let IntegrationResult::Ran(output) = ran(IntegrationRunSpec { required_secret_envs: Vec::new(), ..at.run.clone() }).await else { panic!("doctor ran") };
        assert!(output.exit_code == Some(1) && output.stdout.contains("private_token_file: needs attention"), "{output:?}");
    }
}
