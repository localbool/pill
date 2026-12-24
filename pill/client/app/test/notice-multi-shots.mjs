// Notices that deliver several files and carry links (itm_01MAACWTR3THAZQK10E1KEKQ81), pictured and measured in a
// headless Chrome against the demo hub, for the 4-layer UI gate's Step 3: on the desktop (1440x900), a tablet (834x1194,
// coarse) and a phone (390x844, coarse), in Ink and Paper:
//   1  the Inbox's Notices: a notice of three files and two links, one of links alone, one of three files alone, and the
//      seed's notice of one file, each as one line of tokens under its title (`+2 more, 2 links`), never a sentence;
//   2  Notice Focus of the three files and two links: the links as cards under the words, the file count in the facts,
//      then every file, each with its own bar (2b scrolled to the second file);
//   3  the sheet of the links-only notice: its three link cards under its words.
// Not a test file (the browser suites run where Chrome and the stand-in hub are built): it writes every measure to
// notes.json, and exits 1 on any fault or when a picture is missing.
//
//   CHROME=… node test/notice-multi-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, registerKept, rows, seedDeliverables } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/notice-multi");
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const notes = [];
const faults = [];
const measured = {};
const taken = [];

const app = await openApp({ width: 1440, height: 900 });
await app.listen();
const tryStep = async (what, fn) => {
  try {
    return await fn();
  } catch (e) {
    faults.push(`${what}: ${String(e.message ?? e).slice(0, 400)}`);
    return null;
  }
};
const check = (what, ok, seen) => {
  if (!ok) faults.push(`${what}: ${J(seen)}`);
};

const LINKS = [
  { url: "https://example.com/board-pack/q4", title: "Q4 board pack (shared drive)", note: "Final copy for Friday" },
  { url: "https://example.com/runs/412", title: "", note: "" },
];
const LINKS_ONLY = [
  { url: "https://example.com/launch/checklist", title: "Launch checklist", note: "Every box ticked but legal" },
  { url: "https://status.example.com", title: "Status page" },
  { url: "https://example.com/pr/4821", title: "#4821 Faster cold starts" },
];

/** The seed's file and two more in the same project and thread, and three notices about them. */
function seed(hub) {
  const world = seedDeliverables(hub);
  const { project, thread } = world;
  const md = registerKept(hub, { project, thread, name: "Board memo.md", mime: "text/markdown", bytes: Buffer.from("# Board memo\n\nThe Q4 budget holds. Maghreb grows by 2,000; Levant gives it up.\n\n- Revenue on plan\n- Opex 3% under\n", "utf8") });
  const csv = registerKept(hub, { project, thread, name: "Regional split.csv", mime: "text/csv", bytes: Buffer.from("region,q3,q4\nMaghreb,10000,12000\nLevant,14000,12000\nGulf,22000,22000\n", "utf8") });
  const posted = (text, extra = {}) => {
    const key = `nm-${Math.random().toString(36).slice(2, 10)}`;
    const o = cmd(hub, "notice.post", { text, key, ...(project ? { project } : {}), thread, ...extra }, thread);
    const id = J(o).match(/ntc_[0-9A-HJKMNP-TV-Z]{26}/)?.[0] ?? rows(hub, "notice").find((n) => n.text === text)?.id;
    if (!id) throw new Error(`notice not posted: ${J(o).slice(0, 400)}`);
    return id;
  };
  const files = [world.deliverable, md, csv];
  const pin = (notice, ids) => cmd(hub, "deliverable.pin", { notice, deliverables: ids.map((deliverable) => ({ deliverable })) }, thread);
  const combined = posted("The Q4 board pack is ready\n\nThe budget, the memo and the regional split are final. The shared copy and the test run are linked.", { links: LINKS });
  pin(combined, files);
  const linksOnly = posted("Launch links for Friday\n\nThe checklist, the status page and the PR that gates the deploy.", { links: LINKS_ONLY });
  const filesOnly = posted("Three drafts are ready for review");
  pin(filesOnly, [md, csv, world.deliverable]);
  return { ...world, combined, linksOnly, filesOnly };
}

