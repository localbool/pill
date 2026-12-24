// Pictures of the phone's Home without its Overview row, which is More's now (itm_01MAGTFQ8X5RKG6SYZH6ZZR1YP, waves/active
// #55982), for looking at by eye (UI Quality Gate L2/L3), with the drawn state checked as each is taken:
//   home[-in-app][-pinned]  Home's column: no built-in row, the pins alone when there are any; what stands under Home.
//   more                    The More sheet: Overview first, seven rows of 44px or more, the whole sheet on the screen.
//   overview                `#/overview` opened from that row, titled Overview: the dock marks More; a root, so no
//                           Back (#62368), and the dock's Home goes to Home, whichever list More was opened over.
//   project                 A project's own list: Overview is still its first row.
//   project-overview        Opened from it: the dock marks Home.
// Phone 390x844 and tablet 834x1194 (a finger), desktop 1440x900 (a mouse), Ink (dark) and Paper (light); the tablet and
// the desktop take Home and a project's list alone, which nothing here changes. Not a test: every check is listed in
// notes.txt (FAIL lines first), and one that fails makes the script exit 1.
// CHROME=… node test/phone-home-overview-more-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { rows } from "./deliverables-seed.mjs";
import { HOME_VIEWS, seedViews } from "./views-seed.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/phone-home-overview-more");
mkdirSync(out, { recursive: true });
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const MORE = ".u-dock-b[data-tab=more]";
const COARSE = [["hover", "none"], ["pointer", "coarse"], ["any-hover", "none"], ["any-pointer", "coarse"]].map(([name, value]) => ({ name, value }));

/** Home's (or a project's) column: its built-in rows and pins by name, and what stands under its title, how far. */
const COLUMN = `(() => {
  const col = document.querySelector('.col'), pj = col.querySelector(':scope > .pj'), next = pj.nextElementSibling;
  const kids = [...col.children].filter((e) => e.getBoundingClientRect().height > 0).map((e) => { const b = e.getBoundingClientRect(); return [e.tagName.toLowerCase() + (e.className ? '.' + String(e.className).split(' ')[0] : ''), Math.round(b.top * 10) / 10, Math.round(b.bottom * 10) / 10]; });
  // From the foot of the title's line of text to the top of the next words' (the text's own box, not its row's).
  const words = (e) => { const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); let t; while ((t = w.nextNode()) && !t.data.trim()); const r = document.createRange(); r.selectNodeContents(t); const b = r.getBoundingClientRect(); return { text: t.data.trim(), top: b.top, bottom: b.bottom }; };
  const title = words(pj.querySelector('.pjn')), under = words(next);
  return { title: title.text, words: [under.text, Math.round((under.top - title.bottom) * 10) / 10], menu: pj.querySelector('button')?.getAttribute('aria-label') ?? null, rows: [...col.querySelectorAll(':scope > ul > li')].map((li) => li.innerText.trim().split('\\n')[0]), next: next?.tagName.toLowerCase(), boxes: kids.slice(0, 5), gaps: kids.slice(1, 5).map((k, i) => Math.round((k[1] - kids[i][2]) * 10) / 10) };
})()`;
const TAB = `document.querySelector('.u-dock-b[aria-current=page]')?.dataset.tab ?? null`;
const SIDEWAYS = `[document.documentElement.scrollWidth, innerWidth]`;

