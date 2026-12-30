// Pictures of what a custom plugin's triggers do (itm_01MASFHZQMQBVYATNJHE55T962): an MCP server's, each the tool it
// calls, beside a command-line tool's, each the program with its arguments. In Settings (the plugin's page, its
// technical details open; and Approve's confirm) and in the ask an agent's request to approve it raises in Inbox. Then a
// server whose calls are far longer than any screen, and an agent's own ask with a block of code that names no file, which
// is drawn as those lists are; so are a command the record itself asks to run (`command.sh`) and a probe (`probe.sh`).
// Last, that command on its card in the thread that asked, and one as long as a command may be, down to its end and the
// buttons that answer it.
// Desktop (1440x900, a mouse), tablet (834x1194, a finger) and phone (390x844, a finger), in Ink and Paper, each
// `trigger-<state>-<viewport>-<theme>.png` in one folder (by default test/shots-out/trigger-calls).
//
// Nothing is answered in the page: the demo's hub keeps the plugins (its own `custom_plugins.json`, their manifests
// two Pill ships, made custom ones), reads and checks them as it starts, and raises the asks itself when a thread calls
// `integration.plugin_approve`. Not a test: it says what it could not reach and exits 1 if there was any, or if a screen
// says a trigger wrongly. Needs CHROME, a built dist and target/release/pill-hub.
//
//   [PLAYWRIGHT=playwright] node test/plugin-trigger-calls-shots.mjs [folder] [desktop|tablet|phone …]
//
// With PLAYWRIGHT (the package, or a path to it), the last asks again in its WebKit: `trigger-<state>-…-webkit.png`.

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
/** What a tool's trigger runs, whole: the program, its own arguments, then the trigger's. */
const RUNS = [SHIPYARD.runtime.command, ...SHIPYARD.runtime.args, "deploys list --status failed"].join(" ");
const PLUGS = [
  { slug: "mcp", manifest: WEATHERDESK, says: ["Calls list_storm_warnings {", "Calls list_stations", "\u00b7 Polls every 5 min"], never: ["tools/call", "weatherdesk-mcp list_", "{}"] },
  { slug: "cli", manifest: SHIPYARD, says: [RUNS, "\u00b7 Polls every 1 min"], never: ["Calls ", "tools/call"] },
  { slug: "long", manifest: TIDEWATCH, says: ["Calls search_surge_reports {", ...STATIONS, "Calls list_tide_tables"], never: ["tools/call", "weatherdesk-mcp search_", "{}"], asks: ["api.tidewatch.example", LONG_HOST, "storage.tidewatch.example", "TIDEWATCH_COASTAL_REPORTS_SEND_ANONYMOUS_USAGE_STATISTICS=off"], also: "Network" },
  { slug: "ways", manifest: HARBORFILES, title: "Scopes", says: [RUNS, "\u00b7 Polls every 1 min"], never: ["Calls ", "tools/call"], asks: ["Read-only \u00b7 ", "Standard \u00b7 ", "files.metadata.read.team", "files.permissions.write.team-owned"] },
];
/** What the record says under arguments it wrote alone: never drawn, each command being whole. */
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
/** The first with a stray space where a phone's line wraps, so it clears the folder too: only the mark tells them apart. */
const SPACED = `rm ${OLD.replace("old.csv", " old.csv")}`;
/** A value that fits a phone's line of its own, but not beside its name. */
const NAMED = "HARBOR_REPORTS_ARCHIVE_FOLDER=projects-harbor-reports-archive";
/** Lines whose columns are miscounted, a tab in the middle and characters with no width: a boxed word starts on the first
 * row after all, where only `vertical-align: top` keeps the word before it above. */
