// Prompt snippets kept on the hub for every device (`thread/slash/snippets.ts`, C12), through the real wiring
// (`composerSync.ts`), against a hub that keeps them by the record's rules (`composer-sync-world.mjs`).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { project, world } from "./composer-sync-world.mjs";
import { loadMany } from "./ts.mjs";

const P = project(1);
const names = (page, scope = "home") => page.N.snippetsOf(scope).map((s) => [s.title, s.slug, s.body]);
const kept = (w) => w.hub.live().map((r) => [r.title, r.slug, r.body]);
const add = (page, title, slug, body, scope = "home") => page.N.saveSnippet(scope, { title, slug, body });
const MARK = "pill:snippets-hub";

test("not offered: kept on this device alone, as ever", async () => {
  const w = world();
  const b = w.browser();
  const p = await w.open(b, { features: ["synced_drafts", "composer_superpowers"] });
  const s = add(p, "Ship", "ship", "Ship it");
  p.N.saveSnippet("home", { id: s.id, title: "Ship", slug: "ship", body: "Ship it now" });
  const gone = p.N.deleteSnippet("home", s.id);
  p.N.restoreSnippet("home", gone.snippet, gone.at);
  assert.equal(await p.N.snippetTaken(s.id), "");
  assert.equal(p.N.snippetTooLong("x".repeat(20_000)), false);
  await w.pass(60_000);
  assert.deepEqual(w.hub.log, []);
  assert.deepEqual(names(p), [["Ship", "ship", "Ship it now"]]);
  assert.equal(b.local.getItem(MARK), null);
  assert.deepEqual(Object.keys(JSON.parse(b.local.getItem("pill:snippets:home"))[0]), ["id", "title", "slug", "body", "createdAt", "updatedAt"]);
});

test("saved, changed and deleted on one device, so it is on every other, in its place", async () => {
  const w = world();
  const one = await w.open(w.browser());
  const two = await w.open(w.browser());
  const s = add(one, "Ship", "ship", "Ship it");
  assert.deepEqual(names(one), [["Ship", "ship", "Ship it"]], "here at once");
  assert.equal(await Promise.race([one.N.snippetTaken(s.id), w.pass(100).then(() => "late")]), "");
  add(one, "For the project", "p", "Only here", P);
  await w.pass(100);
  assert.deepEqual(w.hub.named("snippet.save").map((c) => c.args), [
    { title: "Ship", slug: "ship", body: "Ship it" },
    { project: P, title: "For the project", slug: "p", body: "Only here" },
  ]);
  assert.deepEqual(names(two), [["Ship", "ship", "Ship it"]]);
  assert.deepEqual(names(two, P), [["For the project", "p", "Only here"]]);
  assert.equal(one.N.snippetsOf("home")[0].id, s.id, "the one on screen stays the same one");
  // Changed there, by the hub's id of it.
  const there = two.N.snippetsOf("home")[0];
  two.N.saveSnippet("home", { id: there.id, title: "Ship", slug: "ship", body: "Ship it now" });
  await w.pass(100);
  assert.equal(w.hub.named("snippet.save").at(-1).args.id, w.hub.live()[0].id);
  assert.deepEqual(names(one), [["Ship", "ship", "Ship it now"]]);
  // And back, from the device it was made on.
  one.N.saveSnippet("home", { id: s.id, title: "Ship", slug: "ship", body: "Not yet" });
  await w.pass(100);
  assert.deepEqual(names(two), [["Ship", "ship", "Not yet"]]);
  one.N.deleteSnippet("home", s.id);
  await w.pass(100);
  assert.deepEqual([names(one), names(two)], [[], []]);
  await w.pass(60_000);
  assert.equal(w.hub.log.length, 5, "each change once");
});

test("deleted, then undone: there again, also with no line in between", async () => {
  const w = world();
  const one = await w.open(w.browser());
  const two = await w.open(w.browser());
  const s = add(one, "Ship", "ship", "Ship it");
  await w.pass(100);
  let gone = one.N.deleteSnippet("home", s.id);
  await w.pass(5);
  one.N.restoreSnippet("home", gone.snippet, gone.at);
  await w.pass(100);
  assert.deepEqual([names(one), names(two), kept(w)], [[["Ship", "ship", "Ship it"]], [["Ship", "ship", "Ship it"]], [["Ship", "ship", "Ship it"]]]);
  one.offline();
  const said = w.hub.log.length;
  gone = one.N.deleteSnippet("home", one.N.snippetsOf("home")[0].id);
  one.N.restoreSnippet("home", gone.snippet, gone.at);
  await one.online();
  await w.pass(100);
  assert.equal(w.hub.log.length, said, "never gone, as the hub knows it");
  assert.deepEqual(names(one), [["Ship", "ship", "Ship it"]]);
});