for (const [device, width, height] of [["phone", 390, 844], ["tablet", 834, 1194], ["desktop", 1440, 900]]) {
  const phone = device === "phone";
  const app = await openApp({ width, height, hover: device === "desktop" });
  try {
    if (device !== "desktop") await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const project = rows(app.hub, "project").find((p) => p.name === "Cobalt")?.id ?? rows(app.hub, "project")[0].id;
    const go = async (place) => {
      await app.run(`(__pill.go(${J(place)}), true)`);
      await wait(700);
    };
    const click = async (sel) => {
      await app.run(`(document.querySelector(${J(sel)}).click(), true)`);
      await wait(700);
    };
    for (const pinned of phone ? [false, true] : [false]) {
      if (pinned) console.log(`pins: ${J(seedViews(app.hub).said)}`);
      for (const [mode, theme] of [["ink", "dark"], ["paper", "light"]]) {
        const check = (what, ok, got) => checks.push(`${ok ? "PASS" : "FAIL"} ${device} ${theme}${pinned ? " pinned" : ""}: ${what} ${J(got)}`);
        const shot = async (scene) => {
          await wait(400);
          const [w, iw] = await app.run(SIDEWAYS);
          check(`${scene}: nothing sideways`, w <= iw + 1, [w, iw]);
          await app.shot(join(out, `${device}-${theme}-${scene}.png`));
        };
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col') && __pill.the().status.caughtUp`, 30_000);
        if (device !== "desktop") await app.send("Emulation.setEmulatedMedia", { features: COARSE });
        for (const inApp of phone ? [false, true] : [false]) {
          await app.run(`(__pill.inApp.standIn({ channel: { paused: ${!inApp} } }), true)`);
          await go({ project: null, screen: { kind: "none" } });
          if (pinned) await app.until(`!!document.querySelector('.col > ul > li')`, 15_000);
          const c = await app.run(COLUMN);
          const card = await app.run(`!!document.querySelector('.col .ia-card')`);
          check(`home: In-app ${inApp ? "on" : "off"}`, card === inApp, card);
          if (phone) {
            check("home: no built-in row, the pins alone", !c.rows.includes("Overview") && (pinned ? HOME_VIEWS.some((v) => c.rows.includes(v.title)) : c.rows.length === 0), c);
            check("home: one rhythm under the title", c.gaps[0] === (inApp ? 12 : 0) && (!inApp || c.gaps[1] === 8), c.gaps);
            check("home: its menu beside the title", c.menu === "Home menu", c.menu);
            if (!inApp) check("home: 25px from the title to the next words", Math.abs(c.words[1] - 25) <= 1, c.words);
            const tab = await app.run(TAB);
            check("home: the dock marks Home", tab === "home", tab);
          } else check("home: Inbox first, no Overview row, as before", /^Inbox/.test(c.rows[0]) && !c.rows.includes("Overview"), c);
          await shot(`home${inApp ? "-in-app" : ""}${pinned ? "-pinned" : ""}`);
        }
        if (pinned) continue;
        if (phone) {
          await click(MORE);
          await app.until(`!!document.querySelector('.u-more .u-more-health')`, 5_000);
          await wait(500);
          const s = await app.run(`(() => { const e = document.querySelector('.u-sheet-in:has(.u-more-b)'), b = e.getBoundingClientRect(); return { rows: [...e.querySelectorAll('.u-more-l:not(.u-more-foot) .u-more-b')].map((r) => [r.innerText.trim().split('\\n')[0], Math.round(r.getBoundingClientRect().height)]), top: b.top, bottom: b.bottom, over: e.scrollHeight - e.clientHeight, h: innerHeight }; })()`);
          check("more: Overview first, then the rest", J(s.rows.map((r) => r[0])) === J(["Overview", "Assistant", "Routines", "Files", "Usage", "Views", "Settings"]), s.rows);
          check("more: 44px rows, the whole sheet shown", s.rows.every((r) => r[1] >= 44) && s.top >= 0 && s.bottom <= s.h + 1 && s.over <= 1, s);
          await shot("more");
          await click(".u-more .u-more-b");
          await app.until(`location.hash === '#/overview' && !document.querySelector('.u-more .u-more-b')`, 5_000);
          check("overview: the dock marks More", (await app.run(TAB)) === "more", await app.run(TAB));
          await shot("overview");
          const bar = await app.run(`(() => { const h = document.querySelector('.main .pgh'), r = document.createRange(); r.selectNodeContents(h.querySelector('#ho-t')); return { back: !!h.querySelector('button.ib'), left: Math.round(r.getBoundingClientRect().left) }; })()`);
          check("overview: no Back, its title on the page's edge", !bar.back && bar.left === 16, bar);
          const title = await app.run(`document.querySelector('#ho-t').textContent.trim()`);
          check("overview: titled as its row", title === "Overview", title);
          await click(".u-dock-b[data-tab=home]");
          check("overview: the dock's Home goes to Home's list", (await app.run(`location.hash.replace(/^#\\/?$/, '') === '' && !!document.querySelector('.col .pjn')`)) && (await app.run(TAB)) === "home", await app.run(`[location.hash, ${TAB}]`));
        }
        await go({ project, screen: { kind: "none" } });
        const p = await app.run(COLUMN);
        if (phone) check("project: Overview still first in its list", J(p.rows.slice(0, 4).map((r) => r.replace(/\s*\d+$/, ""))) === J(["Overview", "Routines", "Wiki", "Roles"]), p);
        else check("project: its rows as before", /^Inbox/.test(p.rows[0]) && !p.rows.includes("Overview"), p);
        await shot("project");
        if (phone) {
          await click(".col > ul > li :is(.row, button)");
          check("project: 25px from the title to the next words", Math.abs(p.words[1] - 25) <= 1, p.words);
          check("project-overview: the dock marks Home", (await app.run(TAB)) === "home" && (await app.run(`location.hash.endsWith('/overview')`)), await app.run(`[location.hash, ${TAB}]`));
          await shot("project-overview");
          // More opened inside a project: its Overview is Home's, a root there too.
          await go({ project, screen: { kind: "none" } });
          await click(MORE);
          await app.until(`!!document.querySelector('.u-more .u-more-health')`, 5_000);
          await click(".u-more .u-more-b");
          await app.until(`location.hash === '#/overview' && !document.querySelector('.u-more .u-more-b')`, 5_000);
          const from = await app.run(`!!document.querySelector('.main .pgh button.ib')`);
          check("overview from a project: no Back", !from, from);
          await click(".u-dock-b[data-tab=home]");
          const landed = await app.run(`[location.hash, document.querySelector('.col .pjn')?.textContent.trim() ?? null, ${TAB}]`);
          check("overview from a project: the dock's Home goes to Home", landed[0] === "#/" && landed[1] === "Home" && landed[2] === "home", landed);
        }
      }
    }
  } catch (e) {
    checks.push(`FAIL ${device}: ${String(e?.stack ?? e).slice(0, 600)}`);
  } finally {
    await app.close();
  }
}
const fails = checks.filter((c) => c.startsWith("FAIL"));
const said = [...fails, ...checks.filter((c) => !c.startsWith("FAIL"))].join("\n");
writeFileSync(join(out, "notes.txt"), `${said}\n`);
console.log(`${said}\nCHECKS: ${checks.length - fails.length} pass, ${fails.length} fail`);
process.exitCode = fails.length ? 1 : 0;
