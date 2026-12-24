// Pictures and measures for Go to file's polish (waves/active #37703, itm_01MAA7WTG75Q7QF5Q77H2RKVGM), for looking at
// by eye (UI Quality Gate L2/L3), with what each shows checked as it is taken:
// - Recent: the list with its chosen row and the footer's keycaps (fine pointers), the field and Search in on the
//   panel's step;
// - Nothing at that path: the centred empty state with "Go up one folder" and "Clear" (the owner's iPad landscape);
// - Went up: "Go up one folder" pressed, the folder above listed, the caret still in the field;
// - Nothing found in a location: "Search all locations" and "Clear";
// - RTL: Nothing at that path, mirrored (the desktop only);
// - Search in takes a press: the select is what is drawn at its centre, and a real press there reaches and focuses it.
// Desktop 1440x900 (mouse), iPad landscape 1376x1032 (trackpad: fine, hovers), tablet portrait 834x1194 and phone
// 390x844 (touch, coarse, nothing hovers); Ink and Paper.
//
// The demo's stand-in node has no `files.volumes`, `files.find` or `files.recent` (it is an "older machine" there),
// so the page's own reads of those three are answered from a fixture below (`__pill.the().read`), in the shape the
// hub gives; everything drawn is the real app and its real stylesheets.
// Not a test: every check is listed in notes.txt (FAIL lines first).
// CHROME=… node test/goto-palette-polish-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/goto-palette-polish");
mkdirSync(out, { recursive: true });
const notes = [];
const checks = [];
const wait = (ms = 400) => new Promise((r) => setTimeout(r, ms));

const HOME = "/Users/rowan";
const SSD = "/Volumes/External";
const MIN = 60_000;
/** The reads Go to file makes, answered as the hub answers them. Installed in the page, again after each load. */
const FIXTURE = `(() => {
  const HOME = ${J(HOME)}, SSD = ${J(SSD)}, now = Date.now(), MIN = ${MIN};
  const volumes = [
    { id: "vol:home", name: "Home", path: HOME, kind: "home", status: "ready", index: "ready" },
    { id: "vol:mac", name: "Macintosh HD", path: "/", kind: "internal", status: "ready", index: "off" },
    { id: "vol:ssd", name: "External", path: SSD, kind: "external", status: "ready", index: "ready" },
  ];
  const file = (path, ago, volume_id) => { const cut = path.lastIndexOf("/"); return { path, name: path.slice(cut + 1), parent: path.slice(0, cut) || "/", kind: "file", volume_id, thread_id: null, size: 4096, modified: now - ago * MIN }; };
  const recent = [
    file(SSD + "/pill/client/app/src/files/GoTo.tsx", 4, "vol:ssd"),
    file(SSD + "/pill/client/app/src/design/files-explorer.css", 9, "vol:ssd"),
    file(HOME + "/Documents/Pill Technologies/Q1 plan.md", 38, "vol:home"),
    file(SSD + "/pill/client/app/src/files/explorer.ts", 52, "vol:ssd"),
    file(HOME + "/Downloads/invoice-2026-12.pdf", 140, "vol:home"),
    file(HOME + "/Desktop/landing-hero-v3.png", 300, "vol:home"),
    file(SSD + "/pill-site/src/landing/pages/home/01-hero.html", 1600, "vol:ssd"),
  ];
  const folders = {
    [SSD + "/pill"]: ["client", "crates", "docs", "scripts", "Cargo.toml", "README.md"],
  };
  const hit = (path, kind, via) => { const cut = path.lastIndexOf("/"); return { path, name: path.slice(cut + 1), parent: path.slice(0, cut) || "/", kind, volume_id: "vol:ssd", thread_id: null, size: kind === "folder" ? 0 : 2048, modified: now - 90 * MIN, score: 1, name_matches: [], path_matches: [], via }; };
  const find = (args) => {
    const q = String(args.query ?? "").trim();
    if (!q) return { query: q, hits: [], total_matched: 0, path_jump: null, volumes_indexed: ["vol:home", "vol:ssd"] };
    if (q.startsWith("/") || q.startsWith("~")) {
      const path = q.replace(/^~/, HOME).replace(/\\/+$/, "") || "/";
      const kids = folders[path];
      if (!kids) return { query: q, hits: [], total_matched: 0, path_jump: { path, status: "not_found", kind: null }, volumes_indexed: [] };
      const hits = [hit(path, "folder", "path"), ...kids.map((k) => hit(path + "/" + k, /\\./.test(k) ? "file" : "folder", "path"))];
      return { query: q, hits, total_matched: hits.length, path_jump: { path, status: "found", kind: "folder" }, volumes_indexed: [] };
    }
    return { query: q, hits: [], total_matched: 0, path_jump: null, volumes_indexed: args.volume ? [args.volume] : ["vol:home", "vol:ssd"] };
  };
  const p = __pill.the();
  if (p.__gotoFixture) return true;
  const own = p.read.bind(p);
  p.read = (name, args = {}) => {
    if (name === "files.volumes") return Promise.resolve({ node: args.node, os: "macos", home: HOME, volumes, volumes_rev: 1, can_reveal: true });
    if (name === "files.recent") return Promise.resolve({ node: args.node, threads: [], files: recent });
    if (name === "files.find") return new Promise((r) => setTimeout(() => r(find(args)), 30));
    return own(name, args);
  };
  p.__gotoFixture = true;
  return p.read !== own;
})()`;