test("with no line: made, changed and deleted here, and so on the hub once there is one", async () => {
  const w = world();
  const b = w.browser();
  let one = await w.open(b);
  const two = await w.open(w.browser());
  add(one, "A", "a", "a");
  await w.pass(5);
  add(one, "B", "b", "b");
  await w.pass(100);
  one.offline();
  const [a, bb] = one.N.snippetsOf("home");
  one.N.saveSnippet("home", { id: a.id, title: "A", slug: "a", body: "a changed" });
  one.N.deleteSnippet("home", bb.id);
  const c = add(one, "C", "c", "c");
  one.N.saveSnippet("home", { id: c.id, title: "C", slug: "c", body: "c changed" });
  await w.pass(60_000);
  await one.close();
  // Even over a reload, before any line.
  one = await w.open(b, { online: false });
  assert.deepEqual(names(one), [["A", "a", "a changed"], ["C", "c", "c changed"]]);
  await one.online();
  await w.pass(100);
  assert.deepEqual(kept(w), [["A", "a", "a changed"], ["C", "c", "c changed"]]);
  assert.deepEqual(names(two), names(one));
});

test("this device's own from before go to the hub once, none twice, a slug that is another's made its own", async () => {
  const w = world();
  const run = (args) => w.hub.run("snippet.save", args);
  run({ title: "Ship", slug: "ship", body: "Ship it" });
  run({ title: "Deploy", slug: "deploy", body: "The hub's own" });
  run({ title: "By title", slug: "", body: "same" });
  const b = w.browser();
  let one = await w.open(b, { features: [] });
  await w.pass(1);
  add(one, "Ship", "ship", "Ship it");
  add(one, "Deploy", "deploy", "This device's");
  add(one, "By title", "t", "same");
  add(one, "Mine", "mine", "Only here");
  add(one, "Theirs", "ship", "In a project", P);
  await w.pass(60_000);
  await one.close();
  const said = w.hub.log.length;
  one = await w.open(b);
  await w.pass(100);
  const home = [["By title", "", "same"], ["Deploy", "deploy", "The hub's own"], ["Deploy", "deploy-2", "This device's"], ["Mine", "mine", "Only here"], ["Ship", "ship", "Ship it"]];
  assert.deepEqual(names(one).sort(), home);
  assert.deepEqual(names(one, P), [["Theirs", "ship", "In a project"]]);
  assert.equal(w.hub.log.length - said, 3);
  assert.equal(JSON.parse(b.local.getItem(MARK)).of, "hpk_one");
  // Again, and from another device that had the same ones: nothing more.
  for (let i = 0; i < 2; i++) {
    one.offline();
    await one.online();
    await w.pass(20_000);
  }
  const otherB = w.browser();
  const other = await w.open(otherB, { features: [] });
  add(other, "Mine", "mine", "Only here");
  await w.pass(60_000);
  await other.close();
  const back = await w.open(otherB);
  await w.pass(100);
  assert.equal(w.hub.log.length - said, 3);
  assert.deepEqual(names(back).sort(), home);
});

test("two tabs open as the hub first offers them: one gives it this browser's own, once", async () => {
  const w = world();
  const b = w.browser();
  const one = await w.open(b, { features: [] });
  const two = await w.open(b, { features: [], writer: false });
  add(one, "Mine", "mine", "Only here");
  await w.pass(60_000);
  for (const p of [one, two]) p.offline();
  await Promise.all([two.online(["synced_snippets"]), one.online(["synced_snippets"])]);
  await w.pass(1_000);
  assert.deepEqual(kept(w), [["Mine", "mine", "Only here"]]);
  assert.deepEqual([names(one), names(two)], [kept(w), kept(w)]);
});

test("a slug taken meanwhile: the member is told, and what they wrote stays; one nobody waits on takes one of its own", async () => {
  const w = world();
  const one = await w.open(w.browser());
  one.offline();
  const s = add(one, "Ship", "ship", "Mine");
  const why = one.N.snippetTaken(s.id);
  await one.online();
  // Taken in the same moment: after this device looked, before its own came.
  await w.pass(100);
  assert.equal(await why, "");
  const t = add(one, "Go", "go", "Mine too");
  const no = one.N.snippetTaken(t.id);
  w.hub.run("snippet.save", { title: "Go!", slug: "go", body: "Another's" });
  await w.pass(1_000);
  assert.equal(await no, "Slug taken");
  assert.deepEqual(names(one).filter(([, , body]) => body === "Mine too"), [["Go", "go", "Mine too"]]);
  const said = w.hub.log.length;
  await w.pass(60_000);
  assert.equal(w.hub.log.length, said, "not tried again as it is");
  // Changed, it goes.
  one.N.saveSnippet("home", { id: t.id, title: "Go", slug: "go-on", body: "Mine too" });
  await w.pass(100);
  assert.ok(kept(w).some(([, slug]) => slug === "go-on"));
  // One nobody waits on.
  add(one, "Run", "run", "Quietly");
  w.hub.run("snippet.save", { title: "Run!", slug: "run", body: "Another's" });
  await w.pass(1_000);
  assert.ok(kept(w).some(([title, slug, body]) => title === "Run" && slug === "run-2" && body === "Quietly"));
});

