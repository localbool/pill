//! Pseudo-terminals: a program that wants a terminal (a shell, an agent's
//! TUI) runs in one the node or the shim holds, resized as the viewer is.
//!
//! - Unix: `openpty`, `setsid` and `TIOCSCTTY`, `TIOCSWINSZ` to resize.
//! - Windows ([`windows`], W1e): ConPTY (`CreatePseudoConsole`,
//!   `ResizePseudoConsole`) or pipes, each child in a kill-on-close Job of
//!   its own; plain `std` and `windows-sys` (the shim links this lean, so
//!   neither the engine's terminals nor the harness's process code).
//!
//! The command-line helpers here ([`quote_arg`], [`batch_safe`],
//! [`plain_dir`]) are plain text, the same on every system, so their tests
//! run everywhere.

use std::io;

use crate::PlatformCapability;

#[cfg(windows)]
pub mod windows;

/// A terminal's size in character cells.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct TerminalSize {
    pub rows: u16,
    pub cols: u16,
}

/// A program running in a pseudo-terminal.
pub trait TerminalSession {
    /// This backend's capability (held under [`capability()`]).
    fn capability(&self) -> PlatformCapability;

    /// The program's process id.
    fn process_id(&self) -> u32;

    /// The terminal's size now.
    fn size(&self) -> TerminalSize;

    /// Resizes the terminal; the program is told.
    fn resize(&mut self, size: TerminalSize) -> io::Result<()>;
}

/// This build's ceiling for pseudo-terminals on this OS.
pub fn capability() -> PlatformCapability {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        PlatformCapability::Available
    }
    #[cfg(windows)]
    {
        PlatformCapability::Available
    }
    #[cfg(all(unix, not(any(target_os = "macos", target_os = "linux"))))]
    {
        crate::not_on_this_unix("pseudo-terminals")
    }
    #[cfg(not(any(unix, windows)))]
    {
        PlatformCapability::unavailable("pseudo-terminals are built for Unix and Windows only")
    }
}

/// One argument as Windows' C runtime splits a command line back
/// (`CommandLineToArgvW`), appended to `out` (UTF-16 units): as it is when
/// it has no space, tab, newline or quote and is not empty; else quoted,
/// each quote escaped and the backslashes before a quote (or the end)
/// doubled.
pub fn quote_arg(arg: &[u16], out: &mut Vec<u16>) {
    let special = |u: &u16| matches!(*u, 0x20 | 0x09 | 0x0A | 0x0B | 0x22);
    if !arg.is_empty() && !arg.iter().any(special) {
        out.extend_from_slice(arg);
        return;
    }
    out.push(0x22);
    let mut backslashes = 0usize;
    for &unit in arg {
        match unit {
            0x5C => backslashes += 1,
            0x22 => {
                out.extend(std::iter::repeat_n(0x5Cu16, backslashes * 2 + 1));
                out.push(0x22);
                backslashes = 0;
            }
            _ => {
                out.extend(std::iter::repeat_n(0x5Cu16, backslashes));
                out.push(unit);
                backslashes = 0;
            }
        }
    }
    out.extend(std::iter::repeat_n(0x5Cu16, backslashes * 2));
    out.push(0x22);
}

/// A program's path as the first word of a command line: quoted when it
/// holds a space or tab (a path holds no quote: refused).
pub fn quote_program(program: &[u16], out: &mut Vec<u16>) -> io::Result<()> {
    if program.contains(&0x22) || program.contains(&0) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "a program's path with a quote or NUL in it"));
    }
    if program.iter().any(|u| matches!(*u, 0x20 | 0x09)) || program.is_empty() {
        out.push(0x22);
        out.extend_from_slice(program);
        out.push(0x22);
    } else {
        out.extend_from_slice(program);
    }
    Ok(())
}

/// A command line for `program` and `args`, NUL-ended (an argument with a
/// NUL in it is refused).
#[cfg(windows)]
pub fn command_line(program: &std::ffi::OsStr, args: &[std::ffi::OsString]) -> io::Result<Vec<u16>> {
    use std::os::windows::ffi::OsStrExt;
    let mut line = Vec::new();
    quote_program(&program.encode_wide().collect::<Vec<u16>>(), &mut line)?;
    for arg in args {
        let units: Vec<u16> = arg.encode_wide().collect();
        if units.contains(&0) {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "an argument with a NUL in it"));
        }
        line.push(0x20);
        quote_arg(&units, &mut line);
    }
    line.push(0);
    Ok(line)
}

/// Whether `arg` may be given to a batch file run by `cmd.exe /d /s /c`
/// as it is: letters, digits and `-_.,:/\\=+@~#` and spaces, nothing
/// `cmd.exe` reads as its own (`%`, `!`, `^`, `&`, `|`, `<`, `>`, `(`,
/// `)`, quotes, newlines). Anything else is refused, never escaped: no
/// escaping holds against `cmd.exe` (BatBadBut).
pub fn batch_safe(arg: &std::ffi::OsStr) -> bool {
    arg.to_str().is_some_and(|text| text.chars().all(|c| c.is_alphanumeric() || " -_.,:/\\=+@~#".contains(c)))
}

