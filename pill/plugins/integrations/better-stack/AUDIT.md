# Better Stack: audit

| | |
|---|---|
| Tier | `official_remote_mcp`, closed-source hosted server, badged as such |
| Server | `https://mcp.betterstack.com` (Better Stack's own hosted MCP) |
| License | `LicenseRef-Proprietary-Remote-MCP` |
| Install | none: the hub calls the hosted server directly (`hub_direct`) |
| Sign-in | `remote_mcp_oauth`: OAuth 2.1 with the server, tokens kept by the hub per profile |
| Audited | 2026-12-13, against Better Stack's MCP documentation (https://betterstack.com/docs/mcp/) |

## Why a hosted MCP

Better Stack ships no open-source CLI covering logs, metrics, uptime,
incidents and errors together; its hosted MCP server is the one reliable,
maintained option. The catalog approved it as one of three Official Remote
MCP entries.

## Checks

- **Provenance.** The URL is the one Better Stack documents for HTTP MCP
  clients ("OAuth configuration (recommended)": `https://mcp.betterstack.com`).
  The same host serves `/readonly` and `?toolsets=` variants; pill uses the
  root and limits what a project may do with `capability_tiers`.
- **Data leaves the workspace.** Every call is sent to Better Stack's
  servers. `agent_hints.safety_notes` say so, and the tier badge marks it
  closed source.
- **Network.** `mcp.betterstack.com` only.
- **No program, no triggers.** A remote MCP runs nothing on a node and
  takes no `triggers` (schema rule). Routines that need incident or error
  events call the MCP tools (`incidents`, `errors`) on a schedule through a
  filter script (docs/plugins/integration.md, "Scheduled polls and filter
  scripts").
- **Write actions.** Acknowledging, resolving or escalating incidents and
  changing monitors notify people or change alerting; the safety notes ask
  for the member's confirmation.

## Re-audit

Re-check the documented server URL and its OAuth behaviour when Better
Stack changes its MCP docs; the daily `integrations-cve-audit` workflow has
nothing to pin here.
