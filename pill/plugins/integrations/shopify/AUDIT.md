# Shopify: audit

| | |
|---|---|
| Upstream | https://github.com/Shopify/cli (`shopify`, TypeScript, oclif) |
| License | `MIT` |
| Install | `npm`: `@shopify/cli@5.2.4` (`latest` dist-tag at audit; engines `node >=22.12.0`), install scripts off |
| npm integrity | `sha512-6akG9LCVoexhI3zPZwetrAOESHeCD8iY+NL59/hY+ibJ9XfRaoZ3fL1wIY7YT8TCEjMrrxZlXhCozAc0bt/yLw==` (shasum `3a186417eb715d9c787b0d9e754edf62a5386e89`) |
| Provenance | SLSA v1 provenance attestation on the registry; `npm audit signatures`: 49 packages with verified registry signatures, 4 with verified attestations |
| Advisories | OSV (`npm`, `@shopify/cli@5.2.4`): none. `npm audit`: 0 of any severity (48 prod dependencies) |
| Dependencies | `@ast-grep/napi` 0.43.0, `clipboardy` 4.0.0, `esbuild` 0.28.1, `global-agent` 3.0.0 (exact pins in its `package.json`); the rest is bundled into `dist/` |
| Sign-in | the CLI's own `store auth` as `login_args` (browser OAuth with a loopback callback; see Sign-in) |
| Runs on | Linux nodes only (see Auto-upgrade) |
| Audited | 2026-12-15, installed in clean cloud sandboxes with `npm install --ignore-scripts --no-audit --no-fund --save-exact`, and `dist/` and `oclif.manifest.json` read directly |

## Auto-upgrade (`no_auto_update`)

5.2.4 upgrades itself after commands unless a stored switch says not to:

- `dist/chunk-YL45OEQV.js`: `function se(){return tu??=new ur({projectName:\`shopify-cli-kit…\`}),tu}` and
  `function I$(t=se()){return t.get("autoUpgradeEnabled")??!0}`: **on by default**.
- The postrun hook (`dist/chunk-MLKNX5TN.js`) runs `versionToAutoUpgrade()` at most once a day
  (`runAtMinimumInterval("auto-upgrade",{days:1})`), and skips any command whose id contains `upgrade`
  (`!s.includes("upgrade")`). `dist/chunk-VIAJUX6U.js` `Xe()` skips only when the switch is off, under
  `CI`, or on a pre-release; `SHOPIFY_CLI_FORCE_AUTO_UPGRADE` can only force it on.
- That once-a-day stamp lives in the kit config's `cache`, which the `overwrite: true` seed resets
  before every run, so in pill the check runs on every call. It stops at once: the seeded switch is off
  (`Auto-upgrade: Skipping because auto-upgrade is not enabled.`).
- An upgrade from a "global" install runs `npm install -g @shopify/cli@<newer 5.x>`. `currentProcessIsGlobal`
  (`dist/chunk-6WVS2CB7.js` `Jr()`) calls a run global when no project folder is found from
  `--path`, `INIT_CWD` or the working folder. Every run, local or proxied, executes in an empty run folder
  of its own, which holds no `package.json`, so the upgrade would land in the
  node's own global npm prefix, outside pill's install.

Where the switch lives: `conf` (`dist/chunk-YL45OEQV.js`) sets
`r.cwd=fr(r.projectName,{suffix:"nodejs"}).config`, with `fr` the bundled `env-paths`
(`dist/chunk-R4E2E4NN.js`):

- Linux: `config: join(XDG_CONFIG_HOME || ~/.config, name)`. With pill's `xdg_env` isolation that is
  `<profile>/config/shopify-cli-kit-nodejs/config.json`, so `profiles.seed_files` writes
  `{"autoUpgradeEnabled":false}` there before every run (`overwrite: true`). Verified by running the
  CLI with that file: `config autoupgrade status --json` prints `{"enabled": false}` and
  `version --verbose` logs `Auto-upgrade: Skipping because auto-upgrade is not enabled.` Without it,
  `enabled: true`.
- macOS: `p=o=>{let t=e.join(n,"Library");return{…config:e.join(t,"Preferences",o)…}}` with
  `n=os.homedir()`, chosen by `c.platform==="darwin"?p(o):…`. `XDG_CONFIG_HOME` is ignored, no option
  or variable moves it, and `HOME` is never a manifest's to set. No seed can reach
  `~/Library/Preferences/shopify-cli-kit-nodejs/config.json`, which is also the person's own Shopify
  CLI config. The one variable that turns auto-upgrade off, `CI`, also refuses sign-in (Sign-in).
  So `os_support` is `["linux"]`. Threads on macOS reach a
  Linux-hosted profile through the hub by default, like every connected integration (the owner can turn
  that off with the "Other machines and sandboxes" switch in Settings). Revisit if upstream adds a config-dir override on darwin.

