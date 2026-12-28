// Pill Pal avatars: the traits (one bot per role, handle and hue, every time; no two handles alike;
// no blush; the seven harness marks, Antigravity wearing Gemini's), the engine in a chunk of its own,
// and the avatar on the page: the agent card's bot live in 3D in the dark and the light, one WebGL
// context for the live stages and the stills, nothing piling up on the GPU, the capsule kept where
// there is no WebGL, and not one console error or warning on the way. A phone's width and a thread's
// live updates are in pillpal-card.test.mjs; the stage's motion (cursor, drag, harness, clips,
// reduced motion) in pillpal-live.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";
import { openApp } from "./browser.mjs";
import { COUNT, LIVE, board, card, drawn, mouse, reopen, sleep, troubles } from "./pillpal.mjs";

// The Pill Pals are drawn only on a hub without capsules (`craft/which.ts`): the demo's is told to leave those out.
process.env.PILL_DEMO_HUB_ENV = JSON.stringify({ PILL_HUB_FEATURES: "-capsules" });

const here = dirname(fileURLToPath(import.meta.url));
const { palTraits, palSeedOf, hueColours, SLOTS, violation, COLOURS, HIVE_COLOURS } = await load("board/pillPal/traits");
const { harnessMark, haloHex, HARNESS_IDS } = await load("board/pillPal/icons");

test("traits: the same (role, handle, hue, harness) is the same bot; another handle is another bot", () => {
  const a = palTraits({ role: "workhorse", handle: "workhorse-k3", hue: 4, harness: "codex" });
  const b = palTraits({ role: "workhorse", handle: "workhorse-k3", hue: 4, harness: "codex" });
  assert.deepEqual(a, b);
  assert.match(a.code, /^PP-[0-9A-Z]{6,}$/);
  const codes = new Set();
  for (let i = 0; i < 80; i++) codes.add(palTraits({ role: "workhorse", handle: `workhorse-${i.toString(36)}x`, hue: i % 10 }).code);
  assert.equal(codes.size, 80, "80 handles, 80 bots");
  // Five ops agents never collapse onto one hat.
  const hats = new Set(["a", "b", "c", "d", "e"].map((x) => palTraits({ role: "ops", handle: `ops-${x}1`, hue: 3 }).combo.head));
  assert.ok(hats.size >= 3, JSON.stringify([...hats]));
  // Every slot varies across handles: colour, accent, finish, seam, shape, headwear, eyewear, expression, body.
  for (const s of SLOTS) {
    const seen = new Set();
    for (let i = 0; i < 300; i++) seen.add(palTraits({ role: "qa", handle: `qa-${i}`, hue: i % 10 }).combo[s.key]);
    assert.ok(seen.size >= Math.min(3, s.options.length), `${s.key}: ${[...seen]}`);
  }
  // Crown and wizard come out of the hash too, and never break a cuteness rule.
  const heads = new Set();
  for (let i = 0; i < 2000; i++) {
    const t = palTraits({ role: "r", handle: `r-${i}`, hue: i % 10 });
    heads.add(t.combo.head);
    assert.equal(violation(t.combo), null, JSON.stringify(t.combo));
  }
  assert.ok(heads.has("crown") && heads.has("wizard"), [...heads].join());
});

test("traits: the body colour follows the agent's hue; Hive and a bare Workhorse are the heroes", () => {
  const sets = [];
  for (let hue = 0; hue < 10; hue++) {
    const allowed = hueColours(hue);
    assert.equal(allowed.length, 3);
    for (const id of allowed) assert.ok(COLOURS.some((c) => c.id === id), id);
    sets.push(allowed.join());
    for (let i = 0; i < 40; i++) assert.ok(allowed.includes(palTraits({ role: "dev", handle: `dev-${i}`, hue }).combo.colour));
  }
  assert.ok(new Set(sets).size >= 6, sets.join(" | "));
  assert.equal(palTraits({ role: "hive", handle: "hive-01", hue: 2 }).code, "PP-HIVE");
  assert.equal(palTraits({ role: "workhorse" }).code, "PP-WORK");
  assert.notEqual(palTraits({ role: "workhorse", handle: "workhorse-a1", hue: 1 }).code, "PP-WORK");
  // A seed overrides the hash.
  assert.equal(palTraits({ role: "a", handle: "a-1", seed: "s" }).code, palTraits({ role: "b", handle: "b-9", seed: "s" }).code);
});

