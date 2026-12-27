# Audit: Google Workspace (`dev.pill.google-workspace`)

Audited 2026-12-18, building on an earlier audit of the same servers on 2026-12-14. Every live check below
was made without a token or a Google sign-in: RFC 9728 metadata and unauthenticated `tools/list` against each
server, on 2026-12-18. No Google client was created. Updated the same day: a pinned loopback redirect and a
Desktop client, `openid` at both levels, Read-only held by `both`, Google's confirmations attributed to
Google, and the Workspace-account and Chat-app setup corrected. A live sign-in with a real Google client is
still to be made before the integration is announced.

## Verdict

- **Route: Google's own hosted Workspace MCP servers**, nine of them behind one Google sign-in
  (`runtime.remote_mcp_servers`), on `/mcp/v1`. Google asks for a confirmation before its send, share and
  delete tools act; the hub answers those forms itself by asking the member in Inbox (MCP form elicitation),
  so those tools are offered. The confirmations are Google's, not Pill's (see Confirmations).
- **`gwscli` is audited and not shipped; REST tools are rejected** (see below).
- What the earlier audit found missing in the manifest contract is now in place:
  1. A member's own OAuth client on `remote_mcp_oauth` (`registration: "byo_client"`, `client_id`,
     `client_secret`, scopes per level, `read_only_enforcement`, `require_granted_scope`).
  2. Several servers behind one sign-in (`runtime.remote_mcp_servers`).
  3. MCP form elicitation answered by the hub through Inbox.
  4. A declarative `retention` block (`purge_on_disconnect`, `derived_max_days`, `terms_url`). What the hub
     itself holds of a hosted server is dropped on disconnect. A workspace-wide purge of transcripts, Memory,
     wiki and board, and a time limit on derived data, are not enforced yet; until they are, the rule is held
     by `agent_hints.safety_notes` (see Retention).

## Workspace AI Tools Addendum (2026-11-24)

Google made the Workspace MCP servers and `gwscli` generally available on 2026-11-24 with the Workspace AI
tools terms, https://workspace.google.com/terms/ai-tools/ (`retention.terms_url`):

- **Google MCP rule (§1).** A Workspace access tool driven by an AI agent or harness, which covers Pill, must
  use a Google MCP (the hosted servers or `gwscli`) and may not get around that rule.
- **Enforcement.** 2027-02-01: Standard-tier quota caps on direct REST calls by agents. 2027-04-01:
  Scaled-tier billing.
- **Data rules.** Process user data only for an active task the user authorised; keep nothing after a
  disconnect or revocation; keep derived Google technical information (embeddings, indexes, profiles,
  graphs, findings) 30 days at most; never use it to train, evaluate or distil a model; no systematic probing.

## Rejected options

| Option | Verdict | Why |
|---|---|---|
| Google's hosted Workspace MCP servers (`*mcp.googleapis.com`, `people.googleapis.com`) | **Chosen** | Google's own servers, the route its terms require; OAuth 2.1 with PKCE; nothing runs on a node |
| `gwscli` 1.0.6 (Google, GA 2026-11-24) | **Audited, not shipped** | See next section |
| `gog`, community `gws` (`googleworkspace/cli`), `taylorwilsdon/google_workspace_mcp` | **Rejected** | Each calls the Workspace REST APIs directly, which the Addendum forbids for agents (§1) and Google caps from 2027-02-01 |

### Why not `gwscli`

`gwscli 1.0.6.1026726559`, a static binary at `https://dl.google.com/workspace-cli/{linux,linux_arm64,macos_silicon,macos_intel}/gwscli`.
It calls the same `*mcp.googleapis.com` servers with a member's own Desktop OAuth client and a
`127.0.0.1:<port>` loopback sign-in.

1. **It can't be pinned.** The URLs carry no version, there is no `SHA256SUMS` or `.sha256` (404) and no
   signature, and `install.sh` fetches the latest build. The build audited was `linux/gwscli`, 11,673,751 bytes,
   2026-11-20, SHA-256 `443a4905c521df18484805fe6e789c02abf79435b4ac8fea3219eb3a3115b1d5`.