/** Box of an element, or null. */
const boxOf = (sel) => `(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) }; })()`;
/** The painted colours the polish is about: the palette's own, and each control's on it. */
const PAINT = `(() => {
  const bg = (sel) => { const e = document.querySelector(sel); return e ? getComputedStyle(e).backgroundColor : null; };
  const sh = (sel) => { const e = document.querySelector(sel); return e ? getComputedStyle(e).boxShadow : null; };
  const g = document.querySelector('.fx-goto');
  return {
    at: g?.dataset.at ?? null,
    panel: bg('.fx-goto'),
    border: g ? getComputedStyle(g).borderTopColor + ' ' + getComputedStyle(g).borderTopWidth : null,
    field: bg('.fx-g-field'),
    fieldRing: sh('.fx-g-field'),
    scope: bg('.fx-g-scope select'),
    chosen: bg('.fx-g-hit[aria-selected="true"]'),
    keycap: bg('.fx-g-keys .u-kbd > span'),
    keycapRing: sh('.fx-g-keys .u-kbd > span'),
    keys: bg('.fx-g-keys'),
    keysShown: !!document.querySelector('.fx-g-keys') && document.querySelector('.fx-g-keys').getClientRects().length > 0,
  };
})()`;
/** The empty state's place in the body: its gaps either side, and its parts. */
const EMPTY = `(() => {
  const b = document.querySelector('.fx-g-body'); const e = b?.querySelector(':scope > .u-empty'); if (!e) return null;
  const br = b.getBoundingClientRect(), er = e.getBoundingClientRect(), cs = getComputedStyle(b);
  const inner = { left: br.left + parseFloat(cs.paddingLeft), right: br.right - parseFloat(cs.paddingRight) };
  const ic = e.querySelector(':scope > .u-ic')?.getBoundingClientRect();
  return {
    title: e.querySelector('h2')?.textContent.trim(), text: e.querySelector('p')?.textContent.trim() ?? null,
    gapStart: Math.round(er.left - inner.left), gapEnd: Math.round(inner.right - er.right), w: Math.round(er.width),
    medal: ic ? [Math.round(ic.width), Math.round(ic.height)] : null, medalBg: e.querySelector(':scope > .u-ic') ? getComputedStyle(e.querySelector(':scope > .u-ic')).backgroundColor : null,
    actions: [...e.querySelectorAll('.u-empty-a button')].map((x) => ({ text: x.textContent.trim(), h: Math.round(x.getBoundingClientRect().height), w: Math.round(x.getBoundingClientRect().width) })),
    overflowX: b.scrollWidth > b.clientWidth + 1,
  };
})()`;

