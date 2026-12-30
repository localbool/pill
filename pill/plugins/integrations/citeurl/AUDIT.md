# CiteURL: audit

Audited 2026-12-21. Installs, runs and sums checked in clean cloud sandboxes (Ubuntu 24.04, x86_64).

| | |
|---|---|
| Upstream | https://github.com/raindrum/citeurl |
| License | `MIT` (GitHub `LICENSE.md` and PyPI agree; copyright Simon Raindrum Sherred) |
| Program | `citeurl` (open_source_cli, runtime `cli`) |
| Pin | `uv` `citeurl` at exactly `12.0.4`, with `markdown` at exactly `3.11.4`, `no_auto_update: true` |
| Auth | `none` |
| Category | `research_data` / `papers_reports` |

## Why CiteURL

A brief, motion or memo cites cases, statutes and regulations. Before checking those against an online source, an agent should pull out the bare citations on the member's own computer, so that the document's text never leaves it. CiteURL does exactly that: a regular-expression and YAML template engine that finds citations, resolves short forms (`Id. at 444`, `Brown, 347 U.S. at 494`) to the authority they point back to, and builds a link to a free copy of each authority (CourtListener for case law, the Cornell LII for the US Code, eCFR for the CFR, and state legislatures' own sites). Its default templates cover about 130 US federal and state sources; more can be added with YAML templates (`-t`).

The other open-source candidate, Free Law Project's `eyecite` 2.7.8, ships no command-line program, and one of its dependencies (`fast-diff-match-patch` 2.1.0) has no wheels for CPython 3.13, 3.14 or Linux arm64, so it cannot be installed from wheels on most platforms.

## Provenance

PyPI `citeurl` 12.0.4 (uploaded 2026-09-25), installed with `uv tool install --no-cache --no-build --with markdown==3.11.4 citeurl==12.0.4` from wheels only.

| File | SHA-256 |
|---|---|
| `citeurl-12.0.4-py3-none-any.whl` | `0bb77722fc112f61a4f00768d993692e53b8eecc158a4f002c69fc4c66f2e9c2` |
| `citeurl-12.0.4.tar.gz` | `c3e8a1940e95d3f42778d7f523ae1d9f2e03805cc44d0a6d0457d312eb45faad` |
| `markdown-3.11.4-py3-none-any.whl` | `2e30b19cead1968f391206e184ca67dfe6805c2eb8f383fb07b4dc90f8288075` |
| `markdown-3.11.4.tar.gz` | `c911a757f33d64a2578bed2d20c57e007b2aedd8a67bceabd593b31143d54ead` |

PyPI's published digests, re-read in the sandbox; the CiteURL files' were also recomputed from a fresh download.

**An undeclared dependency.** `citeurl/__init__.py` imports its Python-Markdown extension (`mdx.py`), which imports `markdown`, but the package declares only `pyyaml` (`install_requires`), and none of its extras (`web`, `config`, `full`) adds `markdown`. Installed alone, every command, `--help` included, exits with `ModuleNotFoundError: No module named 'markdown'`. `markdown` 3.11.4 (BSD-3-Clause, pure Python, no dependencies of its own) is installed beside it at an exact version (`install.with`).

**Python.** `markdown` 3.11.4 needs Python 3.11 or newer, so CiteURL here does too. uv installs with the machine's default Python where it is new enough; an older 3.11 or 3.12 is covered by the `argparse` rule under Blocked flags.

**Wheels on every platform.** `uv pip compile --no-build` of `citeurl==12.0.4` with `markdown==3.11.4` resolves from wheels alone (`citeurl`, `markdown`, `pyyaml` 6.0.5) on CPython 3.12, 3.13 and 3.14, each on macOS arm64, macOS x86_64, Linux x86_64, Linux arm64 and Windows x86_64: 15 of 15. CiteURL declares no Python version; `markdown` needs 3.11 or newer.

**Dependencies installed.** `pyyaml` and `markdown` only. The `web` extra's `flask` and `gevent` and the `config` extra's `appdirs` are left out and were confirmed absent.

**Advisories.** OSV lists none for `citeurl` 12.0.4, `pyyaml` 6.0.5 or `markdown` 3.11.4.

## Telemetry

None. Outside `web/server.py` (only reached through `host`, blocked below), no module imports `socket`, `http`, `requests`, `httpx` or `aiohttp`; `web/resources.py` uses `urllib.parse` only to build URL strings. Nothing reports usage.

pill's baseline (`DO_NOT_TRACK=1`, `NO_UPDATE_NOTIFIER=1`, `OTEL_SDK_DISABLED=1`, `DISABLE_TELEMETRY=1`) applies.

## Templates and configuration

- Template files are read with `yaml.safe_load` (`citator.py`). A file holding `!!python/object/apply:os.system [...]` is refused with a parse error and runs nothing.
- With `appdirs` installed, CiteURL would create a user config folder and load every `.yaml`, `.yml` or `.json` file in it. `appdirs` is an optional extra this pin leaves out, so no config folder is created or read; were it ever present, `xdg_env` isolation keeps that folder inside the profile.

## Updates

No self-update command exists.

## Network

None. Every command below (`process -a -i`, `process -m -i`, `process -i` to HTML, `lookup`, a custom `-t` template, `makejs`) was run inside a network namespace with no interfaces (`unshare -rn`) and succeeded. Links are only written into the output, never fetched. `permissions.network` is empty.

Test document: a synthetic brief with Supreme Court, federal appellate and California cases, `Id.` and short-form citations, the US Code, the CFR and the California Code of Civil Procedure, plus a unique marker line. `process -a` listed 8 authorities (`347 U.S. 483` with 2 references, `384 U.S. 436` with 2, `123 F.3d 456`, `42 U.S.C. § 1983`, `29 C.F.R. § 1630.2`, `California Civil Procedure Code § 425.16`, `45 Cal. 4th 100`, `18 U.S.C. § 1030`), each with its source and link, and none of the document's prose: the marker and the surrounding sentences never appeared.

## Credentials

`none`.

## Blocked subcommands

- `host` and its alias `h`: serves a citation lookup web app over HTTP on port 53037, on the local network with `-s`. A long-running server, not a per-call command. (Without `flask` it fails at import anyway.)

`argparse` takes no abbreviations of subcommands here: `ho`, `proc` and `look` are rejected as invalid choices.

## Blocked flags (`runtime.blocked_flags`)

The runner refuses these flags when a caller passes them, before anything starts: a one-letter flag inside any short-flag cluster (case-sensitive), a longer flag by its exact name before `=` in any ASCII case, and a scoped flag wherever its subcommand runs. Python's `argparse` takes any unique prefix of a long option, so each is listed by name.

- `-b`, `--browse`, `--b`, `--br`, `--bro`, `--brow`, `--brows` (every level): on `process`, writes the linked text to a temporary HTML file and opens it in the default browser; on `lookup`, opens the citation's link in the browser. Both were confirmed with `--bro` and `--b`.
- `-o`, `--output`, `--o`, `--ou`, `--out`, `--outp`, `--outpu` (`read_only` only): on `process` and `makejs`, writes to a file, replacing whatever is at that path. Confirmed with `--outp` and the cluster `-mo`. At Read-only access everything prints to stdout instead. At Standard access they pass.

**Older Python (3.11.0 to 3.11.8, 3.12.0 to 3.12.2): `runtime.argparse_clusters`.** On those releases `argparse` reads the text after `=` in a single-dash word of a flag that takes no value as more flags: `process -m=b` is `-m -b`, `lookup -s=b` is `-s -b`, and `process -m=ox` is `-m -o x`. CiteURL's flags that take no value are `-m`, `-r` and `-n` on `process` and `-s` and `-n` on `lookup`. Python 3.11.9 and 3.12.3 fixed this (an `=` ends the cluster there), and 3.13 and 3.14 are unaffected. The manifest sets `runtime.argparse_clusters`, so the runner, the hub and the node also match a one-letter blocked flag after `=` in a single-dash word: those spellings are refused (`-b` at every level, `-o` at Read-only access) whatever Python the machine runs. A value given after `=` that holds `b` (or `o` at Read-only) is refused too; the caller passes it as its own word.

## Levels

- `read_only` (`runtime.tier_subcommands`): `process` and `lookup` (and their aliases `p` and `l`) only, with the output and browser flags above refused, so they print and write nothing. Help is `process -h` or `lookup -h`; a bare `--help` before any subcommand does not run at this level.
- `standard`: also `makejs` (`m`), which exports CiteURL as JavaScript or a full HTML page, and `-o` on `process` and `makejs`.

## Checks

- argv only: `runtime.command` is the bare program name; nothing runs through a shell.
- No webhooks: `host` is blocked, `permissions.public_webhook` is absent, and there are no triggers.
- No TLS downgrades: no `*_VERIFY_SSL`, `NODE_TLS_REJECT_UNAUTHORIZED`, `*_INSECURE` or CA-override variable is set.
- No artificial fences: the safety notes ask only for a trailing newline, a citation as an argument, and a new output file.

## Known gaps and design notes

- `process` drops the last character of its input, whether read with `-i` (`f.read()[0:-1]`) or piped in on stdin (`stdin.read()[0:-1]`, both in `cli.py`). With a trailing newline that is harmless; without one, a final citation loses its last digit (`18 U.S.C. § 1030` was read as `§ 103`). The safety notes ask agents to make sure the text ends with a newline.
- Stdin is read when the command line is parsed, by `process`'s default first, so text piped into `lookup` never reaches it ("Couldn't recognize citation."). The safety notes ask for the citation as an argument.
- `lookup -s` (strict) matches as `process` does, case-sensitively: `42 usc 1983` is not recognized there, while the default `lookup` recognizes it.
- A match is a pattern, not proof: CiteURL does not check that an authority exists or says what is claimed. The safety notes point to CourtListener for that.
- Text given as words on the command line is visible to other local processes; the safety notes ask for `-i` with a file.
- On Python 3.14 a `SyntaxWarning` about an escape sequence in `citator.py` is printed to stderr; output is unaffected.

## Re-audit

On each new release, check whether `markdown` is declared (and drop the extra pin if so), re-run the offline brief test and the wheel matrix, and check that `flask`, `gevent` and `appdirs` stay optional.