/** Browsers with these snippets from before the hub kept any, each ready to come online: the pages they were made on, or
 *  (`closed`) ones opened since. */
async function before(w, { closed = false } = {}, ...sets) {
  const pages = [];
  for (const set of sets) {
    const p = await w.open(w.browser(), { features: [] });
    for (const [title, slug, body] of set) add(p, title, slug, body);
    pages.push(p);
  }
  await w.pass(60_000);
  for (const [i, p] of pages.entries()) {
    p.offline();
    if (!closed) continue;
    await p.close();
    pages[i] = await w.open(p.b, { online: false });
  }
  return pages;
}
const together = (pages) => Promise.all(pages.map((p) => p.online(["synced_snippets"])));

for (const closed of [false, true]) test(`two devices with the same snippets, online at the same moment: each is on the hub once, and on both (${closed ? "loaded since" : "open as the hub first offers them"})`, async () => {
  const w = world();
  const same = [["Ship", "ship", "Ship it"], ["No slug", "", "The same words"]];
  const pages = await before(w, { closed }, [...same, ["Deploy", "deploy", "One's own"]], [...same, ["Deploy", "deploy", "The other's own"]]);
  const ids = pages.map((p) => p.N.snippetsOf("home").map((s) => [s.title, s.id]));
  await together(pages);
  await w.pass(5_000);
  const all = [["Deploy", "deploy", "One's own"], ["Deploy", "deploy-2", "The other's own"], ["No slug", "", "The same words"], ["Ship", "ship", "Ship it"]];
  const sorted = (list) => list.map((s) => JSON.stringify(s)).sort();
  assert.deepEqual(sorted(kept(w)), sorted(all));
  for (const [i, p] of pages.entries()) {
    assert.deepEqual(sorted(names(p)), sorted(all));
    for (const [title, id] of ids[i]) assert.ok(p.N.snippetsOf("home").some((s) => s.title === title && s.id === id), "the one on screen stays the same one");
  }
  const said = w.hub.log.length;
  for (const p of pages) p.offline();
  await together(pages);
  await w.pass(60_000);
  assert.equal(w.hub.log.length, said);
});

test("the very same words twice on one device were meant: both go", async () => {
  const w = world();
  const pages = await before(w, {}, [["Twice", "", "Same"], ["Twice", "", "Same"]]);
  await together(pages);
  await w.pass(5_000);
  assert.equal(kept(w).length, 2);
  assert.equal(names(pages[0]).length, 2);
  // So is another of one the hub has, from any device.
  const other = await w.open(w.browser());
  add(other, "Twice", "third", "Same");
  await w.pass(5_000);
  assert.equal(kept(w).length, 3);
});

test("a catch-up that began before the hub took a snippet lacks it: it stays the one it is, and an edit under way changes it", async () => {
  const w = world();
  const b = w.browser();
  const one = await w.open(b);
  const tab = await w.open(b, { writer: false });
  one.behind({ lag: 8_000 });
  tab.behind({ lag: 12_000 });
  const s = add(one, "Ship", "ship", "Ship it");
  for (let i = 0; i < 150; i++) {
    await w.pass(100);
    for (const p of [one, tab]) assert.deepEqual(p.N.snippetsOf("home").map((x) => x.id), [s.id], `${i * 100} ms on`);
  }
  // The form opened on it before then saves that one.
  one.N.saveSnippet("home", { id: s.id, title: "Ship", slug: "ship", body: "Ship it now" });
  await w.pass(1_000);
  assert.deepEqual(kept(w), [["Ship", "ship", "Ship it now"]]);
  // Deleted before the copy ever showed it, it is gone for good.
  one.behind({ lag: 5_000 });
  const t = add(one, "Brief", "brief-one", "Not for long");
  await w.pass(1_000);
  one.N.deleteSnippet("home", t.id);
  for (let i = 0; i < 100; i++) {
    await w.pass(100);
    assert.equal(names(one).length, 1, `${i * 100} ms on`);
  }
  assert.equal(kept(w).length, 1);
});

