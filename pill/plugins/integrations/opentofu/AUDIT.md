# OpenTofu: audit

`dev.pill.opentofu` · package `0.1.0` · audited 2026-12-13.

| | |
|---|---|
| Upstream | https://github.com/opentofu/opentofu |
| License | `MPL-2.0` |
| Program | `tofu` |
| Pinned | `1.13.11` via `github_release` |
| Catalog | `development` / `cloud_infra` · tier `open_source_cli` |
| Sign-in | `none` |
| Runs | `any_node` on macos, linux, windows |

## Provenance

GitHub Releases `opentofu/opentofu` tag `v1.13.11` (`tofu_1.13.11_<os>_<arch>.tar.gz`); archive holds `tofu`.

Every SHA-256 computed from the downloaded file matches `tofu_1.13.11_SHA256SUMS` and GitHub's release-asset digest.

| Platform | File | SHA-256 | Upstream sums | GitHub digest |
|---|---|---|---|---|
| `darwin_arm64` | `tofu_1.13.11_darwin_arm64.tar.gz` | `c8ee182ccaef2385133724d5267143aa209908f959abfa90be327348f21d9c4e` | match | match |
| `darwin_x86_64` | `tofu_1.13.11_darwin_amd64.tar.gz` | `d0710fc9792e7a5ff5b4d5e04a60c509c0bcb36cb85dbcb7c762e63a8c64597b` | match | match |
| `linux_x86_64` | `tofu_1.13.11_linux_amd64.tar.gz` | `a1a6709a90d0e83a8ad8108df9a1aeec7e9d33127670e5a4ccbe244125a79e44` | match | match |
| `linux_arm64` | `tofu_1.13.11_linux_arm64.tar.gz` | `f161e2190a1b1c743748bc73acb2a0d9f139e01334d10fbf5213ced0cf7484aa` | match | match |

## Telemetry and updates

OpenTofu has no telemetry and dropped HashiCorp's checkpoint update check (`go-checkpoint` is not in `go.mod` at v1.13.11). `TF_IN_AUTOMATION=1` and `TF_INPUT=0` keep runs non-interactive.

`no_auto_update` is `true`; pill's baseline also sets `DO_NOT_TRACK=1`, `NO_UPDATE_NOTIFIER=1`, `OTEL_SDK_DISABLED=1` and `DISABLE_TELEMETRY=1`. No `env_overrides` entry touches TLS, proxies or certificates.

## Blocked subcommands

`login` (opens a local HTTP listener for its OAuth callback).

## Blocked flags (`runtime.blocked_flags`)

- `-install-autocomplete`, `--install-autocomplete` (global)
- `-uninstall-autocomplete`, `--uninstall-autocomplete` (global)

Run on the pinned 1.13.11: each edits the shell startup file of the account OpenTofu runs as. `tofu -install-autocomplete` added a line to the real `~/.bashrc` with `HOME` set elsewhere, and `-uninstall-autocomplete` took it out. Both work with one dash or two, with `=true`, and after `-chdir=`. After a subcommand OpenTofu refuses them itself. They are blocked at every level.

`runtime.blocked_arg_substrings` holds `install-autocomplete` as well, so any word with it in is refused. OpenTofu's command-line library (`urfave/cli` v3.10.1, `command_parse.go`) trims the white space around each word before it reads it, and a flag rule reads only a word that starts with `-`: `" -install-autocomplete"`, and the same with a tab, a no-break space or a space after it, passed the four flags and edited `~/.bashrc`. A subcommand is not reached that way: `" login"` does not run.

## Webhooks and listeners

None. The manifest declares no triggers, and no subcommand it allows opens an inbound listener or tunnel.

## Profiles

Single profile. Provider plugins and CLI config come from the profile's XDG folders and the working directory.

## Advisories

OSV query for `Go:github.com/opentofu/opentofu@1.13.11` on 2026-12-13: no known vulnerabilities.

## Notes

- Providers and modules are fetched at `init` from `registry.opentofu.org` and GitHub release assets (`github.com`, `objects.githubusercontent.com`, `release-assets.githubusercontent.com`); projects should commit `.terraform.lock.hcl` so provider hashes are pinned too.

## Calls from elsewhere (re-audit, 2026-12-16)

Verdict: **KEEP**. Reason: `plan/apply exec downloaded provider plugins against any provider's hosts; external data and local-exec run code; local-state infra tool`.