/// Whether a program's file name is one Windows runs as it reads: no `:`
/// (a stream), no trailing dot or space (dropped, so `run.bat ` would run
/// `run.bat`), Unicode.
pub fn program_name_ok(name: &std::ffi::OsStr) -> bool {
    name.to_str().is_some_and(|text| !text.is_empty() && !text.contains(':') && !text.ends_with('.') && !text.ends_with(' '))
}

/// A folder as `CreateProcessW` takes it for a child's working folder:
/// `\\?\C:\…` as `C:\…`, `\\?\UNC\host\share` as `\\host\share`;
/// any other verbatim or device form (`\\?\Volume{…}`, `\\?\GLOBALROOT`,
/// `\\.\…`) refused.
pub fn plain_dir(path: &std::path::Path) -> io::Result<std::path::PathBuf> {
    let text = path.to_string_lossy();
    let refused = || io::Error::new(io::ErrorKind::InvalidInput, format!("{} is no folder a process may start in", path.display()));
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return Ok(std::path::PathBuf::from(format!(r"\\{rest}")));
    }
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        let bytes = rest.as_bytes();
        if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            return Ok(std::path::PathBuf::from(rest));
        }
        return Err(refused());
    }
    if text.starts_with(r"\\.\") || text.starts_with(r"\??\") {
        return Err(refused());
    }
    Ok(path.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn quoted(arg: &str) -> String {
        let mut out = Vec::new();
        quote_arg(&arg.encode_utf16().collect::<Vec<u16>>(), &mut out);
        String::from_utf16(&out).unwrap()
    }

    #[test]
    fn arguments_are_quoted_as_the_c_runtime_reads_them() {
        assert_eq!(quoted("plain"), "plain");
        assert_eq!(quoted(""), r#""""#);
        assert_eq!(quoted("two words"), r#""two words""#);
        assert_eq!(quoted(r#"say "hi""#), r#""say \"hi\"""#);
        assert_eq!(quoted(r"C:\dir with space\"), r#""C:\dir with space\\""#);
        assert_eq!(quoted(r#"a\"b"#), r#""a\\\"b""#);
        assert_eq!(quoted(r"no\quote\here"), r"no\quote\here");
    }

    #[test]
    fn a_program_is_quoted_when_spaced_and_refused_with_a_quote() {
        let program = |p: &str| {
            let mut out = Vec::new();
            quote_program(&p.encode_utf16().collect::<Vec<u16>>(), &mut out).map(|()| String::from_utf16(&out).unwrap())
        };
        assert_eq!(program(r"C:\Windows\cmd.exe").unwrap(), r"C:\Windows\cmd.exe");
        assert_eq!(program(r"C:\Program Files\x.exe").unwrap(), r#""C:\Program Files\x.exe""#);
        assert!(program(r#"C:\a"b.exe"#).is_err());
    }

    #[test]
    fn a_batch_file_takes_plain_arguments_alone() {
        for ok in ["--model", "claude-opus", r"C:\Users\ana\x.txt", "a b", "key=value", "@file", "v1.2.3"] {
            assert!(batch_safe(std::ffi::OsStr::new(ok)), "{ok}");
        }
        for bad in ["%PATH%", "a&b", "a|b", "a>b", "a<b", "a^b", "(x)", "\"q\"", "!x!", "a\nb"] {
            assert!(!batch_safe(std::ffi::OsStr::new(bad)), "{bad}");
        }
    }

    #[test]
    fn a_program_name_windows_would_read_another_way_is_refused() {
        for ok in ["cmd.exe", "run.bat", "say.cmd", "node", "a b.exe"] {
            assert!(program_name_ok(std::ffi::OsStr::new(ok)), "{ok}");
        }
        for bad in ["run.bat ", "run.bat.", "run.bat::$DATA", "run.exe:evil", "x.", "x ", ""] {
            assert!(!program_name_ok(std::ffi::OsStr::new(bad)), "{bad:?}");
        }
        // A batch file's own path is held to what cmd.exe reads plainly.
        assert!(batch_safe(std::ffi::OsStr::new(r"C:\Users\ana\bin\say.cmd")));
        for bad in [r"C:\a&b\say.cmd", r"C:\Program Files (x86)\say.cmd", r"C:\%TEMP%\say.cmd"] {
            assert!(!batch_safe(std::ffi::OsStr::new(bad)), "{bad}");
        }
    }

    #[test]
    fn a_working_folder_loses_its_verbatim_prefix() {
        let plain = |p: &str| plain_dir(std::path::Path::new(p)).map(|p| p.to_string_lossy().into_owned());
        assert_eq!(plain(r"\\?\C:\Users\ana").unwrap(), r"C:\Users\ana");
        assert_eq!(plain(r"\\?\UNC\host\share\x").unwrap(), r"\\host\share\x");
        assert_eq!(plain(r"C:\work").unwrap(), r"C:\work");
        for bad in [r"\\?\Volume{0000}\x", r"\\?\GLOBALROOT\Device\X", r"\\.\pipe\x", r"\??\C:\x"] {
            assert!(plain(bad).is_err(), "{bad}");
        }
    }
}
