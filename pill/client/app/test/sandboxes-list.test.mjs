// A provider's list of active sandboxes (settings/Sandboxes.tsx, on its page under `#/settings/places/sandboxes`) against a real hub and a stand-in plugin: a calm
// loading line while the hub is still reading the list, each sandbox by its own name when it runs for no thread, a
// size's capacity (`vcpu`, `mem_gb`) told apart from live use (`cpu`, `ram_gb`), nulls drawn as nothing (never 0 or
// NaN), an empty list said plainly, and a first read that fails said as an error with no loading line beside it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const J = JSON.stringify;

/** The workspace's sandbox providers, as the hub keeps them. */
const providers = (hub) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind: "workspace" }), "--data", hub]).toString()).result[0].row.sandbox_providers ?? [];

/** Opens a Settings address (`#/settings/<area>/<path>`, UNIFIED_SPEC 7.12) and waits for its page's name. */
async function openSettings(app, area, ...path) {
  await app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: ${J(area)}${path.length ? `, path: ${J(path)}` : ""} } })`);
  await app.until(`!!document.querySelector('.us-page #us-t')?.textContent`, 15_000);
}

const cmd = (hub, name, args) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
  } catch (e) {
    return JSON.parse(String(e.stdout || "{}") || "{}");
  }
};

// Run as `pill-sandbox-named`, its `list` waits for "$0.gate" (at most 25 s) and then gives four sandboxes: one with
// a name and a size, one with live use, one with neither, one with every number null. Run as `pill-sandbox-empty`, it
// has none; as `pill-sandbox-broken`, its `list` fails.
const PLUGIN = `#!/bin/sh
name=$(basename "$0")
say() { printf '%s\\n' "$1"; }
case "$name" in
  *-broken)
    case "$1" in
      describe) say '{"api":1,"name":"Broken Pool","secrets":[],"fields":{"active_count":true,"live_sandboxes":true,"resources":true}}' ;;
      count) say '{"active":2}' ;;
      list) say '{"error":{"code":"down","message":"the pool is down"}}'; exit 1 ;;
      *) say '{"error":{"code":"unsupported"}}'; exit 3 ;;
    esac
    exit ;;
  *-empty)
    case "$1" in
      describe) say '{"api":1,"name":"Empty Pool","secrets":[],"fields":{"active_count":true,"live_sandboxes":true,"resources":true}}' ;;
      count) say '{"active":0}' ;;
      list) say '{"sandboxes":[],"next":null}' ;;
      *) say '{"error":{"code":"unsupported"}}'; exit 3 ;;
    esac
    exit ;;
esac
case "$1" in
  describe) say '{"api":1,"name":"Named Pool","secrets":[],"fields":{"active_count":true,"live_sandboxes":true,"resources":true}}' ;;
  count) say '{"active":3}' ;;
  list)
    i=0
    while [ ! -e "$0.gate" ] && [ "$i" -lt 125 ]; do sleep 0.2; i=$((i + 1)); done
    say '{"sandboxes":[{"id":"sb-a","name":"nightly-build","vcpu":4,"mem_gb":8},{"id":"sb-b","cpu":42,"ram_gb":3.2,"mem_gb":8},{"id":"sb-c"},{"id":"sb-null","vcpu":null,"mem_gb":null,"cpu":null,"ram_gb":null}],"next":null}' ;;
  *) say '{"error":{"code":"unsupported"}}'; exit 3 ;;
