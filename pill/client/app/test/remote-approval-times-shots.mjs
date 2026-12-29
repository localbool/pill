// When a remote command's standing approval was last used, on the real app over the demo's hub: Places' Home server,
// Remote commands, with an approval used two hours ago, one used two weeks ago ("3 runs" beside "last 13 Dec", never
// "13 Dec" alone, which would read as three runs on that day) and two last used in another year, one of them a project
// whose name is one long word. On the desktop (1440x900, a mouse), a tablet (834x1194) and a phone (390x844, a finger),
// Dark and Light. Checked as each is taken: what a row says, that its name and each fact keep to one line inside it,
// and where the use stands: under the name on the phone, else at the row's end beside Revoke.
//   node test/remote-approval-times-shots.mjs [out dir]     (a release pill-hub built, CHROME set)
// SHOTS=desktop,tablet,phone picks the frames.
//
// The approvals are the hub's own (`rule.add`). Only what weeks of use would leave, how many runs each let through and
// when the last was, is written straight to the demo's record before the hub is started again on it.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { cmd, openApp, rows } from "./browser.mjs";

const J = JSON.stringify;
const out = process.argv[2] ?? "/tmp/remote-approval-times-shots";
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const only = (process.env.SHOTS ?? "desktop,tablet,phone").split(",");
const FRAMES = { desktop: [1440, 900, false], tablet: [834, 1194, true], phone: [390, 844, true] };
const FINGER = [["pointer", "coarse"], ["hover", "none"], ["any-pointer", "coarse"], ["any-hover", "none"]].map(([name, value]) => ({ name, value }));
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A project's name with nowhere to break but inside the word. */
const LONG = "Infrastructure";
/** The date `at` is on, as a time a week old or more is said: `13 Dec`, and `13 Dec 2025` in another year. */
const dateOf = (at) => {
  const d = new Date(at);
  return `${d.getDate()} ${d.toLocaleString("en-US", { month: "short" })}${d.getFullYear() === new Date().getFullYear() ? "" : ` ${d.getFullYear()}`}`;
};

/** Each approval's row, by its rule: what it says, on how many lines, and where its use stands. */
const ROWS = `Object.fromEntries([...document.querySelectorAll('.us-page [data-rule]')].map((li) => {
  const box = li.getBoundingClientRect();
  const name = li.querySelector('.us-row-n');
  const words = document.createRange();
  words.selectNodeContents(name);
  const n = words.getBoundingClientRect();
  const use = li.querySelector('.prc-use');
  const u = use.getBoundingClientRect();
  const parts = [...use.querySelectorAll(':scope > .num')];
  const revoke = li.querySelector('.prc-rv')?.getBoundingClientRect();
  return [li.dataset.rule, {
    name: name.textContent.trim(),
    nameLines: new Set([...words.getClientRects()].map((r) => Math.round(r.top))).size,
    use: parts.map((p) => p.textContent),
    lines: parts.map((p) => { const r = document.createRange(); r.selectNodeContents(p); return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size; }),
    fits: parts.every((p) => { const b = p.getBoundingClientRect(); return b.left >= box.left && b.right <= box.right && p.scrollWidth <= p.clientWidth + 1; }),
    inLine: !!use.closest('.us-row-s'),
    inValue: !!use.closest('.us-row-v'),
    below: u.top >= n.bottom - 1,
    startsWithName: Math.abs(u.left - n.left) <= 1,
    besideRevoke: !!revoke && u.left > n.right && u.right <= revoke.left && Math.abs((u.top + u.bottom) / 2 - (revoke.top + revoke.bottom) / 2) <= 2,
  }];
}))`;
/** Each use squeezed until its facts wrap, the page read `dir`: how far each fact starts from the name's own start. */
const WRAPPED = (dir) => `(() => {
  document.documentElement.dir = ${J(dir)};
  const out = Object.fromEntries([...document.querySelectorAll('.us-page [data-rule]')].map((li) => {
    const use = li.querySelector('.prc-use');
    const facts = [...use.querySelectorAll(':scope > .num')];
    // As wide as its longer fact alone, so even the shortest pair has to wrap.
    use.style.width = Math.ceil(Math.max(...facts.map((p) => p.getBoundingClientRect().width))) + 'px';
    const words = document.createRange();
    words.selectNodeContents(li.querySelector('.us-row-n'));
    const n = words.getBoundingClientRect();
    const parts = facts.map((p) => p.getBoundingClientRect());
    const off = parts.map((p) => (${J(dir)} === 'rtl' ? n.right - p.right : p.left - n.left));
    const wrapped = parts[1].top >= parts[0].bottom - 1;
    use.style.width = '';
    return [li.dataset.rule, { wrapped, off }];
  }));
  document.documentElement.removeAttribute('dir');
  return out;
})()`;

