// What's New with no page (`src/shell/whatsNewLogic.ts`): versions read and ordered as the record orders them, a
// first start marked seen without a word, one release or a jump across many read as one update (at most four
// highlights up top, the rest folded by section, each item once), opened by hand with the earlier releases folded,
// the reload's handoff, and a release's notes as plain lines.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const w = await load("shell/whatsNewLogic");

const item = (id, title = id) => ({ id, title: `${title} title`, description: `${title} words` });
const release = (version, over = {}) => ({ version, released_at: "2026-12-01", title: `Title ${version}`, summary: `Summary ${version}`, highlights: [], sections: [], ...over });
/** The CPU time `f` takes, in ms, and what it gives: a busy machine waits longer for a CPU, but does no more work. */
const cpuMs = (f) => {
  const t0 = process.cpuUsage();
  const out = f();
  const t = process.cpuUsage(t0);
  return { ms: (t.user + t.system) / 1000, out };
};
const feed = (releases, current = releases[0]?.version ?? "0.0.0", channel = "stable") => ({ schema: 1, channel, current_version: current, releases });

test("versions read and order as the record's ReleaseVersion", () => {
  assert.equal(w.normalizeVersion(" v1.6.0+abc "), "1.6.0");
  assert.equal(w.normalizeVersion("0.1.0-redpill.6"), "0.1.0-redpill.6");
  for (const good of ["1.0.0-0", "1.0.0-rc.0", "1.0.0-0a", "1.0.0-rc.1+001"]) assert.ok(w.parseVersion(good), good);
  for (const bad of ["", "v", "1", "1..2", "9_9", "1.2.3-", "1.2.3-<b>", "1.2.3+", "+1.2.3", "1.2.3.4", "vv1.2.3", "1.6 .0", "1.6.0; drop", "18446744073709551616.0.0", "1.0.0-rc.01", "1.0.0-01", "0.1.0-redpill.01", null, undefined]) {
    assert.equal(w.parseVersion(bad), null, String(bad));
  }
  const lt = (a, b) => {
    assert.ok(w.compareVersions(a, b) < 0, `${a} < ${b}`);
    assert.ok(w.compareVersions(b, a) > 0, `${b} > ${a}`);
  };
  lt("0.1.9", "0.2.0");
  lt("1.0.0-rc.2", "v1.0.0");
  lt("1.0.0-rc.2", "1.0.0-rc.10");
  lt("0.1.0-redpill.2", "0.1.0-redpill.10");
  lt("0.1.0-redpill.10", "0.1.0");
  lt("1.0.0-alpha", "1.0.0-alpha.1");
  lt("1.0.0-1", "1.0.0-alpha");
  lt("1.0.0-alpha.beta", "1.0.0-beta");
  lt("1.9.0", "1.10.0");
  assert.equal(w.compareVersions("1.6.0+abc", "1.6.0"), 0);
  // No version sorts below every version.
  lt("nonsense", "0.0.1");
  assert.equal(w.newerVersion("1.6.0", "1.7.0-redpill.2"), "1.7.0-redpill.2");
  assert.equal(w.newerVersion(null, "v1.2.3"), "1.2.3");
  assert.equal(w.newerVersion("junk", null), null);
});

test("a first start is marked seen silently, never shown", () => {
  const f = feed([release("1.6.0", { highlights: [item("a")] })]);
  assert.deepEqual(w.composeWhatsNew(f, { mode: "auto" }), { kind: "seed_silent", markVersion: "1.6.0" });
  assert.deepEqual(w.composeWhatsNew(f, { mode: "auto", lastSeen: null, updatedFrom: null, currentVersion: "v1.6.0+b" }), { kind: "seed_silent", markVersion: "1.6.0" });
  // Nothing runs that reads as a version: nothing at all.
  assert.deepEqual(w.composeWhatsNew(feed([], ""), { mode: "auto", lastSeen: "1.0.0" }), { kind: "none" });
});

test("seen already, or nothing newer: nothing", () => {
  const f = feed([release("1.6.0"), release("1.5.0")]);
  assert.equal(w.composeWhatsNew(f, { mode: "auto", lastSeen: "1.6.0" }).kind, "none");
  assert.equal(w.composeWhatsNew(f, { mode: "auto", lastSeen: "1.7.0" }).kind, "none");
  // A release newer than what runs (found, not rolled out) is not shown yet.
  const ahead = feed([release("1.7.0"), release("1.6.0")], "1.6.0");
  assert.equal(w.composeWhatsNew(ahead, { mode: "auto", lastSeen: "1.6.0" }).kind, "none");
});

test("one release: its own title, summary, day and highlights", () => {
  const f = feed([release("1.6.0", { released_at: "2026-12-09", highlights: [item("fast"), item("calm")], sections: [{ id: "fixes", title: "Fixes", items: [item("crash"), item("fast")] }] }), release("1.5.0")]);
  const out = w.composeWhatsNew(f, { mode: "auto", lastSeen: "1.5.0" });
  assert.equal(out.kind, "show");
  const v = out.view;
  assert.equal(v.version, "1.6.0");
  assert.equal(v.releaseCount, 1);
  assert.equal(v.fromVersion, null);
  assert.equal(v.title, "Title 1.6.0");
  assert.equal(v.summary, "Summary 1.6.0");
  assert.deepEqual(v.highlights.map((h) => h.id), ["fast", "calm"]);
  // An item promoted up top is not said again in its section.
  assert.deepEqual(v.sections, [{ id: "fixes", title: "Fixes", items: [item("crash")], count: 1 }]);
  assert.equal(w.subtitle(v, "en-US"), "December 9, 2026");
  assert.ok(!w.subtitle(v, "en-US").includes("·"));
});