test("traits: each project's Hive is its own, still crowned, still cute; a bare Hive is the hero", () => {
  const seen = new Set();
  const colours = new Set();
  for (let i = 0; i < 60; i++) {
    const a = palTraits({ role: "hive", seed: `pj-${i}`, harness: "claude-code" });
    const b = palTraits({ role: "hive", seed: `pj-${i}`, harness: "claude-code" });
    assert.equal(a.code, b.code, "the same project, the same Hive");
    assert.equal(a.combo.head, "crown");
    assert.ok(HIVE_COLOURS.includes(a.combo.colour), a.combo.colour);
    assert.equal(violation(a.combo), null, a.code);
    assert.notEqual(a.code, "PP-HIVE");
    seen.add(a.code);
    colours.add(a.combo.colour);
  }
  assert.ok(seen.size >= 50, `${seen.size} distinct Hives of 60`);
  assert.ok(colours.size >= 10, `${colours.size} colours`);
  assert.equal(palTraits({ role: "hive" }).code, "PP-HIVE");
  assert.equal(palTraits({ role: "hive", handle: "hive-01" }).code, "PP-HIVE");
});

test("traits: helpers a Hive lead spawned keep the crown but never wear their lead's pal or each other's", () => {
  for (let i = 0; i < 40; i++) {
    const project = `pj-${i}`;
    const leadSeed = palSeedOf({ project, handle: "hive-01" }, "hive");
    assert.equal(leadSeed, project, "a project's lead Hive is the project's own");
    const lead = palTraits({ role: "hive", seed: leadSeed });
    const helpers = ["hive-k3", "hive-p9", "hive-z2"].map((handle, n) =>
      palTraits({ role: "hive", seed: palSeedOf({ project, handle, id: `th-${n}`, parent: { thread: "th-lead", as: "helper" } }, "hive") }),
    );
    const codes = new Set([lead.code, ...helpers.map((h) => h.code)]);
    assert.equal(codes.size, 4, `project ${project}: lead and three helpers are four pals`);
    for (const h of helpers) {
      assert.equal(h.combo.head, "crown");
      assert.ok(HIVE_COLOURS.includes(h.combo.colour), h.combo.colour);
      assert.notEqual(h.combo.colour, lead.combo.colour, "a helper never wears its lead's colour");
      assert.equal(violation(h.combo), null, h.code);
    }
    // The same helper is the same pal every time.
    const again = palSeedOf({ project, handle: "hive-k3", parent: { thread: "th-lead" } }, "hive");
    assert.equal(palTraits({ role: "hive", seed: again }).code, helpers[0].code);
  }
  assert.equal(palSeedOf({ project: "pj", handle: "workhorse-a1", parent: { thread: "x" } }, "workhorse"), undefined);
  assert.equal(palSeedOf({ handle: "hive-01" }, "hive"), undefined);
  assert.equal(palSeedOf({ handle: "hive-01" }, "hive", "pj-fallback"), "pj-fallback");
});

test("traits: no blush on any Pill Pal", () => {
  for (const s of SLOTS) {
    assert.doesNotMatch(s.key, /blush|cheek/i);
    for (const o of s.options) assert.doesNotMatch(`${o.id} ${o.name}`, /blush|cheek/i);
  }
  for (const f of ["pal.js", "anim.js", "engine.js", "live.js", "Stage.tsx", "traits.ts", "icons.ts"]) assert.doesNotMatch(readFileSync(resolve(here, "../src/board/pillPal", f), "utf8"), /blush|cheek/i, f);
});

test("harness marks: seven, Antigravity wears Gemini's, an unknown harness wears none", () => {
  assert.deepEqual([...HARNESS_IDS].sort(), ["claude", "codex", "codex-security", "gemini", "muse", "opencode", "pi"]);
  const want = {
    claude: ["claude", "claude-code", "Claude Code", "claude_code", "claudeAgent", "anthropic"],
    codex: ["codex", "Codex", "ChatGPT", "chatgpt", "codex-cu", "openai", "gpt-6.1-terra"],
    "codex-security": ["codex-security", "codex_security", "codexsecurity", "Codex Security", "codex-security@0.13.0"],
    gemini: ["gemini", "antigravity", "Antigravity", "acp.gemini", "ag/gemini-4-neon-high", "google", "gemini-cli"],
    opencode: ["opencode", "OpenCode", "open-code"],
    muse: ["muse", "Muse Code", "muse-code", "meta"],
    pi: ["pi", "Pi", " pi ", "pi-coding-agent", "pi_coding_agent", "picodingagent", "pi-agent", "pi_agent", "piagent", "Pi Coding Agent"],
  };
  // The harness before the model it runs.
  want.opencode.push("opencode-gemini", "OpenCode (Gemini 3)", "open code gpt-5");
  want.gemini.push("ag/claude-sonnet");
  // Pi running a model is Pi's mark, never the model's.
  want.pi.push("pi/claude-sonnet-4", "pi (gpt-5)", "pi-gemini", "pi@work", "pi:codex", "pi_muse");
  for (const [mark, names] of Object.entries(want)) for (const n of names) assert.equal(harnessMark(n), mark, n);
  for (const n of ["", null, undefined, "amp", "api", "pill", "pill-router", "copilot", "pip", "piper", "alpine", "pinecone", "spi"]) assert.equal(harnessMark(n), null, String(n));
  assert.equal(haloHex("pi", "dark"), "#F1BE58");
  assert.equal(haloHex("pi", "light"), "#D99B26");
  assert.equal(palTraits({ role: "w", handle: "w-1", harness: "pi" }).harness, "pi");
  assert.equal(palTraits({ role: "w", handle: "w-1", harness: "antigravity" }).harness, "gemini");
  assert.equal(palTraits({ role: "w", handle: "w-1" }).harness, null);
});

