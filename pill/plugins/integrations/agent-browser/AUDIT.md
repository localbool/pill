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
  reaches whatever sites it is pointed at; that cannot be listed ahead (from
  another machine, the public web alone: below).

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

The browser a call from another machine or a sandbox drives is in two folders of its own there too, made anew each time one is opened and beside those two, and held as the next section says.

## A browser for another machine or a sandbox (`runtime.remote_browser`, 2026-12-27)

One integration alone has this sandbox (`dev.pill.agent-browser`; a custom plugin that asks is refused by the manifest's checks, the hub and the node). It is `crates/node/src/integrations/remote_browser.rs`, and on Linux `crates/platform/src/confinement/linux.rs` (`enter_browser`), on macOS `seatbelt.rs`, `macos.rs`, `relay.rs` and `leftovers.rs` in `remote_browser/`. Nothing any other integration's call from elsewhere is held by changes; every other call of this one from elsewhere is kept from its profile's folder ("Never the profile's folder", below).

### What v0.45.0 does (its source at the tag, and the linux_x64 binary run in a clean sandbox)

- Each command connects to a service (`<session>.sock` in `AGENT_BROWSER_SOCKET_DIR`), which the first one starts by running the program again after `setsid`. It outlives the call.
- The service starts Chrome with `--remote-debugging-port=0` and `--user-data-dir=<TMPDIR>/agent-browser-chrome-<uuid>`, reads the port from `DevToolsActivePort` and drives it over a loopback WebSocket: never a pipe, and no flag or variable makes it another way. Chrome writes that file only where it chose the port itself (`--remote-debugging-port=0`); told one, it does not, and the service waits its 30 seconds and gives up. It also opens its live view's own loopback port (`stream`), and goes on without it where it cannot.
- `--args` come after its own, and Chrome takes the last of a switch given twice.
- Chrome is its own `install`'s (`~/.agent-browser/browsers/chrome-<version>`), else the system's by name on the `PATH`, unless `AGENT_BROWSER_EXECUTABLE_PATH` says.
- Its proxy is `AGENT_BROWSER_PROXY`, else `HTTP_PROXY` and the rest; what goes round it is `AGENT_BROWSER_PROXY_BYPASS`, else `NO_PROXY`. Chrome goes round any proxy for loopback addresses unless its bypass list says `<-loopback>`.
- It counts a process it may not signal (`EPERM`) as running, so calls that cannot signal one another's still find the service.
- `batch` takes its commands from its words, each a command line, or with none from standard input, as a JSON list of lists of words.
- On macOS Chrome makes its `SingletonSocket` in the person's own temporary folder (`/var/folders`), whatever `TMPDIR` says, unless `MAC_CHROMIUM_TMPDIR` does. Where it cannot, it ends at once (exit code 21).
- Chrome says an encrypted ClientHello in every handshake, real or not (GREASE).

### What holds it

| | macOS | Linux |
|---|---|---|
| Unix sockets | Seatbelt: bind, accept and connect under its own two folders alone | None of the machine's is in the file system it sees |
| Loopback | Seatbelt: connects to two ports, each one the node listens on (its proxy's and its session's); listens on one, its Chrome's, and does not connect to it | A network namespace of its own, which holds nothing else |
| Files | Seatbelt, from `(deny default)`. Written: its room's two folders. Read: those, its programs, its settings, `/System/Library`, `/usr/lib`, `/usr/share`, `/Library/Fonts`, the time zones; of anything else only that it is there, on the way to those. No hard link | An empty root with its room's two folders, the browser's, the system's libraries, fonts and public roots, five devices and `/proc`; Landlock over it: of `/proc`, its own entry read and folders listed |
| Programs | Agent Browser and the browser's bundle | The same, and their loader; what it writes is on a mount nothing runs from |
| System calls | - | seccomp: any other call's filter, but `listen`, `accept` and `AF_UNIX` stream and seqpacket sockets; and no limit, priority, processor set or handle of a process but its own (`prlimit64`, `setpriority`, `sched_set*`, `ioprio_set`, `pidfd_open` and the like) |
| Other processes | Seatbelt: signals and looks into its own sandbox's alone; no other's arguments, environment or name | A process namespace of its own; Landlock from ABI 6: no signal leaves its sandbox. `/proc` as above |
| Other services | Three of the system's: LaunchServices' list of what runs, the layer server and fonts; and the name Chrome's own processes meet by, of the kind being run alone. No device | An IPC namespace of its own |

- **Why a file system of its own on Linux.** Landlock holds no connection to a Unix socket by its path before ABI 9 (Linux 7.1), and seccomp sees no address. With `AF_UNIX` let through and Landlock alone, a page that took Chrome over could have connected to `hub.sock`, Docker's or an SSH agent's.
- **Why no window server on macOS.** macOS asks whether a process may record the screen or move the pointer of the program that started it, which is Pill, and Pill may have been let. Tried on macOS 27: a program in this sandbox with `com.apple.windowserver.active` let through read the titles of every window, took a picture of the whole screen and moved the pointer. Without it, none of the three, and Chrome opens, draws, prints and takes its own screenshots as before. `com.apple.cfprefsd.*` gave it every other program's settings, to read and to write; it is out too.
- **Why not whom TLS trusts, on macOS.** `trustd` fetches what a certificate names (its issuer, by `http`), from any address, for whoever asks about one. Tried on macOS 27: a program in this sandbox with `com.apple.trustd.agent` let through had it ask this Mac's own loopback, which the program itself could not reach. Without it nothing is asked, and Chrome opens the web as before and refuses a certificate that is expired or signed by itself: it has its own list of whom to trust. A root the person or their company added to the Keychain is not known to it: it reads no Keychain.
- **The layer server draws it nothing.** `com.apple.CARenderServer` is one Chrome ends without. Tried on macOS 27: asked to draw the screen, it needs a surface to draw into, and a program with no device can make none.
- **How it reaches its Chrome on macOS.** Seatbelt can name a port and not who listens there. So nothing in the sandbox connects to Chrome's port. Each session has a port of the node's own, held by the node while the session is there. The node carries what comes to it on to Chrome's, and sends nothing before the kernel's own table says that the other end of the very connection it made is held by a process in that session's sandbox: one that took the port over since is not answered to. It carries 16 connections of a session at once and lets any more go before they have a thread; each ends with the session, or once nothing has come over it for as long as an idle browser is kept. The node tells the service that port in the file Chrome would have written, in a folder it holds open: of the path Chrome's arguments give for it, the last name alone is used, in the room's own temporary folder and through no link.
- **How a room ends, on Linux.** By the kernel, all at once. Its processes are in a process namespace whose first process is the node's own: it runs no program, keeps none of the node's memory and one descriptor, and waits for the node. Once it is ended the kernel ends every other one there, starts none, and only then lets the node know. So nothing is looked for, and a process that starts another and is gone, over and over, ends with the rest (100 of 100 tries; a search of the process list missed it in 52 of 60). The first process ends by itself when the node is gone, however that went, and the rest with it.
- **How a room ends, on macOS.** It has nothing of the kind, so its processes are looked for: by a name of no service that the room's profile alone lets be looked up (`sandbox_check`), which nothing in there can change; not by a socket, an environment, a parent or an argument. One that is gone, or is ending, before it could be asked about counts as not known. A room has ended once three lists in a row hold none of its own and nothing not known; where that is not so within two seconds, it has not. Each is stopped and looked at again before it is ended, so a number given to another process meanwhile is left alone. Tried on macOS 27 with a process that starts another and is gone, over and over: never once said to have ended while it ran, in 190 tries.
- **A room that has not ended.** From the moment one is to end, no call starts anything in it. It stays its profile's until every call that was in it has left and every process has ended: till then no other is made, the profile is not removed, and each says so. And no room has the folders of another: were a process to outlive its room all the same, nothing of the next one's is in its reach. What Agent Browser keeps in its `HOME` (Linux) is moved from one room's to the next.
- **Where it is offered.** On a hub that offers `integration_remote_browser_calls`; on any other, such a call is held as every other is, where no browser starts. A node says `integration_remote_browser` on macOS, and on Linux only where all of it could be made once in a trial (unprivileged user namespaces, mounts in them, Landlock from ABI 6, Linux 6.12). Linux held by Landlock's TCP rules alone, Windows and an older node do not, and the hub sends them no such call: asked as it is planned and again as it is sent.
- **The network is the public web.** A proxy of the profile's own: 80 and 443, by name, never an address written as one. The name is looked up once, on the node, and every address it gives must be public (not loopback, RFC 1918, link-local and metadata, CGNAT and Tailscale's, ULA, multicast, reserved, or any of those inside an IPv6 form) and on none of the machine's own networks: its own public address, or a machine beside it by its public IPv6 one, is refused. Azure's `168.63.129.16` too. Each is asked of the address and of any IPv4 one it carries (mapped, NAT64, 6to4, Teredo, ISATAP). A tunnel must open with TLS naming the host it was opened for; the encrypted hello Chrome always says is let through, as what it could name is one more public host.
- **One room for each profile**, kept between calls: its proxy, its namespaces, its processes. It ends when the last browser is closed, 30 minutes after the last call, with the profile and with the node. What a killed node left on macOS is ended as the next one starts, before any call, by a mark every room of that node has. On macOS each session's own processes end with it, and its ports are let go.
- **Chrome's own sandbox is off** (`--no-sandbox`): it needs namespaces or a Seatbelt profile of its own, which this one refuses. A page that escapes its renderer has what the browser has, all of it above, and other pages open in the same profile's browser.
- **What it is told is the node's.** Every `AGENT_BROWSER_*` variable of a manifest, a profile or a caller is dropped and the node's own set; the profile's secrets (`BROWSER_USE_API_KEY`) are not passed on.
- **Never the profile's folder.** On Linux this machine's own runs keep their browser there and run it unconfined; a call that could write there could change it. That is so of every call of this integration from elsewhere: one that drives no held browser (`-p`, or from a hub that offers none) has empty folders of its own for its `HOME` and the rest, gone with it.

