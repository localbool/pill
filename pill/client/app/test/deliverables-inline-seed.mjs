// Threads whose files were made between their turns, for the browser runs that look at where a thread's deliverable
// cards stand (deliverables-inline-e2e.test.mjs, deliverables-inline-shots.mjs; waves/active #18911). The demo's
// stand-in node answers each message with a turn; the files are registered as the thread between those turns, through
// the hub's own program, so each file's time falls after one turn and before the next.

import { createHash } from "node:crypto";
import { cmd, hubRead, registerKept, rows, uploadKept } from "./deliverables-seed.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (b) => createHash("sha256").update(b).digest("hex");
/** Wider than the placement's own slack on either side of a turn (deliverablePlacement.ts: 1s before, 2s after). */
const APART_MS = 2_600;

/** What has the stand-in node answer in a short turn (demo/seed.mjs `TIMES_ASK`): two lines of words, a thought, a call. */
export const SHORT_ASK = "show me the times";

/** What asks the stand-in node for a long run of work (demo/seed.mjs `LONG_RUN_ASK`); `tall` ends it in a tall reply. */
export const TALL_ASK = "show me a long run of work: 120 actions, tall";

async function eventually(f, what, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() > end) throw new Error(`not in time: ${what}`);
    await sleep(250);
  }
}

const threadRow = (hub, id) => rows(hub, "thread").find((t) => t.id === id);

/** A new thread of the first project, by title. */
export async function newThread(hub, project, title) {
  cmd(hub, "thread.create", { ...(project ? { project } : { project: null }), title, harness: "claude-code" });
  return eventually(() => rows(hub, "thread").find((t) => t.title === title)?.id, `${title} made`, 15_000);
}

/** Sends `text` as the member and waits for the turn that answers it to end, every piece of it kept. */
export async function told(hub, thread, text, pieces = 4, ms = 120_000) {
  const before = Number(threadRow(hub, thread)?.last_seq ?? 0);
  cmd(hub, "thread.send", { thread, text });
  await eventually(
    () => {
      const t = threadRow(hub, thread);
      return t && Number(t.last_seq ?? 0) >= before + pieces && !t.turn && t.state !== "running" && t.state !== "queued";
    },
    `the turn after "${text.slice(0, 40)}"`,
    ms,
  );
}

/** A Markdown file of `lines`. */
const md = (title, lines) => Buffer.from(`# ${title}\n\n${lines.map((l) => `- ${l}`).join("\n")}\n`, "utf8");

/** A file's next revision, committed as the thread on its head. */
export function revise(hub, thread, deliverable, bytes, summary) {
  const head = hubRead(hub, "deliverables.get", { deliverable })?.head?.id;
  const att = uploadKept(hub, "next.md", "text/markdown", bytes);
  cmd(hub, "deliverable.commit_revision", { deliverable, content_ref: { kind: "attachment", attachment: att }, sha256: sha(bytes), byte_size: bytes.length, summary, change_set_summary: { headline: summary, changed_count: 1 }, ...(head ? { expect_head: head } : {}) }, thread);
}

/**
 * Four turns: the first makes "Launch note.md"; the second ends, then "Budget plan.md" and "Venue shortlist.md" are made;
 * the third ends, then both are revised; the fourth changes no file. Its cards: the note's in turn 1, the two earlier
 * revisions as two one-line rows in turn 2 and their live cards in turn 3, nothing in turn 4 and nothing after it. Turns
 * 3 and 4 are short (`SHORT_ASK`), so the folded rows, the live cards and the last turn stand close enough to be seen.
 */