test("the engine is its own chunk, three vendored with its licence", () => {
  const dist = resolve(here, "../dist");
  const html = readFileSync(resolve(dist, "index.html"), "utf8");
  const entry = html.match(/<script[^>]+src="\/?([^"]+\.js)"/)?.[1];
  assert.ok(entry, "the entry script");
  const marker = "RE_Direct_Toon";
  assert.ok(!readFileSync(resolve(dist, entry), "utf8").includes(marker), "the entry carries no Pill Pal engine");
  const assets = readdirSync(resolve(dist, "assets")).filter((f) => f.endsWith(".js"));
  const holders = assets.filter((f) => readFileSync(resolve(dist, "assets", f), "utf8").includes(marker));
  // The engine is the one chunk with Pill Pal's own words beside three; the only other three is the deliverable 3D
  // adapter's own (`import("three")`, DL-2C registers it at startup), its own chunk too, read only when a model opens.
  const engine = holders.filter((f) => readFileSync(resolve(dist, "assets", f), "utf8").includes("split-warm"));
  assert.equal(engine.length, 1, holders.join());
  assert.deepEqual(holders.filter((f) => !engine.includes(f) && !/^three\.module-/.test(f)), [], holders.join());
  const statics = new Set([...html.matchAll(/(?:src|href)="\/?assets\/([^"]+)"/g)].map((m) => m[1]));
  for (const h of holders) assert.ok(!statics.has(h), `${h}: not preloaded with the page`);
  assert.match(readFileSync(resolve(here, "../src/board/pillPal/vendor/LICENSE"), "utf8"), /MIT License/);
  assert.match(readFileSync(resolve(here, "../src/board/pillPal/vendor/three.core.js"), "utf8").slice(0, 400), /REVISION = '187'/);
});


