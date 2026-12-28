# Audit: Linear (`dev.pill.linear`)

Audited 2026-12-23, its triggers again on 2026-12-28. The checks below are unauthenticated: no Linear account was used, but for what Triggers says of a signed-in session.

## Upstream and provenance

| | |
|---|---|
| Server | Linear MCP, Linear's own hosted MCP server |
| Address | `https://mcp.linear.app/mcp` (Streamable HTTP) |
| Publisher | Linear |
| Documentation | https://linear.app/docs/mcp (HTTP 200) |
| Tier | `official_remote_mcp`, badged "Official Remote MCP: closed-source hosted server" |
| License | `LicenseRef-Proprietary-Remote-MCP`: closed source, run by Linear |
| Install | `remote_mcp`. Nothing is downloaded, so there is no version or checksum to pin. |

Before version 0.3.0 this built-in ran the community `schpet/linear-cli` with a personal API key. Linear's own server replaces it: a browser sign-in per member, no long-lived key to make or paste, and nothing installed on a machine. A profile made with the CLI can sign in here. Once it has, Pill deletes the key the CLI kept on the profile's machine, if that machine is online. If it isn't, the key stays there until the profile signs in again, or is removed, while the machine is online. Pill can't cancel the old key at Linear, so revoke it there too.

## Live checks (2026-12-23 UTC)