/** A computed colour (`rgb()`, `rgba()` or `color(srgb … / a)`) as [r, g, b, a] on 0..255 (a on 0..1). */
function rgba(c) {
  let m = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/.exec(c ?? "");
  if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
  m = /^color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)(?: \/ ([\d.e-]+))?\)$/.exec(c ?? "");
  if (m) return [m[1] * 255, m[2] * 255, m[3] * 255, m[4] === undefined ? 1 : +m[4]];
  return null;
}
/** `top` laid over the opaque `under`, as painted. */
const over = (top, under) => top.slice(0, 3).map((v, i) => v * top[3] + under[i] * (1 - top[3]));
const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const same = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1);

/** Where a press at the select's centre lands: what is drawn there, and what each event's target is (recorded). */
const SELECT_AT = `(() => {
  const s = document.querySelector('.fx-g-scope select'); if (!s) return null;
  const r = s.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
  const at = document.elementFromPoint(x, y);
  const name = (e) => e ? e.tagName.toLowerCase() + (e.className ? '.' + String(e.className?.baseVal ?? e.className).trim().replace(/\\s+/g, '.') : '') : null;
  window.__gotoHits = [];
  if (!window.__gotoHitsOn) {
    for (const t of ['pointerdown', 'mousedown', 'touchstart']) document.addEventListener(t, (e) => window.__gotoHits.push(t + ' ' + name(e.target)), true);
    window.__gotoHitsOn = true;
  }
  return { x, y, at: name(at), isSelect: at === s };
})()`;

