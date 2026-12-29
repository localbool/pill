// A rollout proposed over thirteen projects and the workspace (test/asks-interactive-world.mjs `seedRollout`), raised by a
// thread against a real hub and reviewed on Inbox's own page and in its thread:
//   a) on a hub that does not offer the grouped review it is grouped all the same: the workspace's change first, then each
//      project's under its name, numbered 1 to 14 down the page, in its index and in the bar's chips; the index folded;
//   b) one set of actions in the bar: the filled one sends, a quiet one only picks, for what is left alone; part-way
//      nothing is filled, so no key sends; Undo takes back what was filled and never one picked by hand; a blank answer in
//      words is kept, and gone to;
//   c) its thread's card says which places it reaches and what changes there, and approves all of them only while nothing
//      is picked otherwise; one of three changes is read whole there, each saying whose it is;
//   d) Approve all, pressed once, makes every change in every project;
//   e) apart, a change whose role changed since reads Not made, never Approved;
//   f) a bundle in one project is as it was, until the hub offers the review: then it has the facts, and no groups;
//   g) one change that can no longer be made, in a project called Networking, stops the rest: why is said on it alone, and
//      the page goes to it;
//   h) on a phone the same actions stand where the ask opens, and agree with the bar's.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { J, ROLLOUT_PROJECTS, askOf, cmd, madeId, rows, seedAsks, seedRollout, sleep, waitFor } from "./asks-interactive-world.mjs";

const FEATURE = "cross_project_settings_propose";
const page = (ask) => `document.querySelector(${J(`.main.akv[data-ask="${ask}"]`)})`;
const texts = (scope, sel) => `[...(${scope}?.querySelectorAll(${J(sel)}) ?? [])].filter((e) => e.getClientRects().length).map((e) => e.textContent.replace(/\\s+/g, " ").trim())`;
const press = (scope, sel, text) => `(() => { const b = [...(${scope}?.querySelectorAll(${J(sel)}) ?? [])].find((x) => x.textContent.trim() === ${J(text)}); b?.click(); return !!b; })()`;
const askRow = (hub, id) => rows(hub, "ask").find((a) => a.id === id);

async function started(t, features, size = { width: 1440, height: 900 }) {
  const was = process.env.PILL_DEMO_HUB_ENV;
  process.env.PILL_DEMO_HUB_ENV = J({ ...JSON.parse(was || "{}"), PILL_HUB_FEATURES: features });
  try {
    return await openApp({ ...size, signal: t.signal });
  } finally {
    if (was === undefined) delete process.env.PILL_DEMO_HUB_ENV;
    else process.env.PILL_DEMO_HUB_ENV = was;
  }
}
const opener = (app) => async (ask) => {
  await app.run(`__pill.go({ project: ${J(askRow(app.hub, ask.id)?.project ?? null)}, screen: { kind: "needs", ask: ${J(ask.id)} } })`);
  await app.until(`!!${page(ask.id)}?.querySelector('.akb .btn.pri')`, 20_000);
};

