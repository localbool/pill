# pill.link end-to-end benchmarks

Two benchmarks of Pill used through [pill.link](https://pill.link), on the code as it is built. No model and no key is
needed, and everything stays on this machine.

- `e2e-bench.mjs`: the real `pill-hub`, a real relay and the app's own client (`client/sync`: its tunnel, its pacer,
  its file transfers).
- `app-boot-bench.mjs`: `https://app.pill.link` starting in Chrome for a device already paired through pill.link.

The relay alone is measured by `bench/` in [`pill-tech/pill-link`](https://github.com/pill-tech/pill-link).

```bash
pill/bench/pill-link/run.sh                   # build everything (half an hour), then both, in full (an hour and a quarter)
pill/bench/pill-link/run.sh e2e --relays=cf --rtts=80 --only=interactive
pill/bench/pill-link/run.sh boot --rtts=80 --loads=10
node pill/bench/pill-link/e2e-bench.mjs --compare <before>.json,<before-again>.json <after>.json,<after-again>.json
```

It needs Linux with Rust, Node 24, npm and `openssl`. `PILL_LINK_DIR` names the pill-link checkout whose `cf/` is the
relay, else `PILL_LINK_REF` is cloned. A run writes `results/<date>-<which>-<commit>.json` (`bench@1`) and the same as
Markdown, or `<name>-<which>` with `--run-id=<name>`; `<which>` is `e2e` or `app-boot`.

A full run goes over everything in several rounds. Each percentile is the middle one of the rounds' own, so a moment when
the machine was busy with something else moves one round and not the result. The ranges are the lowest and highest
round, and `--compare` calls a change real only when the two runs' ranges do not overlap. With one round on a side, as in
a `--quick` run, it calls none real. It names what only one side measured, and says so when the two had a different
`--html-delay-ms`.

Two boxes of the same kind can differ by far more than the rounds on one do. The baseline's two runs are the same code
on two boxes that say the same of themselves, and one was slower throughout: 1.6 times at starting the app and about
twice at connecting at 0 ms, where all of it is processor time, 1.15 and 1.1 times at 80 ms, less at 250. Compared one
run to one run, most of that passes for a real change. So:

- **Against the baseline**: give `--compare` both of its runs, and two of the new code from two boxes, with a comma
  between them. A change is then real only when it is outside every round of both. Two boxes are not every box: trust
  what is far outside, or what is a count (`*_bytes`, `*_requests`, `wire.*` ratios), which no box changes.
- **For anything smaller**: run the old code and the new on one box, one after the other in the same job, twice with the
  order turned round. The commit that added this folder is the old code with nothing but the benchmark added.

Two pill-links are in a run. `PILL_LINK_REF` is the Cloudflare relay's alone, and stays at the baseline's unless it is
set: name the new one when that relay is what changed. The self-hosted relay and the hub's own end of either relay are
built from `vendor/pill-link`, which a report names apart: the last upstream commit its README says it took, and a hash
of its crates. The baseline's reports, from before that was added, name `e4f3b34` alone; their copy is
`1f0e273/7df994767e87`.

RTT is device to hub and back, half on each leg, as `lib/proxy.mjs` adds it. At 0 there is no proxy. `cf` is the
Cloudflare relay in workerd, `rust` the self-hosted one (`vendor/pill-link`), and `direct` the hub's own feed with no
relay, no tunnel and no bridge.

## e2e-bench

| Metric | What it is |
| --- | --- |
| `connect.*` | A new device with an empty copy, step by step: `ws_open` (dial to 101, with two round trips of the device's leg for TCP and TLS), `plk2_handshake`, `hello_to_welcome`, `catch_up` (the workspace: 400 tasks and 40 wiki pages), and `total` |
| `reconnect.*` | The same for a device whose line dropped and which holds its copy |
| `read.*`, `command.*` | A small read (`places.list`) and a small command (`item.set_scope`), one every 20 ms whether or not the last was answered: with the line idle, and with a 10 MiB file going down or up the same line without a pause |
| `bulk.*` | 10 MiB as the app moves a file, one unmeasured first. `hub_cpu_ms_per_mib` is the hub process's own CPU |
| `wire.up.*` | A command with that much Markdown in it: the bytes that left the device over its JSON's own (never what `encode` makes of it), and the CPU `encode` takes, deflating included |
| `wire.down.catch_up.*` | A new device's first catch-up: its bytes on the line over its plain JSON, and the CPU all of it takes to read |
| `streams.open.*` | What each of 50 devices adds to the hub's memory while quiet, and the CPU its opening and catch-up take |
| `streams.reading.*` | The hub's memory at its highest while all 50 read a 1 MiB file at once |
| `streams.closed.*` | What the hub still holds once they are gone and it is quiet again |

`direct` beside a relay is what the tunnel and the hub's bridge cost. Memory is the process's resident set: the allocator
keeps some of what was freed.

## app-boot-bench

`client/app/dist` is served as Cloudflare Pages serves it (`lib/static-host.mjs`): HTTP/2 over real TLS, under its own
`_headers`, packed with Brotli. The page is `https://app.pill.link` and its relay `https://pill.link`, both on
loopback, and Chrome can reach nothing else. `cold` is an empty browser that holds only the pairing, `repeat` the same
browser's next visit. Times are from asking for the page.

| Metric | What it is |
| --- | --- |
| `dom_content_loaded`, `first_paint` | As the browser says them |
| `blocking_script` | How long `boot-guard.js` takes to come. 0 when no such request is made |
| `ws_dial`, `ws_open` | When the first WebSocket is dialled, and when the relay takes it |
| `sync_ready` | When the app first says its copy is caught up |
| `html_bytes`, `boot_bytes`, `boot_requests` | The page, and everything fetched by `sync_ready`, as it crossed the wire |
| `reused_requests` | What was asked for by `sync_ready` and came from the browser's own copy, nothing crossing the wire. A repeat visit with none fails the run |

## What is not measured

- **Cloudflare's network**: where a Durable Object is placed, how it is woken there, and how long Pages takes to answer
  (`--html-delay-ms` adds a wait for the page).
- **A real link**: no loss, no TCP slow start, no bottleneck. A phone's CPU. The proxy takes up to 64 MiB before it pushes
  back, so what a sender puts first on a slow link would hardly show.
- **`preconnect`**: the pinned headless shell opens no early connection for it, where full Chrome of the same version
  does. What such a hint saves is not in the app's start here.
- **Limits per address and per minute**, which one machine would meet at once.
