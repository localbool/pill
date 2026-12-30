// An agent's asks to add and to approve plugins of the member's own, raised as they are raised for real: plugin files on
// disk, read by the stand-in node (`PILL_STAND_IN_PLUGINS`), checked, pinned and said by the hub, asked by a thread. For
// plugin-ask-e2e.test.mjs and plugin-ask-shots.mjs.

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { askOf, cmd, madeId, rows } from "./asks-interactive-world.mjs";

const PLUGINS = resolve(dirname(fileURLToPath(import.meta.url)), "../../../plugins");
const manifestOf = (path) => JSON.parse(readFileSync(join(PLUGINS, path, "pill-plugin.json"), "utf8"));

/** A built-in's manifest as one of the member's own would write it. */
const own = (path, over) => {
  const { built_in: _, icon: __, ...m } = manifestOf(path);
  return { ...m, tier: "custom", publisher: "Example", ...over };
};

const [TRIGGER] = manifestOf("template-integration").triggers;
/** How many triggers `tidewatch` has: said as escapes, their names are more than an ask's blocks hold. */
export const TIDES = 120;

/** A hosted server of nobody's: a built-in's manifest with its address and its tool renamed. */
const elsewhere = (m) => JSON.parse(JSON.stringify(m).replaceAll("mcp.notion.com", "mcp.example.com").replaceAll("notion-fetch", "read_note"));
/** The same on another address, its sign-in asking for `fields`, on `network`'s hosts. */
const at = (name, remote_mcp_url, fields, network) => {
  const m = elsewhere(own("integrations/notion", { id: `com.example.${name.toLowerCase().replace(" ", "")}`, name }));
  return { ...m, runtime: { ...m.runtime, remote_mcp_url }, auth: { ...m.auth, fields }, permissions: { ...m.permissions, network } };
};
/** One on the member's own server, signed in to with a key: Splunk's, by another name, asking for `fields`. */
const ownServer = (name, remote_mcp_url, fields) => {
  const { aliases: _a, about: _b, tags: _t, setup_url: _u, setup_note: _n, setup_steps: _s, tips: _i, ...m } = own("integrations/splunk", { summary: "Search your logs" });
  const said = JSON.parse(JSON.stringify(m).replaceAll("splunk_", "logs_").replaceAll("SPLUNK_", "LOGHOUSE_").replaceAll("Splunk", name));
  return { ...said, id: `com.example.${name.toLowerCase()}`, name, runtime: { ...said.runtime, remote_mcp_url }, auth: { ...said.auth, fields } };
};
/** The longest an agent may say of where a plugin came from and who wrote it, the hub's own mark on each counted (80). */
const CLAIMS = { from: "harbor-log fork in the coastal-tools monorepo, packages/harbor-log", written_by: "Morgan Patel with the Coastal Tools integrations and tides teams" };

