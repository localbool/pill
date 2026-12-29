// An agent's asks to add and to approve plugins of the member's own, on the real app against a real hub that read their
// files (plugin-ask-world.mjs; itm_01MAS5QZSG2Z8S3XJC2BGHJTWC). At a desktop and under a phone's finger: the Inbox's row to
// approve has no tick and the one to add has; the opened ask, and its card in the thread, say the few facts that decide it
// and fold everything technical behind one line, shut each time it is opened, each fact read the same at both sizes (its
// label in the second colour, its value in the first, from the start edge); nothing runs past its edge; where the
// machine holds no call from elsewhere the ask says that, never that a yes would let one in; and a yes on the open ask
// approves the plugin.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { J, rows, waitFor } from "./asks-interactive-world.mjs";
import { NOT_HELD, SHUT, TICK, TIDES, factsMisread, linesMisread, rowOf, rowsShown, seedPluginAsks } from "./plugin-ask-world.mjs";

const page = (id) => `document.querySelector('.main.akv[data-ask=${J(id)}]')`;
const FOLD = ".um-int-tech > .u-fold-t";
/** An ask's facts standing unfolded, and what is open: `{ facts: [[k, v, help]], open, folds, groups, past }`. */
const read = (el) => `(() => {
  const e = ${el}, said = (dl) => [...dl.children].map((d) => [d.querySelector('dt').textContent, ...[...d.querySelectorAll('dd')].map((x) => x.innerText.trim())]);
  const box = e.getBoundingClientRect(), t = e.querySelector(${J(FOLD)});
  return {
    facts: said(e.querySelector('.rbk-plg > .u-facts')),
    open: t.getAttribute('aria-expanded') === 'true',
    tall: t.getBoundingClientRect().height,
    folds: e.querySelectorAll('.um-int-tech > .u-fold-t, .ak-raw > summary').length,
    groups: [...e.querySelectorAll('.um-int-tech-g')].filter((g) => g.getClientRects().length).map((g) => [g.querySelector('h3').textContent, said(g.querySelector('dl')).map((f) => f[0])]),
    past: [...e.querySelectorAll('.rbk-plg *')].filter((n) => n.getClientRects().length && n.getBoundingClientRect().right > box.right + 0.5).length,
    text: e.innerText,
  };
})()`;

const shown = (others, help) => [["Kind", "Command-line tool"], ["Runs on", "Studio server"], ["Can do", "Full access"], ["Other machines", others, ...(help ? [help] : [])]];
const GROUPS = ["What it runs", "Sign-in", "Other machines", "Plugin file"];

