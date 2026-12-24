# FreeCAD: audit

Audited 2026-12-14 and revised after review. Upstream checks (registry survey; wheels, digests, installs and OSV; argparse prefixes and a live stdio handshake) ran in clean cloud sandboxes. Final checks are listed under [Checks](#checks).

| | |
|---|---|
| Upstream | https://github.com/neka-nat/freecad-mcp |
| License | `MIT` (PyPI metadata, the wheel's `LICENSE`, and GitHub all agree) |
| Program | `freecad-mcp` (open_source_mcp, runtime `stdio_mcp`) |
| Pin | `uv` `freecad-mcp` at exactly `0.1.34`, `no_auto_update: true`, wheels only (`--no-build`) |
| Auth | `none`, with one optional secret: the addon's RPC token (`FREECAD_MCP_TOKEN`) |
| Locality | `local_host_only` (it drives the FreeCAD open on its own machine); reachable from other machines and sandboxes by default, running there |
| Category | `web_media_design` / `design_3d`, beside Blender |

## Provenance

PyPI `freecad-mcp` 0.1.34, published 2026-12-14T02:56Z, the latest release on PyPI. The upstream tag `v0.1.34` is a lightweight tag on commit `987dfb4b929535db18e69bd5b714b905e94e9af4`. pill installs it with `uv tool install --no-cache --no-build freecad-mcp==0.1.34`.

How far the release can be trusted, said plainly:

- It was about five hours old when audited.
- It carries no PyPI attestations (the provenance endpoint answers 404), and the tag is unsigned.
- The sdist was built from an unclean tree: it holds a stray `.claude/settings.local.json`.
- pill never uses the sdist. It installs the wheel (`--no-build`), which is byte-identical to the source at the tag, and the 0.1.33 to 0.1.34 change is benign.

| File | SHA-256 |
|---|---|
| `freecad_mcp-0.1.34-py3-none-any.whl` | `93f7f27c56ecc50ae63f94f3c44a502b4d458377a4c40b9f719a88a96e5f2cf1` |
| `freecad_mcp-0.1.34.tar.gz` | `a8d0320ec6cbb2ff3f98adee1c227e33d8c00080db54884a20c40c6dcca72c1f` |

These are PyPI's published digests; the wheel's digest was recomputed from the downloaded file in the sandbox. `uv` checks them on install.

The wheel has one console script, `freecad-mcp` (`freecad_mcp.server:main`). It needs Python 3.12 or newer and depends on `mcp[cli]` (resolved to `mcp` 2.3.0), `pydantic`, `anyio`, `certifi`, `pyjwt` and `validators`.

### Wheel check (`--no-build`)

`uv pip compile --no-build` on `freecad-mcp==0.1.34` (uv 0.12.0) resolves to prebuilt wheels only, for Python 3.12 and 3.13, on every platform below:

| Platform | Result |
|---|---|
| `aarch64-apple-darwin` (macOS arm64) | OK, 39 packages |
| `x86_64-apple-darwin` (macOS x86_64) | OK, 39 packages |
| `x86_64-unknown-linux-gnu` (Linux x86_64) | OK, 39 packages |
| `aarch64-unknown-linux-gnu` (Linux arm64) | OK, 39 packages |
| `x86_64-pc-windows-msvc` (Windows x86_64) | OK, 41 packages |

A real `uv tool install --no-cache --no-build --python 3.12 freecad-mcp==0.1.34` on Linux x86_64 installed the script. `freecad-mcp --transport=stdio --help` exits 0. Over stdio (MCP `2025-06-18`), `initialize` answered as `FreeCADMCP` and `tools/list` returned 23 tools without FreeCAD running. Only Linux x86_64 was run end to end; the other platforms are verified by wheel resolution.

## The FreeCAD side: an addon the member installs

`freecad-mcp` is half of a pair. It talks XML-RPC to an addon, `FreeCADMCP`, which runs inside the FreeCAD GUI and listens on `localhost:9875` once its **Start RPC Server** button is pressed, or whenever FreeCAD opens if **Auto-Start Server** is ticked (upstream's default is off).

- The addon is **not** in the wheel, and pill does not install it. `setup_steps` sends the member to the archive of the pinned tag (`https://github.com/neka-nat/freecad-mcp/archive/refs/tags/v0.1.34.zip`, HTTP 200), whose `addon/FreeCADMCP` folder they copy. A GitHub tree folder cannot be downloaded as a folder, so the setup step links the archive instead of the tree folder. The upstream installation guide gives the `Mod/FreeCADMCP` folder for each platform.
- **Without a token, the RPC server answers any local program.** Upstream's `configuration.md` says that unless a token is set, "the RPC server has no authentication" and "any program that can reach the port … can call every tool, including `execute_code`". That holds on loopback too: while the server runs, any process or user on the machine can run Python in FreeCAD as the member. So the last setup step says to click **Start RPC Server** when working with Pill and to leave **Auto-Start Server** off, which keeps the window to the times the member chose. The setup steps no longer suggest ticking Auto-Start.
- The listener is FreeCAD's, opened by the member inside their own app, on loopback by default. pill opens no listener: the MCP server is a client of it.
- With **Remote Connections** off (the default), the addon only answers requests addressed to `localhost` or a loopback address, and it refuses any request carrying an `Origin` header, so a web page cannot call it.
- So this is `local_host_only`: the FreeCAD it drives is the one open on that machine, and its documents and paths are that machine's. `per_machine` is left out, so it is `true`. Like every connected integration, threads on other machines and in sandboxes reach it through the hub by default once their project has an access grant, and their calls run on that machine; the owner turns that off with the "Other machines and sandboxes" switch in Settings.

## Advisories

- OSV (`PyPI` / `freecad-mcp` @ `0.1.34`): none (`{}` from `/v1/query`).
- GitHub global advisories (`ecosystem=pip`, `affects=freecad-mcp`): none.
- GitHub repository advisories (`neka-nat/freecad-mcp`): one, **GHSA-v4pw-r6h3-v75q** (high, published 2026-09-24): "Web pages can run arbitrary Python in FreeCAD through the MCP addon's RPC server". It affects the **addon** (`FreeCADMCP`, ecosystem `other`) at `<= 0.1.24`. The pinned release, 0.1.34, carries the fix: the addon now refuses requests with an `Origin` header and checks `Host` (docs `configuration.md`, "Remote connections").
  - Because the member installs the addon by hand, an old copy could linger. The setup step says to copy the v0.1.34 addon "replacing any older copy".
  - `audit-integrations.mjs` does not match it to this manifest: the advisory names the package `FreeCADMCP (FreeCAD addon in neka-nat/freecad-mcp)`, not `freecad-mcp`, and its range excludes 0.1.34 in any case.

## Telemetry

None found. A search of the installed environment for `posthog`, `sentry_sdk`, `mixpanel`, `amplitude`, `segment.io` and telemetry senders matched only a Pygments lexer word list. The server makes no outbound HTTP call of its own; it reaches only the addon's XML-RPC port.

`env_overrides`: none needed. pill's baseline (`DO_NOT_TRACK=1`, `NO_UPDATE_NOTIFIER=1`, `OTEL_SDK_DISABLED=1`, `DISABLE_TELEMETRY=1`) applies.

Environment variables the program reads (`src/freecad_mcp/server.py` at `v0.1.34`): `FREECAD_MCP_TOKEN`, `FREECAD_MCP_LISTEN_TOKEN`, `FREECAD_MCP_ALLOW_INSECURE_REMOTE` and `FREECAD_MCP_RESTRICTED`. The node's environment never reaches the program. pill sets `FREECAD_MCP_TOKEN` only when the member has saved the optional `rpc_token` secret (see [Credentials](#credentials); not possible until secret storage and `stdio_mcp` hosting land), and it scrubs that value from everything the program prints. The other three are never set. It loads no `.env` file itself. The resolved `mcp` 2.3.0 reads no `FASTMCP_*` settings and no `.env` either. Its 1.x line did, but there `FastMCP.__init__` passed every field explicitly, and the transport is the pinned `--transport=stdio` in any case.

## Updates

There is no self-update command and no update check. Upgrades come only from a new pinned version in this manifest.

## Transport and flags

`runtime.args` pins `--transport=stdio`, in one word. The program is built on Python's `argparse` with abbreviations allowed, so a caller's words are checked against every unique prefix of every flag that would change what it connects to or where it listens:

| Flag | Why it is blocked |
|---|---|
| `--transport` | `streamable-http` and `sse` open an HTTP listener |
| `--listen-host`, `--listen-port`, `--listen-token`, `--allowed-host`, `--allow-insecure-remote` | shape that listener |
| `--host` | points the server at a FreeCAD RPC server on another machine |
| `--auth-token` | puts a secret in argv, where other users can read it |
| `--freecadcmd` | names any command to run for `execute_code_headless` |

`blocked_flags` lists these 9 flags and all 58 of their abbreviations that argparse resolves to one of them, 67 entries in all. A harness built on the real parser (`parser._parse_optional` on `freecad_mcp.server`'s own `ArgumentParser`) confirmed each one resolves to a blocked flag. The shorter prefixes `--a`, `--al`, `--all`, `--allo`, `--allow`, `--h`, `--l`, `--li`, `--lis`, `--list`, `--liste`, `--listen` and `--listen-` are ambiguous and refused by argparse itself. A `--flag=value` spelling is caught too, because flags match on the name before `=`. pill's own pinned `--transport=stdio` is the manifest's and never refused.

Allowed: `--restricted` (turns off Python, headless and FEM tools; it needs the addon configured the same way) and `--only-text-feedback`.

## MCP tools and tiers

The 23 tools: `create_document`, `create_object`, `edit_object`, `delete_object`, `execute_code`, `execute_code_async`, `execute_code_headless`, `get_task_status`, `get_async_status`, `get_view`, `insert_part_from_library`, `get_objects`, `get_object`, `get_parts_list`, `reload_document`, `list_documents`, `get_rpc_status`, `run_fem_analysis`, `create_spatial_comment`, `list_spatial_comments`, `propose_spatial_comment_resolution`, `delete_spatial_comment` and `get_current_selection_anchor`. None carries MCP annotations.

They edit documents and run Python (`execute_code*`) with the member's permissions, so there is no honest read-only level: `capability_tiers` is `["standard"]`. The safety notes say what `execute_code` can reach and to confirm before a script saves, exports or deletes.

## Network

`permissions.network` is empty: the only connection is to the addon on `localhost`. The FreeCAD parts library tool reads the member's local FreeCAD library.

## Credentials

Nothing to sign in to: `flow: none`. `test_args` is `--help` (after the pinned `--transport=stdio`), which proves the program installed and starts. It does not prove FreeCAD is open; agents check that with the `get_rpc_status` tool.

The addon's optional auth token is not only for remote connections. With a token set, the RPC server "answers only requests that carry the token", from this machine as well as others. Without one, any local process can call every RPC tool, `execute_code` included, while the server is running.

pill wires that token as an optional secret under `auth.flow: "none"`: `auth.secrets` holds `rpc_token` (`env: "FREECAD_MCP_TOKEN"`, `"required": false`). Once the node can store integration secrets and host `stdio_mcp` servers (see [Known gaps](#known-gaps)), a member who sets an auth token in the addon saves the same token in pill. It is then kept in the keystore, handed to the program in `FREECAD_MCP_TOKEN` only when it was saved, and scrubbed from the program's output like any secret. Left empty, the variable is never set and the server talks to an addon running without a token, as before. The validator accepts secrets under `flow: none` only when every one says `"required": false`, so the token can never block setup. The last setup step suggests the token, and keeps its warning to leave **Auto-Start Server** off when running without one. `--auth-token` stays blocked: the token goes through the environment, never argv.

## Live addresses

| Address | Status (2026-12-14) |
|---|---|
| `setup_url` https://github.com/neka-nat/freecad-mcp/blob/v0.1.34/docs/installation.md | 200 |
| https://github.com/neka-nat/freecad-mcp/archive/refs/tags/v0.1.34.zip | 200 (redirects to codeload.github.com) |
| https://github.com/neka-nat/freecad-mcp/tree/v0.1.34/addon/FreeCADMCP | 200 |
| https://github.com/neka-nat/freecad-mcp/blob/v0.1.34/docs/configuration.md | 200 |
| https://www.freecad.org/downloads.php | 200 (redirects to https://www.freecad.org/download/) |

## Checks

- Repository checks, all run in one clean cloud sandbox: `audit-integrations.mjs --offline` (67 integrations, 0 invalid), `--offline --require-icons --only freecad,openscad` (0 invalid, no icon warnings), `--self-test` (passed) and the online `--only freecad,openscad` run (pinned = latest, no advisories, no failed lookups). `cargo test --locked -p pill-plugin --no-fail-fast` fails only the three hardcoded roster counts (`integration_manifest.rs:3153` and `:3229`, `schema_validation.rs:764`: 65 built-ins, 7 in Web, Media & Design), which are to be replaced with floors. With those numbers raised to 67 and 9 in the sandbox copy only, `integration_manifest` passes 128 of 128 and `schema_validation` 24 of 24, so `IntegrationManifest::check(None, true)` and the JSON round trip hold for this manifest.
- argv only: `runtime.command` is the bare program name; nothing runs through a shell.
- No webhooks: no HTTP transport is reachable through allowed arguments, `permissions.public_webhook` is absent, and there are no triggers.
- No TLS downgrades: no `*_VERIFY_SSL`, `NODE_TLS_REJECT_UNAUTHORIZED`, `*_INSECURE` or CA-override variable is set.
- No artificial fences: the safety notes describe what the tools do and ask for nothing upstream does not.

## Known gaps

- The addon is a manual, member-side install. pill cannot pin or checksum it; the setup step points at the pinned tag.
- `capability_tiers` has no read-only level, because the MCP tools cannot be filtered one by one.
- `execute_code` is a full Python runtime inside FreeCAD. `--restricted` would remove it, but it needs the member to configure the addon for restricted mode too, so the manifest does not force it.
- **The token cannot reach the server yet.** `FREECAD_MCP_TOKEN` is declared as an optional secret in the manifest (`auth.secrets`, `rpc_token`, `"required": false`), and the validator and the runner already accept, inject and scrub it. It reaches the server only once node secret storage (nothing writes a node's integration secrets yet) and `stdio_mcp` hosting land. Until then, run the addon without an auth token, and keep Auto-Start Server off.
- **The token is optional, not enforced.** pill passes `FREECAD_MCP_TOKEN` when the member saves one, but it cannot see whether the addon has a token set. A member who runs the addon without one still has the unauthenticated window while the server runs, so the setup step still says to leave Auto-Start off in that case.
- **`execute_code_headless` may not find FreeCAD on macOS.** It looks up `freecadcmd` (or Snap's or Flatpak's launcher) on `PATH`, and the macOS `FreeCAD.app` does not put it there. `--freecadcmd` would point it elsewhere, but it stays blocked because it names any program to run. The other tools are unaffected.
- **stdio MCP hosting is not wired yet**: `test_args` and `blocked_flags` take effect once the node hosts `stdio_mcp` integrations. That host should start servers in a working folder pill controls.