- `POST https://mcp.linear.app/mcp` (an MCP `initialize`) with no token returns **HTTP 401**, `WWW-Authenticate: Bearer realm="OAuth", resource_metadata="https://mcp.linear.app/.well-known/oauth-protected-resource/mcp", scope="read write"`. The metadata is on the server's own origin.
- **RFC 9728** `GET /.well-known/oauth-protected-resource/mcp` returns **HTTP 200**: `resource` `https://mcp.linear.app/mcp` (the server's address exactly), `authorization_servers` `["https://mcp.linear.app"]`, `scopes_supported` `["read", "write"]`.
- **RFC 8414** `GET /.well-known/oauth-authorization-server` returns **HTTP 200**: `issuer` `https://mcp.linear.app`, `authorization_endpoint` `/authorize`, `token_endpoint` `/token`, `registration_endpoint` `/register`, `code_challenge_methods_supported` `["S256"]`, `token_endpoint_auth_methods_supported` `["client_secret_basic", "client_secret_post", "none"]`, `grant_types_supported` with `refresh_token`.
- **RFC 7591** `POST /register` returns **HTTP 201** with `token_endpoint_auth_method` `none`, for the hub's own `https` callback and for the loopback address `http://127.0.0.1:51180/`.
- `GET /authorize` with the registered client returns **HTTP 200** for `scope=read` and for `scope=read write`.

`permissions.network` lists `mcp.linear.app` only: it is the resource and the authorization server both.

## Sign-in

`remote_mcp_oauth` with `registration: "dcr"`: the hub registers a public PKCE client through Linear's dynamic registration, which Linear's documentation names as the server's sign-in. There is no field to fill and no secret to keep. Linear's consent screen lets the member limit the connection to some of their teams. The hub keeps each profile's tokens (`oauth_token_set`).

`redirect_uri` is left out, so the hub uses its own callback where it has one, and the loopback address pasted back otherwise. Both were registered above.

## Access levels

- **Read-only** (`read_only_enforcement: "both"`): the sign-in asks for `read` alone. Linear documents that clients that request `read` "are granted read-only access, and the underlying token can't reach write APIs". The hub also lists and calls only tools Linear marks `readOnlyHint: true` and never `destructiveHint: true`. A tool Linear leaves unmarked is treated as one that writes.
- **Standard**: `read` and `write`, within the member's own Linear permissions. The safety notes tell agents to show each change and confirm it first (`agent_hints.safety_notes`). Standard itself asks for no approval: by default nothing in Pill holds a call until the member says yes. A workspace or role whose Approvals is anything but "Accept everything" can ask before a call.
- No `admin` level: Linear advertises no scope above `write`.

`require_granted_scope` is left out: whether Linear's token answer repeats `scope` was not seen, since these checks stop before a sign-in. Where the answer says nothing, the grant is what was asked for (RFC 6749, 5.1).

## Runtime review

- **Where it runs.** `hub_direct`: the hub calls Linear itself. No program runs on any node, and nothing listens.
- **Data.** Whatever an agent reads or writes goes through Linear's servers. The first safety note tells agents so, and the manifest's `tips` carry it for the member.
- **Webhooks.** None: Linear's webhooks aren't used, and nothing public listens.
- **Triggers.** The hub's own calls of three read tools (Triggers, below). The CLI's `work.items@1` adapter for Views left with it.
- **Telemetry.** None of Pill's. The hub only calls `mcp.linear.app`.
- **Updates.** `no_auto_update: true`. There is nothing to update locally.

## Triggers

Linear replaced its snake_case tools (`list_issues`, `get_issue`, `list_comments`) with PascalCase ones in December 2026, and `tools/list` no longer names the old. The tools below, their arguments and their answers were read on 2026-12-28 UTC in a signed-in session that only read. No name, text or id from it is kept here.

| Trigger | Tool and arguments | Answer |
|---|---|---|
| `issues.created` | `ListIssues` `view: {"type": "All"}`, `filter: {"createdAt": {"$after": "-P1D"}, "team": {"$is"}, "assignee": {"$is"}}`, `select`, `orderBy: "createdAt"`, `orderDirection: "DESC"`, `limit: 50` | `page: {offset, count, hasMore}`, `issues: [{id, identifier, title, url, status, statusType, priority, team, assignee, creator, project, dueDate, createdAt, updatedAt}]`, newest first |
| `issues.updated` | the same by `updatedAt` | the same |
| `issue.changed` | `RetrieveEntities` `entities: [{"type": "Issue", "id"}]`, `selectByType: {"Issue": {...}}` | `entities: [{...}]`, the same fields; `[]` for an issue Linear can't find |
| `issue.comment_added` | `QueryIssueActivity` `issues: [{"id"}]`, `include: ["comments"]`, `limit: 100` | `issue`, `pagination`, `timeline: [{at, type, actor, description}]`, newest first |

- **Answers are text, not JSON.** They are laid out as YAML is, one space a level, but texts stand unquoted (`title: Fix: the login`) and those of several lines are under a `|`, so no YAML reader takes them. The triggers say `text_format: "indented"`. Whether `structuredContent` comes beside the text wasn't seen; where it does, that is read instead.
- **Only reading.** The hub calls a tool only if the server's own `tools/list` gives it `readOnlyHint: true` and no `destructiveHint: true`, looked at under each sign-in; otherwise the trigger calls nothing and says why. The session above did not show the annotations. Two public copies of the listing mark all three as read only: https://drift.flanj.io/s/linear/ (2026-12-27) and https://docs.scalekit.com/agentkit/connectors/linearmcp/.
- **Fields are asked for** (`select`): `createdAt`, `statusType` and `url` aren't in an answer otherwise. `id` always is. One that is asked for and not set is `null`. `priority` is a word (`High`), not a number.
- **The last day alone.** `$after` takes a duration back (`-P1D`) or a date, not a time. Without it an old issue would come into the page as another left it, or as it was assigned to the person asked for, and be told as new. So `issues.created` never tells an old issue assigned to someone; `issues.updated` does. More than 50 in a day still leaves the older of them out of the page.
- **Known by `id`**, a UUID that stays when an issue moves to another team and gets a new `identifier` (`ENG-1`).
- **A team is a UUID or `myTeams`, a person a UUID or `current`.** Linear refuses a team's key and `me`. What it answers for a UUID of no team wasn't looked at: it may be an empty page, so a mistyped one may never fire. It refuses an empty filter too (`"assignee": {}`), so one that isn't set is left out.
- **What `issue.changed` calls its fields.** Before version 0.4.0 `changed_fields` named `assigneeId`, `priority.value` and `projectId`; now it names `assignee.id`, `priority` and `project.id` (`status` and `dueDate` stay). A filter on `changed_fields` with an old name is still taken and never matches: write the new one.
- **Comments** have no id there: one is known by `at`, when it was written, to the millisecond, which an edit leaves alone. Two written on one issue in the same millisecond count as one. `description` is cut at about 140 characters, and replies under a comment aren't listed. `RetrieveEntities` gives comments whole, but lists the oldest first, with replies inside the comment they answer. An issue Linear can't find reads as one with no comments: the trigger then waits and says nothing.
- **Pace.** 30 and 60 seconds. An API key was seen to have 2,500 requests an hour. The allowance of an OAuth sign-in wasn't seen; told to wait, the trigger waits.

## Alternatives considered

- `https://mcp.linear.app/mcp/readonly` only ever exposes read tools. It isn't used: one address serves both levels, and the `read` scope holds Read-only at the token itself.
- A bearer token or a Linear API key is accepted by the same server. Rejected: a long-lived key the member has to make and paste.

## Re-audit

Re-check the RFC 9728/8414 metadata when Linear changes its MCP documentation. In a signed-in session, confirm the `readOnlyHint` annotations in `tools/list` and whether the token answer names `scope`. If it does, `require_granted_scope: true` can be added.