export async function seedInline(hub, project) {
  const thread = await newThread(hub, project, `Launch prep ${Date.now().toString(36)}`);
  await told(hub, thread, "Draft the launch note for Friday.");
  await sleep(APART_MS);
  const note = registerKept(hub, { project, thread, name: "Launch note.md", mime: "text/markdown", bytes: md("Launch note", ["Ships Friday at 10:00", "Three new screens, one fix", "Support has the FAQ"]) });
  await sleep(APART_MS);
  await told(hub, thread, "Now the budget for the launch week.");
  await sleep(APART_MS);
  const budget = registerKept(hub, { project, thread, name: "Budget plan.md", mime: "text/markdown", bytes: md("Budget plan", ["Ads: 4,000", "Events: 2,500", "Swag: 900"]) });
  await sleep(400);
  const venue = registerKept(hub, { project, thread, name: "Venue shortlist.md", mime: "text/markdown", bytes: md("Venue shortlist", ["Harbor Hall, 120 seats", "The Annex, 80 seats", "Roof Terrace, 60 seats"]) });
  await sleep(APART_MS);
  await told(hub, thread, SHORT_ASK);
  await sleep(APART_MS);
  revise(hub, thread, budget, md("Budget plan", ["Ads: 4,500", "Events: 2,500", "Swag: 400"]), "Moved 500 from swag to ads");
  await sleep(400);
  revise(hub, thread, venue, md("Venue shortlist", ["Harbor Hall, 120 seats", "Roof Terrace, 60 seats"]), "Dropped The Annex");
  await sleep(APART_MS);
  await told(hub, thread, SHORT_ASK);
  return { project, thread, note, budget, venue };
}

/**
 * A file made after the thread's first turn, then two tall turns of 120 actions each: more pieces than the thread's
 * first window, and taller than the pane, so the first turn (and the file's) is above Show earlier when it opens.
 */
export async function seedPaged(hub, project) {
  const thread = await newThread(hub, project, `Old plan ${Date.now().toString(36)}`);
  await told(hub, thread, "Write up the old rollout plan.");
  await sleep(APART_MS);
  const old = registerKept(hub, { project, thread, name: "Rollout plan.md", mime: "text/markdown", bytes: md("Rollout plan", ["Canary 5%", "Half on Tuesday", "All on Thursday"]) });
  await sleep(APART_MS);
  await told(hub, thread, TALL_ASK, 120, 240_000);
  await told(hub, thread, TALL_ASK, 120, 240_000);
  return { project, thread, old };
}

/** Another thread's message queued to the thread: drawn inline as a quiet agent row (pending.ts `inlineKind`). */
export const PEER_TEXT = "The docs sweep found two stale pages under ops/.\n\nI left both flagged; the runbook one needs your eyes before the release notes go out.";

/** A hub template the thread sent itself: drawn inline as the hub's line (pending.ts `inlineKind`, systemMessage.ts). */
export const SELF_TEXT = "Your scheduled follow-up in #waves/active fired (#769): check the build";

/**
 * A thread tail holding both a turn's deliverable cards and queued inline rows (`inlineCurrent()`, Review 2d of
 * waves/active #16089): one short turn, then "Press kit.md" and "Run of show.md" made after it (their cards in that last
 * turn). Then every place that runs threads is switched off, so what comes next waits for a slot with no turn streaming,
 * and two messages are queued to it: another thread's (an agent row) and a hub template it sent itself (the hub's line).
 * Both are drawn in the flow under the cards, above the wait line, each marked `data-q-wait`; none in the foot.
 */
export async function seedQueuedTail(hub, project) {
  const thread = await newThread(hub, project, `Launch wrap ${Date.now().toString(36)}`);
  const peer = await newThread(hub, project, `Docs sweep ${Date.now().toString(36)}`);
  await told(hub, thread, SHORT_ASK);
  await sleep(APART_MS);
  const kit = registerKept(hub, { project, thread, name: "Press kit.md", mime: "text/markdown", bytes: md("Press kit", ["Logo pack and screenshots", "Two quotes, approved", "Embargo until Friday 10:00"]) });
  await sleep(400);
  const show = registerKept(hub, { project, thread, name: "Run of show.md", mime: "text/markdown", bytes: md("Run of show", ["09:30 doors", "10:00 keynote", "10:40 demos"]) });
  await sleep(APART_MS);
  // No room anywhere: what is sent now waits for a slot (hub.rs `try_start`: a place that is off takes no thread).
  const off = rows(hub, "place").filter((p) => p.state !== "off" && p.kind !== "hub");
  for (const p of off) cmd(hub, "place.update", { place: p.id, state: "off" });
  cmd(hub, "thread.send", { thread, text: PEER_TEXT }, peer);
  cmd(hub, "thread.send", { thread, text: SELF_TEXT }, thread);
  await eventually(
    () => {
      const t = threadRow(hub, thread);
      return t?.state === "queued" && (t.queued ?? []).length >= 2;
    },
    "the thread queued with both messages",
    20_000,
  );
  return { project, thread, peer, kit, show, placesOff: off.map((p) => p.id) };
}