test("saved twice before the hub answered: each answer is of its own save, and only the last one is news", async () => {
  const w = world();
  const one = await w.open(w.browser());
  const heard = [];
  const saves = (id, slug) => {
    const s = one.N.saveSnippet("home", { ...(id ? { id } : {}), title: "Deploy", slug, body: "Mine" });
    void one.N.snippetTaken(s.id).then((why) => heard.push([slug, why]));
    return s.id;
  };
  w.hub.refuse = (name, args) => (name === "snippet.save" && args.slug === "deploy" ? { ok: false, reason: "another snippet here answers to `/deploy` already", rejected: { why: "conflict" } } : null);
  // The first refused, the second taken.
  const id = saves(null, "deploy");
  await w.pass(5);
  saves(id, "deploy-ok");
  await w.pass(1_000);
  assert.deepEqual(heard, [["deploy", ""], ["deploy-ok", ""]]);
  assert.deepEqual(kept(w), [["Deploy", "deploy-ok", "Mine"]]);
  // The first taken, the second refused.
  heard.length = 0;
  saves(id, "deploy-fine");
  await w.pass(5);
  saves(id, "deploy");
  await w.pass(15);
  assert.deepEqual(heard, [["deploy-fine", ""]], "the second is not answered by the first");
  await w.pass(1_000);
  assert.deepEqual(heard, [["deploy-fine", ""], ["deploy", "Slug taken"]]);
  assert.deepEqual(kept(w), [["Deploy", "deploy-fine", "Mine"]]);
  // The same thing saved twice over, and refused: told once, of the last.
  heard.length = 0;
  saves(id, "deploy");
  await w.pass(5);
  saves(id, "deploy");
  await w.pass(1_000);
  assert.deepEqual(heard, [["deploy", ""], ["deploy", "Slug taken"]]);
});

test("refused once the modal shows another place, writes another or is closed: never back in its form there", async () => {
  const w = world();
  const { backInForm } = (await w.open(w.browser())).N;
  const now = { open: true, writing: false, scope: P };
  assert.equal(backInForm({ scope: P }, now), true);
  assert.equal(backInForm({ scope: P }, { ...now, scope: "home" }), false);
  assert.equal(backInForm({ scope: P }, { ...now, writing: true }), false);
  assert.equal(backInForm({ scope: P }, { ...now, open: false }), false);
});

test("one from before, longer than the hub keeps, stays on this device and is never sent", async () => {
  const w = world();
  const [p] = await before(w, {}, [["Long", "long", "x".repeat(20_000)], ["Short", "short", "x"]]);
  for (let i = 0; i < 3; i++) {
    await p.online(["synced_snippets"]);
    await w.pass(20_000);
    p.offline();
  }
  assert.equal(w.hub.log.length, 1);
  assert.deepEqual(names(p).map(([title]) => title).sort(), ["Long", "Short"]);
});

/** Which snippets of a page are said not to be synced, by title. */
const notSynced = (page, scope = "home") => page.N.snippetsOf(scope).filter((s) => page.N.snippetNotSynced(s)).map((s) => s.title);
const refusing = (w, on = true) => (w.hub.refuse = on ? (name) => (name === "snippet.save" ? { ok: false, reason: "no" } : null) : null);

test("not synced: one the hub refused, until it is saved again, and never one yet to be sent", async () => {
  const w = world();
  const one = await w.open(w.browser());
  one.offline();
  const s = add(one, "Ship", "ship", "Ship it");
  await w.pass(60_000);
  assert.deepEqual(notSynced(one), [], "with no line it only waits");
  refusing(w);
  await one.online();
  await w.pass(100);
  assert.deepEqual(notSynced(one), ["Ship"]);
  one.offline();
  assert.deepEqual(notSynced(one), ["Ship"], "it stays so with no line");
  await one.online();
  // Saved again, it is on its way: refused again, it is not synced again.
  one.N.saveSnippet("home", { id: s.id, title: "Ship", slug: "ship", body: "Ship it" });
  assert.deepEqual(notSynced(one), []);
  await w.pass(100);
  assert.deepEqual(notSynced(one), ["Ship"]);
  refusing(w, false);
  one.N.saveSnippet("home", { id: s.id, title: "Ship", slug: "ship", body: "Ship it now" });
  assert.deepEqual(notSynced(one), []);
  await w.pass(100);
  assert.deepEqual([notSynced(one), kept(w)], [[], [["Ship", "ship", "Ship it now"]]]);
});

