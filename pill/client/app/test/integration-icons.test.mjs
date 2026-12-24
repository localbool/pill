// Integration icons in threads (itm_01MACQTRT9PTGDTZGV5QCTKVWQ): a custom plugin's own icon (`icon_svg`) is read as
// data under the built-ins' allowlist (settings/integrations/iconParse.ts), never as HTML, and refused whole on
// anything outside it; an action line leads with the icon of the integration it used (thread/integrationIcon.ts): what
// the node said first, else what a transcript from before names in its tool, else none (the line keeps its own); and
// the node's word reaches a line and a subagent's step (thread/blocks.ts).

// No code here drives a browser, starts a hub or runs the layout lint, so CI's browser-free list
// (tools/list-unit-tests.mjs) runs it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SYNC_FRAMES, load, loadMany } from "./ts.mjs";

const [P, I, G] = await loadMany(["settings/integrations/iconParse", "thread/integrationIcon", "settings/integrations/icons.gen"]);
const B = await load("thread/blocks", SYNC_FRAMES);

const CIRCLE = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/></svg>';

/** The member's plugins as Thread.tsx asks them: the first whose id matches, its icon. `asked` counts the asks. */
const pluginsOf = (icons, asked = []) => (matches) => {
  asked.push(true);
  for (const [id, svg] of Object.entries(icons)) if (matches(id)) return svg;
  return undefined;
};

test("a plugin's icon is read as data: its shapes, its own grid, its own colours", () => {
  assert.deepEqual(P.parsePluginIcon(CIRCLE), { attrs: {}, nodes: [["circle", { cx: "12", cy: "12", r: "9" }]] });
  // An editor's own words around it: a declaration, a comment, a title, ids, classes, a size.
  const drawn = `<?xml version="1.0" encoding="UTF-8"?>
<!-- drawn by hand -->
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" width="16" height="16" viewBox="0 0 16 16" fill="#000" id="logo" class="x">
  <title>Desk</title>
  <g stroke="currentColor" stroke-width="1.5" id="layer"><path d="M2 2h12v12H2z" fill='none'/></g>
  <rect x="4" y="4" width="8" height="8" rx="1" fill="transparent" data-name="r"/>
</svg>`;
  const def = P.parsePluginIcon(drawn);
  assert.equal(def.viewBox, "0 0 16 16", "its own grid kept");
  assert.deepEqual(def.attrs, { fill: "#000" }, "its own colour, kept");
  assert.deepEqual(def.nodes, [
    ["path", { stroke: "currentColor", "stroke-width": "1.5", d: "M2 2h12v12H2z", fill: "none" }],
    ["rect", { x: "4", y: "4", width: "8", height: "8", rx: "1", fill: "none" }],
  ]);
  // No viewBox: its width and height make one; neither: the built-ins' 24.
  assert.equal(P.parsePluginIcon('<svg width="32" height="32"><path d="M0 0h32"/></svg>').viewBox, "0 0 32 32");
  assert.equal(P.parsePluginIcon('<svg><path d="M0 0h24"/></svg>').viewBox, undefined);
  // An editor's own forms: a size in px, `currentcolor` in any case.
  const editor = P.parsePluginIcon('<svg width="20px" height="20px"><path d="M0 0h20" stroke="CurrentColor" fill="None"/></svg>');
  assert.equal(editor.viewBox, "0 0 20 20");
  assert.deepEqual(editor.nodes[0][1], { d: "M0 0h20", stroke: "currentColor", fill: "none" });
  assert.equal(P.parsePluginIcon('<svg width="2em"><path d="M0 0"/></svg>'), null, "a size in another unit");
  // Read once: the same text is the same answer.
  assert.equal(P.parsePluginIcon(drawn), def);
});

