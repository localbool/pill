// The sidebar's Settled fold as it comes and goes. A list with nothing settled draws no Settled, from its first load on;
// a thread settled elsewhere (another device, an agent, the hub's own command) brings it, and opened at once it ends
// open, with the thread in it. Two moments could close it: the hub's page read from its own copy just before the settle
// reached it ("none": the fold closes and opens again as the row comes, shell/foldOpen.ts), and the page's answer
// landing before its rows reached the list (the thread read as restored: `@pill/sync`'s engine tells the rows first,
// its working-set.test.ts). Then: each list shown reads its first page of settled threads, once a line, also when it was
// shown before the hub's first welcome, when nothing could be read yet; Settled left open as the column moves to a
// project with none is not drawn there, nor open once a thread settles there; hidden in General, nothing is read.
// Desktop, an iPad and a phone. Needs a headless Chrome (`CHROME`) and a built hub.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const live = !!process.env.CHROME;
const { openApp } = live ? await import("./browser.mjs") : {};
const { reloadCold } = live ? await import("./cold-device.mjs") : {};
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());

const LI = (id) => `document.querySelector('.col li.trw[data-thread-id="${id}"]')`;
const HEAD = `document.querySelector('.col .tfl[aria-label=Settled] .fh')`;
const COUNT = `(${HEAD}?.querySelector('.rc')?.textContent ?? null)`;
const IN_FOLD = (name) => `[...document.querySelectorAll('.col .tfl[aria-label=Settled] .tfl-body li.trw')].some((l) => l.querySelector(':scope>.row .one')?.textContent === ${J(name)})`;
/** Every change to Settled's head from now on: its `aria-expanded`, and whether the fold was there at all. */
const WATCH = `(() => {
  window.__settled = [];
  const say = () => { const h = ${HEAD}; const v = h ? h.getAttribute('aria-expanded') : 'gone'; if (__settled.at(-1) !== v) __settled.push(v); };
  new MutationObserver(say).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-expanded'] });
  say();
  return true;
})()`;

/** Keeps every page of threads the screens ask the hub for from now on, by project and bucket, in `__asked`. */
const ASKS = `(() => { const t = __pill.the(); const ask = t.threadsPage.bind(t); window.__asked = []; t.threadsPage = (q) => { __asked.push([q.project ?? null, q.bucket ?? null].join()); return ask(q); }; return true; })()`;
const READY = `__pill.the().status.workingSetActive === true && __pill.the().status.caughtUp === true`;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const VIEWS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "tablet", width: 834, height: 1194, touch: true },
  { name: "phone", width: 390, height: 844, touch: true, phone: true },
];

for (const v of VIEWS) {
  test(`${v.name}: nothing settled draws no Settled from the first load; a thread settled elsewhere brings it, opened at once it ends open and shows it, restored it goes`, { skip: !live && "CHROME is not set" }, async (t) => {
    // Pressed the moment it is drawn: the window the race lives in. A few times, each on a page of its own.
    for (let n = 0; n < 3; n++) {
      const app = await openApp({ width: v.width, height: v.height, hover: !v.touch, signal: t.signal });
      try {
        if (v.phone) await app.send("Emulation.setDeviceMetricsOverride", { width: v.width, height: v.height, deviceScaleFactor: 2, mobile: true });
        if (v.touch) {
          await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
          await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
        }
        const who = `${v.name} #${n}`;
        const title = `Settled elsewhere ${v.name} ${n}`;
        const id = cmd(app.hub, "thread.create", { title, harness: "claude-code" }).result.output.row.id;
        await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
        // A device that holds nothing loads the app: Settled is watched from before its first draw.
        await app.send("Page.addScriptToEvaluateOnNewDocument", { source: WATCH });
        await reloadCold(app);
        await app.until(`${READY} && !!${LI(id)}`, 30_000);
        await pause(1000);
        assert.ok(await app.run(`!${HEAD}`), `${who}: nothing settled, no Settled`);
        assert.deepEqual(await app.run(`__settled`), ["gone"], `${who}: never drawn as the app loaded`);
        // As a press makes it: a tap gives the head no focus (WebKit), a click does; the fold must hold either way.
        await app.run(`(() => {
          const press = () => { const h = ${HEAD}; if (!h) return false; window.__drawn = ${COUNT}; ${v.touch ? "" : "h.focus(); "}h.click(); return true; };
          const seen = new MutationObserver(() => { if (press()) seen.disconnect(); });
          seen.observe(document.querySelector('.col'), { subtree: true, childList: true });
          return true;
        })()`);
        cmd(app.hub, "thread.archive", { thread: id });
        await app.until(`${IN_FOLD(title)} && !${LI(id)}`, 15_000).catch(async (e) => {
          const state = await app.run(`(() => { const f = document.querySelector('.col .tfl[aria-label=Settled]'); return { seen: window.__settled, head: ${HEAD}?.outerHTML.slice(0, 200) ?? null, body: f ? [...f.querySelectorAll('li')].map((l) => l.textContent.trim().slice(0, 60)) : null, inList: !!${LI(id)}, rows: [...document.querySelectorAll('.col li.trw')].map((l) => [l.dataset.rowId?.slice(-6), l.textContent.trim().slice(0, 40)]) }; })()`).catch((x) => String(x));
          throw new Error(`${e.message}\nstate: ${JSON.stringify(state)}`);
        });
        await pause(300);
        const seen = await app.run(`__settled`);
        assert.equal(seen.at(-1), "true", `${who}: ends open (${seen.join(" -> ")})`);
        assert.deepEqual([await app.run(`__drawn`), await app.run(COUNT)], ["1", "1"], `${who}: drawn with its count`);

        // Restored elsewhere, the hub's page having said none before it was settled: Settled goes, though never from under
        // the keyboard, and closed: the next thread settled finds it so.
        cmd(app.hub, "thread.unarchive", { thread: id });
        if (!v.touch) {
          await app.until(`!!${LI(id)} && ${HEAD}?.getAttribute('aria-expanded') === 'false'`, 15_000);
          assert.ok(await app.run(`document.activeElement === ${HEAD}`), `${who}: kept under the keyboard`);
          await app.run(`(document.activeElement.blur(), true)`);
        }
        await app.until(`!!${LI(id)} && !${HEAD}`, 15_000);
        cmd(app.hub, "thread.archive", { thread: id });
        await app.until(`!!${HEAD}`, 15_000);
        await pause(300);
        assert.equal(await app.run(`${HEAD}.getAttribute('aria-expanded')`), "false", `${who}: closed for the next`);
      } finally {
        await app.close();
      }
    }
  });
}