test("not synced: a change the hub refused of one it has, until the hub's own is taken in, or it is as the hub has it", async () => {
  const w = world();
  const one = await w.open(w.browser());
  const two = await w.open(w.browser());
  const s = add(one, "Ship", "ship", "Ship it");
  await w.pass(1_000);
  assert.deepEqual([notSynced(one), notSynced(two)], [[], []]);
  const change = (body) => one.N.saveSnippet("home", { id: s.id, title: "Ship", slug: "ship", body });
  refusing(w);
  change("Refused");
  await w.pass(1_000);
  assert.deepEqual([notSynced(one), notSynced(two)], [["Ship"], []]);
  change("Ship it");
  await w.pass(1_000);
  assert.deepEqual(notSynced(one), [], "back to what the hub has");
  change("Refused");
  await w.pass(1_000);
  assert.deepEqual(notSynced(one), ["Ship"]);
  refusing(w, false);
  two.N.saveSnippet("home", { id: two.N.snippetsOf("home")[0].id, title: "Ship", slug: "ship", body: "Written there after" });
  await w.pass(1_000);
  assert.deepEqual([names(one), notSynced(one)], [[["Ship", "ship", "Written there after"]], []]);
});

test("not synced: deleted and undone it is sent anew, and signed out nothing is said of it", async () => {
  const w = world();
  const one = await w.open(w.browser());
  refusing(w);
  const s = add(one, "Ship", "ship", "Ship it");
  await w.pass(100);
  assert.equal(one.N.snippetNotSynced(s), true);
  const gone = one.N.deleteSnippet("home", s.id);
  assert.equal(one.N.snippetNotSynced(s), false);
  one.N.restoreSnippet("home", gone.snippet, gone.at);
  assert.deepEqual(notSynced(one), []);
  await w.pass(100);
  assert.deepEqual(notSynced(one), ["Ship"]);
  one.D.clearAllDrafts();
  await w.pass(100);
  assert.equal(one.N.snippetNotSynced(s), false);
});

test("not synced: one from before, longer than the hub keeps; on a hub that keeps none, no snippet is", async () => {
  const w = world();
  const [p] = await before(w, {}, [["Long", "long", "x".repeat(20_000)], ["Short", "short", "x"]]);
  await p.online([]);
  assert.deepEqual(notSynced(p), []);
  p.offline();
  await p.online(["synced_snippets"]);
  await w.pass(20_000);
  assert.deepEqual(notSynced(p), ["Long"]);
});

test("why one is not synced, as its form says it: the hub's own reason, or its length; none where it has it, or keeps none", async () => {
  const w = world();
  const one = await w.open(w.browser());
  const whys = () => Object.fromEntries(one.N.snippetsOf("home").map((s) => [s.title, one.N.snippetWhyNot(s)]));
  add(one, "Synced", "synced", "Kept there");
  await w.pass(100);
  const reasons = {
    Slug: "another snippet here answers to `/slug` already: choose another `slug`",
    Limit: "at most 500 snippets are kept in one place: remove one first",
    Archived: "the project is archived",
    Other: "no",
  };
  w.hub.refuse = (name, args) => (name === "snippet.save" && reasons[args.title] ? { ok: false, reason: reasons[args.title] } : null);
  for (const title of Object.keys(reasons)) {
    const s = add(one, title, title.toLowerCase(), title);
    // As the modal does: somebody waits to hear.
    void one.N.snippetTaken(s.id);
    assert.equal(one.N.snippetWhyNot(s), "", "on its way");
  }
  add(one, "Long", "long", "x".repeat(20_000));
  await w.pass(1_000);
  assert.deepEqual(whys(), { Synced: "", Slug: "Slug taken", Limit: "Snippet limit reached", Archived: "Project archived", Other: "Not synced", Long: "Prompt over 16 KB" });
  one.offline();
  await one.online([]);
  assert.ok(Object.values(whys()).every((why) => why === ""), "a hub that keeps none");
});

test("not synced, as a list on screen reads it: followed as the hub refuses, as it is saved again, deleted, and as this device signs out", async () => {
  // Solid's browser build: Node's own keeps no memo and runs no effect.
  const solid = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
  const { createEffect, createMemo, createRoot, flush } = await import(solid);
  const [N] = await loadMany(["thread/slash/snippets"], {
    "solid-js": `import { createSignal, runWithOwner, untrack } from ${JSON.stringify(solid)};`,
    "./registry": "const RESERVED_SLUGS = [];",
  }, "const globalThis = {};");
  let takes = false;
  const port = { on: () => true, ready: () => true, hub: () => "hpk_one", leads: () => true, rows: () => [], rev: () => 0, send: async () => (takes ? { ok: true, rev: 1, output: { kind: "created", row: { id: "snp_hub" } } } : { ok: false, reason: "no" }) };
  const settled = async () => {
    await new Promise((r) => setImmediate(r));
    flush();
  };
  N.syncSnippetsWith(port);
  const s = N.saveSnippet("home", { title: "Ship", slug: "ship", body: "Ship it" });
  const seen = [];
  // The snippet itself is held still: what is followed is the hub's word on it alone.
  const stop = createRoot((dispose) => {
    const is = createMemo(() => N.snippetNotSynced(s));
    createEffect(is, (now) => void seen.push(now));
    return dispose;
  });
  flush();
  assert.deepEqual(seen, [false]);
  await settled();
  assert.deepEqual(seen, [false, true], "refused");
  N.saveSnippet("home", { ...s });
  flush();
  assert.deepEqual(seen, [false, true, false], "saved again");
  await settled();
  assert.deepEqual(seen.splice(0), [false, true, false, true], "refused again");
  N.deleteSnippet("home", s.id);
  flush();
  assert.deepEqual(seen.splice(0), [false], "deleted");
  N.restoreSnippet("home", s, 0);
  await settled();
  assert.deepEqual(seen.splice(0), [true], "undone, and refused");
  N.syncSnippetsWith(null);
  flush();
  assert.deepEqual(seen.splice(0), [false], "signed out");
  N.syncSnippetsWith(port);
  takes = true;
  N.saveSnippet("home", { ...s });
  await settled();
  assert.deepEqual(seen, [], "taken");
  stop();
});

