# Agent Browser: audit

| | |
|---|---|
| Upstream | https://github.com/vercel-labs/agent-browser (`agent-browser`, Rust) |
| License | `Apache-2.0` |
| Install | `github_release` v0.45.0 (latest at audit, 2026-11-25) |
| Sign-in | `none`; optional `BROWSER_USE_API_KEY` for Browser Use Cloud browsers |
| Audited | 2026-12-13, linux_x64 binary run in a sandbox (`--help`, `--version`, `install`, `upgrade`; its `AGENT_BROWSER_*`/`BROWSER_USE_*` variables read from the binary) |

## Pinned artifacts

Each file was downloaded and hashed in a clean cloud sandbox; every sum also matches the `digest` GitHub publishes for the asset. Bare binaries, so no `asset_pattern`.

| Platform | File | SHA-256 | Program |
|---|---|---|---|
| darwin_arm64 | `agent-browser-darwin-arm64` | `bdd665cddefcc61488e0ffe383d7aee33d47b7a6b5b36dc75ae10d1e827826f7` | the file itself (a bare binary) |
| darwin_x86_64 | `agent-browser-darwin-x64` | `4696167af4c90394c1cd1da78d461f39bd074d3e0d686ac57cf67b29e28b2171` | the file itself (a bare binary) |
| linux_x86_64 | `agent-browser-linux-x64` | `5eff2baaabb337ec728e4571ccfb228ad1fb6babce529fcaf7a6062fcdec6087` | the file itself (a bare binary) |
| linux_arm64 | `agent-browser-linux-arm64` | `dcdab91ae7ce8ee3bd6a189e3e5ce41b8f713e4b07c25cb18506b984960cd224` | the file itself (a bare binary) |

## Why this and not `browser-use`

The catalog picks agent-browser with the Browser Use Cloud provider over
`browser-use` v1.0, which runs a Python REPL on the host. agent-browser
is one Rust binary driving Chrome over CDP; with `-p browser-use` (or
`AGENT_BROWSER_PROVIDER`) it drives a remote Browser Use Cloud browser
using `BROWSER_USE_API_KEY`.

## Checks

- **Updates.** `AGENT_BROWSER_NO_VERSION_CHECK=1`; `upgrade` (detects
  npm, Homebrew or Cargo and updates itself) is blocked.
- **No listeners.** `stream` (live view over a local WebSocket port) and
  `dashboard` are blocked.
- **No plugins.** `plugin` and `plugins` are blocked (the whole trees).
  `plugin add|install <pkg>` writes `{command: "npx", args: ["-y", pkg]}`
  into the global config and spawns it at once for manifest discovery, and
  `plugin run` spawns it again (`cli/src/plugins.rs` at v0.45.0): unpinned
  `npx -y`, a launcher the contract bans, reachable from sandboxes through
  the hub.
- **Browser download.** `agent-browser install` fetches Chrome for Testing
  at setup; `install --with-deps` (short `-d`) runs the system package manager with
  sudo on Linux. `runtime.blocked_flags` refuses both under `install`, and
  the safety notes say so.
- **Telemetry.** None found in the binary's variables.
- **Uber depends on it:** `dev.pill.uber` signs in through this
  integration (`requires_integrations`).
- **Network.** `*.browser-use.com` for the cloud provider. A browser
  reaches whatever sites it is pointed at; that cannot be listed ahead.

## Residual risks

- `multi_profile: false`: the node keeps each profile's sockets apart
  (`AGENT_BROWSER_SOCKET_DIR`, below); on macOS its downloaded browsers and
  saved states still live in the person's `~/.agent-browser`.
- `eval` runs JavaScript inside the page (the browser's sandbox, not the
  node); it is part of the tool's purpose and left available.

## Blocked flags (`runtime.blocked_flags`)

The runner refuses these flags when a caller passes them, before anything starts: a one-letter flag inside any short-flag cluster (case-sensitive), a longer flag by its exact name before `=` in any ASCII case, and a scoped flag wherever its subcommand runs, also behind leading flags and after `--`. Pinned `runtime.args` and the runner's profile flag are never refused. A CLI's own aliases, abbreviated long flags, camelCase spellings and `@file` response files are matched only where they are listed here by name. `test_args`, `login_args` and triggers pass (`crates/plugin/tests/builtin_blocked_flags.rs`).

- `--with-deps` under `install`
- `-d` under `install`

v0.45.0 `cli/src/main.rs` reads `a == "--with-deps" || a == "-d"` for `install`, so both spellings are blocked under `install`.

## Sockets and temporary files (2026-12-26)

