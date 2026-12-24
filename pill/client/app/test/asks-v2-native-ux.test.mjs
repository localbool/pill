// Asks v2, slice 3c. The record's own asks drawn as what they would do: a thread's change to a pinned wiki page as
// facts and a diff of the page (a note pinned to one of its lines goes with the answer), "Update wiki" its button and a
// yes writes the page; an outcome Hive proposes with its statement, "Create outcome"; an integration with the probe it
// runs as code, "Create integration". None of them repeats its words as a wall under the blocks; a change from before
// blocks still reads as it did. At 1440 and 390, in Dark and in Light, nothing runs past the screen.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { bareControls } from "./controls.mjs";
import { load } from "./ts.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const cmd = (hub, name, args, thread) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), ...(thread ? ["--as-thread-id", thread] : []), "--data", hub], { stdio: ["ignore", "pipe", "pipe"] }).toString());
const madeId = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;
const askOf = (out) => out?.result?.output?.ask ?? out?.output?.ask ?? null;
const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (what, get, ms = 15_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(150);
  }
};

test("native asks, as pure functions: the main button says what a yes does, and a quiet word what it is about", async () => {
  const N = await load("asks/native");
  const change = (of) => ({ spec: { kind: "change", of } });
  const setting = (name, args = {}) => change({ kind: "setting", command: { name, args } });
  assert.equal(N.primaryLabel(setting("wiki.write"), "Make it"), "Update wiki");
  assert.equal(N.primaryLabel(setting("wiki.pin", { pinned: true }), "Make it"), "Pin wiki doc");
  assert.equal(N.primaryLabel(setting("wiki.pin", { pinned: false }), "Make it"), "Unpin wiki doc");
  assert.equal(N.primaryLabel(setting("connection.make"), "Make it"), "Create integration");
  assert.equal(N.primaryLabel(setting("connection.update"), "Make it"), "Update integration");
  assert.equal(N.primaryLabel(setting("rule.add"), "Make it"), "Add rule");
  assert.equal(N.primaryLabel(setting("role.update"), "Make it"), "Update role");
  assert.equal(N.primaryLabel(setting("playbook.create"), "Make it"), "Save playbook");
  assert.equal(N.primaryLabel(setting("job.start"), "Make it"), "Run command");
  assert.equal(N.primaryLabel(setting("project.rename"), "Make it"), "Make it", "anything else as it was");
  assert.equal(N.primaryLabel(change({ kind: "outcome", title: "x" }), "Make it"), "Create outcome");
  assert.equal(N.primaryLabel(change({ kind: "routine", routine: {} }), "Make it"), "Create routine");
  assert.equal(N.primaryLabel(change({ kind: "memory", on: true }), "Make it"), "Turn memory on");
  assert.equal(N.primaryLabel(change({ kind: "memory", on: false }), "Make it"), "Turn memory off");
  assert.equal(N.primaryLabel({ spec: { kind: "approve", action: "channel.send:iMessage:con_x:-", does: "Send to Maya on iMessage: hi" } }, "Approve"), "Send message");
  assert.equal(N.primaryLabel({ spec: { kind: "approve", action: "channel.send:iMessage:con_x:-", does: "React 👍 to Maya's message" } }, "Approve"), "Send reaction");
  assert.equal(N.primaryLabel({ spec: { kind: "approve", action: "Run it once more" } }, "Approve"), "Run once more");
  assert.equal(N.primaryLabel({ spec: { kind: "approve", action: "Deploy" } }, "Approve"), "Approve");
  assert.equal(N.categoryOf({ record_raised: true, parts: [setting("wiki.write")] }), "Wiki");
  assert.equal(N.categoryOf({ record_raised: true, parts: [change({ kind: "outcome" })] }), "Outcome");
  assert.equal(N.categoryOf({ record_raised: true, parts: [{ spec: { kind: "approve", action: "channel.send:x" } }] }), "Message");
  assert.equal(N.categoryOf({ parts: [setting("wiki.write")] }), null, "only the record's own");
  // A routine run the record asks to run once more is a Task (the glossary's word), never an "Item".
  assert.equal(N.categoryOf({ record_raised: true, parts: [{ spec: { kind: "approve", action: "Run it once more" } }] }), "Task");
  const meta = [{ kind: "meta", items: [{ label: "A", value: "B" }] }];
  assert.equal(N.nativeStructured({ record_raised: true }, { blocks: meta }), true);
  assert.equal(N.nativeStructured({}, { blocks: meta }), false, "an agent's blocks never stand for its words");
  assert.equal(N.nativeStructured({ record_raised: true }, {}), false);
  const cut = [{ kind: "diff", before: "a", after: "b … (truncated)" }];
  assert.equal(N.hasTruncated({ blocks: cut }), true);
  assert.equal(N.nativeStructured({ record_raised: true }, { blocks: cut }), false, "a cut block never stands for the words past it");
  assert.equal(N.categoryOf({ record_raised: true, parts: [{ id: "which", spec: { kind: "choice", options: [] } }] }), "Integration");
  assert.equal(N.categoryOf({ record_raised: true, parts: [{ id: "p1", spec: { kind: "choice", options: [{ id: "wait" }, { id: "off" }] } }] }), "Routine");
});