`overwrite: true` is safe: `shopify-cli-kit-nodejs/config.json` holds only `autoUpgradeEnabled`, the
account `sessionStore`/`currentSessionId` (for `auth login`, which agents cannot run) and a `cache` of
rate-limit and notification stamps (reset each run; see above and Telemetry). Store sign-ins live in another file, never seeded:
`dist/chunk-Z4QB6PQS.js` `j(){return ke??=new b({projectName:qe})}`, `qe="shopify-cli-store"`, keyed
`7e9cb568cfd431c538f36d1ad3f2b4f6::<store>`; calling the CLI's own persist function under
`XDG_CONFIG_HOME` wrote `config/shopify-cli-store-nodejs/config.json` and nothing else.

`upgrade` and each spelling found of `config autoupgrade on` (spaced, colon, and the spaced-then-colon
`config autoupgrade:on`) are blocked at every grant, and `--output-file` is blocked, so no call turns
the switch back on or overwrites the seed mid-run. A run that did would still be reset by the next seed.

## Sign-in

`store auth` is a PKCE browser OAuth with a loopback callback, not a device code (`dist/index.js`):

- `var Ln=13387,At="/auth/callback"`; the redirect URI is `http://127.0.0.1:13387/auth/callback`.
- `https://<store>/admin/oauth/authorize?client_id=…&scope=…&code_challenge_method=S256`, then
  `POST https://<store>/admin/oauth/access_token`.
- `Wn()` listens on `127.0.0.1:13387` only, for at most 300 s, during the owner's setup step;
  `Ot()` refuses under `--no-input` ("Store authentication requires browser interaction…").

So sign-in completes only from a browser that reaches the node's `127.0.0.1:13387`: a desktop Linux
node, or an SSH port-forward to it (`ssh -L 13387:127.0.0.1:13387 <node>`). `setup_note` says so.
The listener is loopback-only and exists only while the owner's `login_args` run; agents are
blocked from each spelling found of `store auth`, `auth` and `hydrogen login`.
pill has no flow for a CLI's loopback browser sign-in, and `oauth_pkce` would need pill's own Shopify
app, so the manifest says `device_code` with `login_args` (the flow that runs the tool's own sign-in
command). `SHOPIFY_CLI_DEVICE_AUTH=1` only affects the account `auth login` device flow; it is kept so
that path prints a code instead of launching a browser.

The account device flow refuses non-interactive runs: `dist/chunk-RAW67RRA.js`
`if(…_N()||fD())throw new $e("Authorization is required to continue, but the current environment does not support interactive prompts.")`,
where `_N` is `--no-input`/`SHOPIFY_FLAG_NO_INPUT` (`dist/chunk-4QIKIDGZ.js`) and `fD` is
`function oM(){return qI(process.env.CI)}` (`dist/chunk-TGW63IWP.js`). This is why `CI` is never set.

The store is a plain field, not a secret: `SHOPIFY_FLAG_STORE` (every `store` command's `--store`/`-s`
reads it), checked against `^[a-z0-9][a-z0-9-]*\.myshopify\.com$`. Each profile is one store;
another store is another profile (`multi_profile: true`: both conf files follow each profile's XDG folders).

### Setup check

`test_args` is `store info --json --no-input`. Without `--no-input`, a store that has no sign-in yet
falls back to the account device sign-in (`SHOPIFY_CLI_DEVICE_AUTH=1`): it prints a verification code
and waits for it to be approved, so with no terminal attached the check hung until the node's own
timeout. With `--no-input` it exits 1 in about 1.5 s with `Authorization is required to continue, but
the current environment does not support interactive prompts.` (checked live with 5.2.4 on Linux).
`--no-input` only turns prompts and browser sign-in off, so a store signed in with `store auth`
reads as before. It is a flag on the check alone: `SHOPIFY_FLAG_NO_INPUT` in `env_overrides` would
also reach `login_args`, which need the browser.

## Read-only, enforced

`capability_tiers` is `["read_only"]` alone. Each layer below holds on its own. pill does not yet cap
a grant at the manifest's `capability_tiers` (a grant may still carry `standard`; tracked as a
follow-up), so the layers that hold at every grant matter most:

1. **Shopify's OAuth scopes.** `login_args` asks for `read_orders,read_products,read_customers,read_inventory`
   only; the store's Admin API refuses any write under that token.
2. **The CLI.** `store execute` refuses a mutation unless `--allow-mutations` is passed
   (`dist/index.js` `tc()`: "Mutations are disabled by default for shopify store execute.").
3. **pill, at every grant.** `--allow-mutations` is a blocked flag (it has no short form), and the
   blocklist (Commands) refuses scaffolds, dev servers, plugins, sign-in, upgrades and store changes
   whatever the grant.