for (const frame of only) {
  const [width, height, touch] = FRAMES[frame];
  const app = await openApp({ width, height, hover: !touch, remoteCommands: true, restartable: true, quiet: true });
  try {
    if (touch) {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.send("Emulation.setEmulatedMedia", { features: FINGER });
    }
    const { home, cobalt, harbor } = app.world.remote;
    cmd(app.hub, "project.create", { name: LONG });
    const long = rows(app.hub, "project").find((p) => p.name === LONG)?.id;
    assert.ok(long, `the project ${LONG}`);
    const gate = (place) => `job.remote:${home}:${place}`;
    for (const project of [harbor, long]) cmd(app.hub, "rule.add", { scope: { kind: "project", project }, text: "Run remote commands on Home server without asking", kind: { kind: "standing", standing: { gate: gate(project) } } });
    const used = [
      { place: "-", name: "Outside projects", uses: 5, at: Date.now() - 2.1 * HOUR, says: () => "2 h ago" },
      { place: cobalt, name: "Cobalt", uses: 3, at: Date.now() - 14 * DAY, says: (at) => `last ${dateOf(at)}` },
      { place: harbor, name: "Harbor launch", uses: 12, at: Date.now() - 400 * DAY, says: (at) => `last ${dateOf(at)}` },
      { place: long, name: LONG, uses: 128, at: Date.now() - 400 * DAY, says: (at) => `last ${dateOf(at)}` },
    ];
    for (const u of used) {
      u.id = rows(app.hub, "rule").find((r) => r.state === "active" && r.kind?.standing?.gate === gate(u.place))?.id;
      assert.ok(u.id, `${u.name}'s approval`);
    }
    const db = new DatabaseSync(join(app.hub, "record.db"));
    db.exec("PRAGMA busy_timeout = 5000");
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name).find((t) => /(^|_)rules?$/.test(t));
    for (const u of used) {
      const row = JSON.parse(db.prepare(`SELECT body FROM ${table} WHERE id = ?`).get(u.id).body);
      db.prepare(`UPDATE ${table} SET body = ? WHERE id = ?`).run(J({ ...row, uses: u.uses, last_used: u.at }), u.id);
    }
    db.close();
    await app.restartHub();
    for (const u of used) assert.deepEqual([u.uses, Math.round(u.at)], ((r) => [r.uses, Math.round(r.last_used)])(rows(app.hub, "rule").find((r) => r.id === u.id)), `${u.name}: the hub holds its use`);
    // The device's own copy was level with the hub before that write, which told it of no change: dropped, so the page
    // reads every approval from the hub again.
    await app.send("Page.navigate", { url: "about:blank" });
    await app.send("Storage.clearDataForOrigin", { origin: `http://127.0.0.1:${app.port}`, storageTypes: "indexeddb" });
    await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/` });
    await app.until("typeof __pill !== 'undefined' && __pill.the().status.caughtUp", 30_000);

    for (const theme of ["dark", "light"]) {
      await app.run(`(localStorage.setItem('pill.theme', ${J(theme)}), dispatchEvent(new StorageEvent('storage', { key: 'pill.theme', newValue: ${J(theme)}, storageArea: localStorage })), true)`);
      await app.send("Page.reload");
      await app.until("typeof __pill !== 'undefined' && __pill.whole !== false && __pill.the().status.caughtUp", 30_000);
      await app.run(`(location.hash = '#/settings/places/${home}/remote-commands', true)`);
      await app.until(`document.querySelectorAll('.us-page [data-rule]').length === ${used.length}`, 20_000);
      await app.run("(window.__pill.toasts?.dismissAll?.(), true)");
      await wait(600);
      const said = await app.run(ROWS);
      for (const u of used) {
        const row = said[u.id];
        const at = `${frame} ${theme}, ${u.name}: ${J(row)}`;
        assert.equal(row?.name, u.name, at);
        assert.deepEqual(row.use, [`${u.uses} runs`, u.says(u.at)], at);
        assert.equal(row.nameLines, 1, `the name on one line, never broken inside a word: ${at}`);
        assert.ok(row.fits && row.lines.every((n) => n === 1), `each fact on one line, in its row: ${at}`);
        if (frame === "phone") {
          assert.deepEqual([row.inLine, row.inValue], [true, false], `the use is the row's second line: ${at}`);
          assert.ok(row.below && row.startsWithName, `under the name, from its own start edge: ${at}`);
        } else {
          assert.deepEqual([row.inLine, row.inValue], [false, true], `the use is the row's value: ${at}`);
          assert.ok(row.besideRevoke, `at the row's end, just before Revoke: ${at}`);
        }
      }
      const wide = await app.run("document.documentElement.scrollWidth - document.documentElement.clientWidth");
      assert.ok(wide <= 0, `${frame}: the page scrolls sideways by ${wide}`);
      await app.shot(`${out}/${frame}-${theme}-approvals.png`);
    }
    if (frame === "phone") {
      // Too narrow for both facts on one line, and read from the right: each line still starts where the name does.
      for (const dir of ["ltr", "rtl"]) {
        const starts = await app.run(WRAPPED(dir));
        for (const [id, w] of Object.entries(starts)) assert.ok(w.wrapped && w.off.every((d) => Math.abs(d) <= 1), `${dir}, ${id}: ${J(w)}`);
      }
    }
    console.log(`${frame}: each approval says its runs and when the last was, in its place`);
  } finally {
    await app.close();
  }
}