test("a full-colour brand mark keeps its colours: hex and numeric rgb()/rgba() fills and strokes", () => {
  const brand = `<svg viewBox="0 0 32 32">
  <path d="M4 4h12v12H4z" fill="#F38020"/>
  <path d="M16 4h12v12H16z" fill="#FAAE40" stroke="#635BFFcc" stroke-width="1"/>
  <circle cx="10" cy="22" r="6" fill="rgb(62, 207, 142)"/>
  <rect x="16" y="16" width="12" height="12" fill="rgba(0,0,0,0.5)" stroke="currentColor"/>
  <ellipse cx="22" cy="22" rx="2" ry="3" fill="#fff"/>
</svg>`;
  const def = P.parsePluginIcon(brand);
  assert.ok(def, "read");
  assert.equal(def.viewBox, "0 0 32 32");
  assert.deepEqual(def.nodes.map(([, a]) => [a.fill, a.stroke]), [
    ["#F38020", undefined],
    ["#FAAE40", "#635BFFcc"],
    ["rgb(62, 207, 142)", undefined],
    ["rgba(0,0,0,0.5)", "currentColor"],
    ["#fff", undefined],
  ]);
  for (const v of ["#F38020", "#0a0b", "#635BFFcc", "rgb(1,2,3)", "rgba(1,2,3,.4)", "rgba(1, 2, 3, 1)", "currentColor", "none"]) assert.ok(P.PAINT.test(v), v);
  // The roster's spelling alone: an editor's `currentcolor` or `NONE` is read as it (above), never kept as written.
  for (const v of ["currentcolor", "NONE"]) assert.ok(!P.PAINT.test(v), v);
  for (const v of ["url(#g)", "var(--x)", "javascript:alert(1)", "red", "black", "inherit", "context-fill", "#12", "#1234567", "rgb(1,2)", "rgb(10% 20% 30% / 50%)", "hsl(0,0%,0%)", "rgb(1,2,3);fill:red"]) {
    assert.ok(!P.PAINT.test(v), v);
    assert.equal(P.parsePluginIcon(`<svg viewBox="0 0 24 24"><path d="M0 0h24" fill="${v}"/></svg>`), null, v);
  }
});

test("a plugin's icon with anything but shapes is refused whole, never drawn in part", () => {
  const refused = [
    "",
    "   ",
    "not an svg",
    '<svg viewBox="0 0 24 24"><script>alert(1)</script><path d="M0 0"/></svg>',
    '<svg viewBox="0 0 24 24" onload="alert(1)"><path d="M0 0"/></svg>',
    '<svg viewBox="0 0 24 24"><path d="M0 0" onclick="x()"/></svg>',
    '<svg viewBox="0 0 24 24"><foreignObject><div/></foreignObject></svg>',
    '<svg viewBox="0 0 24 24"><image href="https://example.com/x.png"/></svg>',
    '<svg viewBox="0 0 24 24"><use href="#a"/></svg>',
    '<svg viewBox="0 0 24 24"><a href="javascript:alert(1)"><path d="M0 0"/></a></svg>',
    '<svg viewBox="0 0 24 24"><style>*{fill:red}</style><path d="M0 0"/></svg>',
    '<svg viewBox="0 0 24 24"><path d="M0 0" style="fill:red"/></svg>',
    '<svg viewBox="0 0 24 24"><path d="M0 0" fill="url(#g)"/></svg>',
    '<svg viewBox="0 0 24 24"><path d="M0 0" fill="var(--x)"/></svg>',
    '<svg viewBox="0 0 24 24"><path d="M0 0" stroke="javascript:alert(1)"/></svg>',
    '<svg viewBox="0 0 24 24"><path d="M0 0" fill="red"/></svg>',
    '<!DOCTYPE svg [<!ENTITY x "y">]><svg viewBox="0 0 24 24"><path d="M0 0"/></svg>',
    '<svg viewBox="0 0 24 24"><path d="M0 0&#x3c;"/></svg>',
    '<svg viewBox="0 0 24 24"><text>hi</text></svg>',
    '<svg viewBox="0 0 24 24"><g opacity="0.5"><path d="M0 0"/></g></svg>',
    '<svg viewBox="0 0 24 24"><title><script/></title><path d="M0 0"/></svg>',
    '<svg viewBox="0 0 24 24"><path d="M0 0" __proto__="x"/></svg>',
    '<svg viewBox="0 0 24 24"></svg>',
    '<svg viewBox="0 0 24 24"><path d="M0 0"/>',
    '<svg viewBox="0 0 24 24"><path d="M0 0"/></svg><svg/>',
    '<svg viewBox="0 0 0 24"><path d="M0 0"/></svg>',
    '<svg viewBox="a b c d"><path d="M0 0"/></svg>',
    `<svg viewBox="0 0 24 24">${'<path d="M0 0"/>'.repeat(600)}</svg>`,
  ];
  for (const svg of refused) assert.equal(P.parsePluginIcon(svg), null, svg.slice(0, 80));
  assert.equal(P.parsePluginIcon(undefined), null);
  assert.equal(P.parsePluginIcon(null), null);
});

