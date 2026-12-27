// Pictures of what a custom plugin's triggers do (itm_01MASFHZQMQBVYATNJHE55T962): an MCP server's, each the tool it
// calls, beside a command-line tool's, each the program with its arguments. In Settings (the plugin's page, its
// technical details open; and Approve's confirm) and in the ask an agent's request to approve it raises in Inbox. Then a
// server whose calls are far longer than any screen, and an agent's own ask with a block of code that names no file, which
// is drawn as those lists are.
// Desktop (1440x900, a mouse), tablet (834x1194, a finger) and phone (390x844, a finger), in Ink and Paper, each
// `trigger-<state>-<viewport>-<theme>.png` in one folder (by default test/shots-out/trigger-calls).
//
// Nothing is answered in the page: the demo's hub keeps the plugins (its own `custom_plugins.json`, their manifests
// two Pill ships, made custom ones), reads and checks them as it starts, and raises the asks itself when a thread calls
// `integration.plugin_approve`. Not a test: it says what it could not reach and exits 1 if there was any, or if a screen
// says a trigger wrongly. Needs CHROME, a built dist and target/release/pill-hub.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp, rows } from "./browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const PLUGINS = resolve(here, "../../../plugins");
const out = resolve(process.argv[2] ?? resolve(here, "shots-out/trigger-calls"));
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const wrong = [];

const read = (path) => JSON.parse(readFileSync(join(PLUGINS, path, "pill-plugin.json"), "utf8"));
/** A command-line tool: the template Pill ships for one. */
const SHIPYARD = { ...read("template-integration"), id: "com.example.shipyard", name: "Shipyard", summary: "Releases and their rollouts" };
/** An MCP server, polled for its triggers: Perplexity's manifest, all it names a weather desk's. */
const { built_in: _b, triggers_policy: _p, triggers_none_reason: _r, about: _a, aliases: _n, icon: _i, upstream_repo: _u, ...server } = read("integrations/perplexity");
const poll = (id, name, tool_name, tool_args, poll_interval_secs) => ({ kind: "mcp_poll", id, name, description: `${name}.`, tool_name, tool_args, poll_interval_secs, dedupe_key: "id" });
const WEATHERDESK = {
  ...server,
  id: "com.example.weatherdesk",
  name: "Weatherdesk",
  publisher: "Example",
  tier: "custom",
  summary: "Forecasts and storm warnings",
  binary_name: "weatherdesk-mcp",
  runtime: { ...server.runtime, command: "weatherdesk-mcp" },
  install: { ...server.install, package_spec: "weatherdesk-mcp" },
  permissions: { network: ["api.weatherdesk.example"] },
  auth: { ...server.auth, secrets: [{ name: "api_key", env: "WEATHERDESK_API_KEY", label: "API key" }], test_mcp_tool: { name: "get_station", arguments: { station: "oslo" } } },
  triggers: [poll("storms.new", "New storm warning", "list_storm_warnings", { region: "north-sea", severity: ["severe", "extreme"], limit: 50 }, 300), poll("stations.new", "New station", "list_stations", {}, 3600)],
};
/** The same server, its calls longer than any screen: words, an address and a list with no space of their own. */
const STATIONS = Array.from({ length: 14 }, (_, i) => `station-${String(i * 137 + 1000)}`);
const LONG_HOST = "k3j9x7q2ab.execute-api.eu-central-1.amazonaws.com";
const TIDEWATCH = {
  ...WEATHERDESK,
  id: "com.example.tidewatch",
  name: "Tidewatch",
  summary: "Tides and surges along the coast",
  // A variable and a host longer than a phone's line, each a line of one word: the one with nowhere to break, set in.
  runtime: { ...WEATHERDESK.runtime, env_overrides: { TIDEWATCH_COASTAL_REPORTS_SEND_ANONYMOUS_USAGE_STATISTICS: "off" } },
  permissions: { network: ["api.tidewatch.example", LONG_HOST, "storage.tidewatch.example"] },
  triggers: [
    poll("surges.new", "New surge along the coast", "search_surge_reports", { area: "The Wash to the Thames Estuary", feed: `https://feeds.tidewatch.example/${"coastal-reports/".repeat(6)}latest`, limit: 50, stations: STATIONS }, 300),
    poll("tides.new", "New tide table", "list_tide_tables", {}, 3600),
  ],
};
/** A command-line tool signed in to in two ways, each with long lists of scopes: its lines start 4 in, the deepest an ask's do. */
const signIn = (id, name) => ({
  id, name, flow: "oauth_pkce",
  fields: [{ name: "client_id", label: "Client ID" }],
  secrets: [{ name: "client_secret", env: "EXAMPLE_CLIENT_SECRET", label: "Client secret" }],
  oauth: {
    authorize_url: `https://api.example.com/${id}/authorize`, token_url: `https://api.example.com/${id}/token`, client_id: "{client_id}", client_secret: "{client_secret}", token_env: "EXAMPLE_TOKEN",
    scopes: { read_only: ["files.metadata.read.team", "files.metadata.read.drive", "files.metadata.read.shared", "files.content.read"], standard: ["files.metadata.read.team", "files.metadata.read.drive", "files.metadata.read.shared", "files.content.read", "files.content.write", "files.permissions.write.team-owned"] },
  },
  test_args: ["auth", "status", "--json"],
});
const HARBORFILES = { ...SHIPYARD, id: "com.example.harborfiles", name: "Harborfiles", summary: "Files and who may open them", auth: { providers: [signIn("team", "Team"), signIn("personal", "Personal")] } };
const PLUGS = [
  { slug: "mcp", manifest: WEATHERDESK, says: ["Calls list_storm_warnings {", "Calls list_stations", "\u00b7 Polls every 5 min"], never: ["tools/call", "weatherdesk-mcp list_", "{}"] },
  { slug: "cli", manifest: SHIPYARD, program: true, says: ["deploys list --status failed", "\u00b7 Polls every 1 min"], never: ["Calls ", "tools/call"] },
  { slug: "long", manifest: TIDEWATCH, says: ["Calls search_surge_reports {", ...STATIONS, "Calls list_tide_tables"], never: ["tools/call", "weatherdesk-mcp search_", "{}"], asks: ["api.tidewatch.example", LONG_HOST, "storage.tidewatch.example", "TIDEWATCH_COASTAL_REPORTS_SEND_ANONYMOUS_USAGE_STATISTICS=off"], also: "Network" },
  { slug: "ways", manifest: HARBORFILES, title: "Browser sign in", program: true, says: ["deploys list --status failed", "\u00b7 Polls every 1 min"], never: ["Calls ", "tools/call"], asks: ["Read-only: files.metadata.read.team", "Standard: files.metadata.read.team"] },
];
/** What the ask says over a program's arguments, and never over a tool's call. */
const NOTE = "Each runs the program with these arguments added.";

