// Pictures for the Step 3 visual audit of board waves/active #45371 (itm_01MACXZSQZG5EBVGZ1K16253WJ, mobile swipe-back
// and Back parity), on the demo's stand-in hub, each in Ink (dark) and Paper (light):
// - phone 390x844 (a finger): a swipe back held part of the way to the project's list (the list peeks under the pane,
//   where it was scrolled, no mark over the pane); held to another thread (the pane stays, the edge's pill says the
//   thread's name); the project's list with no Back in its head (#53300); Home's Inbox and the Settings list with Back;
// - tablet 834x1194 (a finger): a swipe back held part of the way (never the list peeked: the pill alone);
// - desktop 1440x900 (a mouse): the sidebar's Back beside Search and New thread, unchanged;
// - phones 375x812, 430x932 and on their side 844x390 (a finger; Review 2 N5): the list's head, the lockup
//   first and no Back left of it, inside the window.
// What each picture measured is written to notes.txt beside it; a check that fails is said there and the script exits 1.
//
//   CHROME=… DEVICES=phone,tablet,desktop node test/swipe-back-parity-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/swipe-back-parity");
mkdirSync(out, { recursive: true });
const DEVICES = (process.env.DEVICES ?? "phone,tablet,desktop").split(",");
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const notes = [];
const faults = [];
let shots = 0;

const VIEWS = {
  phone: { device: "phone", w: 390, h: 844, touch: true },
  tablet: { device: "tablet", w: 834, h: 1194, touch: true },
  desktop: { device: "desktop", w: 1440, h: 900, touch: false },
  phone375: { device: "phone", w: 375, h: 812, touch: true, head: true },
  phone430: { device: "phone", w: 430, h: 932, touch: true, head: true },
  phoneland: { device: "phone", w: 844, h: 390, touch: true, head: true },
};

/** What a picture shows: the swipe's state, the mark, the list under the pane, Back in each head, sideways overflow. */
const MEASURE = `(() => {
  const a = document.querySelector('.app.r27');
  const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; };
  const m = document.querySelector('.u-swb:not([data-out])');
  const col = a?.querySelector(':scope > .col');
  const back = [...document.querySelectorAll('.app.r27 > .sh > .sh-back, .main .u-bar-back')].filter((b) => b.checkVisibility()).map((b) => ({ label: b.getAttribute('aria-label'), box: r(b) }));
  return {
    hash: location.hash,
    swb: a?.dataset.swbActive ?? null,
    peek: a?.dataset.swbPeek ?? null,
    x: a?.style.getPropertyValue('--swb-x') || null,
    mark: m ? { label: m.querySelector('.u-swb-l')?.textContent ?? null, armed: 'armed' in m.dataset, box: r(m) } : null,
    col: col ? { display: getComputedStyle(col).display, top: Math.round(col.scrollTop) } : null,
    back,
    head: (() => { const h = document.querySelector('.app.r27 > .sh > .sh-back'); return h && h.checkVisibility() ? h.getAttribute('aria-label') : null; })(),
    // The list's head as drawn, in page order: what each child is and its box (Review 2 N5).
    row: (() => { const h = document.querySelector('.app.r27 > .sh'); return h ? [...h.children].filter((c) => c.checkVisibility()).map((c) => ({ k: c.classList.contains('sh-back') ? 'back' : c.classList.contains('wmk') ? 'lockup' : (c.getAttribute('aria-label') || c.className || c.tagName).slice(0, 24), box: r(c) })) : null; })(),
    overflowX: document.documentElement.scrollWidth > innerWidth + 1,
    mode: document.documentElement.dataset.mode,
  };
})()`;

/** The list's head on a phone: the lockup first, no Back left of it (#53300), all of it inside the window. */
const headPlain = (w) => (m) => {
  const row = m.row ?? [];
  if (m.head || row.some((c) => c.k === "back")) return `a Back in the list's head: ${m.head}`;
  if (row[0]?.k !== "lockup") return `the lockup does not lead the head: ${row[0]?.k}`;
  if (row.some((c) => c.box[0] < 0 || c.box[0] + c.box[2] > w)) return "the head runs out of the window";
  return null;
};

async function picture(app, name, check) {
  await sleep(150);
  const m = await app.run(MEASURE);
  await app.shot(join(out, `${name}.png`));
  shots++;
  notes.push(`${name}: ${J(m)}`);
  console.log(`SHOT ${name} ${J(m)}`);
  if (m.overflowX) faults.push(`${name}: sideways overflow`);
  const why = check?.(m);
  if (why) faults.push(`${name}: ${why} ${J(m)}`);
  return m;
}