for (const [device, width, height, finger] of [
  ["desktop", 1440, 900, false],
  ["ipad-landscape", 1376, 1032, false],
  ["tablet-portrait", 834, 1194, true],
  ["phone", 390, 844, true],
]) {
  const app = await openApp({ width, height, hover: !finger });
  const check = (what, ok, got) => checks.push(`${ok ? "PASS" : "FAIL"} ${device}: ${what}${ok ? "" : ` (got ${J(got)})`}`);
  const phone = device === "phone";
  const scene = async (what, fn) => {
    try {
      await fn();
    } catch (e) {
      checks.push(`FAIL ${device}: ${what}: ${String(e.message ?? e).slice(0, 300)}`);
    }
  };
  try {
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const [mode, theme] of [
      ["ink", "dark"],
      ["paper", "light"],
    ]) {
      const tag = `${device}-${theme}`;
      const shot = async (name) => {
        await wait(450);
        await app.shot(join(out, `${tag}-${name}.png`));
      };
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
      await app.send("Emulation.setEmulatedMedia", {
        features: finger
          ? [
              { name: "hover", value: "none" },
              { name: "pointer", value: "coarse" },
              { name: "any-hover", value: "none" },
              { name: "any-pointer", value: "coarse" },
            ]
          : [
              { name: "hover", value: "hover" },
              { name: "pointer", value: "fine" },
              { name: "any-hover", value: "hover" },
              { name: "any-pointer", value: "fine" },
            ],
      });
      await app.run(`__pill.the().until((s) => !!s.member)`);
      check(`${theme}: the fixture answers Go to file's reads`, await app.run(FIXTURE), null);

      // Open it as a person does: ⌘P on a desktop's frame; the search field on the phone's Files root.
      const open = async () => {
        if (phone) {
          await app.run(`__pill.go({ project: null, screen: { kind: "files" } })`);
          await app.until(`!!document.querySelector('.fx-find-pill')`, 15_000);
          await app.run(`(document.querySelector('.fx-find-pill').click(), true)`);
        } else {
          await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
          await wait(400);
          await app.run(`(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, metaKey: true, bubbles: true, cancelable: true })), true)`);
        }
        await app.until(`!!document.querySelector('.fx-goto .fx-g-in')`, 10_000);
        await app.run(`(document.querySelector('.fx-g-in').focus(), true)`);
      };
      /** What the field holds selected, then `text` typed over it as keys would. */
      const type = async (text) => {
        await app.run(`(() => { const i = document.querySelector('.fx-g-in'); i.focus(); i.select(); return true; })()`);
        await app.send("Input.insertText", { text });
      };
      const close = async () => {
        await app.run(`(document.querySelector('.fx-g-in')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true)`);
        await app.until(`!document.querySelector('.fx-goto')`, 5_000).catch(async () => {
          if (phone) await app.run(`(document.querySelector('.fx-g-cancel')?.click(), true)`);
        });
      };

      await open();

      // 1. Recent: the list, a chosen row (the arrows' second), the keycaps.
      await scene("recent", async () => {
        await app.until(`document.querySelectorAll('.fx-g-hit').length >= 5`, 10_000);
        if (!phone) await app.run(`(document.querySelector('.fx-g-in').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })), true)`);
        await wait(250);
        const p = await app.run(PAINT);
        notes.push(`${tag} recent paint ${J(p)}`);
        if (!phone) {
          check(`${theme} recent: the field shows on the panel`, !!p.field && p.field !== p.panel, p);
          check(`${theme} recent: Search in shows on the panel`, !!p.scope && p.scope !== p.panel, p);
          check(`${theme} recent: the chosen row shows on the panel`, !!p.chosen && p.chosen !== p.panel, p);
          check(`${theme} recent: an edge on the veil`, /1px/.test(p.border ?? "") && !/rgba\(0, 0, 0, 0\)/.test(p.border ?? ""), p);
          check(`${theme} recent: the field's hairline`, /inset/.test(p.fieldRing ?? ""), p);
          if (finger) {
            // Hidden by \`@media (any-hover: none)\`: asserted where this Chrome says so (an emulated any-hover is not always taken).
            const m = await app.run(`({ anyHoverNone: matchMedia('(any-hover: none)').matches, coarse: matchMedia('(pointer: coarse)').matches })`);
            notes.push(`${tag} media ${J(m)}`);
            if (m.anyHoverNone) check(`${theme} recent: no key list under a finger`, !p.keysShown, p);
            else notes.push(`${tag}: any-hover none not taken by this Chrome; the key list rule is checked by the unit test`);
          }
          else {
            check(`${theme} recent: keycaps show on the panel, each with its hairline`, p.keysShown && !!p.keycap && p.keycap !== p.panel && /inset/.test(p.keycapRing ?? ""), p);
            // The key list a step below the panel, in both themes, and never the keycaps' own step.
            const panel = rgba(p.panel), keys = rgba(p.keys), cap = rgba(p.keycap);
            const ground = panel && keys ? over(keys, panel) : null;
            const capOn = ground && cap ? over(cap, ground) : null;
            notes.push(`${tag} key list ground ${J(ground?.map(Math.round))} on panel ${J(panel)}, keycap ${J(capOn?.map(Math.round))}`);
            check(`${theme} recent: the key list's ground darker than the panel`, !!ground && luma(ground) < luma(panel) - 1, { panel: p.panel, keys: p.keys });
            check(`${theme} recent: the key list's ground is not the keycaps'`, !!ground && !!capOn && !same(ground, capOn), { keys: p.keys, keycap: p.keycap });
          }
          const field = await app.run(boxOf(".fx-g-field"));
          const scope = await app.run(boxOf(".fx-g-scope select"));
          check(`${theme} recent: the field and Search in one height on one line`, !!field && !!scope && field.h === scope.h && Math.abs(field.top - scope.top) <= 1, { field, scope });
          check(`${theme} recent: ${finger ? "44" : "40"}px controls`, field?.h === (finger ? 44 : 40), field);
        } else {
          check(`${theme} recent: the phone's sheet keeps the ground`, p.at === "phone", p);
          // Every painted box in Search in, for the eye: one pill, never a ring inside a pill.
          const painted = await app.run(`[document.querySelector('.fx-g-scope'), ...document.querySelectorAll('.fx-g-scope *')].map((e) => { const s = getComputedStyle(e), r = e.getBoundingClientRect(); return { el: e.tagName.toLowerCase() + '.' + String(e.className?.baseVal ?? e.className).trim().replace(/\\s+/g, '.'), box: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], bg: s.backgroundColor, clip: s.backgroundClip, shadow: s.boxShadow, border: s.borderTopWidth + ' ' + s.borderTopColor, outline: s.outlineStyle + ' ' + s.outlineWidth, radius: s.borderRadius }; }).filter((x) => x.bg !== 'rgba(0, 0, 0, 0)' || x.shadow !== 'none' || x.outline !== 'none 0px')`);
          notes.push(`${tag} search-in painted ${J(painted)}`);
          check(`${theme} recent: Search in is one pill (its wrapper unpainted)`, !painted.some((x) => /^span\.sel/.test(x.el) && x.bg !== "rgba(0, 0, 0, 0)"), painted.filter((x) => /^span\.sel/.test(x.el)));
        }
        await shot("1-recent");
      });

      // 2. Nothing at that path: centred, with Go up one folder and Clear.
      const MISS = `${SSD}/pill/clinet`;
      await scene("nothing at that path", async () => {
        await type(MISS);
        await app.until(`document.querySelector('.fx-g-body > .u-empty h2')?.textContent.trim() === 'Nothing at that path'`, 10_000);
        await wait(200);
        const e = await app.run(EMPTY);
        notes.push(`${tag} nothing-at-path ${J(e)}`);
        check(`${theme} path miss: centred in the body`, !!e && Math.abs(e.gapStart - e.gapEnd) <= 2, e);
        check(`${theme} path miss: Go up one folder, then Clear`, J(e?.actions.map((a) => a.text)) === J(["Go up one folder", "Clear"]), e?.actions);
        check(`${theme} path miss: actions at the tap height`, !!e && e.actions.every((a) => a.h === (finger || phone ? 44 : 32)), e?.actions);
        check(`${theme} path miss: the icon in a 38px medallion`, J(e?.medal) === J([38, 38]), e?.medal);
        check(`${theme} path miss: nothing wider than the body`, !!e && !e.overflowX, e);
        const clear = await app.run(boxOf(".fx-g-clear"));
        const big = phone || finger;
        check(`${theme} path miss: the field's Clear ${big ? 36 : 28}px`, clear?.w === (big ? 36 : 28) && clear?.h === (big ? 36 : 28), clear);
        if (big) {
          // Its press reaches 4px past it on every side: 44px.
          const press = await app.run(`(() => { const b = document.querySelector('.fx-g-clear'), r = b.getBoundingClientRect(); return [[r.left - 3, r.top + r.height / 2], [r.right + 3, r.top + r.height / 2], [r.left + r.width / 2, r.top - 3], [r.left + r.width / 2, r.bottom + 3]].every(([x, y]) => b.contains(document.elementFromPoint(x, y))); })()`);
          check(`${theme} path miss: the field's Clear takes a 44px press`, press, press);
        }
        await shot("2-nothing-at-path");
        if (device === "desktop") {
          await app.run(`(document.documentElement.dir = 'rtl', true)`);
          await wait(250);
          const r = await app.run(EMPTY);
          check(`${theme} path miss RTL: still centred`, !!r && Math.abs(r.gapStart - r.gapEnd) <= 2, r);
          await shot("2b-nothing-at-path-rtl");
          await app.run(`(document.documentElement.dir = 'ltr', true)`);
        }
      });

      // 3. Go up one folder: the folder above listed, the caret still in the field.
      await scene("went up", async () => {
        await app.run(`(document.querySelector('.fx-g-up').click(), true)`);
        await app.until(`document.querySelector('.fx-g-in').value === ${J(`${SSD}/pill/`)} && document.querySelectorAll('.fx-g-hit').length >= 3`, 10_000);
        const focus = await app.run(`document.activeElement === document.querySelector('.fx-g-in')`);
        check(`${theme} went up: the folder above typed, its files listed, the caret in the field`, focus, focus);
        await shot("3-went-up");
      });

      // 4. Nothing found in one location: Search all locations and Clear.
      await scene("search miss in a location", async () => {
        await app.run(`(() => { const s = document.querySelector('.fx-g-scope select'); s.value = 'vol:ssd'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        await type("quarterly-forecast-2027");
        await app.until(`/^Nothing found for/.test(document.querySelector('.fx-g-body > .u-empty h2')?.textContent ?? '')`, 10_000);
        await wait(200);
        const e = await app.run(EMPTY);
        notes.push(`${tag} search-miss ${J(e)}`);
        check(`${theme} search miss: Search all locations, then Clear`, J(e?.actions.map((a) => a.text)) === J(["Search all locations", "Clear"]), e?.actions);
        check(`${theme} search miss: centred`, !!e && Math.abs(e.gapStart - e.gapEnd) <= 2, e);
        await shot("4-search-miss-in-location");
        await app.run(`(document.querySelector('.fx-g-all').click(), true)`);
        await app.until(`document.querySelector('.fx-g-scope select').value === '' && ![...document.querySelectorAll('.u-empty-a button')].some((b) => /Search all/.test(b.textContent))`, 10_000);
        const after = await app.run(EMPTY);
        check(`${theme} search miss: every location searched, Clear left`, J(after?.actions.map((a) => a.text)) === J(["Clear"]), after);
        await app.run(`(document.querySelector('.fx-g-reset').click(), true)`);
        await app.until(`document.querySelector('.fx-g-in').value === '' && document.querySelectorAll('.fx-g-hit').length >= 5`, 10_000);
        check(`${theme} Clear: the field empty, Recent back, the caret in the field`, await app.run(`document.activeElement === document.querySelector('.fx-g-in')`), null);
      });
      // 5. Search in takes a press: nothing laid over the select (the old scope's tap box took it before), and a real
      // press there (touch under a finger, the mouse else) reaches the select and focuses it. Last, after the pictures:
      // the select's own picker may open.
      await scene("Search in takes a press", async () => {
        const at = await app.run(SELECT_AT);
        notes.push(`${tag} Search in hit ${J(at)}`);
        check(`${theme} Search in: the select is what is drawn at its centre`, !!at?.isSelect, at);
        if (!at) return;
        if (!finger) {
          await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
          await wait(150);
          const dim = await app.run(`getComputedStyle(document.querySelector('.fx-g-scope .sel')).opacity`);
          check(`${theme} Search in: not dimmed on hover`, dim === "1", dim);
        }
        const press = finger
          ? (async () => {
              await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at.x, y: at.y }] });
              await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
            })()
          : (async () => {
              await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: at.x, y: at.y, button: "left", clickCount: 1 });
              await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: at.x, y: at.y, button: "left", clickCount: 1 });
            })();
        await Promise.race([press, wait(5000)]);
        await wait(300);
        const got = await app.run(`({ hits: window.__gotoHits, focused: document.activeElement === document.querySelector('.fx-g-scope select'), active: document.activeElement?.tagName.toLowerCase() })`);
        notes.push(`${tag} Search in press ${J(got)}`);
        check(`${theme} Search in: a ${finger ? "touch" : "click"} at its centre reaches the select`, got.hits.length > 0 && got.hits.every((h) => / select(\.|$)/.test(h)), got.hits);
        check(`${theme} Search in: and focuses it`, got.focused, got);
        await app.run(`(document.querySelector('.fx-g-in')?.focus(), true)`);
      });
      await close();
    }
  } catch (e) {
    checks.push(`FAIL ${device}: ${String(e.message ?? e).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}

const failed = checks.filter((c) => c.startsWith("FAIL"));
writeFileSync(join(out, "notes.txt"), [...failed, ...checks.filter((c) => !c.startsWith("FAIL")), "", ...notes].join("\n") + "\n");
console.log(`${checks.length - failed.length} passed, ${failed.length} failed; pictures in ${out}`);
for (const f of failed) console.log(f);
