# Audit: OpenAlex (`dev.pill.openalex`)

Audited 2026-12-18. Every check ran in a clean cloud sandbox with no account and no token.

## Upstream and provenance

| | |
|---|---|
| Server | OurResearch's hosted MCP server, `https://mcp.openalex.org/mcp` (Streamable HTTP, stateless) |
| Publisher | OurResearch, the nonprofit behind OpenAlex |
| Source | https://github.com/ourresearch/openalex-mcp-server, `MIT` (its `LICENSE`, "Copyright (c) 2026 OurResearch"), read at commit `6a257b28e13910e38de498126ba304ff198e86d1` (2026-12-17) |
| Documentation | https://help.openalex.org/access/connector/ (the `setup_url`) |
| Tier | `official_remote_mcp`: Pill calls OurResearch's own hosted copy |
| License | Manifest: `LicenseRef-Proprietary-Remote-MCP`, as for any hosted server; the source is `MIT` and a tip says so |
| Install | `remote_mcp`: nothing to download or pin |

## Live checks (2026-12-18, 22:47 UTC)

| Check | Result |
|---|---|
| `POST https://mcp.openalex.org/mcp` (MCP `initialize`, no token) | **HTTP 401**, `WWW-Authenticate: Bearer realm="OAuth", resource_metadata="https://mcp.openalex.org/.well-known/oauth-protected-resource/mcp", scope="openalex:query"` |
| RFC 9728 `/.well-known/oauth-protected-resource/mcp` | **HTTP 200**: `resource` `https://mcp.openalex.org/mcp`, `authorization_servers` `["https://mcp.openalex.org"]`, `scopes_supported` `["openalex:query"]`, `resource_name` "OpenAlex MCP server" |
| RFC 8414 `/.well-known/oauth-authorization-server` | **HTTP 200**: `issuer` `https://mcp.openalex.org` (exact match), `authorization_endpoint` `/authorize`, `token_endpoint` `/oauth/token`, **`registration_endpoint` `/oauth/register`**, `client_id_metadata_document_supported: true`, `code_challenge_methods_supported` `["S256"]`, auth methods `client_secret_basic`, `client_secret_post`, `none` |

**Client.** `auto` registration: with no `cimd_url` set, the hub registers a public PKCE client (RFC 7591) with a loopback redirect. The member signs in with a free OpenAlex account; queries are charged to that account's own API key and daily budget.

## Tools and access levels

The documentation lists 19 tools: 14 that read OpenAlex (`search_works`, `get_work`, `read_reviews`, `resolve_references`, `list_citations`, `search_entities`, `get_entity`, `group_works`, `calculate_works`, `check_oql`, `analyze_works`, `find_keywords`, `keyword_search`, `read_docs`) and 5 for the member's own author profile (`get_my_account`, `claim_author_profile`, `find_candidate_works`, `submit_curations`, `list_my_curations`). The source also has alert tools (`list_my_alerts`, `create_alert`, `update_alert`, `delete_alert`).

- **Annotations, read in the source.** Reads carry `{ readOnlyHint: true, destructiveHint: false, idempotentHint: true }` (`src/server.ts`, `src/calculateTools.ts`, `src/expertTools.ts`, `src/keywordTools.ts`). Profile writes carry `readOnlyHint: false` (`src/curationTools.ts`; `submit_curations` also `destructiveHint: true`). Alert writes are `readOnlyHint: false`, `delete_alert` `destructiveHint: true` (`src/alertTools.ts`). Its smoke script fails a tool missing these hints (`scripts/smoke.ts`).
- **Levels.** `capability_tiers` `["read_only", "standard"]`, `read_only_enforcement` `tool_annotations`: the one scope `openalex:query` cannot narrow a grant, so a Read-only grant runs the read tools alone and the hub refuses profile and alert writes.
- **Cost.** Searches spend the account's daily budget; `read_reviews` costs money per review. A tip and a safety note say so.

## Runtime review

- `hub_direct`: nothing runs on any machine, nothing listens. Profiles are `oauth_token_set`.
- `permissions.network`: `mcp.openalex.org` (server, sign-in, token and registration). The openalex.org login opens in the member's browser.
- No triggers, no telemetry of Pill's own.