- **Bar 3, local code.** Every `plan`, `apply`, `import`, `refresh` and `validate` starts each provider as its own plugin process from `.terraform/providers` or the plugin cache. Exec confinement allows only `tofu` itself and its package folder, so these are refused when called from elsewhere. Even with them allowed (a future `runtime.exec_helpers`), providers are arbitrary third-party code chosen by the configuration, the `external` data source and `local-exec` provisioner run commands, and `init -from-module` / `git::` module sources spawn `git`. No narrow block separates "safe" OpenTofu from these.
- **Bar 1, egress.** `registry.opentofu.org` and the GitHub release hosts cover `init` only. A provider talks to its own API (AWS, Cloudflare, ...), so a working allow-list would be every provider's hosts. `github.com` also serves any repository's content.
- **Bar 2.** `auth.flow` is `none`; there is no Pill secret. Provider credentials would come from the configuration or the environment, and state files can hold resource secrets in plain text.
- `login` (local OAuth listener) stays blocked. Nothing new is blocked.
- **Bar 4, smoke (once promotable).** `tofu version` (no network) and `tofu init` on an empty configuration (no provider fetch). Neither reaches a vendor API.

## Reachable from elsewhere by default (2026-12-20)

The verdicts above were written when an integration was reached from other machines only once the owner turned that on. That is no longer so: every connected integration, OpenTofu included, is reachable from the owner's other machines and sandboxes by default, once a project has an access grant for it, and the owner turns it off for a connection with the "Other machines and sandboxes" switch in Settings. A call from elsewhere still runs on the machine that keeps the connection, in a scratch folder of its own, with network access only to the hosts `permissions.network` names and no programs but its own, its interpreter and its named helpers; its sign-in and saved secrets never leave that machine. The blocks below hold for every caller, the owner's own agents included.

- **No manifest change.** `plan` and `apply` run downloaded provider plugins against any provider's hosts, and `local-exec` runs code. They are what OpenTofu is for and stay open; from elsewhere a call may run only `tofu` itself and its package, so provider plugins are refused and such calls fail.
- **Still open (trade-off).** On the machine that keeps it, a plan runs whatever its providers and provisioners do. Give the profile's credential the narrowest scope the granted projects need, or turn the switch off.

## No Read-only level (2026-12-27)

`runtime.capability_tiers` is Standard and Admin; Read-only is gone. Before this, a profile kept at Read-only ran `apply` and `destroy`. No list of commands makes a useful level that only reads (run on the pinned 1.13.11):

- **A project is reached only by `-chdir=`, and that comes first.** A run starts in an empty folder, and OpenTofu takes `-chdir=` before the subcommand alone. A Read-only list reads the subcommand at the first word. Without it, `workspace show` says `default`, `workspace list` the same, and `state list` and `providers` find no files.
- **In a project's folder, even a list runs programs.** `tofu -chdir=<project> state list` started the command its `encryption` block named (`key_provider "external"`), before any state was read. `validate`, `plan`, `graph`, `providers schema`, `test`, `console` and `init` start or fetch provider plugins as well.
- **What reads state prints secrets.** `output -json`, `show`, `state show` and `state pull` print them in plain text. `fmt` rewrites files, and `-json-into=` writes one from any command that takes it.
- **What is left is too little to call a level.** `version`, `metadata functions` and `state list -state=<file>`, for a state kept in a local file.

A profile kept at Read-only from before is refused every call until its owner raises it: choose **Standard** (or **Admin**) under **Can do** on the profile's page. A project granted Read-only needs its access set to Standard.

## Windows (added 2026-12-27)

`windows_x86_64` is [tofu_1.13.11_windows_amd64.zip](https://github.com/opentofu/opentofu/releases/download/v1.13.11/tofu_1.13.11_windows_amd64.zip), SHA-256 `69c12bbd6b32a1f65bf7450a81085beae105ba40a06fc9d71f3009eac91182f0`, computed over the download and equal to the one its publisher gives. The program is `tofu.exe`. It imports no Visual C++ runtime (`objdump -p`), which a clean Windows lacks. Pill installs it in its version's folder and runs it from there; `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `TEMP` and `TMP` are the profile's own folders, as `HOME` is on Linux. There is no build for Windows on Arm here.

Run on Windows 11 on 2026-12-27, as a standard user on a PC without the Visual C++ runtime: Pill installed it and it started. Only `tofu version` was run (started by hand from Pill's install, with the environment Pill gives a run); no provider was downloaded.