4. **pill, at a read-only grant.** `tier_subcommands.read_only` binds read-only grants only: they run
   only `["store","info"]` and `["store","execute"]`.

`--store` and `-s` are blocked on every call, so a call never names another store: `-s` is `--store`
on `store *` and on the `app`/`theme` commands that take one, and `--shop` on `hydrogen deploy`, `link`
and `login`; its only other use, `plugins install --silent`, is blocked anyway. `--version` on
`store execute` is the Admin API version and stays. `--output-file` (no short form) is blocked: stdout
carries the result, and a local run could otherwise overwrite the seeded config mid-run.
`--query-file` and `--variable-file` read local files and send them to the store; only proxied calls
run inside the OS sandbox, which confines them to their own folders.

## Commands (oclif, 138 in `oclif.manifest.json`)

oclif reads `store auth` (spaced, `topicSeparator: " "`), `store:auth` (colon) and, through
`normalizeArgv` (`dist/chunk-C5DKLOW4.js`), a spaced first word followed by a colon id (`config
autoupgrade:on` runs `config:autoupgrade:on`; `a:b c` only shows help). Aliases found:
`plugins:install` → `plugins:add`, `plugins:uninstall` → `plugins:unlink`, `plugins:remove`, and the
hidden `kitchen-sink all`. Blocked at every grant, in each of those spellings found:

- Self-update and config: `upgrade`, `config autoupgrade on`, `config autocorrect on` (autocorrect
  would run a corrected, possibly blocked, command), `hydrogen upgrade` (runs an npm install).
- Project scaffolds: `hydrogen init` (`--template` takes any git URL, `--install-deps` installs it and
  runs its scripts, `--mock-shop` needs no sign-in), `app init` (`--template <repo>`), `theme init`
  (`--clone-url <url>`). A script run that way could read the profile's store token.
- Plugin code: `plugins` and every `plugins:*` (`install`/`add`, `link`, `update`, `reset`,
  `uninstall`/`unlink`/`remove`, `inspect`).
- Listeners, tunnels, local servers and browsers: `app dev` (tunnel), `app graphiql`,
  `app webhook trigger`, `theme dev`, `theme console`, `theme language-server`, `store graphiql`,
  `store open`, `hydrogen dev`, `hydrogen preview`, `hydrogen debug cpu`.
- Sign-in: `auth`, `auth:login`, `auth:logout`, `store auth` (and `store auth list`), `store stripe-auth`,
  `hydrogen login`, `hydrogen logout`.
- Store changes: `store create` (`dev`, `preview`), `store delete`.
- `send-analytics`.

The spaced-then-colon spellings blocked: `config autoupgrade:on`, `config autocorrect:on`,
`app webhook:trigger`, `hydrogen debug:cpu`, `store auth:list`, `store create:dev`,
`store create:preview`. On top, a read-only grant runs only `store info` and `store execute`.

## Network

