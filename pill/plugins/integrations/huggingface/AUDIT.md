# Hugging Face: audit

| | |
|---|---|
| Upstream | https://github.com/huggingface/huggingface_hub (`hf`, Python) |
| License | `Apache-2.0` |
| Install | `uv`: `huggingface_hub==2.7.0` (latest stable at audit, released 2026-12-10) |
| PyPI sums | wheel `huggingface_hub-2.7.0-py3-none-any.whl` sha256 `25ba03433b07d6283d9e2e44dec70dc81995018c2800d72653dcb2ec2a2f8ad6`; sdist `huggingface_hub-2.7.0.tar.gz` sha256 `b26eb4d291078cb7dfa29f7673e58c9656e2f6cdefb6af7ea409b2e372e52e4c` |
| Sign-in | `api_key_guided`: `HF_TOKEN`, tested with `hf auth whoami --format json` |
| Audited | 2026-12-13, `hf` 2.7.0 installed in a sandbox and its help read |

## Checks

- **Pinned.** `uv` installs exactly `huggingface_hub==2.7.0`; the PyPI
  sums above were read from PyPI's JSON API for the record (uv checks the
  index's hashes itself; pill keeps no SHA-256 for `uv`).
- **Telemetry and updates.** `HF_HUB_DISABLE_TELEMETRY=1`,
  `HF_HUB_DISABLE_UPDATE_CHECK=1` and `HF_HUB_DISABLE_EXPERIMENTAL_WARNING=1`
  (all read in `huggingface_hub/constants.py` 2.7.0). `hf update`
  (self-update) is blocked.
- **Code loading.** `hf extensions install|update` and `hf ext
  install|update` (install or re-fetch third-party CLI extensions at their
  latest commit) and `hf skills add|update` (write skill files into agent
  folders, `-g` globally) are blocked.
- **Profiles.** `xdg_env` plus `HF_HOME` per profile, so each profile has
  its own stored token and cache. The token reaches `hf` only as `HF_TOKEN`.
- **Revoking and printing tokens.** `hf auth revoke` and `hf auth token` are
  blocked at every level: see
  [below](#blocked-token-commands-runtimeblocked_subcommands-2026-12-29).
- **Another token.** `--token` is refused at Read-only: see
  [below](#blocked-flags-runtimeblocked_flags-2026-12-29).
- **Paid actions.** `hf jobs`, `hf endpoints` and `hf sandbox` spend money
  on the member's account; they stay available (no artificial fences) and
  the safety notes ask for confirmation of cost.
- **Network.** `huggingface.co`, `*.huggingface.co` and `*.hf.co` (Xet and
  CDN storage).
- **Triggers.** One poll: see [below](#triggers).

## Triggers

One poll of a read. No webhook.

| Trigger | Command | Every | Known by |
|---|---|---|---|
| `jobs.status_changed` | `hf jobs ps --all --namespace {param:namespace} --limit 100 --format json` | 30 s | `id`; watches `status` |

- **How it was checked.** Run on 2026-12-27 on the pinned 2.7.0 (Linux x86-64) in a network namespace whose only way out was a `CONNECT` proxy taking port 443 alone, as a trigger's network is, against a local stand-in for the API. No Hugging Face account was used. An empty list prints `[]`, and the hint about a longer list goes to stderr.
- **What Pill reads.** `field_allowlist` names every field; the rest goes as the answer is read, before anything is compared, kept or passed on. Each job's `environment` is printed as it was set, and a value put there and not in `secrets` is in clear; `command` and `arguments` can hold one too. None of the three is read, nor `secrets`, `labels` or the job's SSH address.
- **`--all` is needed**: without it a job that ends goes off the list and never says how. `ps` is an alias of `list`. The CLI replaces `status` with its stage, one word.
- **The first 100 alone** (`emit_removed: false`): a job that goes off the list is no event. The order isn't documented; newest first is assumed, and is still to be checked on a live account.

## Blocked token commands (`runtime.blocked_subcommands`, 2026-12-29)

Refused at every level (`blocked_subcommands` has no per-level form). Neither
has an alias in the pinned 2.7.0 (`cli/auth.py`).

- **`hf auth revoke <token>...`** revokes, for good, every token it is given.
  It takes them as plain arguments, so no blocked flag catches them, and
  sends `POST /api/credentials/revoke` with no `Authorization` header
  (`revoke_tokens`, `_login.py`), so the profile's read token never limited
  it. No agent needs it: the member revokes a token on the Hub's settings
  page.
- **`hf auth token`** prints the profile's own token. digitalocean, flyctl and
  heroku block theirs too.

## Blocked flags (`runtime.blocked_flags`, 2026-12-29)

- `--token` (global, Read-only)

The manifest lists no Read-only commands, so what a Read-only run may change
on the Hub is held by the profile's own read token, and only for calls signed
with it. Two things went past it: `hf auth revoke`, which signs nothing
(blocked above), and `--token`, which `hf` takes over `HF_TOKEN`
(`utils/_headers.py`, `get_token_to_send`), so a caller holding a write token
could have passed it and written.

- **Spellings.** Read in the pinned 2.7.0 and run there: every command that
  signs its calls with a token given on the command line takes it as `--token`
  (`TokenOpt`, `cli/_cli_utils.py`), with no short form or alias. Only
  `hf auth revoke` takes tokens as plain arguments. The parser (Click) takes no
  shortened long flag (`--tok` is an error), so one entry holds them all.
- **Read-only alone.** A Standard or Admin run may already write, and a
  program `hf` starts may take a `--token` of its own, which a block at every
  level would refuse.
- **Whose `--token` it is, at Standard and Admin.** `hf jobs run` leaves
  everything after the image to the program. `hf sandbox exec` and `hf sandbox
  spawn` do so only after `--`: `hf sandbox exec <id> -- prog --token ...`.
  Without the `--` they take the flag for themselves, as do `hf jobs uv run`,
  `hf jobs scheduled run` and `hf jobs scheduled uv run`: the call is signed
  with that token and the program never sees the flag. So a Standard run can
  act as another account with a token its caller passes, even by accident.
- **Not a way around it.** `hf auth login` and `hf auth switch` change the
  token kept in the profile's `HF_HOME`; `HF_TOKEN`, set on every run, is read
  first (`get_token`, `utils/_auth.py`). `--token-name` names a kept token and
  is left alone. `--forward-hf-token` (`hf sandbox create`) sends the
  profile's own.

## Re-audit

Bump `install.version` after reading the release notes; re-check the
`HF_HUB_*` opt-outs in `constants.py` and the command list for new
self-update or extension commands, and for any new way to pass, print or
revoke a token.

## Sign-in sheet (2026-12-14)

The key keeps its keystore name, variable and page. It gains the sign-in sheet's own wording where the vendor provides it: the vendor's name for the key, the step title and where to look on the page (`create_label`, `create_note`), and the vendor's own permission names per level (`permissions`).