Each profile has one short private folder (`/var/tmp/pill-<uid>/<hash>`, `0700`) for its temporary files and, in `AGENT_BROWSER_SOCKET_DIR`, its service's sockets. The profile's own folder is too deep for either: Chrome's `SingletonSocket` went past the 107 bytes a Unix socket's path holds on Linux (`Socket path too long`). On macOS the sockets were in the person's `~/.agent-browser`, which a call from elsewhere may not touch (`File exists (os error 17)`).

A call from elsewhere has a folder of its own, never the one this machine's runs use: their browser is not confined, and whoever reaches its socket drives it.

Chrome's own profile, cookies in it, is in that temporary folder. It is part of Pill's own data as the profile's folder is: agents' file tools, readers and probes are refused all of `/var/tmp/pill-<uid>`.

**A call from another machine or a sandbox still opens no browser**, on macOS or Linux, by design. Checked on macOS with 0.45.0 under the call's Seatbelt rules: past the socket folder, its service may open no Unix socket (`network-bind`), and past that no program but `agent-browser` itself may run (`Failed to launch Chrome ... Operation not permitted`). On Linux the seccomp filter allows no `AF_UNIX` socket. `permissions.network` names `*.browser-use.com` alone besides. Such a call is told so. Opening it up would let a sandbox drive an unconfined browser on the member's machine (`file://`, its local network), which is the owner's to decide.

## No Read-only level (2026-12-27)

`runtime.capability_tiers` is Standard and Admin; Read-only is gone. Before this, a profile kept at Read-only clicked, filled in forms, ran scripts and saved files. The commands of v0.45.0 were gone through in its source (`cli/src/commands.rs`, `main.rs`, `read.rs`), and `read`, `get`, `snapshot`, `open`, `session`, `profiles` and `doctor` were run on the pinned linux-x64 binary (SHA-256 checked). No list of them makes a useful level that only reads:

- **There is nothing to read until a page is opened, and opening one is not a read.** This browser starts with no pages and no sign-ins. `open` sends a request to any address, the machine's own network included, and runs the page's scripts; a link can confirm, unsubscribe or delete.
- **`read` is no safer.** It fetches a page without a browser, but goes to any address with any `--headers`. `read http://127.0.0.1:8765/confirm?delete=1` sent that request and three more (`/confirm.md`, `/confirm/llms.txt`, `/llms.txt`), and left the service running.
- **Looking starts a browser.** `get url` and `snapshot` with nothing open each launched Chrome.
- **What can be read of a page someone else opened is theirs.** `cookies`, `storage`, `state`, `get value` and `network` print sign-ins and what was typed, and `get cdp-url` gives an address that drives the browser. `screenshot`, `pdf`, `download`, `trace`, `record` and `state save` write files.
- **Flags undo a list.** `--allow-file-access` with `open file:///etc/hostname` opened a file of the machine. `--cdp`, `--profile`, `--state`, `--executable-path`, `--args`, `--extension`, `--proxy`, `--config` and `-p browser-use` (a paid cloud browser) go with any command.
- **What is left is too little to call a level**: `--version`, `session list`, `profiles`, `doctor` and `skills`.

A profile kept at Read-only from before is refused every call until its owner chooses **Standard** under **Can do** on the profile's page. A project granted Read-only needs its access set to Standard.

## Windows (added 2026-12-27)

`windows_x86_64` is [agent-browser-win32-x64.exe](https://github.com/vercel-labs/agent-browser/releases/download/v0.45.0/agent-browser-win32-x64.exe), SHA-256 `191a4a04bed6fbecc0260eb0fe73f1ab3779a9595bb74e414606b4f57a0ff120`, computed over the download and equal to the one its publisher gives. The program is the file itself. It imports no Visual C++ runtime (`objdump -p`), which a clean Windows lacks. Pill installs it in its version's folder and runs it from there; `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `TEMP` and `TMP` are the profile's own folders, as `HOME` is on Linux. There is no build for Windows on Arm here.

Its downloaded browsers and saved states live in `.agent-browser` in the profile's own folder: it finds the home folder with Rust's `std::env::home_dir`, which reads `USERPROFILE` (`cli/src/native/cdp/chrome.rs`). It reaches its service over loopback TCP, not a Unix socket (`cli/src/connection.rs`). Chrome is found in `Program Files`; one installed for a single user (`%LOCALAPPDATA%\Google`) is not, since that is the profile's own there.

Run on Windows 11 on 2026-12-27, as a standard user on a PC without the Visual C++ runtime: Pill installed it and it started. It found Chrome in `Program Files`, opened `https://example.com`, read its title and closed the browser (started by hand from Pill's install, with the environment Pill gives a run).
