# New Relic: audit

`dev.pill.new-relic` · package `0.1.0` · audited 2026-12-18.

| | |
|---|---|
| Tier | `official_remote_mcp`, closed-source hosted server, badged as such |
| Server | `https://mcp.newrelic.com/mcp/` (US) and `https://mcp.eu.newrelic.com/mcp/` (EU), New Relic's own hosted MCP |
| License | `LicenseRef-Proprietary-Remote-MCP` |
| Install | none: the hub calls the hosted server directly (`hub_direct`) |
| Sign-in | `remote_mcp_oauth`: OAuth 2.1 with PKCE `S256`, a public client registered dynamically (RFC 7591) |
| Read-only | `observability:read` and `offline_access` alone (`read_only_enforcement: oauth_scopes`); Standard adds `alerts:modify` and `dashboards:modify` |
| Category | `software_cloud` / `monitoring_testing` |

## Why a hosted MCP

New Relic's MCP server is the hosted one; its earlier repository
`newrelic/mcp-server` publishes no release and was last pushed 2025-10-24. The
open-source `newrelic` CLI (`newrelic/newrelic-cli`, Apache-2.0, v0.118.0 on
2026-12-18) is a candidate for a later CLI entry, but it covers less of what agents
need here (entity search, alert issues, NRQL, logs) in one place than the hosted
server does, and it installs New Relic agents onto hosts (`install`), which an
agent integration should not do.

The server also takes a User API key in an `api-key` header. Pill signs hosted
servers in with OAuth only, so the key path is not offered.

## The hosted server (checked 2026-12-18)

| Check | Result |
|---|---|
| `POST https://mcp.newrelic.com/mcp/` (MCP `initialize`, no token) | HTTP 401, `WWW-Authenticate: Bearer realm="New Relic MCP", resource_metadata="https://mcp.newrelic.com/.well-known/oauth-protected-resource", scope="observability:read offline offline_access dashboards:modify alerts:modify"` |
| RFC 9728 `/.well-known/oauth-protected-resource` (the document the challenge names, which the hub reads) | HTTP 200: `resource` `https://mcp.newrelic.com/mcp/` (the server's address exactly, trailing slash included) |
| RFC 9728 `/.well-known/oauth-protected-resource/mcp/` | HTTP 200: `resource` `https://mcp.newrelic.com/mcp/` (the server's address exactly, trailing slash included), `authorization_servers` `["https://oauth2.service.newrelic.com"]` |
| EU: the same checks on `mcp.eu.newrelic.com` | HTTP 401 with the same challenge; `resource` `https://mcp.eu.newrelic.com/mcp/` in both documents, the same authorization server |
| RFC 8414 `https://oauth2.service.newrelic.com/.well-known/oauth-authorization-server` | HTTP 200: `issuer` `https://oauth2.service.newrelic.com` (as asked), `/oauth2/auth`, `/oauth2/token`, `registration_endpoint` `https://dcr.service.newrelic.com/register`, `code_challenge_methods_supported` `["plain", "S256"]`, token auth includes `none`; scopes `offline_access offline openid observability:read alerts:modify dashboards:modify` |
| Dynamic registration (a public client, loopback redirect `http://127.0.0.1:<port>/`, `token_endpoint_auth_method` `none`) | accepted: a client id was issued with `authorization_code` and `refresh_token` grants |

The sign-in uses `S256` only (never `plain`). Every endpoint is a public
`https://` host on `newrelic.com`.

## Checks

- **Data centers.** Each profile picks US or EU; the address is filled from that
  pick alone (`https://mcp.{region.domain}/mcp/`), so it reaches only the two hosts
  the manifest names. Both share one authorization server.
- **Read-only.** A Read-only profile asks for `observability:read` (and
  `offline_access`, to refresh) alone. Where a token answer or the token itself says
  what was granted, a wider grant is refused; where neither says, the scopes asked
  for count as granted (`require_granted_scope` is left unset until a signed-in
  check shows whether New Relic's answers carry `scope`).
- **Data leaves the workspace.** Every query and its results go to and from
  New Relic. `agent_hints.safety_notes` say so, and the tier badge marks it closed
  source.
- **Network.** `mcp.newrelic.com`, `mcp.eu.newrelic.com` and the sign-in hosts
  `oauth2.service.newrelic.com` and `dcr.service.newrelic.com`.
- **No program, no triggers, no webhooks.** A remote MCP runs nothing on a node and
  takes no `triggers`.
- **Write actions.** `alerts:modify` and `dashboards:modify` change alerting and
  what the team sees; the safety notes ask for the member's confirmation first.

## Not checked yet

The tool list and its annotations need a signed-in New Relic user: the server
answers nothing before sign-in. A first sign-in should confirm the tools, their
annotations and the granted `scope`. New Relic notes that some tools need OAuth
and are not offered to an API key; that path is not used here.

## Re-audit

Re-check the addresses, the metadata above and the scopes when New Relic changes
its MCP documentation (https://docs.newrelic.com/docs/agentic-ai/mcp/setup/).
There is no version to pin.
