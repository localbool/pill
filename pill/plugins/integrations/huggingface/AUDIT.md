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

## Re-audit

Bump `install.version` after reading the release notes; re-check the
`HF_HUB_*` opt-outs in `constants.py` and the command list for new
self-update or extension commands.

## Sign-in sheet (2026-12-14)

The key keeps its keystore name, variable and page. It gains the sign-in sheet's own wording where the vendor provides it: the vendor's name for the key, the step title and where to look on the page (`create_label`, `create_note`), and the vendor's own permission names per level (`permissions`).