test("changed with no line, loaded again and online within a moment: it goes once it is plain no page has it", async () => {
  const w = world();
  const b = w.browser();
  let one = await w.open(b);
  const s = add(one, "Ship", "ship", "Ship it");
  await w.pass(60_000);
  one.offline();
  one.N.saveSnippet("home", { id: s.id, title: "Ship", slug: "ship", body: "Ship it now" });
  add(one, "New", "new", "Made offline");
  await w.pass(1_000);
  await one.close();
  one = await w.open(b);
  await w.pass(5_000);
  assert.deepEqual(kept(w), [["Ship", "ship", "Ship it"]]);
  await w.pass(6_000);
  assert.deepEqual(kept(w), [["Ship", "ship", "Ship it now"], ["New", "new", "Made offline"]]);
  assert.equal(w.hub.log.length, 3);
});

test("told its slug is taken, and the page loaded again: it goes under a slug of its own, never with none", async () => {
  const w = world();
  const b = w.browser();
  let one = await w.open(b);
  const other = await w.open(w.browser());
  const s = add(one, "Mine", "mine", "Was here");
  await w.pass(60_000);
  const told = [];
  const saves = (input) => {
    const at = one.N.saveSnippet("home", input);
    void one.N.snippetTaken(at.id).then((why) => told.push(why));
  };
  // Another device takes each slug in the same moment.
  add(other, "Go!", "go", "Another's");
  add(other, "Run!", "run", "Another's too");
  saves({ title: "Go", slug: "go", body: "New here" });
  saves({ id: s.id, title: "Mine", slug: "run", body: "Was here" });
  await w.pass(20_000);
  assert.deepEqual(told, ["Slug taken", "Slug taken"]);
  await one.close();
  one = await w.open(b);
  await w.pass(20_000);
  const slugs = Object.fromEntries(kept(w).map(([title, slug]) => [title, slug]));
  assert.deepEqual(slugs, { Mine: "run-2", "Go!": "go", "Run!": "run", Go: "go-2" });
  assert.equal(kept(w).length, 4);
});

test("a slug the hub still has for another, changed here to what it does not take: one of its own at once, not tried again and again", async () => {
  const w = world();
  const b = w.browser();
  let one = await w.open(b);
  const at = {};
  for (const slug of ["run", "go"]) (at[slug] = add(one, slug, slug, slug)), await w.pass(5);
  await w.pass(1_000);
  one.offline();
  // From before the hub said how long one may be, say: `/run` is free here, and never on the hub.
  one.N.saveSnippet("home", { id: at.run.id, title: "run", slug: "walk", body: "x".repeat(20_000) });
  one.N.saveSnippet("home", { id: at.go.id, title: "go", slug: "run", body: "go" });
  await w.pass(60_000);
  await one.close();
  const said = w.hub.log.length;
  one = await w.open(b);
  await w.pass(1_000);
  assert.deepEqual(w.hub.log.slice(said).map((c) => [c.args.slug, !c.why]), [["run", false], ["run-2", true]]);
  assert.deepEqual(names(one).map(([title, slug]) => [title, slug]), [["run", "walk"], ["go", "run-2"]]);
  const other = await w.open(w.browser());
  for (let i = 0; i < 5; i++) (add(other, `n${i}`, `n${i}`, "news"), await w.pass(1_000));
  one.offline();
  await one.online();
  await w.pass(60_000);
  assert.equal(w.hub.log.length, said + 2 + 5, "nothing more of either");
});