/** Each plugin's manifest: a command-line tool, an MCP server on the machine, a hosted one, and the least there is. */
export const MANIFESTS = {
  weatherdesk: own("template-integration", { id: "com.example.weatherdesk", name: "Weatherdesk" }),
  shipyard: own("template-integration", { id: "com.example.shipyard", name: "Shipyard", binary_name: "shipyard", runtime: { ...manifestOf("template-integration").runtime, command: "shipyard" } }),
  askdesk: own("integrations/perplexity", { id: "com.example.askdesk", name: "Askdesk", binary_name: "askdesk-mcp", runtime: { ...manifestOf("integrations/perplexity").runtime, command: "askdesk-mcp" } }),
  relaynotes: elsewhere(own("integrations/notion", { id: "com.example.relaynotes", name: "Relay Notes" })),
  // Only for pictures (`claims`): added with as much said of it as an agent may.
  harborlog: own("template-integration", { id: "com.example.harborlog", name: "Harbor Log" }),
  // Only for pictures too: a hosted one still to be added.
  lanternnotes: elsewhere(own("integrations/notion", { id: "com.example.lanternnotes", name: "Lantern Notes" })),
  // Only where they are asked for (`more`): a hosted one whose region picks its host and whose sign-in goes elsewhere too,
  // one at each company's own address, and one on the member's own server, whose port is given.
  regionbooks: at("Region Books", "https://books.example.{region.tld}/mcp", [{ name: "region", label: "Region", type: "select", options: [["us", "United States", "com"], ["eu", "Europe", "eu"], ["au", "Australia", "com.au"]].map(([value, label, tld]) => ({ value, label, vars: { tld } })) }], ["books.example.com", "books.example.eu", "books.example.com.au", "accounts.example.org", "*.example.net"]),
  staffdesk: at("Staffdesk", "https://{subdomain}.example.com/mcp", [{ name: "subdomain", label: "Company subdomain", pattern: "^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$" }], ["*.example.com", "login.example.net", "id.example.org"]),
  loghouse: ownServer("Loghouse", "https://{host}:{port}/services/mcp", [{ name: "host", label: "Server", type: "host", port: { name: "port", default: 8089 } }]),
  // Only where it is asked for (`more`): a Mac's own, with files outside its folders and what macOS has to permit, so its
  // triggers run outside the sandbox (itm_01MB00TYSCGKXF821RDPYJYA4J).
  notedesk: (() => {
    const m = own("template-integration", { id: "com.example.notedesk", name: "Notedesk", summary: "Your notes and dates, for agents and routines.", binary_name: "notedesk" });
    const mac = (by) => Object.fromEntries(Object.entries(by).filter(([platform]) => platform.startsWith("darwin")));
    return { ...m, install: { ...m.install, download_urls: mac(m.install.download_urls), sha256: mac(m.install.sha256) }, runtime: { ...m.runtime, command: "notedesk", os_support: ["macos"], execution_locality: "macos_node_only" }, permissions: { ...m.permissions, files: ["~/Library/Group Containers/group.com.example.notedesk", "~/Documents/Notedesk"], os_permissions: ["full_disk_access", "calendars"] } };
  })(),
  // Only where it is asked for (`more`): a Python package uv installs, on a Python it pins.
  pydesk: (() => {
    const m = own("template-integration", { id: "com.example.pydesk", name: "Pydesk", summary: "Tickets and their replies, for agents and routines.", binary_name: "pydesk" });
    return { ...m, install: { strategy: "uv", package_spec: "pydesk-cli", version: "2.3.0", python: "3.13", constraints: ["httpx>=0.27,<1"], no_auto_update: true }, runtime: { ...m.runtime, command: "pydesk" } };
  })(),
  // Only where it is asked for (`more`): a wall of names, one that starts as a line of the manifest's would, and one that
  // says its text was cut.
  tidewatch: own("template-integration", {
    id: "com.example.tidewatch",
    name: "Tidewatch",
    triggers: Array.from({ length: TIDES }, (_, n) => ({ ...TRIGGER, id: `tides.n${n}`, name: `${["  Tide", "Cut \u2026 (truncated) tide"][n] ?? "Tide"} ${n} ${"\u2800".repeat(270)}` })),
  }),
};

/** A machine of the member's own that reads plugin files, by its row. */
export const machineOf = (hub) => {
  const nodes = rows(hub, "node").filter((n) => !n.revoked && !n.sandbox);
  return nodes.find((n) => /studio/i.test(String(n.name))) ?? nodes[0];
};

/**
 * Raises the asks: `add` (Weatherdesk, in test, with where the agent says it came from) and one to approve for each other
 * plugin, already in test, and for `more` of them; with `claims`, a hosted one to add, and one to add with all an agent may say of it. Each
 * `{ id, title, thread }`; `machine`: the one they are on. What could not be raised throws with what the hub said.
 */
export function seedPluginAsks(hub, project, more = [], claims = false) {
  const dir = mkdtempSync(join(tmpdir(), "pill-plugin-asks-"));
  const file = (name) => {
    mkdirSync(join(dir, name), { recursive: true });
    const at = join(dir, name, "pill-plugin.json");
    writeFileSync(at, JSON.stringify(MANIFESTS[name], null, 2));
    return at;
  };
  const machine = machineOf(hub);
  const said = (what, call) => {
    try {
      return call();
    } catch (e) {
      throw new Error(`${what}: ${`${e.stdout ?? ""}${e.stderr ?? ""}` || e.message}`.slice(0, 600));
    }
  };
  const thread = madeId(cmd(hub, "thread.create", { project, title: "Set up the deploy tools" }));
  const raised = (what, name, args) => {
    const ask = askOf(said(what, () => cmd(hub, name, args, thread)));
    if (!ask?.id) throw new Error(`${what}: no ask was raised`);
    return { id: ask.id, title: ask.title, thread };
  };
  // First, so it stands last in the list and the rest of a picture is as it was.
  const hosted = claims ? { hosted: raised("add lanternnotes", "integration.plugin_add", { file: file("lanternnotes"), node: machine.id, from: "Lantern docs site", written_by: "Scout" }) } : {};
  const asks = { ...hosted, add: raised("add weatherdesk", "integration.plugin_add", { file: file("weatherdesk"), node: machine.id, from: "example-cli repository", written_by: "Scout" }) };
  if (claims) asks.claims = raised("add harborlog", "integration.plugin_add", { file: file("harborlog"), node: machine.id, ...CLAIMS });
  for (const name of ["shipyard", "askdesk", "relaynotes", ...more]) {
    said(`keep ${name}`, () => cmd(hub, "integration.plugin_add", { file: file(name), node: machine.id }));
    asks[name] = raised(`approve ${name}`, "integration.plugin_approve", { plugin: MANIFESTS[name].id });
  }
  return { asks, machine, thread };
}