const card = (title) => `[...document.querySelectorAll('article.ask')].find((a) => a.querySelector('h3 span')?.textContent === ${J(title)})`;
const typeInto = (el, text) => `(() => { const f = ${el}; const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(f), 'value').set; set.call(f, ${J(text)}); f.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`;
const click = (scope, sel, text) => `[...${scope}.querySelectorAll(${J(sel)})].find((b) => b.textContent.trim() === ${J(text)}).click()`;
const primary = (c) => `${c}.querySelector('.pt .acts .btn.pri')?.textContent.trim()`;
const orangeish = `((c) => { const m = c.match(/\\d+(\\.\\d+)?/g)?.map(Number) ?? []; const [r, g, b] = m; return r > 180 && b < 120 && r - b > 90 && g > 60 && g < 200; })`;
/** Every word an element draws, the diffs' too (they draw inside a shadow root). */
const allText = (el) => `((e) => { if (!e) return ''; let t = e.innerText ?? ''; for (const n of e.querySelectorAll('*')) if (n.shadowRoot) t += '\\n' + n.shadowRoot.textContent; return t; })(${el})`;
/** Ids as the hub keeps them: never on screen. */
const RAW = /\b[a-z]{2,8}_[0-9A-HJKMNP-TV-Z]{26}\b/;

