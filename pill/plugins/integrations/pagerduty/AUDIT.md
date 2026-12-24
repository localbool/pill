# PagerDuty: audit

| | |
|---|---|
| Tier | `official_remote_mcp`, closed-source hosted server, badged as such |
| Server | `https://mcp.pagerduty.com/mcp` (United States) or `https://mcp.eu.pagerduty.com/mcp` (Europe), PagerDuty's own hosted MCP |
| License | `LicenseRef-Proprietary-Remote-MCP` |
| Install | none: the hub calls the hosted server directly (`hub_direct`) |
| Sign-in | `remote_mcp_oauth` with the member's own Scoped OAuth app (`byo_client`), tokens kept by the hub per profile |
| Audited | 2026-12-18, against PagerDuty's MCP server documentation (https://docs.pagerduty.com/ai-automation/advance/pagerduty-mcp-server) and live discovery |

## Why a hosted MCP

PagerDuty's hosted server is its supported way for agents to reach on-call schedules, incidents, alerts, services, event orchestrations and status pages, with read and write tools kept apart (`browse_*` and `manage_*`). There is no maintained open-source CLI covering the same.

## Live checks (2026-12-18 UTC, unauthenticated)

For both regional servers:

- `POST /mcp` (`initialize`) with no token returns **HTTP 401**, `WWW-Authenticate: Bearer error="invalid_token", ..., resource_metadata="https://<server>/.well-known/oauth-protected-resource/mcp"`, on the server's own origin.
- That RFC 9728 document returns **HTTP 200**: `resource` is exactly the server's address, and `authorization_servers` is `["https://app.pagerduty.com/global/oauth/anonymous"]` (one authorization server for both regions).
- RFC 8414 metadata at `https://app.pagerduty.com/.well-known/oauth-authorization-server/global/oauth/anonymous` returns **HTTP 200**: `issuer` exactly as asked, `authorization_endpoint` `https://app.pagerduty.com/global/oauth/authorize`, `token_endpoint` `https://app.pagerduty.com/global/oauth/token`, `revocation_endpoint` `https://app.pagerduty.com/global/oauth/revoke`, `code_challenge_methods_supported` `["S256"]`, `token_endpoint_auth_methods_supported` `["client_secret_post", "client_secret_basic", "none"]`.
- **No `registration_endpoint`** (no dynamic client registration). Client ID Metadata Documents are supported, but PagerDuty takes them only from clients an account installs from its own list, and such clients ask for every scope. So the member registers a Scoped OAuth app and Pill signs in with it (`registration: "byo_client"`, client secret sent with `client_secret_post`, redirect `http://localhost:51130/callback`). PagerDuty sends the browser back to that loopback address, which nothing listens on: the member pastes the address it lands on into Pill, which reads the code from it and checks its `state`.
- `scopes_supported` lists 86 scopes. Every scope Pill asks for is among them.

`permissions.network` lists `mcp.pagerduty.com`, `mcp.eu.pagerduty.com` and `app.pagerduty.com`, the only hosts the sign-in and the server use.

## Levels

Read-only is held by OAuth scopes (`read_only_enforcement: "oauth_scopes"`, `require_granted_scope: true`): a Read-only sign-in asks for read scopes alone, and holds only where PagerDuty's token answer (or the access token's `scope`/`scp` claim) says what it granted and that is within the read scopes. A token answer that says nothing about scope verifies nothing. What counts is what PagerDuty says it granted to this sign-in, not every scope the app registration allows: one app holding read and write scopes serves both levels, as long as PagerDuty grants a Read-only sign-in only the read scopes it asked for. Should a Read-only sign-in come back with a write scope, Pill refuses it as Read-only; a separate read-only app avoids that. Tool annotations are not required on top (`both`): whether PagerDuty marks its `browse_*` tools read-only is still to be seen with a signed-in account.

| Level | Scopes |
|---|---|
| Read-only | `abilities.read`, `change_events.read`, `escalation_policies.read`, `event_orchestrations.read`, `incident_workflows.read`, `incidents.read`, `oncalls.read`, `priorities.read`, `schedules.read`, `services.read`, `status_pages.read`, `teams.read`, `users.read` |
| Standard | the above, plus `event_orchestrations.write`, `incident_workflows:instances.write`, `incidents.write`, `schedules.write`, `services.write`, `status_pages.write`, `teams.write` |

The read scopes cover the `browse_*` tools PagerDuty documents (incidents and their alerts, notes, change events and workflows; services; schedules, on-calls, rotations and overrides; teams; event orchestrations; alert grouping; status pages; escalation policies; users; activity). The write scopes cover the `manage_*` tools. User and account administration (`users.write`, `webhook_subscriptions.write`, `ip_allow_lists.write`), and PagerDuty's own AI agents (`pd_advance.write`), are never asked for.

## Data and network

Every call goes to PagerDuty's servers in the chosen region. `agent_hints.safety_notes` say so, and the tier badge marks it closed source. A remote MCP runs nothing on a machine and takes no triggers.

## Re-audit

Re-check the server addresses, the discovery documents and the scope names when PagerDuty changes its MCP documentation. To be checked with a signed-in account: that a Read-only token's answer names only read scopes, and which tools the server lists to it.