for (const [frame, width, height, finger] of [["desktop", 1440, 900, false], ["phone", 390, 844, true]]) {
  test(`plugin asks, ${frame}: a few facts, one line to open, and no tick to approve with`, { timeout: 180_000 }, async (t) => {
    process.env.PILL_STAND_IN_PLUGINS = "1";
    const app = await openApp({ width, height, signal: t.signal });
    try {
      await app.listen();
      if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      const { asks } = seedPluginAsks(app.hub, app.world.projects[0], ["regionbooks", "staffdesk"]);
      const project = rows(app.hub, "ask").find((a) => a.id === asks.add.id)?.project ?? null;

      await app.run(`__pill.go(${J({ project: null, screen: { kind: "needs" } })})`);
      const row = (ask) => `(() => { const e = ${rowOf(ask.id)}; return { text: e.innerText, tick: e.querySelector(${J(TICK)})?.getAttribute('aria-label') ?? null }; })()`;
      // Read as they are found, in one go: while the list still fills in, a row that stands can fold away behind Show more.
      const [toAdd, toApprove] = await app.until(`${rowsShown([asks.add.id, asks.shipyard.id])} && [${row(asks.add)}, ${row(asks.shipyard)}]`, 20_000);
      assert.match(toApprove.text, /Approve Shipyard[\s\S]*Custom plugin/);
      assert.equal(toApprove.tick, null, "the row to approve ticks nothing");
      assert.equal(toAdd.tick, `Add in test: ${asks.add.title}`, "the row to add keeps its tick");

      const open = async (ask) => {
        await app.run(`__pill.go(${J({ project, screen: { kind: "needs", ask: ask.id } })})`);
        await app.until(`!!${page(ask.id)}?.querySelector(${J(FOLD)})`, 20_000);
        await app.until(`!${page(ask.id)}.querySelector('.rbk-plg').textContent.includes('Not known yet')`, 15_000);
      };
      const press = async (el, want) => {
        await app.run(`${el}.querySelector(${J(FOLD)}).click()`);
        await app.until(`${el}.querySelector(${J(FOLD)}).getAttribute('aria-expanded') === '${want}'`, 5000);
      };
      const FROM = ["From", "example-cli repository\nWritten by Scout", "According to the agent."];
      for (const [ask, question, yes, facts] of [
        [asks.shipyard, "Approve this plugin?", "Approve", shown("Can use it through Studio server")],
        [asks.add, "Add this plugin in test?", "Add in test", [...shown("Cannot use it until approved"), FROM]],
      ]) {
        await open(ask);
        const el = page(ask.id);
        const met = await app.run(read(el));
        assert.deepEqual([met.facts, met.open, met.folds, met.groups, met.past], [facts, false, 1, [], 0]);
        assert.deepEqual(await app.run(factsMisread(el)), []);
        assert.ok(!finger || met.tall >= 44, `${met.tall}px under a finger`);
        assert.ok(met.text.includes(question) && met.text.includes("Custom plugin") && !/Full change|sha256|https?:\/\//.test(met.text), met.text);
        assert.ok(await app.run(`[...${el}.querySelectorAll('button')].some((b) => b.textContent.trim() === ${J(yes)})`), `a button that says ${yes}`);
        await press(el, true);
        const all = await app.run(read(el));
        assert.deepEqual([all.groups.map(([name]) => name), all.past], [GROUPS, 0]);
        assert.deepEqual(await app.run(factsMisread(el)), []);
        assert.deepEqual(all.groups.at(-1)[1], ["Plugin ID", "File", "Checksum"]);
        assert.ok(all.text.includes("DO_NOT_TRACK=1") && all.text.includes("EXAMPLE_TOKEN") && !/request header/i.test(all.text), all.text);
        assert.equal((await app.run(`document.scrollingElement.scrollWidth - innerWidth`)) <= 1, true, "the page runs past the screen");
        // A trigger says the whole command it runs.
        assert.match(all.text, /example --no-color deploys list|shipyard --no-color deploys list/);
        assert.ok(!all.text.includes("arguments added"), all.text);
        // "SHA-256", and the source the agent names, are each one word on one line, never split at a hyphen.
        const whole = await app.run(`[...${el}.querySelectorAll('.um-int-runs-h')].map((w) => [w.textContent, w.offsetHeight < 2 * parseFloat(getComputedStyle(w).lineHeight)])`);
        assert.deepEqual(whole, [...(facts.includes(FROM) ? [["example-cli", true]] : []), ["SHA-256", true]]);
        // Another ask, then this one again: shut, as it is each time.
        await open(ask === asks.add ? asks.shipyard : asks.add);
        await open(ask);
        assert.equal((await app.run(read(el))).open, false, "shut each time it is opened");
      }

      // A hosted server runs on no machine: its host, and that every machine may use it.
      await open(asks.relaynotes);
      assert.deepEqual((await app.run(read(page(asks.relaynotes.id)))).facts, [["Kind", "MCP server"], ["Runs on", "mcp.example.com"], ["Can do", "Reads and makes changes"], ["Other machines", "Can use it"]]);

      // An address a region fills in says every host's part, and each where else its sign-in goes.
      for (const [ask, facts] of [
        [asks.regionbooks, { Address: ["https://books.example.{region.tld}/mcp", "{region.tld} is one of", "com eu com.au"], Addresses: ["Besides the server's own", "accounts.example.org *.example.net"] }],
        [asks.staffdesk, { Addresses: ["Besides the server's own", "login.example.net id.example.org"] }],
      ]) {
        await open(ask);
        const el = page(ask.id);
        assert.deepEqual((await app.run(read(el))).facts[1], ["Runs on", "Hosted server"]);
        await press(el, true);
        for (const [k, lines] of Object.entries(facts)) {
          const drawn = await app.run(`[...[...${el}.querySelectorAll('.um-int-tech dt')].find((d) => d.textContent === ${J(k)}).parentElement.querySelectorAll('.um-int-runs-l')].map((l) => l.innerText.replace(/\\s+/g, ' ').trim())`);
          assert.deepEqual(drawn, lines, k);
        }
        assert.equal((await app.run(read(el))).past, 0);
        assert.deepEqual(await app.run(factsMisread(el)), []);
      }

      // Its card in the thread says the same.
      await app.run(`__pill.go(${J({ project, screen: { kind: "thread", id: asks.shipyard.thread } })})`);
      const card = `[...document.querySelectorAll('article.ask')].find((c) => c.querySelector('h3 span')?.textContent === ${J(asks.shipyard.title)})`;
      await app.until(`!!(${card})?.querySelector(${J(FOLD)}) && !(${card}).textContent.includes('Not known yet')`, 20_000);
      const onCard = await app.run(read(`(${card})`));
      assert.deepEqual([onCard.facts, onCard.open, onCard.folds, onCard.past], [shown("Can use it through Studio server"), false, 1, 0]);
      assert.deepEqual(await app.run(factsMisread(`(${card})`)), []);
      assert.equal(await app.run(`(${card}).querySelector('.rdl') === null`), true, "it holds all of it: no Read it all");

      // The yes on the open ask approves it.
      await open(asks.shipyard);
      await app.run(`[...${page(asks.shipyard.id)}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Approve').click()`);
      await waitFor("the approval answered", () => rows(app.hub, "ask").find((a) => a.id === asks.shipyard.id)?.state === "answered");
      await waitFor("the plugin connected", () => rows(app.hub, "integration_connection").some((c) => c.integration_id === "com.example.shipyard"));
    } finally {
      await app.close();
    }
  });
}

test("plugin asks: more than an ask's blocks hold is still whole behind the one line, in its groups", { timeout: 120_000 }, async (t) => {
  process.env.PILL_STAND_IN_PLUGINS = "1";
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const { asks } = seedPluginAsks(app.hub, app.world.projects[0], ["tidewatch"]);
    const kept = rows(app.hub, "ask").find((a) => a.id === asks.tidewatch.id);
    assert.ok(JSON.stringify(kept.parts[0].blocks).includes("\u2026 (truncated)"), "its blocks were cut");
    await app.run(`__pill.go(${J({ project: kept.project ?? null, screen: { kind: "needs", ask: kept.id } })})`);
    const el = page(kept.id);
    await app.until(`!!${el}?.querySelector(${J(FOLD)}) && !${el}.querySelector('.rbk-plg').textContent.includes('Not known yet')`, 20_000);
    await app.run(`${el}.querySelector(${J(FOLD)}).click()`);
    await app.until(`${el}.querySelector(${J(FOLD)}).getAttribute('aria-expanded') === 'true'`, 5000);
    const all = await app.run(read(el));
    assert.deepEqual([all.facts, all.folds, all.groups.map(([name]) => name), all.past], [shown("Can use it through Studio server"), 1, GROUPS, 0]);
    const triggers = await app.run(`(() => { const d = [...${el}.querySelectorAll('.um-int-tech-g .u-facts > *')].find((d) => d.querySelector('dt').textContent === 'Triggers'); return { heads: [...d.querySelectorAll('.um-int-runs-k')].map((h) => h.textContent), text: d.textContent }; })()`);
    assert.equal(triggers.heads.length, TIDES, "every one of them, each a heading of its own");
    assert.match(triggers.heads[0], /^Tide 0 /);
    assert.match(triggers.heads[1], /^Cut \\u\{2026\} \(truncated\) tide 1 /, "only the hub's mark says that a text was cut");
    assert.match(triggers.heads.at(-1), new RegExp(`^Tide ${TIDES - 1} .* \u00b7 Polls every 1 min$`));
    assert.equal(triggers.text.split("example --no-color deploys list").length - 1, TIDES, "the whole command under each");
    assert.ok(!all.text.includes("\u2026 (truncated)"), "nothing left out");
  } finally {
    await app.close();
  }
});