const kept = (manifest, node) => {
  const manifest_json = J(manifest);
  return { id: manifest.id, node, file: `/Users/sam/${manifest.name.toLowerCase()}/pill-plugin.json`, state: "test", from: "file", manifest_sha256: `sha256:${createHash("sha256").update(manifest_json).digest("hex")}`, manifest_json, added_at: Date.now() };
};
const cmd = (hub, name, args, thread) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub, ...(thread ? ["--as-thread-id", thread] : [])], { timeout: 30_000 }).toString());
const madeId = (o, kind) => J(o).match(new RegExp(`${kind}_[0-9A-HJKMNP-TV-Z]{26}`))?.[0];

/** An agent's own ask, with a block of code that names no file. */
const SCRIPT = ["for station in $(tidewatch stations --area 'The Wash to the Thames Estuary' --json | jq -r '.[].id'); do", '  tidewatch export --station "$station" --from 2026-01-01 --to 2026-12-31 --format csv --output "/Users/sam/tides/$station.csv"', "done", "tidewatch stations --count"].join("\n");
const AGENTS = { title: "Export a year of tide tables", context: "The coastal report needs last year's tide tables, and exporting them takes about an hour.", blocks: [{ kind: "code", title: "What it runs", text: SCRIPT }], parts: [{ id: "export", kind: "choice", question: "Run this export?", recommended: "yes", options: [{ id: "yes", label: "Run it", consequence: "One file a station, in the tides folder." }, { id: "no", label: "Not now", consequence: "The report waits." }] }] };
/** Another's, its lines set in by 4 and by 8. */
const NESTED = { ...AGENTS, title: "Export the tide tables again", blocks: [{ kind: "code", title: "What it runs", text: ["for station in stations:", '    rows = tidewatch.export(station, start="2026-01-01", end="2026-12-31", format="csv", datum="chart")', "    if not rows:", '        log.warning("No tide table for this station, so it is left out", station=station)', 'print("Exported", len(stations))'].join("\n") }] };
/** A third's: a short command before a path, an address and a name longer than a phone's line, then a longer one. */
const OLD = "/Users/sam/projects/harbor/reports/archive/old.csv";
const CLEARS = { ...AGENTS, title: "Clear out an old report", context: "The archive holds a report nobody has opened since spring.", blocks: [{ kind: "code", title: "What it runs", text: [`rm ${OLD}`, `ssh harbor@${LONG_HOST}`, "rm NORTH_SEA_SURGE_REPORTS_ARCHIVE_OF_THE_LAST_YEAR.csv", `echo --removed ${OLD}`].join("\n") }], parts: [{ id: "clear", kind: "choice", question: "Run this?", recommended: "yes", options: [{ id: "yes", label: "Run it", consequence: "The report is deleted." }, { id: "no", label: "Not now", consequence: "The report stays." }] }] };

