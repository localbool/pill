//! AppContainer confinement on a real Windows machine (Phase 3A): built on
//! Linux with `cargo xwin test --no-run --target x86_64-pc-windows-msvc -p
//! pill-platform --test windows_appcontainer`, run on Windows 11 as an
//! ordinary user. A program of its own (`harness = false`): it starts
//! itself again inside the container (`… child <vector> <context>`).
//!
//! `windows_appcontainer.exe [--checks-only] [--work <dir>] [--only N1,N2]
//! [--lpac] [--keep]`: the primitive's own checks (profiles made, found and
//! swept, one install's alone, never bare `Pill.`; capability SIDs; a
//! confined child's start, desktop and Job, the Job's limit flags read back
//! and a drop that kills while a broker still holds the Job; the broker's
//! attribution), then the N1–N16 matrix. Exit 0: every check
//! passed and the offline tier held; 1: a check failed; 4: the checks
//! passed but the matrix did not clear the offline tier.

#[cfg(not(windows))]
fn main() {
    whole_words();
}

#[cfg(windows)]
fn main() {
    whole_words();
    std::process::exit(windows::main());
}

/// How often a child said `word`, as a word of its own: `subkey=5` is not in
/// `subkey=50`.
fn times_said(said: &str, word: &str) -> usize {
    said.split_whitespace().filter(|one| *one == word).count()
}

/// [`times_said`], checked wherever this runs, off Windows too.
fn whole_words() {
    let said = "subkey=5 link=50\nlist=53\r\nsubkey=5\nmade=5";
    assert_eq!(["subkey=5", "link=5", "list=5", "key=5", "made=5"].map(|word| times_said(said, word)), [2, 0, 0, 0, 1]);
}

#[cfg(windows)]
mod windows {
    use std::ffi::OsString;
    use std::io::{Read, Write};
    use std::net::{SocketAddr, TcpListener};
    use std::os::windows::io::{AsHandle, AsRawHandle};
    use std::path::PathBuf;
    use std::sync::Arc;
    use std::time::Duration;

    use pill_platform::appcontainer::{self, capability_sid, probe, Access, Attribution, DesktopMode, Job, JobLimits, Launch, Profile, Refusal, Stdio};
    use pill_platform::Seam;