`*.myshopify.com` (the store's Admin API and OAuth), `accounts.shopify.com`, `*.shopify.com`.
`permissions.network` is declarative today: hub, node and the Landlock sandbox do not yet filter
egress, so leaving a host out does not block it. Every `shopifysvc.com` host in `dist/` is telemetry
or outside `store` commands, so none is listed, and a future egress filter denies them:

- `error-analytics-production.shopifysvc.com`, `error-analytics-sessions-production.shopifysvc.com`: Bugsnag error reports (still sent; see Telemetry).
- `monorail-edge.shopifysvc.com/v1/produce`: usage analytics (`SHOPIFY_CLI_NO_ANALYTICS=1`; pill's `DO_NOT_TRACK=1` also turns it off).
- `otlp-http-production-cli.shopifysvc.com`: metrics.
- `destinations.shopifysvc.com`: Business Platform organization and app APIs (`app`, `organization`), not `store`.

## No trigger

An earlier draft polled `orders.created` with the cursor inside a search string
(`query: "created_at:>'{cursor}'"`). It is dropped:

- `store execute --json` prints one `{data, extensions}` envelope (`StoreExecuteResult`), not a JSON
  array or one event per line, so a poll cannot read events from it.
- `--variables`/`-v` keeps the GraphQL document fixed, but the cursor would still sit inside a JSON
  string and Shopify's search syntax; pill's cursor check refuses only a leading `-`, line breaks and NUL.

A routine can still call `store execute` on a schedule and filter what comes back.

## Telemetry

`SHOPIFY_CLI_NO_ANALYTICS=1` (read with `OPT_OUT_INSTRUMENTATION` and `DO_NOT_TRACK` by the
analytics gate) stops Monorail usage analytics and OTLP metrics. pill's baseline sets `DO_NOT_TRACK=1`.

Crash reports are not covered: `sendErrorToBugsnag` (`Jm` in `dist/chunk-RAW67RRA.js`) skips only in
Shopify's local service environment, in debug mode, or for expected (abort) errors. No variable turns
it off, so an unexpected error is reported to `error-analytics*.shopifysvc.com` with a sanitized
message and stack, the user id and command metadata. Its rate-limit stamp lives in the kit `cache`,
which the seed resets every run. Accepted as a documented residual risk for the
Linux read-only release.

## Residual risks

- Unexpected errors reach Bugsnag (`error-analytics*.shopifysvc.com`): no switch, and
  `permissions.network` is not enforced yet (Telemetry, Network).
- `runtime.capability_tiers` is not yet enforced on grants; the
  blocklist and blocked flags are what hold at a `standard` grant.
- `prerun` checks the npm registry for newer versions and may print a notice; it installs nothing.
- npm resolves the 4 runtime dependencies by the exact versions in the package's `package.json`; the
  registry's integrity check covers each.

## Re-audit

On a new version: re-read `autoUpgradeEnabled`, the postrun `upgrade` skip and once-a-day stamp,
`currentProcessIsGlobal` and the `env-paths` darwin branch (a config-dir override there would let
macOS back in); re-check `normalizeArgv` for new spellings; diff `oclif.manifest.json` for new
commands, aliases, scaffolds (`--template`, `--clone-url`), dev servers, tunnels or sign-in commands,
and for new users of `-s` or file-writing flags; grep `dist/` for new `SHOPIFY_CLI_*`
switches and hosts; check `store execute` still refuses mutations without `--allow-mutations`; confirm
store sessions still live in `shopify-cli-store`.

## Calls from elsewhere (re-audit, 2026-12-16)

Verdict: **KEEP** (@shopify/cli 5.2.4, npm tarball `dist/` and `oclif.manifest.json` read).

KEEP reason: `app build`/`deploy`, `theme` and `hydrogen build`/`deploy` load project JS configs in node. Only the hub's read-only allowlist keeps them out; the node does not.

1. **Egress.** `*.myshopify.com`, `accounts.shopify.com` and `*.shopify.com`.
   - `*.myshopify.com` includes any attacker's own store. The token is a per-store session, though, and the store is fixed by `SHOPIFY_FLAG_STORE`, with `--store`/`-s` blocked and no flag aliases on `store execute`/`store info` (`oclif.manifest.json`).
   - A missing session errors instead of starting a login (`dist/index.js`: "No stored app authentication found for …").
   - So the wildcard does not by itself leak the token, but it is broader than the one store host.
2. **Token printing.** `--verbose` request logging drops any header whose name contains `token`, `authorization`, `subject_token`, `cookie` or `signature` (`dist/chunk-RAW67RRA.js`: `c1e`, `Bo()`). That covers `X-Shopify-Access-Token`. `store info` and `store execute` print store data only.
3. **Escapes.**
   - `capability_tiers` is `["read_only"]`, and `tier_allows_offered` (in `crates/proto/src/integrations_exec.rs`) now clamps any grant to it. The hub therefore admits only `store info` and `store execute`.
   - That allowlist is checked on the hub only. `crates/node/src/integrations.rs` enforces `blocked_subcommands`/`blocked_flags` and nothing more.
   - On the node, `app build`, `app deploy`, `app function run`, `theme push` and `hydrogen build`/`deploy` stay unblocked. Hydrogen loads `vite.config.*`, and app extensions run their build commands. Shopify is treated as an inherently local build tool.
4. **Smoke argv** (for completeness). `["store","info","--json"]` with a dummy store session should fail with Shopify's 401 from `<store>.myshopify.com`.
5. **New blocks.** None.

## Reachable from elsewhere by default (2026-12-20)

The verdicts above were written when an integration was reached from other machines only once the owner turned that on. That is no longer so: every connected integration, Shopify included, is reachable from the owner's other machines and sandboxes by default, once a project has an access grant for it, and the owner turns it off for a connection with the "Other machines and sandboxes" switch in Settings. A call from elsewhere still runs on the machine that keeps the connection, in a scratch folder of its own, with network access only to the hosts `permissions.network` names and no programs but its own, its interpreter and its named helpers; its sign-in and saved secrets never leave that machine. The blocks below hold for every caller, the owner's own agents included.

- **No manifest change.** `app` and `hydrogen` `build` and `deploy` load the project's JavaScript configs in `node`. That is everyday use and stays open; from elsewhere a call starts in an empty scratch folder and may run only Shopify's own programs.
- **Still open (trade-off).** What a call may change is bounded by the signed-in account and the grant's level. Give the profile's credential the narrowest scope the granted projects need, or turn the switch off.
