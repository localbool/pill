// A project's page says its name once (itm_01MB099TJKB6QM3NTJCEPB14C7): under the project's own crumb its title is
// "Overview" (`#/p/<project>/overview` on a phone, and with the sidebar folded on a tablet or a computer), and with no
// crumb drawn the title is the project's name: beside its sidebar, at `#/p/<project>/`, as a pop-out's first screen.
// Ink and Paper, a long name too (the crumb is cut, "Overview" never), and in Chinese.
//
//   CHROME=… node --test test/project-overview-title.test.mjs      (needs target/release/pill-hub and stand_in_node)
//
// PROJECT_TITLE_SHOTS=<folder> keeps a picture of each screen.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { cmd, openApp, rows } from "./browser.mjs";

const J = JSON.stringify;
const LIVE = { skip: !process.env.CHROME && "CHROME is not set", timeout: 600_000 };
const SHOTS = process.env.PROJECT_TITLE_SHOTS ? resolve(process.env.PROJECT_TITLE_SHOTS) : "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const LONG = "Northfield wholesale storefront, returns portal and partner reporting";
const FOLD = `(window.dispatchEvent(new KeyboardEvent("keydown", { key: "\\\\", code: "Backslash", metaKey: true, bubbles: true })), true)`;

/** The page's head: its trail root first, its title, what is said to be the current page, and how both are drawn. */
const HEAD = `(() => {
  const h = document.querySelector("#pj-t");
  if (!h?.checkVisibility()) return null;
  const navs = [...document.querySelectorAll(".pjo nav.u-cr")].filter((e) => e.checkVisibility());
  const cut = (e) => e.scrollWidth > e.clientWidth + 1;
  const words = document.createRange();
  words.selectNodeContents(h);
  const lines = new Set([...words.getClientRects()].map((b) => Math.round(b.top))).size;
  const n = navs[0]?.getBoundingClientRect(), r = h.getBoundingClientRect(), l = navs[0]?.querySelector(".u-cr-l");
  return {
    trail: navs.flatMap((e) => [...e.querySelectorAll(".u-cr-it")].map((li) => li.querySelector(".u-cr-l")?.textContent ?? "…")),
    title: h.textContent.trim(),
    current: [...document.querySelectorAll(".pjo [aria-current=page]")].map((e) => e.id).join(" "),
    drawn: { over: Math.max(0, document.documentElement.scrollWidth - innerWidth), titleCut: cut(h), lines, crumbCut: !!l && cut(l), clear: !n || n.right <= r.left + 0.5, inside: r.left >= 0 && r.right <= innerWidth + 0.5, end: Math.round(innerWidth - r.right) },
  };
})()`;
const UNDER = (name, title = "Overview") => ({ trail: [name], title, current: "pj-t" });
const ALONE = (name) => ({ trail: [], title: name, current: "" });

async function open(t, { width, height, finger = false }) {
  const app = await openApp({ width, height, hover: !finger, signal: t.signal });
  if (finger) {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.send("Emulation.setEmulatedMedia", { features: [["hover", "none"], ["any-hover", "none"], ["pointer", "coarse"], ["any-pointer", "coarse"]].map(([name, value]) => ({ name, value })) });
  }
  cmd(app.hub, "project.create", { name: LONG });
  const all = rows(app.hub, "project");
  const short = { id: app.world.projects[0], name: all.find((p) => p.id === app.world.projects[0]).name };
  const long = { id: all.find((p) => p.name === LONG).id, name: LONG };
  const load = async (hash, { mode = "ink", popout = false } = {}) => {
    await app.send("Page.navigate", { url: "about:blank" });
    await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}${popout ? "&popout=1" : ""}${hash}` });
    await app.until(`typeof __pill !== "undefined" && __pill.the().status.caughtUp && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector(".app.r27")`, 60_000);
  };
  const go = (p, kind) => app.run(`(__pill.go(${J({ project: p.id, screen: { kind } })}), true)`);
  /** The head reads `want`, nothing cut but a long name's crumb and nothing past the window; then its picture as `shot`. */
  const reads = async (want, what, shot = "") => {
    const same = `(() => { const h = ${HEAD}; return !!h && JSON.stringify([h.trail, h.title, h.current]) === ${J(J([want.trail, want.title, want.current]))}; })()`;
    await app.until(same, 15_000).catch(async () => assert.fail(`${what}: ${J(await app.run(HEAD))} at ${await app.run("location.hash")}, not ${J(want)}`));
    await app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`);
    const { drawn } = await app.run(HEAD);
    assert.deepEqual([drawn.over, drawn.clear, drawn.inside], [0, true, true], `${what}: ${J(drawn)}`);
    if (want.trail.length) assert.deepEqual([drawn.titleCut, drawn.lines], [false, 1], `${what}: the title whole, on one line: ${J(drawn)}`);
    if (SHOTS && shot) {
      // The pointer rests where the folded sidebar's strip comes, whose tip would lie over the head: a resize closes it.
      await new Promise((r) => setTimeout(r, 1500));
      const tip = await app.run(`(dispatchEvent(new Event("resize")), new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(!!document.querySelector(".u-tip:popover-open"))))))`);
      assert.equal(tip, false, `${what}: no tip over the picture`);
      await app.shot(join(SHOTS, `${shot}.png`));
    }
    return drawn;
  };
  return { app, short, long, load, go, reads };
}
const MODES = [["ink", "dark"], ["paper", "light"]];
const at = (p, overview = true) => `#/p/${p.id}/${overview ? "overview" : ""}`;

