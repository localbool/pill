# Tailscale: audit

| | |
|---|---|
| Upstream | https://github.com/tailscale/tailscale (`tailscale`, Go) |
| License | `BSD-3-Clause` |
| Install | `system_binary`: the node's own `tailscale`, never installed by pill |
| Upstream release at audit | v1.106.5 (2026-12-11) |
| Runs | `local_host_only`, `requires_socket_gate: true`; reachable from other machines and sandboxes by default, running on this node |
| Sign-in | `none` (see Deviations) |
| Audited | 2026-12-13 |

## Why `system_binary` with no pinned version

The `tailscale` CLI talks to the node's `tailscaled` over its local socket
and must match that daemon's version. On macOS it ships inside the
Tailscale app; on Linux it comes with the daemon's package. A separately
pinned CLI would drift from the daemon. So pill installs nothing and
checksums nothing: it uses the binary the member installed with the
daemon.

Because the manifest names no version, the daily audit cannot compare it
with an advisory: it only reports the newest upstream release
(`upstream_repo`) for reference. Whether a node runs a vulnerable build is
for node health to check at runtime (`tailscale version` against the
latest release); that check belongs to the integration host, not this
manifest. Auditing the Go standard library compiled into any pinned binary
(`go version -m`, `govulncheck -mode=binary`) is a future audit step for
every Go tool in the catalog.

## Read-only posture

The integration is read-only. Allowed, as verified against v1.106.5's
command list: `status`, `ping`, `whois`, `netcheck`, `ip`, `dns status`,
`metrics`, `version` and `exit-node list`.

Blocked (`blocked_subcommands`, one word each, so every subcommand and
flag under them is covered):

| Blocked | Why |
|---|---|
| `up`, `set`, `configure` | `up --login-server/--auth-key/--force-reauth` re-homes the node; `set --webclient` exposes a management UI on port 5252, `set --ssh` enables Tailscale SSH, `set --auto-update` turns on self-update, `--advertise-exit-node/--advertise-routes` route others' traffic. |
| `down` | Cuts the node, and everything reaching it over the tailnet, off. |
| `login`, `logout`, `switch` | Change which account or tailnet the node belongs to (the switch guard). |
| `lock` | Tailnet Lock signing, disabling and key changes. |
| `serve`, `funnel`, `web`, `service` | Inbound listeners; `funnel` is a public tunnel. |
| `cert` | Fetches TLS certificates and keys for the node's names. |
| `ssh`, `nc` | Open connections out from the node to peers. |
| `file`, `drive` | Send and receive files; share folders with the tailnet. |
| `id-token` | Mints OIDC identity tokens for the node. |
| `debug` | Developer subcommands, several of which change daemon state. |
| `update` | Self-update of the client. |

`capability_tiers` is `["read_only"]` only.

## Checks

- **Runs on its node.** `local_host_only`: every call runs on this node,
  against its own daemon. Like every connected integration, threads on other
  nodes and in sandboxes reach it through the hub by default; the owner turns
  that off with the "Other machines and sandboxes" switch in Settings.
  `requires_socket_gate: true` makes each project's access to the daemon
  socket its own grant.
- **No telemetry knobs.** The CLI has no telemetry or update-check
  variables of its own; pill's zero-telemetry baseline applies.
- **Network.** None from the CLI itself: it only talks to the local daemon.
- **Socket paths (`permissions.files`).** Linux `tailscaled`:
  `/var/run/tailscale/tailscaled.sock`. macOS with the open-source
  `tailscaled`: `/var/run/tailscaled.socket`. The macOS Tailscale app (App
  Store and standalone) does not use a file socket: its bundled CLI finds
  the app's local IPC endpoint itself, so there is no extra path to grant.
- **No triggers.** The manifest declares none.

## Known gaps and design notes

- **`auth.flow` is `none`, not `local_permission`.** `local_permission`
  requires one of the schema's OS permissions (`full_disk_access`,
  `automation`, `accessibility`, `contacts`, `calendars`), and the
  Tailscale CLI needs none of them. Naming one would make setup ask the
  member for a permission the tool does not use. What it does need, access
  to the local daemon's socket, is expressed by `requires_socket_gate`.
  If the schema adds a `daemon_socket` permission, switch to
  `local_permission` then.

## Re-audit

Compare the node's `tailscale version` with the release the daily audit
reports; update the daemon through Tailscale's own channel, never through
pill. The contract blocks commands; it cannot allow only some, so each new
Tailscale release needs its command list read again and any new command
that changes or exposes the node added to `blocked_subcommands`.
