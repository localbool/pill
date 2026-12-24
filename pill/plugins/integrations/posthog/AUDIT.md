# PostHog: audit

Audited 2026-12-23, when the entry moved from `posthog-cli` and a personal API key to PostHog's own hosted MCP server. The checks below are unauthenticated: no PostHog account was used.

| | |
|---|---|
| Tier | `official_remote_mcp`: hosted server that its vendor runs |
| Server | `https://mcp.posthog.com/mcp` (PostHog's own hosted server, Streamable HTTP) |
| Documentation | https://posthog.com/docs/model-context-protocol (HTTP 200) |
| License | `LicenseRef-Proprietary-Remote-MCP` |
| Install | `remote_mcp`: nothing to install, so no version or checksum to pin; the hub calls the server itself (`hub_direct`), `no_auto_update: true` |
| Sign-in | `remote_mcp_oauth`: OAuth 2.1, PKCE (S256), dynamic client registration |
| Levels | `standard` only; no `scopes` and no Read-only level (see Levels) |
| Category | `business_finance / marketing_web_customers` |

PostHog documents one address for every account: its authorization server routes each sign-in to the US or EU region the account is in, so there is no region to pick.

PostHog publishes the server's source at https://github.com/PostHog/posthog (`services/mcp`). Pill can't check the copy that runs at this address, so the entry says who runs it and that Pill cannot inspect it.

## Live checks (2026-12-23 UTC)

- `POST /mcp` (an MCP `initialize`) with no token: **HTTP 401**, `WWW-Authenticate: Bearer resource_metadata="https://mcp.posthog.com/.well-known/oauth-protected-resource/mcp"`.
- **RFC 9728** `https://mcp.posthog.com/.well-known/oauth-protected-resource/mcp`: **HTTP 200**, `resource` `https://mcp.posthog.com/mcp`, `authorization_servers` `["https://oauth.posthog.com"]`, `bearer_methods_supported` `["header"]`.
- **RFC 8414** `https://oauth.posthog.com/.well-known/oauth-authorization-server`: **HTTP 200**, `issuer` `https://oauth.posthog.com` (exact), authorization, token, registration and revocation endpoints all on `oauth.posthog.com`, `token_endpoint_auth_methods_supported` including `none`, `code_challenge_methods_supported` `["S256"]`.
- **Dynamic client registration (RFC 7591):** a public client (`token_endpoint_auth_method` `none`) was accepted (HTTP 201) with the hub's callback (`https://<hub>/oauth/remote-mcp/callback`) and with a loopback one (`http://127.0.0.1:<port>/callback`). Neither client was used to sign in.

## Sign-in

`registration` is left at `auto`, so the hub registers a public PKCE client itself, and `redirect_uri` is left out, so the sign-in returns to the hub's own callback, or to loopback where the hub has no public address. The member types no client ID, secret or key, and picks no region. The hub keeps each profile's tokens (`oauth_token_set`).

## Levels

**No Read-only.** By default PostHog's server gives a client one tool, `exec`, which runs reads and changes alike. PostHog's published source (`services/mcp/README.md` and `services/mcp/src/tools/exec.ts`, read 2026-12-23) marks it `readOnlyHint: false`. Pill's Read-only lists only tools marked `readOnlyHint: true`, so a Read-only profile would have connected and offered nothing. The entry offers Standard alone, as Zoho CRM's does, and a safety note says why.

PostHog can split the tool in two, `exec-read` (marked read-only, and it refuses changes) and `exec-write`, for a client that sends the header `x-posthog-split-writes: true`. A manifest can't send a fixed header yet; once one can, Read-only can come back.

**Standard** may call every tool the member's own PostHog permissions allow. By default nothing in Pill holds such a call until the member says yes, so the safety notes tell agents what to confirm first.

**Scopes.** The manifest names none, so the hub asks for every scope the server's metadata advertises: `write` in each product area (`group.<area>:write`), `file_system:write`, `shared_artifact:read` and `write`, `user:write`, and the sign-in's own (`openid`, `profile`, `email`, `introspection`). That is what Standard needs. The member sees them on PostHog's approval page.

## Network

`permissions.network` lists only the hosts the server and its sign-in use:

| Host | For |
|---|---|
| `mcp.posthog.com` | the MCP server and its RFC 9728 metadata |
| `oauth.posthog.com` | the authorization server: metadata, registration, authorize, token |

## Privacy and safety

- **Where it runs.** `hub_direct`: the hub calls PostHog itself. No program runs on any node and nothing listens.
- **Data.** What an agent reads or changes goes through PostHog's servers. A tip and the first safety note say so.
- **No telemetry, no webhooks.** Pill sends none and registers no inbound endpoint; every call is a request the hub makes.
- **Updates.** The server changes on PostHog's schedule. Its tool list is read live at every connection; Pill pins no version.

## What the move changed (0.2.0 to 0.3.0)

- **Gone with the CLI:** the `cargo` install, its `node` helper (`runtime.exec_helpers`), the blocked commands and flags, the project ID and address fields, Admin, and Read-only. Source map and symbol uploads were commands of the CLI and are not offered here.
- **Self-hosted PostHog** can't be reached: the hosted server serves PostHog Cloud (US and EU). The CLI took any address.
- **Existing profiles.** A profile made with a personal API key holds no sign-in for the hosted server: it has to be signed in again. The old key is no longer used and can be revoked at PostHog.

## Known gaps

- The signed-in `tools/list` is not verified yet; that needs a PostHog account. That `exec` is the one tool Pill is given comes from PostHog's documentation and source.
