# Audit: Rippling (`dev.pill.rippling`)

Audited 2026-12-23. The checks below are unauthenticated: no Rippling account was used.

## Upstream and provenance

| | |
|---|---|
| Server | Rippling's own hosted MCP Gateway, at its Unified MCP address |
| Address | `https://mcpgateway.rippling.com/api/v2/unified/mcp` (Streamable HTTP) |
| Publisher | Rippling (rippling.com) |
| Documentation | https://developer.rippling.com/documentation/rippling-platform/mcp-gateway/unified-mcp and https://developer.rippling.com/documentation/rippling-platform/rippling-mcp/overview (HTTP 200) |
| Tier | `official_remote_mcp`, badged "Official Remote MCP: closed-source hosted server" |
| License | `LicenseRef-Proprietary-Remote-MCP`: closed source, run by Rippling |
| Install | `remote_mcp`: nothing is downloaded, so there is no version or checksum to pin |

## Live checks (2026-12-23 UTC)

- `POST https://mcpgateway.rippling.com/api/v2/unified/mcp` (MCP `initialize`, no token) answers **HTTP 401** with `WWW-Authenticate: Bearer realm="rippling-mcp-gateway", error="invalid_token", ..., resource_metadata="https://mcpgateway.rippling.com/.well-known/oauth-protected-resource/api/v2/unified/mcp"`.
- **RFC 9728** at that address answers **HTTP 200**: `resource` is the server's address exactly, `authorization_servers` `["https://mcpgateway.rippling.com"]`. It names no scopes. The root form answers 404; the hub reads the address the challenge names.
- **RFC 8414** `GET /.well-known/oauth-authorization-server` answers **HTTP 200**: `/authorize`, `/token`, `/register` and `/revoke` on the same host, PKCE `S256`, grants `authorization_code` and `refresh_token`, `token_endpoint_auth_methods_supported` `["none"]`, `scopes_supported` `["mcp", "offline_access"]`.
- **RFC 7591** `POST /register` answers **HTTP 201** with a public client (`token_endpoint_auth_method` `none`).

Neither the challenge nor the RFC 9728 document names a scope, so a manifest that named none would ask for none. It names both advertised scopes: `mcp` for the tools, and `offline_access` so the sign-in can be refreshed.

`permissions.network` lists the gateway, which serves every endpoint the hub calls, and Rippling's sign-in host.

## Access levels

`standard` alone. Rippling documents three tools on this address: `rippling_list_mcp_connections`, `rippling_list_target_tools` and `rippling_invoke_target_tool`. Every read and write runs through the last, and Rippling's own connector behind it offers one tool, `code`, which runs a program over the functions the person may use. The one tool scope is `mcp`. So neither tool filtering nor a narrower sign-in can hold a Read-only grant, and Pill's Read-only is enforced or not offered. A tip and a safety note say so, and point to the control that does hold: a Rippling admin can assign a person read tools alone.

## Access and data

- **Requirements.** Rippling's own tools answer only while the company has a Rippling AI trial or subscription. Nobody has access until an admin assigns it (IT > MCP Gateway), per person or Supergroup and per tool.
- **Identity.** Calls run as the signed-in person, within their Rippling permissions. Rippling checks the assignment before each call and ends access when the person is offboarded.
- **Reach.** The Unified MCP reaches every connector assigned to the person, not Rippling's alone: Rippling's examples are GitHub, Slack and Gmail. A tip says so, and a safety note keeps agents to the Rippling connector unless the member asks for another.
- **Writes.** Rippling lists draft hires (reviewed by an admin before anything happens), time-off requests (sent to the usual approver), and changes to and deletion of custom objects and sites. The safety notes ask for each to be confirmed.
- **Sensitive data.** Rippling says its MCP never returns Social Security numbers, home addresses, personal email addresses or tax IDs. What it does return is still personal; the safety notes keep agents to what a task needs.

## Runtime review

- **Where it runs.** `hub_direct`: the hub calls Rippling itself. No program runs on any node.
- **Webhooks.** None. A remote MCP has no `triggers`.
- **Telemetry.** None of Pill's.

## Alternatives considered

| Option | Verdict | Why |
|---|---|---|
| `https://mcp.rippling.com/mcp` | Rejected | Its server answers 401, but its `/.well-known/` metadata answers 403 (blocked by Cloudflare), so a sign-in can't be discovered. Rippling documents the gateway address instead. |
| `@rippling/cli` 1.1.1 (npm, Apache-2.0) | Rejected | For building and distributing on Rippling. All but its sign-in and application commands need Developer Program approval, which is in closed beta. |
| REST API v2 | Rejected | OAuth is for reviewed App Shop partner apps. The other way in is a company-wide API token, which Rippling says never to give an MCP client. |

## Icon

Rippling's emblem from the logo its developer site publishes, which is black on light and white on dark: `currentColor` draws it so in each theme.

## Re-audit

Re-check `scopes_supported` for a read scope, and whether the Unified MCP starts listing a connector's own tools with `readOnlyHint` annotations: either could bring a Read-only level.
