//! The text on this machine's clipboard, read for the owner who asked for it
//! by a control of theirs ([`pill_proto::terminal::HubTerminalFrame::ClipboardRead`]).
//! Nothing a terminal prints ever comes here: a program's own question for
//! the clipboard (OSC 52 `?`) is answered by nobody.
//!
//! - The system's own tool, started by its arguments with no shell between,
//!   no input. What it says on its error stream only tells an empty clipboard
//!   from none ([`says_empty`]).
//! - [`TERMINAL_CLIPBOARD_WAIT_MS`] at most, then it is killed with whatever
//!   it started; [`TERMINAL_CLIPBOARD_MOST`] bytes at most, more refused
//!   whole.
//! - A refusal is one of the wire's own fixed reasons, never the tool's
//!   words. The text itself is in no log.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use pill_proto::terminal::{TERMINAL_CLIPBOARD_DID_NOT_ANSWER, TERMINAL_CLIPBOARD_EMPTY, TERMINAL_CLIPBOARD_MOST, TERMINAL_CLIPBOARD_TOO_LARGE, TERMINAL_CLIPBOARD_UNAVAILABLE, TERMINAL_CLIPBOARD_WAIT_MS};
use tokio::io::AsyncReadExt as _;

/// One way to read the clipboard: a program and its arguments.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Tool {
    program: PathBuf,
    args: Vec<&'static str>,
}

