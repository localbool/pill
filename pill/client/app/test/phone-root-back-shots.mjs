// Pictures of waves/active #62368 (a phone's Back bounded by its roots) for the visual audit, on the real app over the
// demo's hub, in Ink (dark) and Paper (light), each scene opened from a thread so a Back would show if one were drawn:
// - phone 390x844 (a finger): the eleven roots (no Back), then pushed screens (a thread, an ask, a project's Overview,
//   Wiki and Views, a Settings area), each with its Back;
// - tablet 834x1194 (a finger) and desktop 1440x900 (a mouse): Home, the Inbox, Views and Settings with the sidebar's
//   Back, as before.
// Overview's bar is read at rest and scrolled (its line comes only with something under it), against Usage's.
// Each picture is checked for its Backs, sideways overflow, the root's title on the 16px edge, and errors the page says;
// notes-<device>.json holds what was read, and a fault makes the script exit 1. One device a run, so they go side by side:
//   CHROME=… DEVICE=phone|tablet|desktop node test/phone-root-back-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { rows } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/phone-root-bounded-back");
mkdirSync(out, { recursive: true });
const device = process.env.DEVICE ?? "phone";
const [width, height, finger] = { phone: [390, 844, true], tablet: [834, 1194, true], desktop: [1440, 900, false] }[device];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const P = (project, screen) => ({ project, screen });
const notes = [];
const faults = [];

const READ = `(() => {
  const seen = (e) => e.checkVisibility();
  const h = [...document.querySelectorAll('.app.r27 > .main h1')].find(seen);
  const r = document.createRange();
  if (h) r.selectNodeContents(h);
  return {
    hash: location.hash,
    backs: [...document.querySelectorAll('.app.r27 :is(button, a)[aria-label^="Back"]')].filter(seen).map((b) => b.getAttribute('aria-label')),
    title: h ? { text: h.textContent.trim(), left: Math.round(r.getBoundingClientRect().left) } : null,
    wide: document.documentElement.scrollWidth > innerWidth + 1,
  };
})()`;

const app = await openApp({ width, height, hover: !finger, listen: true });
try {
  if (finger) {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.send("Emulation.setEmulatedMedia", { features: [["hover", "none"], ["pointer", "coarse"], ["any-hover", "none"], ["any-pointer", "coarse"]].map(([name, value]) => ({ name, value })) });
  }
  const project = app.world.projects[0];
  const thread = rows(app.hub, "thread").find((t) => t.project === project && t.title && !t.parent && t.state !== "archived");
  const ask = rows(app.hub, "ask").find((a) => a.state === "open" || a.state === "waiting") ?? rows(app.hub, "ask")[0];
  const T = P(project, { kind: "thread", id: thread.id });
  const root = { home: P(null, { kind: "none" }), project: P(project, { kind: "none" }), inbox: P(null, { kind: "needs" }), "project-inbox": P(project, { kind: "needs" }), overview: P(null, { kind: "overview" }), assistant: P(null, { kind: "assistant" }), routines: P(null, { kind: "runs" }), files: P(null, { kind: "files" }), usage: P(null, { kind: "usage" }), views: P(null, { kind: "views" }), settings: P(null, { kind: "settings-page" }) };
  const pushed = { thread: T, ask: P(null, { kind: "needs", ask: ask.id }), "project-overview": P(project, { kind: "overview" }), "project-wiki": P(project, { kind: "wiki" }), "project-views": P(project, { kind: "views" }), "settings-models": P(null, { kind: "settings-page", area: "models" }) };
  const phone = device === "phone";
  const scenes = phone ? [...Object.entries(root).map(([n, p]) => [n, p, 0]), ...Object.entries(pushed).map(([n, p]) => [n, p, 1])] : ["home", "inbox", "views", "settings"].map((n) => [n, root[n], 1]);
  for (const [mode, theme] of [["ink", "dark"], ["paper", "light"]]) {
    const bars = {};
    await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
    await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.app.r27 > :is(.col, .main, .th)') && __pill.the().status.caughtUp`, 30_000);
    for (const [name, place, want] of scenes) {
      const shot = `${device}-${theme}-${want && phone ? "pushed" : "root"}-${name}`;
      for (const p of name === "thread" ? [root.project, T] : [T, place]) {
        await app.run(`(__pill.go(${J(p)}), true)`);
        await app.until(`location.hash === __pillRoute.hashOf(${J(p)})`, 10_000);
        await sleep(p === place ? 900 : 150);
      }
      const m = await app.run(READ);
      await app.shot(join(out, `${shot}.png`));
      notes.push({ shot, ...m });
      if (want ? !m.backs.length : m.backs.length) faults.push(`${shot}: Backs ${J(m.backs)}`);
      if (phone && !want && m.title && m.title.left !== 16) faults.push(`${shot}: its title at ${m.title.left}`);
      if (m.wide) faults.push(`${shot}: sideways overflow`);
      if (phone && (name === "overview" || name === "usage")) {
        const BAR = `(() => { const b = [...document.querySelectorAll('.app.r27 > .main :is(.ho-bar, .u-bar)')].find((e) => e.checkVisibility()), h = b.querySelector('h1'), r = document.createRange(); r.selectNodeContents(h); const t = r.getBoundingClientRect(), s = getComputedStyle(b); return { height: b.getBoundingClientRect().height, mid: (t.top + t.bottom) / 2, line: s.borderBottomWidth + ' ' + s.borderBottomColor }; })()`;
        const scroll = (top) => app.run(`(() => { const s = [document.querySelector('.app.r27 > .main'), document.querySelector('.app.r27 > .main .u-body')].find((e) => e && /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1); if (s) s.scrollTop = ${top}; return s ? s.scrollTop : null; })()`);
        const rest = await app.run(BAR);
        const moved = await scroll(200);
        await sleep(400);
        const under = await app.run(BAR);
        if (name === "overview") await app.shot(join(out, `${shot}-scrolled.png`));
        await scroll(0);
        await sleep(400);
        const again = await app.run(BAR);
        bars[name] = { rest, moved, under, again };
        notes.push({ shot: `${shot} bar`, ...bars[name] });
        const clear = (l) => /rgba\(.*, 0\)|transparent/.test(l);
        if (!moved || !clear(rest.line) || clear(under.line) || !clear(again.line)) faults.push(`${shot}: its bar's line ${J(bars[name])}`);
        const [o, u] = [bars.overview, bars.usage];
        if (o && u && (Math.abs(o.rest.height - u.rest.height) > 0.5 || Math.abs(o.rest.mid - u.rest.mid) > 0.5 || o.under.line !== u.under.line)) faults.push(`${shot}: Overview's bar ${J(o)} is not as Usage's ${J(u)}`);
      }
    }
  }
  const errors = app.said.filter((s) => s.level === "error").map((s) => s.text.slice(0, 300));
  notes.push({ errors });
  for (const e of errors) faults.push(`the page said: ${e}`);
} finally {
  await app.close();
}
writeFileSync(join(out, `notes-${device}.json`), J({ faults, notes }, null, 2));
console.log(`${notes.map((n) => J(n)).join("\n")}\nSHOTS ${device}: ${notes.length - 1}, FAULTS ${faults.length}\n${faults.join("\n")}`);
process.exitCode = faults.length ? 1 : 0;