Refused by the node in a call from elsewhere, to say so plainly (the walls hold without it): `--executable-path`, `--engine`, `--device`, `-p`/`--provider`, `--cdp`, `--cdp-headers`, `--auto-connect`, `--proxy`, `--proxy-bypass`, `--args`, `--extension`, `--headed`, `--profile`, `--state`, `--config`, `--init-script`, `--action-policy`, `--ca-cert`, `--allow-file-access`, `--namespace`, `--download-path`, `--screenshot-dir`, `--state` after `wait` with anything but how an element is to be, and the commands `install`, `connect`, `mcp`, `chat` and `inspect`; and each of `batch`'s own commands, in its words and piped to it (both, whichever it then runs), is held to the same, to no word that names a file, and to no other `batch`. `state` and `auth` are let through: they read and write its own folders alone. This machine's own runs take them as ever.

### What is left

- What a page is sent leaves with it: a call can carry anything it was given to any public host.
- The calls of every thread that may use the profile share its browser, but for `--session`.
- What it saves (`screenshot`, `pdf`, a download) stays on this machine, in the browser's own folder: a call from elsewhere is told the path and cannot fetch the file.
- macOS: `HOME` is not moved (`rules` §3), so what Agent Browser keeps under `~/.agent-browser` with no variable to move it (`auth`, `state save` without a path, traces) fails there. Chrome's port is picked free and not held until Chrome has it: another program that took it first keeps the browser from starting, and is sent nothing. A page is drawn in software. It may learn that a folder on the way to its own is there (`/Users/<name>`), what macOS and its version are, and which programs LaunchServices says are open. Other programs of this Mac's user can connect to a session's debugging port, as to any Chrome's that has one, and drive that browser. A page that broke out of Chrome could take a name another copy of the same kind of browser is about to start with, and so keep it from starting: where the system's Google Chrome is the one run, that is the person's own.
- A cloud browser (`-p`) is still driven only by threads on this machine: such a call is held as any other is, where its service cannot start.
- Linux: Chrome ends at once where it may not open `/proc` (`proc_util.cc`), and Landlock allows a folder only with all below it. So it may list the numbers of this machine's processes there, of their threads and, of this user's, of their open files. It reads no file there and follows no number to what it stands for: not a command line, an environment, a name, a path or an open file.
- A Linux kernel before 6.12 is offered no held browser: Ubuntu 24.04's and Debian 12's first ones among them.
- A browser planted in a profile's folder before this change, by a call from elsewhere, is not told from one that was installed. Removing the profile is what clears it.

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