for (const key of DEVICES) {
  const v = VIEWS[key];
  const app = await openApp({ width: v.w, height: v.h, hover: !v.touch });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: v.w, height: v.h, screenWidth: v.w, screenHeight: v.h, deviceScaleFactor: 0, mobile: v.device === "phone" });
    if (v.touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const touch = (type, x, y) => app.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
    /** A finger in from the left edge, held `dx` across (never let go): `let go` puts it back to the edge first. */
    const hold = async (dx) => {
      const y = Math.round(v.h / 2);
      await touch("touchStart", 6, y);
      for (let i = 1; i <= 12; i++) {
        await touch("touchMove", 6 + Math.round((dx * i) / 12), y);
        await sleep(16);
      }
      await sleep(80);
      return async () => {
        await touch("touchMove", 8, y);
        await sleep(30);
        await touch("touchEnd");
        await app.until(`!document.querySelector('.app.r27[data-swb-active]')`, 3000).catch(() => {});
        await sleep(250);
      };
    };
    const project = app.world.projects[0];
    const threads = rows(app.hub, "thread").filter((t) => t.project === project && t.title);
    const [a, b] = threads;
    for (const mode of ["ink", "paper"]) {
      const base = `${v.device}-${v.w}x${v.h}${v.touch ? "-coarse" : "-fine"}-${mode}`;
      const section = async (name, fn) => {
        try {
          await fn();
        } catch (e) {
          faults.push(`${base}-${name}: ${String(e.message ?? e).slice(0, 300)}`);
          console.log(`SHOT-FAIL ${base}-${name} ${String(e.message ?? e).slice(0, 300)}`);
        }
      };
      if (v.touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }] });
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}&h=${base}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main')`, 30_000);
      const go = async (place, ready) => {
        await app.run(`__pill.go(${J(place)})`);
        await app.until(ready, 15_000);
        await sleep(600);
      };
      const list = { project, screen: { kind: "none" } };
      const thread = (t) => ({ project, screen: { kind: "thread", id: t.id } });
      const threadUp = v.device === "phone" ? `!!document.querySelector('.app.r27.phn:not(.side) > .th')` : `!!document.querySelector('.app.r27 > .th')`;

      if (v.head) {
        // The list's head on the narrowest and widest phones, and on its side.
        await section("list-head", async () => {
          await go(thread(a), threadUp);
          await go(list, `!!document.querySelector('.app.r27.side > .col')`);
          await picture(app, `${base}-list-head`, headPlain(v.w));
        });
        continue;
      }

      if (!v.touch) {
        // A desktop: the sidebar's Back beside Search and New thread after a thread, as it was.
        await section("sidebar-back", async () => {
          await go(list, `!!document.querySelector('.col')`);
          await go(thread(a), threadUp);
          await picture(app, `${base}-sidebar-back`, (m) => (m.back.some((x) => /^Back to /.test(x.label ?? "")) ? null : "no sidebar Back"));
        });
        continue;
      }

      await section("swipe-to-list", async () => {
        await go(list, `!!document.querySelector('.col')`);
        // Scrolled for real (Review 1 P2-3): past the column's put-back window (`sidebarScroll.ts` RESTORE_FOR_MS), read
        // back once it holds.
        let scrolled = 0;
        for (let i = 0; i < 12 && scrolled < 40; i++) {
          await sleep(250);
          await app.run(`(() => { const c = document.querySelector('.app.r27 > .col'); c.scrollTop = Math.min(160, c.scrollHeight - c.clientHeight); })()`);
          await sleep(250);
          scrolled = await app.run(`Math.round(document.querySelector('.app.r27 > .col').scrollTop)`);
        }
        if (v.device === "phone" && scrolled < 40) throw new Error(`the list would not scroll: ${scrolled}`);
        await go(thread(a), threadUp);
        const letGo = await hold(Math.round(v.w * 0.42));
        await picture(app, `${base}-swipe-to-list`, (m) => {
          if (v.device !== "phone") return m.peek ? "a tablet never peeks the list" : m.mark ? null : "no mark";
          if (m.peek !== "side") return "Back goes to the list: it should peek";
          if (m.mark) return "a mark over the sliding pane";
          if (Math.abs(m.col.top - scrolled) > 1 || m.col.top < 40) return `the list peeks at ${m.col.top}, not where it was scrolled (${scrolled})`;
          if (m.head) return `a Back in the peeked list's head: "${m.head}"`;
          return null;
        });
        await letGo();
      });

      await section("swipe-to-thread", async () => {
        await go(thread(a), threadUp);
        await go(thread(b), threadUp);
        const letGo = await hold(Math.round(v.w * 0.42));
        await picture(app, `${base}-swipe-to-thread`, (m) => (m.peek ? "peeked the list for a Back to a thread" : m.swb ? "the pane moved for a Back to a thread" : m.mark?.label !== a.title ? `the pill should say "${a.title}"` : null));
        await letGo();
      });

      if (v.device === "phone") {
        await section("list-back", async () => {
          await go(thread(a), threadUp);
          await go(list, `!!document.querySelector('.app.r27.side > .col')`);
          await picture(app, `${base}-list-back`, headPlain(v.w));
        });
        await section("inbox-back", async () => {
          await go(thread(a), threadUp);
          await go({ project: null, screen: { kind: "needs" } }, `!!document.querySelector('.main.mbi h1')`);
          await picture(app, `${base}-inbox-back`, (m) => (m.back.length ? null : "no Back on Home's Inbox with a screen behind it"));
        });
        await section("settings-back", async () => {
          await go(thread(a), threadUp);
          await go({ project: null, screen: { kind: "settings-page" } }, `!!document.querySelector('.us-root')`);
          await picture(app, `${base}-settings-back`, (m) => (m.back.length ? null : "no Back on the Settings list with a screen behind it"));
        });
      }
    }
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), [...notes, "", "FAULTS:", ...faults].join("\n") + "\n");
console.log(`SHOTS_DONE ${shots} FAULTS ${faults.length}`);
for (const f of faults) console.log(`FAULT ${f}`);
process.exit(faults.length ? 1 : 0);