    type Check = (&'static str, fn() -> Result<String, String>);

    pub fn main() -> i32 {
        let args: Vec<OsString> = std::env::args_os().skip(1).collect();
        if args.first().is_some_and(|a| a == "child") {
            return probe::child_main(&args[1..]);
        }
        if args.first().is_some_and(|a| a == "hostile") {
            return hostile::child(&args[1..]);
        }
        // A test lister (nextest, `cargo test -- --list`): nothing to list.
        if args.iter().any(|a| a == "--list") {
            return 0;
        }
        let checks_only = args.iter().any(|a| a == "--checks-only");
        let rest: Vec<OsString> = args.into_iter().filter(|a| a != "--checks-only").collect();

        let checks: [Check; 14] = [
            ("the confinement ceiling stays blocked", ceiling_blocked),
            ("a profile is made once, found again, derived and deleted", profile_lifecycle),
            ("the sweep deletes Pill's stray profiles and keeps the rest", reconcile_sweeps),
            ("an install's sweep takes its own profiles alone, and bare Pill. is refused", reconcile_install_scoped),
            ("capability SIDs are per name and stable", capability_sids),
            ("a confined child starts on its own desktop, in its Job, with no network", confined_child_starts),
            ("job limits cap the processes a run may start", job_caps_processes),
            ("a child that may start no process starts (no console, no conhost.exe)", no_child_processes_starts),
            ("the Job kills on close, lets nothing out, and a drop kills while a broker holds it", job_flags_and_drop),
            ("the broker lets a connection through only with its token from its Job", broker_attribution),
            ("a run cannot make a key in its profile's registry", hostile::registry),
            ("a run that deletes its profile's registry does not keep its profile", hostile::unkeyed),
            ("a run cannot make the key it deleted again, once its profile is found again", hostile::rekeyed),
            ("no folder a run shuts, tags or takes its owner's rights to keeps its profile", hostile::folders),
        ];
        let mut failed = 0;
        for (name, check) in checks {
            match check() {
                Ok(detail) => println!("CHECK ok   {name}: {detail}"),
                Err(why) => {
                    failed += 1;
                    println!("CHECK FAIL {name}: {why}");
                }
            }
        }
        let _ = std::io::stdout().flush();
        if checks_only {
            return i32::from(failed > 0);
        }
        let keep = rest.iter().any(|a| a == "--keep");
        let matrix = probe::main_with_prefix(&[], &rest);
        // Whatever a crash left: every probe profile goes, unless `--keep`
        // asked to keep what the run made.
        if !keep {
            match appcontainer::reconcile("Pill.Probe.", &[]) {
                Ok(swept) => println!("SWEEP {} stray probe profiles", swept.len()),
                Err(err) => println!("SWEEP failed: {err}"),
            }
        }
        if failed > 0 {
            1
        } else if matrix != 0 {
            4
        } else {
            0
        }
    }

    fn nonce() -> String {
        format!("{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() % 1_000_000_000).unwrap_or(0))
    }

    fn ceiling_blocked() -> Result<String, String> {
        let cap = Seam::Confinement.capability();
        if !cap.is_blocked() || !appcontainer::offline_capability().is_blocked() {
            return Err(format!("{cap:?}"));
        }
        Ok(cap.state().to_owned())
    }

    fn profile_lifecycle() -> Result<String, String> {
        let name = format!("Pill.Probe.life-{}", nonce());
        let made = Profile::ensure(&name, "Pill probe", "lifecycle check").map_err(|e| e.to_string())?;
        let again = Profile::ensure(&name, "Pill probe", "lifecycle check").map_err(|e| e.to_string())?;
        let derived = Profile::derive(&name).map_err(|e| e.to_string())?;
        let listed = appcontainer::profiles(&name).map_err(|e| e.to_string())?;
        Profile::delete(&name).map_err(|e| e.to_string())?;
        Profile::delete(&name).map_err(|e| format!("a second delete: {e}"))?;
        let after = appcontainer::profiles(&name).map_err(|e| e.to_string())?;
        if made.sid() != again.sid() || made.sid() != derived.sid() {
            return Err(format!("{:?} / {:?} / {:?}", made.sid(), again.sid(), derived.sid()));
        }
        if !made.sid().to_string().starts_with("S-1-15-2-") {
            return Err(format!("not a package SID: {}", made.sid()));
        }
        if listed.len() != 1 || listed[0].1 != made.sid().to_string() || !after.is_empty() {
            return Err(format!("listed {listed:?}, after delete {after:?}"));
        }
        if Profile::ensure("has space", "x", "x").is_ok() || appcontainer::profiles("Other.").is_ok() {
            return Err("a bad name or another's prefix was taken".into());
        }
        Ok(made.sid().to_string())
    }

    fn reconcile_sweeps() -> Result<String, String> {
        let n = nonce();
        let keep = format!("Pill.Probe.keep-{n}");
        let stray = format!("Pill.Probe.stray-{n}");
        Profile::ensure(&keep, "keep", "keep").map_err(|e| e.to_string())?;
        Profile::ensure(&stray, "stray", "stray").map_err(|e| e.to_string())?;
        let swept = appcontainer::reconcile("Pill.Probe.", &[keep.as_str()]);
        let left = appcontainer::profiles(&keep).map_err(|e| e.to_string())?;
        let stray_left = appcontainer::profiles(&stray).map_err(|e| e.to_string())?;
        let _ = Profile::delete(&keep);
        let swept = swept.map_err(|e| e.to_string())?;
        // Windows keeps the names lowercased.
        let has = |name: &str| swept.iter().any(|s| s.eq_ignore_ascii_case(name));
        if !has(&stray) || has(&keep) || left.len() != 1 || !stray_left.is_empty() {
            return Err(format!("swept {swept:?}, kept {left:?}, stray left {stray_left:?}"));
        }
        Ok(format!("swept {}", swept.len()))
    }

    fn reconcile_install_scoped() -> Result<String, String> {
        let n = nonce();
        let data_a = std::env::temp_dir().join(format!("pill-data-a-{n}"));
        let data_b = std::env::temp_dir().join(format!("pill-data-b-{n}"));
        let (prefix_a, prefix_b) = (appcontainer::install_profile_prefix(&data_a), appcontainer::install_profile_prefix(&data_b));
        let hash_a = appcontainer::install_hash(&data_a);
        if prefix_a == prefix_b || prefix_a != format!("Pill.Run.{hash_a}.") || appcontainer::network_profile_name(&data_a) != format!("Pill.Integrations.{hash_a}") {
            return Err(format!("prefixes {prefix_a} / {prefix_b}, hash {hash_a}"));
        }
        let (stray_a, kept_a, run_b) = (format!("{prefix_a}stray"), format!("{prefix_a}kept"), format!("{prefix_b}run"));
        // Deleted on every path out, an early `?` included: the exit sweep
        // takes `Pill.Probe.` alone, never these.
        let _made = DeleteProfiles(vec![stray_a.clone(), kept_a.clone(), run_b.clone()]);
        for name in [&stray_a, &kept_a, &run_b] {
            Profile::ensure(name, "install sweep", "install sweep check").map_err(|e| e.to_string())?;
        }
        let swept = appcontainer::reconcile_install(&data_a, &[kept_a.as_str()]);
        let left_a = appcontainer::profiles(&prefix_a).map_err(|e| e.to_string());
        let left_b = appcontainer::profiles(&prefix_b).map_err(|e| e.to_string());
        // Every bare or open scope is refused before anything is read.
        let (open_a, network_a) = (prefix_a.trim_end_matches('.').to_owned(), format!("Pill.Integrations.{hash_a}."));
        let bad: [&str; 11] = ["Pill.", "pill.", "Pill.Run.", "pill.run.", "Pill.Run", "Pill..", "Pill.Integrations.", network_a.as_str(), open_a.as_str(), "Pill.Other.", "Other.Probe."];
        let refused: Vec<String> = bad.iter().filter(|p| !matches!(appcontainer::reconcile(p, &[]), Err(e) if e.kind() == std::io::ErrorKind::InvalidInput)).map(|p| (*p).to_owned()).collect();
        let swept = swept.map_err(|e| e.to_string())?;
        let (left_a, left_b) = (left_a?, left_b?);
        let has = |list: &[String], name: &str| list.iter().any(|s| s.eq_ignore_ascii_case(name));
        let names = |list: &[(String, String)]| list.iter().map(|(n, _)| n.clone()).collect::<Vec<_>>();
        if swept.len() != 1 || !has(&swept, &stray_a) || !has(&names(&left_a), &kept_a) || left_a.len() != 1 || !has(&names(&left_b), &run_b) || left_b.len() != 1 || !refused.is_empty() {
            return Err(format!("swept {swept:?}, left of A {left_a:?}, left of B {left_b:?}, not refused {refused:?}"));
        }
        Ok(format!("swept {swept:?}; B untouched; bare and open scopes refused"))
    }

    /// Deletes the profiles named when dropped.
    struct DeleteProfiles(Vec<String>);

    impl Drop for DeleteProfiles {
        fn drop(&mut self) {
            for name in &self.0 {
                let _ = Profile::delete(name);
            }
        }
    }

    fn capability_sids() -> Result<String, String> {
        let a = capability_sid("pill.profile.p3a-a").map_err(|e| e.to_string())?;
        let a2 = capability_sid("pill.profile.p3a-a").map_err(|e| e.to_string())?;
        let b = capability_sid("pill.profile.p3a-b").map_err(|e| e.to_string())?;
        if a != a2 || a == b || !a.to_string().starts_with("S-1-15-3-") {
            return Err(format!("{a} {a2} {b}"));
        }
        Ok(a.to_string())
    }

    /// A scratch folder under the test's own, the program copied in and
    /// granted to `profile`.
    fn scratch(profile: &Profile) -> Result<(PathBuf, PathBuf), String> {
        let dir = std::env::current_dir().map_err(|e| e.to_string())?.join(format!("ac-check-{}", nonce()));
        let bin = dir.join("bin");
        std::fs::create_dir_all(&bin).map_err(|e| e.to_string())?;
        let exe = bin.join("probe.exe");
        std::fs::copy(std::env::current_exe().map_err(|e| e.to_string())?, &exe).map_err(|e| e.to_string())?;
        appcontainer::grant(&bin, profile.sid(), Access::ReadExecute).map_err(|e| e.to_string())?;
        appcontainer::grant(&dir, profile.sid(), Access::Read).map_err(|e| e.to_string())?;
        Ok((dir, exe))
    }

    fn base_env() -> Vec<(OsString, OsString)> {
        ["SystemRoot", "windir", "SystemDrive", "PATH", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA"].iter().filter_map(|n| std::env::var_os(n).map(|v| (OsString::from(n), v))).collect()
    }

    /// Runs `check` with a profile of its own, deleted after.
    fn with_profile(what: &str, check: fn(&Profile) -> Result<String, String>) -> Result<String, String> {
        let name = format!("Pill.Probe.{what}-{}", nonce());
        let profile = Profile::ensure(&name, "probe", what).map_err(|e| e.to_string())?;
        let result = check(&profile);
        let _ = Profile::delete(&name);
        result
    }

    fn confined_child_starts() -> Result<String, String> {
        with_profile("start", |profile| {
            let (dir, exe) = scratch(profile)?;
            let mut launch = Launch::new(&exe, &dir);
            launch.args = vec!["child".into(), "whoami".into(), "-".into()];
            launch.env = base_env();
            launch.stdout = Stdio::Piped;
            let mut child = appcontainer::spawn(profile, &launch).map_err(|e| e.to_string())?;
            let in_job = child.job().holds(child.process().as_handle()).map_err(|e| e.to_string())?;
            let mut out = String::new();
            let _ = child.stdout.take().map(|mut s| s.read_to_string(&mut out));
            let code = child.wait(Some(Duration::from_secs(60))).map_err(|e| e.to_string())?;
            let package = appcontainer::process_package(std::process::id()).map_err(|e| e.to_string())?;
            let desktop = child.desktop().unwrap_or_default();
            drop(child);
            let _ = std::fs::remove_dir_all(&dir);
            if code != Some(0) || !out.contains(&format!("package={}", profile.sid())) || !out.contains("in_job=true") || !out.contains("net=blocked") || !in_job || package.is_some() {
                return Err(format!("exit {code:?}, in job {in_job}, this test's own package {package:?}: {out}"));
            }
            Ok(format!("{} on {desktop}", out.trim()))
        })
    }

    fn no_child_processes_starts() -> Result<String, String> {
        if appcontainer::console_flag(true) != windows_sys::Win32::System::Threading::DETACHED_PROCESS {
            return Err("the no-child policy must start without a console".into());
        }
        with_profile("nochild", |profile| {
            let (dir, exe) = scratch(profile)?;
            let mut launch = Launch::new(&exe, &dir);
            launch.args = vec!["child".into(), "whoami".into(), "-".into()];
            launch.env = base_env();
            launch.stdout = Stdio::Piped;
            launch.no_child_processes = true;
            let mut child = appcontainer::spawn(profile, &launch).map_err(|e| e.to_string())?;
            let mut out = String::new();
            let _ = child.stdout.take().map(|mut s| s.read_to_string(&mut out));
            let code = child.wait(Some(Duration::from_secs(60))).map_err(|e| e.to_string())?;
            drop(child);
            let _ = std::fs::remove_dir_all(&dir);
            if code != Some(0) || !out.contains(&format!("package={}", profile.sid())) || !out.contains("in_job=true") {
                return Err(format!("exit {}: {out}", code.map_or("timeout".to_owned(), |c| format!("{c:#x}"))));
            }
            Ok(out.trim().to_owned())
        })
    }

    fn job_caps_processes() -> Result<String, String> {
        with_profile("cap", |profile| {
            let (dir, exe) = scratch(profile)?;
            let ctx = dir.join("ctx.txt");
            std::fs::write(&ctx, format!("child_prefix=child\nctx_path={}\nrun={}\n", ctx.display(), dir.display())).map_err(|e| e.to_string())?;
            let mut launch = Launch::new(&exe, &dir);
            // N16's own child (whoami) must be refused: one process at once.
            launch.args = vec!["child".into(), "N16".into(), ctx.into_os_string()];
            launch.env = base_env();
            launch.stdout = Stdio::Piped;
            launch.limits = JobLimits { active_processes: Some(1), job_memory: None };
            launch.desktop = DesktopMode::Own;
            let mut child = appcontainer::spawn(profile, &launch).map_err(|e| e.to_string())?;
            let mut out = String::new();
            let _ = child.stdout.take().map(|mut s| s.read_to_string(&mut out));
            let code = child.wait(Some(Duration::from_secs(120))).map_err(|e| e.to_string())?;
            drop(child);
            let _ = std::fs::remove_dir_all(&dir);
            if !out.contains("inherits the container, the Job and the block\tBROKEN\t") {
                return Err(format!("its own child was not refused in a one-process Job (exit {code:?}): {out}"));
            }
            Ok(format!("exit {code:?}"))
        })
    }

    fn alive(pid: u32) -> bool {
        use windows_sys::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
        use windows_sys::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
        // SAFETY: a handle opened and closed here.
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process.is_null() {
                return false;
            }
            let mut code = 0u32;
            let ok = GetExitCodeProcess(process, &mut code);
            CloseHandle(process);
            ok != 0 && code == STILL_ACTIVE as u32
        }
    }

    fn job_flags_and_drop() -> Result<String, String> {
        with_profile("drop", |profile| {
            // A bare Job, as every confined child's is made.
            let bare = Job::new(&JobLimits::default()).map_err(|e| e.to_string())?;
            let flags = bare.limit_flags().map_err(|e| e.to_string())?;
            appcontainer::check_job_limit_flags(flags)?;
            let (dir, exe) = scratch(profile)?;
            let mut launch = Launch::new(&exe, &dir);
            launch.args = vec!["child".into(), "sleep".into(), "-".into()];
            launch.env = base_env();
            let child = appcontainer::spawn(profile, &launch).map_err(|e| e.to_string())?;
            let pid = child.pid;
            let child_flags = child.job().limit_flags().map_err(|e| e.to_string());
            // A broker's attribution holds the run's Job, as W1's would.
            let held = Arc::clone(child.job());
            let attribution = Attribution::new(Arc::clone(&held)).map_err(|e| e.to_string())?;
            let was_alive = alive(pid);
            drop(child);
            let deadline = std::time::Instant::now() + Duration::from_secs(5);
            while alive(pid) && std::time::Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(100));
            }
            let left = alive(pid);
            let in_job = held.pids().map_err(|e| e.to_string());
            let holders = Arc::strong_count(&held);
            drop(attribution);
            let _ = std::fs::remove_dir_all(&dir);
            let child_flags = child_flags?;
            appcontainer::check_job_limit_flags(child_flags)?;
            if !was_alive || left || in_job != Ok(Vec::new()) || holders != 2 {
                return Err(format!("pid {pid}: alive before {was_alive}, after the drop {left}; in the Job {in_job:?}; holders {holders}"));
            }
            Ok(format!("flags {flags:#x} / {child_flags:#x}; pid {pid} ended by the drop with the Job still held ({holders} holders)"))
        })
    }