for (const [width, height] of [
  [1440, 900],
  [390, 844],
]) {
  test(`native asks at ${width}: a wiki diff, an outcome and an integration as cards, and a change from before as it was`, async (t) => {
    const app = await openApp({ width, height, signal: t.signal });
    await app.listen();
    try {
      const project = app.world.projects[0];
      const projectRow = rows(app.hub, "project").find((p) => p.id === project);
      for (const mode of ["ink", "paper"]) {
        const tag = `${width} ${mode}`;
        if (mode === "paper") {
          await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=paper` });
          await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === 'paper' && !!document.querySelector('.col, .main')`, 30_000);
        }
        // The card: in Focus, Needs you opens an ask on its own screen; the card is the one in the thread that asked.
        const openCard = async (title) => {
          const asked = await waitFor(`the ask ${title}`, () => rows(app.hub, "ask").find((a) => a.title === title));
          const thread = rows(app.hub, "thread").find((t) => t.id === asked.thread);
          await app.run(`__pill.go({ project: ${J(thread?.project ?? project)}, screen: { kind: "thread", id: ${J(asked.thread)} } })`);
          await app.until(`(() => { const c = ${card(title)}; if (c) c.scrollIntoView({ block: 'center' }); return !!c; })()`, 20_000);
          return card(title);
        };
        const noOverflow = async (what) => {
          const wide = await app.run(`document.scrollingElement.scrollWidth - window.innerWidth`);
          assert.ok(wide <= 1, `${tag} ${what}: the page runs ${wide}px past the screen`);
        };

        step(`${tag} a thread's change to a pinned wiki page: facts, a diff of the page, "Update wiki"`);
        const slug = `decisions-${width}-${mode}`;
        cmd(app.hub, "wiki.write", { project, slug, title: `Decisions ${tag}`, summary: "What we agreed", body: "# Decisions\n\nWe use Postgres.\n\nReviews happen on Fridays.", change_summary: "" });
        cmd(app.hub, "wiki.pin", { project, slug, pinned: true });
        const writer = madeId(cmd(app.hub, "thread.create", { project, title: `Keep the wiki ${tag}` }));
        assert.ok(writer, "the writing thread");
        const asked = cmd(app.hub, "wiki.write", { project, slug, title: `Decisions ${tag}`, summary: "What we agreed", body: "# Decisions\n\nWe use Postgres, with read replicas.\n\nReviews happen on Fridays.", expected_version: 1, change_summary: "Add the replicas" }, writer);
        const wikiAsk = askOf(asked);
        assert.ok(wikiAsk, J(asked).slice(0, 500));
        const w = await openCard(wikiAsk.title);
        await app.until(`!!${w}.querySelector('.rbk-diff .pz-d') && !!${w}.querySelector('.rbk-meta')`, 20_000);
        const factsText = await app.run(`${w}.querySelector('.rbk-meta').innerText`);
        assert.ok(factsText.includes("Update v1 → v2") && factsText.includes(slug) && factsText.includes("Add the replicas"), factsText);
        assert.equal(await app.run(`!!${w}.querySelector('.pt > .chg, .pt > .cf')`), false, "no wall of words under the blocks");
        assert.equal(await app.run(`${w}.querySelector('.ak-raw > summary')?.textContent.trim()`), "Full change", "the whole words a tap away");
        assert.equal(await app.run(primary(w)), "Update wiki");
        assert.equal(await app.run(`${w}.querySelector('.ntc')?.textContent.trim()`), "Wiki");
        assert.equal(await app.run(`${orangeish}(getComputedStyle(${w}.querySelector('.ntc')).backgroundColor)`), false);
        assert.ok(!RAW.test(await app.run(`${w}.innerText`)), "no ids on the card");
        // A note on one of its lines goes with the answer.
        await app.run(click(`${w}.querySelector('.rbk-diff')`, ".rbk-a button", "Note on a line"));
        await app.until(`!!${w}.querySelector('.rbk-diff .cmb textarea')`);
        await app.run(typeInto(`${w}.querySelector('.rbk-diff .cmb textarea')`, "Name the replica count."));
        await app.run(click(`${w}.querySelector('.rbk-diff .cmb')`, "button", "Add note"));
        await app.until(`(${w}.querySelector('.ank')?.textContent ?? '').includes('wiki/${slug}.md')`, 10_000);
        await noOverflow("the wiki card");
        assert.deepEqual(await app.run(bareControls), [], `${tag}: a bare control`);
        // With a note of the member's waiting, sending it back is the filled button, and the yes stands beside it: pressed,
        // the change goes in with the note.
        await app.until(`${primary(w)} === 'Send notes'`, 10_000);
        await app.run(click(w, ".pt .acts .btn", "Update wiki"));
        const answered = await waitFor("the wiki change answered", () => rows(app.hub, "ask").find((a) => a.id === wikiAsk.id)?.parts?.[0]?.answer);
        assert.match(answered.note ?? "", new RegExp(`wiki/${slug}\\.md:\\d+`), J(answered));
        const page = await waitFor("the page written", () => rows(app.hub, "wiki_page").find((p) => p.slug === slug && p.version === 2));
        assert.ok(page.body.includes("read replicas"));

        step(`${tag} an outcome Hive proposes: where and what, its statement, "Create outcome"`);
        const hive = madeId(cmd(app.hub, "discussion.create", { project, title: `Plan the launch ${tag}`, first_message: "What should the launch deliver?" })) ?? rows(app.hub, "thread").find((t) => t.project === project && t.kind === "discussion")?.id;
        const outcomeTitle = `Press kit ready ${tag}`;
        const proposed = askOf(cmd(app.hub, "outcome.propose", { title: outcomeTitle, statement: "Photos, copy and the fact sheet, approved by the team." }, hive));
        assert.ok(proposed, "the outcome proposed");
        const o = await openCard(proposed.title);
        await app.until(`!!${o}.querySelector('.rbk-quote') && !!${o}.querySelector('.rbk-meta')`, 15_000);
        assert.ok((await app.run(`${o}.querySelector('.rbk-quote').innerText`)).includes("Photos, copy and the fact sheet"));
        assert.ok((await app.run(`${o}.querySelector('.rbk-meta').innerText`)).includes(projectRow?.name ?? ""));
        assert.equal(await app.run(primary(o)), "Create outcome");
        await noOverflow("the outcome card");
        await app.run(`${o}.querySelector('.pt .acts .btn.pri').click()`);
        await waitFor("the outcome made", () => rows(app.hub, "outcome").find((x) => x.title === outcomeTitle));

        step(`${tag} an integration that runs a probe: the probe as code, "Create integration"`);
        const setup = madeId(cmd(app.hub, "thread.create", { project, title: `Set up the forge ${tag}` }));
        const integrationName = `The forge ${tag}`;
        const made = askOf(cmd(app.hub, "connection.make", { name: integrationName, reader: "", runs_on: { on: "kind", kind: "any" }, declares: {}, kind: "forge", backend: { type: "cli", program: "gh", health_cmd: ["gh", "auth", "status"] }, summary: "Repositories and pull requests", use_when: "Pull requests and CI" }, setup));
        assert.ok(made, "asked of the member");
        const g = await openCard(made.title);
        await app.until(`!!${g}.querySelector('.rbk-code .pz-d')`, 15_000);
        assert.equal(await app.run(primary(g)), "Create integration");
        const codeWidth = await app.run(`(() => { const c = ${g}.querySelector('.rbk-code'); const r = ${g}.getBoundingClientRect(); const b = c.getBoundingClientRect(); return b.right <= r.right + 0.5 && b.left >= r.left - 0.5; })()`);
        assert.equal(codeWidth, true, "code scrolls inside its block");
        await noOverflow("the integration card");
        await app.run(`${g}.querySelector('.pt .acts .btn.pri').click()`);
        await waitFor("the integration made", () => rows(app.hub, "connection").find((x) => x.name === integrationName));

        if (mode === "ink") {
          step(`${tag} an agent's approval and change with blocks keep every word: what is asked on the card, every word read in full on its own screen`);
          const agent = writer;
          const chart = { kind: "chart", title: "Errors", spec: { kind: "bar", labels: ["Mon", "Tue"], series: [{ name: "Errors", values: [3, 1] }] } };
          const deployTitle = `Deploy the API ${tag}`;
          cmd(app.hub, "ask.raise", { title: deployTitle, context: "The new API build passed review; deploying it takes the service down briefly.", parts: [{ kind: "approve", action: "Deploy to prod", does: "Ships build 42 with five minutes of downtime.", where: "The production cluster", undo: "Cannot roll back the schema.", blocks: [chart] }] }, agent);
          const changeTitle = `Rename the queue ${tag}`;
          cmd(app.hub, "ask.raise", { title: changeTitle, context: "The queue's name no longer says what it holds, so it is renamed for the team.", parts: [{ kind: "change", of: { kind: "rule" }, before: "Queue: jobs", after: "Queue: builds", blocks: [chart] }] }, agent);
          const askId = (title) => rows(app.hub, "ask").find((x) => x.title === title)?.id;
          // A large card says what is asked and is read in full (as since slice 3); every word is on its own screen.
          for (const [title, onCard, words] of [[deployTitle, ["Deploy to prod"], ["Deploy to prod", "five minutes of downtime", "Cannot roll back the schema"]], [changeTitle, ["Queue: builds"], ["Queue: builds"]]]) {
            const k = await openCard(title);
            await app.until(`${J(onCard)}.every((w) => ${allText(k)}.includes(w))`, 15_000);
            assert.equal(await app.run(`!!${k}.querySelector('.ntc')`), false, "no chip on an agent's ask");
            await app.run(`${k}.querySelector('.rdl .lk')?.click() ?? ${k}.querySelector('.rbk-sum')?.click()`);
            const view = `document.querySelector(${J(`.main.akv[data-ask="${askId(title)}"]`)})`;
            await app.until(`!!${view} && ${J(words)}.every((w) => ${allText(view)}.includes(w))`, 15_000);
          }

          step(`${tag} a pinned page cut to fit: the whole change is drawn too, its last line included`);
          const cutSlug = `long-notes-${width}`;
          // Past what one text keeps (64K characters), and well within what a word on a command line can be.
          const filler = `${"x".repeat(79)}\n`.repeat(840);
          cmd(app.hub, "wiki.write", { project, slug: cutSlug, title: `Long notes ${tag}`, summary: "Notes", body: `${filler}The old ending.`, change_summary: "" });
          cmd(app.hub, "wiki.pin", { project, slug: cutSlug, pinned: true });
          const cutAsk = askOf(cmd(app.hub, "wiki.write", { project, slug: cutSlug, title: `Long notes ${tag}`, summary: "Notes", body: `${filler}The new ending.`, expected_version: 1, change_summary: "Change the ending" }, writer));
          assert.ok(cutAsk && JSON.stringify(cutAsk.parts[0].blocks ?? []).includes("… (truncated)"), "the page cut to fit, saying so");
          const c = await openCard(cutAsk.title);
          await app.until(`(${c}.querySelector('.pt .chg')?.textContent ?? '').includes('The new ending.')`, 20_000);
          assert.equal(await app.run(`!!${c}.querySelector('.ak-raw')`), false, "the words are drawn, not tucked away");
          await noOverflow("the cut page");
        }

        step(`${tag} a change from before blocks: as it always read, "Make it"`);
        const legacyTitle = `Rename the rule ${tag}`;
        cmd(app.hub, "ask.raise", { thread: writer, title: legacyTitle, context: "The rule's wording is out of date, so it is renamed to match how the team says it now.", parts: [{ kind: "change", of: { kind: "rule" }, before: "Ship on Fridays", after: "Ship on Thursdays" }] });
        const legacy = await openCard(legacyTitle);
        await app.until(`(${legacy}.textContent ?? '').includes('Ship on Thursdays')`, 15_000);
        assert.equal(await app.run(`!!${legacy}.querySelector('.rbks')`), false);
        assert.equal(await app.run(primary(legacy)), "Make it");
        await noOverflow("the change from before");
      }
      const errors = app.said.filter((s) => (s.level === "error" && !s.text.startsWith("[network]")) || /PRIMITIVE_IN_EFFECT_CALLBACK|CLEANUP_IN_FORBIDDEN_SCOPE/.test(s.text));
      assert.deepEqual(errors, [], "no errors on the console");
    } finally {
      await app.close();
    }
  });
}
