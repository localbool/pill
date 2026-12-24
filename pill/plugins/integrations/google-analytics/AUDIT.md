# Audit: Google Analytics (`dev.pill.google-analytics`)

Audited 2026-12-18. The install, the server's start, its tool list and one call were run live in a clean cloud sandbox.

| | |
|---|---|
| Server | Google Analytics MCP Server, Google's own (`analytics-mcp` on PyPI) |
| Upstream | https://github.com/googleanalytics/google-analytics-mcp (owned by the `googleanalytics` organization, not archived, last push 2026-12-14) |
| License | `Apache-2.0` (the repository's `LICENSE` and `pyproject.toml`) |
| Pinned | `analytics-mcp` `1.1.1` from PyPI, the newest release (git tag `1.1.1`, commit `7354e4898be71300604621ac61fbf70cc02ab8a8`) |
| Install | `uv tool install --no-cache --no-build analytics-mcp==1.1.1`: wheels only, so nothing is built and no package code runs at install |
| Mode | `stdio_mcp`, provenance `open_source_mcp` |
| Levels | `read_only` only |

## What runs

`analytics-mcp` with no arguments speaks MCP over stdio. It listens on nothing in that mode. It runs read-only unless `--allow-write` or `ANALYTICS_MCP_ALLOW_WRITE` turns on its three write tools (`create_property_annotation`, `create_custom_dimension`, `create_key_event`).

Live, with the pinned version installed exactly as above (resolved alongside `google-adk` `2.17.1`, `mcp` `2.3.0` and `google-auth` `2.63.7`):

- `initialize` answered `serverInfo` `Google Analytics MCP Server` `1.1.1`, protocol `2025-06-18`.
- `tools/list` returned 10 tools, every one annotated `readOnlyHint: true`, `destructiveHint: false`: `get_account_summaries`, `list_google_ads_links`, `get_property_details`, `list_property_annotations`, `list_key_events`, `get_custom_dimensions_and_metrics`, `run_report`, `run_realtime_report`, `run_funnel_report`, `run_conversions_report`.
- `tools/call` `get_account_summaries` with a well-formed but unregistered service account key returned Google's own `401 Request had invalid authentication credentials` as an `isError` result. The key reached Google's token service and the error reached the caller, so the wiring holds end to end. `auth.test_mcp_tool` runs this same call after sign-in.

## Read-only, held three ways

1. **Write tools are never listed.** `env_overrides` sets `ANALYTICS_MCP_ALLOW_WRITE` to `false`, and `--allow-write` is blocked.
2. **The key asks only for `https://www.googleapis.com/auth/analytics.readonly`.** Upstream adds `analytics.edit` only when writes are on (`analytics_mcp/tools/client.py`, `get_required_scopes`).
3. **The member gives the service account the Viewer role only** (`setup_steps`). A Viewer can't change a property even with a wider scope.

`capability_tiers` is `["read_only"]`.

## Flags and modes that never run

Upstream's other modes start a web server (`--transport http`, `--host`, `--port`, `--stateless-http`) with its own OAuth proxy (`--oauth`, `--issuer-url`, `--allowed-redirect-uris`, `--dcr-token`). None of them is wanted. Its parser is Python's `argparse` with abbreviations allowed, so a unique prefix of an option works as the option. The prefixes the shipped parser accepts were read live (parse only, no server started):

| Option | Shortest prefix accepted |
|---|---|
| `--allow-write` | `--allow-` |
| `--transport` | `--t` |
| `--host` | `--ho` |
| `--port` | `--p` |
| `--stateless-http` | `--s` |
| `--oauth` | `--o` |
| `--issuer-url` | `--i` |
| `--allowed-redirect-uris` | `--allowe` |
| `--dcr-token` | `--d` |

`blocked_flags` holds all 82: every option and every prefix of it down to three characters. That covers every accepted prefix, plus the ambiguous ones (`--allow`, `--h`), which would resolve to an option if upstream ever dropped the other one. `env_overrides` also pins `ANALYTICS_MCP_OAUTH` and `ANALYTICS_MCP_STATELESS_HTTP` to `false`.

## Sign-in

`api_key_guided` with one `file` secret, a Google Cloud service account's JSON key, given to the server as `GOOGLE_APPLICATION_CREDENTIALS`. Google's client library reads it through Application Default Credentials (`google.auth.default`). It is kept sealed and written to a private file only while the server runs, as for Firebase.

- No browser sign-in, and no `gcloud` on the machine. Upstream's README documents `gcloud auth application-default login`, which needs an OAuth client of the member's own and a local `gcloud`. A service account key is the same credential type, read the same way, and the cleanest to keep per profile.
- `NO_GCE_CHECK` is `true`, so the library never probes a cloud metadata server for credentials.
- Profiles are isolated (`xdg_env`). Each profile holds its own key, so each can reach a different set of properties.

## Network and data

- `analyticsdata.googleapis.com` (reports), `analyticsadmin.googleapis.com` (accounts, properties, links, annotations, custom fields) and `oauth2.googleapis.com` (the key's token exchange). No other host appears in the package's source.
- The server sends no telemetry. Its Google API calls carry the user agent `analytics-mcp/1.1.1`, as every Google client library call names its client. Pill's baseline switches off OpenTelemetry (`OTEL_SDK_DISABLED`), which `google-adk` would otherwise honor.
- No triggers, no listener, no webhooks.

## Re-audit

On a new release: re-read `analytics_mcp/server.py` for new options (each one and its prefixes go into `blocked_flags`), `analytics_mcp/coordinator.py` for the read-only tool set and annotations, and `analytics_mcp/tools/client.py` for scopes; re-run the install wheels-only and `tools/list`.