test("the agent card's Pill Pal: live 3D in the dark and the light, one WebGL context for the stage and the stills, nothing left on the GPU, the capsule without WebGL", async (t) => {
  const app = await openApp({ webgl: true, signal: t.signal });
  try {
    await app.listen();
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: COUNT + "\n" + LIVE });
    await reopen(app);
    const project = app.world.projects[0];
    await board(app, project);

    const handle = await card(app, 0);
    // The board-post ring is the words colour of the mode, never the signal orange; a mode switch retints it.
    const ring = `__pillStage.pose(document.querySelector('.ab-card[data-open] .pps canvas.pps-cv'))?.ring ?? null`;
    await app.until(`${ring} === '#F4F4F1'`, 20_000).catch(async (e) => { throw new Error(`${e.message}: Dark's ring ${await app.run(ring)}`); });
    await app.run(`(document.documentElement.dataset.mode = 'paper', true)`);
    await app.until(`${ring} === '#121311'`, 10_000).catch(async (e) => { throw new Error(`${e.message}: Light's ring after the switch ${await app.run(ring)}`); });
    await app.run(`(document.documentElement.dataset.mode = 'ink', true)`);
    await app.until(`${ring} === '#F4F4F1'`, 10_000).catch(async (e) => { throw new Error(`${e.message}: Dark's ring again ${await app.run(ring)}`); });
    const box0 = await app.run(`(() => { const r = document.querySelector('.ab-card[data-open] .pps').getBoundingClientRect(); return [r.width, r.height]; })()`);
    assert.deepEqual(box0, [33, 48], "a portrait box: the whole bot, 48px tall in the small cut");
    const d = await drawn(app);
    assert.equal(d.w, 33);
    assert.equal(d.h, 48, "the same box before and after: no shift");
    assert.equal(d.nw, 66, "drawn at the screen's 2x");
    assert.equal(d.label, handle);
    assert.ok(d.cover > 0.12 && d.cover < 0.98, `the bot fills the stage: ${d.cover}`);
    // It is live: the cursor moving, frames come; nothing moving, the loop stops (no frame every 33ms for a still bot).
    await app.until(`!__pillStage.stats().running`, 10_000);
    const f0 = (await app.run(`__pillStage.stats()`)).frames;
    await mouse(app, "mouseMoved", 700, 300);
    await sleep(600);
    assert.ok((await app.run(`__pillStage.stats()`)).frames > f0 + 5, "drawn while the cursor moves");

    // More cards, each a new stage: never more than one context.
    for (let i = 1; i < 4; i++) {
      await card(app, i);
      await drawn(app);
    }
    assert.equal(await app.run(`__gl.peak`), 1);
    assert.ok(!(await app.run(`document.body.innerText.includes('\\u00b7')`)), "no middle dot");

    // Off the board, no stage is left: the stills' renderer is the only user of the one context.
    await app.run(`__pill.go({ project: ${JSON.stringify(project)}, screen: { kind: "none" } })`);
    await app.until(`__pillStage.stats().stages === 0`, 10_000);
    await app.run(`__pillStage.still()`);
    // A hundred stills through the same renderer: one context, and once it is quiet no bot is left on the GPU
    // (only the shared environment and textures); a little later the context itself is given back.
    const after = await app.run(`(async () => {
      const keys = [];
      const urls = [];
      for (let i = 0; i < 100; i++) {
        const got = window.__pillPal.acquire({ role: 'swarm', handle: 'swarm-' + i.toString(36), hue: i % 10, harness: ['claude-code', 'codex', 'antigravity', 'opencode', 'muse', 'pi'][i % 6], size: 32, dpr: 2, theme: 'dark' });
        keys.push(got.key); urls.push(got.url);
      }
      const done = await Promise.all(urls);
      for (const k of keys) window.__pillPal.release(k);
      return { drawn: done.filter(Boolean).length, distinct: new Set(done).size };
    })()`);
    assert.equal(after.drawn, 100, JSON.stringify(after));
    assert.equal(after.distinct, 100);
    await sleep(2000);
    let s = await app.run(`__pillPal.stats()`);
    assert.equal(s.failures, 0, JSON.stringify(s));
    assert.equal(s.live, 1, JSON.stringify(s));
    assert.equal(await app.run(`__gl.peak`), 1);
    assert.ok(s.cached <= 120, `the cache stays bounded: ${s.cached}`);
    assert.equal(s.gpu.held, 0, JSON.stringify(s.gpu));
    assert.equal(s.gpu.geometries, 0, JSON.stringify(s.gpu));
    assert.ok(s.gpu.textures <= 20, `textures after 100 bots: ${s.gpu.textures}`);
    await sleep(3500);
    s = await app.run(`__pillPal.stats()`);
    assert.equal(s.live, 0, `the context is given back when idle: ${JSON.stringify(s)}`);
    assert.equal(await app.run(`__gl.live`), 0);
    assert.deepEqual(troubles(app), []);

    // The light screen: drawn for paper.
    await reopen(app, "/?mode=paper", "document.documentElement.dataset.mode === 'paper'");
    await board(app, project);
    await card(app, 0);
    const lit = await drawn(app);
    assert.equal(await app.run(`__pillStage.pose(document.querySelector('.ab-card[data-open] .pps canvas.pps-cv'))?.ring ?? null`), "#121311", "drawn for paper, the ring is Light's words colour");
    assert.equal(lit.w, 33);
    assert.ok(lit.cover > 0.12, String(lit.cover));
    assert.equal(await app.run(`__gl.peak`), 1);
    assert.deepEqual(troubles(app), []);

    // No WebGL: the capsule stays, in the same box, and nothing is logged.
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: "window.__noGL = true;" });
    await reopen(app);
    await board(app, project);
    await card(app, 0);
    await app.until(`!!document.querySelector('.ab-card[data-open] .ab-av[data-pal=capsule]')`, 20_000);
    await sleep(500);
    const cap = await app.run(`(() => { const av = document.querySelector('.ab-card[data-open] .ab-av'); const r = av.getBoundingClientRect(); return { pal: av.dataset.pal, img: !!av.querySelector('img'), cv: !!av.querySelector('canvas'), svg: !!av.querySelector('svg.ab-cap:not(.off)'), w: r.width, h: r.height }; })()`);
    assert.deepEqual(cap, { pal: "capsule", img: false, cv: false, svg: true, w: 33, h: 48 });
    assert.equal(await app.run(`__gl.made`), 0);
    assert.deepEqual(troubles(app), []);
  } finally {
    await app.close();
  }
});