impl Tool {
    fn new(program: impl Into<PathBuf>, args: &[&'static str]) -> Tool {
        Tool { program: program.into(), args: args.to_vec() }
    }

    /// To be run: by its whole path as it is; by its name alone, one of the
    /// system's own, found in the absolute entries of `search` (a `PATH`).
    /// Never one in the folder the node stands in: what it says is taken for
    /// the owner's clipboard.
    fn command(&self, search: &OsStr) -> std::process::Command {
        let mut command = match self.program.to_str() {
            Some(name) if !self.program.is_absolute() => pill_git_confine::system_program(name, search),
            _ => std::process::Command::new(&self.program),
        };
        command.args(&self.args);
        command
    }
}

/// What reads the clipboard of a `os` whose environment is `env`, first
/// choice first: none where there is no desktop to have one.
fn tools(os: &str, env: impl Fn(&str) -> Option<OsString>) -> Vec<Tool> {
    let set = |name: &str| env(name).filter(|value| !value.is_empty());
    match os {
        "macos" => vec![Tool::new("/usr/bin/pbpaste", &[])],
        "windows" => {
            // The system's own, by its whole path: a bare name is looked for
            // in the folder this runs in first. In UTF-8, and with no line
            // end of PowerShell's own.
            const READ: &str = "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false; [Console]::Out.Write((Get-Clipboard -Raw))";
            let root = set("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
            let program = Path::new(&root).join("System32").join("WindowsPowerShell").join("v1.0").join("powershell.exe");
            vec![Tool::new(program, &["-NoProfile", "-NonInteractive", "-Command", READ])]
        }
        _ => {
            let mut tools = Vec::new();
            if set("WAYLAND_DISPLAY").is_some() {
                tools.push(Tool::new("wl-paste", &["--no-newline"]));
            }
            if set("DISPLAY").is_some() {
                tools.push(Tool::new("xclip", &["-selection", "clipboard", "-o"]));
                tools.push(Tool::new("xsel", &["--clipboard", "--output"]));
            }
            tools
        }
    }
}

/// The text on this machine's clipboard.
pub async fn read() -> Result<String, String> {
    let tools = tools(std::env::consts::OS, |name| std::env::var_os(name));
    let search = std::env::var_os("PATH").unwrap_or_default();
    match tokio::time::timeout(Duration::from_millis(TERMINAL_CLIPBOARD_WAIT_MS), read_in(&tools, &search)).await {
        Ok(read) => read.map_err(str::to_owned),
        // Dropped as it waited: the tool is killed with it ([`Running`]).
        Err(_) => Err(TERMINAL_CLIPBOARD_DID_NOT_ANSWER.to_owned()),
    }
}

/// A tool as it runs: killed, with whatever it started, once this goes.
struct Running(tokio::process::Child);

impl Drop for Running {
    fn drop(&mut self) {
        // None once it has been waited for: its number may be another's now.
        if self.0.id().is_some() {
            crate::connections::kill_group(self.0.id());
            let _ = self.0.start_kill();
        }
    }
}

/// The clipboard by the first of `tools` this machine has, one named without
/// its folder looked for in `search` (a `PATH`).
async fn read_in(tools: &[Tool], search: &OsStr) -> Result<String, &'static str> {
    for tool in tools {
        // Off this task's thread: an entry of `PATH` on a network mount that
        // hangs holds up neither it nor the time given.
        let (tool, search) = (tool.clone(), search.to_owned());
        let Ok(command) = tokio::task::spawn_blocking(move || tool.command(&search)).await else { return Err(TERMINAL_CLIPBOARD_UNAVAILABLE) };
        let mut command = tokio::process::Command::from(command);
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        // `pbpaste` says its text in the locale's encoding, and a service has
        // none: without this every accent is a `?`.
        #[cfg(target_os = "macos")]
        command.env("LC_ALL", "en_US.UTF-8");
        #[cfg(unix)]
        command.process_group(0);
        #[cfg(windows)]
        command.creation_flags(pill_platform::process::windows::CREATE_NO_WINDOW);
        let mut running = match crate::process::with_spawn_lock(|| command.spawn()) {
            Ok(child) => Running(child),
            // Not on this machine: the next.
            Err(_) => continue,
        };
        let (Some(stdout), Some(stderr)) = (running.0.stdout.take(), running.0.stderr.take()) else { return Err(TERMINAL_CLIPBOARD_UNAVAILABLE) };
        let text = async move {
            let mut bytes = Vec::new();
            // One byte past the most says there is more: it is killed, the
            // rest unread.
            let read = stdout.take(TERMINAL_CLIPBOARD_MOST as u64 + 1).read_to_end(&mut bytes).await;
            match read {
                Ok(_) if bytes.len() > TERMINAL_CLIPBOARD_MOST => Err(TERMINAL_CLIPBOARD_TOO_LARGE),
                Ok(_) => Ok(bytes),
                Err(_) => Err(TERMINAL_CLIPBOARD_UNAVAILABLE),
            }
        };
        let words = async move {
            let mut words = Vec::new();
            let _ = stderr.take(ERROR_WORDS_MOST).read_to_end(&mut words).await;
            Ok::<_, &'static str>(words)
        };
        let (bytes, words) = tokio::try_join!(text, words)?;
        return match running.0.wait().await {
            Ok(status) if status.success() => text_of(bytes),
            Ok(_) if says_empty(&words) => Err(TERMINAL_CLIPBOARD_EMPTY),
            _ => Err(TERMINAL_CLIPBOARD_UNAVAILABLE),
        };
    }
    Err(TERMINAL_CLIPBOARD_UNAVAILABLE)
}

/// The most of a tool's error stream looked at.
const ERROR_WORDS_MOST: u64 = 4 * 1024;

/// Whether a tool that failed did so because the clipboard holds no text
/// (`wl-paste` and `xclip` end with 1 for that as for a desktop they can't
/// reach): their own words for it, looked for and never passed on.
fn says_empty(words: &[u8]) -> bool {
    let words = String::from_utf8_lossy(words);
    ["Nothing is copied", "No selection", "No suitable type of content copied", "target STRING not available", "target UTF8_STRING not available"].iter().any(|empty| words.contains(empty))
}

/// What was read, as text: a picture, or anything else that is no UTF-8, is
/// no text.
fn text_of(bytes: Vec<u8>) -> Result<String, &'static str> {
    String::from_utf8(bytes).ok().filter(|text| !text.is_empty()).ok_or(TERMINAL_CLIPBOARD_EMPTY)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(os: &str, set: &[(&str, &str)]) -> Vec<(String, Vec<&'static str>)> {
        let env = |name: &str| set.iter().find(|(of, _)| *of == name).map(|(_, value)| OsString::from(value));
        tools(os, env).into_iter().map(|tool| (tool.program.to_string_lossy().into_owned(), tool.args)).collect()
    }

