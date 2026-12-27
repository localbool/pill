# vdirsyncer: audit

`dev.pill.vdirsyncer` · package `0.3.0` · audited 2026-12-13, its generated config on 2026-12-22, its one-click setup on 2026-12-23.

| | |
|---|---|
| Upstream | https://github.com/pimutils/vdirsyncer |
| License | `BSD-3-Clause` |
| Program | `vdirsyncer` |
| Pinned | `0.21.0` via `uv` (`vdirsyncer[google]`) |
| Catalog | `everyday_personal` / `mail_calendar` · tier `open_source_cli` |
| Levels | `standard` alone |
| Sign-in | `api_key_guided`; Google `oauth_pkce` |
| Runs | `any_node` on macos, linux |
| In the catalog since | 2026-12-26 |

## Provenance

PyPI `vdirsyncer==0.21.0` (tag `v0.21.0` in `pimutils/vdirsyncer`), installed with uv.

SHA-256 of the wheel and sdist computed from the downloaded files and matched against PyPI's digests: `vdirsyncer-0.21.0-py3-none-any.whl` `0f7320b0872c7ed804d146454107247f19f9e832815492aeb64fa8d2d09f4b6e`, `vdirsyncer-0.21.0.tar.gz` `b6ac040b880da6758f65c17a369572f62e7323be8d21cd330c26fa134d1b1373`.

### Why the `[google]` extra

`vdirsyncer/storage/google.py` imports `aiohttp_oauthlib` and, without it, both Google storages stop with `aiohttp-oauthlib not installed`. Only the `google` extra installs it (`Provides-Extra: google`, `aiohttp-oauthlib`), so Pill installs `vdirsyncer[google]`. PyPI's one release is `aiohttp-oauthlib==0.1.0` (ISC, 2021-06-26), a pure Python wheel: `aiohttp_oauthlib-0.1.0-py3-none-any.whl` `8381e6a80bd0a07d1993ccbf44e5dae50dc2a4e13b354f597e272a010411fc4e`. It brings `oauthlib`. `uv tool install --no-cache --python 3.12 --no-build 'vdirsyncer[google]==0.21.0'` installs from wheels alone on Linux x86_64.

## Telemetry and updates

No telemetry or update check.

`no_auto_update` is `true`; pill's baseline also sets `DO_NOT_TRACK=1`, `NO_UPDATE_NOTIFIER=1`, `OTEL_SDK_DISABLED=1` and `DISABLE_TELEMETRY=1`. No `env_overrides` entry touches TLS, proxies or certificates.

## Blocked subcommands

None needed.

## Blocked flags

`-v` and `--verbosity`: at `DEBUG`, `storage/google.py` logs the token it reads or is given (`token: {...}`), refresh token included, into output an agent reads. Checked on 2026-12-23: `-vDEBUG` printed a kept token.

`-c` and `--config` (with `normalize_blocked_flags`), at every level and however written (`-vc`, `-c/tmp/x`, `--config=`). A vdirsyncer config runs programs (`*.fetch` with `command` or `shell`, `conflict_resolution`, `post_hook`), so a call that named its own would run anything. `--config` beats `VDIRSYNCER_CONFIG` in `load_config`, which is why the flag is refused and not only the variable set.

## Levels

`standard` alone. No subcommand only reads: `sync`, `metasync` and `discover` all write, and vdirsyncer always asks Google for full access. `read_only` was offered before with no `tier_subcommands`, so it let two-way syncs through; a profile kept at that level is refused until it is raised to `standard`.

## Webhooks and listeners

No triggers, webhooks or tunnels. Google's first sign-in alone opens a listener: `storage/google.py` serves one request on `127.0.0.1` at a port the system picks, for the browser's redirect, and closes it.

## Profiles

**Several profiles**, each with a config of its own. `load_config` (`vdirsyncer/cli/config.py`) reads `--config`, then `VDIRSYNCER_CONFIG`, then `~/.vdirsyncer/config`, then the XDG path. Pill sets `VDIRSYNCER_CONFIG` to `<profile>/config/vdirsyncer/config` (`profiles.seed_files[].env`), so the node user's own `~/.vdirsyncer/config` is never read or changed.

The file is `profiles.seed_files`, `mode: template`, `overwrite: true`: written again before every run, so nothing changed in it lasts. Each way in has its own template (`providers`), and a profile gets its own way's alone:

| Ways in | Calendars | Contacts |
|---|---|---|
| `icloud`, `fastmail` | `caldav` at `preset.caldav_url` | `carddav` at `preset.carddav_url` |
| `nextcloud` | `caldav` at `<server>/remote.php/dav/` | `carddav` at the same address |
| `custom` | `caldav` at `caldav_url` | `carddav` at `carddav_url`; the whole section left out where it is blank |
| `google` | `google_calendar` | `google_contacts` |

Everything vdirsyncer writes is under `<profile>/data/`: `status/`, `calendars/` (`.ics`), `contacts/` (`.vcf`) and, for Google, `google_calendar_token` and `google_contacts_token`. vdirsyncer writes those two token files itself, in plain JSON, after the member signs in; they are in the profile's folder and go with it.

