//! An Agent Browser command line, read as its own CLI reads it (v0.45.0,
//! the catalog's pin: `cli/src/flags.rs`), for the hub and the node alike:
//! which session a run is of decides whose browser is shown.
//!
//! Its global flags are read anywhere before a lone `--`, after the command
//! too, and the last one given wins: `open x --session two` is a run of
//! `two`.

/// Its commands: what ends `--restore`'s optional value.
const COMMANDS: &[&str] = &[
    "open", "goto", "navigate", "back", "forward", "reload", "read", "click", "dblclick", "fill", "type", "hover", "focus", "check", "uncheck", "select", "drag", "upload", "download", "press", "key", "keydown", "keyup", "keyboard", "scroll",
    "scrollintoview", "scrollinto", "wait", "screenshot", "pdf", "snapshot", "eval", "close", "quit", "exit", "inspect", "auth", "confirm", "deny", "connect", "stream", "get", "is", "find", "mouse", "set", "network", "storage", "cookies", "tab",
    "window", "frame", "dialog", "trace", "profiler", "record", "console", "errors", "highlight", "clipboard", "state", "tap", "swipe", "device", "diff", "batch", "react", "vitals", "web-vitals", "a11y", "pushstate", "removeinitscript", "session",
    "mcp", "doctor", "install", "upgrade", "profiles", "skills", "dashboard", "plugin", "plugins", "chat", "webmcp", "flow",
];

/// Its global flags that take a value.
const VALUED: &[&str] = &[
    "--session",
    "--restore-save",
    "--restore-check-url",
    "--restore-check-text",
    "--restore-check-fn",
    "--namespace",
    "--headers",
    "--executable-path",
    "--cdp",
    "--cdp-headers",
    "--extension",
    "--init-script",
    "--enable",
    "--profile",
    "--state",
    "--proxy",
    "--proxy-bypass",
    "--args",
    "--user-agent",
    "-p",
    "--provider",
    "--device",
    "--session-name",
    "--color-scheme",
    "--download-path",
    "--max-output",
    "--allowed-domains",
    "--capture",
    "--action-policy",
    "--confirm-actions",
    "--config",
    "--engine",
    "--input-mode",
    "--screenshot-dir",
    "--screenshot-quality",
    "--screenshot-format",
    "--idle-timeout",
    "--ca-cert",
    "--model",
];

/// What an Agent Browser run is of.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct AgentBrowserCall<'a> {
    /// Its command (`open`): the first word that is no flag nor a flag's
    /// value.
    pub command: Option<&'a str>,
    pub session: Option<&'a str>,
    pub namespace: Option<&'a str>,
    /// `-p`, `--provider`: said here, it stands over the profile's.
    pub provider: Option<&'a str>,
    /// `--cdp`: a browser the caller names itself, no provider's.
    pub cdp: bool,
    /// `--debug`, as said. A command that says it otherwise than the
    /// session's daemon was started with restarts it, its browser lost.
    pub debug: Option<bool>,
    /// `--help` or `--version`: nothing is run.
    pub info: bool,
    /// Something in it may point it at a session not read here: a
    /// `--config` file, or a form of a flag its CLI does not take
    /// (`--session=x`).
    pub unsure: bool,
}

