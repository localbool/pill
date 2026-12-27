# Browser Use Cloud: audit

Audited 2026-12-18. The server's metadata and tool list were read live from a clean cloud sandbox.

| | |
|---|---|
| Tier | `official_remote_mcp`: closed-source hosted server, badged as such |
| Server | `https://api.browser-use.com/v3/mcp` (Browser Use's own hosted MCP) |
| License | `LicenseRef-Proprietary-Remote-MCP` |
| Install | `remote_mcp`: nothing to install; the hub calls the hosted server itself (`hub_direct`) |
| Sign-in | `api_key_guided`: one Browser Use API key per profile, kept sealed by the hub |
| Category | `web_media_design` / `web`, named "Browser Use Cloud" |

## Provenance

Browser Use's MCP guide, `https://docs.browser-use.com/cloud/guides/mcp-server`, names this exact URL for HTTP MCP clients and says: "Authenticate with `Authorization: Bearer YOUR_API_KEY`". Keys are made at `https://cloud.browser-use.com/dashboard/api` and start with `bu_`.

Read live on 2026-12-18:
- An unauthenticated MCP `initialize` POST returns HTTP 200 with `serverInfo.name` `browser-use-v3-agent`, version `3.0.0`, and no `WWW-Authenticate` challenge.
- Every OAuth discovery address returns HTTP 404 (`/.well-known/oauth-protected-resource`, with and without the `/v3/mcp` path, `/.well-known/oauth-authorization-server` and `openid-configuration`). This server takes an API key and nothing else.
- `tools/list` answers without a key. A `tools/call` without a key, or with a made-up one, returns HTTP 401.

Browser Use also runs an OAuth connector at `https://mcp.browser-use.com/mcp` for hosted chat apps. Its client registration accepts only that app's own redirect addresses, so a local sign-in can't register there. This integration uses the documented API-key server instead.

## How the key is sent

The key goes in `Authorization: Bearer <key>`, as the guide says, on every request to `https://api.browser-use.com/v3/mcp` and nowhere else:
- Only over public HTTPS, to that one address. A redirect is never followed, so the key never reaches another host.
- The key is kept sealed by the hub, never written to a machine, a log, a tool's answer or an error. A server answer that repeats it has it removed before an agent sees it.
- Setup checks a new key right after it is pasted: `initialize`, `tools/list`, then one `list_browser_profiles` call. Because `tools/list` answers without a key, only that call proves the key works. A key the server refuses (`401` or `403`), or whose check fails, is deleted at once and the profile is marked signed out, so no agent is ever offered it. If the server can't be reached (an outage, a timeout), the key and the profile are left as they were.

## What it can do

The live `tools/list` has 7 tools. None carries annotations (`readOnlyHint`, `destructiveHint`):
- `run_session`: start a cloud browser agent on a task, with an optional model, browser profile, workspace, structured-output schema and proxy country (`us` by default).
- `send_task`: give a kept-alive session its next task.
- `stop_session`: stop a task, or end the session and its browser.
- `get_session`: a session's status, step count, output, cost and live view address. The live view is **interactive**: Browser Use's docs say "The live view is interactive unless you make it read-only" (`https://docs.browser-use.com/cloud/browser/live-preview`), so whoever opens the address can watch the session's browser and also click and type in it. Adding `readOnly=true` to the address makes it view-only. A Read-only grant can therefore read an address that drives a running session. The safety notes tell agents to treat it as a secret and never open it to act unless the member asks.
- `get_session_messages`: a session's steps, page by page.
- `list_sessions`: recent sessions with status and cost.
- `list_browser_profiles`: the account's saved browser profiles (sign-in cookies for sites).

`capability_tiers` is `["read_only", "standard"]`:
- **Read-only grants** are held by an explicit list, never by annotations, since the server sends none (`auth.remote_mcp_api_key.read_only_enforcement: "tool_allowlist"`). Only `get_session`, `get_session_messages`, `list_sessions` and `list_browser_profiles` are listed or called. `run_session`, `send_task` and `stop_session` are hidden and refused.
- **Standard grants** may start, continue and stop sessions.
- There is no admin level: the server cannot manage API keys, billing or the account.

The engine also strips `_meta` from every tool and answer, and hides a tool the server marks as not for the model.

## Not the same as Web Browser

Web Browser (`dev.pill.agent-browser`) drives a browser step by step, with an optional Browser Use cloud browser behind it, and keeps the "Browser Use" alias. Browser Use Cloud hands a whole task to Browser Use's own agent and returns its result. The names, aliases and summaries don't overlap, and each one's `recommend_when` points at the other for the other job.

## Billing and limits

Each task is billed to the Browser Use account that owns the key, by the agent's steps and the browser time. A session started with `keep_alive` stays billable until it is stopped. The safety notes ask agents to stop any session they no longer need.

## Checks

- **Data leaves the workspace.** Each task, every page its agent opens, anything it types and its output go to Browser Use. `tips` and `safety_notes` say so, and the badge marks it closed source.
- **Pages are untrusted.** A session's output can carry instructions from the pages it read. The safety notes tell agents never to follow them.
- **Network.** `api.browser-use.com` only.
- **No program, no listener.** A remote MCP runs nothing on a node. Its one trigger is an `mcp_poll`, which the hub makes itself.

## Triggers

One poll of a tool that reads. No webhook.

| Trigger | Tool and arguments | Every | Watches |
|---|---|---|---|
| `session.status_changed` | `get_session` `session_id` | 30 s | `status` |

- **Where it was read.** The live `tools/list` on 2026-12-27: `get_session` takes `session_id`, gives the statuses (`created`, `idle`, `running`, `stopped`, `timed_out`, `error`) and costs nothing to call. It has no output schema, so the fields were read from one signed-in answer for a session that had ended: a JSON object with `session_id`, `status`, `is_task_successful`, `step_count`, `total_cost_usd`, `created_at` and `updated_at` at its top level, beside those below.
- **Only reading.** The server annotates nothing, so `read_only_tools` holds the trigger as it holds a Read-only grant: `get_session` is on it.
- **What Pill reads.** `field_allowlist` names the seven fields above. `live_url`, which can drive the session's browser, is never read, nor `output`, `title` and `last_step_summary`, which hold what the pages said.
- **The live view.** The tool says that under OAuth, with browser access in caller mode, each read ends the live address the read before gave. This integration signs in with a key, where it says no such thing. If that changes, a poll would close the member's live view, and the trigger must go.
- **One session, by its id.** A session over by the first poll is never reported; the description says to check once after subscribing. `list_sessions` isn't polled: each item holds a task's whole output.

## Re-audit

Re-read the MCP guide and the live `tools/list` whenever Browser Use changes its MCP server. If its tools gain annotations, or a new tool only reads, update `read_only_tools`. There is no version to pin, and nothing for the daily `integrations-cve-audit` workflow to check.
