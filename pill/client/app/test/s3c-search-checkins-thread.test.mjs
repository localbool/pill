// Wave S3c (#25955 §2.1, §2.4): on a hub that narrows pages of threads (`threads_page_filters`), ⌘K asks the hub for
// the titles holding the words (every bucket of the place chosen, never a hidden check-in) once they rest, offers Load
// more on Discussions or Threads alone, and never says "Nothing found" while that search is out; an outcome's check-ins
// are read from the hub's hidden check-ins with a quiet Load more; and a thread that opened a discussion reads the
// threads it started (`originThread`) so a settled or cross-project discussion's line is paired. The pure rules are run;
// the screens are read from their sources.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SYNC_FRAMES, load } from "./ts.mjs";
import { asEnglish } from "./i18n-english.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (path) => asEnglish(readFileSync(resolve(SRC, path), "utf8"));

const order = await load("search/order", { "@pill/sync": 'import { THREADS_PAGE_QUERY_MAX } from "../../../sync/src/frames";' });
const hive = await load("thread/hive-activity");
const blocks = await load("thread/blocks", SYNC_FRAMES);

test("a title search on the hub: trimmed, cut to 500, every bucket, never a hidden check-in, in the place chosen", () => {
  assert.equal(order.TITLE_WAIT_MS, 150);
  assert.equal(order.titlePageQuery("   ", { kind: "all" }), null, "no words: nothing asked");
  assert.deepEqual(order.titlePageQuery("  Launch plan ", { kind: "all" }), { query: "Launch plan", bucket: "all", hiddenHub: false });
  assert.deepEqual(order.titlePageQuery("plan", { kind: "home" }), { query: "plan", homeOnly: true, bucket: "all", hiddenHub: false });
  assert.deepEqual(order.titlePageQuery("plan", { kind: "project", id: "prj_a" }), { query: "plan", project: "prj_a", bucket: "all", hiddenHub: false });
  assert.equal(order.titlePageQuery("x".repeat(900), { kind: "all" }).query.length, 500, "never past what the hub reads");
});

