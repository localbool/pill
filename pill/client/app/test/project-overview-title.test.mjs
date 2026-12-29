// A project's page says its name once (itm_01MB099TJKB6QM3NTJCEPB14C7): under the project's own crumb its title is
// "Overview" (`#/p/<project>/overview` on a phone, and with the sidebar folded on a tablet or a computer), and with no
// crumb drawn the title is the project's name: beside its sidebar, at `#/p/<project>/`, as a pop-out's first screen.
// Ink and Paper, a long name too (the crumb is cut, "Overview" never), and in Chinese.
// The bars beside it with a crumb before a word of the app's own hold to the same: Home's Overview in a pop-out, a
// project's "Other", and a Queue, the project's or Home's, which says whose it is under its title only with no crumb of it drawn.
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

/** The page's head: its trail root first, its title and the line under it, what is said to be the current page, and how they are drawn. */
const HEAD = `(() => {
  const h = [...document.querySelectorAll("#pj-t, #ho-t, .main > .pgh h1")].find((e) => e.checkVisibility());
  const bar = h?.closest(".pgh, .mh");
  if (!bar) return null;
  const navs = [...bar.querySelectorAll("nav.u-cr")].filter((e) => e.checkVisibility());
  const cut = (e) => e.scrollWidth > e.clientWidth + 1;
  const wordsOf = (e) => { const r = document.createRange(); r.selectNodeContents(e); return [...r.getClientRects()]; };
  const middle = (e) => { const b = wordsOf(e)[0]; return (b.top + b.bottom) / 2; };
  const lines = new Set(wordsOf(h).map((b) => Math.round(b.top))).size;
  const n = navs[0]?.getBoundingClientRect(), r = h.getBoundingClientRect(), l = navs[0]?.querySelector(".u-cr-l");
  const held = [...bar.children].filter((e) => e.checkVisibility()).map((e) => e.getBoundingClientRect()).filter((b) => b.width);
  return {
    trail: navs.flatMap((e) => [...e.querySelectorAll(".u-cr-it")].map((li) => li.querySelector(".u-cr-l")?.textContent ?? "…")),
    title: h.textContent.trim(),
    under: bar.querySelector(".who > .sub")?.textContent.trim() ?? "",
    current: [...bar.querySelectorAll("[aria-current=page]")].map((e) => (e === h ? "title" : e.tagName)).join(" "),
    drawn: {
      over: Math.max(0, document.documentElement.scrollWidth - innerWidth),
      titleCut: cut(h),
      lines,
      crumbCut: !!l && cut(l),
      clear: !n || n.right <= r.left + 0.5,
      inside: held.every((b) => b.left >= -0.5 && b.right <= innerWidth + 0.5),
      end: Math.round(innerWidth - r.right),
      // From the title's words to All projects beside it, which Home's Queue alone has.
      free: ((e) => e && Math.round(e.getBoundingClientRect().left - Math.max(...wordsOf(h).map((b) => b.right))))(bar.querySelector(".pgh-end > .mhs")),
      level: l ? Math.round(Math.abs(middle(h) - middle(l)) * 10) / 10 : 0,
    },
  };
})()`;
const UNDER = (name, title = "Overview") => ({ trail: [name], title, under: "", current: "title" });
const ALONE = (title, under = "") => ({ trail: [], title, under, current: "" });

/** The app open at a size, with a project of a long name, for `run`; closed after it, or after a set-up that failed. */
async function opened(t, { width, height, finger = false }, run) {
  const app = await openApp({ width, height, hover: !finger, signal: t.signal });
  try {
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
    /** On to a screen of `p`'s, or of Home's for null. */
    const go = (p, kind) => app.run(`(__pill.go(${J({ project: p?.id ?? null, screen: { kind } })}), true)`);
    /** The head reads `want`, nothing cut but a long name's crumb and nothing past the window; then its picture as `shot`. */
    const reads = async (want, what, shot = "") => {
      const same = `(() => { const h = ${HEAD}; return !!h && JSON.stringify([h.trail, h.title, h.under, h.current]) === ${J(J([want.trail, want.title, want.under, want.current]))}; })()`;
      await app.until(same, 15_000).catch(async () => assert.fail(`${what}: ${J(await app.run(HEAD))} at ${await app.run("location.hash")}, not ${J(want)}`));
      await app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`);
      const { drawn } = await app.run(HEAD);
      if (SHOTS && shot) {
        // The pointer rests where the folded sidebar's strip comes, whose tip would lie over the head: a resize closes it.
        await new Promise((r) => setTimeout(r, 1500));
        const tip = await app.run(`(dispatchEvent(new Event("resize")), new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(!!document.querySelector(".u-tip:popover-open"))))))`);
        assert.equal(tip, false, `${what}: no tip over the picture`);
        await app.shot(join(SHOTS, `${shot}.png`));
      }
      assert.deepEqual([drawn.over, drawn.clear, drawn.inside], [0, true, true], `${what}: ${J(drawn)}`);
      if (want.trail.length) assert.deepEqual([drawn.titleCut, drawn.lines], [false, 1], `${what}: the title whole, on one line: ${J(drawn)}`);
      return drawn;
    };
    await run({ app, short, long, load, go, reads });
  } finally {
    await app.close();
  }
}
const MODES = [["ink", "dark"], ["paper", "light"]];
const at = (p, overview = true) => `#/p/${p.id}/${overview ? "overview" : ""}`;

const PHONE = { width: 390, height: 844, finger: true };
const narrowest = (app) => app.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 568, deviceScaleFactor: 0, mobile: true });

