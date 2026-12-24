# Audit: CourtListener (`dev.pill.courtlistener`)

Audited 2026-12-14. The upstream checks ran in clean cloud sandboxes, covering:
- PyPI, the wheel check on five platforms, a real install, advisories;
- the wheel's source, dependency wheels, sign-in pages;
- the hosted server and its metadata, and the wheel check on Python 3.13 and 3.14 (Linux x86_64);
- the hosted build `64c16aa` against the repository at that commit, its tools and their annotations.

| | |
|---|---|
| Upstream | https://github.com/freelawproject/courtlistener-mcp |
| License | Manifest: `LicenseRef-Proprietary-Remote-MCP` (a hosted server). Source: `BSD-2-Clause` (GitHub and PyPI agree) |
| Maintainer | Free Law Project, the nonprofit that runs CourtListener |
| Shipped as | Free Law Project's own hosted copy, `https://mcp.courtlistener.com/` (`official_remote_mcp`) |
| Pin | none: a hosted server has no version to pin. Its `/health` reported build `64c16aa` on 2026-12-14: v1.3.3 plus 11 unreleased commits |
| Category | `research_data` / `papers_reports` |

## Why the hosted server, not the PyPI package

The catalog request named the PyPI package `courtlistener-mcp==1.3.3` (uv, `stdio_mcp`). That package was audited and **can't be installed the way Pill installs Python tools**:

- **Wheels only.** Pill runs `uv tool install --no-cache --no-build courtlistener-mcp==1.3.3` and never builds from source. One dependency, `eyecite` (needs `fast-diff-match-patch>=2.0.0`), has no wheel for most current setups. `fast-diff-match-patch` 2.1.0 ships wheels only for CPython 3.6 to 3.12, and none for Linux arm64 at all.
- **`uv pip compile --no-build` results** (uv 0.12.0):

| Platform | Python 3.12 | Python 3.13 | Python 3.14 |
|---|---|---|---|
| macOS arm64 | OK, 81 packages | fails | not run |
| macOS x86_64 | OK, 81 packages | fails | not run |
| Linux x86_64 | OK, 81 packages | fails | fails |
| Linux arm64 | fails | fails | not run |
| Windows x86_64 | OK, 82 packages | fails | not run |

- **The real install failed too.** On the sandbox's default Python 3.13, `uv tool install --no-cache --no-build courtlistener-mcp==1.3.3` failed with the same `fast-diff-match-patch` hint and installed no program.
- **No way to pin Python.** The manifest has no field for a Python version, and uv uses whichever interpreter it finds first. A node with Python 3.13 or 3.14 (current Homebrew, most new Linux releases) would fail. So would every Linux arm64 node.

The package has no other route to Pill: `allow_scripts` would build `fast-diff-match-patch` (C++) from source, which the wheels-only rule exists to avoid.

What the package audit found, kept here for the next attempt:
- **Wheel.** `courtlistener_mcp-1.3.3-py3-none-any.whl` SHA-256 `e8f922aa863984a2e0571e444f9fbba72da7c7cfe6ccba6f70421bd241e5a6f3`; sdist `courtlistener_mcp-1.3.3.tar.gz` `ac5bdfb03b338abc145229fd0695ca27f5b8cf34d59b7620e8d57af82ad4bac8`. Both are PyPI's published digests, uploaded 2026-12-07 and re-read in the sandbox. The wheel digest was also checked against a fresh download.
- **Program.** One console script, `courtlistener-mcp` (`courtlistener_mcp.server.main:main`). It takes no arguments and calls FastMCP's `mcp.run()`, which is stdio. HTTP mode is a separate ASGI app (`server/app.py`) for gunicorn/uvicorn, which the script never starts, so there are no `--transport`/`--host`/`--port` flags to block.
- **Telemetry.** `sentry_sdk.init` runs only in `server/app.py`, the HTTP app, with `SENTRY_DSN` unset by default. Prometheus metrics are only served over HTTP. The stdio path sends nothing but CourtListener API calls.
- **Credential.** In stdio mode the API token comes from `COURTLISTENER_API_TOKEN` (`tools/base.py` `get_client`).
- **Advisories.** OSV (`PyPI` / `courtlistener-mcp` @ 1.3.3): none (`{}`). GitHub repository advisories: none (`[]`). GitHub global advisories (`pip`, `courtlistener-mcp`): none (`[]`). Upstream tags: `v1.3.0` to `v1.3.3`; the repository is not archived.

When `fast-diff-match-patch` publishes CPython 3.13+ and Linux arm64 wheels, or the contract gains a Python version pin, re-audit it as an `open_source_mcp` (`api_key_guided`, `COURTLISTENER_API_TOKEN`).