test("plugin asks: a machine that holds no call from elsewhere is said so, never that a yes lets one in", { timeout: 120_000 }, async (t) => {
  process.env.PILL_STAND_IN_PLUGINS = "unconfined";
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const { asks } = seedPluginAsks(app.hub, app.world.projects[0], ["notedesk"]);
    const project = rows(app.hub, "ask").find((a) => a.id === asks.add.id)?.project ?? null;
    // The first screen opened, as from a notification: no list before it has read what the machine can do.
    for (const ask of [asks.shipyard, asks.add]) {
      await app.run(`__pill.go(${J({ project, screen: { kind: "needs", ask: ask.id } })})`);
      await app.until(`${page(ask.id)}?.querySelector('.rbk-plg')?.textContent.includes('Cannot use it yet')`, 20_000);
      assert.deepEqual((await app.run(read(page(ask.id)))).facts.slice(0, 4), shown("Cannot use it yet", "Not supported on Studio server."));
    }
    // One whose triggers run outside the sandbox says that too, after why, unfolded and under Access, and on its card.
    const three = [...SHUT.cannot("Studio server"), NOT_HELD], ask = asks.notedesk, el = page(ask.id);
    await app.run(`__pill.go(${J({ project, screen: { kind: "needs", ask: ask.id } })})`);
    await app.until(`${el}?.querySelector('.rbk-plg')?.textContent.includes('Cannot use it yet')`, 20_000);
    assert.deepEqual(await app.run(linesMisread(el, "Other machines", three)), []);
    await app.run(`${el}.querySelector(${J(FOLD)}).click()`);
    await app.until(`${el}.querySelector(${J(FOLD)}).getAttribute('aria-expanded') === 'true'`, 5000);
    assert.deepEqual(await app.run(linesMisread(el, "Access", three)), []);
    await app.run(`__pill.go(${J({ project, screen: { kind: "thread", id: ask.thread } })})`);
    const card = `[...document.querySelectorAll('article.ask')].find((c) => c.querySelector('h3 span')?.textContent === ${J(ask.title)})`;
    await app.until(`(${card})?.querySelector('.rbk-plg')?.textContent.includes('Cannot use it yet')`, 20_000);
    assert.deepEqual(await app.run(linesMisread(`(${card})`, "Other machines", three)), []);
  } finally {
    await app.close();
  }
});
