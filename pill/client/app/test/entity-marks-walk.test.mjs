// The bare ids an agent's words name are made chips where the words are words, and nowhere marking never reaches: a
// fenced block, an inline code span among other words, a link. Words with no id at all are left exactly as painted.
// (`markEntities` reads a node's own words before its place, and skips the walk for words with no id in them: the
// post-send probe's long task on `@role` sends.)

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);

test("bare ids become chips only in the words: not in a fenced block, a code span among words or a link", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    const t = rows(app.hub, "thread").find((r) => r.title === "Client address in the dashboard");
    assert.ok(t, "the lean seed's discussion");
    await app.run(`__pill.go({ project: ${J(t.project)}, screen: { kind: "thread", id: ${J(t.id)} } })`);
    await app.until(`!!document.querySelector('.th')`);
    const said = [`Look at ${t.id} first.`, "", "```", `grep ${t.id} log.txt`, "```", "", `Run \`open ${t.id}\` and read [the log ${t.id}](https://example.com/log).`].join("\n");
    const plain = "Nothing named here: three steps, then the tests, then a review.";
    await app.run(`(() => { const th = document.querySelector('.th'); const w = document.createElement('div'); w.id = 'mw'; th.append(w); window.__mw = __pillWords.mount(w, { text: ${J(said)}, thread: ${J(t.id)} }); const p = document.createElement('div'); p.id = 'mp'; th.append(p); window.__mp = __pillWords.mount(p, { text: ${J(plain)}, thread: ${J(t.id)} }); return true; })()`);
    await app.until(`!!document.querySelector('#mw .ech[data-entity=${t.id}]')`, 20_000).catch(async (e) => {
      throw new Error(`${e.message}: ${await app.run(`document.querySelector('#mw').innerHTML`)}`);
    });
    const facts = await app.run(`(() => { const w = document.querySelector('#mw'); return { chips: w.querySelectorAll('.ech[data-entity=${t.id}]').length, inPre: w.querySelector('pre')?.textContent.includes(${J(t.id)}) ?? false, preChip: !!w.querySelector('pre .ech'), inCode: [...w.querySelectorAll('code:not(pre code)')].some((c) => c.textContent.includes(${J(t.id)})), codeChip: !!w.querySelector('code:not(pre code) .ech'), link: w.querySelector('a[href="https://example.com/log"]')?.textContent ?? '', linkChip: !!w.querySelector('a[href="https://example.com/log"] .ech') }; })()`);
    assert.equal(facts.chips, 1, `one chip, in the words: ${J(facts)}`);
    assert.equal(facts.inPre, true, "the fenced block keeps the id as written");
    assert.equal(facts.preChip, false, "no chip in the fenced block");
    assert.equal(facts.inCode, true, "the code span among words keeps the id as written");
    assert.equal(facts.codeChip, false, "no chip in the code span");
    assert.ok(facts.link.includes(t.id), `the link keeps its words: ${facts.link}`);
    assert.equal(facts.linkChip, false, "no chip in the link");
    const p = await app.run(`(() => { const p = document.querySelector('#mp'); return { text: p.textContent.trim(), chips: p.querySelectorAll('.ech').length }; })()`);
    assert.deepEqual(p, { text: plain, chips: 0 }, "words with no id are left as painted");
    await app.run(`(window.__mw?.stop?.(), window.__mp?.stop?.(), true)`).catch(() => {});
  } finally {
    await app.close();
  }
});
