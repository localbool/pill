# Kiwi.com: audit

Audited 2026-12-18. Every endpoint below was read live from a clean cloud sandbox, signed out.

| | |
|---|---|
| Tier | `official_remote_mcp`: closed-source hosted server, badged as such |
| Server | `https://mcp.kiwi.com` (Kiwi.com's own hosted server) |
| License | `LicenseRef-Proprietary-Remote-MCP` |
| Install | `remote_mcp`: nothing to install; the hub calls the hosted server itself (`hub_direct`), `no_auto_update: true` |
| Sign-in | `none`: Kiwi.com's flight search takes no account or key |
| Levels | `read_only` only; held by tool annotations |
| Category | `everyday_personal` / `health_rides`, next to Flighty |

Kiwi.com documents its server at `https://www.kiwi.com/en/pages/mcp/` (HTTP 200): flight search for one-way and return trips, with flexible dates, passengers, cabin class and a booking link per result. The server is at the origin's root: `https://mcp.kiwi.com/mcp` answers 404, and a plain `GET` on the root answers 405.

## Verified live (2026-12-18)

- `initialize` without credentials: HTTP 200, `serverInfo` `kiwicom-flight-search`, with instructions to use `search-flight`.
- `tools/list`: two tools:
  - `search-flight`: `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`.
  - `feedback-to-devs`: `readOnlyHint: false`. It forwards text to Kiwi.com's developers.
- No protected resource or authorization server metadata (HTTP 404): no sign-in.

## Read-only, search only

The integration offers only `read_only`, so the hub lists `search-flight` alone and `feedback-to-devs` stays hidden. Nothing is booked or paid through it: each result carries a link to book on Kiwi.com itself, which `tips` and `safety_notes` say.

## Privacy and safety

- **No telemetry, no webhooks.** Nothing is installed or run locally, Pill registers no inbound endpoint, and no event is pushed to Pill: every call is a request the hub makes to the server above.
- **Network.** `permissions.network` lists only the hosts the server and its sign-in use: `mcp.kiwi.com`.
- **Updates.** The server is hosted and changes on the vendor's schedule. Its tool list is read live at every connection; Pill pins no version.
