# WHOOP: audit

| | |
|---|---|
| Upstream | https://github.com/shashankswe2020-ux/whoop-mcp (npm `whoop-ai-mcp`, TypeScript, LICENSE file present) |
| License | `MIT` |
| Install | `npm`: `whoop-ai-mcp@1.1.0` (latest at audit, 2026-10-25), install scripts off |
| npm integrity | `sha512-PTQwDlqfKlHnouC3KozN/zLGEdETk7UwPtYRDFDzUijPfwi3cztC0nn1i+OOOM7EPzQ57/VzLj/Xr2k5fE7hmg==` (shasum `d7d333122e50c9e8dfa225ef58678619b24252f8`), 2 registry signatures, no install scripts, 2 dependencies |
| Runs | `stdio_mcp`, read-only (WHOOP API v2, scopes `offline read:recovery read:cycles read:workout read:sleep read:profile read:body_measurement`) |
| Sign-in | `oauth_pkce`, run by the hub with the member's own WHOOP developer app (see Hub sign-in) |
| Audited | 2026-12-13, package unpacked in a sandbox and `dist/` read |

## Checks

- **Read-only against WHOOP.** The OAuth scopes requested are all `read:*`
  plus `offline` (refresh), so WHOOP itself refuses any write. The package
  also has an `annotate-workout` tool behind its own `write-safety` module;
  with read scopes it cannot change WHOOP data. `capability_tiers` is
  `read_only` only.
- **Telemetry.** Opt-in upstream (off unless `WHOOP_MCP_TELEMETRY=1`);
  `WHOOP_MCP_TELEMETRY=0` and pill's `DO_NOT_TRACK=1` (which the code
  checks) keep it off.
- **Transport.** `MCP_TRANSPORT` is never passed (it is not in the
  inherited safe list), so the server runs stdio only and never starts its
  HTTP transport.
- **Sign-in listener.** Never started. The hub signs in (see "Hub sign-in"
  below), and `WHOOP_REDIRECT_URI=none` makes the server's own browser sign-in
  fail before it opens a page or a port.
- **Blocked.** `setup` (it rewrites other assistants' config files).
- **Tokens.** Kept sealed by the hub. The server is handed the access token
  alone, in `.whoop-mcp/tokens.json` under the profile's own `HOME`.
- **Network.** `api.prod.whoop.com`.

## Deviations from the standard setup

- **`multi_profile: false`.** One WHOOP account per connection.
- **`isolate_home: true`.** The token folder is under `~` and cannot be moved.
  The owner allowed it for WHOOP on 2026-12-27, and for any built-in
  `stdio_mcp` server that needs neither the Keychain nor `~/Library` on
  2026-12-28; one that does not ask keeps the person's own `HOME` on macOS.
- **No Windows.** `doctor` never passes there (it takes no token file as
  private on `win32`), and the server finds its home from `USERPROFILE`.

## Triggers

Read on 2026-12-26 in the pinned package (its npm integrity as above), `dist/server.js`, `dist/tools` and `dist/api/types.d.ts`:

| Trigger | Tool | Known by |
|---|---|---|
| `recovery.scored` | `get_recovery_collection` `limit` (25 at most) | `cycle_id` and `score_state` |
| `sleep.scored` | `get_sleep_collection` `limit` | `id` and `score_state` |
| `workouts.new` | `get_workout_collection` `limit` | `id` |

- **Answer** (`structuredContent`): `{"records": [...], "next_token"}`, WHOOP's own fields. WHOOP's API description (https://api.prod.whoop.com/developer/doc/openapi.json) sorts all three newest first.
- **Scored later.** A record can be there as `PENDING_SCORE` first. A recovery or a sleep is told again once it is `SCORED`; a routine that wants only that filters on `score_state`.
- **A deleted record** leaves the page of 10, and the one that takes its place at the end may be passed on though it is old. Only where more leave than come in, and new ones come daily.
- **Failures** come back as `isError: true`, and all three tools as `readOnlyHint: true`. `annotate_workout` and `log_race_result`, which aren't, are never polled.
- **Health data.** An event carries the record whole, scores and heart rates among it, to the routine or thread that asked and to nobody else. Point one only at a project or a thread the member alone reads. Between polls the machine keeps the records' ids and states, no score.
- **Pace.** Every 15 minutes: a few new records a day.

## Re-audit

Diff `dist/auth`, `dist/telemetry` and `dist/transport` between versions;
confirm the scopes stay read-only.

## Hub sign-in (2026-12-27)

`whoop-ai-mcp@1.1.0` unpacked again (the npm integrity above) and `dist/auth/token-store.js`, `dist/auth/oauth.js`, `dist/cli/doctor.js` and `dist/index.js` read.

- **Flow.** `oauth_pkce`, run by the hub with the member's own app. Endpoints and scopes are WHOOP's own (https://developer.whoop.com/docs/developing/oauth).
- **Redirect.** The hub's own `https://` callback where its name is a public one, else `https://app.pill.link/oauth/callback`, else `http://localhost:3000/callback` (`fallback_redirect_uri`, the server's own default, so an app registered before still works). WHOOP documents `https://` addresses.
- **The file.** `~/.whoop-mcp/tokens.json`, with no variable to move it: `{"access_token", "refresh_token", "expires_at"}`, `expires_at` in epoch milliseconds, the first two never empty. `doctor` wants a real folder of mode `0700` and a real file of `0600`. The node writes it anew before each run, in one step, never through a link, and removes it when the sign-in goes.
- **Who renews.** The hub alone, 5 minutes ahead. WHOOP ends the old access and refresh tokens at each renewal, so a second party renewing would sign the first out. The file's `refresh_token` is the fixed word `renewed-by-pill`, which renews nothing. A renewed token ends the running server, and the next one reads the new file.
- **`scope_in_token_request`.** WHOOP's own refresh request names `offline`; the hub names every scope signed in with.
- **Client secret.** Kept by the hub. The server will not start without `WHOOP_CLIENT_SECRET`, which only its own sign-in and renewal use: it is given the word `none`.
- **A sign-in from before** was the server's own, never the hub's to renew: the member signs in once more. The client's secret it kept on the machine (`WHOOP_CLIENT_SECRET`, in the profile's `0600` secrets file) is taken out as the new sign-in is written there.
- **Left on a Mac.** The server used to run with the person's own `HOME` there, so its old `~/.whoop-mcp/tokens.json` stays in their home folder. Pill never touches that folder: once WHOOP is signed in again here, the file can be deleted by hand, unless they run the server themselves.

Not checked, for want of an account: a live sign-in and renewal.