A profile stays one account's. Its provider and the values in its config that name the account (address, server, user, client ID) are never changed in place, because `status/`, `calendars/`, `contacts/` and Google's tokens would stay from the account before; the hub refuses and says to add a profile. A password may be replaced, and a contacts address added where there was none.

A profile kept from before its way in was chosen gets neither the file nor the variable: vdirsyncer then looks where it always did.

### Collections: from the server alone

Each pair has `collections = ["from b"]` and `implicit = "create"`, `b` being the server. `discover` lists what the server has and makes the local folder each one lacks. Without `implicit`, it asks `Should vdirsyncer attempt to create it? [y/N]` on the terminal for every collection of a new profile (`cli/utils.py`), and a run with no terminal ends there. `from a` is left out on purpose: with it, `implicit` would also create a calendar on the member's server for any stray folder on the machine. Checked against a CalDAV and CardDAV server (Radicale 3.5.4) with no terminal: a new profile discovers and syncs, and a folder only the machine has is neither synced nor created on the server.

### No secret in the file, and nothing added to it

- Secrets are read at run time by `password.fetch = ["command", "{{secret_env_helper}}", "VDIRSYNCER_PASSWORD"]` (Google: `client_secret.fetch` with `VDIRSYNCER_GOOGLE_CLIENT_SECRET`). `{{secret_env_helper}}` is where the machine that runs it has Pill's own `pill-printenv`, beside `pill-node` (a machine whose Pill is from before it is written the system's `printenv` instead). `command` runs the words as an argument list, with no shell. Pill refuses a template that names a secret of any way in.
- vdirsyncer reads the file with `RawConfigParser` (no interpolation) and each value with `json.loads`. Every field has a `pattern` that refuses `"`, `\`, `{` and control characters, checked when a profile is made and again before every run; the renderer refuses control characters and line separators by itself. So no value can close its string or add a line, a key or a section.
- `runtime.exec_helpers: ["pill-printenv"]` (2026-12-26; the system's `printenv` from 2026-12-25): a call from another machine or a sandbox may start no program its manifest does not name, so without it no `fetch` could read its secret there. `pill-printenv` prints one variable of the run's own environment and starts nothing, so it is no launcher (`env` is, and stays refused). It is a file of its own on every machine, where the system's `printenv` may be one with `env` (`coreutils` on Ubuntu 25.10 and later), which refused the call; it is taken from beside `pill-node` alone and the sandbox is let that one file; what it prints is fixed by Pill's own config, since `-c` and `--config` are blocked.

## Advisories

OSV query for `PyPI:vdirsyncer@0.21.0` on 2026-12-13, and for it and `PyPI:aiohttp-oauthlib@0.1.0` on 2026-12-22: no known vulnerabilities.

## Notes

- License: BSD-3-Clause (PyPI `license_expression`; GitHub shows NOASSERTION only because of the file's layout).
- Two-way sync: `sync` sends local deletions to the server.
- Conflicts: no `conflict_resolution` is set, so an item changed on both sides stops its calendar's sync with exit 1. Checked against Radicale 3.5.4 on 2026-12-23: with the local file deleted, the next `sync` takes the server's version. Where that was the folder's only file, vdirsyncer stops instead (`was completely emptied`) and suggests `--force-delete`, which deletes everything on both sides; agents are told never to answer it that way.
- Dependencies are resolved by uv at install time within their declared ranges; `--require-hashes` is a planned follow-up.

## Connect check

iCloud, Fastmail, Nextcloud and Another server are checked at their CalDAV server: the hub's `SITE_CHECKS` sends one `PROPFIND` with the profile's user and password, which reads and changes nothing, in place of `test_args`. A wrong password is refused there. Only the calendar address is checked; a wrong contacts address shows at the first `discover`.

Google signs in with `login_args: ["discover", "--no-list"]`, run once for the owner when a profile connects. vdirsyncer prints Google's page, opens it in a browser on its own machine and waits on `127.0.0.1`: once for calendars, then once for contacts, since each storage has its own token. Setup reads the page as it is printed, so it can be opened again on that machine. It is not offered on another device: Google sends the browser back to `127.0.0.1`, so an approval given elsewhere cannot finish.

Checked on 2026-12-23 with the generated config, a made-up client and no browser: `Opening https://accounts.google.com/o/oauth2/v2/auth?...` came while the program waited, with no secret in the address; a made-up code ended it with exit 1. Not checked: a real Google approval, nor that both APIs being off ends it so.

Google's `test_args` stay `["--version"]`, which proves the install alone: `discover` writes state and may wait for a browser, so it is not a background check for any way in.

**A Google sign-in that ran out.** Google signs an app left in Testing out after 7 days. vdirsyncer does not ask again: with a kept token Google refuses, `discover` ends with exit 1 (checked with a refused client). The two token files are deleted first (`showconfig` names them), then the member signs in again.

## Network

`permissions.network` names the built-in providers' hosts, which a call from another machine or a sandbox may reach: Fastmail's CalDAV and CardDAV; `*.icloud.com`, because iCloud sends an account on from `caldav.icloud.com` and `contacts.icloud.com` to a numbered host (`pNN-caldav.icloud.com`; not checked here with a real account); and for Google `apidata.googleusercontent.com` (calendars), `www.googleapis.com` (contacts and tokens), `accounts.google.com` and `oauth2.googleapis.com`. A Nextcloud or other server is added from the profile's own address.

## Sign-in sheet (2026-12-14)

Five ways in (`Provider`): iCloud, Google, Fastmail, Nextcloud and Another server. Each gives what its own backend needs (iCloud and Fastmail an address, with their servers fixed in `preset`; Nextcloud a server and a username; Another server both addresses and a username; Google its own client), and its config is rendered from the template for that way (Profiles, above), not from one shared set of names. The password is always `VDIRSYNCER_PASSWORD`, never written into the file. Google is `oauth_pkce` with the member's own Google Cloud OAuth client (`client_id` field, `VDIRSYNCER_GOOGLE_CLIENT_SECRET`), because vdirsyncer's Google storage takes a client of its own and Pill registers no Google app: nothing waits on Google's review, and no Pill server is in the sign-in (Google, below); the manifest names `calendar` and `carddav` in full, which is what vdirsyncer always asks Google for (`storage/google.py`). Apple's and Fastmail's pages answered 200 on 2026-12-14.

## No Read-only level (2026-12-23)

`runtime.capability_tiers` is `standard` alone; Read-only is gone. It could not be kept:

- **No command only reads** (0.21.0, `vdirsyncer/cli/__init__.py`). `sync` and `metasync` push local changes and deletions to the server, `repair` rewrites items, and `discover` writes its cache and, with `implicit = "create"`, makes missing collections. `showconfig` prints the storages' settings.
- **No sign-in holds it.** Google has no read-only CardDAV scope, so the old Read-only sign-in still asked for `carddav`, which writes contacts. An app-specific password (iCloud, Fastmail, Nextcloud) is never read-only.

A profile kept at Read-only from before is refused every call until its owner raises it: **Raise to Standard** on the profile's page, then sign in again. A project granted Read-only needs its access set to Standard.

## Google: the member's own client (2026-12-23)

The sheet's steps, in order:

1. **Make a Desktop OAuth client** at `https://console.cloud.google.com/auth/overview/personal?clientType=desktop`, Google's personal setup: the page Google Workspace's setup uses, without its Workspace APIs and agent mark. Both values are pasted under it.
2. **Turn on the CalDAV API**, then the **Google Contacts CardDAV API**, in the same project (`apis/library/caldav.googleapis.com`, `apis/library/carddav.googleapis.com`). vdirsyncer calls both, and Google refuses a project where either is off.
3. **Approve twice** in the browser on the machine it runs on: Calendar, then Contacts. With the Google account that made the client: a personal client takes no other (`client_user_mismatch`, said on Google's page alone, so the sheet says it while it waits).

An app left in Testing is signed out after 7 days (Connect check, above). That can be a client reused from Email: its setup opens Google's general clients page, not the personal one. The test is `--version`, so the profile still reads Connected.

## Set up from another integration (`import_from`, 2026-12-23)

A new profile can be set up in one press from a profile already connected. Nothing is copied before the press, and it is offered only where the hub says `feat:integration_profile_import`.

| Way in | From | Value | Secret |
|---|---|---|---|
| `icloud` | Email, `icloud` | `email` | `HIMALAYA_PASSWORD` to `VDIRSYNCER_PASSWORD` |
| `fastmail` | Email, `fastmail` | `email` | `HIMALAYA_PASSWORD` to `VDIRSYNCER_PASSWORD` |
| `google` | Google Workspace | `client_id` | its OAuth client's, to `VDIRSYNCER_GOOGLE_CLIENT_SECRET` |
| `google` | Email, `google_oauth` | `client_id` | its OAuth client's, to `VDIRSYNCER_GOOGLE_CLIENT_SECRET` |

Where each secret goes:

- **An app password never leaves its machine.** The machine that keeps Email's copies it to the new profile's own `0600` file (`ProfileSecretCopy`, which names variables alone). The hub never holds it, so both profiles are on that machine; one on another is refused.
- **An OAuth client's secret is the hub's already**, sealed with the other profile's sign-in. The hub reads it in memory and hands it to the new profile's machine, as a typed one goes. The other profile's tokens are never handed over: this profile signs in to Google for itself, and asks for `calendar` and `carddav` alone.
- **Neither is ever sent to a screen**, in an answer or an error. The answer names the secrets kept.

What holds it:

- Built-ins alone, on both sides. A plugin of the owner's own that names `import_from` is refused, and so is a profile of one as a source.
- The owner's alone, never a thread's; never written to the record nor kept for a replay.
- Only a pair the manifest names, and only where the copied values (the address, the client ID) are the same on both profiles.

An app password copied from Email is checked at once, as a typed one is. Fastmail can hold one to mail alone, so a refusal there (HTTP 401 or 403) removes the new profile and says to make one with Calendars and Contacts. Not checked with a real Fastmail account.