test("an action leads with the icon of the integration the node said it used", () => {
  const none = () => undefined;
  assert.equal(I.resolveActionIntegrationIcon({ integration: "cloudflare" }, none), G.INTEGRATION_ICONS.cloudflare);
  assert.equal(I.resolveActionIntegrationIcon({ integration: "dev.pill.GitHub" }, none), G.INTEGRATION_ICONS.github);
  // A custom plugin's own icon, asked for by its id; one with none, or one refused, shows none (the plug stays).
  const asked = [];
  const plugins = pluginsOf({ "com.example.desk": CIRCLE, "com.example.plain": undefined, "com.example.bad": "<svg><script/></svg>" }, asked);
  assert.deepEqual(I.resolveActionIntegrationIcon({ integration: "com.example.desk" }, plugins), P.parsePluginIcon(CIRCLE));
  assert.equal(I.resolveActionIntegrationIcon({ integration: "com.example.plain" }, plugins), null);
  assert.equal(I.resolveActionIntegrationIcon({ integration: "com.example.bad" }, plugins), null);
  asked.length = 0;
  I.resolveActionIntegrationIcon({ integration: "stripe" }, plugins);
  assert.deepEqual(asked, [], "a built-in never asks for the member's plugins");
  // What the node said stands: its tool is not read again.
  assert.equal(I.resolveActionIntegrationIcon({ integration: "com.example.plain", toolId: "mcp:github:search" }, plugins), null);
});

test("a transcript from before is read by its tool: a built-in's server, AppDrop's tools, else none", () => {
  const none = () => undefined;
  const icon = (toolId) => I.resolveActionIntegrationIcon({ toolId }, none);
  assert.equal(icon("mcp:better-stack:query"), G.INTEGRATION_ICONS["better-stack"]);
  assert.equal(icon("mcp:betterstack:query"), G.INTEGRATION_ICONS["better-stack"], "its `-` left out");
  assert.equal(icon("mcp:better_stack:query"), G.INTEGRATION_ICONS["better-stack"], "a `_` for its `-`");
  assert.equal(icon("mcp:stripe_live:balance"), G.INTEGRATION_ICONS.stripe, "a profile's server");
  assert.equal(icon("mcp__exa__web_search_exa"), G.INTEGRATION_ICONS.exa);
  assert.equal(icon("perplexity: perplexity_search"), G.INTEGRATION_ICONS.perplexity, "a subagent's step names its server so");
  assert.equal(icon("integration_appdrop_publish"), G.INTEGRATION_ICONS.appdrop);
  assert.equal(icon("pill.integration_appdrop_drops"), G.INTEGRATION_ICONS.appdrop);
  for (const t of ["mcp:docs:search", "mcp:pill:board_read", "mcp:pill_cua:click", "integration_exec", "read_file", "exec", "", undefined]) {
    assert.equal(icon(t), null, String(t));
  }
  // A server of the member's own plugin, by the name the hub gives it (`.` made `-`), a harness's `_` for its `-`, and
  // a profile's server after it; a hand-added server of another name finds none.
  const desk = pluginsOf({ "com.example.desk": CIRCLE, "com.example.other": undefined });
  for (const t of ["mcp:com-example-desk:forecast", "mcp__com_example_desk__forecast", "com-example-desk: forecast", "mcp:com-example-desk_work:forecast", "mcp:com.example.desk:forecast"]) {
    assert.deepEqual(I.resolveActionIntegrationIcon({ toolId: t }, desk), P.parsePluginIcon(CIRCLE), t);
  }
  for (const t of ["mcp:com-example-other:x", "mcp:desk:forecast", "mcp:example-desk:x"]) assert.equal(I.resolveActionIntegrationIcon({ toolId: t }, desk), null, t);
  assert.equal(I.serverNameOf("Com.Example.Desk"), "com-example-desk");
  assert.equal(I.serverNameOf(".hidden.desk"), "hidden-desk");
});