test("a rollout over thirteen projects and the workspace, reviewed and approved in one step", { timeout: 420_000 }, async (t) => {
  const app = await started(t, `-${FEATURE}`);
  await app.listen();
  try {
    const project = app.world.projects[0];
    const asks = seedAsks(app.hub, project);
    const own = rows(app.hub, "project").find((p) => p.id === project).name;
    const s = seedRollout(app.hub, project, askRow(app.hub, asks.bundle.id).thread);
    const open = opener(app);
    const v = page(s.rollout.id);
    await open(s.rollout);

    // a) Grouped, each change under its place, numbered as it is read.
    const places = ["Workspace", own, ...ROLLOUT_PROJECTS.map(([name]) => name)];
    const count14 = Array.from({ length: 14 }, (_, i) => String(i + 1));
    await app.until(`${texts(v, ".abn-h .abn-n")}.length === ${places.length}`, 15_000);
    assert.deepEqual(await app.run(texts(v, ".abn-h .abn-n")), places);
    assert.deepEqual(await app.run(texts(v, ".akq > .akq-h > .n")), count14);
    assert.deepEqual(await app.run(texts(v, ".abn-ix > summary > *")), ["14 changes", "13 projects", "Applied together"]);
    assert.equal(await app.run(`${v}.querySelectorAll('.abn .btn').length`), 0, "the actions are the bar's alone");
    assert.deepEqual(await app.run(texts(v, '.aki-card [data-fact="scope"]')), [], "said once, by the place's name");
    // Each question is named to a screen reader with the place it is under, a level below it.
    assert.deepEqual(await app.run(`(() => { const q = [...${v}.querySelectorAll('.akq')][2]; return [q.getAttribute('aria-labelledby').split(' ').map((i) => document.getElementById(i)?.textContent.replace(/\\s+/g, ' ').trim()).join(' | '), q.querySelector('.akq-h').getAttribute('aria-level')]; })()`), [`${ROLLOUT_PROJECTS[0][0]} | 3Update this role?`, "3"]);
    // Its three answers stand on one line, and its harness is drawn once.
    assert.equal(await app.run(`new Set([...${v}.querySelectorAll('.akq')[2].querySelectorAll('.aop-o')].map((o) => Math.round(o.getBoundingClientRect().top))).size`), 1);
    assert.equal(await app.run(`[...${v}.querySelectorAll('.aki-pal')].filter((e) => e.getClientRects().length).length`), 0);
    // The question leads its line and Edit ends it, over the head and pressed itself; the card under them is as wide.
    const line = await app.run(`(() => { const q = ${v}.querySelector('.akq'), r = (s) => q.querySelector(':scope > ' + s).getBoundingClientRect(); const [w, h, b, a] = [q.getBoundingClientRect(), r('.akq-h'), r('.akq-b'), r('.akq-act')]; const e = q.querySelector('.aki-edit').getBoundingClientRect(); const at = document.elementFromPoint((e.left + e.right) / 2, (e.top + e.bottom) / 2); return { head: Math.round(h.left - w.left), wide: Math.round(w.width - b.width), end: Math.round(w.right - a.right), words: q.querySelector('.akv-q').getBoundingClientRect().right <= e.left, edit: !!at?.closest('.aki-edit') }; })()`);
    assert.deepEqual(line, { head: 0, wide: 0, end: 0, words: true, edit: true });
    // The index is folded, so the first change is in view as the ask opens; opened, every change is told from every other.
    assert.equal(await app.run(`${v}.querySelector('.abn-ix').open`), false);
    assert.ok(await app.run(`${v}.querySelector('.akq .akq-h').getBoundingClientRect().bottom < ${v}.querySelector('.akb').getBoundingClientRect().top`), "the first change is in sight");
    await app.run(`(${v}.querySelector('.abn-ix > summary').click(), true)`);
    await app.until(`${texts(v, ".akl-qi .lk")}.length === 14`, 5_000);
    const index = await app.run(texts(v, ".akl-qi .lk"));
    assert.equal(new Set(index).size, 14, J(index));
    assert.match(index[0], /^Workspace An audit names the commit it read/);
    assert.deepEqual(index.slice(1, 3), [own, ROLLOUT_PROJECTS[0][0]].map((x) => `${x} gate-auditor Opus 5.5, High`));
    assert.deepEqual(await app.run(texts(v, ".akl-qi .n")), count14);
    await app.run(`(${v}.querySelector('.abn-ix > summary').click(), true)`);

    // b) All at once, and by hand.
    const bar = (sel = ".akb-acts > .btn") => app.run(texts(v, `.akb ${sel}`));
    const tally = () => bar(".abn-tl > span");
    const picked = (value) => app.run(`${v}.querySelectorAll('.akq input[value="${value}"]:checked').length`);
    const act = async (label) => assert.ok(await app.run(press(v, ".akb .akb-acts > .btn", label)), label);
    const reads = (labels) => app.until(`JSON.stringify(${texts(v, ".akb .akb-acts > .btn")}) === ${J(J(labels))}`, 5_000);
    const hand = (part, value) => app.run(`(${v}.querySelector('.akq[data-part="${part}"] input[value="${value}"]').click(), true)`);
    const focused = () => app.run("document.activeElement?.textContent?.trim() ?? ''");
    const still = async (why) => {
      await sleep(400);
      assert.equal(askRow(app.hub, s.rollout.id).state, "open", why);
    };
    assert.deepEqual([await bar(), await bar(".akb-i"), await tally()], [["Approve all 14", "Not now for all"], [], []], "nothing picked, nothing to read back");
    await act("Not now for all");
    await reads(["Send 14 answers", "Undo"]);
    assert.deepEqual([await picked("no"), await tally(), await focused()], [14, ["14 not now"], "Undo"]);
    // Each one's comment is one quiet line until it is wanted.
    assert.deepEqual([await app.run(`${texts(v, ".akq .abn-cm")}.length`), await app.run(`${texts(v, ".akq textarea")}.length`)], [14, 0]);
    await app.run(`(${v}.querySelector('.akq .abn-cm').click(), true)`);
    await app.until(`document.activeElement === ${v}.querySelector('.akq textarea') && document.activeElement.getClientRects().length > 0`, 5_000);
    await act("Undo");
    await reads(["Approve all 14", "Not now for all"]);
    assert.deepEqual([await app.run(`${v}.querySelectorAll('.akq input:checked').length`), await focused()], [0, "Not now for all"]);
    // One picked by hand: nothing filled, so neither key sends, and Undo is not offered for it.
    await hand("c2", "no");
    await reads(["Approve the rest", "Not now for the rest"]);
    assert.deepEqual([await tally(), await app.run(`${v}.querySelectorAll('.akb .btn.pri').length`)], [["13 left"], 0]);
    await app.until(`${texts(v, ".akb .akb-i")}.length === 14`, 5_000);
    assert.deepEqual((await bar(".akb-i")).slice(0, 3), ["1WorkspaceNo answer", `2${own}No answer`, `3${ROLLOUT_PROJECTS[0][0]}Not now`], "numbered as the page and the index are");
    for (const key of ["a", "Enter"]) await app.run(`(document.activeElement?.blur(), window.dispatchEvent(new KeyboardEvent('keydown', { key: ${J(key)}, bubbles: true, cancelable: true })), true)`);
    await still("part-way, no key sends");
    await act("Approve the rest");
    await reads(["Send 14 answers", "Undo"]);
    assert.deepEqual([await picked("yes"), await picked("no"), await tally()], [13, 1, ["13 approve", "1 not now"]], "the one said no to stays so");
    await act("Undo");
    await reads(["Approve the rest", "Not now for the rest"]);
    assert.deepEqual([await picked("yes"), await picked("no")], [0, 1], "one picked by hand is never undone");
    // Answer in words, open and still blank, is the member's own: not filled, counted as words, and gone to by Send.
    await app.run(`([...${v}.querySelectorAll('.akq[data-part="c3"] .aop-o > input')].at(-1).click(), true)`);
    await app.until(`${texts(v, ".akb .abn-tl > span")}[0] === '12 left'`, 5_000);
    await act("Approve the rest");
    await reads(["Send 14 answers", "Undo"]);
    assert.deepEqual([await tally(), await picked("yes")], [["12 approve", "1 not now", "1 in words"], 12]);
    await act("Send 14 answers");
    await app.until(`document.activeElement === ${v}.querySelector('.akq[data-part="c3"] textarea')`, 5_000);
    await still("a blank answer sends nothing");
    // Every one a yes, however it was picked: sent as what it is.
    await hand("c2", "yes");
    await hand("c3", "yes");
    await reads(["Approve all 14", "Undo"]);
    await act("Undo");
    await reads(["Approve the rest", "Not now for the rest"]);
    assert.deepEqual([await picked("yes"), await tally()], [2, ["12 left"]]);

    // c) Its thread's card.
    const card = (ask) => `[...document.querySelectorAll('article.ask')].find((c) => c.querySelector('h3 span')?.textContent === ${J(ask.title)})`;
    const go = async (ask) => {
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(askRow(app.hub, ask.id).thread)} } })`);
      await app.until(`!!${card(ask)}`, 20_000);
    };
    await go(s.rollout);
    const c = card(s.rollout);
    await app.until(`${texts(c, ".abn-r .abn-n")}.length === 6`, 10_000);
    assert.deepEqual(await app.run(texts(c, ".abn-r .abn-n")), places.slice(0, 6));
    const says = await app.run(texts(c, ".abn-r .abn-w"));
    assert.match(says[0], /^An audit names the commit it read/);
    assert.deepEqual(says.slice(1), Array(5).fill("gate-auditorOpus 5.5, High"), "what each auditor changes to");
    assert.equal(await app.run(`new Set([...${c}.querySelectorAll('.abn-r .abn-w')].map((e) => Math.round(e.getBoundingClientRect().left))).size`), 1, "on one edge");
    assert.deepEqual([await app.run(texts(c, ".abn-m")), await app.run(texts(c, ".abn-f > *"))], [["8 more projects"], ["14 changes", "13 projects", "Applied together"]]);
    assert.equal(await app.run(`${c}.querySelectorAll('.aki-card').length`), 0, "no change drawn whole in the chat");
    assert.deepEqual(await app.run(texts(c, ".acts > .btn")), ["Review", "Approve all 14"], "the yeses picked are what it would send");
    const f = card(s.few);
    await app.until(`${f}?.querySelectorAll('.aki-card').length === 3 && ${texts(f, '[data-fact="scope"] dd')}.length === 3`, 10_000);
    assert.deepEqual(await app.run(texts(f, '[data-fact="scope"] dd')), [ROLLOUT_PROJECTS[0][0], own, "Workspace"], "the thread's own project too");

    // One picked otherwise, or only commented on: read on the ask, never approved from here.
    const show = async (ask) => {
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs", ask: ${J(ask.id)} } })`);
      await app.until(`!!${page(ask.id)}?.querySelector('.abn')`, 20_000);
    };
    for (const prep of [
      () => hand("c2", "no"),
      async () => {
        await hand("c2", "yes");
        await app.run(`(() => { const q = ${v}.querySelector('.akq[data-part="c2"]'); q.querySelector('.abn-cm')?.click(); const f = q.querySelector('textarea'); f.value = "Only until June"; f.dispatchEvent(new InputEvent("input", { bubbles: true })); return true; })()`);
      },
    ]) {
      await show(s.rollout);
      await prep();
      await go(s.rollout);
      await app.until(`${texts(c, ".acts > .btn")}.join() === 'Review'`, 5_000);
    }
    await show(s.rollout);
    await app.run(`(() => { const f = ${v}.querySelector('.akq[data-part="c2"] textarea'); f.value = ""; f.dispatchEvent(new InputEvent("input", { bubbles: true })); return true; })()`);

    // d) One press makes them all.
    await act("Approve the rest");
    await reads(["Approve all 14", "Undo"]);
    await sleep(500);
    await act("Approve all 14");
    const done = await waitFor("the rollout answered", () => ((a) => a?.state === "answered" && a)(askRow(app.hub, s.rollout.id)));
    assert.ok(done.parts.every((p) => p.answer?.value?.kind === "yes" && p.answer.used));
    const auditors = rows(app.hub, "role").filter((r) => s.roles.includes(r.id));
    assert.deepEqual(auditors.map((r) => r.model), Array(13).fill("Opus 5.5"));
    assert.ok(rows(app.hub, "rule").some((r) => r.scope?.kind === "workspace" && r.text.startsWith("An audit names the commit")));

    // e) Apart, the two whose roles the rollout has changed since are not made, and the rule is: said so on its page.
    cmd(app.hub, "ask.answer_many", { answers: s.few.parts.map((p) => ({ ask: s.few.id, part: p.id, value: { kind: "yes" } })), through: "web" });
    await waitFor("two of three not made", () => askRow(app.hub, s.few.id)?.parts.some((p) => p.answer?.lapsed));
    await show(s.few);
    await app.until(`${texts(page(s.few.id), ".akv-dec .dec > b")}.length === 3`, 15_000);
    assert.deepEqual((await app.run(texts(page(s.few.id), ".akv-dec .dec > b"))).sort(), ["Approved", "Not made", "Not made"]);
    assert.deepEqual(await app.run(texts(page(s.few.id), ".abn-f > *")), ["3 changes", "2 projects", "1 approved", "2 not made"]);

    // f) One project's bundle, on a hub that does not offer the review.
    const b = page(asks.bundle.id);
    await open(asks.bundle);
    assert.deepEqual([await app.run(`${b}.querySelectorAll('.abn, .abn-h').length`), await app.run(texts(b, ".akb .akb-acts > .btn"))], [0, ["Send 0 answers"]]);
  } finally {
    await app.close();
  }
});