esac
`;

test("Sandbox list: loading while the hub reads, names, capacity apart from live use, and an empty list", async (t) => {
  const app = await openApp({ signal: t.signal });
  const dir = mkdtempSync(join(tmpdir(), "pill-sbx-list-"));
  try {
    const plugin = join(dir, "pill-sandbox-named");
    writeFileSync(plugin, PLUGIN);
    chmodSync(plugin, 0o755);
    symlinkSync(plugin, join(dir, "pill-sandbox-empty"));
    symlinkSync(plugin, join(dir, "pill-sandbox-broken"));
    for (const [name, path] of [["Named Pool", plugin], ["Empty Pool", join(dir, "pill-sandbox-empty")], ["Broken Pool", join(dir, "pill-sandbox-broken")]]) {
      const out = cmd(app.hub, "sandbox_provider.add", { kind: "custom", name, plugin: path });
      assert.equal(out.ok, true, `${name} added: ${J(out)}`);
    }

    // Settings is a place (UNIFIED_SPEC 7.12, Cloud sandboxes): the page "Cloud sandboxes" lists the providers, and each
    // provider's own page (`#/settings/places/sandboxes/<provider>`) holds its "Active" table.
    await openSettings(app, "places", "sandboxes");
    // The three added here, after any provider the demo seeded (its boat.dev).
    const listed = `[...document.querySelectorAll('.us-page .us-rows[aria-label=Providers] .us-row-n')].map((n) => n.textContent.trim()).filter((n) => /^(Named|Empty|Broken) Pool$/.test(n))`;
    await app.until(`(${listed}).length === 3`, 20_000);
    assert.deepEqual(await app.run(listed), ["Named Pool", "Empty Pool", "Broken Pool"]);
    const ids = Object.fromEntries(providers(app.hub).map((p) => [p.name, p.id]));
    const active = `document.querySelector('.us-page section.us-sec[data-sec-name="Active"] .sbxl')`;

    // While the plugin has not answered, the list says it is loading: never "No sandboxes running", never an error.
    await openSettings(app, "places", "sandboxes", ids["Named Pool"]);
    await app.until(`document.querySelector('.us-page #us-t')?.textContent === 'Named Pool'`);
    await app.until(`${active}?.querySelector('p.us-none')?.textContent.trim() === 'Loading sandboxes'`, 10_000);
    // The list's states are the ledger's empty sentence now (7.12 States; DetailParts LEmpty), drawn with no live
    // region of its own: the old "the loading line is announced" (role=status) has no counterpart to assert.
    const pending = await app.run(`${active}.textContent`);
    assert.doesNotMatch(pending, /No sandboxes running|Couldn't load/, pending);
    assert.equal(await app.run(`!!${active}.querySelector('table')`), false);

    writeFileSync(`${plugin}.gate`, "");
    const table = `${active}.querySelector('table.us-table')`;
    await app.until(`${table}?.querySelectorAll('tbody tr').length === 4`, 30_000);
    assert.equal(await app.run(`[...${active}.querySelectorAll('p')].some((p) => p.textContent.trim() === 'Loading sandboxes')`), false, "the loading line goes once the list is in");
    assert.deepEqual(await app.run(`[...${table}.querySelectorAll('thead th')].map((t) => t.textContent.trim())`), ["Name", "Type", "State", "CPU", "RAM"]);
    // A row's cells: its name (the row's button), then its words; the chevron's cell is no fact.
    const rowsOf = await app.run(`[...${table}.querySelectorAll('tbody tr')].map((tr) => [...tr.children].filter((c) => !c.classList.contains('end')).map((c) => c.textContent.trim()))`);
    // Its own name, and what its size gives it: never "4%" or "8.0 GB" used.
    // A provider that runs no thread and says nothing of what each runs: neither a thread's nor a job's (a dash),
    // running, as its list says.
    assert.deepEqual(rowsOf[0], ["nightly-build", "—", "Running", "4 vCPU", "8 GB"]);
    // Live use as measured.
    assert.deepEqual(rowsOf[1], ["Sandbox 2", "—", "Running", "42%", "3.2 / 8 GB"]);
    assert.deepEqual(rowsOf[2], ["Sandbox 3", "—", "Running", "", ""]);
    // Nulls are nothing: never 0%, 0 vCPU, 0 GB or NaN.
    assert.deepEqual(rowsOf[3], ["Sandbox 4", "—", "Running", "", ""]);
    assert.doesNotMatch(await app.run(`${table}.querySelector('tbody').textContent`), /NaN|\b0%|\b0 vCPU|\b0(\.0)? GB/);

    // A list that came back empty says so, and no longer says it is loading.
    await openSettings(app, "places", "sandboxes", ids["Empty Pool"]);
    await app.until(`document.querySelector('.us-page #us-t')?.textContent === 'Empty Pool'`);
    await app.until(`${active}?.querySelector('p.us-none')?.textContent.trim() === 'No sandboxes running'`, 20_000);
    assert.doesNotMatch(await app.run(`${active}.textContent`), /Loading/);
    assert.equal(await app.run(`!!${active}.querySelector('table')`), false);

    // A first read that fails says so, in a live region, and never also says it is loading or that nothing runs.
    await openSettings(app, "places", "sandboxes", ids["Broken Pool"]);
    await app.until(`document.querySelector('.us-page #us-t')?.textContent === 'Broken Pool'`);
    const why = `${active}?.querySelector('.why')`;
    await app.until(`/Couldn't load the list/.test(${why}?.textContent ?? '')`, 20_000);
    assert.match(await app.run(`${why}.getAttribute('role') ?? ''`), /^(status|alert)$/, "the failure is announced");
    const failed = await app.run(`${active}.textContent`);
    assert.doesNotMatch(failed, /Loading|No sandboxes running/, failed);
    assert.equal(await app.run(`!!${active}.querySelector('table')`), false);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
