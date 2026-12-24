# Audit: Confluence (`dev.pill.confluence`)

Audited 2026-12-13.

## Upstream and provenance

| | |
|---|---|
| Program | confluence-cli, `confluence` (Node.js) |
| Repository | https://github.com/pchuri/confluence-cli |
| Pinned release | `2.31.5` (git tag `v2.31.5`, commit `74b2ff3c8f7cc8cd212f6c8a2549e32328c33d3b`). Published to npm 2026-12-10, `latest` at audit time. |
| License | `MIT` (`LICENSE`, `package.json`) |
| Install | `npm`, exactly `confluence-cli@2.31.5`, install scripts off. The package has none: its scripts are only `lint`, `test`, `start` and `lint:fix`. |
| npm integrity | `sha512-82aYQqXzvXEFNOr1Eiv3lXwzxQhjKI2qIQYxfBpJyS5KR704ulUyo5oEBqQT3sBPL7hqIXtEvV/WRrEhpaH/Xg==` (shasum `b384d74fba38593a0278f55ae13438eb4bfbc138`), checked by npm on install |
| Direct dependencies | `axios`, `chalk`, `commander`, `entities`, `form-data`, `html-to-text`, `htmlparser2`, `inquirer`, `js-yaml`, `markdown-it` |

## Runtime review

- **Telemetry.** Usage counts are kept locally only (`stats.json` in the config folder; `lib/analytics.js`). `CONFLUENCE_CLI_ANALYTICS=false` turns that off and is set in `env_overrides`. Nothing is sent anywhere.
- **Updates.** No self-update or update check.
- **TLS.** The CLI reads `CONFLUENCE_ALLOW_INSECURE_HTTP`, `CONFLUENCE_TLS_CA_CERT`, `CONFLUENCE_TLS_CLIENT_CERT` and `CONFLUENCE_TLS_CLIENT_KEY`. None is set, and none reaches the program from the node.
- **Network.** The member's Atlassian site (`*.atlassian.net`) and `api.atlassian.com`. Self-hosted Confluence Data Center adds its own host when a profile is set up.
- **Secrets.** Site, email and API token reach the program only as `CONFLUENCE_DOMAIN`, `CONFLUENCE_EMAIL` and `CONFLUENCE_API_TOKEN`; the CLI reads them ahead of any config file (`lib/config.js`). `--keychain` storage is never used.
- **Profiles.** `xdg_env` plus `CONFLUENCE_CONFIG_DIR`: each profile has its own config and stats folder. The CLI's own `profile` command is blocked, because Pill keeps the profiles.
- **Blocked subcommands.**
  - `init`: the interactive setup that writes a config with the token.
  - `install-skill`: writes agent skill files outside the profile.
  - `profile`: `add`, `use`, `remove`.
- **Read-only is enforced by the CLI's own switch** (`runtime.tier_runtime.read_only.env`: `CONFLUENCE_READ_ONLY=true`). At 2.31.5, `lib/config.js:978,1039,1136-1138` reads the variable ahead of any stored profile's `readOnly`, on both the environment and the stored-config paths. `bin/confluence.js:30-33,206` `withClient(..., { writable: true })` then calls `assertWritable` and refuses create, create-child, update, move, delete, edit and every other writing command. `api` refuses write methods on its own (`bin/commands/api.js:87-95`). The hub sets it on every agent call at read-only, and at the lowest level when the caller's level is unknown; never on the owner's own setup steps.
- **Known gap: file-path arguments reach the node's files.**
  - `attachment-upload <file>` uploads any file the node user can read, and `edit -o <file>` writes one.
  - `api --input <file>` sends a file as a request body. `api` does refuse URLs off the configured site (verified during the audit), so a file can only go to the member's own site.
  - `CONFLUENCE_CONFIG_DIR` keeps each profile's config apart, but it is not a sandbox.
  - Stance: a call from another machine or a sandbox is confined by the hosting node, which refuses any caller word naming a path outside the run's own folder (`escapes`). A run on the hosting machine itself is the member's own and names its own paths. Read-only refuses every write to Confluence, but `export --dest` and `attachments --download --dest` still write local files.
- **Destructive commands** are named in the agent notes: `delete`, `versions-purge`, `version-delete`, `attachment-delete`, `comment-delete` and `property-delete`, plus `update`, `edit`, `move` and `copy-tree`.

## Triggers: none in this version

A `pages.updated` poll was considered. `confluence --json search "<CQL>" --cql` prints one wrapped object (`{query, start, resultCount, results[]}`), and its results carry only `id`, `title`, `type` and `excerpt`, with no modified time to use as a cursor. That fails the trigger contract (a JSON array or one event per line, each carrying `cursor_field` and `dedupe_key`), so no trigger is declared. Noted for a later version: `confluence api` on `/wiki/rest/api/search` with `expand=content.version` returns `lastModified`. It becomes a valid poll once the trigger runner can read a results path (`results`, cursor `lastModified`, dedupe `content.id` + `content.version.number`).

## Sign-in sheet (2026-12-14)

`site` (host) and `email` moved from `auth.secrets` to `auth.fields` with the same names and variables (`CONFLUENCE_DOMAIN`, `CONFLUENCE_EMAIL`): they are not secret, and a second sign-in shows them again. `api_token` stays the one secret. `setup_steps` folded into the fields.
