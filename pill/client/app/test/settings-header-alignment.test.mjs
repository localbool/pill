// Settings headers flush left (waves/active #27874, generalised to every page's bar in #32652): on the desktop frame (`html[data-u-at="desk"]`: a desktop, an
// iPad) every Settings page's bar (`.us-page`, a project's `.pjp`) holds the pane's own edges whatever the page's
// measure. A root page's name starts 16px from the pane's edge, on a reading page (General, Updates, a project) as on a
// wide one (Integrations, Places), so moving between them never moves the name; a pushed page's Back stands 8px from
// the pane's edge, its box a real target (32 under a mouse, 44 under a finger) and the name 4px after it (0 under a
// finger, whose box already leaves air). The column under the bar stays centred on its measure, the offline strip under
// the bar takes the bar's edges (put up by hand, `__pill.showSync`, on a root page and a pushed one: its words 16px from
// the pane's edge, its Try again 16px from the other), and the phone's bar (`html[data-u-at="phone"]`) is as it was: a
// root screen's name on the 16px edge, a pushed screen's Back on the edge and its name centred.
//
// Read from the files first, then drawn in a headless Chrome against a real hub (target/release/pill-hub and the
// stand-in node; CHROME set) at a desktop (1440x900, a mouse), a 16-inch laptop (1728x1080, a mouse), the 13-inch iPad
// Pro's landscape (1366x1024, a finger), a small iPad's landscape (1024x768, a finger), an iPad's portrait (834x1194, a
// finger) and a phone (390x844, a finger), in Ink and Paper.
//
// Pictures for the Step 3 visual audit, with the geometry each was taken at, when a folder is given:
//   SETTINGS_HEADER_SHOTS=<dir> node test/settings-header-alignment.test.mjs
//   node test/settings-header-alignment.test.mjs --shots <dir>

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { signInSeeded } from "./integrations-signed-in.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const source = (path) => readFileSync(resolve(here, "../src", path), "utf8");
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const HUB = resolve(here, "../../../target/release/pill-hub");

const SHOTS = (() => {
  const i = process.argv.indexOf("--shots");
  const dir = i > 0 ? process.argv[i + 1] : process.env.SETTINGS_HEADER_SHOTS;
  return dir ? resolve(dir) : "";
})();
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const geometry = {};

/** Every rule (or at-rule) in `css` whose selector names the phone's frame, whole with what it nests: each once. */
function phoneBlocks(css) {
  const out = new Map();
  const sel = 'html[data-u-at="phone"]';
  for (let i = css.indexOf(sel); i >= 0; i = css.indexOf(sel, i + 1)) {
    const open = css.indexOf("{", i);
    if (open < 0) break;
    let depth = 0;
    let end = open;
    for (; end < css.length; end++) {
      if (css[end] === "{") depth++;
      else if (css[end] === "}" && --depth === 0) break;
    }
    const start = Math.max(css.lastIndexOf("}", i), css.lastIndexOf("{", i), css.lastIndexOf(";", i)) + 1;
    out.set(start, css.slice(start, end + 1));
  }
  return [...out.values()];
}

