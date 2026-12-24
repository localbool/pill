# Jira: audit

| | |
|---|---|
| Upstream | https://github.com/ankitpokhrel/jira-cli (`jira`, Go) |
| License | `MIT` |
| Install | `github_release` v1.7.0 (latest at audit, 2025-08-31; commit `79067e2422df10e59f310bd6fd4979f43a1df0e7`, go1.24.1) |
| Sign-in | `api_key_guided`: Atlassian API token as `JIRA_API_TOKEN`; config rendered from the sign-in sheet; tested with `jira me` |
| Audited | 2026-12-13, linux_x86_64 build run in a sandbox (`--help`, `issue list --help`, `version`) |

## Pinned artifacts

Each file was downloaded and hashed in a clean cloud sandbox;
every sum also matches the
`digest` GitHub publishes for the asset.

| Platform | File | SHA-256 | Program in archive |
|---|---|---|---|
| darwin_arm64 | `jira_1.7.0_macOS_arm64.tar.gz` | `f9c75d1b242a4cbd78fc49c00c9854c3856f1bd421bdf196c567b3bb71ccf527` | `jira_1.7.0_macOS_arm64/bin/jira` |
| darwin_x86_64 | `jira_1.7.0_macOS_x86_64.tar.gz` | `c2cb2f6b440522ec73439ec9a10f4a194b78e4c409341d18da3f91dfef59d090` | `jira_1.7.0_macOS_x86_64/bin/jira` |
| linux_x86_64 | `jira_1.7.0_linux_x86_64.tar.gz` | `b5e0ba4804f3f11f92c483d9a6ea9ebccec1c735cd2e12b0440cab9d7afd626a` | `jira_1.7.0_linux_x86_64/bin/jira` |
| linux_arm64 | `jira_1.7.0_linux_arm64.tar.gz` | `80aa3cc02790892b29e1580a8e49eb49a6550815b362c5ef8c05aea1dee73a95` | `jira_1.7.0_linux_arm64/bin/jira` |

`asset_pattern` is left out: the folder inside each archive is named per
platform, and the contract takes one pattern for all platforms with only
`{version}` documented. The installer has to find `bin/jira` by
`binary_name` (follow-up for the installer: per-platform patterns or
`{os}`/`{arch}` placeholders).

## Checks

- **Telemetry and updates.** jira-cli has no telemetry and no update
  check or self-update command; pill's baseline applies.
- **No webhooks.** Nothing listens; `jira open` only opens a browser
  locally.
- **Secrets.** The token reaches jira only as `JIRA_API_TOKEN`; the
  config file holds the site, login email and defaults, never the token.
- **Network.** `*.atlassian.net` and `api.atlassian.com`.

## Trigger `issues.created`

Polls every 60 s: `issue list --created -15m --order-by created --paginate 0:50 --raw`,
`dedupe_key` `key`, `cursor_field` `fields.created`. jira-cli's date
filters take days or relative periods, not the timestamp an issue carries,
so the trigger looks back over a fixed 15-minute window and relies on the
dedupe key to pass each issue on once. `--raw` prints the issues found as
one JSON array (`internal/cmd/issue/list/list.go` `outputRawJSON`).

**Quiet polls (`empty_exit`).** When nothing matches, `issue list` prints
an empty line, writes `✗ No result found for given query in project "KEY"`
to stderr and exits 1 (`list.go:130`, `cmdutil.Failed` → `os.Exit(1)`),
whatever the output flag. The trigger names that ending as
`"empty_exit": {"code": 1, "stderr_contains": "No result found"}`, so the
node reads a quiet 15-minute window as an empty page, not a failed poll.
Every other ending (a 401, a network error, another code, or anything on
stdout) still fails the poll.

## Deviations and residual risks

- **No `jira init` by hand.** The profile's config
  (`$XDG_CONFIG_HOME/.jira/.config.yml`, which jira-cli reads before its
  `~/.config` default) is rendered from the sign-in sheet as a
  `profiles.seed_files` template: `installation: Cloud`, `server`,
  `login`, `auth_type: basic`, the optional default `project.key` and the
  optional default `board.id`.
  It is written again before every run, so a change to the profile's
  site, email, project or board reaches it at once; the same rewrite
  replaces anything `jira init` or a hand edit added to that file (board
  name and type, epic fields, project type).