test("a bundle in one project has its facts once the hub offers the review, and no groups", { timeout: 240_000 }, async (t) => {
  const app = await started(t, FEATURE);
  await app.listen();
  try {
    const asks = seedAsks(app.hub, app.world.projects[0]);
    const v = page(asks.bundle.id);
    await opener(app)(asks.bundle);
    await app.until(`!!${v}.querySelector('.abn')`, 10_000);
    assert.deepEqual(await app.run(texts(v, ".abn > .abn-f > *")), ["2 changes", "Applied together"]);
    assert.equal(await app.run(`${v}.querySelectorAll('.abn-h').length`), 0);
    assert.deepEqual(await app.run(texts(v, ".akb .akb-acts > .btn")), ["Approve all 2", "Not now for all"]);
  } finally {
    await app.close();
  }
});

/** A rollout of rules over three places, one of them in a project called Networking and gone by the time it is answered. */
function seedStopped(hub, project, lead) {
  const networking = madeId(cmd(hub, "project.create", { name: "Networking" }));
  const at = (id) => ({ kind: "project", project: id });
  const rule = madeId(cmd(hub, "rule.add", { scope: at(networking), text: "Name the port" }));
  const add = (scope, text) => ({ change: { name: "rule.add", args: { scope, text } }, why: "" });
  const changes = [add(at(project), "Name the build"), { change: { name: "rule.edit", args: { rule, text: "Name the port and the host" } }, why: "" }, add({ kind: "workspace" }, "Name the machine"), add(at(networking), "Name the region")];
  const ask = askOf(cmd(hub, "settings.propose", { title: "Name what a run touched", context: "Two runs could not be told apart last week, so each says what it touched.", together: true, changes }, lead));
  cmd(hub, "rule.remove", { rule });
  return ask;
}