/** All the words under the element `find` names, those of highlighted code too (md/Code.tsx draws it in a shadow root). */
const words = (app, find) => app.run(`((root) => { const out = []; const walk = (n) => { if (n.nodeType === 3) out.push(n.textContent); if (n.nodeName === 'STYLE') return; if (n.shadowRoot) walk(n.shadowRoot); n.childNodes.forEach(walk); if (/^(DIV|P|DT|DD|LI|H[1-6])$/.test(n.nodeName)) out.push(' '); }; if (root) walk(root); return out.join(''); })(${find})`);
/** The element `find` names, brought to the middle of what scrolls it. */
const centre = (app, find) => app.run(`(() => { const e = ${find}; e?.scrollIntoView({ block: 'center', behavior: 'instant' }); return !!e; })()`);
const press = (app, scope, words) => app.run(`(() => { const b = [...document.querySelectorAll(${J(`${scope} button`)})].find((b) => b.textContent.trim() === ${J(words)}); b?.click(); return !!b; })()`);

const VIEWS = [["desktop", 1440, 900, false], ["tablet", 834, 1194, true], ["phone", 390, 844, true]];
for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, restartable: true, hover: !finger });
  try {
    const own = rows(app.hub, "node").filter((n) => !n.revoked && !n.sandbox);
    const studio = (own.find((n) => /studio/i.test(String(n.name))) ?? own[0]).id;
    mkdirSync(join(app.hub, "integrations"), { recursive: true });
    writeFileSync(join(app.hub, "integrations/custom_plugins.json"), J({ version: 1, plugins: PLUGS.map((p) => kept(p.manifest, studio)) }), { mode: 0o600 });
    await app.restartHub();
    const project = madeId(cmd(app.hub, "project.create", { name: "Harbor Labs" }), "prj");
    const thread = madeId(cmd(app.hub, "thread.create", { project, title: "Set up the weather desk" }), "thr");
    const asks = {};
    for (const p of PLUGS) {
      const said = cmd(app.hub, "integration.plugin_approve", { plugin: p.manifest.id }, thread);
      asks[p.slug] = madeId(said, "ask") ?? rows(app.hub, "ask").find((a) => J(a).includes(p.manifest.id))?.id;
      if (!asks[p.slug]) throw new Error(`${p.slug}: no ask raised: ${J(said).slice(0, 300)}`);
    }
    const agents = madeId(cmd(app.hub, "ask.raise", AGENTS, thread), "ask");
    const nested = madeId(cmd(app.hub, "ask.raise", NESTED, thread), "ask");
    if (finger) {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
    }
    // The last ask is raised once the rest are pictured: Inbox's count is in theirs.
    let clears;
    for (const [mode, last] of [["ink"], ["paper"], ["ink", true], ["paper", true]]) {
      if (last) clears ??= madeId(cmd(app.hub, "ask.raise", CLEARS, thread), "ask");
      const tag = `${view}-${mode === "ink" ? "dark" : "light"}`;
      await app.send("Page.navigate", { url: "about:blank" });
      await wait(300);
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
      await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
      const shot = async (name) => {
        await wait(500);
        await app.shot(join(out, `trigger-${name}-${tag}.png`));
      };
      /** What is wrong with the words `at` (an expression) reads, and whether they run past the screen's side. */
      const check = async (name, at, p, note) => {
        const said = String((await words(app, at)) ?? "").replace(/\s+/g, " ");
        for (const w of p.says) if (!said.includes(w)) wrong.push(`${name}-${tag}: does not say ${w}: ${said.slice(0, 300)}`);
        for (const w of p.never) if (said.includes(w)) wrong.push(`${name}-${tag}: says ${w}`);
        if (note !== undefined && said.includes(NOTE) !== note) wrong.push(`${name}-${tag}: the note ${note ? "is missing" : "stands over a call"}`);
        if (await app.run(`document.documentElement.scrollWidth > innerWidth`)) wrong.push(`${name}-${tag}: runs past the screen`);
      };
      /** Every block of code in the ask `at` drawn, and each line read whole: none runs past its block's side, where only a scroll finds it. */
      const whole = async (name, at) => {
        const codes = `[...(${at}).querySelectorAll('.rbk-code')].map((b) => [b, [...b.querySelectorAll('diffs-container')].flatMap((c) => [...(c.shadowRoot?.querySelectorAll('[data-code]') ?? [])])])`;
        await app.until(`(() => { const all = ${codes}; return all.length > 0 && all.every(([, c]) => c.length > 0); })()`, 15_000);
        const cut = await app.run(`${codes}.flatMap(([b, c]) => c.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => (b.textContent.trim().slice(0, 40) || 'a block') + ': ' + e.scrollWidth + ' in ' + e.clientWidth))`);
        for (const c of cut) wrong.push(`${name}-${tag}: cut off at its side, ${c}`);
        // Each word that fits a line of its own is on one, whole (`--output` never split after its dashes); what goes on
        // below a line starts past where any line does; no word is drawn above one before it, where `rm /a/long/old.csv`
        // reads as `rm old.csv`; and a line's words, as they are copied, are the ask's own.
        const misread = await app.run(`${codes}.flatMap(([b, c]) => c.flatMap((e) => {
          const bad = []; let starts = -Infinity, goesOn = Infinity;
          for (const l of e.querySelectorAll('[data-line]')) {
            if (l.innerText.trimEnd() !== l.textContent.trimEnd()) bad.push('reads ' + l.innerText);
            const s = getComputedStyle(l), room = l.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
            const probe = document.createElement('span'); probe.textContent = '0'.repeat(100); probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;text-indent:0'; l.append(probe);
            const ch = probe.getBoundingClientRect().width / 100; probe.remove();
            // A word may be drawn in several pieces: found in the line's words, then measured from its first to its last.
            let first, above, from = 0; const pieces = [], texts = document.createTreeWalker(l, NodeFilter.SHOW_TEXT);
            while (texts.nextNode()) { pieces.push([from, texts.currentNode]); from += texts.currentNode.data.length; }
            const pin = (at) => { const [start, n] = pieces.findLast(([s]) => s <= at); return [n, at - start]; };
            for (const m of l.textContent.matchAll(/\\S+/g)) {
              const r = document.createRange(), [n, last] = pin(m.index + m[0].length - 1); r.setStart(...pin(m.index)); r.setEnd(n, last + 1);
              const at = [...r.getClientRects()].filter((x) => x.width > 0);
              if (new Set(at.map((x) => Math.round(x.top))).size > 1 && m[0].length * ch <= room) bad.push('splits ' + m[0]);
              if (at.some((x) => x.top < above - 4)) bad.push('draws out of order ' + m[0]);
              above = Math.max(above ?? -Infinity, ...at.map((x) => x.top));
              for (const x of at) if (first === undefined) { first = x.top; if (first > l.getBoundingClientRect().top + 8) bad.push('leaves a row empty over ' + m[0]); starts = Math.max(starts, x.left); } else if (x.top > first + 4) goesOn = Math.min(goesOn, x.left);
            }
          }
          if (goesOn < starts + 4) bad.push('goes on where a line starts');
          return bad.map((x) => (b.querySelector('.rbk-t')?.textContent ?? 'a block') + ' ' + x);
        }))`);
        for (const m of misread) wrong.push(`${name}-${tag}: ${m}`);
      };
      const openAsk = async (id, says) => {
        const at = `document.querySelector('.main.akv[data-ask="${id}"]')`;
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs", ask: ${J(id)} } })`);
        await app.until(`(${at})?.innerText.includes(${J(says)})`, 15_000);
        return at;
      };
      const titled = (at, title) => `[...(${at}).querySelectorAll('*')].find((e) => !e.children.length && e.textContent.trim() === ${J(title)})`;
      for (const p of last ? [] : PLUGS) {
        const step = async (name, f) => f(name).catch((e) => wrong.push(`${name}-${tag}: ${String(e.message ?? e).slice(0, 300)}`));
        const fact = (scope) => `[...document.querySelectorAll('${scope} .um-int-tech dt')].find((d) => d.textContent === 'Triggers')?.nextElementSibling`;
        const open = async (scope) => {
          await app.until(`!!document.querySelector('${scope} .um-int-tech > .u-fold-t')`, 15_000);
          await app.run(`document.querySelector('${scope} .um-int-tech > .u-fold-t[aria-expanded=false]')?.click()`);
          await app.until(`!!(${fact(scope)})`, 5_000);
        };
        await step(`settings-${p.slug}`, async (name) => {
          await app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: "integrations", path: ["plugins", ${J(p.manifest.id)}] } })`);
          await open(".us-page");
          await centre(app, fact(".us-page"));
          await check(name, fact(".us-page"), p);
          await shot(name);
        });
        await step(`confirm-${p.slug}`, async (name) => {
          if (!(await press(app, ".us-page", "Approve"))) throw new Error("no Approve");
          await open(".um-int-approve-cf");
          await centre(app, fact(".um-int-approve-cf"));
          await check(name, fact(".um-int-approve-cf"), p);
          await shot(name);
          await press(app, ".u-sheet", "Cancel");
          await app.until(`!document.querySelector('.u-sheet')`, 5_000);
        });
        await step(`ask-${p.slug}`, async (name) => {
          const at = await openAsk(asks[p.slug], "Triggers");
          await shot(`${name}-top`);
          await centre(app, titled(at, p.title ?? "Triggers"));
          await shot(name);
          if (p.also) {
            await centre(app, titled(at, p.also));
            await shot(`${name}-${p.also.toLowerCase()}`);
          }
          await check(name, at, { ...p, says: [...p.says, ...(p.asks ?? [])] }, !!p.program);
          await whole(name, at);
        });
      }
      const agentAsks = last ? [["ask-clears", clears, [`rm ${OLD}`, `echo --removed ${OLD}`]]] : [["ask-agent", agents, ["for station in", 'tidewatch export --station "$station"', "tidewatch stations --count"]], ["ask-nested", nested, ["for station in stations:", "log.warning("]]];
      for (const [name, ask, says] of agentAsks) {
        await (async () => {
          const at = await openAsk(ask, "What it runs");
          await centre(app, titled(at, "What it runs"));
          await shot(name);
          await check(name, at, { says, never: [] });
          await whole(name, at);
        })().catch((e) => wrong.push(`${name}-${tag}: ${String(e.message ?? e).slice(0, 300)}`));
      }
    }
  } catch (e) {
    wrong.push(`${view}: ${String(e.stderr ?? "")} ${String(e.stack ?? e)}`.slice(0, 900));
  } finally {
    await app.close();
  }
}
console.log(`shots: in ${out}`);
if (wrong.length) {
  console.log(`shots: wrong:\n  ${wrong.join("\n  ")}`);
  process.exitCode = 1;
}
