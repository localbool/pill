# Audit: Statsig (`dev.pill.statsig`)

Audited 2026-12-18. The checks below are unauthenticated: no Statsig account was used.

## Upstream and provenance

| | |
|---|---|
| Server | Statsig MCP Server, Statsig's own hosted MCP server |
| Address | `https://api.statsig.com/v3/mcp` (Streamable HTTP) |
| Publisher | Statsig, Inc. |
| Documentation | https://docs.statsig.com/integrations/mcp/manual-setup (HTTP 200) |
| Tier | `official_remote_mcp`, badged "Official Remote MCP: closed-source hosted server" |
| License | `LicenseRef-Proprietary-Remote-MCP`: closed source, run by Statsig |
| Install | `remote_mcp`. Nothing is downloaded, so there is no version or checksum to pin. |

Statsig's setup pages name `/v3/mcp`. The older `/v1/mcp` still answers with the same sign-in, but isn't used.

## Live checks (2026-12-18 UTC)

- `POST https://api.statsig.com/v3/mcp` (an MCP `initialize`) with no token returns **HTTP 401**, `WWW-Authenticate: Bearer realm="statsig", resource="https://api.statsig.com/v3/mcp", resource_metadata="https://api.statsig.com/.well-known/oauth-protected-resource/v3/mcp"`.
- **RFC 9728** `GET /.well-known/oauth-protected-resource/v3/mcp` returns **HTTP 200**: `resource` `https://api.statsig.com/v3/mcp` (the server's address exactly), `authorization_servers` `["https://api.statsig.com"]`.
- **RFC 8414** `GET /.well-known/oauth-authorization-server` returns **HTTP 200**: `issuer` `https://api.statsig.com`, `authorization_endpoint` `/v1/oauth/authorize`, `token_endpoint` `/v1/oauth/access_token`, `registration_endpoint` `/v1/oauth/register` (RFC 7591), `revocation_endpoint` `/v1/oauth/revoke`, `code_challenge_methods_supported` `["S256"]`, `client_id_metadata_document_supported` `true`, and **`scopes_supported` `["personal_read_only", "personal_read_write"]`**.

`permissions.network` lists `api.statsig.com` only: the server, its metadata and every sign-in endpoint are on that one host.

## Sign-in

`remote_mcp_oauth` with `registration` left at `auto`: the hub registers a public PKCE client through Statsig's dynamic registration. Statsig's documentation says MCP sign-in supports personal console API keys only, so the member's role must be allowed to create them (an org owner sets this in organization settings); `setup_steps` say so. The hub keeps each profile's tokens (`oauth_token_set`).

## Access levels

Statsig's two scopes split reading from writing, so Read-only is held by Statsig itself as well as by the hub:

- **Read-only** asks for `["personal_read_only"]` alone with `read_only_enforcement: "both"`: the hub asks for that scope only, checks what the token answer says was granted, and also lists and calls only tools Statsig marks `readOnlyHint: true` (never `destructiveHint: true`). Statsig refuses any change to gates, experiments, dynamic configs or targeting made with such a token. A `tips` entry and a safety note say so.
- **Standard** asks for `["personal_read_write"]`. Every gate, rollout, targeting or experiment change reaches real users at once, so the safety notes tell agents to show each one with its environment and confirm it first (`agent_hints.safety_notes`). Standard itself asks for no approval: by default nothing in Pill holds a call until the member says yes. A workspace or role whose Approvals is anything but "Accept everything" can ask before a call.
- No `admin` level.

## Runtime review

- **Where it runs.** `hub_direct`: the hub calls Statsig itself. No program runs on any node, and nothing listens.
- **Data.** Whatever an agent reads or writes goes through Statsig's servers. A `tips` entry and the first safety note say so.
- **Webhooks.** None: Statsig's webhooks aren't used, and nothing public listens.
- **Telemetry.** None of Pill's. The hub only calls `api.statsig.com`.
- **Updates.** `no_auto_update: true`. There is nothing to update locally.

## Triggers

None yet (`pending-tools-list`). Read on 2026-12-26, with no Statsig account:

- **The tools are there.** Statsig documents `gate_read`, `experiment_read`, `dynamic_config_read` and `log_read` as read-only, each with its actions and arguments (https://docs.statsig.com/integrations/mcp/tool-reference): `get_list_of_experiments`, `get_gate_details_by_id` and `get_audit_logs` would do.
- **Their answers aren't.** That page says to read `structuredContent` and shows none. Statsig's announcement (https://www.statsig.com/blog/introducing-statsig-mcp-v3) says every tool returns `data` and `warnings`, and pagination where it applies, but not whether `data` is the list itself or the whole answer of the Console API, which has a `data` of its own. The path to the items would be a guess.
- **Other tools must not be polled.** `api_read` runs an operation named by a handle that expires, and `query_logs_explorer` runs the query it is given.

To add them: sign in, read `tools/list` for `readOnlyHint` and any `outputSchema`, and one answer of `experiment_read` and of `log_read` `get_audit_logs`, with some and with none.

## Open-source alternatives considered

Statsig publishes no open-source MCP server. Its documented alternative to sign-in is `mcp-remote` with a console API key in a header, which would keep a long-lived secret in the profile. Signing in per member with a read-only scope is the safer choice.

## Re-audit

Re-check the RFC 9728/8414 metadata and `scopes_supported` when Statsig changes its MCP documentation or moves past `/v3/mcp`, and confirm `readOnlyHint` annotations in a signed-in `tools/list`.
