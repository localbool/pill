# Audit: GrowthBook (`dev.pill.growthbook`)

Audited 2026-12-18. The checks below are unauthenticated: no GrowthBook account was used.

## Upstream and provenance

| | |
|---|---|
| Server | GrowthBook's official MCP server, hosted by GrowthBook for GrowthBook Cloud |
| Address | `https://mcp.growthbook.io/mcp` (Streamable HTTP): skills plus API read and write tools |
| Publisher | GrowthBook (Growth Book, Inc.) |
| Source | https://github.com/growthbook/growthbook-mcp (HTTP 200), published as `@growthbook/mcp` on npm and `ghcr.io/growthbook/growthbook-mcp` |
| Documentation | https://docs.growthbook.io/integrations/mcp (HTTP 200) |
| Tier | `official_remote_mcp`: GrowthBook runs the server, so the hub reaches it like any hosted server |
| License | `MIT` (the server's source); the hosted deployment is GrowthBook's |
| Install | `remote_mcp`. Nothing is downloaded, so there is no version or checksum to pin. |

GrowthBook's documentation says its Docker image is "the same HTTP MCP server GrowthBook Cloud uses", so the open-source code is what runs. Pill can't see which release is deployed, so it is not pinned.

## Live checks (2026-12-18 UTC)

- `POST https://mcp.growthbook.io/mcp` (an MCP `initialize`) with no token returns **HTTP 401**, `WWW-Authenticate: Bearer realm="GrowthBook MCP", resource_metadata="https://mcp.growthbook.io/.well-known/oauth-protected-resource/mcp"`. The metadata is on the server's own origin.
- **RFC 9728** `GET /.well-known/oauth-protected-resource/mcp` returns **HTTP 200**: `resource` `https://mcp.growthbook.io/mcp` (the server's address exactly), `authorization_servers` `["https://api.growthbook.io"]`, `scopes_supported` `["openid", "profile", "email", "offline_access"]`, `resource_documentation` the page above.
- **RFC 8414** `GET https://api.growthbook.io/.well-known/oauth-authorization-server` returns **HTTP 200**: `issuer` `https://api.growthbook.io`, `authorization_endpoint` `https://app.growthbook.io/oauth/authorize`, `token_endpoint` `/oauth/token`, `registration_endpoint` `/oauth/register` (RFC 7591), `revocation_endpoint` `/oauth/revoke`, `code_challenge_methods_supported` `["S256"]`, `token_endpoint_auth_methods_supported` `["none"]`.
- The API-tools-only address, `https://mcp.growthbook.io/mcp/api`, answers the same way with its own `resource`. It isn't used: the skill tools carry GrowthBook's draft, review and publish guardrails.

`permissions.network` lists `mcp.growthbook.io`, `api.growthbook.io` and `app.growthbook.io`.

## Tools and their annotations

From `@growthbook/mcp` 2.3.0 (`server/tools.js`, read 2026-12-18), four tools:

| Tool | `readOnlyHint` | `destructiveHint` | What it does |
|---|---|---|---|
| `growthbook_list_skills` | `true` | `false` | Lists the bundled agent skills |
| `growthbook_read_skill` | `true` | `false` | Returns a skill's workflow and guardrails |
| `growthbook_api_read` | `true` | `false` | Authenticated `GET` against GrowthBook's REST API |
| `growthbook_api_write` | `false` | `true` | Authenticated `POST`, `PUT`, `PATCH` or `DELETE` |

The README says the split is there "so clients can honor `readOnlyHint` / `destructiveHint` correctly".

## Sign-in

`remote_mcp_oauth` with `registration` left at `auto`: the hub registers a public PKCE client through GrowthBook's dynamic registration. GrowthBook's own consent page then asks what the connection may do: Read only, Human-in-the-Loop (risky changes wait for the member's confirmation), Full access or custom. `setup_steps` tell the member to choose Read only for a Read-only profile. The hub keeps each profile's tokens (`oauth_token_set`).

## Access levels

GrowthBook's scopes are identity scopes only, so a grant can't be narrowed by asking for less. Read-only is held by the hub:

- **Read-only** (`read_only_enforcement: "tool_annotations"`): the hub lists and calls only `growthbook_list_skills`, `growthbook_read_skill` and `growthbook_api_read`. `growthbook_api_write` is marked destructive, so it is never listed or called, and a Read-only profile can't change a flag, rule or experiment whatever was picked on the consent page.
- **Standard**: all four tools, within what the consent page and the member's GrowthBook role allow. The safety notes tell agents to follow GrowthBook's draft, review and publish workflow, show and confirm each publish, and get explicit approval before a deletion (`agent_hints.safety_notes`). GrowthBook's own gates hold changes for the member: the Human-in-the-Loop choice on its consent page, and the organization's Approval Flows (`Settings → General → Approval Flows`), which, when on, hold rule, value and prerequisite changes for a review before they publish. Turning a flag on or off in an environment waits only if the organization also asks for that. A member with Bypass draft approvals publishes without a review, and so does an API call when the organization lets the REST API bypass approvals; this server's writes are API calls. Standard itself asks for no approval: by default nothing in Pill holds a call until the member says yes. A workspace or role whose Approvals is anything but "Accept everything" can ask before a call.
- No `admin` level.

## Runtime review

- **Where it runs.** `hub_direct`: the hub calls GrowthBook itself. No program runs on any node, and nothing listens.
- **Data.** Whatever an agent reads or writes goes through GrowthBook Cloud. A `tips` entry says so, and that a self-hosted GrowthBook isn't reached.
- **Webhooks.** None: GrowthBook's SDK webhooks aren't used, a remote MCP has no `triggers`, and nothing public listens.
- **Telemetry.** None of Pill's. The hub only calls the hosts above. On GrowthBook's side, its hosted server adds `X-GB-MCP-Tool` and `X-GB-MCP-Client` headers to its own calls to GrowthBook's API (`server/api.js` in `@growthbook/mcp` 2.3.0), naming the tool called and the MCP client, for GrowthBook's own analytics.
- **Updates.** `no_auto_update: true`. There is nothing to update locally.

## Open-source alternatives considered

The same server run locally (`npx @growthbook/mcp`) needs a GrowthBook API key or personal access token kept in the profile, with no read-only key type, so Read-only would rest on the annotations alone with a long-lived secret beside them. The hosted server signs in per member with short-lived tokens and the same annotations. It is preferred for GrowthBook Cloud.

## Re-audit

Re-check the RFC 9728/8414 metadata and the tool annotations on each `@growthbook/mcp` release, and confirm them in a signed-in `tools/list`. If GrowthBook adds read and write scopes, Read-only can move to `read_only_enforcement: "both"`.
