# Splunk: audit

Audited 2026-12-20 from Splunk's own documentation for the Splunk MCP Server app. No live Splunk account was used: scripted-server tests cover both documented URL forms (Splunk Web on port 443 and the management port 8089).

| | |
|---|---|
| Tier | `official_remote_mcp`: Splunk's own closed-source MCP server, badged as such |
| Server | Splunk MCP Server (Splunkbase app 7931), Streamable HTTP, on the member's own Splunk Cloud or Splunk Enterprise |
| License | `LicenseRef-Proprietary-Remote-MCP` |
| Install | `remote_mcp`: nothing to install on a machine; the hub calls the member's server itself (`hub_direct`) |
| Sign-in | `api_key_guided`: one encrypted MCP token per profile, kept sealed by the hub |
| Address | The member's own MCP server URL (`allow_custom_host`), one required `url` field |
| Category | `software_cloud` / `monitoring_testing`, named "Splunk" |

## Provenance

Splunk publishes the Splunk MCP Server as a Splunk app, `https://splunkbase.splunk.com/app/7931`, with its setup and tool reference at `https://help.splunk.com/en/splunk-enterprise/mcp-server-for-splunk-platform`. The app runs inside the member's Splunk deployment, so there is no single vendor address: each profile names its own server.

The documented endpoint forms:
- Through Splunk Web (Splunk Cloud's usual form, port 443): `https://<stack>/en-US/splunkd/__raw/services/mcp`.
- Straight to the management port: `https://<host>:8089/services/mcp`.

The field's `pattern` takes these two paths alone (any locale such as `en-US` or `ja-JP`, and an optional port), so an arbitrary path on the member's server is refused before anything is sent. Splunk Web served under a custom `root_endpoint` prefix (`https://<host>/<root>/en-US/splunkd/__raw/services/mcp`) does not match: use the management port form there.

## How the key is sent

The token goes in `Authorization: Bearer <token>` on every request to the profile's own MCP server URL and nowhere else:
- The token is an **encrypted MCP token** (audience `mcp`), created in *Splunk MCP Server → Settings → Encrypted Tokens*. A standard Splunk REST token is refused by the server with HTTP 403 `invalid token audience`. The token's role needs the `mcp_tool_execute` capability, plus the search permissions its searches use.
- Only over public HTTPS. The address is held when the profile is saved and again on every call: no private, loopback, link-local, carrier-grade NAT or cloud metadata address, no single-label or `.local`/`.internal`/`.localhost` host, no user, query, fragment, backslash, dot or empty path segment, or encoded traversal. At call time the host's DNS answers are pinned to public addresses, so a name that later resolves to a private one is refused.
- A redirect is never followed, so the token never reaches another host.
- The token is kept for that one origin (host and port). If the profile's MCP server URL changes to another host or port, the token is never sent there: threads stop seeing the server, a live session at the old address is ended there under its own token, and a test says the token was kept for another server address until it is pasted again. A token is never replayed to a different server.
- The token is kept sealed by the hub, never written to a machine, a log, a tool's answer or an error. A server answer that repeats it has it removed before an agent sees it.
- Setup checks a new token right after it is pasted: `initialize`, `tools/list`, then one `splunk_get_info` call.
  - A token the server refuses with `401` is deleted at once and the profile is marked signed out.
  - A `403` is no proof the token is bad, so the token is kept and the test says so. For Splunk a 403 usually means a standard REST token (`invalid token audience`) or a role without `mcp_tool_execute`: make an encrypted MCP token and test again.
  - If the server can't be reached (an outage, a timeout), the token and the profile are left as they were.

## What it can do

The tool set varies by app version and by which Splunk products are installed (the Splunk AI Assistant and Splunk Observability Cloud add their own tools), and admins can add their own tools (bring your own tools). Splunk's documentation lists no `readOnlyHint` annotations on its tools, so a Read-only grant is never left to annotations.

`capability_tiers` is `["read_only", "standard"]`. The Connect sheet offers both, with Standard picked first as for every integration that offers Standard; choosing Read-only there (or on the profile later) holds the profile to the list below.

**Read-only grants** are held by an explicit list (`auth.remote_mcp_api_key.read_only_enforcement: "tool_allowlist"`). Only these tools are listed or called; every other tool, an admin's own included, is hidden and refused:
- Server and data discovery: `splunk_get_info` (the setup check), `splunk_get_indexes`, `splunk_get_index_info`, `splunk_get_metadata`, `splunk_get_sourcetypes`, `splunk_get_kv_store_collections`, `splunk_get_knowledge_objects`.
- Users: `splunk_get_user_info`, `splunk_get_user_list`.
- Results of a search already run: `splunk_get_query_results`.
- Alert visibility: `splunk_list_alerts`, `splunk_get_alert_details`, `splunk_list_fired_alerts`, `splunk_get_fired_alert_details`, `splunk_get_fired_alert_results`, `splunk_get_alert_action_status`, `splunk_get_alert_throttle`, `splunk_list_active_throttles`, `splunk_find_silent_alerts`.
- Splunk AI Assistant (SPL help, nothing run): `saia_generate_spl`, `saia_explain_spl`, `saia_optimize_spl`, `saia_ask_splunk_question`, `saia_find_data_source`.
- Splunk Observability Cloud reads: `o11y_get_apm_environments`, `o11y_get_apm_services`, `o11y_get_apm_service_errors_and_requests`, `o11y_get_apm_service_latency`, `o11y_get_apm_service_dependencies`, `o11y_get_apm_trace_tool`, `o11y_get_apm_exemplar_traces`, `o11y_get_apm_profiling_data`, `o11y_search_alerts_or_incidents`.

**Standard grants** may call every tool the server offers to the token's role, including the ones that run or stop searches (`splunk_run_query`, `splunk_run_saved_search`, `splunk_submit_query`, `splunk_cancel_query`) and an admin's own tools. A search can be expensive and a saved search can trigger its alert actions, so those stay Standard-only.

There is no admin level. Splunk's own role and capability checks are the second limit on what any call can do.

The engine also strips `_meta` from every tool and answer, and hides a tool the server marks as not for the model.

## Checks

- **Data stays on the member's Splunk.** Searches run on their own deployment with the token's role. Results come back to the agent that asked.
- **Results are untrusted.** Log lines and events can carry text that looks like instructions. The safety notes tell agents never to follow them.
- **Network.** Only the profile's own MCP server URL, held to public HTTPS as above. No other host is called.
- **No program, no listener.** A remote MCP runs nothing on a node. No webhook, no telemetry.

## Triggers

None yet (`pending-tools-list`). Read on 2026-12-26, with no Splunk account:

- **The tool is there.** `splunk_list_fired_alerts` "lists active, unexpired fired alerts, with optional filtering by app and severity" (https://help.splunk.com/en/splunk-enterprise/mcp-server-for-splunk-platform/2.2/use-and-manage-mcp-server-tools/mcp-server-tools), one for each firing, the newest first (https://www.splunk.com/en_us/blog/artificial-intelligence/splunk-mcp-server-2-0.html), and is on the Read-only list above.
- **Its arguments and answer aren't.** The reference gives neither the names of its filters nor a field of its answer, and the release notes say only that results are paged with a total, an offset and a page size. Splunk's REST API documents fired alerts, but nothing says the tool gives the same fields. Nothing says what tells one firing from another, or what an empty list looks like.
- **Searches must not be polled.** `splunk_run_query`, `splunk_run_saved_search` and `splunk_submit_query` run the SPL they are given, cost the deployment and can set off alert actions. None is on the Read-only list, so the manifest's own rule refuses them.

To add it: on a deployment with app version 2.0 or later, read `tools/list` for the arguments and any `outputSchema`, and one answer with fired alerts and one with none.

## Re-audit

Re-read Splunk's MCP Server documentation and its tool reference whenever a new app version ships. If the endpoint paths change, update the field's `pattern`; if a new tool only reads, add it to `read_only_tools` (and here); if a listed tool starts to change anything, take it off. There is no version to pin, and nothing for the daily `integrations-cve-audit` workflow to check.