    #[test]
    fn each_system_is_read_by_its_own_tool_and_a_headless_one_by_none() {
        let wl = ("wl-paste".to_owned(), vec!["--no-newline"]);
        let xclip = ("xclip".to_owned(), vec!["-selection", "clipboard", "-o"]);
        let xsel = ("xsel".to_owned(), vec!["--clipboard", "--output"]);
        assert_eq!(names("macos", &[]), [("/usr/bin/pbpaste".to_owned(), vec![])]);
        assert_eq!(names("linux", &[]), []);
        assert_eq!(names("linux", &[("DISPLAY", ""), ("WAYLAND_DISPLAY", "")]), []);
        assert_eq!(names("linux", &[("DISPLAY", ":0")]), [xclip.clone(), xsel.clone()]);
        assert_eq!(names("linux", &[("WAYLAND_DISPLAY", "wayland-0")]), std::slice::from_ref(&wl));
        assert_eq!(names("linux", &[("WAYLAND_DISPLAY", "wayland-0"), ("DISPLAY", ":0")]), [wl, xclip, xsel]);
        let windows = names("windows", &[("SystemRoot", "D:\\Windows")]);
        assert!(windows[0].0.starts_with("D:\\Windows") && windows[0].0.ends_with("powershell.exe"), "{windows:?}");
        assert_eq!(windows[0].1[..3], ["-NoProfile", "-NonInteractive", "-Command"]);
        assert!(windows[0].1[3].contains("Get-Clipboard -Raw"));
    }

    #[test]
    fn a_tools_words_only_tell_an_empty_clipboard_from_none() {
        for empty in ["Nothing is copied\n", "Error: target STRING not available\n"] {
            assert!(says_empty(empty.as_bytes()), "{empty}");
        }
        for none in ["Error: Can't open display: :9\n", "Failed to connect to a Wayland server", "", "\u{fffd}"] {
            assert!(!says_empty(none.as_bytes()), "{none}");
        }
    }