test("the rules: desk-only, on every page's bar (Settings' among them), in unified.css and sync.css (never settings-lineless.css)", () => {
  const u = code(source("design/unified.css"));
  // Generalised from Settings' own pages (#27874) to every page's bar on the desktop frame (header alignment parity).
  assert.match(u, /html\[data-u-at="desk"\] \.u-bar \{\s*padding-inline: var\(--u-gutter\);\s*\}/);
  assert.match(
    u,
    /html\[data-u-at="desk"\] \.u-bar:has\(> \.u-bar-back\) \{\s*--u-bar-back-gap: 4px;\s*padding-inline-start: 8px;\s*padding-inline-end: var\(--u-gutter\);\s*\}/,
  );
  assert.match(u, /html\[data-u-at="desk"\] \.u-bar:has\(> \.u-bar-back\) > \.u-bar-back \{\s*margin-inline-end: calc\(var\(--u-bar-back-gap\) - 8px\);\s*\}/);
  // No Settings-only override is left: one rule for every page.
  assert.doesNotMatch(u, /:is\(\.us-page, \.pjp\) > \.u-bar/);
  // The kit's own bar outside the desktop frame keeps its measure's edges, and the column stays on --u-edge.
  assert.match(u, /\.u-bar \{[^}]*padding: 0 var\(--u-edge\);/);
  assert.match(u, /--u-edge: max\(var\(--u-gutter\), calc\(\(100% - var\(--u-measure\)\) \/ 2\)\);/);
  // Nothing of it reaches the phone's frame: no phone rule anywhere in the four sheets (every block, nested or not,
  // never only the first) closes Back to the name, overrides a Settings page's bar, or puts the offline strip on the
  // gutter. The phone's own bar (`html[data-u-at="phone"] .u-bar…`) and its Settings controls are its own.
  const s = code(source("shell/sync.css"));
  const sheets = { "design/unified.css": u, "design/settings2.css": code(source("design/settings2.css")), "design/settings-lineless.css": code(source("design/settings-lineless.css")), "shell/sync.css": s };
  for (const [file, css] of Object.entries(sheets)) {
    for (const block of phoneBlocks(css)) {
      assert.doesNotMatch(block, /--u-bar-back-gap|(?:\.us-page|\.pjp)\)?\s*>\s*\.u-bar\b|\.u-bar-back\s*\{[^}]*margin-inline-end|\.sy-off\s*\{[^}]*padding-inline:\s*var\(--u-gutter/, `${file}: ${block.trim().slice(0, 160)}`);
    }
  }
  assert.ok(phoneBlocks(u).length > 1, "unified.css: every phone block read, not the first alone");
  assert.match(s, /html\[data-u-at="desk"\] \.u-page>\.sy-off\{padding-inline:var\(--u-gutter,16px\)\}/);
  assert.doesNotMatch(s, /:is\(\.us-page,\.pjp\)>\.sy-off/);
  assert.match(s, /\.u-page>\.sy-off\{padding-inline:var\(--u-edge,var\(--u-gutter,16px\)\)\}/);
  assert.doesNotMatch(code(source("design/settings-lineless.css")), /\.u-bar/);
});