2. **No tier fits it.** It is closed source (`NOTICES.txt` only): not `open_source_cli`, not `remote_mcp`,
   not `custom`.
3. **Telemetry.** It logs usage (`gwscli logging on|off`), which would have to be forced off per profile.
4. **Headless sign-in.** The loopback redirect needs a browser on the node or sandbox that runs it; a hosted
   server is signed in from the hub.
5. **Nothing extra.** It reaches the very same servers and tools and still needs a BYO OAuth client.

## Upstream and provenance

| | |
|---|---|
| Servers | Google Workspace MCP servers, run by Google |
| Docs | https://developers.google.com/workspace/guides/configure-mcp-servers and `/mcp-server-tools` |
| Transport | Streamable HTTP |
| Tier | `official_remote_mcp`, badged "Official Remote MCP: closed-source hosted server" |
| License | `LicenseRef-Proprietary-Remote-MCP`: closed source, hosted by Google |
| Install | `remote_mcp`: nothing is downloaded, so there is no version or checksum to pin |

### The nine servers (live `tools/list`, 2026-12-18)

`/mcp/v1` offers tools that need a confirmation; `/mcp/v1self` leaves exactly those out. The manifest names
`/mcp/v1`, since the hub now relays those confirmations to Inbox. Developer Preview servers are left out:
Classroom (`classroommcp.googleapis.com`) and Universal Search (`workspacemcp.googleapis.com`).

| id | Name | Host | `/mcp/v1` | `/mcp/v1self` | Only on `/mcp/v1` (asks in Inbox) |
|---|---|---|---|---|---|
| `gmail` | Gmail | `gmailmcp.googleapis.com` | 30 | 25 | `send_message`, `reply`, `forward`, `apply_sensitive_thread_label`, `apply_sensitive_message_label` |
| `drive` | Google Drive | `drivemcp.googleapis.com` | 18 | 12 | `share_file`, `request_access`, `add_comment_reply`, `resolve_comment_thread`, `list_shared_drives`, `upload_file_revision` |
| `docs` | Google Docs | `docsmcp.googleapis.com` | 2 | 2 | none |
| `sheets` | Google Sheets | `sheetsmcp.googleapis.com` | 9 | 9 | none |
| `slides` | Google Slides | `slidesmcp.googleapis.com` | 4 | 4 | none |
| `calendar` | Google Calendar | `calendarmcp.googleapis.com` | 9 | 8 | `delete_event` |
| `chat` | Google Chat | `chatmcp.googleapis.com` | 14 | 8 | `send_message`, `create_conversation`, `add_reaction`, `add_membership`, `update_membership`, `remove_membership` |
| `tasks` | Google Tasks | `tasksmcp.googleapis.com` | 12 | 11 | `delete_task` |
| `people` | Google Contacts | `people.googleapis.com` | 3 | (none served) | n/a |

Since the earlier audit (2026-12-14), Chat grew from 9 to 14 tools (`create_conversation`, `add_reaction`,
the three membership tools, `mark_as_read`, `mark_as_unread`, the notification settings pair) and Tasks from 9
to 12 (`undelete_task`, `move_task`, `create_task_list`, `update_task_list`). Each server's `name` is what the
member reads in an Inbox confirmation (`Google Workspace · Gmail · gmailmcp.googleapis.com`).

### Confirmations are Google's

The "asks in Inbox" column is what Google itself confirms; Pill relays it and adds no confirmation of its own.

- Google confirms "where supported, based on user and administrator policies": on a Workspace work account
  the admin's policy decides when Google asks.
- A member who saves an approval in Google's prompt is not asked again for that action for 90 days, and a
  saved approval can't be viewed or withdrawn.
- Gmail's `trash_*`, `mark_*_spam` and `unlabel_*` tools are not in Google's confirm set (they are on
  `/mcp/v1self` too), so nothing asks before them.

So the copy says "Google asks; Pill brings each ask to your Inbox" (`about`, `tips`), a tip explains saved
approvals and work accounts, and the third safety note tells agents never to rely on Google's ask alone: say
exactly what will be sent, shared or deleted, and to whom, and confirm every send, share and deletion,
trash and spam moves included, with the member first.

