# Audit: Supabase (`dev.pill.supabase`)

Audited 2026-12-23. The checks below are unauthenticated: no Supabase account was used.

## Upstream and provenance

| | |
|---|---|
| Server | Supabase MCP, Supabase's own hosted MCP server (its metadata calls it "Supabase MCP (Beta)") |
| Address | `https://mcp.supabase.com/mcp` (Streamable HTTP) |
| Publisher | Supabase |
| Documentation | https://supabase.com/docs/guides/getting-started/mcp (answers with https://supabase.com/docs/guides/ai-tools/mcp, HTTP 200) |
| Source | https://github.com/supabase/mcp, `packages/mcp-server-supabase`, published under Apache-2.0. Read at commit `34ee45634287a4a25c5d48defdf1ba8794663152`. |
| Tier | `official_remote_mcp`: Supabase runs the server, so the hub reaches it like any hosted server |
| License | `LicenseRef-Proprietary-Remote-MCP`: the hosted deployment is Supabase's service. Pill ships none of its source. |
| Install | `remote_mcp`. Nothing is downloaded, so there is no version or checksum to pin. |

Pill can't see which commit is deployed, so what the source says below is what Supabase publishes, not proof of what runs.

Before version 0.3.0 this built-in ran the `supabase` CLI with a personal access token, which acts as the member on every organization they belong to. The hosted server replaces it: a browser sign-in for the organization the member picks, no long-lived token to make or paste, and nothing installed on a machine. A profile made with the CLI can sign in here. Once it has, Pill deletes the token the CLI kept on the profile's machine, if that machine is online. If it isn't, the token stays there until the profile signs in again, or is removed, while the machine is online. Pill can't cancel the old token at Supabase, so revoke it there too.

## Live checks (2026-12-23 UTC)