const act = (seq, block, label, state, more = {}) => ({ seq, at: seq, block, ...(state === "running" ? { open: true } : {}), entry: { kind: "action", label, state, ...more } });

test("the integration the node said reaches a line, is let go when it says it no more, and reaches a subagent's step", () => {
  assert.deepEqual(B.actionMeta({ category: "integration", tool_id: "integration_exec", integration: "cloudflare" }), { category: "integration", toolId: "integration_exec", integration: "cloudflare" });
  assert.deepEqual(B.actionMeta({ integration: "<svg>" }), {}, "only an id is read");
  assert.equal(B.readIntegration(" com.example.desk "), "com.example.desk");
  for (const bad of ["", "  ", "a b", "x".repeat(129), 7, null]) assert.equal(B.readIntegration(bad), undefined, String(bad));

  const items = (pieces) =>
    B.read(pieces)
      .filter((t) => t.kind === "ag")
      .flatMap((t) => t.blocks.filter((b) => b.kind === "work").flatMap((b) => b.items.filter((i) => i.kind === "action")));
  const start = { seq: 1, at: 1, block: 0, turn: { mark: "started", harness: "claude-code", model: "opus" } };
  const running = act(2, 3, "Using an integration", "running", { category: "integration", tool_id: "integration_exec", integration: "cloudflare" });
  const said = items([start, running]);
  assert.ok(said.some((i) => i.integration === "cloudflare"), JSON.stringify(said));
  const again = act(4, 3, "Used an integration", "done", { category: "integration", tool_id: "integration_exec" });
  const after = items([start, running, again]);
  assert.ok(after.length && after.every((i) => i.integration === undefined), JSON.stringify(after));

  const rows = B.traceRows(
    [
      { kind: "tool_call", callId: "c1", label: "Used Cloudflare", tool: "cloudflare: zones", category: "integration", integration: "cloudflare", at: 1 },
      { kind: "tool_call", callId: "c2", label: "Read a file", tool: "readFile", at: 2 },
    ],
    null,
  );
  assert.equal(rows[0].integration, "cloudflare");
  assert.equal(rows[1].integration, undefined);
});

test("one paint allowlist: the roster, the client's parser, the integrations audit and the plugin tests say it alike", () => {
  const pill = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  const read = (path) => readFileSync(resolve(pill, path), "utf8");
  const js = (path, name) => new RegExp(`${name} = (/\\^\\(\\?:none\\|currentColor[^\\n]*/);`).exec(read(path))?.[1];
  const rust = (path) => /Regex::new\(r"(\^\(\?:none\|currentColor[^"]*)"\)/.exec(read(path))?.[1];
  const roster = js("client/app/tools/gen-integrations-roster.mjs", "export const PAINT");
  assert.ok(roster, "the roster's PAINT");
  assert.equal(js("client/app/src/settings/integrations/iconParse.ts", "export const PAINT"), roster);
  assert.equal(js("scripts/audit-integrations.mjs", "const SVG_PAINT"), roster);
  // The Rust tests' hex class reads `A-Fa-f`: the same set.
  for (const path of ["crates/plugin/tests/integration_manifest.rs", "crates/plugin/tests/legal_global.rs"]) {
    assert.equal(`/${rust(path)?.replaceAll("A-Fa-f", "a-fA-F")}/`, roster, path);
  }
  assert.equal(P.PAINT.source, roster.slice(1, -1));
});

test("one size limit for an icon: the client's, the hub's and the manifest check's", () => {
  const pill = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  const read = (path) => readFileSync(resolve(pill, path), "utf8");
  assert.equal(P.PLUGIN_ICON_MOST, 8 * 1024);
  assert.match(read("crates/proto/src/integrations_exec.rs"), /pub const PLUGIN_ICON_MOST: usize = 8 \* 1024;/);
  assert.match(read("crates/plugin/src/integration.rs"), /pub const ICON_MOST: u64 = 8 \* 1024;/);
});
