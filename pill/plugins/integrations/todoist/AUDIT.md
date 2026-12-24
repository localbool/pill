# Todoist: audit

Audited 2026-12-23, when the entry moved from the `td` CLI and an API token to Todoist's own hosted MCP server. The checks below are unauthenticated: no Todoist account was used.

| | |
|---|---|
| Tier | `official_remote_mcp`: hosted server that its vendor runs |
| Server | `https://ai.todoist.net/mcp` (Todoist's own hosted server, Streamable HTTP) |
| Documentation | https://developer.todoist.com/api/v1/#tag/Todoist-MCP (HTTP 200) |
| License | `LicenseRef-Proprietary-Remote-MCP` |
| Install | `remote_mcp`: nothing to install, so no version or checksum to pin; the hub calls the server itself (`hub_direct`), `no_auto_update: true` |
| Sign-in | `remote_mcp_oauth`: OAuth 2.1, PKCE (S256), dynamic client registration |
| Levels | `read_only` and `standard`; Read-only held by both scope and tool annotations (`read_only_enforcement: "both"`: `data:read` on Read-only, `data:read_write` on Standard) |
| Category | `projects_tasks` |

Todoist publishes the server's source at https://github.com/todoist/todoist-mcp. Pill can't check the copy that runs at this address, so the entry says who runs it and that Pill cannot inspect it.

## Live checks (2026-12-23 UTC)

- `POST /mcp` (an MCP `initialize`) with no token: **HTTP 401**, `WWW-Authenticate: Bearer resource_metadata="https://ai.todoist.net/.well-known/oauth-protected-resource/mcp", scope="data:read_write"`.
- **RFC 9728**, that address: **HTTP 200**, `resource` `https://ai.todoist.net/mcp`, `authorization_servers` `["https://todoist.com"]`, `scopes_supported` `["data:read_write"]`.
- **RFC 8414** `https://todoist.com/.well-known/oauth-authorization-server`: **HTTP 200**, `issuer` `https://todoist.com` (exact), authorize, token, registration and revocation on `todoist.com`, `scopes_supported` including `data:read` and `data:read_write`, `token_endpoint_auth_methods_supported` including `none`, `code_challenge_methods_supported` `["S256"]`.
- **Dynamic client registration (RFC 7591):** a public client (`token_endpoint_auth_method` `none`) was accepted (HTTP 201) with the hub's callback (`https://<hub>/oauth/remote-mcp/callback`) and with a loopback one (`http://127.0.0.1:<port>/callback`), asking for `data:read` and for `data:read_write`. Neither client was used to sign in.

## Sign-in

`registration` is left at `auto`, so the hub registers a public PKCE client itself, and `redirect_uri` is left out, so the sign-in returns to the hub's own callback, or to loopback where the hub has no public address. The member types no client ID, secret or key. The hub keeps each profile's tokens (`oauth_token_set`). Todoist's approval page may let the member narrow a Standard sign-in to read-only; a tip and a safety note say to pick Full access.

## Read-only

Held twice. A Read-only profile asks for `data:read` alone, which Todoist documents as read-only access to tasks, projects, labels and filters. On top of that the hub lists and calls only tools Todoist marks `readOnlyHint: true` and never `destructiveHint: true`; any other call is refused before it reaches Todoist. A tool left unmarked is treated as one that writes.

**Standard** may call every tool the member's own Todoist permissions allow. By default nothing in Pill holds such a call until the member says yes, so the safety notes tell agents what to confirm first. Its scope is `data:read_write`; Todoist keeps `data:delete` and `project:delete` as scopes of their own, which are not asked for.

## Network

`permissions.network` lists only the hosts the server and its sign-in use:

| Host | For |
|---|---|
| `ai.todoist.net` | the MCP server and its RFC 9728 metadata |
| `todoist.com` | the authorization server: metadata, registration, authorize, token |

## Privacy and safety

- **Where it runs.** `hub_direct`: the hub calls Todoist itself. No program runs on any node and nothing listens.
- **Data.** What an agent reads or changes goes through Todoist's servers. A tip and the first safety note say so.
- **No telemetry, no webhooks.** Pill sends none and registers no inbound endpoint; every call is a request the hub makes.
- **Updates.** The server changes on Todoist's schedule. Its tool list is read live at every connection; Pill pins no version.

## What the move changed (0.2.0 to 0.3.0)

- **Gone with the CLI:** the npm install, the blocked commands, the API token, and Admin.
- **Existing profiles.** A profile made with an API token holds no sign-in for the hosted server: it has to be signed in again. The old key is no longer used and can be revoked at Todoist.

## Known gaps

- The signed-in `tools/list` and its annotations are not verified yet; that needs a Todoist account. A tool with no annotation is refused on Read-only, so a gap there hides a reading tool and never lets one write.
- Whether the server's delete tools work under `data:read_write` alone is not verified.