    /// [`read_in`] no `PATH`: for tools named by their whole paths.
    #[cfg(unix)]
    async fn read_with(tools: &[Tool]) -> Result<String, &'static str> {
        read_in(tools, OsStr::new("")).await
    }

    /// No tool is one planted in the folder the node stands in, by a `PATH`
    /// that has it.
    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn the_clipboard_is_read_by_no_tool_planted_in_the_current_folder() {
        use pill_git_confine::testing::write_program;
        // A folder of this process's own current one, so a relative entry names it.
        let name = format!("target/pill-clipboard-planted-{}", std::process::id());
        let planted = std::env::current_dir().unwrap().join(&name);
        let host = planted.join("host");
        let all = tools("linux", |name| Some(name.into()));
        assert_eq!(all.len(), 3);
        for tool in &all {
            let tool = tool.program.to_str().unwrap();
            write_program(&planted.join(tool), "printf planted");
            write_program(&host.join(tool), &format!("printf '%s ' {tool} \"$(pwd -P)\" \"$PATH\" \"$@\""));
        }
        let h = host.display();
        for tool in &all {
            let said = format!("{} / {h} {} ", tool.program.display(), tool.args.join(" "));
            for search in [format!("{name}:{h}"), format!("./{name}::{h}:.")] {
                assert_eq!(read_in(std::slice::from_ref(tool), OsStr::new(&search)).await, Ok(said.clone()), "{search}");
            }
            // With none of the system's, still not the planted one.
            assert_eq!(tool.command(OsStr::new(&name)).get_program(), Path::new("/usr/bin").join(&tool.program));
        }
        std::fs::remove_dir_all(&planted).unwrap();
    }

    /// A tool of the test's own: `/bin/sh` running `script`.
    #[cfg(unix)]
    fn sh(script: &'static str) -> Vec<Tool> {
        vec![Tool::new("/no/such/tool", &[]), Tool::new("/bin/sh", &["-c", script])]
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn text_is_read_whole_and_every_other_end_is_one_of_the_fixed_reasons() {
        // The first tool is not on this machine: the next is asked.
        assert_eq!(read_with(&sh("printf 'one\\n\\303\\251 two\\n'")).await, Ok("one\n\u{e9} two\n".to_owned()));
        assert_eq!(read_with(&sh("true")).await, Err(TERMINAL_CLIPBOARD_EMPTY));
        assert_eq!(read_with(&sh("printf '\\211PNG\\377'")).await, Err(TERMINAL_CLIPBOARD_EMPTY), "a picture is no text");
        assert_eq!(read_with(&sh("echo 'Nothing is copied' >&2; exit 1")).await, Err(TERMINAL_CLIPBOARD_EMPTY));
        assert_eq!(read_with(&sh("echo \"Error: Can't open display: secret\" >&2; exit 1")).await, Err(TERMINAL_CLIPBOARD_UNAVAILABLE));
        assert_eq!(read_with(&sh("printf 'half'; exit 3")).await, Err(TERMINAL_CLIPBOARD_UNAVAILABLE), "a failure's output is no clipboard");
        assert_eq!(read_with(&[]).await, Err(TERMINAL_CLIPBOARD_UNAVAILABLE));
        assert_eq!(read_with(&[Tool::new("/no/such/tool", &[])]).await, Err(TERMINAL_CLIPBOARD_UNAVAILABLE));
        // A tool that says much on its error stream is not held up by it.
        assert_eq!(read_with(&sh("head -c 300000 /dev/zero >&2; printf ok")).await, Ok("ok".to_owned()));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_mebibyte_is_read_and_a_byte_more_is_refused_and_killed() {
        let most = read_with(&sh("head -c 1048576 /dev/zero | tr '\\0' x")).await.unwrap();
        assert_eq!(most.len(), TERMINAL_CLIPBOARD_MOST);
        assert_eq!(read_with(&sh("head -c 1048577 /dev/zero | tr '\\0' x")).await, Err(TERMINAL_CLIPBOARD_TOO_LARGE));
        // One that never ends its text is not waited for.
        let endless = tokio::time::timeout(Duration::from_secs(20), read_with(&sh("while :; do echo xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx; done"))).await;
        assert_eq!(endless.expect("an endless clipboard was waited for"), Err(TERMINAL_CLIPBOARD_TOO_LARGE));
    }

    /// Given up on, the tool and what it started are killed: none is left
    /// behind to hold the desktop's clipboard.
    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn a_tool_given_up_on_is_killed_with_what_it_started() {
        const MARK: &str = "7203.25519";
        let running = || {
            std::fs::read_dir("/proc").unwrap().flatten().filter(|entry| std::fs::read(entry.path().join("cmdline")).is_ok_and(|line| line.windows(MARK.len()).any(|at| at == MARK.as_bytes()) && line.starts_with(b"sleep"))).count()
        };
        let waited = tokio::time::timeout(Duration::from_millis(700), read_with(&sh("sleep 7203.25519 & sleep 7203.25519"))).await;
        assert!(waited.is_err(), "it answered: {waited:?}");
        let began = std::time::Instant::now();
        while running() > 0 {
            assert!(began.elapsed() < Duration::from_secs(10), "{} left behind", running());
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }
}