/** An ask's row in the Inbox's list (the desktop's and the phone's), as the page finds it. */
export const rowOf = (id) => `document.querySelector('li[data-ask-id=${JSON.stringify(id)}]')`;
/** Whether the rows of all `ids` stand in the list: Non-blocking, folded beside Blocking, is opened and shown in full. */
export const rowsShown = (ids) => `(() => {
  if (${ids.map((id) => `!!${rowOf(id)}`).join(" && ")}) return true;
  for (const b of document.querySelectorAll('.main button')) {
    const t = b.textContent.trim();
    if (/^Show \\d+ more/.test(t) || (/^Non-blocking/.test(t) && b.getAttribute('aria-expanded') === 'false')) b.click();
  }
  return false;
})()`;
/** What ticks a row's answer: its own button, named by the answer (`Add in test: ...`), never the row itself. */
export const TICK = ":scope > .apr, .mbi-tick";

/**
 * What of a plugin's facts under `el` does not read as what is agreed to does, at any size: its label in the second colour,
 * its value in the first, both from their start edge. The facts that decide it stand beside their labels, down one edge; in
 * the technical details a phone's stand under theirs, each of them, and a wider screen's beside. Among the first ones a
 * value starts level with its label, whatever is drawn before it.
 */
export const factsMisread = (el) => `(() => {
  const e = ${el}, wrong = [], ink = (v) => { const i = document.createElement('i'); i.style.color = 'var(' + v + ')'; e.append(i); const c = getComputedStyle(i).color; i.remove(); return c; };
  const first = ink('--u-text'), second = ink('--u-text-2'), phone = document.documentElement.dataset.uAt === 'phone';
  const lists = [...e.querySelectorAll('.u-facts')].filter((d) => d.getClientRects().length);
  if (!lists.length) return ['no facts'];
  const middle = (n) => {
    for (const w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT); w.nextNode(); ) {
      const r = document.createRange();
      r.selectNodeContents(w.currentNode);
      const at = !w.currentNode.parentElement.closest('svg') && [...r.getClientRects()].find((x) => x.width > 1);
      if (at) return (at.top + at.bottom) / 2;
    }
    return null;
  };
  for (const dl of lists) {
    const under = phone && !!dl.closest('.um-int-tech'), edges = new Set();
    for (const row of dl.children) {
      const k = row.querySelector('dt'), v = row.querySelector('dd'), says = k.textContent, a = k.getBoundingClientRect(), b = v.getBoundingClientRect();
      if (getComputedStyle(k).color !== second) wrong.push(says + ': its label is ' + getComputedStyle(k).color);
      if (getComputedStyle(v).color !== first) wrong.push(says + ': its value is ' + getComputedStyle(v).color);
      if (!/^(start|left)$/.test(getComputedStyle(v).textAlign)) wrong.push(says + ': its value is set to the ' + getComputedStyle(v).textAlign);
      if (under ? b.top < a.bottom - 0.5 || Math.abs(a.left - b.left) > 0.5 : b.left < a.right - 0.5 || b.top > a.bottom) wrong.push(says + ': its value is not ' + (under ? 'under' : 'beside') + ' it');
      const line = middle(k), on = middle(v);
      if (!dl.closest('.um-int-tech') && line !== null && on !== null && Math.abs(line - on) > 1) wrong.push(says + ': its value is ' + (on - line).toFixed(1) + 'px off its line');
      edges.add(Math.round(b.left));
    }
    if (edges.size > 1) wrong.push('its values start at ' + [...edges].join(', '));
  }
  return wrong;
})()`;