impl<'a> AgentBrowserCall<'a> {
    pub fn read(argv: &'a [String]) -> AgentBrowserCall<'a> {
        AgentBrowserCall::parted(argv).0
    }

    /// The words of `argv` that are its command's own: after it, and neither a
    /// global flag nor what one takes. Those of `batch` are command lines.
    /// Whatever is after a lone `--` is among them, and so is a word that
    /// starts as a flag does and has a space in it.
    pub fn said(argv: &'a [String]) -> Vec<&'a str> {
        AgentBrowserCall::parted(argv).1
    }

    fn parted(argv: &'a [String]) -> (AgentBrowserCall<'a>, Vec<&'a str>) {
        let mut said = Vec::new();
        let mut call = AgentBrowserCall::default();
        let mut words = argv.iter().map(String::as_str).peekable();
        while let Some(word) = words.next() {
            if word == "--" {
                said.extend(words);
                break;
            }
            // `wait --state visible` is the command's own.
            if word == "--state" && call.command == Some("wait") {
                continue;
            }
            if VALUED.contains(&word) {
                let value = words.next();
                match word {
                    "--session" => call.session = value.or(call.session),
                    "--namespace" => call.namespace = value.or(call.namespace),
                    "-p" | "--provider" => call.provider = value.or(call.provider),
                    "--cdp" => call.cdp = true,
                    "--config" => call.unsure = true,
                    _ => {}
                }
                continue;
            }
            if let Some(value) = word.strip_prefix("--provider=").or_else(|| word.strip_prefix("-p=")).or_else(|| word.strip_prefix("AGENT_BROWSER_PROVIDER=")) {
                (call.provider, call.unsure) = (Some(value), true);
                continue;
            }
            if let Some(value) = word.strip_prefix("--session=") {
                (call.session, call.unsure) = (Some(value), true);
                continue;
            }
            match word {
                "--restore" => {
                    if call.command.is_none() {
                        words.next_if(|next| !next.starts_with('-') && !COMMANDS.contains(next));
                    }
                }
                "--debug" => call.debug = Some(words.next_if(|next| matches!(*next, "true" | "false")) != Some("false")),
                "--help" | "-h" | "--version" | "-V" => call.info = true,
                _ if word.starts_with("--namespace=") || word.starts_with("--config=") || word.starts_with("--debug=") => call.unsure = true,
                _ if word.starts_with('-') && !word.contains(char::is_whitespace) => {}
                // The value of a switch (`--headed false`), never a command.
                "true" | "false" if call.command.is_none() => {}
                _ if call.command.is_some() => said.push(word),
                _ if word.starts_with('-') => {}
                _ => call.command = Some(word),
            }
        }
        (call, said)
    }

    /// The words that ask the same session's daemon for its browser's own
    /// address (`get cdp-url`), which never launches one; its CLI prints
    /// that address alone. None where it may be another session's.
    pub fn cdp_url_argv(&self) -> Option<Vec<String>> {
        if self.unsure {
            return None;
        }
        let debug = self.debug.map(|on| if on { "true" } else { "false" });
        let flags = [("--session", self.session), ("--namespace", self.namespace), ("--debug", debug), ("--json", Some("false"))];
        let said = flags.into_iter().filter_map(|(flag, value)| Some([flag, value?])).flatten();
        Some(said.chain(["get", "cdp-url"]).map(str::to_owned).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(line: &str) -> Vec<String> {
        line.split_whitespace().map(str::to_owned).collect()
    }

    #[test]
    fn a_command_line_is_read_as_its_own_cli_reads_it() {
        let read = |line: &str, want: (Option<&str>, Option<&str>, Option<&str>, Option<&str>)| {
            let argv = words(line);
            let call = AgentBrowserCall::read(&argv);
            assert_eq!((call.command, call.session, call.namespace, call.provider), want, "{line}");
        };
        read("snapshot", (Some("snapshot"), None, None, None));
        read("-p browser-use --session one open https://example.com", (Some("open"), Some("one"), None, Some("browser-use")));
        // The last one wins, after the command too.
        read("--session one open https://example.com --session two -p local", (Some("open"), Some("two"), None, Some("local")));
        read("-p browser-use --provider local open x", (Some("open"), None, None, Some("local")));
        // A flag's value is never the command.
        read("--namespace close --session-name open --profile read snapshot", (Some("snapshot"), None, Some("close"), None));
        read("--headed false --json open x", (Some("open"), None, None, None));
        read("--restore login-state open x", (Some("open"), None, None, None));
        read("--restore open x", (Some("open"), None, None, None));
        read("--state /tmp/auth.json wait --state visible", (Some("wait"), None, None, None));
        // Nothing past `--` is a flag.
        read("eval -- --session two -p browser-use", (Some("eval"), None, None, None));
        read("", (None, None, None, None));
        // One with no value says nothing.
        read("open x --session", (Some("open"), None, None, None));

        let flags = |line: &str| {
            let argv = words(line);
            let call = AgentBrowserCall::read(&argv);
            (call.cdp, call.info, call.unsure)
        };
        assert_eq!(flags("--cdp 9222 open x"), (true, false, false));
        assert_eq!(flags("-p browser-use --version"), (false, true, false));
        assert_eq!(flags("open -h"), (false, true, false));
        assert_eq!(flags("--user-agent --help open x"), (false, false, false), "a value");
        for unsure in ["--config a.json open x", "open x --session=two", "--namespace=a open x", "--provider=browser-use open x", "--debug=true open x"] {
            assert_eq!(flags(unsure), (false, false, true), "{unsure}");
        }
    }

    /// A command's own words are told from the global flags among them, and
    /// from what those take.
    #[test]
    fn a_commands_own_words_are_no_flags_nor_what_one_takes() {
        let said = |argv: &[&str]| {
            let argv: Vec<String> = argv.iter().map(|word| (*word).to_owned()).collect();
            AgentBrowserCall::said(&argv).join("|")
        };
        assert_eq!(said(&["--session", "batch", "batch", "open x", "--session", "two", "get url"]), "open x|get url");
        assert_eq!(said(&["batch", "--session", "two"]), "");
        assert_eq!(said(&["batch", "--bail", "--headers", "open x", "--json"]), "", "a value, whatever it looks like");
        assert_eq!(said(&["batch", "--bail open x", "-i"]), "--bail open x");
        assert_eq!(said(&["batch", "a", "--", "--session", "b"]), "a|--session|b");
        assert_eq!((said(&["open"]), said(&[]), said(&["--json"])), (String::new(), String::new(), String::new()));
    }

    #[test]
    fn a_sessions_browser_is_asked_for_by_the_flags_that_pick_its_daemon() {
        let asked = |line: &str| AgentBrowserCall::read(&words(line)).cdp_url_argv().map(|argv| argv.join(" "));
        assert_eq!(asked("-p browser-use open https://example.com").as_deref(), Some("--json false get cdp-url"), "neither its provider nor its command");
        assert_eq!(asked("--session one open x --namespace w --session two").as_deref(), Some("--session two --namespace w --json false get cdp-url"));
        // Said as the run said it, or its daemon would be started again.
        assert_eq!(asked("--debug open x").as_deref(), Some("--debug true --json false get cdp-url"));
        assert_eq!(asked("--debug open x --debug false").as_deref(), Some("--debug false --json false get cdp-url"));
        // A restore key picks no daemon.
        assert_eq!(asked("--session-name login open x").as_deref(), Some("--json false get cdp-url"));
        assert_eq!(asked("--config a.json open x"), None);
        assert_eq!(asked("open x --session=two"), None);
    }
}