- **`jira me` only reads the config.** It prints the configured `login`
  without calling Jira, so the setup check proves the config and the
  token variable are in place, not that the token is accepted; the first
  real call is that check.
- **Sprints read the board on the sheet.** `sprint list` reads only
  `board.id` (`internal/cmd/sprint/list/list.go:75`; `board.name` is a
  label), so the optional `board` field (digits, unquoted) fills it. Left
  out, `id:` is YAML null, jira-cli reads 0, and sprint commands fail:
  the agent hints say to ask the member for the board.
- **Epics without `jira init`.** `epic list` searches by issue type and
  `epic add` uses the Agile API (`/rest/agile/1.0/epic/{key}/issue`), so
  neither needs a custom field. `epic create` sends no Epic Name field
  (`epic.name` empty), which Jira Cloud no longer requires. `issue create
  -P EPIC-1` sends the parent under `epic.link`, and with that field empty
  jira-cli drops it (`pkg/jira/create.go` `createFieldsMarshaler`), so the
  agent hints point at `jira epic add`. `project.type` is not set, so
  jira-cli treats every project as company-managed.
- **No default project.** Issue commands then need `-p KEY`: jira-cli
  searches `project=""`, so a project-less `issue list` and the
  `issues.created` trigger fail.
- **`multi_profile: true`.** Each profile has its own `XDG_CONFIG_HOME`,
  its own rendered config (site, login, project, board) and its own
  `JIRA_API_TOKEN`, so several Jira sites or accounts never share state.
- The last release is from 2025-08-31; the repository is still active
  (last push 2026-10-17). The daily audit reports a new release.

## Sign-in sheet (2026-12-14)

`site` (host), `email`, the optional `project` (a default project key) and the optional `board` (a default board ID, added 2026-12-19) are `auth.fields`, with no variable: they go into the `jira` config rendered for the profile (`profiles.seed_files`, `config/.jira/.config.yml`), replacing the manual `jira init` step. Each is held to a pattern (a plain host with an optional port, a plain address, an upper-case key, digits), so none can close the YAML string it is written into or add a key. The address may hold `'` (`o'brien@…`), a plain character in a double-quoted YAML string; never `"`, `\`, `#`, a space or a line break. The board ID is the one value written unquoted, so its pattern is digits alone (`[1-9][0-9]{0,17}`). `api_token` stays the one secret (`JIRA_API_TOKEN`) and is never written into that file.

## Blocked flags (`runtime.blocked_flags`)

The runner refuses these flags when a caller passes them, before anything starts: a one-letter flag inside any short-flag cluster (case-sensitive), a longer flag by its exact name before `=` in any ASCII case, and a scoped flag wherever its subcommand runs, also behind leading flags and after `--`. Pinned `runtime.args` and the runner's profile flag are never refused. A CLI's own aliases, abbreviated long flags, camelCase spellings and `@file` response files are matched only where they are listed here by name. `test_args`, `login_args` and triggers pass (`crates/plugin/tests/builtin_blocked_flags.rs`).

- `--server` (global)
- `--insecure` (global)
- `--config` (global)
- `-c` (global)

Verified against jira-cli v1.7.0 (`internal/cmd/init/init.go`, `internal/cmd/root/root.go`, and `--help` of the release binary). `--server` and `--insecure` exist only on `init`, which also answers to `initialize`, `configure`, `config` and `setup` (`init.go:34`); testing sent the token to a capture server through `configure` and `setup`, so both are blocked globally rather than under `init`. `--server` has no short form, so `-s` is not blocked (`jira issue list -s` is `--status`). The root's persistent `-c, --config` would read another config (another site for the token), so it is blocked everywhere. One-letter `-c` also matches inside a cluster and in free text that starts with `-` (`issue create -b "- fixed cache"`): write a value starting with `c` as a separate word (`-s closed`, not `-sclosed`) and keep a body from starting with `-`.
