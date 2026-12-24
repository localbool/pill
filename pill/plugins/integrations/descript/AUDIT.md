# Audit: Descript (`dev.pill.descript`)

Audited 2026-12-18. Discovery endpoints read live from a clean cloud sandbox and again from a second network; manifest checks ran in a clean cloud sandbox.

| | |
|---|---|
| Server | Descript MCP, Descript's own hosted server |
| Address | `https://api.descript.com/v2/mcp` (Streamable HTTP) |
| Documentation | https://help.descript.com/developers/mcp/overview and https://github.com/descriptinc/descript-mcp |
| Tier | `official_remote_mcp`, badged "Official Remote MCP: closed-source hosted server" |
| License | `LicenseRef-Proprietary-Remote-MCP`: closed source, run by Descript |
| Install | `remote_mcp`: nothing is downloaded, so there is no version or checksum to pin |
| Sign-in | `remote_mcp_oauth`; tokens kept by the hub per profile (`oauth_token_set`) |
| Levels | `read_only`, `standard`; Read-only held by tool annotations |
| Category | `web_media_design` / `video_audio_images` |

Descript has no CLI. Its public API is in early access and asks for a personal token; the hosted MCP signs in with OAuth and is the documented way to drive Descript from an agent. Descript also serves `https://api.descript.com/v2/mcp/claude` for one vendor's clients; the general address is used here, as Descript's guide gives it for "any other MCP client".

## Discovery (read live 2026-12-18)

- `POST https://api.descript.com/v2/mcp` (`initialize`, no token) answers `401` with `WWW-Authenticate: Bearer resource_metadata="https://api.descript.com/.well-known/oauth-protected-resource/v2/mcp", scope="openid profile offline_access mcp:call_tool mcp:full_access"`.
- RFC 9728 metadata: `resource` `https://api.descript.com/v2/mcp` (exact), `authorization_servers` `["https://auth.descript.com"]`, `scopes_supported` `openid`, `profile`, `offline_access`, `mcp:call_tool`, `mcp:full_access`.
- RFC 8414 metadata at `https://auth.descript.com/.well-known/oauth-authorization-server`: issuer `https://auth.descript.com` (matches exactly); authorize on `https://web.descript.com/authorize`, token `https://auth.descript.com/v1/oauth2/token`, register `https://auth.descript.com/v1/oauth2/register`; PKCE `S256`; client ID metadata documents and dynamic registration both offered; token endpoint auth `none`, `client_secret_basic` or `client_secret_post`.
- `permissions.network`: `api.descript.com`, `auth.descript.com`, `web.descript.com`.

## Runtime review

- **Where it runs.** `hub_direct`: the hub calls the hosted server itself. No program runs on any node, and nothing listens.
- **Access levels.** Descript documents no scope that limits a sign-in to reading (`mcp:call_tool` and `mcp:full_access` are not described as read and write), so the server's own scopes are left to it and Read-only is held by tool annotations: only tools marked `readOnlyHint: true` and never `destructiveHint: true` run. Descript's published tool set: `search_drive`, `list_projects`, `get_project`, `list_folders`, `get_drive_info`, `list_jobs`, `wait_for_job`, `export_transcript` (reading); `import_media`, `import_drive_media`, `transcribe_audio_video`, `prompt_project_agent`, `create_social_clips`, `publish_project`, `export_timeline`, `cancel_job`, `report_upload_status` (writing or starting work); `send_feedback`.
- **Drive.** Each connection reaches one Drive, the one signed in to in the browser; another Drive is another profile.
- **Spend.** Imports count against media minutes; AI edits use AI credits. Said in `tips` and `safety_notes`.
- **Feedback tool.** `send_feedback` sends feedback to Descript; `safety_notes` keeps it to when the member asks.
- **Data.** Media, transcripts and edits go through Descript's servers, as from its own app. Said in `tips` and `safety_notes`.
- **No webhooks.** A remote MCP has no triggers; `permissions.public_webhook` is absent.

## Known gaps

- `tools/list` and its annotations are served only after sign-in. A signed-in check with a Descript account is still to be run, to confirm which tools are annotated read-only.