/** Where the shown Settings page's bar puts its parts, against the pane (the page's own box). */
const GEO = `(() => {
  const R = (e) => e.getBoundingClientRect();
  const r = (n) => Math.round(n * 10) / 10;
  const shown = (e) => !!e && e.getClientRects().length > 0;
  const pages = [...document.querySelectorAll(':is(.us-page, .pjp)')].filter(shown);
  const page = pages[pages.length - 1];
  if (!page) return null;
  const bar = page.querySelector(':scope > .u-bar');
  const t = bar?.querySelector('.u-bar-t');
  if (!t) return null;
  const back = bar.querySelector(':scope > .u-bar-back');
  const body = page.querySelector(':scope > .u-body');
  const col = body?.querySelector(':scope > .u-col');
  const off = page.querySelector(':scope > .sy-off');
  const offW = off?.querySelector('.sy-offw');
  const offB = off?.querySelector('.sy-offb');
  const P = R(page), B = R(bar), T = R(t);
  // The column: centred in what its scroller shows (a scrollbar's width aside), no wider than its measure.
  let colSides = null;
  if (col && body) {
    const b = R(body), c = R(col);
    colSides = [r(c.left - b.left), r(b.left + body.clientWidth - c.right), r(c.width)];
  }
  // The name's ink, not its box: a centred title's words, for the phone.
  const range = document.createRange();
  range.selectNodeContents(t);
  const ink = range.getBoundingClientRect();
  return {
    at: document.documentElement.dataset.uAt ?? null,
    coarse: matchMedia('(pointer: coarse)').matches,
    layout: page.dataset.layout,
    cls: page.className,
    title: t.textContent.trim(),
    titleL: r(T.left - P.left),
    back: shown(back) ? { l: r(R(back).left - P.left), w: r(R(back).width), h: r(R(back).height), gap: r(T.left - R(back).right) } : null,
    inkMidToBar: r(ink.left + ink.width / 2 - (B.left + B.width / 2)),
    clipped: t.scrollWidth > t.clientWidth + 1,
    barPad: [getComputedStyle(bar).paddingLeft, getComputedStyle(bar).paddingRight, getComputedStyle(bar).paddingTop],
    measure: getComputedStyle(page).getPropertyValue('--u-measure').trim(),
    colSides,
    offPad: off ? [getComputedStyle(off).paddingLeft, getComputedStyle(off).paddingRight] : null,
    // The offline strip as drawn (put up by hand): its box against the pane, its words' start and Try again's end.
    offLive: shown(off) ? { l: r(R(off).left - P.left), r: r(P.right - R(off).right), top: r(R(off).top - B.bottom), words: shown(offW) ? r(R(offW).left - P.left) : null, btnEnd: shown(offB) ? r(P.right - R(offB).right) : null } : null,
    overflowX: document.scrollingElement.scrollWidth > innerWidth + 1 || page.scrollWidth > page.clientWidth + 1 || bar.scrollWidth > bar.clientWidth + 1,
  };
})()`;
const TITLE = `(() => { const s = [...document.querySelectorAll(':is(.us-page, .pjp) > .u-bar .u-bar-t')].filter((e) => e.getClientRects().length); return s.length ? s[s.length - 1].textContent.trim() : ''; })()`;
const titled = (name) => `${TITLE} === ${J(name)}`;

const cmd = (hub, name, args) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
  } catch (e) {
    return { ok: false, error: String(e.stderr || e.message).slice(0, 300) };
  }
};
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((x) => x.row);

/** GitHub connected with a profile (Work), as a member makes it: the hub's own commands. */
function seedProfile(app) {
  const nodes = rows(app.hub, "node").filter((n) => !n.revoked && !n.sandbox);
  for (const [what, name, args] of [
    ["connect github", "integration.connect", { integration_id: "github", default_node: nodes[0]?.id }],
    ["github Work", "integration.profile_add", { integration_id: "github", name: "Work", account_label: "octo-work", capability_tier: "standard", git: { forge: "github", clone_mode: "ssh", prs_enabled: true } }],
  ]) {
    const o = cmd(app.hub, name, args);
    assert.ok(o?.ok !== false && o?.result?.ok !== false, `seed ${what}: ${J(o).slice(0, 300)}`);
  }
  // Signed in, as a member's profile is once checked: a new one starts unchecked (itm_01MA7KBN3MNKNZXSTJW38FBPSA).
  assert.deepEqual(signInSeeded(HUB, app.hub).refused, [], "seeded profiles signed in");
}

const VIEWS = [
  { view: "desktop", w: 1440, h: 900, finger: false },
  { view: "laptop-16", w: 1728, h: 1080, finger: false },
  { view: "ipad-pro-land", w: 1366, h: 1024, finger: true },
  { view: "ipad-land", w: 1024, h: 768, finger: true },
  { view: "ipad-port", w: 834, h: 1194, finger: true },
  { view: "phone", w: 390, h: 844, finger: true },
];

/**
 * The pages walked: root (no Back) and pushed (Back) on the desktop frame; the phone's own. `offline`: the offline
 * strip is put up on it too (a reading root page, whose --u-edge is far from the gutter, and a pushed one).
 */
