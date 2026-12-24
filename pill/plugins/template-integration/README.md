# Integration template

A starting point for a `kind: "integration"` plugin: a command-line tool
signed in with a pasted API key, with one polled trigger. The guide is
[docs/plugins/integration.md](../../docs/plugins/integration.md), and the
schema is
[docs/plugins/pill-plugin.schema.json](../../docs/plugins/pill-plugin.schema.json).

## Use it

1. Copy this folder and rename it after the tool.
2. In `pill-plugin.json`, set `id` (reverse-DNS, your own domain), `name`,
   `publisher`, `summary`, `setup_url` and `setup_note`.
3. Pick the `category`, `subcategory` and `tier`, and fill in `license`,
   `upstream_repo` and `binary_name` from the upstream project.
4. Pin `install.version` to one exact version (`1.4.2`, never `latest` or a
   range). For each platform, put the release file's `https://` address in
   `install.download_urls` and its real SHA-256 in `install.sha256`
   (`shasum -a 256 <file>`). **The template's sums are all zeros:
   placeholders that match no real file.** Keep only the platforms you have
   both for. `asset_pattern` is the program's path inside the archive.
   For a package manager instead, see the strategies in the guide.
5. In `runtime.env_overrides`, add every telemetry and update-check opt-out
   the upstream documents. Put its self-update and webhook-listener
   commands in `blocked_subcommands`.
6. Change `auth` to the tool's sign-in flow, and `triggers` to the events
   it can poll or stream. Triggers are outbound only: never a webhook.
7. Write `agent_hints`: one `summary_line` of at most 120 characters, a few
   tags and examples, and a safety note for anything destructive.
8. Replace `icon.svg` with the tool's mark: monochrome, drawn in
   `currentColor`, with no scripts, links or embedded images.

## A cloud, VPS or hypervisor tool

If the tool makes servers (a public cloud, a VPS host, Proxmox or another
hypervisor), add `agent_hints.agent_managed_node`. It tells agents how to
spin up a server for one workload, attach it to pill as an Agent-Managed
Sandbox Node with `agent_node_attach`, hand it to a dedicated session, and
destroy it so nothing bills silently. It grants nothing: the owner is asked
before any server is attached.

- `supported: true`, and `transports`: `ssh_tunnel` (the hub dials the
  server's public address over SSH with the project's key, opens a reverse
  tunnel and runs `pill-node join` through it; the default for a public
  VPS) and `outbound_join` (the server dials the hub with a single-use
  token; for a LAN, homelab or tailnet host, which `ssh_tunnel` never
  dials). Left out, both.
- `cloud_init_flag`: the tool's flag that takes cloud-init user data as its
  text (`--user-data '<cloud-init text>'`), if it has one. A run passes
  words alone (no file, no stdin), so never a flag that reads a file; a
  tool with none leaves it out; its hint then lists `ssh_tunnel` alone
  unless it runs the attach answer's install and join in the guest another
  way (a guest agent, as Proxmox does; a post-install script, as Hostinger
  does), which a LAN, homelab or tailnet host needs, since `ssh_tunnel`
  never dials one.
- `provisioning_steps`: 1 to 16 one-line steps, in order, written as the
  tool takes them with `<...>` placeholders: pick a size, image and region;
  read the project's `hub_ssh_public_key` from `agent_node_list` and
  register it once per project (reused by fingerprint); create the server
  with that key, cloud-init, a `pill-managed` tag and a firewall; wait for
  SSH; `agent_node_attach` with the integration's catalog id (a plugin of
  your own: its `id`) and no key or key path; then a dedicated session that
  targets `node:<managed_node_id>`.
- `ssh_key_setup`, `firewall_guidance`, `session_guidance` and
  `teardown_command`: one line each. SSH from the hub only, the project's
  one key (never a new one, and never deleted at teardown, since its other
  servers use it), and the exact command that deletes the server and what
  it made.

The guide's section
[Agent-Managed Sandbox Nodes](../../docs/plugins/integration.md#agent-managed-sandbox-nodes-on-cloud--infrastructure-integrations)
has the schema, the two transports, the Ask-first rule, a security and cost
checklist and a whole worked manifest. The built-ins `hetzner-cloud`,
`digitalocean`, `vultr`, `linode`, `hostinger`, `proxmox`, `aws`, `azure`
and `alibaba-cloud` under
[plugins/integrations](../integrations) are working references.

## Check it

Validate the manifest against the schema with any Draft 2020-12 validator:

```
check-jsonschema --schemafile docs/plugins/pill-plugin.schema.json my-integration/pill-plugin.json
```

In the pill repository, `cargo test -p pill-plugin --test schema_validation`
validates every package under `plugins/`, this template included.
