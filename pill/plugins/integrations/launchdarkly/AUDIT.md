# Audit: LaunchDarkly (`dev.pill.launchdarkly`)

Audited 2026-12-18. The checks below are unauthenticated: no LaunchDarkly account was used.

## Upstream and provenance

| | |
|---|---|
| Server | LaunchDarkly hosted MCP server, run by LaunchDarkly itself |
| Address | `https://mcp.launchdarkly.com/mcp` (Streamable HTTP) |
| Publisher | Catamorphic Co. (LaunchDarkly) |
| Documentation | https://launchdarkly.com/docs/home/getting-started/mcp-hosted (HTTP 200) |
| Tier | `official_remote_mcp`, badged "Official Remote MCP: closed-source hosted server" |
| License | `LicenseRef-Proprietary-Remote-MCP`: closed source, run by LaunchDarkly |
| Install | `remote_mcp`. Nothing is downloaded, so there is no version or checksum to pin. |

LaunchDarkly's documentation says the server used to run on a third-party platform at `https://mcp.launchdarkly.com/mcp/launchdarkly` and LaunchDarkly now runs it itself at `/mcp`. OAuth access tokens last two hours and are refreshed; members authorize again every 90 days. The hosted server isn't offered on LaunchDarkly's federal or EU instances, so there is no region choice; a `tips` entry says so.

## Live checks (2026-12-18 UTC)

- `POST https://mcp.launchdarkly.com/mcp` (an MCP `initialize`) with no token returns **HTTP 401**, `WWW-Authenticate: Bearer resource_metadata="https://mcp.launchdarkly.com/.well-known/oauth-protected-resource"`. The metadata is on the server's own origin. A browser `GET` of the same address shows LaunchDarkly's install page (HTTP 200).
- **RFC 9728** `GET /.well-known/oauth-protected-resource` returns **HTTP 200**: `resource` `https://mcp.launchdarkly.com/mcp` (the server's address exactly), `authorization_servers` `["https://app.launchdarkly.com"]`, `bearer_methods_supported` `["header"]`, **`scopes_supported` `["reader", "writer", "observability", "offline_access"]`**.
- **RFC 8414** `GET https://app.launchdarkly.com/.well-known/oauth-authorization-server` returns **HTTP 200**: `issuer` `https://app.launchdarkly.com`, `authorization_endpoint` `/trust/oauth/authorize`, `token_endpoint` `/trust/oauth/token`, `registration_endpoint` `/trust/oauth/register/dcr` (RFC 7591), `revocation_endpoint` `/trust/oauth/revoke`, `code_challenge_methods_supported` `["S256"]`, `client_id_metadata_document_supported` `true`, the same four scopes.
- `mcp.eu.launchdarkly.com` doesn't resolve: there is no EU host, as LaunchDarkly documents.
- LaunchDarkly's install page can add `?toolsets=...&writes=none` to the address to hide tools. LaunchDarkly says these parameters only narrow which tools a client sees and don't enforce permissions, and the server's `resource` stays `https://mcp.launchdarkly.com/mcp`, so the hub (which requires the address to match `resource` exactly) uses the bare address and holds Read-only itself, as below.

`permissions.network` lists `mcp.launchdarkly.com` and `app.launchdarkly.com`.

## Sign-in

`remote_mcp_oauth` with `registration` left at `auto`: the hub registers a public PKCE client through LaunchDarkly's dynamic registration. The hosted server takes only OAuth access tokens and refuses personal and service API access tokens, so no key is ever kept. Each connection acts with the signed-in member's LaunchDarkly role, and LaunchDarkly applies the stricter of the role and the grant. The hub keeps each profile's tokens (`oauth_token_set`).

## Access levels

A production feature flag reaches real users the moment it changes, so Read-only is held twice:

- **Read-only** asks for `["reader", "offline_access"]` alone with `read_only_enforcement: "both"`. The hub never asks for `writer`, checks what the token answer says was granted, and lists and calls only tools LaunchDarkly marks `readOnlyHint: true` and never `destructiveHint: true`; any other call is refused before it reaches LaunchDarkly. A Read-only profile can't toggle a flag, change targeting, rollouts or segments, or archive anything. A `tips` entry and a safety note say so.
- **Standard** asks for `["reader", "writer", "observability", "offline_access"]`. The safety notes tell agents to name each flag toggle, targeting, rollout or segment change with its flag and environment and get the member's approval for each one, never batching changes in production, and to get explicit approval before deleting or archiving (`agent_hints.safety_notes`). Standard itself asks for no approval: by default nothing in Pill holds a call until the member says yes. A workspace or role whose Approvals is anything but "Accept everything" can ask before a call.
- No `admin` level.

## Runtime review

- **Where it runs.** `hub_direct`: the hub calls LaunchDarkly itself. No program runs on any node, and nothing listens.
- **Data.** Whatever an agent reads or writes goes through LaunchDarkly's servers. A `tips` entry and the first safety note say so.
- **Webhooks.** None: LaunchDarkly's webhooks aren't used, and nothing public listens.
- **Telemetry.** None of Pill's. The hub only calls the two hosts above.
- **Updates.** `no_auto_update: true`. There is nothing to update locally.

## Triggers

None yet (`pending-tools-list`). Read on 2026-12-26, with no LaunchDarkly account:

- **The tools are there.** LaunchDarkly's own skills (https://github.com/launchdarkly/ai-tooling at `e369180d1330b967043b2e742c57647cd2fd8a46`) hold the hosted server's tool definitions, taken from its `tools/list`: `get-flags`, `get-flag-health`, `get-flag-status-across-envs`, `get-experiments` and `get-approval-requests` among them, with their arguments. The definitions there carry no annotations.
- **Their answers aren't.** The definitions have no output schema, and the server's documentation (https://launchdarkly.com/docs/home/getting-started/mcp-hosted) shows no answer. The same repository has made-up answers for testing its skills. Its change log says those for `get-experiments` have the server's shape, but not what an empty list looks like, in which order experiments come or how many without `limit`: each would decide whether a trigger misses one or tells an old one as new.
- **Approval requests must not be polled.** The tool's own description says reading one can make LaunchDarkly apply it once it is approved, for approvals an integration manages. A poll would then change a flag.
- **The local server** (https://github.com/launchdarkly/mcp-server) is another program with other tool names, so its schemas prove nothing here.

To add them: sign in, read `tools/list` for `readOnlyHint` and any `outputSchema`, and one answer of `get-flags` for one flag and of `get-experiments`, with some and with none.

## Open-source alternatives considered

LaunchDarkly also publishes a local MCP server (`@launchdarkly/mcp-server`, for its federal and EU instances). It runs with an API access token kept in the profile, and LaunchDarkly's tokens carry the role they were made with, so a profile's level would rest on the member making the right token. The hosted server signs in per member with a `reader`-only scope for Read-only, which the hub checks, so it is preferred.

## Re-audit

Re-check the RFC 9728/8414 metadata and `scopes_supported` when LaunchDarkly changes its MCP documentation, confirm `readOnlyHint` annotations in a signed-in `tools/list`, and confirm that the token answer says what was granted (if it always does, Read-only can also set `require_granted_scope`).