test("one change that can no longer be made stops the rest: said on it alone, and gone to", { timeout: 240_000 }, async (t) => {
  const app = await started(t, FEATURE);
  await app.listen();
  try {
    const project = app.world.projects[0];
    const asks = seedAsks(app.hub, project);
    const ask = seedStopped(app.hub, project, askRow(app.hub, asks.bundle.id).thread);
    const v = page(ask.id);
    await opener(app)(ask);
    await app.until(`${texts(v, ".abn-h .abn-n")}.length === 3`, 15_000);
    await sleep(500);
    await app.run(press(v, ".akb-acts > .btn", "Approve all 4"));
    const why = "This change can no longer be made, so none were. Pick Not now, or ask the thread to propose it again.";
    await app.until(`${texts(v, ".akq .ask-err")}.length > 0`, 20_000);
    assert.deepEqual(await app.run(`[...${v}.querySelectorAll('.akq')].map((q) => [q.dataset.part, q.querySelector('.ask-err')?.textContent.trim() ?? ""]).filter(([, e]) => e)`), [["c2", why]]);
    await app.until(`document.activeElement?.closest?.('.akq')?.dataset.part === 'c2'`, 10_000);
    assert.doesNotMatch(await app.run("document.body.innerText"), /no connection to the hub|Try again/);
    const now = askRow(app.hub, ask.id);
    assert.deepEqual([now.state, now.parts.filter((p) => p.answer).length], ["open", 0]);
    // Said no to, the others are made.
    await app.run(`(${v}.querySelector('.akq[data-part="c2"] input[value="no"]').click(), true)`);
    await app.until(`${texts(v, ".akb .akb-acts > .btn")}[0] === 'Send 4 answers' && ${texts(v, ".akq .ask-err")}.length === 0`, 5_000);
    await sleep(500);
    await app.run(press(v, ".akb-acts > .btn", "Send 4 answers"));
    await waitFor("the others made", () => askRow(app.hub, ask.id)?.state === "answered");
    assert.ok(["Name the build", "Name the machine", "Name the region"].every((text) => rows(app.hub, "rule").some((r) => r.text === text)));
  } finally {
    await app.close();
  }
});

