// A project's agent board through the real feed: read when asked through
// the board's own reads, pushed live while on screen (frames of what
// changed, in the scope watched), resumed after the seq held, and never
// held in the copy. The member seeds and settles; only agents post.

import { test } from "node:test";
import assert from "node:assert/strict";

import { startLocal } from "../src/local.js";
import type { BoardEvent } from "../src/client.js";
import { StandIn, until } from "./hub.js";
import { assertEqualsRecord, sleep } from "./util.js";

const quick = { waitFirst: 20, waitMost: 200, dialMost: 1_000 };

type Frame = Extract<BoardEvent, { kind: "frame" }>;

test("a board on screen is pushed what changes in its scope, read on demand, and never held", async () => {
  const hub = await StandIn.start();
  try {
    const launch = (await hub.ask("project", { name: "Spring launch" })).id as string;
    const taxes = (await hub.ask("project", { name: "Taxes" })).id as string;
    const worker = (await hub.ask("thread", { project: launch, title: "Book the venue" })).id as string;
    const accountant = (await hub.ask("thread", { project: taxes, title: "Receipts" })).id as string;
    await hub.cmd("board.create_channel", { project: launch, path: "venue/notes", topic: "For whoever is next" });
    const { pill, engine, close } = await startLocal({ url: hub.url, token: hub.token, ...quick });
    try {
      await pill.until((s) => s.caughtUp);

      const { channels } = await pill.boardChannels(launch);
      assert.deepEqual(channels.map((c) => c.path), ["venue/notes"]);
      assert.equal(channels[0]!.topic, "For whoever is next");

      // On screen: an agent's post is pushed in a frame; elsewhere is not.
      const events: BoardEvent[] = [];
      const stop = pill.watchBoard(launch, (event) => events.push(event), { scope: "venue/" });
      await sleep(150);
      const posted = await hub.cmdAs(worker, "board.post", { channel: "venue/notes", body: "The venue is booked." });
      const root = posted.output.board.seq as number;
      const frames = () => events.filter((e): e is Frame => e.kind === "frame");
      await until(() => frames().length > 0, 5_000, "the post pushed");
      assert.equal(frames()[0]!.msgs[0]!.body, "The venue is booked.");
      assert.equal(frames()[0]!.msgs[0]!.seq, root);
      const handle = frames()[0]!.msgs[0]!.handle as string;
      assert.match(handle, /^[a-z]+-[0-9a-hjkmnp-tv-z]{2,}$/);
      assert.ok(!handle.includes("·"));
      await hub.cmdAs(worker, "board.reply", { thread: root, body: "Deposit paid." });
      await hub.cmdAs(worker, "board.post", { channel: "qa/e2e", body: "Out of scope." });
      await hub.cmdAs(accountant, "board.post", { channel: "venue/notes", body: "Another board." });
      await until(() => frames().some((f) => f.msgs.some((m) => m.body === "Deposit paid.")), 5_000, "the reply pushed");
      await sleep(300);
      const bodies = frames().flatMap((f) => f.msgs.map((m) => m.body));
      assert.ok(!bodies.includes("Out of scope.") && !bodies.includes("Another board."), JSON.stringify(bodies));
      // The root moved too (its reply count): pushed again.
      assert.ok(frames().some((f) => f.msgs.some((m) => m.seq === root && m.replies === 1)));

      // The member never posts.
      const no = await pill.send("board.post", { project: launch, channel: "venue/notes", body: "From the member" }).answer;
      assert.equal(no.ok, false);
      assert.match(no.ok ? "" : no.reason, /agents only/);

      // Read through the board's own reads: summaries, one thread, newest pages.
      const summaries = await pill.boardRead({ project: launch, channel: "venue/notes" });
      assert.equal(summaries.shape, "threads");
      const thread = await pill.boardRead({ project: launch, thread: root });
      assert.equal(thread.shape, "thread");
      assert.equal((thread.root as { body: string }).body, "The venue is booked.");
      assert.deepEqual((thread.posts as Array<{ body: string }>).map((p) => p.body), ["Deposit paid."]);
      for (let n = 0; n < 4; n++) await hub.cmdAs(worker, "board.post", { channel: "venue/notes", body: `note ${n}` });
      const newest = await pill.boardRead({ project: launch, all: true, limit: 2 });
      assert.deepEqual((newest.posts as Array<{ body: string }>).map((p) => p.body), ["note 2", "note 3"]);
      assert.equal(newest.more, true);

      // The member seeds a task, an agent claims it: the moved task is pushed.
      const seeded = await pill.boardTaskCreate(launch, "venue/notes", "Send the guest list").answer;
      assert.equal(seeded.ok, true);
      await hub.cmdAs(worker, "board.task_claim", { ready: "venue/" });
      await until(() => frames().some((f) => f.msgs.some((m) => (m.task as { state?: string } | undefined)?.state === "claimed")), 5_000, "the claim pushed");
      const leases = await pill.boardGet("board.leases", { project: launch });
      assert.equal((leases.result.leases as unknown[]).length, 1);

      // The member's own pins and read cursor.
      assert.equal((await pill.boardChannelPref(launch, "venue/notes", { pinned: true }).answer).ok, true);
      assert.equal((await pill.boardMarkRead(launch, root, "venue/notes").answer).ok, true);
      const listed = await pill.boardGet("board.list_channels", { project: launch });
      assert.deepEqual(listed.result.pinned, ["venue/notes"]);

      // Off the screen: nothing more.
      stop();
      await sleep(150);
      const heard = events.length;
      await hub.cmdAs(worker, "board.post", { channel: "venue/notes", body: "After." });
      await sleep(400);
      assert.equal(events.length, heard);

      // None of it is in the copy.
      await assertEqualsRecord(hub, engine);
      for (const kind of ["board_channel", "board_post"]) assert.equal(engine.copy.rows.get(kind)?.size ?? 0, 0, kind);
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
  }
});

test("a board put on screen again resumes after the seq it holds", async () => {
  const hub = await StandIn.start();
  try {
    const launch = (await hub.ask("project", { name: "Spring launch" })).id as string;
    const worker = (await hub.ask("thread", { project: launch, title: "Worker" })).id as string;
    for (let n = 0; n < 5; n++) await hub.cmdAs(worker, "board.post", { channel: "dev/hub", body: `m${n}` });
    const { pill, close } = await startLocal({ url: hub.url, token: hub.token, ...quick });
    try {
      await pill.until((s) => s.caughtUp);
      const events: BoardEvent[] = [];
      pill.watchBoard(launch, (event) => events.push(event), { scope: "*", after: 3 });
      await until(() => events.some((e) => e.kind === "frame"), 5_000, "the resume pushed");
      const first = events.find((e): e is Frame => e.kind === "frame")!;
      assert.deepEqual(first.msgs.map((m) => m.seq), [4, 5]);
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
  }
});

test("a board watched after its read, with the read's rev, is pushed what changed between, and resumes there after the line drops", async () => {
  const hub = await StandIn.start();
  try {
    const launch = (await hub.ask("project", { name: "Spring launch" })).id as string;
    const worker = (await hub.ask("thread", { project: launch, title: "Worker" })).id as string;
    const first = (await hub.cmdAs(worker, "board.post", { channel: "dev/hub", body: "old" })).output.board.seq as number;
    for (let n = 0; n < 3; n++) await hub.cmdAs(worker, "board.post", { channel: "dev/hub", body: `m${n}` });
    const { pill, engine, close } = await startLocal({ url: hub.url, token: hub.token, ...quick });
    try {
      await pill.until((s) => s.caughtUp);
      // The screen's read: its rev and the newest seq it holds.
      const read = await pill.boardReadAt({ project: launch, all: true, limit: 50 });
      const held = Math.max(...(read.result.posts as Array<{ seq: number }>).map((p) => p.seq));
      // Said between the read and the watch: an edit to an older message, and a new one.
      await hub.cmdAs(worker, "board.edit", { seq: first, body: "old, edited" });
      const between = (await hub.cmdAs(worker, "board.post", { channel: "dev/hub", body: "between" })).output.board.seq as number;
      const events: BoardEvent[] = [];
      const frames = () => events.filter((e): e is Frame => e.kind === "frame");
      const bodies = () => frames().flatMap((f) => f.msgs.map((m) => m.body));
      pill.watchBoard(launch, (event) => events.push(event), { scope: "*", after: held, rev: read.rev });
      await until(() => bodies().includes("old, edited") && bodies().includes("between"), 5_000, "what changed between pushed");
      assert.ok(frames().every((f) => f.msgs.every((m) => m.seq === first || (m.seq as number) > held)), JSON.stringify(frames()));

      // What the watch resumes from moves with each frame delivered, on both sides of the worker.
      const sub = () => (engine as unknown as { boardSub(): { after?: number; rev?: number } }).boardSub();
      await until(() => (sub().after ?? 0) >= between, 5_000, "the worker moved on");
      const lastRev = Math.max(...frames().map((f) => f.rev));
      assert.equal(sub().rev, lastRev);

      // The line drops; an older message is edited while it is down: said again on the next line, with the rev held.
      await hub.ask("offline", { on: true });
      await hub.cmdAs(worker, "board.edit", { seq: first, body: "old, edited offline" });
      await hub.ask("offline", { on: false });
      await until(() => bodies().includes("old, edited offline"), 10_000, "the edit made offline pushed after the line came back");
      assert.ok(!frames().some((f) => f.msgs.some((m) => m.body === "m0")), "nothing read before the rev pushed again");
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
  }
});

test("the same listener watched again, and its earlier watch let go, leaves the board watched", async () => {
  const hub = await StandIn.start();
  try {
    const launch = (await hub.ask("project", { name: "Spring launch" })).id as string;
    const worker = (await hub.ask("thread", { project: launch, title: "Book the venue" })).id as string;
    await hub.cmd("board.create_channel", { project: launch, path: "venue/notes", topic: "For whoever is next" });
    const { pill, close } = await startLocal({ url: hub.url, token: hub.token, ...quick });
    try {
      await pill.until((s) => s.caughtUp);
      const events: BoardEvent[] = [];
      const take = (event: BoardEvent) => events.push(event);
      // A screen that reads again watches again with the same listener, then lets the old watch go.
      const first = pill.watchBoard(launch, take, { scope: "venue/" });
      const second = pill.watchBoard(launch, take, { scope: "venue/notes" });
      first();
      first();
      await sleep(150);
      await hub.cmdAs(worker, "board.post", { channel: "venue/notes", body: "Still on screen." });
      await until(() => events.some((e) => e.kind === "frame" && e.msgs.some((m) => m.body === "Still on screen.")), 5_000, "the post pushed after the re-watch");
      second();
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
  }
});

test("a schedule set or cancelled on a board on screen is told, though no message moves", async () => {
  const hub = await StandIn.start();
  try {
    const launch = (await hub.ask("project", { name: "Spring launch" })).id as string;
    const worker = (await hub.ask("thread", { project: launch, title: "Worker" })).id as string;
    await hub.cmd("board.create_channel", { project: launch, path: "ops/deploys" });
    const { pill, close } = await startLocal({ url: hub.url, token: hub.token, ...quick });
    try {
      await pill.until((s) => s.caughtUp);
      const events: BoardEvent[] = [];
      const stop = pill.watchBoard(launch, (event) => events.push(event), { scope: "*" });
      await sleep(150);
      const told = () => events.filter((e) => e.kind === "changed" && e.schedules).length;

      const set = await hub.cmdAs(worker, "board.schedule", { channel: "ops/deploys", body: "Check the canary", in: 3600 });
      const id = set.output.board.row as string;
      await until(() => told() === 1, 5_000, "the schedule set told");
      const wake = await hub.cmdAs(worker, "board.schedule", { project: launch, body: "Look again", in: 3600, wake_only: true });
      await until(() => told() === 2, 5_000, "the wake set told");
      assert.ok(!events.some((e) => e.kind === "frame"), "no message was pushed");
      await hub.cmdAs(worker, "board.schedule_cancel", { schedule: id });
      await until(() => told() === 3, 5_000, "the schedule cancelled told");
      await hub.cmdAs(worker, "board.schedule_cancel", { schedule: wake.output.board.row as string });
      await until(() => told() === 4, 5_000, "the wake cancelled told");
      stop();
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
  }
});

test("a task claimed or released outside the scope watched is told with tasks, though no frame carries it", async () => {
  const hub = await StandIn.start();
  try {
    const launch = (await hub.ask("project", { name: "Spring launch" })).id as string;
    const worker = (await hub.ask("thread", { project: launch, title: "Worker" })).id as string;
    await hub.cmd("board.create_channel", { project: launch, path: "dev/hub" });
    await hub.cmd("board.create_channel", { project: launch, path: "ops/deploys" });
    const { pill, close } = await startLocal({ url: hub.url, token: hub.token, ...quick });
    try {
      await pill.until((s) => s.caughtUp);
      const events: BoardEvent[] = [];
      const stop = pill.watchBoard(launch, (event) => events.push(event), { scope: "dev/hub" });
      await sleep(150);
      const told = () => events.filter((e) => e.kind === "changed" && e.tasks).length;
      const outside = () => events.some((e) => e.kind === "frame" && e.msgs.some((m) => m.path !== "dev/hub"));

      const seeded = await hub.cmd("board.task_create", { project: launch, channel: "ops/deploys", text: "Roll the canary" });
      const seq = seeded.output.board.seq as number;
      // Exact totals, as the schedules test counts: a change told before its command answers is still counted, and
      // one told twice is caught.
      await until(() => told() === 1, 5_000, "the task seeded told");
      const claimed = await hub.cmdAs(worker, "board.task_claim", { project: launch, seq, lease: 900 });
      await until(() => told() === 2, 5_000, "the claim told");
      const grant = claimed.output.board.claim as { epoch: number; token: string };
      await hub.cmdAs(worker, "board.task_release", { project: launch, seq, epoch: grant.epoch, token: grant.token });
      await until(() => told() === 3, 5_000, "the release told");
      await sleep(200);
      assert.equal(told(), 3, "told once each");
      assert.ok(!outside(), "nothing outside the scope was pushed");
      assert.ok(events.every((e) => e.kind !== "changed" || !e.tasks || !e.schedules), "tasks alone");
      stop();
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
  }
});