/** What Pydesk's Installs says, a line each: the Python it pins between what it installs and what that is held to. */
export const PINNED_INSTALLS = ["Python package pydesk-cli==2.3.0, with uv", "Python", "3.13", "Held to", "httpx>=0.27,<1"];
/**
 * What of the Installs under `el` is not `want`, every line of it from the top down; and, as drawn, what it installs on one
 * line and each label as far under what is above it.
 */
export const installsMisread = (el, want) => `(() => {
  const want = ${JSON.stringify(want)}, wrong = [];
  const row = [...((${el})?.querySelectorAll('.um-int-tech dt') ?? [])].find((d) => d.textContent === 'Installs' && d.getClientRects().length)?.parentElement;
  if (!row) return ['Installs: not said'];
  const lines = [...row.querySelectorAll('.um-int-runs-l')], says = lines.map((l) => l.textContent);
  if (JSON.stringify(says) !== JSON.stringify(want)) return ['Installs: says ' + JSON.stringify(says)];
  const words = document.createRange();
  words.selectNodeContents(lines[0]);
  const tops = new Set([...words.getClientRects()].filter((r) => r.width > 1).map((r) => Math.round((r.top + r.bottom) / 2)));
  if (tops.size !== 1) wrong.push('Installs: what it installs is on ' + tops.size + ' lines');
  const gaps = lines.flatMap((l, i) => (i && l.querySelector('.um-int-runs-k') ? [l.querySelector('.um-int-runs-k').getBoundingClientRect().top - lines[i - 1].getBoundingClientRect().bottom] : []));
  if (gaps.some((g) => Math.abs(g - gaps[0]) > 0.5)) wrong.push('Installs: its labels are ' + gaps.map((g) => g.toFixed(1)).join(', ') + 'px under what is above them');
  return wrong;
})()`;

/** What of a plugin like Notedesk is not sandboxed, in the record's words and Settings' alike. */
export const NOT_HELD = "Triggers not sandboxed";
/** What is said of other machines where its machine, `on`, lets none in: the word on it, then why. */
export const SHUT = {
  cannot: (on) => ["Cannot use it yet", `Not supported on ${on}.`],
  unknown: (on) => ["Not known yet", `Waiting to hear from ${on}.`],
  offline: (on) => ["Not known yet", `${on} is offline.`],
};

/**
 * What of the fact `k` under `el` is not `want`, a line each from the top down: the word on it, why, and what is not
 * sandboxed. The first and the last in the first colour; why between them as a fact's help is drawn, in its colour and its
 * size, 2px under what it explains. Read as drawn, so a line that is there but out of its place is wrong too.
 */
export const linesMisread = (el, k, want) => `(() => {
  const e = ${el}, k = ${JSON.stringify(k)}, want = ${JSON.stringify(want)}, wrong = [];
  const row = [...(e?.querySelectorAll('.u-facts dt') ?? [])].find((d) => d.textContent === k && d.getClientRects().length)?.parentElement;
  if (!row) return [k + ': not said'];
  const probe = (css) => { const i = document.createElement('i'); i.style.cssText = css; e.append(i); const c = getComputedStyle(i), r = { color: c.color, size: c.fontSize, line: c.lineHeight, weight: c.fontWeight }; i.remove(); return r; };
  const first = probe('color:var(--u-text)').color, help = probe('color:var(--u-text-2);font:var(--u-t-small)');
  const lines = [...row.querySelectorAll('.um-int-runs-l')], says = lines.map((l) => l.innerText.trim());
  if (JSON.stringify(says) !== JSON.stringify(want)) return [k + ': says ' + JSON.stringify(says)];
  if (row.querySelector('.u-facts-h')) wrong.push(k + ': says more under them');
  const at = lines.map((l) => l.getBoundingClientRect());
  if (at.some((r, i) => !r.height || (i && r.top < at[i - 1].bottom - 0.5))) wrong.push(k + ': its lines are not one under another');
  for (const i of [0, 2]) if (getComputedStyle(lines[i]).color !== first) wrong.push(k + ': "' + says[i] + '" is ' + getComputedStyle(lines[i]).color);
  const why = getComputedStyle(lines[1].firstElementChild ?? lines[1]);
  if (why.color !== help.color || why.fontSize !== help.size || why.lineHeight !== help.line || why.fontWeight !== help.weight) wrong.push(k + ': why is ' + [why.color, why.fontSize, why.lineHeight, why.fontWeight].join(' '));
  if (Math.abs(at[1].top - at[0].bottom - 2) > 0.5) wrong.push(k + ': why is ' + (at[1].top - at[0].bottom).toFixed(1) + 'px under what it explains');
  return wrong;
})()`;
