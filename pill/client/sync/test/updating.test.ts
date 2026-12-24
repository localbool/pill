// A hub that swaps its binary: it says `bye` with why `updating`, goes, and
// is back in a moment as a newer version. The session says so
// (`status.updating`, with the version named), dials again in quick steps
// whatever its longest wait, asks `/healthz` meanwhile and dials the moment
// it is healthy, and the next welcome ends it, with the new app offered.
// A line that drops without that bye is a plain drop, as before. A hub not
// back in time is given up on and dialled as any hub not reached, the wait
// growing again; one whose /healthz says its schema migration moves on is
// waited for.

import { test } from "node:test";
import assert from "node:assert/strict";

import { VERSION } from "../src/frames.js";
import { healthzOf, updatingTo } from "../src/engine.js";
import { startLocal } from "../src/local.js";
import { until } from "./hub.js";
import { sleep } from "./util.js";

/** The hub as a socket: it welcomes while `up`, says what it is told, and refuses dials while it is away. */
function fakeHub() {
  const hub = {
    up: true,
    appVersion: "0.2.0",
    dials: [] as number[],
    open: null as null | { bye(why: string, reason: string, to?: string): void; drop(): void },
  };
  const frame = (body: object) => {
    const json = new TextEncoder().encode(JSON.stringify(body));
    const out = new Uint8Array(json.length + 2);
    out[0] = VERSION;
    out.set(json, 2);
    return out.buffer;
  };
  class Socket {
    binaryType = "arraybuffer";
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: ArrayBuffer }) => void) | null = null;
    onclose: ((event: { code: number; reason: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(public url: string) {
      hub.dials.push(Date.now());
      setTimeout(() => {
        if (!hub.up) return this.close(1006, "refused");
        this.readyState = 1;
        hub.open = {
          bye: (why, reason, to) => {
            this.onmessage?.({ data: frame({ t: "bye", why, reason, ...(to ? { to } : {}) }) });
            setTimeout(() => this.close(1001, "going away"), 5);
          },
          drop: () => this.close(1006, "dropped"),
        };
        this.onopen?.();
      }, 0);
    }
    send(data: Uint8Array) {
      const said = JSON.parse(new TextDecoder().decode(data.subarray(2))) as { t: string };
      if (said.t !== "hello") return;
      const welcome = frame({ t: "welcome", member: "m", rev: 0, batch_ms: 10, screenful: 10, warm_most: 1, version: VERSION, app_version: hub.appVersion });
      setTimeout(() => this.onmessage?.({ data: welcome }), 0);
    }
    close(code = 1000, reason = "") {
      if (this.readyState === 3) return;
      this.readyState = 3;
      setTimeout(() => this.onclose?.({ code, reason }), 0);
    }
  }
  return { hub, socket: Socket as unknown as typeof WebSocket };
}

test("the version a bye names, and the address of /healthz", () => {
  assert.equal(updatingTo("the hub is updating to 0.3.0"), "0.3.0");
  assert.equal(updatingTo("the hub is updating to v1.12.0-rc.2"), "1.12.0-rc.2");
  assert.equal(updatingTo("updating"), "");
  assert.equal(healthzOf("ws://127.0.0.1:8790/feed"), "http://127.0.0.1:8790/healthz");
  assert.equal(healthzOf("wss://hub.tail/feed?x=1"), "https://hub.tail/healthz");
});

test("a hub that says it updates: said to the screen, dialled in quick steps, back on /healthz, ended by the welcome", async () => {
  const { hub, socket } = fakeHub();
  const asked: string[] = [];
  const healthz = async (url: string) => (asked.push(url), hub.up);
  // The longest wait is long: only the update's quick steps bring it back in time.
  const { pill, engine, close } = await startLocal({ url: "ws://127.0.0.1:9/feed", token: "t", socket, waitFirst: 20, waitMost: 60_000, dialMost: 1_000, waitUpdating: 200, probeEvery: 30, healthz });
  try {
    await until(() => engine.welcomes >= 1 && pill.status.line === "open", 10_000, "the first welcome");
    assert.equal(pill.status.updating, null);

    hub.up = false;
    hub.appVersion = "0.3.0";
    hub.open!.bye("updating", "the hub is updating to 0.3.0");
    await until(() => pill.status.updating?.to === "0.3.0" && pill.status.line !== "open", 5_000, "the update said");
    // Away a while: every dial within the quick step of the one before.
    const from = hub.dials.length;
    await sleep(1_500);
    const gaps = hub.dials.slice(from).map((at, i, all) => (i ? at - all[i - 1]! : 0)).slice(1);
    assert.ok(hub.dials.length - from >= 4, `only ${hub.dials.length - from} dials while away`);
    assert.ok(Math.max(...gaps) < 450, `a wait of ${Math.max(...gaps)} ms between dials while it updates`);
    assert.ok(asked.length > 0 && asked.every((u) => u === "http://127.0.0.1:9/healthz"), JSON.stringify(asked.slice(0, 3)));
    assert.equal((pill.status.updating as { to: string } | null)?.to, "0.3.0", "the update ended while the hub was away");

    // Healthy: dialled at once, welcomed, the update over, and the new app offered.
    hub.up = true;
    await until(() => engine.welcomes >= 2, 3_000, "the welcome after the swap");
    await until(() => pill.status.updating === null, 2_000, "the update ended");
    assert.equal(pill.status.updateAvailable, "0.3.0");
    // And /healthz is asked no more.
    const n = asked.length;
    await sleep(200);
    assert.equal(asked.length, n, "/healthz asked after the hub was back");
  } finally {
    await close();
  }
});

test("a plain drop is no update; and a hub that does not come back in time ends it", async () => {
  const { hub, socket } = fakeHub();
  const { pill, engine, close } = await startLocal({ url: "ws://127.0.0.1:9/feed", token: "t", socket, waitFirst: 20, waitMost: 200, dialMost: 1_000, healthz: null, updatingMost: 400 });
  try {
    await until(() => engine.welcomes >= 1 && pill.status.line === "open", 10_000, "the first welcome");
    hub.open!.drop();
    await until(() => engine.welcomes >= 2, 5_000, "back after a drop");
    assert.equal(pill.status.updating, null);

    hub.up = false;
    hub.open!.bye("updating", "the hub is updating");
    await until(() => pill.status.updating !== null, 2_000, "the update said");
    assert.equal((pill.status.updating as { to: string } | null)?.to, "");
    await until(() => pill.status.updating === null, 3_000, "given up");
    assert.notEqual(pill.status.line, "open");
  } finally {
    await close();
  }
});

test("the version a bye names in its own field comes before the reason's words", async () => {
  const { hub, socket } = fakeHub();
  const { pill, engine, close } = await startLocal({ url: "ws://127.0.0.1:9/feed", token: "t", socket, waitFirst: 20, waitMost: 200, dialMost: 1_000, healthz: null, updatingMost: 5_000 });
  try {
    await until(() => engine.welcomes >= 1 && pill.status.line === "open", 10_000, "the first welcome");
    hub.up = false;
    hub.open!.bye("updating", "the hub is updating to 9.9.9", "0.4.0-rc.1");
    await until(() => pill.status.updating !== null, 2_000, "the update said");
    assert.equal((pill.status.updating as { to: string } | null)?.to, "0.4.0-rc.1");
  } finally {
    await close();
  }
});

test("given up on after the update: the redial backs off again instead of dialling every quick step for ever", async () => {
  const { hub, socket } = fakeHub();
  const { pill, engine, close } = await startLocal({ url: "ws://127.0.0.1:9/feed", token: "t", socket, waitFirst: 20, waitMost: 60_000, dialMost: 1_000, waitUpdating: 50, healthz: null, updatingMost: 400 });
  try {
    await until(() => engine.welcomes >= 1 && pill.status.line === "open", 10_000, "the first welcome");
    hub.up = false;
    hub.open!.bye("updating", "the hub is updating", "0.3.0");
    await until(() => pill.status.updating !== null, 2_000, "the update said");
    await until(() => pill.status.updating === null, 3_000, "given up");
    const from = hub.dials.length;
    await sleep(2_000);
    const dials = hub.dials.slice(from);
    const gaps = dials.map((at, i) => (i ? at - dials[i - 1]! : 0)).slice(1);
    // Quick steps would be some forty dials; a growing wait is a handful, each further apart.
    assert.ok(dials.length <= 8, `${dials.length} dials in 2 s after giving up: ${JSON.stringify(gaps)}`);
    assert.ok(gaps.length >= 2 && gaps.at(-1)! > 2 * 50, `the wait did not grow: ${JSON.stringify(gaps)}`);
  } finally {
    await close();
  }
});

test("a schema migration that moves on keeps the wait going; one that stops moving is given up on", async () => {
  const { hub, socket } = fakeHub();
  let migrating = true;
  let step = 0;
  const healthz = async () => (migrating ? { ok: false, phase: "migrating_schema", step: ++step, total: 1_000, holding: true } : { ok: false, phase: "migrating_schema", step, total: 1_000, holding: true });
  const { pill, engine, close } = await startLocal({ url: "ws://127.0.0.1:9/feed", token: "t", socket, waitFirst: 20, waitMost: 200, dialMost: 1_000, waitUpdating: 50, probeEvery: 30, healthz, updatingMost: 300 });
  try {
    await until(() => engine.welcomes >= 1 && pill.status.line === "open", 10_000, "the first welcome");
    hub.up = false;
    hub.open!.bye("updating", "the hub is updating", "0.3.0");
    await until(() => pill.status.updating !== null, 2_000, "the update said");
    await sleep(1_000);
    assert.notEqual(pill.status.updating, null, "given up on while the migration moved on");
    migrating = false;
    await until(() => pill.status.updating === null, 2_000, "given up once the migration stopped moving");
  } finally {
    await close();
  }
});

test("a /healthz answer that comes after the client stopped does nothing, and nothing more is asked", async () => {
  const { hub, socket } = fakeHub();
  let asked = 0;
  const healthz = (): Promise<boolean> => (asked++, new Promise((r) => setTimeout(() => r(true), 150)));
  const { pill, engine, close } = await startLocal({ url: "ws://127.0.0.1:9/feed", token: "t", socket, waitFirst: 20, waitMost: 200, dialMost: 1_000, probeEvery: 10, healthz, updatingMost: 5_000 });
  await until(() => engine.welcomes >= 1 && pill.status.line === "open", 10_000, "the first welcome");
  hub.up = false;
  hub.open!.bye("updating", "the hub is updating", "0.3.0");
  await until(() => asked >= 1, 2_000, "/healthz asked");
  const dials = hub.dials.length;
  await close();
  const n = asked;
  await sleep(400);
  assert.equal(asked, n, "/healthz asked after the client stopped");
  assert.equal(hub.dials.length, dials, "dialled after the client stopped");
});