test("two that changed slugs with no line, and the page loaded again: both go, and neither waits for the other for good", async () => {
  const w = world();
  const b = w.browser();
  let one = await w.open(b);
  const run = add(one, "Run", "run", "run");
  await w.pass(5);
  const go = add(one, "Go", "go", "go");
  await w.pass(1_000);
  one.offline();
  one.N.saveSnippet("home", { id: run.id, title: "Run", slug: "tmp", body: "run" });
  one.N.saveSnippet("home", { id: go.id, title: "Go", slug: "run", body: "go" });
  one.N.saveSnippet("home", { id: run.id, title: "Run", slug: "go", body: "run" });
  await w.pass(60_000);
  await one.close();
  const said = w.hub.log.length;
  one = await w.open(b);
  await w.pass(60_000);
  assert.deepEqual(kept(w).map(([title, slug]) => [title, slug]), [["Run", "go-2"], ["Go", "run"]]);
  assert.deepEqual(names(one), kept(w));
  assert.equal(w.hub.log.length - said, 4);
  // One whose slug is on its way to being free waits for that, and has it.
  one.offline();
  one.N.saveSnippet("home", { id: go.id, title: "Go", slug: "went", body: "go" });
  one.N.saveSnippet("home", { id: run.id, title: "Run", slug: "run", body: "run" });
  await w.pass(60_000);
  await one.close();
  one = await w.open(b);
  await w.pass(60_000);
  assert.deepEqual(kept(w).map(([title, slug]) => [title, slug]), [["Run", "run"], ["Go", "went"]]);
});

for (const reload of [false, true]) test(`the hub put back from a backup, its revision behind what is kept here: nothing waits for it to pass that (${reload ? "loaded again" : "the page open all along"})`, async () => {
  const w = world();
  const b = w.browser();
  let one = await w.open(b);
  const other = await w.open(w.browser());
  const s = add(one, "Ship", "ship", "Ship it");
  await w.pass(5);
  add(one, "Same", "same", "As it was");
  await w.pass(1_000);
  const was = w.hub.backup();
  for (let i = 0; i < 20; i++) (one.N.saveSnippet("home", { id: s.id, title: "Ship", slug: "ship", body: `Ship it ${i}` }), await w.pass(1_000));
  add(one, "Since", "since", "Made after the backup");
  await w.pass(20_000);
  for (const p of [one, other]) p.offline();
  if (reload) await one.close();
  w.hub.restore(was);
  if (reload) one = await w.open(b);
  else await one.online();
  await w.pass(20_000);
  const all = [["Ship", "ship", "Ship it 19"], ["Same", "same", "As it was"], ["Since", "since", "Made after the backup"]];
  assert.deepEqual(kept(w), all, "what the hub lost is given to it again");
  assert.deepEqual(names(one), all);
  assert.ok(w.hub.rev < 20, "still behind what was kept here");
  // And it goes on from there: another device's change is taken in, and a delete.
  await other.online();
  await w.pass(1_000);
  assert.deepEqual(names(other), all);
  const there = (title) => other.N.snippetsOf("home").find((x) => x.title === title);
  other.N.saveSnippet("home", { ...there("Ship"), body: "Changed there" });
  other.N.deleteSnippet("home", there("Same").id);
  await w.pass(1_000);
  assert.deepEqual(names(one), [["Ship", "ship", "Changed there"], ["Since", "since", "Made after the backup"]]);
});

for (const reload of [false, true]) test(`the hub put back from a backup, and past what is kept here before this device is back: the later words stand (${reload ? "loaded again" : "the page open all along"})`, async () => {
  const w = world();
  const b = w.browser();
  let one = await w.open(b);
  const s = add(one, "Ship", "ship", "Ship it");
  await w.pass(5);
  const t = add(one, "Same", "same", "As it was");
  await w.pass(1_000);
  const was = w.hub.backup();
  one.N.saveSnippet("home", { id: s.id, title: "Ship", slug: "ship", body: "Changed since" });
  one.N.saveSnippet("home", { id: t.id, title: "Same", slug: "same", body: "Changed since" });
  await w.pass(20_000);
  one.offline();
  if (reload) await one.close();
  w.hub.restore(was);
  // Another device changes one of them again; then the hub goes past what is kept here.
  const other = await w.open(w.browser());
  const there = other.N.snippetsOf("home").find((x) => x.title === "Same");
  other.N.saveSnippet("home", { id: there.id, title: "Same", slug: "same", body: "Changed there after" });
  await w.pass(1_000);
  for (let i = 0; i < 10; i++) add(other, `n${i}`, `n${i}`, "news");
  await w.pass(1_000);
  if (reload) one = await w.open(b);
  else await one.online();
  await w.pass(20_000);
  const two = (list) => list.filter(([title]) => title === "Ship" || title === "Same");
  const all = [["Ship", "ship", "Changed since"], ["Same", "same", "Changed there after"]];
  assert.deepEqual([two(kept(w)), two(names(one)), two(names(other))], [all, all, all]);
  assert.equal(kept(w).length, 12, "none twice");
});

