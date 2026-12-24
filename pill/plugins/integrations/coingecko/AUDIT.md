# CoinGecko: audit

Audited 2026-12-18. Every endpoint below was read live from a clean cloud sandbox, signed out.

| | |
|---|---|
| Tier | `official_remote_mcp`: closed-source hosted server, badged as such |
| Server | `https://mcp.api.coingecko.com/mcp` (CoinGecko's own hosted server) |
| License | `LicenseRef-Proprietary-Remote-MCP` |
| Install | `remote_mcp`: nothing to install; the hub calls the hosted server itself (`hub_direct`), `no_auto_update: true` |
| Sign-in | `none`: CoinGecko's free public server takes no account or key |
| Levels | `read_only` only; held by tool annotations (every tool the server lists is `readOnlyHint: true`) |
| Category | `business_finance` / `accounting_finance` |

CoinGecko runs two hosted servers. Its documentation (`https://docs.coingecko.com/ai-integration/mcp-server`, HTTP 200) lists the public keyless server and a Pro server for paid API plans.

## Public server, verified live (2026-12-18)

- `initialize` without credentials: HTTP 200, `serverInfo` `coingecko_coingecko_typescript_api` 8.3.1, `tools.listChanged: true`.
- `tools/list`: two tools, both annotated `readOnlyHint: true`:
  - `search_docs`: searches the documentation of CoinGecko's data client.
  - `execute`: runs a short TypeScript `run(client)` function, on CoinGecko's side, against a pre-authenticated read-only client of the CoinGecko API.
- No protected resource or authorization server metadata (HTTP 404): the server needs no sign-in.

## Why not the Pro server

`https://mcp.pro-api.coingecko.com/mcp` answers 401 with standard OAuth discovery (dynamic registration accepted a loopback client, HTTP 201), but it needs a paid CoinGecko API plan. The public server serves everyone, so it is the built-in. A Pro way in can be added when a member needs higher limits.

## Read-only, and no trading

Both tools only read market data. `execute` runs code on CoinGecko's servers, not on the member's machines, against a data client with no wallet, account or order capability. The integration offers only `read_only`; the hub lists only tools annotated read-only and never destructive, so a write tool added later would stay hidden.

`safety_notes` tell agents never to put secrets or the member's private data in code passed to `execute`.

## Privacy and safety

- **No telemetry, no webhooks.** Nothing is installed or run locally, Pill registers no inbound endpoint, and no event is pushed to Pill: every call is a request the hub makes to the server above.
- **Network.** `permissions.network` lists only the hosts the server and its sign-in use: `mcp.api.coingecko.com`.
- **Updates.** The server is hosted and changes on the vendor's schedule. Its tool list is read live at every connection; Pill pins no version.

## Known gaps

- The public server is shared and rate-limited; heavy use may be slowed. `tips` says so.