test("a phone: a project's Overview under its project, a long name cut and never the title", LIVE, async (t) => {
  const { app, short, long, load, reads } = await open(t, { width: 390, height: 844, finger: true });
  try {
    for (const [mode, says] of MODES) {
      await load(at(short), { mode });
      assert.equal((await reads(UNDER(short.name), `${says}, a short name`, `phone-${says}-overview`)).crumbCut, false);
      await load(at(long), { mode });
      const full = await reads(UNDER(LONG), `${says}, a long name`, `phone-${says}-overview-long-name`);
      assert.equal(full.crumbCut, true, "the long name is what gives way");
      assert.ok(full.end >= 16, `the title ends on the page's gutter: ${J(full)}`);
    }
    await app.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 568, deviceScaleFactor: 0, mobile: true });
    assert.equal((await reads(UNDER(LONG), "a long name on the narrowest phone")).crumbCut, true);
  } finally {
    await app.close();
  }
});

for (const d of [{ name: "desktop", width: 1440, height: 900 }, { name: "tablet", width: 834, height: 1194, finger: true }])
  test(`a ${d.name}: the project's name beside its sidebar, its Overview under it with the sidebar folded, as it folds`, LIVE, async (t) => {
    const { app, short, long, load, go, reads } = await open(t, d);
    try {
      for (const [mode, says] of MODES) {
        const shot = (s) => `${d.name}-${says}-${s}`;
        await load(at(short, false), { mode });
        await reads(ALONE(short.name), `${says}, the project beside its sidebar`, shot("sidebar-open-project"));
        await go(short, "overview");
        await reads(ALONE(short.name), `${says}, its overview beside its sidebar`, shot("sidebar-open-overview"));
        // Folded and back with the page as it is: the title follows the trail.
        await app.run(FOLD);
        await reads(UNDER(short.name), `${says}, its overview, folded`, shot("sidebar-folded-overview"));
        await go(long, "overview");
        await reads(UNDER(LONG), `${says}, a long name, folded`, shot("sidebar-folded-overview-long-name"));
        await go(short, "none");
        await reads(ALONE(short.name), `${says}, the project, folded`, shot("sidebar-folded-project"));
        await go(short, "overview");
        await reads(UNDER(short.name), `${says}, its overview again`);
        await app.run(FOLD);
        await reads(ALONE(short.name), `${says}, unfolded`);
      }
    } finally {
      await app.close();
    }
  });

for (const d of [{ name: "wide", width: 1100, height: 800 }, { name: "narrow", width: 480, height: 800 }])
  test(`a ${d.name} pop-out: its first screen names the project once, the Overview gone on to stands under it`, LIVE, async (t) => {
    const { app, short, load, go, reads } = await open(t, d);
    try {
      await load(at(short), { popout: true });
      await reads(ALONE(short.name), "opened on the overview");
      await load(at(short, false), { popout: true });
      await reads(ALONE(short.name), "opened on the project");
      await go(short, "overview");
      await reads(UNDER(short.name), "gone on to the overview", `popout-${d.name}-dark-overview`);
    } finally {
      await app.close();
    }
  });

test("in Chinese: the title is the app's own word, the crumb the name somebody wrote", LIVE, async (t) => {
  process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "i18n_chinese" });
  const { app, short, load, reads } = await open(t, { width: 390, height: 844, finger: true });
  try {
    await load(at(short));
    for (const [locale, word] of [["zh-CN", "概览"], ["zh-TW", "總覽"], ["en", "Overview"]]) {
      cmd(app.hub, "member.set_ui_prefs", { locale });
      await reads(UNDER(short.name, word), locale, locale === "en" ? "" : `phone-dark-overview-${locale}`);
    }
  } finally {
    await app.close();
  }
});
