# Attio: audit

Audited 2026-12-18. Every address below was read live from a clean cloud sandbox, without signing in. Of a signed-in token, only its audience (`aud`) has been read, on 2026-12-26, from Pill's refusal of it (The token's audience, below).

| | |
|---|---|
| Tier | `official_remote_mcp`: closed-source hosted server, badged as such |
| Server | `https://mcp.attio.com/mcp` (Attio's own hosted MCP) |
| License | `LicenseRef-Proprietary-Remote-MCP` |
| Install | `remote_mcp`: nothing to download, so no version or checksum to pin; `no_auto_update: true` |
| Runs | `hub_direct`: the hub calls the hosted server itself; nothing runs or listens on a node |
| Sign-in | `remote_mcp_oauth`: OAuth 2.1 with PKCE; the hub registers a public client itself (dynamic registration), so there is nothing to paste; tokens kept per profile (`oauth_token_set`) |
| Category | `business_finance` / `marketing_web_customers` |

## Provenance

Attio's documentation (https://docs.attio.com/mcp/overview) names this address: "add `https://mcp.attio.com/mcp` as a remote MCP server and complete the OAuth authentication when prompted."

## OAuth, verified live

- `POST https://mcp.attio.com/mcp` (MCP `initialize`, no token): HTTP 401, `WWW-Authenticate: Bearer resource_metadata="https://mcp.attio.com/.well-known/oauth-protected-resource", scope="openid offline_access mcp"`.
- `GET https://mcp.attio.com/.well-known/oauth-protected-resource`: HTTP 200, `resource` `https://mcp.attio.com/mcp`, `authorization_servers` `["https://app.attio.com"]`, `scopes_supported` `["openid", "offline_access", "mcp"]`, `bearer_methods_supported` `["header"]`.
- `GET https://app.attio.com/.well-known/oauth-authorization-server`: HTTP 200, `issuer` `https://app.attio.com`, `authorization_endpoint` `/oidc/authorize`, `token_endpoint` `/oidc/token`, `registration_endpoint` `/oauth/register`, `revocation_endpoint` `/oidc/revoke`, `code_challenge_methods_supported` `["S256"]`, `response_types_supported` `["code"]`, `token_endpoint_auth_methods_supported` includes `none`.

## The token's audience

A sign-in made on 2026-12-26, with consent given in a test workspace, was granted a JWT access token that does not name the server's whole address. Pill's refusal said the token's `aud` and nothing else of it; the token was not kept:

| what | value |
|---|---|
| `resource` (RFC 9728), sent as the RFC 8707 `resource` | `https://mcp.attio.com/mcp` |
| the discovered issuer, from Attio's metadata (OAuth, above); not read from the token | `https://app.attio.com` |
| the token's `aud` | `https://mcp.attio.com`: the root of the server's own origin, without `/mcp` |

Pill refused that token ("for another audience"), so no sign-in could finish. The manifest now lists `token_audiences` `["https://mcp.attio.com"]`. The hub takes it because Pill ships this manifest, because it is exactly the root of the server's own origin, and only in a token whose `iss` is `https://app.attio.com`. Any other `aud`, or that one from another issuer or from none, is still refused.

**Not verified** live yet: the token's own `iss`, a sign-in finished with the fix, its renewal and a tool call. If the token names another issuer than `https://app.attio.com`, or none, the sign-in is still refused.

## Access levels

`capability_tiers` is `["read_only", "standard"]`. Attio's one `mcp` scope grants the whole server, so Read-only is held by tool annotations (`read_only_enforcement: tool_annotations`): only tools marked `readOnlyHint: true` and never `destructiveHint: true` are listed or called. Attio's docs group its read tools (`list-records`, `get-records-by-ids`, `get-note-body`, `get-call-recording`, `list-tasks` and others) apart from writes such as `create-record`, `create-note`, `update-data-model` and `delete-task`. Standard sees every tool; the agent hints ask for confirmation before writes, and for each data-model change or delete.

## Data and network

- **Data leaves the workspace.** Every call goes to Attio's servers and acts as the signed-in user. The `tips` and `agent_hints.safety_notes` say so.
- **Network.** `mcp.attio.com` (the server) and `app.attio.com` (sign-in, registration and tokens).
- **No program, no webhooks.** A remote MCP runs nothing on a node. No triggers yet (Triggers, below). Nothing is registered with the vendor to call back in.
- **No telemetry.** The hub sends only the MCP calls an agent makes and the OAuth requests a sign-in needs.

## Accounts for a live sign-in

Any Attio workspace member account; Attio's free plan is enough to sign in. The audit of 2026-12-18 made no sign-in and registered no client. The sign-in of 2026-12-26 was made in a test workspace: its Attio session was ended afterwards, and whether Attio revoked the token was not confirmed. That is to be confirmed at the next live sign-in.

## Triggers

None yet. `list-records` and `list-tasks` are documented (https://docs.attio.com/mcp/overview). Not published: the names of the object and sort arguments, which differ from the REST API's, and where the rows are in the answer. Left out until a signed-in `tools/list` and one answer have been read. Looked for on 2026-12-26.

## Re-audit

Re-read the protected resource and authorization server metadata when Attio changes its MCP docs or scopes.