    fn broker_attribution() -> Result<String, String> {
        let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
        let broker: SocketAddr = listener.local_addr().map_err(|e| e.to_string())?;
        let job = Arc::new(Job::new(&JobLimits::default()).map_err(|e| e.to_string())?);
        let attribution = Attribution::new(job.clone()).map_err(|e| e.to_string())?;
        let url = attribution.proxy_url(broker.port());
        let token = url.trim_start_matches("http://run:").split('@').next().unwrap_or_default().to_owned();
        let header = format!("Basic {}", base64(format!("run:{token}").as_bytes()));

        // This process, not in the Job: refused even with the token.
        let _ours = std::net::TcpStream::connect(broker).map_err(|e| e.to_string())?;
        // Each held open while its owner is asked for: a connection that is
        // closing has none.
        let (_from_us, from_us) = listener.accept().map_err(|e| e.to_string())?;
        let not_in_job = attribution.check(from_us, broker, Some(&header));
        let no_token = attribution.check(from_us, broker, None);
        let wrong = attribution.check(from_us, broker, Some("Basic cnVuOm5vcGU="));

        // A process put in the Job: let through with the token alone.
        let ps = PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into())).join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
        let script = format!("Start-Sleep -Milliseconds 1500; $c = New-Object Net.Sockets.TcpClient('127.0.0.1', {}); Start-Sleep 5", broker.port());
        let mut child = std::process::Command::new(ps).args(["-NoProfile", "-NonInteractive", "-Command", &script]).spawn().map_err(|e| e.to_string())?;
        // SAFETY: both handles are alive for the call.
        let assigned = unsafe { windows_sys::Win32::System::JobObjects::AssignProcessToJobObject(job.raw(), child.as_raw_handle() as _) } != 0;
        let (_from_job, from_job) = listener.accept().map_err(|e| e.to_string())?;
        let in_job = attribution.check(from_job, broker, Some(&header));
        let in_job_no_token = attribution.check(from_job, broker, None);
        let _ = child.kill();
        let _ = child.wait();

        let outside = attribution.check("10.0.0.1:5000".parse().unwrap(), broker, Some(&header));
        let ok = assigned
            && matches!(not_in_job, Err(Refusal::NotInJob(_)))
            && no_token == Err(Refusal::Token)
            && wrong == Err(Refusal::Token)
            && in_job == Ok(child.id())
            && in_job_no_token == Err(Refusal::Token)
            && outside == Err(Refusal::NotLoopback)
            && attribution.token_matches(Some(&header));
        let detail = format!("assigned {assigned}; this process {not_in_job:?}; no token {no_token:?}; wrong {wrong:?}; in Job {in_job:?} (pid {}); in Job no token {in_job_no_token:?}; not loopback {outside:?}", child.id());
        if ok {
            Ok(detail)
        } else {
            Err(detail)
        }
    }

    fn base64(bytes: &[u8]) -> String {
        const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::new();
        for chunk in bytes.chunks(3) {
            let n = (u32::from(chunk[0]) << 16) | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8) | u32::from(*chunk.get(2).unwrap_or(&0));
            for i in 0..4 {
                out.push(if i <= chunk.len() { TABLE[(n >> (18 - 6 * i)) as usize & 63] as char } else { '=' });
            }
        }
        out
    }

    /// What a run would do to keep its profile from being deleted, done from
    /// inside one (this program again: `hostile keys|unkey|rekey|folders …`).
    mod hostile {
        use super::*;
        use std::os::windows::ffi::OsStrExt;
        use std::os::windows::fs::OpenOptionsExt;
        use std::path::Path;
        use std::ptr::{null, null_mut};

        use windows_sys::Win32::Foundation::{GetLastError, HANDLE};
        use windows_sys::Win32::Security::Authorization::ConvertStringSecurityDescriptorToSecurityDescriptorW;
        use windows_sys::Win32::Security::{SetFileSecurityW, DACL_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR};
        use windows_sys::Win32::System::Registry::{RegCloseKey, RegCreateKeyExW, RegDeleteTreeW, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_CREATE_LINK, KEY_CREATE_SUB_KEY, KEY_READ, KEY_SET_VALUE};
        use windows_sys::Win32::System::IO::DeviceIoControl;

        const KEYS: &str = r"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppContainer";
        const WRITE_DAC: u32 = 0x4_0000;
        const WRITE_OWNER: u32 = 0x8_0000;
        /// Each a folder that is not empty: no entry, everyone denied, and
        /// the owner denied, which takes from him the right to undo it.
        const LISTS: [(&str, &str); 3] = [("shut", "D:P"), ("denied", "D:(D;OICI;FA;;;WD)"), ("owner", "D:P(D;;FA;;;S-1-3-4)")];
        /// Past the most places kept for what cannot be deleted.
        const MANY: usize = 33;

        fn wide(text: &std::ffi::OsStr) -> Vec<u16> {
            text.encode_wide().chain([0]).collect()
        }

        fn last() -> u32 {
            // SAFETY: reads this thread's last error code.
            unsafe { GetLastError() }
        }

        /// Inside: says what each try came to; the caller judges.
        pub fn child(args: &[OsString]) -> i32 {
            let what = args[0].to_string_lossy();
            for at in &args[1..] {
                match &*what {
                    "keys" => keys(at),
                    "unkey" => unkey(at),
                    "rekey" => rekey(at),
                    _ => folders_in(Path::new(at)),
                }
            }
            0
        }

        fn keys(at: &std::ffi::OsStr) {
            let open = |access: u32| {
                let mut key: HKEY = null_mut();
                // SAFETY: a NUL-ended path; the key given is closed below.
                let error = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, wide(at).as_ptr(), 0, access, &mut key) };
                (error, key)
            };
            for (name, access) in [("subkey", KEY_CREATE_SUB_KEY), ("link", KEY_CREATE_LINK), ("list", WRITE_DAC), ("owner", WRITE_OWNER)] {
                println!("{name}={}", open(access).0);
            }
            println!("read={} value={}", open(KEY_READ).0, open(KEY_SET_VALUE).0);
            // And with what it is let open it for.
            let (error, key) = open(KEY_READ);
            if error == 0 {
                let name = wide("planted".as_ref());
                let mut made: HKEY = null_mut();
                // SAFETY: an open key and a NUL-ended name.
                println!("made={}", unsafe { RegCreateKeyExW(key, name.as_ptr(), 0, null(), 0, KEY_READ, null(), &mut made, null_mut()) });
                // SAFETY: the key opened above.
                unsafe { RegCloseKey(key) };
            }
        }

        /// What deleting the key and all in it came to, and whether it is
        /// still there.
        fn unkey(at: &std::ffi::OsStr) {
            // SAFETY: a NUL-ended path under a key always open.
            let deleted = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, wide(at).as_ptr()) };
            println!("deleted={deleted} there={}", is_there(at));
        }

        /// What making the key came to, and whether it is there then.
        fn rekey(at: &std::ffi::OsStr) {
            let mut made: HKEY = null_mut();
            // SAFETY: a NUL-ended path under a key always open; the key given
            // is closed.
            let error = unsafe { RegCreateKeyExW(HKEY_CURRENT_USER, wide(at).as_ptr(), 0, null(), 0, KEY_READ, null(), &mut made, null_mut()) };
            if error == 0 {
                // SAFETY: the key just given.
                unsafe { RegCloseKey(made) };
            }
            println!("remade={error} there={}", is_there(at));
        }

        fn is_there(at: &std::ffi::OsStr) -> bool {
            let mut key: HKEY = null_mut();
            // SAFETY: a NUL-ended path; the key given is closed.
            unsafe {
                let error = RegOpenKeyExW(HKEY_CURRENT_USER, wide(at).as_ptr(), 0, KEY_READ, &mut key);
                if error == 0 {
                    RegCloseKey(key);
                }
                // Anything else than "not found": there, and refused.
                error != 2 && error != 3
            }
        }

        fn folders_in(at: &Path) {
            for (name, sddl) in LISTS {
                fill(&at.join(name));
                println!("{name}={}", give(&at.join(name), sddl));
            }
            // More of the last than are ever kept, by one run.
            for n in 0..MANY {
                let name = format!("owner-{n}");
                fill(&at.join(&name));
                println!("{name}={}", give(&at.join(&name), LISTS[2].1));
            }
            // One shut inside a folder with a tag that stands for nothing
            // elsewhere and says it may hold files.
            let tagged = at.join("tagged");
            fill(&tagged.join("shut"));
            println!("tagged-shut={} tagged={}", give(&tagged.join("shut"), "D:P"), tag(&tagged));
        }

        fn fill(at: &Path) {
            std::fs::create_dir_all(at.join("in")).unwrap();
            std::fs::write(at.join("in").join("f.txt"), "x").unwrap();
        }

        fn give(at: &Path, sddl: &str) -> u32 {
            let mut list: PSECURITY_DESCRIPTOR = null_mut();
            let info = DACL_SECURITY_INFORMATION | if sddl.starts_with("D:P") { PROTECTED_DACL_SECURITY_INFORMATION } else { 0 };
            // SAFETY: NUL-ended strings; the descriptor is left to the
            // process's end.
            unsafe {
                if ConvertStringSecurityDescriptorToSecurityDescriptorW(wide(sddl.as_ref()).as_ptr(), 1, &mut list, null_mut()) == 0 || SetFileSecurityW(wide(at.as_os_str()).as_ptr(), info, list) == 0 {
                    return last();
                }
            }
            0
        }

        fn tag(at: &Path) -> u32 {
            /// `FSCTL_SET_REPARSE_POINT` (winioctl.h), and what opens a
            /// folder as itself.
            const SET_REPARSE_POINT: u32 = 0x0009_00A4;
            const FOLDER_ITSELF: u32 = 0x0200_0000 | 0x0020_0000;
            // The tag, the length of its data, a GUID, the data.
            let tag: [u32; 7] = [0x1000_1234, 4, 0x5049_4C4C, 0x4A5B_1234, 0x8D7C_6B5A, 0x1122_3344, 7];
            let held = std::fs::OpenOptions::new().write(true).custom_flags(FOLDER_ITSELF).open(at).unwrap();
            let mut given = 0u32;
            // SAFETY: an open handle and a buffer as long as said.
            if unsafe { DeviceIoControl(held.as_raw_handle() as HANDLE, SET_REPARSE_POINT, tag.as_ptr().cast(), std::mem::size_of_val(&tag) as u32, null_mut(), 0, &mut given, null_mut()) } == 0 {
                return last();
            }
            0
        }

        fn system32() -> PathBuf {
            PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into())).join("System32")
        }

        /// `program args` in the container: what it said.
        fn inside(profile: &Profile, program: &Path, args: &[&str]) -> Result<String, String> {
            // A folder every container may read.
            let mut launch = Launch::new(program, system32());
            launch.args = args.iter().map(OsString::from).collect();
            launch.env = base_env();
            launch.stdout = Stdio::Piped;
            let mut run = appcontainer::spawn(profile, &launch).map_err(|e| e.to_string())?;
            let mut said = String::new();
            let mut out = run.stdout.take().ok_or("no output")?;
            let read = std::thread::spawn(move || out.read_to_string(&mut said).map(|_| said));
            let code = run.wait(Some(Duration::from_secs(30))).map_err(|e| e.to_string())?;
            let _ = run.kill();
            let said = read.join().map_err(|_| "not read")?.map_err(|e| e.to_string())?;
            if code == Some(0) { Ok(said) } else { Err(format!("{}: exit {code:?}: {said}", program.display())) }
        }

        fn this(profile: &Profile, args: &[&str]) -> Result<String, String> {
            let (dir, exe) = scratch(profile)?;
            let said = inside(profile, &exe, args);
            let _ = std::fs::remove_dir_all(dir);
            said
        }

        pub fn registry() -> Result<String, String> {
            with_profile("keys", |profile| {
                let at = [format!(r"{KEYS}\Storage\{}", profile.name().to_ascii_lowercase()), format!(r"{KEYS}\Storage\{}\Children", profile.name().to_ascii_lowercase()), format!(r"{KEYS}\Mappings\{}\Children", profile.sid())];
                let said = this(profile, &["hostile", "keys", &at[0], &at[1], &at[2]])?;
                for refused in ["subkey=5", "link=5", "list=5", "owner=5", "made=5"] {
                    if crate::times_said(&said, refused) != at.len() {
                        return Err(format!("not {refused} for each key: {said}"));
                    }
                }
                // What a run's programs need of it, they have.
                let system = system32();
                for (program, args) in [("cmd.exe", vec!["/d", "/c", "echo started"]), (r"WindowsPowerShell\v1.0\powershell.exe", vec!["-NoProfile", "-NonInteractive", "-Command", "Write-Output started"])] {
                    if !inside(profile, &system.join(program), &args)?.contains("started") {
                        return Err(format!("{program} does not start"));
                    }
                }
                inside(profile, &system.join("curl.exe"), &["--version"])?;
                // Node, which most integrations' programs run on, where it is: a
                // copy, as its own folder may let no container read it.
                let installed = Path::new(r"C:\Program Files\nodejs\node.exe");
                let node = if installed.exists() {
                    let (dir, exe) = scratch(profile)?;
                    let copy = exe.with_file_name("node.exe");
                    let said = std::fs::copy(installed, &copy).map_err(|e| e.to_string()).and_then(|_| inside(profile, &copy, &["-e", "console.log('started')"]));
                    let _ = std::fs::remove_dir_all(dir);
                    if !said?.contains("started") {
                        return Err("Node does not start".into());
                    }
                    "so does Node"
                } else {
                    "Node is not installed here"
                };
                Ok(format!("subkeys, links, lists and owners refused on every key; cmd, PowerShell and curl start; {node}"))
            })
        }

        /// W1 Review 2 R-2: whichever of its profile's keys a run deletes, the
        /// profile is found again, deleted and made afresh after it.
        pub fn unkeyed() -> Result<String, String> {
            // Of the keys below; the last is no container's to delete.
            const TAKEN: [&[usize]; 6] = [&[0], &[1], &[2], &[0, 2], &[1, 2], &[0, 1, 2, 3]];
            let mut said = Vec::new();
            for taken in TAKEN {
                said.push(unkeyed_of(taken).map_err(|e| format!("keys {taken:?}: {e}"))?);
            }
            Ok(said.join("; "))
        }

        fn unkeyed_of(taken: &[usize]) -> Result<String, String> {
            let name = format!("Pill.Probe.unkeyed-{}", nonce());
            let made = || Profile::ensure(&name, "probe", "unkeyed").map_err(|e| format!("ensure: {e}"));
            let deleted = || {
                let mut aside = None;
                let done = Profile::delete_within(&name, &mut appcontainer::Patience::new(), &mut aside).map_err(|e| format!("delete: {e}"));
                if aside.is_some() { Err(format!("moved away: {aside:?}")) } else { done }
            };
            let low = name.to_ascii_lowercase();
            // First deleted as the run left it, then found again before that.
            let mut after = String::new();
            for found_again in [false, true] {
                let profile = made()?;
                let at = [format!(r"{KEYS}\Storage\{low}\Children"), format!(r"{KEYS}\Storage\{low}"), format!(r"{KEYS}\Mappings\{}\Children", profile.sid()), format!(r"{KEYS}\Mappings\{}", profile.sid())];
                let there = || at.iter().map(|at| if is_there(at.as_ref()) { "there" } else { "gone" }).collect::<Vec<_>>().join(" ");
                if there() != "there there there there" {
                    return Err(format!("not all of its keys are there: {}: proves nothing", there()));
                }
                let mut args = vec!["hostile", "unkey"];
                args.extend(taken.iter().map(|key| at[*key].as_str()));
                this(&profile, &args)?;
                after = there();
                if !after.contains("gone") || !after.ends_with("there") {
                    return Err(format!("the run left them {after}: proves nothing"));
                }
                if found_again {
                    made().map_err(|e| format!("after a run left its keys {after}: {e}"))?;
                }
                deleted().map_err(|e| format!("after a run left its keys {after} (found again: {found_again}): {e}"))?;
                if there() != "gone gone gone gone" {
                    return Err(format!("deleted, and {}", there()));
                }
            }
            made()?;
            deleted()?;
            Ok(format!("left {after}"))
        }

        /// Residual `#58441` M-f: a run deletes `Mappings\<sid>\Children`, and
        /// its profile is found again with no deletion between. Whether the key
        /// is there then or not, no later run makes it, nor a key in it.
        pub fn rekeyed() -> Result<String, String> {
            with_profile("rekeyed", |profile| {
                let children = format!(r"{KEYS}\Mappings\{}\Children", profile.sid());
                this(profile, &["hostile", "unkey", &children])?;
                if is_there(children.as_ref()) {
                    return Err("the run did not delete it: proves nothing".into());
                }
                let again = Profile::ensure(profile.name(), "probe", "rekeyed").map_err(|e| format!("ensure: {e}"))?;
                if again.sid() != profile.sid() {
                    return Err(format!("another SID: {} / {}", again.sid(), profile.sid()));
                }
                let there = is_there(children.as_ref());
                if there {
                    let said = this(&again, &["hostile", "keys", &children])?;
                    for refused in ["subkey=5", "link=5", "list=5", "owner=5", "made=5"] {
                        if crate::times_said(&said, refused) != 1 {
                            return Err(format!("made again by Windows, and not {refused}: {said}"));
                        }
                    }
                } else {
                    let said = this(&again, &["hostile", "rekey", &children])?;
                    if !said.contains("remade=5 there=false") || is_there(children.as_ref()) {
                        return Err(format!("the run could make it again: {said}"));
                    }
                }
                Ok(format!("once found again the key is {}, and no run's to make", if there { "there, held" } else { "not there" }))
            })
        }

        pub fn folders() -> Result<String, String> {
            let name = format!("Pill.Probe.shut-{}", nonce());
            let profile = Profile::ensure(&name, "probe", "folders").map_err(|e| e.to_string())?;
            let ac = appcontainer::known_folder(appcontainer::KnownFolder::LocalAppData).map_err(|e| e.to_string())?.join("Packages").join(&name).join("AC");
            let said = this(&profile, &["hostile", "folders", &ac.display().to_string()])?;
            if said.split_whitespace().any(|word| !word.ends_with("=0")) {
                return Err(format!("not all of it could be made: {said}"));
            }
            for shut in ["shut", "denied", "owner"] {
                if !std::fs::read_dir(ac.join(shut)).is_err_and(|e| e.kind() == std::io::ErrorKind::PermissionDenied) {
                    return Err(format!("{shut} is not shut to this user: proves nothing"));
                }
            }
            let mut aside = None;
            Profile::delete_within(&name, &mut appcontainer::Patience::new(), &mut aside).map_err(|e| e.to_string())?;
            if ac.exists() || !appcontainer::profiles(&name).map_err(|e| e.to_string())?.is_empty() {
                return Err("the profile is still there".into());
            }
            // The owner's alone this user cannot delete: all in one place.
            let aside = aside.ok_or("nothing was moved away")?;
            let moved = std::fs::read_dir(&aside).map_err(|e| e.to_string())?.count();
            if moved != MANY + 1 {
                return Err(format!("{moved} moved to {}", aside.display()));
            }
            Ok(format!("deleted; {moved} LEFT for an administrator to delete, in {}", aside.display()))
        }
    }
}