test("what another tab heard of the hub before the line opened is no word on a hub put back since", async () => {
  const w = world();
  const b = w.browser();
  const one = await w.open(b);
  const tab = await w.open(b, { writer: false });
  const s = add(one, "Ship", "ship", "Ship it");
  await w.pass(1_000);
  const was = w.hub.backup();
  tab.offline();
  for (let i = 0; i < 20; i++) (one.N.saveSnippet("home", { id: s.id, title: "Ship", slug: "ship", body: `Ship it ${i}` }), await w.pass(1_000));
  add(one, "Since", "since", "Made after the backup");
  await w.pass(20_000);
  await one.close();
  w.hub.restore(was);
  tab.status({ writer: true });
  await tab.online();
  await w.pass(20_000);
  const all = [["Ship", "ship", "Ship it 19"], ["Since", "since", "Made after the backup"]];
  assert.deepEqual([kept(w), names(tab)], [all, all]);
  assert.ok(w.hub.rev < 20);
});

test("the copy comes on: the snippets are looked through only where one of them waits for that", async () => {
  const w = world();
  const b = w.browser();
  const one = await w.open(b);
  add(one, "Ship", "ship", "Ship it");
  await w.pass(20_000);
  // Each look goes through the store's names (`scopesHere`).
  let looks = 0;
  const key = b.local.key.bind(b.local);
  b.local.key = (i) => ((looks += i === 0 ? 1 : 0), key(i));
  for (let i = 1; i <= 200; i++) {
    one.status({ rev: w.hub.rev + i });
    one.rows(w.hub.rev + i);
  }
  await w.pass(1_000);
  assert.equal(looks, 0, "nothing of them changed, and none waits");
  // One the hub took that the copy lacks: looked at as it comes on, until it has it.
  one.rowsLag = 5_000;
  w.hub.rev += 300;
  one.N.saveSnippet("home", { id: one.N.snippetsOf("home")[0].id, title: "Ship", slug: "ship", body: "Ship it now" });
  await w.pass(1_000);
  looks = 0;
  one.rows(w.hub.rev - 1);
  assert.equal(looks, 1);
  await w.pass(10_000);
  looks = 0;
  one.rows(w.hub.rev + 1);
  assert.equal(looks, 0);
  assert.deepEqual(names(one), [["Ship", "ship", "Ship it now"]]);
});

test("the app's reserved slugs are the hub's (`SNIPPET_SLUGS_RESERVED`)", () => {
  const list = (path, name) => JSON.parse(`[${readFileSync(new URL(path, import.meta.url), "utf8").match(new RegExp(`${name}[^=]*= &?\\[([^\\]]*)\\]`))[1]}]`);
  const app = list("../src/thread/slash/registry.ts", "RESERVED_SLUGS");
  assert.ok(app.includes("vault"));
  assert.deepEqual(list("../../../crates/proto/src/composer.rs", "SNIPPET_SLUGS_RESERVED"), app);
});

test("a prompt longer than the hub keeps is said before it is saved, by its bytes", async () => {
  const w = world();
  const one = await w.open(w.browser());
  assert.equal(one.N.snippetTooLong("x".repeat(16_384)), false);
  assert.equal(one.N.snippetTooLong("é".repeat(8_193)), true);
});

test("another hub: this device's go to it too, as its own", async () => {
  const w = world();
  const b = w.browser();
  const one = await w.open(b);
  add(one, "Ship", "ship", "Ship it");
  await w.pass(60_000);
  await one.close();
  const other = world({ start: w.now() });
  const p = await other.open(b, { hubKey: "hpk_two" });
  await other.pass(1_000);
  assert.deepEqual(kept(other), [["Ship", "ship", "Ship it"]]);
  assert.deepEqual(names(p), kept(other));
  assert.equal(JSON.parse(b.local.getItem(MARK)).of, "hpk_two");
});

test("signing out: only this device's copies go, in every tab; the hub is told nothing, and gives them back", async () => {
  const w = world();
  const b = w.browser();
  const one = await w.open(b);
  const tab = await w.open(b, { writer: false });
  add(one, "Ship", "ship", "Ship it");
  await w.pass(1_000);
  const said = w.hub.log.length;
  one.D.clearAllDrafts();
  await w.pass(1_000);
  w.hub.run("snippet.save", { title: "Later", slug: "later", body: "Made after" });
  await w.pass(1_000);
  assert.equal(w.hub.log.length, said + 1);
  assert.deepEqual([...b.local.kept.keys()].filter((k) => k.startsWith("pill:snippets")), []);
  assert.deepEqual([names(one), names(tab)], [[], []]);
  await one.close();
  await tab.close();
  const again = await w.open(b);
  await w.pass(1_000);
  assert.deepEqual(names(again), [["Ship", "ship", "Ship it"], ["Later", "later", "Made after"]]);
});