## The hosted server

| Check (2026-12-14) | Result |
|---|---|
| `POST https://mcp.courtlistener.com/mcp` (MCP `initialize`, no token) | **HTTP 401**, `WWW-Authenticate: Bearer scope="openid api wiki email profile", resource_metadata="https://mcp.courtlistener.com/.well-known/oauth-protected-resource"` |
| RFC 9728 `/.well-known/oauth-protected-resource` | **HTTP 200**: `resource` `https://mcp.courtlistener.com/`, `authorization_servers` `["https://mcp.courtlistener.com/"]`, scopes `openid api wiki email profile` |
| RFC 8414 `/.well-known/oauth-authorization-server` | **HTTP 200**: `authorization_endpoint` `/authorize`, `token_endpoint` `/token`, **`registration_endpoint` `/register`** (dynamic client registration), `client_id_metadata_document_supported: true`, `code_challenge_methods_supported: ["S256"]`, `token_endpoint_auth_methods_supported: ["none", "private_key_jwt"]`, revocation endpoint |
| `/health` | `{"status":"healthy","version":"64c16aa", ...}` |

- **Same code as the package, plus 11 commits.** The server is this package's HTTP mode: `CourtListenerOAuthProxy` in `auth/proxy.py` brokers the CourtListener sign-in, with `mcp_base_url` defaulting to `https://mcp.courtlistener.com` (`settings.py`). The build it runs, `64c16aa`, is `v1.3.3` (`2dc1ee9`) plus 11 commits listed under "Upcoming" in `CHANGES.md`: among them #76 (wiki edit tools, reviewed before saving), #132 (tools gated by OAuth scope), #131/#135 (refresh-token fixes) and #145/#146 (tool errors, API client 2.2.2). Checked by cloning the repository at `64c16aa` in a clean cloud sandbox.
- **Path.** `McpPathAlias` serves `/mcp` as an alias of `/`. The manifest uses the documented root address `https://mcp.courtlistener.com/`, which is also the resource its metadata names.
- **Documentation.**
  - https://wiki.free.law/c/courtlistener/help/api/mcp (HTTP 200).
  - Its page "Using the CourtListener MCP in Claude, ChatGPT, and Other AI Assistants" is the `setup_url`. It names `https://mcp.courtlistener.com/` and a sign-in with a CourtListener account.
  - The repository README says fuller documentation is "coming soon".

### Tier and license

- **Tier.** `official_remote_mcp`: Pill calls the vendor's own hosted server, so the tier must match the runtime.
- **License.** `LicenseRef-Proprietary-Remote-MCP`, as `integration.md` asks of a hosted server (line 69, and the License rule at lines 484-486), changed from `BSD-2-Clause` on review. The source stays `BSD-2-Clause`, at `upstream_repo`, and the `tips` entry and first safety note say so.
- **What the badge says.** The tier's badge reads "closed-source hosted server". That holds in practice: Pill can't check that the copy Free Law runs matches the published source. The first safety note says exactly this.

## Runtime review

- **Where it runs.** `hub_direct`: no program runs on any node, and nothing listens.
- **Sign-in.** `remote_mcp_oauth` with S256 PKCE and the RFC 8707 `resource` `https://mcp.courtlistener.com/`. The member signs in with a CourtListener account (free); profiles are `oauth_token_set`. Machine-to-machine use with `Authorization: Token <api token>` is documented by Free Law, but not used: the hub's remote sign-in is OAuth.
  - **Client.** `auth.remote_mcp_oauth.registration` is left at `auto`. The server advertises both `client_id_metadata_document_supported: true` and a `registration_endpoint`. The hub prefers a Client ID Metadata Document over registration where the manifest names one (`cimd_url`), as the MCP spec of 2025-11-25 asks. Pill publishes no document yet, so no `cimd_url` is set and the sign-in registers a public client (RFC 7591, loopback redirect, `token_endpoint_auth_method: none`). Adding `cimd_url` later switches it to CIMD with no other change.
  - **Re-read 2026-12-15** (in a clean cloud sandbox, 00:04 UTC): the 401 challenge, RFC 9728 and RFC 8414 metadata are as in the table above, `client_id_metadata_document_supported: true` included.
  - **Token methods.** The server takes `none` and `private_key_jwt` only, so a member's own client with a secret (`client_secret_basic` or `client_secret_post`) is refused before anything is sent, never tried.
- **Network.** `mcp.courtlistener.com` only. The CourtListener sign-in page opens in the member's browser.
- **Triggers.** None.
- **Telemetry.** On the hosted copy this is Free Law's own operations (Sentry, Prometheus); Pill sends nothing extra.

