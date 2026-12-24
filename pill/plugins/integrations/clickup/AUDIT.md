# Audit: ClickUp (`dev.pill.clickup`)

Audited 2026-12-23 against ClickUp's hosted MCP server and its developer documentation. Every check ran signed out of ClickUp.

| | |
|---|---|
| Server | ClickUp's own hosted MCP server, Streamable HTTP |
| Address | `https://mcp.clickup.com/mcp` |
| Documentation | https://developer.clickup.com/docs/connect-an-ai-assistant-to-clickups-mcp-server (the manifest's `setup_url`), https://developer.clickup.com/docs/mcp-tools |
| Tier | `official_remote_mcp` |
| License | `LicenseRef-Proprietary-Remote-MCP`: closed source, run by ClickUp |
| Install | `remote_mcp`: nothing is downloaded, so there is no version or checksum to pin |
| Category | `projects_tasks` |

## Live checks (2026-12-23 UTC)

- `POST /mcp` (`initialize`, no token): **HTTP 401**, `WWW-Authenticate: Bearer realm="MCP Server", error="invalid_token"` with `resource_metadata="https://mcp.clickup.com/.well-known/oauth-protected-resource/mcp"`.
- **RFC 9728** at that address: **HTTP 200**, `resource` `https://mcp.clickup.com/mcp` (the server's address exactly), `authorization_servers` `["https://mcp.clickup.com"]`, `scopes_supported` `["read", "write"]`.
- **RFC 8414** `https://mcp.clickup.com/.well-known/oauth-authorization-server`: **HTTP 200**, `issuer` `https://mcp.clickup.com`, authorize, token and register endpoints under `/oauth`, `code_challenge_methods_supported` `["S256"]`, `token_endpoint_auth_methods_supported` including `none`.
- **No refresh grant is listed.** `grant_types_supported` names `authorization_code` and a JWT grant, not `refresh_token`. If ClickUp ends a sign-in, the member connects again.
- **Registration** (RFC 7591, a public client): **HTTP 200** with `token_endpoint_auth_method` `none`, both for a loopback redirect and for an `https://` one. No `redirect_uri` is pinned.

## Sign-in and levels

`remote_mcp_oauth` with `registration: "dcr"`, PKCE `S256`, one token set per profile. ClickUp documents OAuth as the only way to sign in to this server.

| Level | Scopes |
|---|---|
| Read-only | `read` |
| Standard | `read`, `write` |

**Read-only is held by scopes** (`read_only_enforcement: "oauth_scopes"`): a Read-only profile never asks for `write`. ClickUp also applies the member's own permissions.

## Tools

ClickUp documents tools for search, tasks, comments, tags, Lists and Folders, docs, chat, reminders, time tracking and its Brain assistant. `clickup_execute_operator` runs further operations such as bulk changes and archiving; ClickUp warns not to retry it after a timeout, since the change may have gone through. The safety notes carry that warning, and ask for confirmation before deletions, merges and anything posted to teammates.

**Limits.** Without its AI add-on, ClickUp allows 100 calls in 24 hours on Free Forever, and more on each higher plan. The count is per person, across every connected client.

## Checks

- **Data leaves the workspace.** Every call goes to ClickUp; a tip and the first safety note say so.
- **Network.** `mcp.clickup.com` only: it is the server and its own authorization server.
- **No program, no triggers, no listener, no webhooks.**

## Not checked

No ClickUp account was signed in. The signed-in tool list, how long a sign-in lasts, and a refused write on a Read-only profile are still to be confirmed.

## Re-audit

Re-read both metadata documents and the tools page when ClickUp changes them, and check whether a refresh grant has been added.