test("a jump 1.1.0 -> 1.6.0 reads as one update", () => {
  const releases = [
    release("1.6.0", { highlights: [item("h6a"), item("h6b")], sections: [{ id: "fixes", title: "Improvements & Fixes", items: [item("f6"), item("shared", "new")] }] }),
    release("1.5.0", { highlights: [item("h5"), item("h6a", "older")], sections: [{ id: "agents", title: "Agents", items: [item("a5")] }, { id: "fixes", title: "Fixes", items: [item("shared", "old"), item("f5")] }] }),
    release("1.4.0", { highlights: [item("h4")], sections: [{ id: "empty", title: "Nothing left", items: [item("h4")] }] }),
    release("1.3.0", { highlights: [item("h3a"), item("h3b")] }),
    release("1.2.0", { highlights: [item("h2")] }),
    release("1.1.0", { highlights: [item("h1")] }),
  ];
  const out = w.composeWhatsNew(feed(releases, "1.6.0"), { mode: "auto", lastSeen: "1.1.0" });
  assert.equal(out.kind, "show");
  const v = out.view;
  assert.equal(v.version, "1.6.0");
  assert.equal(v.fromVersion, "1.1.0");
  assert.equal(v.releaseCount, 5);
  assert.equal(v.title, "Title 1.6.0");
  assert.equal(v.summary, "Summary 1.6.0");
  assert.equal(w.subtitle(v), "Updated from v1.1.0 to v1.6.0");
  // At most four up top, newest first, each once (the newest wins).
  assert.deepEqual(v.highlights.map((h) => h.id), ["h6a", "h6b", "h5", "h4"]);
  assert.equal(v.highlights[0].title, "h6a title");
  // The overflow is folded first, then sections by first appearance, the newest title for each id; an emptied one dropped.
  assert.deepEqual(v.sections.map((s) => [s.id, s.title, s.count]), [
    [w.MORE_HIGHLIGHTS_ID, "More highlights", 3],
    ["fixes", "Improvements & Fixes", 3],
    ["agents", "Agents", 1],
  ]);
  assert.deepEqual(v.sections[0].items.map((i) => i.id), ["h3a", "h3b", "h2"]);
  const fixes = v.sections[1].items;
  assert.deepEqual(fixes.map((i) => i.id), ["f6", "shared", "f5"]);
  assert.equal(fixes[1].title, "new title", "the newest release's words for an item win");
  // Nothing is said twice anywhere in the view.
  const ids = [...v.highlights, ...v.sections.flatMap((s) => s.items)].map((i) => i.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(v.earlierReleases, []);
});

test("a redpill jump 0.1.0-redpill.2 -> 0.1.0-redpill.6 orders numerically", () => {
  const rs = [6, 5, 4, 3, 2, 1].map((n) => release(`0.1.0-redpill.${n}`, { highlights: [item(`r${n}`)] }));
  // Out of order in the feed's text sense: redpill.10 above redpill.6.
  rs.unshift(release("0.1.0-redpill.10", { highlights: [item("r10")] }));
  const f = feed(rs, "0.1.0-redpill.6", "redpill");
  const out = w.composeWhatsNew(f, { mode: "auto", lastSeen: "0.1.0-redpill.2" });
  assert.equal(out.kind, "show");
  assert.equal(out.view.channel, "redpill");
  assert.equal(out.view.version, "0.1.0-redpill.6");
  assert.equal(out.view.releaseCount, 4);
  assert.deepEqual(out.view.highlights.map((h) => h.id), ["r6", "r5", "r4", "r3"]);
  assert.equal(w.subtitle(out.view), "Updated from v0.1.0-redpill.2 to v0.1.0-redpill.6");
});

test("the baseline is what was seen, else what the page updated from: a missed release is never lost", () => {
  const f = feed([release("1.6.0", { highlights: [item("a")] }), release("1.5.0", { highlights: [item("b")] }), release("1.4.0", { highlights: [item("c")] })]);
  const span = (o) => w.composeWhatsNew(f, { mode: "auto", ...o });
  // Seen 1.4.0; 1.5.0 came and went unseen (an interrupted reload), and the page now reloads from 1.5.0 into 1.6.0.
  const missed = span({ lastSeen: "1.4.0", updatedFrom: "1.5.0" });
  assert.equal(missed.view.releaseCount, 2);
  assert.equal(missed.view.fromVersion, "1.4.0");
  assert.deepEqual(missed.view.highlights.map((h) => h.id), ["a", "b"]);
  assert.equal(span({ lastSeen: "1.3.0", updatedFrom: "1.5.0" }).view.releaseCount, 3);
  assert.equal(span({ lastSeen: "1.5.0", updatedFrom: "1.3.0" }).view.releaseCount, 1);
  // Seen nothing on this member, but the page reloaded from 1.4.0: what came since.
  const fromReload = span({ updatedFrom: "1.4.0" });
  assert.equal(fromReload.view.releaseCount, 2);
  assert.equal(fromReload.view.fromVersion, "1.4.0");
  // What runs is the caller's when it says, else the feed's.
  assert.equal(span({ lastSeen: "1.3.0", currentVersion: "1.5.0" }).view.version, "1.5.0");
});

test("opened by hand: the newest release, with the earlier ones folded", () => {
  const f = feed([release("1.6.0", { highlights: [item("a"), item("b"), item("c"), item("d"), item("e")] }), release("1.5.0"), release("1.4.0")]);
  const out = w.composeWhatsNew(f, { mode: "manual", lastSeen: "1.6.0" });
  assert.equal(out.kind, "show");
  assert.equal(out.view.version, "1.6.0");
  assert.equal(out.view.releaseCount, 1);
  assert.equal(out.view.highlights.length, 4);
  assert.deepEqual(out.view.sections.map((s) => s.id), [w.MORE_HIGHLIGHTS_ID]);
  assert.deepEqual(out.view.earlierReleases.map((r) => r.version), ["1.5.0", "1.4.0"]);
  assert.deepEqual(w.composeWhatsNew(feed([], "1.6.0", "redpill"), { mode: "manual" }), { kind: "empty", channel: "redpill" });
});

test("opened by hand, a release found and not installed is never shown nor listed", () => {
  const f = feed([release("1.7.0", { highlights: [item("next")] }), release("1.6.0", { highlights: [item("now")] }), release("1.5.0")], "1.7.0");
  const out = w.composeWhatsNew(f, { mode: "manual", currentVersion: "1.6.0" });
  assert.equal(out.kind, "show");
  assert.equal(out.view.version, "1.6.0");
  assert.deepEqual(out.view.highlights.map((h) => h.id), ["now"]);
  assert.deepEqual(out.view.earlierReleases.map((r) => r.version), ["1.5.0"]);
  // A bundled feed (no current_version) and the hub's version said: the same.
  const bundled = { ...f, current_version: "" };
  assert.equal(w.composeWhatsNew(bundled, { mode: "manual", currentVersion: "1.6.0" }).view.version, "1.6.0");
  // Only a release ahead of what runs: nothing to show.
  assert.deepEqual(w.composeWhatsNew(feed([release("1.7.0")], ""), { mode: "manual", currentVersion: "1.6.0" }), { kind: "empty", channel: "stable" });
  // What runs unknown: the newest, as written (the modal then marks nothing).
  assert.equal(w.composeWhatsNew(bundled, { mode: "manual" }).view.version, "1.7.0");
});

test("Earlier updates lists ten at most", () => {
  const rs = Array.from({ length: 30 }, (_, i) => release(`0.1.0-redpill.${30 - i}`));
  const out = w.composeWhatsNew(feed(rs, "0.1.0-redpill.30", "redpill"), { mode: "manual" });
  assert.equal(out.view.version, "0.1.0-redpill.30");
  assert.equal(out.view.earlierReleases.length, w.EARLIER_MOST);
  assert.equal(w.EARLIER_MOST, 10);
  assert.deepEqual(out.view.earlierReleases.map((r) => r.version).slice(0, 2), ["0.1.0-redpill.29", "0.1.0-redpill.28"]);
});

test("an item moved to another section shows once, where its newest release put it, in its newest words", () => {
  const f = feed([
    release("1.6.0", { sections: [{ id: "improvements", title: "Improvements", items: [item("moved", "new")] }] }),
    release("1.5.0", { sections: [{ id: "fixes", title: "Fixes", items: [item("moved", "old"), item("other")] }] }),
  ]);
  const v = w.composeWhatsNew(f, { mode: "auto", lastSeen: "1.4.0" }).view;
  assert.deepEqual(v.sections.map((s) => [s.id, s.items.map((i) => i.title)]), [
    ["improvements", ["new title"]],
    ["fixes", ["other title"]],
  ]);
});

test("a highlight of an older release takes the newest release's words, and shows once", () => {
  // A 1.5.0 highlight, said again in 1.6.0 inside a section.
  const inSection = feed([
    release("1.6.0", { highlights: [item("a")], sections: [{ id: "fixes", title: "Fixes", items: [item("promoted", "new"), item("f")] }] }),
    release("1.5.0", { highlights: [item("promoted", "old")] }),
  ]);
  const v = w.composeWhatsNew(inSection, { mode: "auto", lastSeen: "1.4.0" }).view;
  assert.deepEqual(v.highlights.map((h) => [h.id, h.title]), [["a", "a title"], ["promoted", "new title"]]);
  assert.deepEqual(v.sections.map((s) => [s.id, s.items.map((i) => i.id)]), [["fixes", ["f"]]]);
  // And said again in 1.6.0 as a highlight of its own.
  const again = feed([release("1.6.0", { highlights: [item("promoted", "new")] }), release("1.5.0", { highlights: [item("b"), item("promoted", "old")] })]);
  const g = w.composeWhatsNew(again, { mode: "auto", lastSeen: "1.4.0" }).view;
  assert.deepEqual(g.highlights.map((h) => [h.id, h.title]), [["promoted", "new title"], ["b", "b title"]]);
  // Folded under More highlights, it is still said once, in its newest words.
  const many = feed([
    release("1.6.0", { highlights: ["h1", "h2", "h3", "h4"].map((id) => item(id)), sections: [{ id: "fixes", title: "Fixes", items: [item("late", "new")] }] }),
    release("1.5.0", { highlights: [item("late", "old")] }),
  ]);
  const m = w.composeWhatsNew(many, { mode: "auto", lastSeen: "1.4.0" }).view;
  assert.deepEqual(m.sections.map((s) => [s.id, s.items.map((i) => i.title)]), [[w.MORE_HIGHLIGHTS_ID, ["new title"]]]);
});

test("a changelog section named more-highlights keeps its items beside the folded highlights", () => {
  // The folded section's id is no slug, so no changelog section id can be it.
  assert.ok(!/^[a-z0-9][a-z0-9_-]*$/.test(w.MORE_HIGHLIGHTS_ID));
  const f = feed([
    release("1.6.0", {
      highlights: ["h1", "h2", "h3", "h4", "h5"].map((id) => item(id)),
      sections: [{ id: "more-highlights", title: "More highlights", items: [item("m1"), item("m2")] }, { id: "fixes", title: "Fixes", items: [item("f")] }],
    }),
  ]);
  for (const out of [w.composeWhatsNew(f, { mode: "auto", lastSeen: "1.5.0" }), w.composeWhatsNew(f, { mode: "manual" })]) {
    const v = out.view;
    assert.deepEqual(
      v.sections.map((s) => [s.id, s.items.map((i) => i.id)]),
      [
        [w.MORE_HIGHLIGHTS_ID, ["h5"]],
        ["more-highlights", ["m1", "m2"]],
        ["fixes", ["f"]],
      ],
    );
    const ids = [...v.highlights, ...v.sections.flatMap((s) => s.items)].map((i) => i.id).sort();
    assert.deepEqual(ids, ["f", "h1", "h2", "h3", "h4", "h5", "m1", "m2"], "an item was lost or said twice");
  }
});

test("the live feed: over HTTP at the hub's address, through a relay over the line, else null", async () => {
  const live = feed([release("1.6.0", { highlights: [item("a")] })], "1.6.0", "redpill");
  const never = () => {
    throw new Error("the wrong way was taken");
  };
  // At an address: `GET /whats-new.json` there, the line never asked.
  let asked = null;
  const http = await w.liveFeed("https://hub.example:7420", { http: async (at) => ((asked = at.href), live), relay: never });
  assert.equal(asked, "https://hub.example:7420/whats-new.json");
  assert.deepEqual(http, w.readFeed(live));
  // Through a relay: the line's `release.whats_new`, read the same way.
  let reads = 0;
  const relayed = await w.liveFeed(null, { http: never, relay: async () => (reads++, live) });
  assert.equal(reads, 1);
  assert.deepEqual(relayed, w.readFeed(live));
  assert.equal(relayed.channel, "redpill");
  assert.equal(relayed.current_version, "1.6.0");
  // Anything else is null, never a throw: the caller falls back to the app's own notes.
  const relay = (fn) => w.liveFeed(null, { http: never, relay: fn }, 50);
  assert.equal(await relay(async () => Promise.reject(new Error("unknown read release.whats_new"))), null, "a hub from before the read");
  assert.equal(
    await relay(() => {
      throw new Error("not started");
    }),
    null,
    "no line yet",
  );
  const started = Date.now();
  assert.equal(await relay(() => new Promise(() => {})), null, "a line that never answers");
  assert.ok(Date.now() - started < 2_000, "the wait was not cut short");
  assert.equal(await relay(async () => ({ schema: 2, releases: [] })), null, "a feed of another schema");
  assert.equal(await relay(async () => "nonsense"), null, "an answer that is no feed");
  assert.equal(await relay(async () => null), null);
  assert.equal(await w.liveFeed("https://hub.example", { http: async () => null, relay: never }, 50), null, "a hub with no feed");
});

test("a feed of another track than the one running is never shown on load", () => {
  const redpill = feed([release("1.7.0-redpill.2", { highlights: [item("r")] }), release("1.7.0-redpill.1")], "1.7.0", "redpill");
  assert.equal(w.isRedpillVersion("1.7.0-redpill.2"), true);
  assert.equal(w.isRedpillVersion("1.7.0"), false);
  assert.equal(w.isRedpillVersion("1.7.0-rc.1"), false);
  // A Stable 1.7.0 hub, just switched to Redpill: not yet.
  assert.equal(w.composeWhatsNew(redpill, { mode: "auto", lastSeen: "1.6.0" }).kind, "none");
  assert.equal(w.composeWhatsNew(redpill, { mode: "auto" }).kind, "none", "seeded from another track's feed");
  // Once it runs a Redpill build, it is.
  assert.equal(w.composeWhatsNew(redpill, { mode: "auto", lastSeen: "1.6.0", currentVersion: "1.7.0-redpill.2" }).kind, "show");
  // A Redpill build reading Stable's notes: not shown.
  const stable = feed([release("1.7.0", { highlights: [item("s")] })], "1.7.0-redpill.3");
  assert.equal(w.composeWhatsNew(stable, { mode: "auto", lastSeen: "1.6.0" }).kind, "none");
  // A dev hub (0.1.0) reading a feed that is not all Redpill builds, and an explicit Redpill version: both fine.
  const mixed = feed([release("0.1.0", { highlights: [item("d")] }), release("0.1.0-redpill.6")], "0.1.0", "redpill");
  assert.equal(w.composeWhatsNew(mixed, { mode: "auto", lastSeen: "0.1.0-redpill.6" }).kind, "show");
  const dev = feed([release("0.1.0-redpill.6", { highlights: [item("x")] })], "0.1.0-redpill.6", "redpill");
  assert.equal(w.composeWhatsNew(dev, { mode: "auto", lastSeen: "0.1.0-redpill.2" }).kind, "show");
});

test("a feed is read whole or not at all; a bundled one names no current version", () => {
  assert.equal(w.readFeed(null), null);
  assert.equal(w.readFeed("<!doctype html>"), null);
  assert.equal(w.readFeed({ schema: 2, releases: [] }), null);
  const bundled = w.readFeed({ schema: 1, channel: "redpill", releases: [] });
  assert.deepEqual(bundled, { schema: 1, channel: "redpill", current_version: "", releases: [] });
  // Kept newest first, whatever order the file had.
  const shuffled = w.readFeed({ schema: 1, channel: "stable", releases: [{ version: "1.4.0" }, { version: "1.10.0" }, { version: "1.6.0-rc.1" }, { version: "1.6.0" }] });
  assert.deepEqual(shuffled.releases.map((r) => r.version), ["1.10.0", "1.6.0", "1.6.0-rc.1", "1.4.0"]);
  const f = w.readFeed({
    schema: 1,
    channel: "stable",
    current_version: "v1.6.0",
    releases: [{ version: "not one" }, { version: "v1.6.0+b", title: " T ", summary: "S", released_at: "2026-12-09", highlights: [{ id: "a", title: "A", description: "x" }, { title: "no id" }, null], sections: [{ id: "s", items: [{ id: "i", title: "I" }] }, { title: "no id" }] }],
  });
  assert.equal(f.releases.length, 1);
  const r = f.releases[0];
  assert.equal(r.version, "1.6.0");
  assert.equal(r.title, "T");
  assert.deepEqual(r.highlights, [{ id: "a", title: "A", description: "x" }]);
  assert.deepEqual(r.sections, [{ id: "s", title: "s", items: [{ id: "i", title: "I", description: "" }] }]);
});

test("the reload hands the version it ran to the page that comes back, once", () => {
  const box = new Map();
  const store = { getItem: (k) => box.get(k) ?? null, setItem: (k, v) => box.set(k, String(v)), removeItem: (k) => box.delete(k) };
  w.stampUpdatedFrom("v1.5.0+abc", store);
  assert.equal(box.get(w.UPDATED_FROM_KEY), "1.5.0");
  assert.equal(w.takeUpdatedFrom(store), "1.5.0");
  assert.equal(w.takeUpdatedFrom(store), null, "cleared once read");
  w.stampUpdatedFrom("not a version", store);
  assert.equal(box.size, 0);
  w.stampUpdatedFrom(null, store);
  assert.equal(box.size, 0);
  // Storage that refuses: nothing thrown.
  const refusing = { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("no"); }, removeItem: () => {} };
  w.stampUpdatedFrom("1.0.0", refusing);
  assert.equal(w.takeUpdatedFrom(refusing), null);
  assert.equal(w.seenKey("mem_1"), "pill:whats-new-seen:mem_1");
});