### Tools and access levels

The PyPI release `v1.3.3` defines 27 tools. The hosted build `64c16aa`, which Pill connects to, defines **31: 18 read-only-hinted and 13 write**. It adds four wiki tools (#76).

| | Tools at `64c16aa` |
|---|---|
| Read-only (18, `read_only_hint=True`) | `search`, `get_more_results`, `get_counts`, `read_document`, `search_document`, `call_endpoint`, `get_endpoint_item`, `get_endpoint_schema`, `get_choices`, `get_api_usage`, `extract_citations`, `analyze_citations`, `resume_citation_analysis`, `wiki_search`, `wiki_list_pages`, `wiki_read_page`, **`wiki_propose_edit`**, **`wiki_propose_new_page`** |
| Change the member's account (13, `read_only_hint=False`) | `create_search_alert`, `delete_search_alert`, `subscribe_to_docket_alert`, `unsubscribe_from_docket_alert`, `create_tag`, `update_tag`, `delete_tag`, `add_docket_to_tag`, `remove_docket_from_tag`, `pray_for_document`, `withdraw_prayer`, **`wiki_confirm_edit`** (destructive), **`wiki_discard_edit`** |

**The wiki edit tools.**
- `wiki_propose_edit` and `wiki_propose_new_page` draft a change and save nothing. The draft is shown in a review view, an MCP App served as `ui://courtlistener/wiki-edit.html`. The model only gets a short `{"message": ...}`.
- `wiki_confirm_edit` (Save) and `wiki_discard_edit` (Discard) are **app-only**: their `_meta` carries `ui.visibility: ["app"]` (`lib/views.py` `app_tool_meta`). Save takes a single-use token that the propose result carries in `_meta`, never meant for the model. A save publishes to wiki.free.law under the member's name.
- The write tools are listed only for OAuth sign-ins with the `openid`, `wiki` and `email` scopes (`ToolScopeAccess`, #132). The server asks for those scopes, so a Pill sign-in sees them.
- Pill shows no MCP App views, so these tools have no review step here. A safety note tells agents never to call `wiki_confirm_edit` or `wiki_discard_edit`, and that the propose tools only draft. It also says the engine below hides and refuses them, as a second layer.
- **The hub's remote-MCP engine holds this** (`pill/crates/hub/src/remote_mcp.rs`). A tool whose `_meta.ui.visibility` is given and does not list `"model"` (`wiki_confirm_edit`, `wiki_discard_edit`) is hidden from agents and refused if called. `_meta` is stripped whole from every tool agents see, and from every call's result and each content item, so the propose result's single-use Save token never reaches a model. The engine is not yet wired into the hub's run path, which is separate work; until it is, nothing runs this entry. The safety note keeps its own instruction never to call the two tools, so agents are told directly whether or not the engine is in the path.

- **Levels.** `capability_tiers` is `read_only` and `standard`.
- **Read-only is held three ways, never advisory alone** (`auth.remote_mcp_oauth.read_only_enforcement: "both"`):
  - **The safety note.** On a Read-only grant, agents are told to only search, read and analyze, and never to create or delete alerts or tags or pray for a RECAP document. This holds today, while the engine below is not yet in the run path.
  - **Scopes.** A Read-only sign-in asks for `openid api email profile`, without `wiki`. The server lists its 13 write tools only to sign-ins holding `openid`, `wiki` and `email` (`ToolScopeAccess`, #132), so it never offers them to a Read-only grant. The engine checks the token answer's `scope` against what was asked (`granted_within`).
  - **Annotations.** The engine lists and calls only the tools annotated `readOnlyHint: true` without `destructiveHint: true` (the 18 above), and refuses anything else.
  - The scope check and the tool filter take effect once the run path is wired to the engine (`ToolPolicy::new`, `tools_for_model`, `authorize_tool_call`).
  - **Standard** asks for `openid api wiki email profile`, the five scopes the server's own `WWW-Authenticate` challenge names.

## Checks

- **No webhooks.** No listener, no triggers, `permissions.public_webhook` absent. Search and docket alerts are CourtListener emailing the member, not anything Pill receives.
- **No artificial fences.** The safety notes ask for confirmation only for alert, tag and RECAP-prayer changes, which act on the member's account or send them email, and forbid those changes only on a Read-only grant. The wiki note forbids only the two app-only buttons, which upstream never meant the model to press. The note on API limits repeats CourtListener's own per-account limits.
- **Not legal advice.** A safety note asks agents to quote and cite, and to flag possibly overturned cases or incomplete dockets.

## Re-audit

Re-check the hosted server's metadata and Free Law's MCP wiki when they change. Re-try the PyPI package when the wheels above exist.