const MIDTAB = `a\tb\t${OLD.replaceAll("/", "_")}`;
const UNSEEN = `rm${"\u200b".repeat(6)} ${OLD.replaceAll("/", "_")}`;
const CLEARS = { ...AGENTS, title: "Clear out an old report", context: "The archive holds a report nobody has opened since spring.", blocks: [{ kind: "code", title: "What it runs", text: [`rm ${OLD}`, `ssh harbor@${LONG_HOST}`, "rm NORTH_SEA_SURGE_REPORTS_ARCHIVE_OF_THE_LAST_YEAR.csv", `echo --removed ${OLD}`, SPACED, NAMED, MIDTAB, UNSEEN].join("\n") }], parts: [{ id: "clear", kind: "choice", question: "Run this?", recommended: "yes", options: [{ id: "yes", label: "Run it", consequence: "The report is deleted." }, { id: "no", label: "Not now", consequence: "The report stays." }] }] };

/** A command far longer than a phone's line, that a thread asks to run on another machine: the record's own `command.sh`. */
const COMMAND = `TIDES_ARCHIVE=/srv/harbor/reports/archive tidewatch export --area "The Wash to the Thames Estuary" --output=${OLD} && rm -rf /srv/harbor/reports/archive/2025 && echo "exported $TIDES_ARCHIVE"`;
/** A connection's probe, as an ask of an agent's shows one. */
const PROBE = `tidewatch status --server https://${LONG_HOST}/coastal-reports/v2/status --token-file /Users/sam/.config/tidewatch/token --json`;
const PROBES = { ...AGENTS, title: "Connect the tide desk", context: "Pill runs this to see whether the desk answers.", blocks: [{ kind: "code", title: "The probe it runs", path: "probe.sh", text: PROBE }] };

/** A command as long as the record takes (8,000 characters, `JOB_COMMAND_MOST`), its last words the ones not to miss. */
const MOST = (() => {
  const end = "; rm -rf /srv/harbor", steps = ["cd /srv/harbor"];
  for (let n = 1000; ; n += 137) {
    const next = `tidewatch export --station=station-${n} --output=/Users/sam/projects/harbor/reports/station-${n}.csv`;
    if ([...steps, next].join(" && ").length + end.length + 20 > 8_000) break;
    steps.push(next);
  }
  const all = steps.join(" && ");
  return `${all} && echo ${"=".repeat(8_000 - all.length - " && echo ".length - end.length)}${end}`;
})();

/** All the words under the element `find` names, those of highlighted code too (md/Code.tsx draws it in a shadow root). */
const words = (app, find) => app.run(`((root) => { const out = []; const walk = (n) => { if (n.nodeType === 3) out.push(n.textContent); if (n.nodeName === 'STYLE') return; if (n.shadowRoot) walk(n.shadowRoot); n.childNodes.forEach(walk); if (/^(DIV|P|DT|DD|LI|H[1-6])$/.test(n.nodeName)) out.push(' '); }; if (root) walk(root); return out.join(''); })(${find})`);
/** The element `find` names, brought to the middle of what scrolls it. */
const centre = (app, find) => app.run(`(() => { const e = ${find}; e?.scrollIntoView({ block: 'center', behavior: 'instant' }); return !!e; })()`);
const press = (app, scope, words) => app.run(`(() => { const b = [...document.querySelectorAll(${J(`${scope} button`)})].find((b) => b.textContent.trim() === ${J(words)}); b?.click(); return !!b; })()`);

/** Playwright's WebKit (the engine of Safari, the iPhone and iPad app and the Mac app), driven as `openApp`'s Chrome is. */
async function webkit({ width, height, finger }) {
  const browser = await (await import(process.env.PLAYWRIGHT)).webkit.launch();
  const page = await (await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, hasTouch: finger, isMobile: finger })).newPage();
  // As browser.mjs has it: the app's debug hooks (`window.__pill`) are only there for a test harness.
  await page.addInitScript("globalThis.__PILL_TEST__ = true;");
  return { run: (e) => page.evaluate(e), until: (e, ms) => page.waitForFunction(e, null, { timeout: ms, polling: 100 }), send: (_, { url }) => page.goto(url), shot: (path) => page.screenshot({ path }), close: () => browser.close() };
}