test("release notes as plain lines: no Markdown or HTML marks, no version line", () => {
  const md = [
    "## Calmer threads",
    "",
    "_v1.7.0 — 2026-12-09_",
    "",
    "Threads switch faster & settle quietly.",
    "",
    "### Highlights",
    "",
    "- **Faster switching**: Threads open at once.",
    "",
    "<details>",
    "<summary>Improvements &amp; Fixes</summary>",
    "",
    "- **Sandbox crash**: Fixed a crash when a sandbox stops mid-turn.",
    "",
    "</details>",
  ].join("\n");
  const lines = w.plainNotes(md);
  assert.deepEqual(lines, ["Calmer threads", "Threads switch faster & settle quietly.", "Highlights", "Faster switching: Threads open at once.", "Improvements & Fixes", "Sandbox crash: Fixed a crash when a sandbox stops mid-turn."]);
  for (const l of lines) assert.ok(!/[<>#*_]|details|summary/.test(l), l);
  assert.deepEqual(w.plainNotes("Faster thread switching.\nNodes reconnect on their own."), ["Faster thread switching.", "Nodes reconnect on their own."]);
  assert.deepEqual(w.plainNotes(undefined), []);
  assert.deepEqual(w.plainNotes("snake_case_name stays"), ["snake_case_name stays"]);
  // Links and inline code keep their words; a line that only starts with a version is an item, not the version line.
  assert.deepEqual(w.plainNotes("- **Docs**: See [the guide](https://pill.dev/docs) and run `pill update`."), ["Docs: See the guide and run pill update."]);
  assert.deepEqual(w.plainNotes("2.0.1 - fixes a crash on start\nv1.2.0 — the last one with the old menu"), ["2.0.1 - fixes a crash on start", "v1.2.0 — the last one with the old menu"]);
  assert.deepEqual(w.plainNotes("_v1.7.0 — 2026-12-09T10:00:00Z_\nKept."), ["Kept."]);
});

test("release notes in parts: headline, summary, headings, items with a lead-in, folded groups; no version line", () => {
  const md = [
    "## Calmer threads",
    "",
    "_v1.7.0 — 2026-12-09_",
    "",
    "Threads switch faster & settle quietly.",
    "",
    "### Highlights",
    "",
    "- **Faster switching**: Threads open at once.",
    "- **Quiet settle** — Finished threads step aside.",
    "- Plain item with `code` and [a link](https://pill.dev/docs).",
    "",
    "<details>",
    "<summary>Improvements &amp; Fixes</summary>",
    "",
    "- **Sandbox crash**: Fixed a crash when a sandbox stops mid-turn.",
    "",
    "</details>",
    "",
    "<details><summary>Under the hood</summary>",
    "",
    "- **Smaller downloads**: Half the time.",
    "</details>",
  ].join("\n");
  assert.deepEqual(w.releaseNotes(md), [
    { kind: "title", text: "Calmer threads" },
    { kind: "para", text: "Threads switch faster & settle quietly." },
    { kind: "heading", text: "Highlights" },
    {
      kind: "list",
      items: [
        { lead: "Faster switching", text: "Threads open at once." },
        { lead: "Quiet settle", text: "Finished threads step aside." },
        { lead: "", text: "Plain item with code and a link." },
      ],
    },
    { kind: "group", title: "Improvements & Fixes", blocks: [{ kind: "list", items: [{ lead: "Sandbox crash", text: "Fixed a crash when a sandbox stops mid-turn." }] }] },
    { kind: "group", title: "Under the hood", blocks: [{ kind: "list", items: [{ lead: "Smaller downloads", text: "Half the time." }] }] },
  ]);
  // The renderer's escaped summary (`\> 100 MB`) reads as its words; a heading after the first is a heading.
  assert.deepEqual(w.releaseNotes("## Big\n\n\\> 100 MB uploads\n\n## Later"), [
    { kind: "title", text: "Big" },
    { kind: "para", text: "> 100 MB uploads" },
    { kind: "heading", text: "Later" },
  ]);
});

test("release notes in parts: plain lines stay paragraphs, nothing markup survives, odd shapes hold", () => {
  assert.deepEqual(w.releaseNotes("Faster thread switching.\nNodes reconnect on their own."), [
    { kind: "para", text: "Faster thread switching." },
    { kind: "para", text: "Nodes reconnect on their own." },
  ]);
  assert.deepEqual(w.releaseNotes(undefined), []);
  assert.deepEqual(w.releaseNotes(""), []);
  assert.deepEqual(w.releaseNotes("_v1.7.0 — 2026-12-09_\n\n---\n"), []);
  assert.deepEqual(w.releaseNotes("snake_case_name stays"), [{ kind: "para", text: "snake_case_name stays" }]);
  // Tags never survive as markup, a script's body never as words; a link with parens keeps only its words.
  const hostile = w.releaseNotes(
    ["## Safe <img src=x onerror=alert(1)>", "Plain <script>alert(2)</script> only.", "- **Bold <b>tag</b>**: An [inline](javascript:alert(1)) link.", "<iframe src=x></iframe>"].join("\n"),
  );
  assert.deepEqual(hostile, [
    { kind: "title", text: "Safe" },
    { kind: "para", text: "Plain only." },
    { kind: "list", items: [{ lead: "Bold tag", text: "An inline link." }] },
  ]);
  // A heading first at level three is a heading, not the headline; a group left open still shows; an empty one goes.
  assert.deepEqual(w.releaseNotes("### Fixes\n- one\n<details>\n<summary>Empty</summary>\n</details>\n<details>\n<summary></summary>\n- two"), [
    { kind: "heading", text: "Fixes" },
    { kind: "list", items: [{ lead: "", text: "one" }] },
    { kind: "group", title: "", blocks: [{ kind: "list", items: [{ lead: "", text: "two" }] }] },
  ]);
  // Lists split by a blank line or a paragraph; numbered items are items; a lead-in's own colon goes.
  assert.deepEqual(w.releaseNotes("1. **First:** a\n2) b\n\n- c\nMiddle\n- d"), [
    { kind: "list", items: [{ lead: "First", text: "a" }, { lead: "", text: "b" }] },
    { kind: "list", items: [{ lead: "", text: "c" }] },
    { kind: "para", text: "Middle" },
    { kind: "list", items: [{ lead: "", text: "d" }] },
  ]);
  // Every part, however hostile the notes, is only words: no `<`, `>` from a tag, no `**`, no `##`.
  for (const b of JSON.stringify(hostile).match(/"(?:text|lead|title)":"[^"]*"/g) ?? []) assert.doesNotMatch(b, /<|\*\*|##|onerror|script/, b);
});

test("release notes in parts: a group closed on the line its words end, and version lines read in linear time", () => {
  // `</details>` after the words on the same line closes the group: what follows is outside it.
  assert.deepEqual(w.releaseNotes("<details><summary>Fixes</summary>Some text</details>\nAfter the group."), [
    { kind: "group", title: "Fixes", blocks: [{ kind: "para", text: "Some text" }] },
    { kind: "para", text: "After the group." },
  ]);
  assert.deepEqual(w.releaseNotes("<details>\n<summary>Fixes</summary>\n- **Crash**: Fixed.</details>\n- outside"), [
    { kind: "group", title: "Fixes", blocks: [{ kind: "list", items: [{ lead: "Crash", text: "Fixed." }] }] },
    { kind: "list", items: [{ lead: "", text: "outside" }] },
  ]);
  // Two groups closed on one line: both close.
  assert.deepEqual(w.releaseNotes("<details><summary>A</summary>\n<details><summary>B</summary>deep</details></details>\ntop"), [
    { kind: "group", title: "A", blocks: [{ kind: "group", title: "B", blocks: [{ kind: "para", text: "deep" }] }] },
    { kind: "para", text: "top" },
  ]);
  // The version line, with a pre-release or a build, is the row's; anything else that starts with a version stays.
  for (const v of ["_v0.1.1-redpill.2 — 2026-12-09_", "_v1.6.0+build.7 — 2026-12-09T10:00:00Z_", "_v1.6.0 – 2026-12-09_"]) assert.deepEqual(w.releaseNotes(`${v}\nKept.`), [{ kind: "para", text: "Kept." }], v);
  assert.deepEqual(w.releaseNotes("_v1.6.0x — 2026-12-09_"), [{ kind: "para", text: "v1.6.0x — 2026-12-09" }]);
  // Long hostile lines (no end mark, runs of spaces) read in linear time, never seconds.
  const long = `_v1.2.3${"-".repeat(50_000)} ${" ".repeat(50_000)}x`;
  const { ms } = cpuMs(() => {
    w.releaseNotes(long);
    w.plainNotes(long);
    w.releaseNotes(`text${" ".repeat(100_000)}</detailsx`);
  });
  assert.ok(ms < 500, `took ${Math.round(ms)} ms`);
});

test("release notes: trailing `</details>`, tags and scripts read in linear time, as the old patterns read them", () => {
  // Each takes a few ms of CPU read in linear time; read as before, the first took 0.9 s on a fast machine and 33 s on a
  // slow one. CPU time, not the clock's: a loaded machine only waits longer.
  const fast = (name, f) => {
    const { ms, out } = cpuMs(f);
    assert.ok(ms < 250, `${name} took ${Math.round(ms)} ms of CPU`);
    return out;
  };
  // Many `</details>` ending a line: each closes (none open here, so nothing to close), the words stay.
  assert.deepEqual(fast("trailing </details>", () => w.releaseNotes(`text${"</details>".repeat(20_000)}`)), [{ kind: "para", text: "text" }]);
  assert.deepEqual(fast("trailing </details > with spaces", () => w.releaseNotes(`text${" </DETAILS  >".repeat(20_000)}`)), [{ kind: "para", text: "text" }]);
  // `<a` with no `>`: no tag, so the letters stay, in both readers.
  const as = "<a".repeat(20_000);
  assert.deepEqual(fast("<a in parts", () => w.releaseNotes(as)), [{ kind: "para", text: as }]);
  assert.deepEqual(fast("<a as lines", () => w.plainNotes(as)), [as]);
  // Openings of a script or style with nothing to end them: the letters stay.
  for (const s of ["<script", "<script>", "<style ", "<STYLE>", "<script><style>"]) {
    const line = `x ${s.repeat(20_000)}`;
    assert.equal(fast(s, () => w.releaseNotes(line))[0].kind, "para", s);
  }
  // A run of spaces between a heading's words (was cubic), and a lone CR in a list item (was quadratic).
  const gap = " ".repeat(20_000);
  assert.deepEqual(fast("# a…b", () => w.releaseNotes(`# a${gap}b`)), [{ kind: "title", text: "a b" }]);
  assert.deepEqual(fast("### a…b in a group", () => w.releaseNotes(`<details>\n### a${gap}b`)), [{ kind: "group", title: "", blocks: [{ kind: "heading", text: "a b" }] }]);
  assert.deepEqual(fast("- …a\\rb", () => w.releaseNotes(`- ${gap}a\rb`)), [{ kind: "list", items: [{ lead: "", text: "a b" }] }]);
  assert.equal(fast("- **a**…\\rx", () => w.releaseNotes(`- **${"a**".repeat(20_000)}\rx`))[0].kind, "list");

  // A heading's closing `#`s go only after a space, or when they are all there is.
  assert.deepEqual(w.releaseNotes("# C#"), [{ kind: "title", text: "C#" }]);
  assert.deepEqual(w.releaseNotes("# Title ###"), [{ kind: "title", text: "Title" }]);
  assert.deepEqual(w.releaseNotes("# ###"), []);
  assert.deepEqual(w.releaseNotes("# ###\n### Fixes #\n### Title#  ##\n### a # b"), [
    { kind: "heading", text: "Fixes" },
    { kind: "heading", text: "Title#" },
    { kind: "heading", text: "a # b" },
  ]);
  assert.deepEqual(w.releaseNotes("#Title"), [{ kind: "para", text: "#Title" }]);

  // The same well-formed tags go, and the same groups close, as before.
  assert.deepEqual(w.plainNotes("a <b>bold</b> <img src=x alt='y'> c &lt;tag&gt;"), ["a bold c <tag>"]);
  assert.deepEqual(w.releaseNotes("a <b>bold</b> <img src=x alt='y'> c <!-- note -->"), [{ kind: "para", text: "a bold c" }]);
  assert.deepEqual(w.releaseNotes("<details><summary>A</summary>\n<details><summary>B</summary>deep </details>  </DETAILS >\ntop"), [
    { kind: "group", title: "A", blocks: [{ kind: "group", title: "B", blocks: [{ kind: "para", text: "deep" }] }] },
    { kind: "para", text: "top" },
  ]);
  // Not a closing that ends the line: `</details>>`, `</details x>`, `</detailsx>`, a `</details` left open.
  for (const tail of ["</details>>", "</details x>", "</detailsx>", "</details"]) {
    assert.deepEqual(w.releaseNotes(`<details>\nwords${tail}\nafter`), [{ kind: "group", title: "", blocks: [{ kind: "para", text: w.releaseNotes(`words${tail}`)[0].text }, { kind: "para", text: "after" }] }], tail);
  }
  // A script's body goes with it whatever its case or the `<` in its attributes; one left open drops nothing.
  assert.deepEqual(w.releaseNotes("a <SCRIPT type='<x'>alert(1)</script > b <style>p{}</STYLE> c"), [{ kind: "para", text: "a b c" }]);
  assert.deepEqual(w.releaseNotes("a <script>never closed <style>p{}</style> b"), [{ kind: "para", text: "a never closed b" }]);

  // Seeded fuzz against the old patterns: the trailing scan, and the script drop.
  let seed = 0x9e3779b9;
  const rand = (n) => {
    seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
    return seed % n;
  };
  const pick = (parts, max) => Array.from({ length: rand(max) }, () => parts[rand(parts.length)]).join("");

  // `/<\/details\s*>$/i` re-matched after each one, as the line was read before.
  const oldTrailing = (line) => {
    let closes = 0;
    for (let m = /<\/details\s*>$/i.exec(line); m && m.index > 0; m = /<\/details\s*>$/i.exec(line)) {
      closes++;
      line = line.slice(0, m.index).trim();
    }
    return { line, closes };
  };
  // Three groups open, a line, then `after`: where `after` lands says how many the line closed.
  const nested = (text, closes) => {
    const top = [];
    const open = [[], [], []];
    const into = () => open[open.length - 1] ?? top;
    const close = () => {
      const g = open.pop();
      if (g?.length) into().push({ kind: "group", title: "", blocks: g });
    };
    into().push({ kind: "para", text });
    for (let i = 0; i < closes; i++) close();
    into().push({ kind: "para", text: "after" });
    while (open.length) close();
    return top;
  };
  const closeParts = ["</details>", "</DETAILS >", "</details\t>", "</details", "</detailsx>", "</", ">", " ", "x", "<b>"];
  for (let i = 0; i < 1500; i++) {
    const line = `p ${pick(closeParts, 8)}`.trim();
    const old = oldTrailing(line);
    assert.deepEqual(w.releaseNotes(`<details>\n<details>\n<details>\n${line}\nafter`), nested(w.releaseNotes(old.line)[0].text, old.closes), JSON.stringify(line));
  }

  // The old script drop, then the rest of the reading as it is now: a second drop over what the old one left changes
  // nothing, except where a dropped part's space joins `</style` and a later `>` into a new closing tag. Those lines
  // are skipped (few), and that shape is checked on its own: the old drop left `</style >`, and so does the new one.
  const OLD_SCRIPT_RE = /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
  assert.deepEqual(w.releaseNotes("p <style>a</style<script>b</script>> c"), [{ kind: "para", text: "p a c" }]);
  // Whole pairs among the parts, so many lines (not one in eleven) have a script or style to drop.
  const scriptParts = ["<script", "<SCRIPT", "<style", "<scripts", ">", "</script>", "</Script >", "</style>", "</style", "<", "x", " ", "'<'", "<b>", "<script>x</script>", "<STYLE a='<'>p{}</style >"];
  let checked = 0;
  let dropped = 0;
  for (let i = 0; i < 3000; i++) {
    const line = `p ${pick(scriptParts, 10)}`;
    const old = line.replace(OLD_SCRIPT_RE, " ");
    if (old.replace(OLD_SCRIPT_RE, " ") !== old) continue;
    checked++;
    if (old !== line) dropped++;
    assert.deepEqual(w.releaseNotes(line), w.releaseNotes(old), JSON.stringify(line));
  }
  assert.ok(checked > 2900, `only ${checked} of 3000 checked`);
  assert.ok(dropped > 1000, `only ${dropped} of ${checked} dropped a script or style`);
});

test("release notes: links and images keep their words, in linear time, exactly as the old patterns read them", () => {
  const para = (line) => w.releaseNotes(line)[0]?.text;
  // Links and images: their words, with or without `!`, empty or side by side; a URL's balanced parentheses stay in
  // the link in parts (as lines read it, the first `)` ends the URL, as before).
  const wiki = "See [Wiki](https://en.wikipedia.org/wiki/Foo_(bar)) now.";
  assert.equal(para(wiki), "See Wiki now.");
  assert.deepEqual(w.plainNotes(wiki), ["See Wiki) now."]);
  for (const [line, want] of [
    ["Read [the guide](https://pill.dev/docs).", "Read the guide."],
    ["A ![diagram](https://pill.dev/a.png) here", "A diagram here"],
    ["[a](x)[b](y)![c](z)", "abc"],
    ["x [](https://pill.dev) y", "x y"],
    ["x [empty]() y", "x empty y"],
    ["**[bold link](x)** and `[code](y)` and [`code`](z)", "bold link and code and code"],
    ["[[[a](https://x)", "[[a"],
    ["![![a](x)](y)", "![a](y)"],
  ]) {
    assert.equal(para(line), want, line);
    assert.deepEqual(w.plainNotes(line), [want], line);
  }
  // Nothing closes: the letters stay, in both readers. `[a[b]](url)` never was a link: a label ends at its first `]`.
  for (const line of ["[a", "[a]", "[a] (x)", "[a](b", "[a]((", "[a](b(c", "![a](", "[a[b]](url)"]) {
    assert.deepEqual(w.plainNotes(line), [line], line);
    assert.equal(para(line), line, line);
  }
  // In parts a URL holds one level of parentheses, so this link never ends; as lines it ends at the first `)`.
  assert.equal(para("[a](b(c(d)))x"), "[a](b(c(d)))x");
  assert.deepEqual(w.plainNotes("[a](b(c(d)))x"), ["a))x"]);

  // Long lines of links that never close: a few ms of CPU each; read with the old patterns, `[a]((` took seconds.
  const fast = (name, f) => {
    const { ms, out } = cpuMs(f);
    assert.ok(ms < 250, `${name} took ${Math.round(ms)} ms of CPU`);
    return out;
  };
  const N = 20_000;
  for (const s of ["[", "[a](", "[a]((", "[a](x(", "![", "![a](", "[a](b(c", "[[a]((", "[]((", "[a]", "]("]) {
    const line = s.repeat(N);
    assert.deepEqual(fast(`${s} as lines`, () => w.plainNotes(line)), [line], s);
    assert.equal(fast(`${s} in parts`, () => para(line)), line, s);
  }
  // Many `[` sharing one `]`, then a URL that never closes; a URL of balanced parentheses that never ends.
  const shared = `${"[".repeat(N)}](${"x(y)".repeat(N)}`;
  assert.deepEqual(fast("[…](… as lines", () => w.plainNotes(shared)), [`${"[".repeat(N - 1)}${"x(y)".repeat(N - 1)}`]);
  assert.equal(fast("[…](… in parts", () => para(shared)), shared);
  const deep = `[a](${"(x)".repeat(N)}`;
  assert.equal(fast("[a]((x)… in parts", () => para(deep)), deep);
  // Links that do close, many to a line.
  assert.deepEqual(fast("[a](x) as lines", () => w.plainNotes("[a](x(y))".repeat(N))), ["a)".repeat(N)]);
  assert.equal(fast("[a](x) in parts", () => para("[a](x(y))".repeat(N))), "a".repeat(N));

  // Seeded fuzz against the old patterns, read whole. Over brackets, parentheses, `!` and letters the rest of either
  // reading only folds spaces, so each line's words are the old pattern's, folded: every line is checked, none skipped.
  const OLD_LINE_LINK = /!?\[([^\]]*)\]\([^)]*\)/g;
  const OLD_PART_LINK = /!?\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g;
  const fold = (s) => s.replace(/\s+/g, " ").trim();
  let seed = 0x2545f491;
  const rand = (n) => {
    seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
    return seed % n;
  };
  const pick = (parts, max) => Array.from({ length: rand(max) }, () => parts[rand(parts.length)]).join("");
  const bare = ["[", "]", "(", ")", "!", "![", "](", "()", "a", "b", " ", "[a](x)", "![b](y)", "[W](x(y))", "[](", "]()"];
  let linked = 0;
  for (let i = 0; i < 3000; i++) {
    const line = `p ${pick(bare, 14)}`;
    const asLine = fold(line.replace(OLD_LINE_LINK, "$1"));
    const inPart = fold(line.replace(OLD_PART_LINK, "$1"));
    if (inPart !== fold(line)) linked++;
    assert.deepEqual(w.plainNotes(line), [asLine], JSON.stringify(line));
    assert.deepEqual(w.releaseNotes(line), [{ kind: "para", text: inPart }], JSON.stringify(line));
  }
  assert.ok(linked > 1500, `only ${linked} of 3000 lines had a link`);

  // Mixed with bold, code, tags and entities: the old link pattern, then the rest of the reading as it is now. A
  // second pass of the old pattern over what it left changes nothing, except where a link's words make a new link
  // (`[[a](x)](y)` leaves `[a](y)`); those few lines are skipped, and that shape is checked above.
  const mixed = [...bare, "**", "`", "_", " *", "<b>", "</b>", "&amp;", "\\[", "x"];
  let checked = 0;
  for (let i = 0; i < 3000; i++) {
    const line = `p ${pick(mixed, 12)}`;
    for (const [old, read] of [
      [OLD_LINE_LINK, (t) => w.plainNotes(t)],
      [OLD_PART_LINK, (t) => w.releaseNotes(t)],
    ]) {
      const once = line.replace(old, "$1");
      if (once.replace(old, "$1") !== once) continue;
      checked++;
      assert.deepEqual(read(line), read(once), JSON.stringify(line));
    }
  }
  assert.ok(checked > 5700, `only ${checked} of 6000 checked`);
});

test("a release's title as its headline: a hyphened word stays whole at a line's end, its words the same", () => {
  const said = "Model speed tiers, 229 full-color logos, multi-thread Deliverables - and v0.1.1-redpill.43";
  const drawn = w.releaseHeadline(said);
  assert.equal(drawn, "Model speed tiers, 229 full-\u2060color logos, multi-\u2060thread Deliverables - and v0.1.1-\u2060redpill.43");
  assert.equal(drawn.replaceAll("\u2060", ""), said);
  assert.equal(w.releaseHeadline("state-of-the-art"), "state-\u2060of-\u2060the-\u2060art");
  for (const same of ["", "Calmer threads", "Threads -", "- Threads"]) assert.equal(w.releaseHeadline(same), same);
});
