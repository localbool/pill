# Audit: Apple Calendar (`dev.pill.apple-calendar`)

Audited 2026-12-18.

## Upstream and provenance

| | |
|---|---|
| Program | `ical` (Go, on Apple's public EventKit framework through `go-eventkit`) |
| Repository | https://github.com/BRO3886/ical |
| Pinned release | `v0.14.1`, published 2026-12-13, tag commit `daa6e80150d9b38249967ecf3938e3a52d066c8c` |
| License | `MIT` (`LICENSE`) |
| Install | `github_release`, macOS only: one archive per architecture, each holding the `ical` binary (plus a macOS `._ical` metadata file that is never run) |

| Platform | Asset | SHA-256 |
|---|---|---|
| `darwin_arm64` | `ical-darwin-arm64.tar.gz` | `d399c6ced5dd76cb5f27d1e4c54ef29275813928bc701554e02465213a33235b` |
| `darwin_x86_64` | `ical-darwin-amd64.tar.gz` | `a8c8f9a971fab8ab4d9efa1502a5b17d80b2497b6a5d625e1de25be7313387d4` |

Each sum matches GitHub's published asset digest and a fresh download. The release has no separate checksum file, and the archives carry a macOS provenance attribute, so they were built on the maintainer's Mac rather than in CI. The pin is therefore on the exact bytes reviewed, and a new version is a new review.

### Why this program

Apple Calendar needed an open-source command-line tool that speaks EventKit directly (not AppleScript or UI scripting), with prebuilt binaries for both Mac architectures, JSON output and a steady release history. `ical` has had fourteen tagged releases this year, uses the public EventKit API, prints JSON on every list and show command, and gives every event a stable id. It reads the same calendars Calendar.app shows (iCloud, Google, Exchange, CalDAV and local), so it complements Calendar & Contacts (`dev.pill.vdirsyncer`), which talks to calendar servers itself and can run from any machine. The two entries share no name or alias: this one is "Apple Calendar" with the aliases Calendar.app, macOS Calendar and EventKit.

## Placement: macOS node only

- `execution_locality: macos_node_only`, `os_support: ["macos"]`, `per_machine: true`: EventKit reads the calendars of the Mac it runs on, so each Mac keeps its own profile. Threads elsewhere reach it through the hub.
- `auth.flow: local_permission`, `os_permissions: ["calendars"]`. macOS asks on the first read; `test_args` (`calendars list -o json`) is that first read.
- `multi_profile: false`: one Calendar database per macOS user.

## Runtime review

- **Network.** EventKit does the syncing. The program's only network call is an update check against GitHub's releases API, cached for a day under `~/.cache/ical`. It is skipped when `ICAL_NO_UPDATE_CHECK` is set (`cmd/ical/commands/root.go`), so `runtime.env_overrides` sets it to `1`. It is also skipped for JSON output and for runs with no terminal. `permissions.network` is empty.
- **Telemetry.** None found.
- **Files.** Every event listing (JSON included) rewrites a row-number cache so `ical show 2` can refer to the last listing (`internal/ui/rowcache.go`). The cache is keyed by the first session variable set (`ICAL_SESSION`, then terminal and multiplexer ids). Runs get an environment Pill builds, where none of those would be set, and every run would share the legacy `~/.ical-last-list` with the member's own terminal. `runtime.env_overrides` pins `ICAL_SESSION` to `1`, so Pill's runs keep their own cache under `~/.cache/ical/rows/`. That cache is still one for every Pill run on the Mac, so a row number can point at another thread's listing. The agent notes therefore require the full event id (`--id`, from `-o json`) and never a row number. `export --output-file` writes a file; read-only callers can't pass it (see below).
- **Programs it starts.** Only `join`, which runs macOS `open` on a meeting link. It is blocked.

## Access levels

`capability_tiers: ["read_only", "standard"]`, enforced by `runtime.tier_subcommands`:

- **Read-only** may run only `calendars list` (and `cals`/`ls` spellings), `list`/`ls`/`events`, `today`, `upcoming`/`next`/`soon`, `show`/`get`/`info`, `search`/`find`, `inbox`, `free`, `export` and `version`. `export --output-file` is refused at this level (`blocked_flags` with `tier: read_only`), so read-only export prints to the caller instead of writing files.
- **Standard** adds `add`, `update`, `delete`, `rsvp`, `import`, and `calendars create`/`update`. `rsvp` answers the organizer, and `--invite` on `add`/`update` sends invitations by email. The agent notes say so.

## Blocked (`blocked_subcommands`, `blocked_flags`)

- `skills` (`install`, `uninstall`, `status`): writes agent skill files into other tools' folders.
- `join`: opens a browser.
- `completion`: shell setup, of no use here.
- `calendars delete` with its aliases `rm` and `remove`, under both `calendars` and `cals`: it deletes a whole calendar and every event in it. A member does that in Calendar.app.
- `-i` / `--interactive` on every command: the guided forms need a terminal, and runs have none.

`delete` asks for confirmation unless given `--force`. With no terminal that prompt can't be answered, so an agent has to pass `--force`, and the notes tell it to confirm with the member first.