test("a phone: a project's Overview under its project, a long name cut and never the title", LIVE, (t) =>
  opened(t, PHONE, async ({ app, short, long, load, reads }) => {
    for (const [mode, says] of MODES) {
      await load(at(short), { mode });
      assert.equal((await reads(UNDER(short.name), `${says}, a short name`, `phone-${says}-overview`)).crumbCut, false);
      await load(at(long), { mode });
      const full = await reads(UNDER(LONG), `${says}, a long name`, `phone-${says}-overview-long-name`);
      assert.equal(full.crumbCut, true, "the long name is what gives way");
      assert.ok(full.end >= 16, `the title ends on the page's gutter: ${J(full)}`);
    }
    await narrowest(app);
    assert.equal((await reads(UNDER(LONG), "a long name on the narrowest phone")).crumbCut, true);
  }));

for (const d of [{ name: "desktop", width: 1440, height: 900 }, { name: "tablet", width: 834, height: 1194, finger: true }])
  test(`a ${d.name}: the project's name beside its sidebar, its Overview under it with the sidebar folded, as it folds`, LIVE, (t) =>
    opened(t, d, async ({ app, short, long, load, go, reads }) => {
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
    }));

for (const d of [{ name: "wide", width: 1100, height: 800 }, { name: "narrow", width: 480, height: 800 }])
  test(`a ${d.name} pop-out: its first screen names the project once, the Overview gone on to stands under it`, LIVE, (t) =>
    opened(t, d, async ({ short, load, go, reads }) => {
      await load(at(short), { popout: true });
      await reads(ALONE(short.name), "opened on the overview");
      await load(at(short, false), { popout: true });
      await reads(ALONE(short.name), "opened on the project");
      await go(short, "overview");
      await reads(UNDER(short.name), "gone on to the overview", `popout-${d.name}-dark-overview`);
    }));

for (const width of [360, 480])
  test(`Home's Overview in a ${width}px pop-out opened on a long-named project: whole, on the page's gutter`, LIVE, (t) =>
    opened(t, { width, height: 800 }, async ({ long, load, go, reads }) => {
      await load(at(long, false), { popout: true });
      await reads(ALONE(LONG), "opened on the project");
      await go(null, "overview");
      const full = await reads(UNDER(LONG), "gone on to Home's overview", `popout-${width}-dark-home-overview-long-name`);
      assert.deepEqual([full.crumbCut, full.end], [true, 16], J(full));
    }));

test("a phone: a project's Other under its project, a long name cut and never the title, its buttons beside it", LIVE, (t) =>
  opened(t, PHONE, async ({ app, short, long, load, reads }) => {
    const other = (p) => `#/p/${p.id}/o/other`;
    await load(other(short));
    await reads(UNDER(short.name, "Other"), "a short name");
    await load(other(long));
    assert.equal((await reads(UNDER(LONG, "Other"), "a long name", "phone-dark-other-long-name")).crumbCut, true);
    await narrowest(app);
    await reads(UNDER(LONG, "Other"), "a long name on the narrowest phone");
  }));

test("a phone: a Queue names whose it is once, on its crumb's line, a project's and Home's", LIVE, (t) =>
  opened(t, PHONE, async ({ app, short, long, load, reads }) => {
    for (const [mode, says] of MODES) {
      for (const [p, end] of [[short, ""], [long, "-long-name"]]) {
        await load(`#/p/${p.id}/queue`, { mode });
        const bar = await reads(UNDER(p.name, "Queue"), `${says}, ${p.name}`, `phone-${says}-queue${end}`);
        assert.equal(bar.crumbCut, p === long);
        assert.ok(bar.level <= 1.5, `the title is level with its crumb: ${J(bar)}`);
        assert.ok(bar.end >= 16, `the title ends on the page's gutter: ${J(bar)}`);
      }
    }
    /** Home's: one name, level with its crumb, All projects whole beside it. */
    const home = async (what, shot) => {
      const bar = await reads(UNDER("Home", "Queue"), what, shot);
      assert.ok(bar.level <= 1.5, `${what}: the title is level with its crumb: ${J(bar)}`);
      assert.ok(bar.free >= 8, `${what}: the title clear of All projects: ${J(bar)}`);
    };
    await load("#/queue");
    await home("Home's", "phone-dark-queue-home");
    await narrowest(app);
    await home("Home's on the narrowest phone");
    await load(`#/p/${long.id}/queue`);
    await reads(UNDER(LONG, "Queue"), "a long name on the narrowest phone");
  }));

test("a narrow pop-out: opened on a Queue it says whose under the title, gone on to a project's stands under its crumb", LIVE, (t) =>
  opened(t, { width: 480, height: 800 }, async ({ short, load, go, reads }) => {
    await load(`#/p/${short.id}/queue`, { popout: true });
    await reads(ALONE("Queue", short.name), "opened on the queue", "popout-narrow-dark-queue");
    await load("#/queue", { popout: true });
    await reads(ALONE("Queue", "Home"), "opened on Home's queue");
    await load(at(short, false), { popout: true });
    await reads(ALONE(short.name), "opened on the project");
    await go(short, "queue");
    await reads(UNDER(short.name, "Queue"), "gone on to the queue");
  }));

test("in Chinese: the title is the app's own word, whole, the crumb the name somebody wrote", LIVE, async (t) => {
  process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "i18n_chinese" });
  await opened(t, PHONE, async ({ app, short, long, load, go, reads }) => {
    await load(at(short));
    for (const [locale, word, queue] of [["zh-CN", "概览", "队列"], ["zh-TW", "總覽", "佇列"], ["en", "Overview", "Queue"]]) {
      cmd(app.hub, "member.set_ui_prefs", { locale });
      await reads(UNDER(short.name, word), locale, locale === "en" ? "" : `phone-dark-overview-${locale}`);
      await go(long, "queue");
      await reads(UNDER(LONG, queue), `${locale}, a long name's queue`);
      await go(short, "overview");
    }
  });
});
