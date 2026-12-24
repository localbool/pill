# FRED: audit

Audited 2026-12-18. Every endpoint below was read live from a clean cloud sandbox, signed out.

| | |
|---|---|
| Tier | `official_remote_mcp`: closed-source hosted server, badged as such |
| Server | `https://mcp.stlouisfed.org/` (the Federal Reserve Bank of St. Louis's own hosted server) |
| License | `LicenseRef-Proprietary-Remote-MCP` |
| Install | `remote_mcp`: nothing to install; the hub calls the hosted server itself (`hub_direct`), `no_auto_update: true` |
| Sign-in | `remote_mcp_oauth`: OAuth 2.1, PKCE (S256), dynamic client registration; a free FRED connector account, no FRED API key |
| Levels | `read_only` only; held by OAuth scope (`read_only_enforcement: "oauth_scopes"`, asking for `mcp:read` and `offline_access`) |
| Category | `business_finance` / `accounting_finance`, next to EdgarTools |

The FRED connector is the official Model Context Protocol server of FRED, the economic database of the Research Division of the Federal Reserve Bank of St. Louis. Its help page (`https://fred.stlouisfed.org/help/data/connecting-fred-to-ai-services/FRED-MCP-Connector`, HTTP 200) gives the endpoint as `https://mcp.stlouisfed.org`, says the connector is free and needs no FRED API key, and says it is the only MCP server the St. Louis Fed operates. The manifest uses `https://mcp.stlouisfed.org/`, the exact `resource` its metadata names.

### Sign-in, verified live (2026-12-18)

An unauthenticated MCP `initialize` returns HTTP 401 with a `WWW-Authenticate: Bearer` challenge naming its metadata at `https://mcp.stlouisfed.org/.well-known/oauth-protected-resource`.

- **Protected resource metadata (RFC 9728):** HTTP 200, `resource` `https://mcp.stlouisfed.org/`, `authorization_servers` `["https://mcp.stlouisfed.org/"]`, `scopes_supported` `["mcp:read", "offline_access"]`.
- **Authorization server metadata (RFC 8414):** `https://mcp.stlouisfed.org/.well-known/oauth-authorization-server`, HTTP 200, `issuer` `https://mcp.stlouisfed.org/` (matches exactly), authorization, token, registration and revocation endpoints all on `mcp.stlouisfed.org`, `token_endpoint_auth_methods_supported` `["none"]` (a public client), `code_challenge_methods_supported` `["S256"]`.
- **Dynamic client registration (RFC 7591):** a public client with the loopback redirect `http://127.0.0.1:53682/` was accepted (HTTP 201, a `client_id` issued). The client was never used to sign in.

The challenge itself names `scope="mcp:read"`. The server offers no write scope at all.

## What it can do

FRED's help page lists five tools: `fred-search-series`, `fred-get-series-metadata`, `fred-get-series-observations` (date range, units transformation, frequency aggregation), `fred-download-series-observations-link` (CSV or JSON) and `fred-graph-series` (up to five series). None changes anything.

## Read-only

The integration offers only `read_only`. The sign-in asks for `mcp:read` alone (plus `offline_access` for refresh), and the server has no other data scope, so `oauth_scopes` holds the grant without depending on how the server annotates its tools.

## Privacy and safety

- **No telemetry, no webhooks.** Nothing is installed or run locally, Pill registers no inbound endpoint, and no event is pushed to Pill: every call is a request the hub makes to the server above.
- **Network.** `permissions.network` lists only the hosts the server and its sign-in use: `mcp.stlouisfed.org`.
- **Updates.** The server is hosted and changes on the vendor's schedule. Its tool list is read live at every connection; Pill pins no version.

## Known gaps

- The tool names come from FRED's own help page; the signed-in `tools/list` has not been read yet. It needs a free FRED connector account.