test("a fold that is not paged (Snoozed) goes when the row that held the focus leaves it", { skip: !live && "CHROME is not set" }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const made = (name, args) => cmd(app.hub, name, args).result.output.row.id;
    const project = made("project.create", { name: "Naps" });
    const id = made("thread.create", { project, title: "A nap", harness: "claude-code" });
    cmd(app.hub, "thread.snooze", { thread: id, until: Date.now() + 86_400_000 });
    const NAPS = `document.querySelector('.col .tfl[aria-label=Snoozed]')`;
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
    await app.until(`!!${NAPS}?.querySelector('.fh')`, 15_000);
    await app.run(`(${NAPS}.querySelector('.fh').click(), true)`);
    await app.until(`!!${NAPS}?.querySelector('li.trw .row')`, 10_000);
    assert.ok(await app.run(`(() => { const r = ${NAPS}.querySelector('li.trw .row'); r.focus(); return ${NAPS}.contains(document.activeElement); })()`), "the row holds the focus");
    cmd(app.hub, "thread.snooze", { thread: id });
    await app.until(`!!${LI(id)} && !${NAPS}`, 15_000);
  } finally {
    await app.close();
  }
});

test("each project shown reads its first page of settled threads once; Settled left open is not drawn in a project with none, nor open once a thread settles there; hidden in General, nothing is read", { skip: !live && "CHROME is not set" }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const made = (name, args) => cmd(app.hub, name, args).result.output.row.id;
    const [a, b, none, bare, never] = ["Settled reads A", "Settled reads B", "Settled none", "Settled none either", "Settled never shown"].map((name) => made("project.create", { name }));
    const open = {};
    for (const project of [a, b, none, bare, never]) open[project] = made("thread.create", { project, title: `Open in ${project}`, harness: "claude-code" });
    for (const project of [a, b, never]) cmd(app.hub, "thread.archive", { thread: made("thread.create", { project, title: `Done in ${project}`, harness: "claude-code" }) });
    const go = async (project) => {
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
      await app.until(`document.querySelector('.col').textContent.includes(${J(`Open in ${project}`)})`, 15_000);
    };
    // Loaded again on a project, holding nothing: Home's lists are not read on this line.
    await go(bare);
    await reloadCold(app);
    await app.until(`${READY} && document.querySelector('.col').textContent.includes(${J(`Open in ${bare}`)})`, 30_000);
    await pause(1000);
    await app.run(ASKS);
    const asked = (project) => app.run(`__asked.filter((k) => k === ${J(`${project ?? ""},settled`)}).length`);

    await go(a);
    await app.until(`${HEAD}?.getAttribute('aria-expanded') === 'false' && ${COUNT} === '1'`, 15_000);
    assert.equal(await asked(a), 1, "read as the project is shown, its fold closed");
    await app.run(`${HEAD}.click()`);
    await app.until(IN_FOLD(`Done in ${a}`), 15_000);
    await go(b);
    await app.until(`${HEAD}?.getAttribute('aria-expanded') === 'true' && ${IN_FOLD(`Done in ${b}`)}`, 15_000);

    // On, with Settled open, to a project with nothing settled, and from it to another.
    for (const project of [none, bare]) {
      await go(project);
      await app.until(`!${HEAD}`, 10_000);
      await pause(500);
      assert.ok(await app.run(`!${HEAD}`), "nothing settled, no Settled");
      assert.equal(await asked(project), project === none ? 1 : 0, "read once a line");
    }
    cmd(app.hub, "thread.archive", { thread: open[bare] });
    await app.until(`${COUNT} === '1'`, 15_000);
    await pause(300);
    assert.equal(await app.run(`${HEAD}.getAttribute('aria-expanded')`), "false", "settled there later: closed");

    // Back again: read already, not asked twice.
    await go(a);
    await app.until(`${COUNT} === '1'`, 15_000);
    await pause(300);
    assert.deepEqual([await asked(a), await asked(b), await asked(none), await asked(never)], [1, 1, 1, 0], "once a list a line, and only those shown");

    // Hidden in General: a project not shown before, and Home, ask for their threads and nothing settled.
    assert.equal(await app.run(`__pill.the().setMemberUiPrefs({ hide_settled_discussions: true, hide_settled_threads: true }).answer.then((r) => r.ok)`), true);
    await app.until(`!${HEAD}`, 10_000);
    await go(never);
    await app.until(`__asked.includes(${J(`${never},listed`)})`, 10_000);
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    await app.until(`__asked.includes(",listed")`, 10_000);
    await pause(500);
    assert.deepEqual([await asked(never), await asked(null)], [0, 0], "hidden: nothing settled is asked");
    assert.ok(await app.run(`!${HEAD}`), "hidden: no Settled");
  } finally {
    await app.close();
  }
});