## Sign-in

- **Metadata.** Each server's RFC 9728 document (`/.well-known/oauth-protected-resource/mcp/v1`) names its own
  `resource` exactly and `authorization_servers: ["https://accounts.google.com/"]`, so all nine pass the hub's
  same-issuer check for one bundle. Google's OpenID configuration has `registration_endpoint: null` (no
  dynamic registration), PKCE `S256`, token `https://oauth2.googleapis.com/token`, revoke
  `https://oauth2.googleapis.com/revoke`.
- **BYO client.** `registration: "byo_client"`, `client_id: "{client_id}"` (a field, pattern
  `^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$`) and `client_secret: "{client_secret}"` (a sealed secret,
  `env: GOOGLE_OAUTH_CLIENT_SECRET`; the schema needs an `env` even on a hosted manifest, and nothing reads it
  there). `token_endpoint_auth_method` is left out and agreed with Google.
- **A Desktop client and a pinned loopback redirect.** A Desktop client takes loopback
  redirects alone (Google's native-app guide), on any port with nothing to register, and Google always
  returns a refresh token for one, so the hub needs no `access_type=offline`. Left out, `redirect_uri` would
  not be loopback: on a hub reached directly at its own `https://` address the hub sends its own
  `https://<hub>/oauth/remote-mcp/callback` (`pill/crates/hub/src/remote_mcp_oauth.rs`), which a Desktop
  client refuses.
  So the manifest pins `redirect_uri: "http://127.0.0.1:51126/"`, the next 5112x port after Xero (51122)
  and Slack (51125). A pinned redirect puts the hub in paste mode: Google sends the browser
  to that address, which may not load, and the member copies it from the address bar back into Pill
  (the sheet asks for it while it waits). Google's personal-setup button otherwise pre-selects a Web client, so both
  setup links carry `&clientType=desktop`.
- **The agent flag.** The client must be marked "Use this client for an AI-powered agent", or Google answers
  every call with a generic invalid token. The personal setup link
  `https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&isAgent=true&clientType=desktop`
  turns on the Workspace APIs and their servers, makes a Desktop client, marks it and skips consent
  verification.
- **Workspace work accounts** follow Google's manual path instead: an OAuth consent screen with Audience
  **Internal** and the scopes added under Data Access, then a Desktop client marked for an agent
  (`setup_steps`, second step, which links Google's guide).
- **Chat app.** Sending Chat messages needs a Chat app configured in the same project (Google Chat API, Manage,
  Configuration); reading Chat does not. A tip says so for Standard.
- **One grant for all nine.** The hub signs in at the first server (Gmail) with the level's scopes and sends
  the token to every server in the bundle; a server whose API is not turned on fails alone.
- `permissions.network`: `accounts.google.com`, `oauth2.googleapis.com` and the nine server hosts, each written
  out (no wildcard), since every one is sent the sign-in.

## Capability tiers (Read-only enforced, not advisory)

`capability_tiers: ["read_only", "standard"]`, `read_only_enforcement: "both"` with
`require_granted_scope: true`. Google's token answer always carries `scope`, so a Read-only grant is checked
against what Google actually granted, and a Read-only thread also sees only tools Google annotates
`readOnlyHint`. Under `oauth_scopes` alone a verified Read-only grant would list all 101
tools, writes included, and a write tool's Google confirmation could still reach Inbox. Each scope below is
one the servers' RFC 9728 `scopes_supported` lists (checked 2026-12-18), written as its full
`https://www.googleapis.com/auth/...` URI, after `openid` at both levels.

- **`openid`.** People needs `userinfo.profile` (its `scopes_supported` is exactly
  `directory.readonly`, `userinfo.profile`, `contacts.readonly`), and Google adds `openid` to the granted
  `scope` whenever a `userinfo.*` scope is asked for. A Read-only grant must be within what was asked for, so
  without `openid` in the request every Read-only sign-in would be refused. The manifest asks for it at both
  levels (16 Read-only, 24 Standard); `pill-hub`'s
  `google_workspace_read_only_holds_when_google_adds_openid` reads the shipped scopes and feeds a Google-shaped
  answer through `held_to_level` and `ToolPolicy`.

| Server | Read-only | Standard adds |
|---|---|---|
| Gmail | `gmail.readonly` | `gmail.compose` (drafts, send, reply, forward), `gmail.modify` (labels, trash, spam) |
| Drive | `drive.readonly` | `drive.file` (writes reach files Pill made or was given; every file stays readable) |
| Docs, Sheets, Slides | `documents.readonly`, `spreadsheets.readonly`, `presentations.readonly` | `documents`, `spreadsheets`, `presentations` |
| Calendar | `calendar.calendarlist.readonly`, `calendar.events.freebusy`, `calendar.events.readonly` | `calendar.events` |
| Chat | `chat.spaces.readonly`, `chat.memberships.readonly`, `chat.messages.readonly` | `chat.spaces.create`, `chat.memberships`, `chat.messages.create`, `chat.messages.reactions.create`, `chat.users.readstate`, `chat.users.spacesettings` |
| Tasks | `tasks.readonly` | `tasks` |
| Contacts | `directory.readonly`, `userinfo.profile`, `contacts.readonly` | none |

- **Never asked for:** `gmail.settings.basic` and `gmail.settings.filters` (so `create_filter` and any
  forwarding rule always fail), `https://mail.google.com/` (permanent delete), `gmail.messages.delete`, the
  full `drive` scope, `calendar` and `calendar.acls` (sharing calendars).
- **New since the earlier audit:** `chat.spaces.create`, `chat.memberships` and
  `chat.messages.reactions.create`, for the Chat tools added since. Every one of those tools is a
  `/mcp/v1`-only tool, so Google confirms each call (see Confirmations).
- **Read-only and an earlier grant.** Where Google adds write access the same client was given before, the
  granted `scope` is wider than Read-only and the hub refuses every tool; a setup tip says to use a new
  client or remove the old grant first.
- **Tool annotations** are given by every server (`readOnlyHint` on each read tool, `destructiveHint` on trash,
  spam, unlabel and delete tools), which is what lets `both` list the read tools alone.

## Triggers

Ten polls of tools that only read: four follow one thing by its id, six follow one sender, folder, calendar, task list or conversation. No webhook, no Gmail or Calendar push channel.

| Trigger | Server, tool and arguments | Every | Watches |
|---|---|---|---|
| `thread.new_message` | `gmail` `get_thread` `threadId`, `messageFormat: "METADATA_ONLY"` | 120 s | `messageCount` |
| `file.changed` | `drive` `get_file_metadata` `fileId`, `excludeContentSnippets: true` | 300 s | `modifiedTime`, `title`, `parentId`, `trashed` |
| `event.changed` | `calendar` `get_event` `eventId`, `calendarId` | 120 s | `status`, start, end, `summary`, `location` |
| `task.changed` | `tasks` `get_task` `taskId` | 120 s | `completed`, `deleted`, `title`, `taskListId` and its dates |
| `sender.new_thread` | `gmail` `search_threads` `query: "from:<address> newer_than:2d"`, `pageSize: 50`, `view: "THREAD_VIEW_IDS_ONLY"` | 120 s | new in `threads`, by `id` |
| `folder.file_changed` | `drive` `search_files` `query: "parentId = '<folder>'"`, `orderBy: "modifiedTime desc"`, `pageSize: 50`, `excludeContentSnippets: true` | 300 s | new in `files`, by `id+modifiedTime` |
| `calendar.events_changed` | `calendar` `list_events` `calendarId`, `startTime`, `endTime`, `orderBy: "startTime"`, `pageSize: 250` | 300 s | `events`, by `id`: `status`, start, end, `summary`, `location` |
| `task_list.changed` | `tasks` `list_tasks` `filter: {taskListId, state: "UNCOMPLETED"}`, `pageSize: 100` | 300 s | `tasks`, by `id`: `title`, `taskListId` and its dates |
| `task_list.default_changed` | the same, `taskListId: "~default"` | 300 s | the same |
| `conversation.new_message` | `chat` `list_messages` `conversationId`, `threadId`, `pageSize: 50` | 60 s | new in `messages`, by `messageId` |

- **Where it was read.** Each server's live `tools/list` at `/mcp/v1` on 2026-12-27, without a sign-in: name, arguments, output schema, `readOnlyHint: true` and `destructiveHint: false`. All are within the Read-only scopes. No Google account was used, so no answer was seen.
- **What Pill reads.** `field_allowlist` names every field. No message, sender, snippet, attendee, description, conference link, note or attachment is read. Titles and places written by others are marked as never an instruction.
- **What Google sends all the same.** Gmail is asked for ids alone and Drive for no snippet. Calendar, Tasks and Chat have no such switch: an answer holds guests, notes and message text, and `field_allowlist` drops them in the hub before anything is kept, compared or passed on.
- **What it keeps.** The watched fields of the last poll and the ids it has seen, in the hub, bound by `retention`: forgotten 30 days after they were last read, and gone when the profile is disconnected. An event stays with the run it started, as any answer an agent reads does (see Retention).
- **For a task the member set.** Each follows one thing, sender, folder, calendar, list or conversation the member or an agent named, and none scans a mailbox, a drive or every calendar.
- **An empty answer has no list in it.** `search_threads` says "An empty JSON object `{}` represents zero matching items, not an error". The other four say nothing of it. Google's servers leave a field with nothing in it out of their JSON, so the same is expected of them and not yet seen. Each list says so with `missing_items_empty`, and an empty list that is there reads the same.
- **A failure is never an empty list.** Each of the five list tools was called once without a sign-in on 2026-12-27 and answered `401` with `isError: true` and a sentence, which fails the poll before any list is looked for. So does an answer with Google's `{"error": {"code", "message", "status"}}` and no list.
- **A value within a query stays one.** An address goes into Gmail's query only as one word of letters, digits and `._%+-@`: no space, quote, bracket or colon. A folder's id goes into Drive's as a quoted literal.
- **What is new, and in what order.**
  - Gmail documents no order for `search_threads`, so none is relied on. The query keeps to two days and an id is told once, whatever its place. That holds only while all of it is on the one page: with more than 50 threads, the most the tool gives, one left out would be told as new once another was deleted, or a new one never. So a page that is not the last fails the poll (below).
  - Drive's is asked for (`modifiedTime desc`), and Chat's is documented ("newest first"). When something is deleted, an older item that moves up onto the page is noted and not told.
  - Calendar and Tasks are read whole and compared item by item, so their order does not matter.
- **A list cut short fails.** An event or a task off the end of a page would be told as gone, and an old email thread as new. `nextPageToken` is there only when there is more, and as `error_field` it fails the poll. The descriptions give the limits: 250 events, 100 open tasks, 50 threads in two days.
- **Days are fixed.** `list_events` left to itself covers the next 7 days from now, and each poll would tell events coming into view as new. So `calendar.events_changed` takes both ends from the member.
- **Not every kind of event.** Unless asked for others, `list_events` gives only default, out-of-office, focus-time and from-Gmail events. `calendar.events_changed` asks for no others, so working locations and birthdays are not followed.
- **A task list's or a task's id.** Google doesn't say what one is made of, so `task.changed` and `task_list.changed` hold it to no pattern. Pill still refuses a value that reads as a path or a flag: one with a `/` in it that leads out of the run's folder, or that starts with `~`. Google calls the default list `~default`, so that one has a trigger of its own. To be checked against a real id.
- **Times are compared as written.** The schema says a `dateTime` "might be in a different display time zone (for example the viewer's current time zone)". The same moment written another way is another text, so a member who changes time zone can be told of a move that did not happen. The descriptions say so; compare the moments before acting on one.
- **Left out when false.** Google leaves a field at its default out of its answers: `trashed`, `completed`, `deleted` and `threadedReply` are there only when true. A change between missing and true is an event.

Held:

| What | Why |
|---|---|
| `list_recent_files` | It covers the whole Drive, not one thing the member named. `folder.file_changed` and `file.changed` follow what is named. |
| `search_messages`, `search_conversations`, `search_events` | Free searches over every conversation or the main calendar. `conversation.new_message` and `calendar.events_changed` follow what is named. |
| `list_task_lists` | It says which lists there are, not what is in one. |
| `docs`, `sheets`, `slides` | `file.changed` follows any of these files. |
| `people` | It has no tool that says what changed. |

## Retention

`retention`: `purge_on_disconnect: true`, `derived_max_days: 30`,
`terms_url: https://workspace.google.com/terms/ai-tools/`, the Addendum's data rules.

- **Enforced by the hub today:** on disconnect, profile removal or a lowered level, the hub drops the sign-in,
  every session with the servers, the tools they listed, calls under way and any confirmation still waiting
  in Inbox. The Deliverable Layer's Google provider purges cached snapshots, revisions and derived assets on
  disconnect or revocation and holds derived assets to 30 days.
- **Not enforced yet:** removing what an agent already read from transcripts, Memory, the wiki or the board,
  and a time limit on derived notes. Until that is enforced, the second
  `agent_hints.safety_notes` entry tells every agent to copy nothing it read here into the wiki, the board,
  Memory or a rule, to keep derived notes 30 days at most and to keep nothing once the profile is disconnected.
- **What the member reads.** The "What Pill keeps" tip says only what is enforced today (the sign-in, sessions
  and cached Deliverable copies let go on disconnect) and what agents are told; it never claims a
  workspace-wide purge.

## Agent tool names

A bundle server is named `google-workspace_<id>` for the default profile, and
`google-workspace_<profile>_<id>` where a thread may use more than one profile. Tool names a harness builds,
at the longest tool of each server (2026-12-18):

| id | Longest tool | Claude Code, Codex (`mcp__s__t`) | Gemini CLI (`mcp_s_t`) | OpenCode (`s_t`) | Profile name that still fits 64 |
|---|---|---|---|---|---|
| `gmail` | `apply_sensitive_message_label` (29) | 58 | 56 | 52 | 5 characters |
| `drive` | `get_shared_drive_metadata` (25) | 54 | 52 | 48 | 9 |
| `docs` | `update_doc` (10) | 38 | 36 | 32 | 25 |
| `sheets` | `copy_sheet_to_another_spreadsheet` (33) | 63 | 61 | 57 | none |
| `slides` | `read_slide_page_thumbnail` (25) | 55 | 53 | 49 | 8 |
| `calendar` | `respond_to_event` (16) | 48 | 46 | 42 | 15 |
| `chat` | `update_notification_settings` (28) | 56 | 54 | 50 | 7 |
| `tasks` | `create_task_list` (16) | 45 | 43 | 39 | 18 |
| `people` | `search_directory_people` (23) | 53 | 51 | 47 | 10 |

The default profile fits every harness's 64-character budget. A second profile on one thread can overflow it
(`mcp__google-workspace_personal_gmail__apply_sensitive_message_label` is 67). The hub's naming is the place to
fix that (in `pill/crates/hub/src/mcp_proxy.rs`), not this manifest. The integration is not announced until
that fix is in.

## Safety notes (what agents are told)

1. Closed-source hosted servers: whatever is sent leaves the workspace for Google.
2. The Addendum's data rules: task-scoped use, nothing copied into the wiki, board, Memory or rules, derived
   notes 30 days at most, nothing after disconnect.
3. Google asks the member before sends, shares, Chat membership changes and deletions, and Pill brings that ask to
   Inbox; it may not ask (a saved approval skips it for 90 days; a work account's admin decides) and never asks
   before trash or spam moves, so say exactly what will be sent, shared or deleted, and to whom, and confirm with
   the member first.
4. Never create Gmail filters or forwarding (the access is never asked for).
5. Read-only profiles hold read-only scopes alone and list read tools only: never try to write there.

## Connected-route redirect (2026-12-27)

Left pinned to loopback: the setup guide makes a Desktop client, which has no redirect address to register and takes loopback alone.