const DEVICES = [
  { name: "desktop", size: { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, touch: false },
  { name: "tablet", size: { width: 834, height: 1194, deviceScaleFactor: 1, mobile: false }, touch: true },
  { name: "phone", size: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, touch: true },
];

/** A notice's row in either Inbox: its attachment line's words, and whether its box overflows the row. */
const ROW = (id) => `(() => {
  const li = document.querySelector('.main li[data-notice-id=${J(id)}]');
  if (!li) return null;
  const att = li.querySelector('.akno-att, .mbi-att');
  const r = (e) => { const b = e.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), w: Math.round(b.width), h: Math.round(b.height) }; };
  return {
    name: att?.querySelector('.akno-att-n, .mbi-att-n')?.textContent ?? null,
    meta: att?.querySelector('.akno-att-s, .mbi-att-s')?.textContent ?? null,
    icon: att?.querySelector('.ic use')?.getAttribute('href') ?? null,
    att: att ? r(att) : null,
    row: r(li),
    wraps: att ? att.querySelector('.akno-att-n, .mbi-att-n').getBoundingClientRect().height > 24 : false,
    overflow: document.scrollingElement.scrollWidth - innerWidth,
  };
})()`;

const FOCUS = `(() => {
  const f = document.querySelector('.akn-focus');
  if (!f) return null;
  const facts = [...f.querySelectorAll('.akn-facts dt')].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]);
  return {
    files: f.querySelectorAll('.akn-file').length,
    surfaces: f.querySelectorAll('.akn-file section.dlv').length,
    label: f.querySelector('section.akpin')?.getAttribute('aria-label') ?? null,
    links: [...f.querySelectorAll('.akn-links a.rbk-link')].map((a) => [a.getAttribute('href'), a.querySelector('b')?.textContent]),
    facts,
    ways: f.querySelector('.akn-ways') ? true : false,
    overflow: document.scrollingElement.scrollWidth - innerWidth,
  };
})()`;

const SHEET = `(() => {
  const s = document.querySelector('.u-sheet.mbi-sheet');
  if (!s) return null;
  return { solo: s.classList.contains('mbi-solo'), links: [...s.querySelectorAll('.mbi-links a.rbk-link')].map((a) => [a.getAttribute('href'), a.querySelector('b')?.textContent, a.getBoundingClientRect().height]) };
})()`;

try {
  const s = seed(app.hub);
  notes.push(`seeded: ${J({ combined: s.combined, linksOnly: s.linksOnly, filesOnly: s.filesOnly, single: s.notice })}`);
  const shot = async (name) => {
    await sleep(500);
    await app.shot(join(out, `${name}.png`));
    taken.push(name);
  };
  const go = async (screen) => {
    await app.run(`(window.__pill.go({ project: null, screen: ${J(screen)} }), true)`);
    await sleep(800);
  };
  const scrollTop = () => app.run(`(() => { for (const b of document.querySelectorAll('.main .u-body, .main, .main .mbi-scroll')) b.scrollTop = 0; return true; })()`);
  for (const d of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", d.size);
    await app.send("Emulation.setTouchEmulationEnabled", d.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const [mode, theme] of [
      ["ink", "dark"],
      ["paper", "light"],
    ]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
      await app.send("Emulation.setEmulatedMedia", { features: d.touch ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [] });
      const tag = `${d.name}-${theme}`;

      // 1. The Inbox's notices.
      await go({ kind: "needs" });
      await tryStep(`${tag} inbox`, async () => {
        if (d.name === "phone") await app.run(`(document.querySelector('.main.mbi #mbi-tab-notices')?.click(), true)`);
        await app.until(`!!document.querySelector('.main li[data-notice-id=${J(s.combined)}] :is(.akno-att, .mbi-att)') && !!document.querySelector('.main li[data-notice-id=${J(s.linksOnly)}] :is(.akno-att, .mbi-att)')`, 20_000);
        await app.run(`(() => { const li = document.querySelector('.main li[data-notice-id=${J(s.combined)}]'); li?.scrollIntoView({ block: 'center' }); return true; })()`);
      });
      const rowsSeen = {};
      for (const [k, id] of [["combined", s.combined], ["linksOnly", s.linksOnly], ["filesOnly", s.filesOnly], ["single", s.notice]]) rowsSeen[k] = await app.run(ROW(id)).catch((e) => ({ error: String(e) }));
      measured[`${tag}-inbox`] = rowsSeen;
      check(`${tag} combined row`, rowsSeen.combined?.meta === "+2 more, 2 links" && /i-doc/.test(rowsSeen.combined?.icon ?? ""), rowsSeen.combined);
      check(`${tag} links-only row`, rowsSeen.linksOnly?.name === "Launch checklist" && rowsSeen.linksOnly?.meta === "+2 more" && /i-link/.test(rowsSeen.linksOnly?.icon ?? ""), rowsSeen.linksOnly);
      check(`${tag} files-only row`, rowsSeen.filesOnly?.name === "Board memo.md" && rowsSeen.filesOnly?.meta === "+2 more", rowsSeen.filesOnly);
      check(`${tag} single row`, /delivered/i.test(rowsSeen.single?.meta ?? ""), rowsSeen.single);
      for (const [k, r] of Object.entries(rowsSeen)) check(`${tag} ${k} row stays on one line, inside the page`, r && !r.wraps && r.overflow <= 0 && (!r.att || r.att.r <= r.row.r + 1), r);
      // What runs past the Inbox's own pane, sideways (its scroller's width over its box), by element: said, not judged.
      measured[`${tag}-inbox-wide`] = await app.run(`(() => {
        const out = [];
        for (const m of document.querySelectorAll('.main, .main .u-body, .main .mbi-scroll')) {
          if (m.scrollWidth <= m.clientWidth) continue;
          const edge = m.getBoundingClientRect().left + m.clientWidth;
          const past = [...m.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > edge + 0.5 && e.getBoundingClientRect().width > 0).slice(0, 12).map((e) => (e.tagName.toLowerCase() + '.' + [...e.classList].join('.')).slice(0, 80) + ' r=' + Math.round(e.getBoundingClientRect().right));
          out.push({ el: m.className.slice(0, 60), scrollWidth: m.scrollWidth, clientWidth: m.clientWidth, edge: Math.round(edge), past });
        }
        return out;
      })()`).catch((e) => ({ error: String(e) }));
      await shot(`${tag}-1-inbox`);

      // 2. Notice Focus: the three files and two links.
      await go({ kind: "needs", notice: s.combined });
      // Three slots; the first file opened at once, the ones below it waiting until they come near the screen.
      await tryStep(`${tag} focus`, () => app.until(`document.querySelectorAll('.akn-focus .akn-file').length === 3 && !!document.querySelector('.akn-focus .akn-file:first-child section.dlv') && document.querySelectorAll('.akn-focus .akn-links a.rbk-link').length === 2`, 30_000));
      await sleep(1200);
      await scrollTop();
      const focus = await app.run(FOCUS).catch((e) => ({ error: String(e) }));
      measured[`${tag}-focus`] = focus;
      check(`${tag} focus files`, focus?.files === 3 && focus?.surfaces >= 1 && focus?.label === "Delivered files", focus);
      // A file far under the first is still waiting, in a file's room (lazy, `.akn-file-wait`).
      measured[`${tag}-focus-lazy`] = await app.run(`(() => { const s = document.querySelectorAll('.akn-focus .akn-file'); return [...s].map((f) => ({ drawn: !!f.querySelector('section.dlv'), waiting: !!f.querySelector('.akn-file-wait'), h: Math.round(f.getBoundingClientRect().height) })); })()`).catch((e) => ({ error: String(e) }));
      const lazy = measured[`${tag}-focus-lazy`];
      check(`${tag} focus: the first file drawn, each waiting slot a file's room`, Array.isArray(lazy) && lazy[0]?.drawn && lazy.every((f) => f.drawn || (f.waiting && f.h >= 280)), lazy);
      check(`${tag} focus links`, J(focus?.links) === J([[LINKS[0].url, LINKS[0].title], [LINKS[1].url, "example.com"]]), focus?.links);
      check(`${tag} focus facts`, (focus?.facts ?? []).some(([k, v]) => k === "Files" && v === "3"), focus?.facts);
      check(`${tag} focus fits`, (focus?.overflow ?? 1) <= 0, focus);
      await shot(`${tag}-2a-focus`);
      await tryStep(`${tag} focus second file`, async () => {
        await app.run(`(document.querySelectorAll('.akn-focus .akn-file')[1].scrollIntoView({ block: 'start' }), true)`);
        // Scrolled to, the second file opens.
        await app.until(`!!document.querySelectorAll('.akn-focus .akn-file')[1]?.querySelector('section.dlv')`, 20_000);
        await sleep(1200);
        await app.run(`(document.querySelectorAll('.akn-focus .akn-file')[1].scrollIntoView({ block: 'start' }), true)`);
      });
      await shot(`${tag}-2b-focus-second-file`);

      // 3. The links-only notice's sheet, from the Inbox.
      await go({ kind: "needs" });
      await tryStep(`${tag} sheet`, async () => {
        if (d.name === "phone") await app.run(`(document.querySelector('.main.mbi #mbi-tab-notices')?.click(), true)`);
        await app.until(`!!document.querySelector('.main li[data-notice-id=${J(s.linksOnly)}] :is(.akno-face, .mbi-face)')`, 20_000);
        await app.run(`(document.querySelector('.main li[data-notice-id=${J(s.linksOnly)}] :is(.akno-face, .mbi-face)').click(), true)`);
        await app.until(`document.querySelectorAll('.u-sheet.mbi-sheet .mbi-links a.rbk-link').length === 3`, 10_000);
      });
      const sheet = await app.run(SHEET).catch((e) => ({ error: String(e) }));
      measured[`${tag}-sheet`] = sheet;
      check(`${tag} sheet links`, sheet && !sheet.solo && sheet.links.length === 3 && sheet.links[0][1] === "Launch checklist", sheet);
      if (d.touch) check(`${tag} sheet link targets`, (sheet?.links ?? []).every((l) => l[2] >= 44), sheet?.links);
      await shot(`${tag}-3-sheet-links`);
      await app.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true`);
      await sleep(400);
    }
  }
  const errors = app.said.filter((m) => (m.level === "error" && !m.text.startsWith("[network]")) || /PRIMITIVE_IN_EFFECT_CALLBACK|CLEANUP_IN_FORBIDDEN_SCOPE/.test(m.text));
  if (errors.length) faults.push(`console errors: ${J(errors.slice(0, 10))}`);
} catch (e) {
  faults.push(`run: ${String(e.stack ?? e).slice(0, 800)}`);
} finally {
  await app.close();
}
writeFileSync(join(out, "notes.json"), J({ taken, faults, notes, measured }, null, 2));
console.log(J({ taken: taken.length, faults, notes }, null, 2));
if (faults.length || taken.length < DEVICES.length * 2 * 4) process.exit(1);
