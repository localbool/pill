# Neon: audit

Audited 2026-12-23, when the entry moved from the `neon` CLI and an API key to Neon's own hosted MCP server. The checks below are unauthenticated: no Neon account was used.

| | |
|---|---|
| Tier | `official_remote_mcp`: hosted server that its vendor runs |
| Server | `https://mcp.neon.tech/mcp` (Neon's own hosted server, Streamable HTTP) |
| Documentation | https://neon.com/docs/ai/neon-mcp-server (HTTP 200) |
| License | `LicenseRef-Proprietary-Remote-MCP` |
| Install | `remote_mcp`: nothing to install, so no version or checksum to pin; the hub calls the server itself (`hub_direct`), `no_auto_update: true` |
| Sign-in | `remote_mcp_oauth`: OAuth 2.1, PKCE (S256), dynamic client registration |
| Levels | `read_only` and `standard`; Read-only held by both scope and tool annotations (`read_only_enforcement: "both"`: `read` on Read-only, `read write` on Standard) |
| Category | `software_cloud / databases` |

Neon's server covers projects, branches, computes, schema, SQL, roles and connection strings, and can call the rest of Neon's API. Neon recommends it for development and testing, not for production databases; a tip says so.

Neon publishes the server's source at https://github.com/neondatabase/mcp-server-neon. Pill can't check the copy that runs at this address, so the entry says who runs it and that Pill cannot inspect it.

## Live checks (2026-12-23 UTC)

- `POST /mcp` (an MCP `initialize`) with no token: **HTTP 401**, `WWW-Authenticate: Bearer error="invalid_token", …, resource_metadata="https://mcp.neon.tech/.well-known/oauth-protected-resource/mcp"`.
- **RFC 9728**, that address: **HTTP 200**, `resource` `https://mcp.neon.tech/mcp`, `authorization_servers` `["https://mcp.neon.tech"]`.
- **RFC 8414** `https://mcp.neon.tech/.well-known/oauth-authorization-server`: **HTTP 200**, `issuer` `https://mcp.neon.tech` (exact), authorize, token, register and revoke under `https://mcp.neon.tech/api/`, `scopes_supported` `["read", "write"]`, `token_endpoint_auth_methods_supported` including `none`, `code_challenge_methods_supported` `["S256"]`.
- **Dynamic client registration (RFC 7591):** a public client (`token_endpoint_auth_method` `none`) was accepted (HTTP 200) with the hub's callback (`https://<hub>/oauth/remote-mcp/callback`) and with a loopback one (`http://127.0.0.1:<port>/callback`); the answer also holds a `client_secret`, which the hub leaves out for a public client. Neither client was used to sign in.

## Sign-in

`registration` is left at `auto`, so the hub registers a public PKCE client itself, and `redirect_uri` is left out, so the sign-in returns to the hub's own callback, or to loopback where the hub has no public address. The member types no client ID, secret or key. The hub keeps each profile's tokens (`oauth_token_set`).

## Read-only

Held twice. A Read-only profile asks Neon for `read` alone, and Neon's documentation says it holds such a sign-in on its own side, running SQL in a `READ ONLY` transaction. On top of that the hub lists and calls only tools Neon marks `readOnlyHint: true` and never `destructiveHint: true`; any other call is refused before it reaches Neon. A tool left unmarked is treated as one that writes.

**What this costs:** Neon documents that `run_sql` and `explain_sql_statement` keep `destructiveHint: true` in read-only mode too. Pill refuses a tool so marked, so a Read-only profile runs no SQL at all, not even a `SELECT`. A tip and a safety note say so. `read_only_enforcement: "oauth_scopes"` would let those through on Neon's word alone.

**Standard** may call every tool the member's own Neon permissions allow. By default nothing in Pill holds such a call until the member says yes, so the safety notes tell agents what to confirm first.

## Triggers

Read on 2026-12-26 from what the deployed server itself says it offers, https://mcp.neon.tech/api/list-tools (public, no sign-in; the three tools below are there with `?readonly=true` too), and from the published source at `42b706d47e39c1c7aa6d3256a5d81d88edab1781`, whose snapshot of the hosted `tools/list` holds each answer's schema and annotations. No Neon account was used.

| Trigger | Tool and arguments | Answer (`structuredContent`) |
|---|---|---|
| `operations.status_changed` | `list_operations` `project_id`, `limit: 100` | `{"data": [{"id", "action", "status", "branch_id", "endpoint_id", "error", ...}]}` |
| `branches.changed` | `list_branches` `project_id` | `{"data": [{"id", "name", "current_state", "default", "protected", ...}]}` |
| `service.status_changed` | `list_incidents`, no arguments | `{"data": {"status", "updated_at", "incidents", "maintenance", "affected_components", ...}}` |

- **Only reading.** The hub calls a tool only if the server's own `tools/list` gives it `readOnlyHint: true` and no `destructiveHint: true`, looked at under each sign-in; otherwise the trigger calls nothing and says why. All three are `readOnlyHint: true`, `destructiveHint: false` in the snapshot.
- **No SQL, and no compute woken.** `run_sql`, `run_sql_transaction` and `explain_sql_statement` run what they are given and are never polled; nor are `call_api`, which reaches the whole of Neon's API, and the log queries. Operations and branches are read from Neon's management API, the incidents from its status page: none connects to a database.
- **`data` is always there.** The server wraps every answer as `{"data": ...}` and holds it to the schema, where `data` is required, so an empty list is `[]`.
- **Newest first.** The API's reference doesn't state the order of operations. Neon's own example (https://neon.com/docs/manage/operations) lists them from the newest back, and the cursor of a page is the time of its last one, so the next page is older. Without `limit` the tool reads every page, six months of them.
- **Branches come whole.** Without `limit` the tool reads every page, so `removed` means deleted. Past 1,000 the poll fails and says so.
- **What ended first.** An operation that had finished by the first poll is noted and not told, as its description says.
- **Written by others.** Branch names and an operation's error are free text; the event schemas say neither is an instruction.
- **Pace.** 60 seconds for operations, 120 for branches, 300 for the status page.

## Network

`permissions.network` lists only the hosts the server and its sign-in use:

| Host | For |
|---|---|
| `mcp.neon.tech` | the MCP server and its authorization server |

## Privacy and safety

- **Where it runs.** `hub_direct`: the hub calls Neon itself. No program runs on any node and nothing listens.
- **Data.** What an agent reads or changes goes through Neon's servers. A tip and the first safety note say so.
- **No telemetry, no webhooks.** Pill sends none and registers no inbound endpoint; every call is a request the hub makes.
- **Updates.** The server changes on Neon's schedule. Its tool list is read live at every connection; Pill pins no version.

## What the move changed (0.2.0 to 0.3.0)

- **Gone with the CLI:** the npm install, `--no-analytics`, the blocked commands and flags, the API key, and Admin.
- **Existing profiles.** A profile made with an API key holds no sign-in for the hosted server: it has to be signed in again. The old key is no longer used and can be revoked at Neon.

## Known gaps

- The signed-in `tools/list` and its annotations are not verified yet; that needs a Neon account. Neon's published source (read 2026-12-23) marks 58 of its 61 read-safe tools in a way Pill's rule allows; the three refused are `run_sql`, `explain_sql_statement` and `send_feedback`. A tool with no annotation is refused on Read-only, so a gap there hides a reading tool and never lets one write.
