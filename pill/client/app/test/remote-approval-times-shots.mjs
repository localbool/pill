// When a remote command's standing approval was last used, on the real app over the demo's hub: Places' Home server,
// Remote commands, with an approval used two hours ago, one used two weeks ago ("3 runs" beside "last 13 Dec", never
// "13 Dec" alone, which would read as three runs on that day) and one last used in another year. On the desktop
// (1440x900, a mouse), a tablet (834x1194) and a phone (390x844, a finger), Dark and Light; what each row says, and
// that it fits, is checked as it is taken.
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
/** The date `at` is on, as a time a week old or more is said: `13 Dec`, and `13 Dec 2025` in another year. */
const dateOf = (at) => {
  const d = new Date(at);
  return `${d.getDate()} ${d.toLocaleString("en-US", { month: "short" })}${d.getFullYear() === new Date().getFullYear() ? "" : ` ${d.getFullYear()}`}`;
};

for (const frame of only) {
  const [width, height, touch] = FRAMES[frame];
  const app = await openApp({ width, height, hover: !touch, remoteCommands: true, restartable: true, quiet: true });
  try {
    if (touch) {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.send("Emulation.setEmulatedMedia", { features: FINGER });
    }
    const { home, cobalt, harbor } = app.world.remote;
    const gate = (place) => `job.remote:${home}:${place}`;
    cmd(app.hub, "rule.add", { scope: { kind: "project", project: harbor }, text: "Run remote commands on Home server without asking", kind: { kind: "standing", standing: { gate: gate(harbor) } } });
    const used = [
      { place: "-", name: "Outside projects", uses: 5, at: Date.now() - 2.1 * HOUR, says: () => "2 h ago" },
      { place: cobalt, name: "Cobalt", uses: 3, at: Date.now() - 14 * DAY, says: (at) => `last ${dateOf(at)}` },
      { place: harbor, name: "Harbor launch", uses: 12, at: Date.now() - 400 * DAY, says: (at) => `last ${dateOf(at)}` },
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
      const said = await app.run(`Object.fromEntries([...document.querySelectorAll('.us-page [data-rule]')].map((li) => { const parts = [...li.querySelectorAll('.prc-use > .num')]; const box = li.getBoundingClientRect(); return [li.dataset.rule, { text: li.textContent, use: parts.map((p) => p.textContent), lines: parts.map((p) => p.getClientRects().length), fits: parts.every((p) => { const b = p.getBoundingClientRect(); return b.left >= box.left && b.right <= box.right && p.scrollWidth <= p.clientWidth + 1; }) }]; }))`);
      for (const u of used) {
        const row = said[u.id];
        assert.ok(row?.text.includes(u.name), `${frame} ${theme}: ${J(said)}`);
        assert.deepEqual(row.use, [`${u.uses} runs`, u.says(u.at)], `${frame} ${theme}: ${J(row)}`);
        assert.ok(row.fits && row.lines.every((n) => n === 1), `${frame} ${theme}: each fact on one line, in its row: ${J(row)}`);
      }
      const wide = await app.run("document.documentElement.scrollWidth - document.documentElement.clientWidth");
      assert.ok(wide <= 0, `${frame}: the page scrolls sideways by ${wide}`);
      await app.shot(`${out}/${frame}-${theme}-approvals.png`);
    }
    console.log(`${frame}: each approval says its runs and when the last was`);
  } finally {
    await app.close();
  }
}