test("Settled open before the first welcome: the project moved to has its first page read once the hub is there, once; closed, the one shown is read alone", { skip: !live && "CHROME is not set" }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, restartable: true, signal: t.signal });
  try {
    const made = (name, args) => cmd(app.hub, name, args).result.output.row.id;
    const [a, b] = ["Early A", "Early B"].map((name) => made("project.create", { name }));
    for (const project of [a, b]) {
      made("thread.create", { project, title: `Open in ${project}`, harness: "claude-code" });
      cmd(app.hub, "thread.archive", { thread: made("thread.create", { project, title: `Done in ${project}`, harness: "claude-code" }) });
    }
    const go = (project) => app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
    const at = (project) => app.until(`document.querySelector('.col').textContent.includes(${J(`Open in ${project}`)})`, 15_000);
    // Both lists read once, so this device's copy holds a settled thread of each to draw with no hub.
    await go(a);
    await at(a);
    await app.until(`!!${HEAD}`, 15_000);
    await app.run(`${HEAD}.click()`);
    await app.until(IN_FOLD(`Done in ${a}`), 15_000);
    await go(b);
    await at(b);
    await app.until(IN_FOLD(`Done in ${b}`), 15_000);
    await pause(1500);

    // The page loaded again while the hub is away: drawn from the copy, before any welcome.
    const early = async (hold_ms) => {
      const r = await fetch(`http://127.0.0.1:${app.port}/__demo/update`, { method: "POST", body: J({ hold_ms }) });
      assert.ok(r.ok, `the hub goes away: ${r.status}`);
      await app.send("Page.navigate", { url: "about:blank" });
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/#/` });
      await app.until(`typeof __pill !== 'undefined' && (() => { try { return !!__pill.the(); } catch { return false; } })() && !!document.querySelector('.col')`, 15_000);
      await app.run(ASKS);
      await go(a);
      await at(a);
      await app.until(`${HEAD}?.getAttribute('aria-expanded') === 'false'`, 10_000);
    };
    const welcomed = () => app.run(`__pill.the().status.workingSetActive === true`);
    const asked = (project) => app.run(`__asked.filter((k) => k === ${J(`${project},settled`)}).length`);

    await early(20_000);
    await app.run(`${HEAD}.click()`);
    await app.until(`${HEAD}?.getAttribute('aria-expanded') === 'true'`, 5_000);
    await go(b);
    await at(b);
    assert.equal(await welcomed(), false, "still before the first welcome");
    assert.deepEqual([await asked(a), await asked(b)], [0, 0], "nothing can be read yet");
    await app.until(`__pill.the().status.workingSetActive === true`, 60_000);
    await app.until(`__asked.includes(${J(`${b},settled`)})`, 10_000);
    await app.until(IN_FOLD(`Done in ${b}`), 15_000);
    // A, then B again, once welcomed: each list once a line.
    await go(a);
    await app.until(`__asked.includes(${J(`${a},settled`)}) && ${IN_FOLD(`Done in ${a}`)}`, 15_000);
    await go(b);
    await app.until(IN_FOLD(`Done in ${b}`), 15_000);
    await pause(400);
    assert.deepEqual([await asked(a), await asked(b)], [1, 1], "once a list a line");

    // Left closed, the welcome reads the list shown, and no other.
    await early(12_000);
    assert.equal(await welcomed(), false, "before the first welcome again");
    await app.until(READY, 60_000);
    await app.until(`__asked.includes(${J(`${a},settled`)})`, 10_000);
    await pause(1000);
    assert.deepEqual([await asked(a), await asked(b)], [1, 0], "closed: the project shown, once");
    assert.equal(await app.run(`${HEAD}?.getAttribute('aria-expanded')`), "false", "and it stays closed");
  } finally {
    await app.close();
  }
});