function pages(project, phone) {
  // A project's page is a root page on the desktop frame (no Back there) and a pushed one on the phone (Back to Settings).
  const proj = { name: "project", hash: `#/settings/projects/${project}`, ready: `!!document.querySelector('.pjp > .u-bar .u-bar-t') && location.hash === ${J(`#/settings/projects/${project}`)}`, kind: phone ? "pushed" : "root" };
  const aws = { name: "aws", hash: "#/settings/integrations/aws", ready: titled("AWS"), kind: "pushed", offline: !phone };
  const general = { name: "general", hash: "#/settings/general", ready: titled("General"), kind: phone ? "pushed" : "root", offline: !phone };
  const integrations = { name: "integrations", hash: "#/settings/integrations", ready: titled("Integrations"), kind: phone ? "pushed" : "root" };
  if (phone) return [{ name: "settings", hash: "#/settings", ready: titled("Settings"), kind: "root" }, general, integrations, aws, proj];
  return [
    general,
    integrations,
    { name: "places", hash: "#/settings/places", ready: `${titled("Places")} && document.querySelectorAll('.us-page .nds li.ndr').length > 0`, kind: "root" },
    { name: "updates", hash: "#/settings/updates", ready: titled("Updates"), kind: "root" },
    proj,
    aws,
    { name: "machine", hash: null, ready: `!!document.querySelector('.us-page .us-col > section[data-sec-name="Machine"]')`, kind: "pushed" },
    { name: "profile", hash: "#/settings/integrations/github/work", ready: `/Work/.test(${TITLE})`, kind: "pushed" },
  ];
}

const near = (a, b, tol = 1) => Math.abs(a - b) <= tol;

for (const { view, w, h, finger } of VIEWS) {
  const phone = view === "phone";
  test(`${view} (${w}x${h}, ${finger ? "a finger" : "a mouse"}), Ink and Paper: ${phone ? "the phone's bar as it was" : "every Settings bar flush left, Back at 8, the column centred"}`, async (t) => {
    const app = await openApp({ width: w, height: h, plugins: true, hover: !finger, signal: t.signal });
    try {
      if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.until(`typeof __pill !== 'undefined' && !!__pill.the().status?.device`, 30_000);
      if (!phone) seedProfile(app);
      const project = app.world.projects[0];
      const bad = [];
      for (const mode of ["ink", "paper"]) {
        const look = mode === "ink" ? "dark" : "light";
        await app.send("Page.navigate", { url: "about:blank" });
        await wait(200);
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/settings` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.us-page')`, 30_000);
        assert.equal(await app.run(`matchMedia('(pointer: coarse)').matches`), finger, `${view}: the pointer`);
        let machine = null;
        const titleLs = [];
        for (const p of pages(project, phone)) {
          const at = `[${view} ${look} ${p.name}]`;
          const hash = p.name === "machine" ? (machine ? `#/settings/places/${machine}` : null) : p.hash;
          assert.ok(hash, `${at} no machine in Places to open`);
          await app.run(`(location.hash = ${J(hash)}, true)`);
          await app.until(p.ready, 20_000).catch((e) => assert.fail(`${at} not drawn: ${e.message} (title ${TITLE})`));
          await wait(700);
          const g = await app.run(GEO);
          assert.ok(g, `${at} no Settings bar`);
          geometry[`${view}-${look}-${p.name}`] = g;
          if (SHOTS) await app.shot(join(SHOTS, `${view}-${look}-${p.name}.png`));
          if (p.name === "places") machine = await app.run(`document.querySelector('.us-page .nds li.ndr')?.dataset.node ?? null`);
          if (g.overflowX) bad.push(`${at} runs sideways`);
          if (phone) {
            if (g.at !== "phone") bad.push(`${at} not the phone's frame: ${g.at}`);
            if (p.kind === "root") {
              if (!near(g.titleL, 16)) bad.push(`${at} the name off the 16 edge: ${J(g)}`);
            } else {
              if (!g.back) bad.push(`${at} no Back on a pushed screen`);
              else if (!near(g.back.l, 0) || g.back.w < 44 || g.back.h < 44) bad.push(`${at} Back off the edge or small: ${J(g.back)}`);
              if (!g.clipped && !near(g.inkMidToBar, 0, 2)) bad.push(`${at} the name not centred: ${g.inkMidToBar}`);
            }
            if (parseFloat(g.barPad[2]) < 4) bad.push(`${at} the bar's top lost its safe area: ${g.barPad[2]}`);
            continue;
          }
          if (g.at !== "desk") bad.push(`${at} not the desktop frame: ${g.at}`);
          if (g.offPad && g.offPad.join(" ") !== "16px 16px") bad.push(`${at} the offline strip's edges: ${g.offPad}`);
          if (p.offline) {
            // Offline, put up by hand: the strip drawn right under the bar, the pane's full width, on the bar's edges.
            await app.run(`window.__pill.showSync(${J({ phase: "offline", initial: false })}).then(() => true)`);
            const o = await app.until(`(() => { const g = ${GEO}; return g?.offLive ? g : null; })()`, 5_000).catch(() => null);
            if (!o) bad.push(`${at} no offline strip drawn under the bar`);
            else {
              geometry[`${view}-${look}-${p.name}-offline`] = o;
              if (SHOTS) await app.shot(join(SHOTS, `${view}-${look}-${p.name}-offline.png`));
              const v = o.offLive;
              if (o.offPad.join(" ") !== "16px 16px") bad.push(`${at} offline: the strip's padding ${o.offPad}, not 16px 16px`);
              if (!near(v.l, 0) || !near(v.r, 0)) bad.push(`${at} offline: the strip not the pane's width: ${J(v)}`);
              if (!near(v.top, 0)) bad.push(`${at} offline: the strip not right under the bar: ${J(v)}`);
              if (v.words === null || !near(v.words, 16)) bad.push(`${at} offline: the words ${v.words} from the pane's edge, not 16`);
              if (v.btnEnd === null || !near(v.btnEnd, 16)) bad.push(`${at} offline: Try again ${v.btnEnd} from the pane's end, not 16`);
              if (o.overflowX) bad.push(`${at} offline: runs sideways`);
            }
            await app.run(`window.__pill.showSync(null).then(() => true)`);
            await app.until(`(() => { const g = ${GEO}; return !!g && !g.offLive; })()`, 5_000).catch(() => bad.push(`${at} offline: the strip stayed up`));
          }
          if (p.kind === "root") {
            if (g.back) bad.push(`${at} a Back on a root page: ${J(g.back)}`);
            if (!near(g.titleL, 16)) bad.push(`${at} the name ${g.titleL} from the pane's edge, not 16`);
            titleLs.push(g.titleL);
          } else {
            if (!g.back) {
              bad.push(`${at} no Back on a pushed page`);
              continue;
            }
            const box = finger ? 44 : 32;
            const gap = finger ? 0 : 4;
            if (!near(g.back.l, 8)) bad.push(`${at} Back ${g.back.l} from the pane's edge, not 8`);
            if (!near(g.back.w, box) || !near(g.back.h, box)) bad.push(`${at} Back's box ${g.back.w}x${g.back.h}, not ${box}`);
            if (!near(g.back.gap, gap)) bad.push(`${at} Back to the name ${g.back.gap}, not ${gap}`);
          }
          if (g.barPad[1] !== "16px") bad.push(`${at} the bar's end ${g.barPad[1]}, not 16px`);
          if (g.colSides) {
            const [l, rt, cw] = g.colSides;
            if (!near(l, rt)) bad.push(`${at} the column off centre: ${l} | ${rt}`);
            const max = parseFloat(g.measure) + 32;
            if (/px$/.test(g.measure) && cw > max + 1) bad.push(`${at} the column wider than its measure: ${cw} > ${max}`);
          }
        }
        if (!phone && new Set(titleLs).size > 1) bad.push(`[${view} ${look}] the name jumps between root pages: ${J(titleLs)}`);
      }
      assert.deepEqual(bad, [], bad.join("\n"));
    } finally {
      await app.close();
      if (SHOTS) writeFileSync(join(SHOTS, "geometry.json"), J(geometry, null, 1));
    }
  });
}
