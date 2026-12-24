# Alpha Vantage: audit

Audited 2026-12-18. Every endpoint below was read live from a clean cloud sandbox, signed out.

| | |
|---|---|
| Tier | `official_remote_mcp`: closed-source hosted server, badged as such |
| Server | `https://mcp.alphavantage.co/mcp` (Alpha Vantage's own hosted server) |
| License | `LicenseRef-Proprietary-Remote-MCP` |
| Install | `remote_mcp`: nothing to install; the hub calls the hosted server itself (`hub_direct`), `no_auto_update: true` |
| Sign-in | `remote_mcp_oauth`: OAuth 2.1, PKCE (S256), dynamic client registration; the member enters their Alpha Vantage API key on Alpha Vantage's own consent page, never in Pill |
| Levels | `read_only` only; held by OAuth scope (`read_only_enforcement: "oauth_scopes"`, asking for `alphavantage:read`) |
| Category | `business_finance` / `accounting_finance` |

## Why Alpha Vantage for market data

Two vendors run official hosted market-data servers with standard OAuth discovery, and both were probed live:

- **Alpha Vantage** (`https://mcp.alphavantage.co/mcp`): about 120 tools mirroring its API (equities, options, fundamentals, earnings, forex, crypto, commodities, economic and technical indicators, news sentiment), one `alphavantage:read` scope, and a free API key tier. Its documentation (`https://mcp.alphavantage.co/`, and `alphavantage/alpha_vantage_mcp` on GitHub) recommends the OAuth connection; a key in the URL is the older way and would put a secret in an address, so it is not used.
- **Financial Datasets** (`https://mcp.financialdatasets.ai/mcp`): OAuth with dynamic registration also works (HTTP 201 on registration, scope `stock-market-data`), but its data is paid per request with no free tier.

Alpha Vantage covers more of what members ask for, and anyone can start on a free key, so it is the built-in.

### Sign-in, verified live (2026-12-18)

An unauthenticated MCP `initialize` returns HTTP 401 with a `WWW-Authenticate: Bearer` challenge naming its metadata at `https://mcp.alphavantage.co/.well-known/oauth-protected-resource/mcp`.

- **Protected resource metadata (RFC 9728):** HTTP 200, `resource` `https://mcp.alphavantage.co/mcp`, `authorization_servers` `["https://mcp.alphavantage.co"]`, `scopes_supported` `["alphavantage:read"]`.
- **Authorization server metadata (RFC 8414):** `https://mcp.alphavantage.co/.well-known/oauth-authorization-server`, HTTP 200, `issuer` `https://mcp.alphavantage.co` (matches exactly), authorization, token and registration endpoints on `mcp.alphavantage.co`, `token_endpoint_auth_methods_supported` including `none`, `code_challenge_methods_supported` `["S256"]`.
- **Dynamic client registration (RFC 7591):** a public client with the loopback redirect `http://127.0.0.1:53682/` was accepted (HTTP 201, a `client_id` issued). The client was never used to sign in.

## Read-only, and no trading

Every tool maps to a data endpoint of the Alpha Vantage API. There are no brokerage, account or order tools, and the only scope is a read scope. The integration offers only `read_only`, held by `oauth_scopes`.

## Usage limits

Each call counts against the member's Alpha Vantage key. The free key allows only a small number of requests a day; `tips` and `safety_notes` say so, and tell agents to batch symbols and avoid loops over long lists.

## Privacy and safety

- **No telemetry, no webhooks.** Nothing is installed or run locally, Pill registers no inbound endpoint, and no event is pushed to Pill: every call is a request the hub makes to the server above.
- **Network.** `permissions.network` lists only the hosts the server and its sign-in use: `mcp.alphavantage.co`.
- **Updates.** The server is hosted and changes on the vendor's schedule. Its tool list is read live at every connection; Pill pins no version.

## Known gaps

- The signed-in `tools/list` has not been read yet: it needs an Alpha Vantage key (free). Tool names in `quick_examples` come from Alpha Vantage's own tool reference.