- `POST https://mcp.supabase.com/mcp` (an MCP `initialize`) with no token returns **HTTP 401**, `WWW-Authenticate: Bearer resource_metadata="https://mcp.supabase.com/.well-known/oauth-protected-resource/mcp"`. The metadata is on the server's own origin.
- **RFC 9728** `GET /.well-known/oauth-protected-resource/mcp` returns **HTTP 200**: `resource` `https://mcp.supabase.com/mcp` (the server's address exactly), `authorization_servers` `["https://api.supabase.com"]`, and 13 `scopes_supported`, from `organizations:read` to `storage:write`.
- **RFC 8414** `GET https://api.supabase.com/.well-known/oauth-authorization-server` returns **HTTP 200**: `issuer` `https://api.supabase.com`, `authorization_endpoint` `/v1/oauth/authorize`, `token_endpoint` `/v1/oauth/token`, `registration_endpoint` `/platform/oauth/apps/register`, `code_challenge_methods_supported` with `S256`, `token_endpoint_auth_methods_supported` `["client_secret_basic", "client_secret_post"]`, `grant_types_supported` with `refresh_token`.
- **RFC 7591** `POST /platform/oauth/apps/register` returns **HTTP 201** with a `client_id` and a `client_secret`, for the hub's own `https` callback and for the loopback address `http://127.0.0.1:51180/`.
- `GET /v1/oauth/authorize` with the registered client returns **HTTP 303** to Supabase's own consent page, `https://supabase.com/dashboard/authorize`.

`permissions.network` lists `mcp.supabase.com` (the resource) and `api.supabase.com` (the authorization server). The member's browser, not the hub, opens `supabase.com`.

## Sign-in

`remote_mcp_oauth` with `registration: "dcr"`: the hub registers a client through Supabase's dynamic registration, which Supabase documents as the server's default sign-in ("you don't need to manually create a personal access token (PAT) or OAuth app"). Supabase offers no public client, so its registration answers with a secret: the hub seals it with the profile's sign-in and authenticates with HTTP Basic, with PKCE (`S256`) as well. There is no field to fill. The hub keeps each profile's tokens (`oauth_token_set`).

`redirect_uri` is left out, so the hub uses its own callback where it has one, and the loopback address pasted back otherwise. Both were registered above.

## Access levels

Supabase's documentation offers scoped access to OAuth apps a person registers and configures by hand, not to dynamically registered clients, so asking for less would be no promise of holding less. `scopes` is left out, the hub asks for what the server advertises at every level, and the hub itself holds Read-only:

- **Read-only** (`read_only_enforcement: "tool_annotations"`): the hub lists and calls only tools Supabase marks `readOnlyHint: true` and never `destructiveHint: true`, and refuses any other call before it reaches Supabase. A tool Supabase leaves unmarked is treated as one that writes.
- **Standard**: every tool the server offers for the organization picked at sign-in. The safety notes tell agents to show the SQL, name the project and confirm each change first (`agent_hints.safety_notes`). Standard itself asks for no approval: by default nothing in Pill holds a call until the member says yes. A workspace or role whose Approvals is anything but "Accept everything" can ask before a call.
- No `admin` level.

From the published source, each tool's own annotations:

| Tools | `readOnlyHint` | `destructiveHint` |
|---|---|---|
| `list_*`, `get_*`, `query_logs`, `generate_typescript_types`, `search_docs`, `confirm_cost` | `true` | `false` |
| `create_project`, `pause_project`, `restore_project`, `create_branch`, `create_notebook`, `create_edge_function_secret`, `submit_feedback` | `false` | `false` |
| `execute_sql`, `apply_migration`, `deploy_edge_function`, `delete_branch`, `merge_branch`, `reset_branch`, `rebase_branch`, `update_storage_config`, `run_notebook`, `delete_notebook` | `false` | `true` |

- `execute_sql` is hidden at Read-only even for a `SELECT`: it is marked as one that writes unless the server itself is put in read-only mode.
- `query_logs` runs SQL over a project's logs, not its database.
- `show_query` shows a query's rows in an app view. It is marked read-only, takes one reading statement alone and is run by Supabase as a read-only database user. `app_run_query`, the view's own call, is marked for apps alone, so the hub never lists it.
- `get_publishable_keys` returns keys meant for browsers. No tool returns a project's secret keys.

## Runtime review

- **Where it runs.** `hub_direct`: the hub calls Supabase itself. No program runs on any node, and nothing listens.
- **Data.** Whatever an agent reads or writes goes through Supabase. The first safety note tells agents so, and the manifest's `tips` carry it for the member.
- **Outside content.** Supabase's documentation warns that rows can carry instructions aimed at an agent. A safety note tells agents to treat rows and logs as data.
- **Costs.** A new project or branch can cost money. A safety note has agents say the cost and get a yes first.
- **Webhooks.** None: Supabase's webhooks aren't used, and nothing public listens.
- **Telemetry.** None of Pill's. The hub only calls the two hosts above.
- **Updates.** `no_auto_update: true`. There is nothing to update locally.

## Triggers

Read on 2026-12-26 from the published source at `f3e9cf1d11165998acdf5bc9b54a62ea2008cbd1` (`mcp-server-supabase` 0.23.0), and at the commit named above, where the tools below are the same. No Supabase account was used.

| Trigger | Tool and arguments | Answer (JSON in a text) |
|---|---|---|
| `project.status_changed` | `get_project` `id` | the project itself, `{"id", "ref", "name", "status", "region", ...}` |
| `branches.status_changed` | `list_branches` `project_id` | `{"branches": [{"id", "name", "status", "git_branch", "pr_number", ...}]}` |
| `functions.deployed` | `list_edge_functions` `project_id` | `{"functions": [{"id", "slug", "version", "status", ...}]}` |
| `migrations.changed` | `list_migrations` `project_id` | `{"migrations": [{"version", "name"}]}` |
| `issues.found` | `get_issues` `project_id`, `type`, `severity: "warning"` | `{"issues": [{"id", "severity", "category", "affected_count", "affected", ...}], "checks": [...]}` |

- **Where it was read:** each tool's name, arguments and annotations in `src/tools/{account,branching,edge-function,database-operation,debugging}-tools.ts`, each answer's fields in its output schema there, in `src/platform/types.ts` and in `src/issues.ts`. All five are `readOnlyHint: true`, `destructiveHint: false`, and in the features the server offers unless told otherwise (`DEFAULT_FEATURES`).
- **Only reading.** The hub calls a tool only if the server's own `tools/list` gives it `readOnlyHint: true` and no `destructiveHint: true`, looked at under each sign-in; otherwise the trigger calls nothing and says why.
- **No SQL.** `execute_sql`, `query_logs` and `show_query` run what they are given, and are never polled. `get_logs` and `query_logs` say "Do not poll" in their own descriptions, and answer in a text wrapped as untrusted data, not JSON.
- **An empty list is a list.** Each tool builds its answer around its list, so no branch, function, migration or issue gives `[]`, never a missing key. Where branching is off, Supabase's API answers 422 and the tool gives `[]`: turning branching off reads as each branch removed.
- **Whole lists.** Branches, functions and migrations come whole, not by page, so `removed` means gone. Their order is documented nowhere, so none is assumed: each is told apart by id and compared with the poll before. Past 1,000 the poll fails and says so.
- **What ended first.** `project.status_changed` and `branches.status_changed` pass on a change alone: what had ended by the first poll is never reported. Their descriptions say so.
- **A check that didn't run.** `get_issues` gives no issues for a check Supabase can't run, and says so only in `checks`. Taken as a state, that would tell every issue as gone and then as new, so issues are known by `id`, `severity` and `affected_count` and only ever told when that is new. `id` names the check, not one finding: a second table without row security raises the count, and is told.
- **Written by others.** Names of projects, branches, functions, tables and migrations are free text; the event schemas say none is an instruction.
- **Pace.** 60 seconds for a project and its branches, 120 for functions, 300 for migrations, which reads the project's database, and an hour for issues, which has Supabase run its advisors.

## Alternatives considered

- `?read_only=true` on the address makes the server run SQL as a read-only database user. It isn't used: one address serves both levels, and the annotations hold Read-only without it.
- `?project_ref=` limits a connection to one project. It isn't offered: the member would have to look up and type a project's ref.
- The `supabase` CLI keeps what needs a local checkout (`db pull`, `db diff`, the local stack). Those commands start containers on the machine, and this built-in blocked them already.

## Re-audit

Re-check the RFC 9728/8414 metadata and the tool annotations when Supabase changes its MCP documentation, and confirm the annotations in a signed-in `tools/list`. If Supabase narrows dynamically registered clients by scope, Read-only can move to `read_only_enforcement: "both"`.