test("on a phone the same actions stand where the ask opens, and agree with the bar's", { timeout: 240_000 }, async (t) => {
  const app = await started(t, FEATURE, { width: 390, height: 844 });
  await app.listen();
  try {
    const project = app.world.projects[0];
    const asks = seedAsks(app.hub, project);
    const s = seedRollout(app.hub, project, askRow(app.hub, asks.bundle.id).thread);
    const v = page(s.rollout.id);
    await opener(app)(s.rollout);
    const both = async (labels) => {
      for (const at of [".abn-acts", ".akb-acts"]) await app.until(`JSON.stringify(${texts(v, `${at} > .btn`)}) === ${J(J(labels))}`, 10_000);
    };
    await both(["Approve all 14", "Not now for all"]);
    // One line of the first change in sight as the ask opens, its actions over it.
    assert.ok(await app.run(`${v}.querySelector('.abn-acts').getBoundingClientRect().bottom < innerHeight`));
    await app.run(press(v, ".abn-acts > .btn", "Not now for all"));
    await both(["Send 14 answers", "Undo"]);
    assert.equal(await app.run("!!document.activeElement?.closest('.abn-acts') && document.activeElement.textContent.trim()"), "Undo", "the focus stays where it was pressed");
    await app.run(press(v, ".akb-acts > .btn", "Undo"));
    await both(["Approve all 14", "Not now for all"]);
    assert.equal(askRow(app.hub, s.rollout.id).state, "open");
    // A bundle of three or fewer has them in the bar alone.
    await opener(app)(s.few);
    assert.equal(await app.run(`${page(s.few.id)}.querySelectorAll('.abn-acts').length`), 0);
  } finally {
    await app.close();
  }
});