/** All three, or those named after the folder (`desktop`, `phone`): each may run beside the others, on a hub of its own. */
const VIEWS = [["desktop", 1440, 900, false], ["tablet", 834, 1194, true], ["phone", 390, 844, true]].filter(([view]) => process.argv.length < 4 || process.argv.slice(3).includes(view));
for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, restartable: true, hover: !finger });
  let safari;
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
    let clears, probe, command, most;
    const [carded, longest] = ["Tidy the weather archive", "Export every station"].map((title) => madeId(cmd(app.hub, "thread.create", { project, title }), "thr"));
    /** The ask the record raises for a thread's command on a machine that takes them: the thread's own is refused until it is answered. */
    const asksToRun = (thread, words) => {
      const home = own.find((n) => n.name === "Home server");
      if (!home) throw new Error("no Home server to run a command on");
      cmd(app.hub, "node.remote_commands_configure", { node: home.id, enabled: true });
      let said = "";
      try {
        said = J(cmd(app.hub, "job.start", { thread, command: words, node: home.id }, thread));
      } catch (e) {
        said = `${e.stdout ?? ""}${e.stderr ?? ""}`;
      }
      const ask = rows(app.hub, "ask").find((a) => String(a.gate ?? "").startsWith("job.remote:") && J(a).includes(thread));
      if (!ask) throw new Error(`no ask to run the command: ${said.slice(0, 300)}`);
      return ask.id;
    };
    safari = process.env.PLAYWRIGHT ? await webkit({ width, height, finger }) : null;
    for (const [mode, last, page = app] of [["ink"], ["paper"], ["ink", true], ["paper", true], ...(safari ? [["ink", true, safari], ["paper", true, safari]] : [])]) {
      if (last) {
        clears ??= madeId(cmd(app.hub, "ask.raise", CLEARS, thread), "ask");
        probe ??= madeId(cmd(app.hub, "ask.raise", PROBES, thread), "ask");
        command ??= asksToRun(thread, COMMAND);
        most ??= [asksToRun(carded, COMMAND), asksToRun(longest, MOST)];
      }
      const tag = `${view}-${mode === "ink" ? "dark" : "light"}${page === app ? "" : "-webkit"}`;
      await page.send("Page.navigate", { url: "about:blank" });
      await wait(300);
      await page.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
      await page.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
      const shot = async (name) => {
        await wait(500);
        await page.shot(join(out, `trigger-${name}-${tag}.png`));
      };
      /** What is wrong with the words `at` (an expression) reads, and whether they run past the screen's side. */
      const check = async (name, at, p) => {
        const said = String((await words(page, at)) ?? "").replace(/\s+/g, " ");
        for (const w of p.says) if (!said.includes(w)) wrong.push(`${name}-${tag}: does not say ${w}: ${said.slice(0, 300)}`);
        for (const w of p.never) if (said.includes(w)) wrong.push(`${name}-${tag}: says ${w}`);
        if (said.includes(NOTE)) wrong.push(`${name}-${tag}: says the note of arguments written alone`);
        if (await page.run(`document.documentElement.scrollWidth > innerWidth`)) wrong.push(`${name}-${tag}: runs past the screen`);
      };
      /** Every block of code in the ask `at` drawn, and each line read whole: none runs past its block's side, where only a scroll finds it. */
      const whole = async (name, at) => {
        const codes = `[...(${at}).querySelectorAll('.rbk-code')].map((b) => [b, [...b.querySelectorAll('diffs-container')].flatMap((c) => [...(c.shadowRoot?.querySelectorAll('[data-code]') ?? [])])])`;
        await page.until(`(() => { const all = ${codes}; return all.length > 0 && all.every(([, c]) => c.length > 0); })()`, 15_000);
        const cut = await page.run(`${codes}.flatMap(([b, c]) => c.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => (b.textContent.trim().slice(0, 40) || 'a block') + ': ' + e.scrollWidth + ' in ' + e.clientWidth))`);
        for (const c of cut) wrong.push(`${name}-${tag}: cut off at its side, ${c}`);
        // Each word that fits a line of its own is on one, whole (`--output` never split after its dashes); what goes on
        // below a line starts past where any line does; no word is drawn above one before it, where `rm /a/long/old.csv`
        // reads as `rm old.csv`; and a line's words, as they are copied, are the ask's own.
        const misread = await page.run(`${codes}.flatMap(([b, c]) => c.flatMap((e) => {
          const bad = []; let starts = -Infinity, goesOn = Infinity;
          for (const l of e.querySelectorAll('[data-line]')) {
            if (l.innerText.trimEnd() !== l.textContent.trimEnd()) bad.push('reads ' + l.innerText);
            const s = getComputedStyle(l), room = l.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
            const probe = document.createElement('span'); probe.textContent = '0'.repeat(100); probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;text-indent:0'; l.append(probe);
            const ch = probe.getBoundingClientRect().width / 100; probe.remove();
            const marked = getComputedStyle(l, '::after').maskPosition, marks = l.hasAttribute('data-breaks') ? marked.split(',').map((m) => m.trim().split(' ').map(parseFloat)) : [], box = l.getBoundingClientRect();
            const ends = [];
            // A word may be drawn in several pieces: found in the line's words, then measured from its first to its last.
            let first, above, from = 0; const pieces = [], texts = document.createTreeWalker(l, NodeFilter.SHOW_TEXT);
            while (texts.nextNode()) { pieces.push([from, texts.currentNode]); from += texts.currentNode.data.length; }
            const pin = (at) => { const [start, n] = pieces.findLast(([s]) => s <= at); return [n, at - start]; };
            for (const m of l.textContent.matchAll(/\\S+/g)) {
              const r = document.createRange(), [n, last] = pin(m.index + m[0].length - 1); r.setStart(...pin(m.index)); r.setEnd(n, last + 1);
              const at = [...r.getClientRects()].filter((x) => x.width > 0);
              if (new Set(at.map((x) => Math.round(x.top))).size > 1 && m[0].length * ch <= room) bad.push('splits ' + m[0]);
              // Each of its rows but the last ends in a mark, just past what is drawn there.
              const rows = Map.groupBy(at, (x) => Math.round(x.top / 8)), tops = [...rows.keys()].sort((a, b) => a - b);
              for (const t of tops.slice(0, -1)) ends.push([Math.max(...rows.get(t).map((x) => x.right)) - box.left, rows.get(t)[0].top + rows.get(t)[0].height / 2 - box.top]);
              const named = /^[A-Za-z_]\\w*=(?=.)/.exec(m[0])?.[0].length;
              if (named && (m[0].length - named) * ch <= room) { r.setStart(...pin(m.index + named)); if (new Set([...r.getClientRects()].filter((x) => x.width > 0).map((x) => Math.round(x.top))).size > 1) bad.push('splits the value of ' + m[0]); }
              if (at.some((x) => x.top < above - 4)) bad.push('draws out of order ' + m[0]);
              above = Math.max(above ?? -Infinity, ...at.map((x) => x.top));
              for (const x of at) if (first === undefined) { first = x.top; if (first > l.getBoundingClientRect().top + 8) bad.push('leaves a row empty over ' + m[0]); starts = Math.max(starts, x.left); } else if (x.top > first + 4) goesOn = Math.min(goesOn, x.left);
            }
            if (marks.length !== ends.length || ends.some(([x, y], i) => Math.abs(marks[i][0] - x - 2) > 1 || Math.abs(marks[i][1] + 4.5 - y) > 2)) bad.push('marks ' + JSON.stringify(marks) + ' where words break at ' + JSON.stringify(ends) + ' in ' + l.textContent.trim().slice(0, 40));
            if (marks.some(([x]) => x + 9 > l.clientWidth - 8)) bad.push('draws a mark within 8px of its side');
            // Selected as a person would, it is the ask's own line (WebKit selects nothing in a shadow root from a script).
            const sel = l.getRootNode().getSelection?.() ?? getSelection(); sel.selectAllChildren(l); const copied = sel.toString(); sel.removeAllRanges();
            if ((copied || l.getRootNode().getSelection) && copied.trimEnd() !== l.textContent.trimEnd()) bad.push('copies ' + JSON.stringify(copied));
          }
          if (goesOn < starts + 4) bad.push('goes on where a line starts');
          return bad.map((x) => (b.querySelector('.rbk-t')?.textContent ?? 'a block') + ' ' + x);
        }))`);
        for (const m of misread) wrong.push(`${name}-${tag}: ${m}`);
      };
      const openAsk = async (id, says) => {
        const at = `document.querySelector('.main.akv[data-ask="${id}"]')`;
        await page.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs", ask: ${J(id)} } })`);
        await page.until(`(${at})?.innerText.includes(${J(says)})`, 15_000);
        return at;
      };
      const titled = (at, title) => `[...(${at}).querySelectorAll('*')].find((e) => !e.children.length && e.textContent.trim() === ${J(title)})`;
      for (const p of last ? [] : PLUGS) {
        const step = async (name, f) => f(name).catch((e) => wrong.push(`${name}-${tag}: ${String(e.message ?? e).slice(0, 300)}`));
        const fact = (scope) => `[...document.querySelectorAll('${scope} .um-int-tech dt')].find((d) => d.textContent === 'Triggers')?.nextElementSibling`;
        const open = async (scope) => {
          await page.until(`!!document.querySelector('${scope} .um-int-tech > .u-fold-t')`, 15_000);
          await page.run(`document.querySelector('${scope} .um-int-tech > .u-fold-t[aria-expanded=false]')?.click()`);
          await page.until(`!!(${fact(scope)})`, 5_000);
        };
        await step(`settings-${p.slug}`, async (name) => {
          await page.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: "integrations", path: ["plugins", ${J(p.manifest.id)}] } })`);
          await open(".us-page");
          await centre(page, fact(".us-page"));
          await check(name, fact(".us-page"), p);
          await shot(name);
        });
        await step(`confirm-${p.slug}`, async (name) => {
          if (!(await press(page, ".us-page", "Approve"))) throw new Error("no Approve");
          await open(".um-int-approve-cf");
          await centre(page, fact(".um-int-approve-cf"));
          await check(name, fact(".um-int-approve-cf"), p);
          await shot(name);
          await press(page, ".u-sheet", "Cancel");
          await page.until(`!document.querySelector('.u-sheet')`, 5_000);
        });
        await step(`ask-${p.slug}`, async (name) => {
          const at = await openAsk(asks[p.slug], "Technical details");
          await open(`.main.akv[data-ask="${asks[p.slug]}"]`);
          await shot(`${name}-top`);
          await centre(page, titled(at, p.title ?? "Triggers"));
          await shot(name);
          if (p.also) {
            await centre(page, titled(at, p.also));
            await shot(`${name}-${p.also.toLowerCase()}`);
          }
          await check(name, at, { ...p, says: [...p.says, ...(p.asks ?? [])] });
          for (const c of await page.run(`[...(${at}).querySelectorAll('.um-int-tech > .u-fold-b *')].filter((e) => e.clientWidth > 1 && e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent.trim().slice(0, 40) + ': ' + e.scrollWidth + ' in ' + e.clientWidth)`)) wrong.push(`${name}-${tag}: cut off at its side, ${c}`);
        });
      }
      const agentAsks = last ? [["ask-clears", clears, [`rm ${OLD}`, `echo --removed ${OLD}`, SPACED, NAMED]], ["ask-command", command, [COMMAND], "The command"], ["ask-probe", probe, [PROBE], "The probe it runs"]] : [["ask-agent", agents, ["for station in", 'tidewatch export --station "$station"', "tidewatch stations --count"]], ["ask-nested", nested, ["for station in stations:", "log.warning("]]];
      for (const [name, ask, says, title = "What it runs"] of agentAsks) {
        await (async () => {
          const at = await openAsk(ask, title);
          await centre(page, titled(at, title));
          await shot(name);
          await check(name, at, { says, never: [] });
          await whole(name, at);
          // The pair the mark is for, as a phone's line has it: each breaks after `archive/`, the one with a space too.
          // Chrome's alone: WebKit's letters are wider (7.2px to 7), and there `archive/` starts the next row in both.
          if (ask === clears && view === "phone" && page === app) {
            const broken = await page.run(`(() => { const lines = [...(${at}).querySelector('.rbk-code diffs-container').shadowRoot.querySelectorAll('[data-line]')]; const top = (l, i) => { const w = document.createTreeWalker(l, NodeFilter.SHOW_TEXT); let from = 0; while (w.nextNode()) { const n = w.currentNode; if (i < from + n.data.length) { const r = document.createRange(); r.setStart(n, i - from); r.setEnd(n, i - from + 1); return Math.round(r.getBoundingClientRect().top); } from += n.data.length; } }; return [0, 4].map((i) => { const l = lines[i], t = l.textContent, a = t.indexOf('archive/'); return [top(l, 3) === top(l, a + 7), top(l, a + 7) < top(l, t.indexOf('old.csv')), l.hasAttribute('data-breaks')]; }); })()`);
            if (J(broken) !== J([[true, true, true], [true, true, false]])) wrong.push(`${name}-${tag}: the two lines do not both break after archive/, the first alone marked: ${J(broken)}`);
          }
        })().catch((e) => wrong.push(`${name}-${tag}: ${String(e.message ?? e).slice(0, 300)}`));
      }
      // The same command on its card in the thread that asked, then the longest: as tall as it is, with no scroll of its
      // own, so its last words and the button that runs it are read together.
      for (const [name, from, says] of last ? [["card-command", carded, COMMAND], ["card-longest", longest, MOST]] : []) {
        await (async () => {
          const at = `[...document.querySelectorAll('.th:not([data-parked]) article.ask')].find((a) => a.querySelector('.rbk-code'))`;
          await page.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(from)} } })`);
          await page.until(`(${at})?.querySelector('.rbk-code diffs-container')?.shadowRoot?.querySelector('[data-word]') && [...document.querySelectorAll('.th:not([data-parked]) article.ask')].length === 1`, 20_000);
          const run = `[...(${at}).querySelectorAll('.pt .acts .btn')].find((b) => b.textContent.trim() === 'Run command')`;
          await page.run(name === "card-command" ? `(${at}).scrollIntoView({ block: 'center', behavior: 'instant' })` : `(${run}).scrollIntoView({ block: 'center', behavior: 'instant' })`);
          await shot(name);
          await check(name, at, { says: [says], never: [] });
          await whole(name, at);
          const held = await page.run(`(() => { const block = (${at}).querySelector('.rbk-code .pz-d'); return [block, ...block.querySelector('diffs-container').shadowRoot.querySelectorAll('pre,[data-code]')].filter((e) => e.scrollHeight > e.clientHeight + (e === block ? 0 : 1)).map((e) => e.scrollHeight + ' in ' + e.clientHeight); })()`);
          for (const h of held) wrong.push(`${name}-${tag}: scrolls inside itself, ${h}`);
          // Seen: on the screen, and nothing over it (the composer, the dock).
          const seen = await page.run(`(() => { const texts = document.createTreeWalker([...(${at}).querySelector('.rbk-code diffs-container').shadowRoot.querySelectorAll('[data-line]')].at(-1), NodeFilter.SHOW_TEXT); let end; while (texts.nextNode()) if (texts.currentNode.data.trim()) end = texts.currentNode; const r = document.createRange(); r.selectNodeContents(end); const w = [...r.getClientRects()].at(-1), b = (${run}).getBoundingClientRect(), card = ${at}; const clear = (x, y) => y > 0 && y < innerHeight && card.contains(document.elementFromPoint(x, y)); return [clear(w.right - 2, w.top + w.height / 2), clear(b.left + b.width / 2, b.top + b.height / 2)]; })()`);
          if (!seen.every(Boolean)) wrong.push(`${name}-${tag}: its last words and its button are not seen together: ${J(seen)}`);
        })().catch((e) => wrong.push(`${name}-${tag}: ${String(e.message ?? e).slice(0, 300)}`));
      }
    }
  } catch (e) {
    wrong.push(`${view}: ${String(e.stderr ?? "")} ${String(e.stack ?? e)}`.slice(0, 900));
  } finally {
    await safari?.close();
    await app.close();
  }
}
console.log(`shots: in ${out}`);
if (wrong.length) {
  console.log(`shots: wrong:\n  ${wrong.join("\n  ")}`);
  process.exitCode = 1;
}