test("a query is cut by characters as the hub counts them (code points): never a lone half of an emoji (#26706 P2-1, M8)", () => {
  const long = "a".repeat(499) + "😀" + "b";
  const cut = order.cutQuery(long);
  assert.equal(Array.from(cut).length, 500);
  assert.ok(cut.endsWith("😀"), "the emoji whole, as the 500th character");
  assert.doesNotMatch(cut, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/, "no lone surrogate");
  const q = order.titlePageQuery("a".repeat(499) + "😀😀", { kind: "all" }).query;
  assert.equal(Array.from(q).length, 500);
  assert.ok(!q.endsWith("\uD83D"), "never cut mid-pair");
  // Both of Search's asks go through it: titles and what was said.
  const s = source("search/Search.tsx");
  assert.match(s, /searchThreads\(\{ query: cutQuery\(a\.q\),/);
  assert.doesNotMatch(s, /\.slice\(0, 500\)/);
  assert.match(source("search/order.ts"), /import \{ THREADS_PAGE_QUERY_MAX \} from "@pill\/sync";/);
});

test("Search reads titles on the hub once the words rest, and the newest settled threads only of a hub from before it", () => {
  const s = source("search/Search.tsx");
  assert.match(s, /const narrows = createMemo\(\(\) => workingSetActive\(\) && status\(\)\?\.threadsPageFilters === true\);/);
  // The eager pages of S3b: the settled one alone, and only on a hub that does not narrow pages; never the listed one.
  assert.match(s, /usePage\("threads", \(\) => \(open\(\) && workingSetActive\(\) && !narrows\(\) \? \{ bucket: "settled" as const \} : null\)\);/);
  assert.doesNotMatch(s, /bucket: "listed" as const/);
  // Debounced on a memo (an effect never compares, hazards §1): cleared at once with no words, cancelled on a change.
  assert.match(s, /const titleWords = createMemo\(\(\) => \(open\(\) && narrows\(\) \? hubTitleWords\(query\(\), kind\(\)\) : ""\)\);/);
  assert.match(s, /createEffect\(titleWords, \(w\) => \{\s*\/\/[^\n]*\n\s*if \(!w\) return void setTitleAsked\(""\);\s*const t = setTimeout\(\(\) => setTitleAsked\(w\), TITLE_WAIT_MS\);\s*return \(\) => clearTimeout\(t\);/);
  assert.match(s, /usePage\("threads", \(\) => \(titleAsked\(\) && titleWords\(\) \? titlePageQuery\(titleAsked\(\), choice\(\), searchKind\(\)\) : null\), \{ held: titledHeld \}\)/);
  assert.match(s, /hits: \[\.\.\.titled, \.\.\.more\], text: t\.state, titled: titled\.length/, "the device's own title hits are what a page counts past");
});

test("Load more on Discussions or Threads alone reads the next title page; no premature Nothing found", () => {
  const s = asEnglish(source("search/Search.tsx"));
  assert.match(s, /const titleMore = \(cat: SearchCategory\) => \(cat === "discussions" \|\| cat === "threads"\) && titlePage\.hasMore\(\);/);
  assert.match(s, /const readsHub = \(g: \{ cat: SearchCategory; hits: unknown\[\] \}\) => kind\(\) !== "all" && g\.hits\.length <= limit\(\) && hubMore\(g\.cat\);/);
  assert.match(s, /const readHub = \(cat: SearchCategory\) => \(cat === "tasks" \? tasksPage\.more\(\) : titlePage\.more\(\)\);/);
  assert.match(s, /readsHub\(g\) \? readHub\(g\.cat\) : kind\(\) === "all" \? setKind\(g\.cat\) : setMore\(\(n\) => n \+ 1\)/);
  assert.match(s, /<Show when=\{g\(\)\.hits\.length > limit\(\) \|\| hubMore\(g\(\)\.cat\)\}>/);
  assert.match(s, /label=\{readsHub\(g\(\)\) \? "Load more" : alone\(\) \? "Show more" : `Show all \$\{name\(\)\}`\}/, "words, never a sentence");
  // Out while the words wait to rest, or the page is read (a line not ready yet asks nothing, and waits nothing).
  assert.match(s, /if \(titleAsked\(\) !== w\) return true;/);
  assert.match(s, /return st\.loading \|\| \(!st\.started && lineReady\(\)\);/);
  assert.match(s, /!shownCats\(\)\.length && !titleSearching\(\);/);
});

test("an outcome's check-ins: the hub's hidden check-ins (all agents' threads on an older hub), and a quiet Load more", () => {
  assert.deepEqual(hive.hiveActivityPageQuery("prj_a", true), { project: "prj_a", bucket: "agent", hiddenHub: true });
  assert.deepEqual(hive.hiveActivityPageQuery("prj_a", false), { project: "prj_a", bucket: "agent" });
  assert.equal(hive.hiveActivitySpec("prj_a").limit, hive.HIVE_ACTIVITY_LIMIT, "60 until pages are read");
  assert.equal(hive.hiveActivitySpec("prj_a", 140).limit, 140);
  const ci = source("outcome/CheckIns.tsx");
  assert.match(ci, /return p \? hiveActivityPageQuery\(p, filters\(\), scoped\(\)\) : null;/);
  assert.match(ci, /scoped\(\) \? HIVE_ACTIVITY_LIMIT : Math\.max\(HIVE_ACTIVITY_LIMIT, page\.active\(\) \? RELINK_PAGES \* PAGE_LIMIT : 0, page\.state\(\)\.loaded\)/, "room for the pages read on their own from the start and across a relink; past them it grows with what was read (#29150)");
  assert.match(ci, /import \{ PAGE_LIMIT, RELINK_PAGES, loadMoreLabel \} from "\.\.\/paging";/);
  assert.match(ci, /return p \? hiveActivitySpec\(p, most\(\)\) : null;/);
  assert.match(ci, /<Show when=\{cut\(\)\.hidden === 0 && page\.hasMore\(\)\}>\s*<button type="button" class="pgm" aria-label=\{moreName\(\)\} aria-busy=\{page\.state\(\)\.loading \? "true" : undefined\} onClick=\{\(\) => page\.more\(\)\}>/);
  // Words alone while the hub's count is the project's ("Other", an older hub); this outcome's own count once scoped (S3c-FU2).
  assert.match(ci, /const moreLabel = \(\) => \(page\.state\(\)\.loading \? "Loading" : scoped\(\) \? loadMoreLabel\(page\.state\(\), props\.held \?\? 0\) : "Load more"\);/);
  // `.pgm` takes 44px to a finger.
  assert.match(source("shell/sync.css"), /@media \(pointer:coarse\)\{\.pgm\{height:44px\}\}/);
});

test("a thread that opened a discussion reads the threads it started from the hub, and pairs lines once they are held", () => {
  const action = (text, state = "done") => ({ kind: "action", text, state, key: text, at: 1, end: 2 });
  const ag = (...items) => ({ kind: "ag", live: false, blocks: [{ kind: "work", items }] });
  assert.equal(blocks.hasDiscussionAction([ag(action("Ran a command"))]), false);
  assert.equal(blocks.hasDiscussionAction([ag(action("Opened a discussion with Hive"))]), true);
  assert.equal(blocks.hasDiscussionAction([ag(action("Started a discussion", "failed"))]), false, "a failed one opened nothing");
  assert.equal(blocks.hasDiscussionAction([{ kind: "me", text: "Opened a discussion" }]), false);
  const t = source("thread/Thread.tsx");
  assert.match(t, /const opensDiscussions = createMemo\(\(\) => workingSetActive\(\) && status\(\)\?\.threadsPageFilters === true && hasDiscussionAction\(readTurns\(\)\)\);/);
  assert.match(t, /usePage\("threads", \(\) => \(opensDiscussions\(\) && hubTid\(\) \? \{ bucket: "all" as const, originThread: props\.id \} : null\), \{ pages: 4 \}\)/);
  assert.match(t, /s\.started && !s\.loading && !s\.stale && s\.error === null && !s\.hasMore && openedRows\(\)\.length >= s\.loaded/);
  assert.match(t, /withDiscussions\(withBackground\(readTurns\(\), jobs\(\)\), started\(\), \{ whole: !workingSetActive\(\) \|\| originComplete\(\) \}\)/);
});

test("no title page for one character, nor while Tasks or Outcomes alone show (S3c-FU M9, #26706)", () => {
  assert.equal(order.TITLE_QUERY_LEAST, 2);
  assert.equal(order.hubTitleWords("a", "all"), "", "one letter is in nearly every title");
  assert.equal(order.hubTitleWords("  a  ", "threads"), "", "trimmed before counting");
  assert.equal(order.hubTitleWords("😀", "all"), "", "one emoji is one character (code points, as the hub counts)");
  assert.equal(order.hubTitleWords(" ab ", "all"), "ab");
  assert.equal(order.hubTitleWords("ab", "discussions"), "ab");
  assert.equal(order.hubTitleWords("ab", "threads"), "ab");
  assert.equal(order.hubTitleWords("launch plan", "tasks"), "", "Tasks alone list no thread");
  assert.equal(order.hubTitleWords("launch plan", "outcomes"), "", "Outcomes alone list no thread");
  // With no words for the hub, nothing waits on it: "Nothing found" is said from the device's own hits.
  const s = source("search/Search.tsx");
  assert.match(s, /if \(!w\) return false;\s*if \(titleAsked\(\) !== w\) return true;/);
});

test("an outcome's check-ins: the project's newest pages read on their own, no fold with none, Load more named (S3c-FU M4, #29098 P2-1, m3)", () => {
  const ci = source("outcome/CheckIns.tsx");
  // Up to RELINK_PAGES pages of the project's hidden check-ins, read as the page opens: one older than the first page
  // still shows, and no empty fold is drawn to hold a Load more.
  // On a hub that scopes pages (S3c-FU2), this outcome's first page alone; "Other" and older hubs keep the project's.
  assert.match(ci, /return p \? hiveActivityPageQuery\(p, filters\(\), scoped\(\)\) : null;\s*\},\s*\{[^}]*get pages\(\) \{\s*return untrack\(scoped\) \? 1 : RELINK_PAGES;\s*\},(\s*\/\/[^\n]*)?\s*held: \(\) => \(scoped\(\) \? \(held\?\.\(\) \?\? 0\) : 0\),\s*\},\s*\);/);
  assert.equal((ci.match(/usePage\(/g) ?? []).length, 1, "one page read, shared by the fold and its rows");
  // Task 5's fold, as audited in Wave S3c: absent with no rows, its count always the rows held.
  assert.match(ci, /<Show when=\{props\.rows\.length > 0\}>\s*<Fold class="tkci" summary=\{checkInsSummary\(props\.rows\.length, runningCount\(props\.rows\)\)\}/);
  assert.doesNotMatch(ci, /CHECK_INS|const shown = /, "no empty-fold state");
  assert.match(ci, /class="pgm" aria-label=\{moreName\(\)\}/, "a screen reader hears what it loads");
  assert.match(ci, /return !page\.state\(\)\.loading && !scoped\(\) \? "Load more check-ins" : `\$\{label\}, check-ins`;/);
});

test("a removed contact's older conversations are still read; a malformed id asks nothing (S3c-FU N2, #26706 M3)", async () => {
  const { isContactId } = await load("chat/chat", { "../ui": 'const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));' });
  assert.equal(isContactId("ctc_01M97EWDP5QCEZDEZM20FGYDE0"), true);
  assert.equal(isContactId("ctc_71M97EWDP5QCEZDEZM20FGYDE0"), true, "the first at most 7");
  assert.equal(isContactId("ctc_81M97EWDP5QCEZDEZM20FGYDE0"), false, "past 128 bits: a leading 8..Z overflows a ULID (the hub refuses it too), so it is never sent");
  assert.equal(isContactId("ctc_01M97EWDP5QCEZDEZM20FGYDEU"), false, "U is no Crockford letter");
  assert.equal(isContactId("ctc_01M97EWDP5QCEZDEZM20FGYDE"), false, "too short");
  assert.equal(isContactId("thr_01M97EWDP5QCEZDEZM20FGYDE0"), false, "another kind's id");
  assert.equal(isContactId("x"), false);
  assert.equal(isContactId(""), false);
  const chat = source("chat/ChannelChat.tsx");
  // `contact()` is null for a removed contact (listed as Removed): the page waits only while the row is unread.
  assert.match(chat, /\(\) => \(filtered\(\) && contact\(\) !== undefined && isContactId\(props\.contact\) \? \{ homeOnly: true, bucket: "listed" as const, contact: props\.contact, \.\.\.\(owner\(\) \? \{\} : \{ channel: props\.channel \}\) \} : null\)/);
  assert.doesNotMatch(chat, /filtered\(\) && contact\(\) \?/, "never gated on the row being there");
});
