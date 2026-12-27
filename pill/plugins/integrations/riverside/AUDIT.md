# Audit: Riverside (`dev.pill.riverside`)

Audited 2026-12-18. Discovery endpoints read live from a clean cloud sandbox and again from a second network; manifest checks ran in a clean cloud sandbox.

| | |
|---|---|
| Server | Riverside MCP, Riverside's own hosted server |
| Address | `https://mcp.riverside.com/mcp` (Streamable HTTP) |
| Documentation | https://support.riverside.com/hc/en-us/articles/37803607978141-Connect-to-Riverside-MCP and https://github.com/riversidefm/riverside-mcp-public |
| Tier | `official_remote_mcp`, badged "Official Remote MCP: closed-source hosted server" |
| License | `LicenseRef-Proprietary-Remote-MCP`: closed source, run by Riverside (its public plugin repository, skills only, is MIT) |
| Install | `remote_mcp`: nothing is downloaded, so there is no version or checksum to pin |
| Sign-in | `remote_mcp_oauth`; tokens kept by the hub per profile (`oauth_token_set`) |
| Levels | `read_only`, `standard`; Read-only held by tool annotations |
| Category | `web_media_design` / `video_audio_images` |

Riverside has no CLI or open-source MCP server; its hosted MCP is the documented way to reach recordings, edits and publishing from an agent.

## Discovery (read live 2026-12-18)

- `POST https://mcp.riverside.com/mcp` (`initialize`, no token) answers `401` with `WWW-Authenticate: Bearer resource_metadata="https://mcp.riverside.com/.well-known/oauth-protected-resource/mcp"`.
- RFC 9728 metadata: `resource` `https://mcp.riverside.com/mcp` (exact), `authorization_servers` `["https://riverside.com/auth"]`, `mcp_protocol_version` `2025-06-18`.
- RFC 8414 metadata: the issuer has a path, so it is read at `https://riverside.com/.well-known/oauth-authorization-server/auth` (path inserted, as RFC 8414 says; the same document is also served at `https://riverside.com/auth/.well-known/oauth-authorization-server`). Issuer `https://riverside.com/auth` (matches exactly); `authorize`, `token` and `register` under `https://riverside.com/auth/oauth2/`; PKCE `S256`; dynamic registration offered; token endpoint auth `none`.
- `permissions.network`: `mcp.riverside.com` and `riverside.com`.

## Runtime review

- **Where it runs.** `hub_direct`: the hub calls the hosted server itself. No program runs on any node, and nothing listens.
- **Plans.** Riverside's README: "A qualifying paid plan is required — Free and Pro accounts can't use the MCP." Said in `setup_note`.
- **Sign-in length.** "A connection currently lasts 7 days. There is no silent token refresh": the member reconnects when it runs out. Said in `setup_steps`.
- **Access levels.** Riverside's metadata names no scopes, so Read-only is held by tool annotations: only tools marked `readOnlyHint: true` and never `destructiveHint: true` run.
- **What it can do.** Search recordings by spoken content or title; list productions, studios, projects, recordings, edits and transcripts; make and edit edits (captions, filler-word removal, brand kits); write a studio's teleprompter script; publish or schedule clips, edits, images and captions to YouTube, TikTok, Instagram, Facebook, LinkedIn and X. Publishing is public: `safety_notes` asks for confirmation of the clip, caption, account and time.
- **Data.** Everything goes through Riverside's servers, as from its own app. Said in `tips` and `safety_notes`.
- **No webhooks.** Nothing listens; `permissions.public_webhook` is absent.

## Triggers

| Trigger | Call | Every | Watches |
|---|---|---|---|
| `upload.status_changed` | `social_get_upload_status` `{uploadId}` | 300 s | `status`, `terminal`, `scheduledAt`, `reasonCode`, `deleted` |

- **Where it was read,** 2026-12-26 and 2026-12-27, signed out: Riverside's public plugin repository (https://github.com/riversidefm/riverside-mcp-public, `2a3fc0a`). `skills/social-publishing/references/upload-status.md` says the tool "only reads", takes `uploadId`, and returns `uploadId`, `platform`, `status`, `terminal`, `scheduledAt`, `targetDate`, `externalId`, `reasonCode` and `reason`. A canceled upload "returns `deleted: true` and `deletedAt`", so `deleted` is watched too. No answer has been seen: that needs a sign-in on a paid plan.
- **Its name.** "upload" is a noun here, and Pill takes it for a verb, so the tool is on the short list of audited names (`AUDITED_READS`), for this integration alone. `social_upload_create`, `social_update_upload` and `social_cancel_upload` are not on it, and are refused. The server's own signed-in listing must still say `readOnlyHint: true`, or nothing is called.
- **One post, named by its id.** It follows a post the member or an agent named, and lists none.
- **What it means.** `COMPLETED` alone proves a post is live. `terminal` says whether more is to come: `PENDING` and `SCHEDULED` are not terminal, and nor is a `FAILED` whose connection ran out while it still has a `scheduledAt`. A post that had finished before the first poll changes no more, so the description says to check once after subscribing. A routine goes on polling a post that has ended, so it says to turn it off then.
- **What Pill reads.** `field_allowlist` names the watched fields, `uploadId`, `platform` and `deletedAt`. `externalId` ("can appear early and is not proof") and `reason` (words) are left out.
- **An answer of another shape fails.** One with none of the watched fields is never taken for no change. An upload that can't be read answers with an authorization error.
- **The sign-in lasts 7 days.** After that each poll fails, and five in a row, about 20 minutes at this pace, can turn a routine off before the member has reconnected. It then has to be turned on again too. The description says so.
- **To be checked signed in:** the `uploadId`'s own form (it is held to letters, digits, `-` and `_`) and that the answer is those fields themselves, not within another.

Held until a signed-in `tools/list` and one answer have been read: `platform_list_recordings` and `exports_get_export`, for whose arguments or shape the repository sends clients to the tool list, and `social_list_uploads`.

## Known gaps

- `tools/list` and its annotations are served only after sign-in, and only to a qualifying paid plan. A signed-in check needs a Riverside account on such a plan, to confirm the tool names and which are annotated read-only.
