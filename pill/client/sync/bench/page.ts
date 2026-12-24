// The measuring page. It runs the client as a screen would, with the copy in
// a real worker and saved to the browser's own database, and measures what a
// person would feel. `drive.ts` calls `window.bench` over the browser's
// debugging protocol.

import { Pill } from "../src/client.js";
import { LISTS } from "../src/lists.js";
import type { Window } from "../src/protocol.js";

let pill: Pill | null = null;
const sent: Array<{ title: string; ok?: boolean; reason?: string; again?: boolean }> = [];
let watching: { value: Window | undefined } | null = null;
let worker: Worker | null = null;

const now = () => performance.now();
const nowMicros = () => (performance.timeOrigin + performance.now()) * 1000;

/** How long the page's own thread was kept from running, at worst. */
class Blocked {
  private worst = 0;
  private longest = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private observer: PerformanceObserver | null = null;
  private last = 0;
  start() {
    this.worst = 0;
    this.longest = 0;
    this.last = now();
    this.timer = setInterval(() => {
      const t = now();
      this.worst = Math.max(this.worst, t - this.last - 4);
      this.last = t;
    }, 4);
    try {
      this.observer = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) this.longest = Math.max(this.longest, e.duration);
      });
      this.observer.observe({ type: "longtask", buffered: false });
    } catch {
      /* no long task timing */
    }
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.observer?.disconnect();
    return { worstGapMs: Math.max(0, this.worst), longestTaskMs: this.longest };
  }
}

async function open(url: string, token: string, name: string, offline = false, project: string | null = null) {
  if (pill) await close();
  worker = new Worker(new URL("../src/worker.js", import.meta.url), { type: "module" });
  const t0 = now();
  pill = await Pill.start({ url, token, worker, name, offline, project });
  return now() - t0;
}

async function close() {
  pill?.stop();
  await new Promise((r) => setTimeout(r, 300));
  worker?.terminate();
  pill = null;
  worker = null;
}

function stats(): Promise<any> {
  return pill!.stats();
}

function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
}
function part(xs: number[], q: number) {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * q))] ?? 0;
}

const bench = {
  /** The first catch-up of a workspace, into a device with nothing. */
  async firstCatchUp(url: string, token: string, name: string, project: string | null = null) {
    // A page still open is closed first, outside what is timed.
    if (pill) await close();
    const blocked = new Blocked();
    blocked.start();
    const t0 = now();
    await open(url, token, name, false, project);
    // The first screen: what it draws is whole, and the project's list is drawn.
    await pill!.until((s) => s.first);
    const firstMs = now() - t0;
    let firstList = 0;
    if (project) {
      firstList = await new Promise<number>((resolve) => {
        const stop = pill!.watchList(LISTS.discussions(project), (k) => {
          stop();
          resolve(k.length);
        });
      });
    }
    const firstListMs = now() - t0;
    await pill!.until((s) => s.caughtUp);
    const pageMs = now() - t0;
    const gaps = blocked.stop();
    const s = await stats();
    // Let the save that follows finish.
    await new Promise((r) => setTimeout(r, 2_500));
    const after = await stats();
    const since = (at: number) => (at ? Math.round(at - s.counts.opened) : null);
    return {
      firstMs,
      firstListMs,
      firstList,
      pageMs,
      socketTo: { core: since(s.counts.core), first: since(s.counts.first), index: since(s.counts.index), caughtUp: since(s.counts.caughtUp) },
      socketToCaughtUpMs: s.counts.caughtUp - s.counts.opened,
      slim: s.slim,
      workerBusyMs: s.counts.busy,
      workerReadMs: s.counts.readMs,
      frames: s.counts.frames,
      wireBytes: s.counts.wire,
      jsonBytes: s.counts.json,
      rows: s.rows,
      saves: after.counts.saves,
      saveMs: after.counts.saveMs,
      pageBusyMs: pill!.counts.busy,
      ...gaps,
    };
  },

  /** The page opened again with no network: until a screen could draw. */
  async startFromDevice(url: string, token: string, name: string, project: string) {
    if (pill) await close();
    const t0 = now();
    await open(url, token, name, true);
    const ready = now() - t0;
    const keys = await new Promise<string[]>((resolve) => {
      const stop = pill!.watchList(LISTS.discussions(project), (k) => {
        stop();
        resolve(k);
      });
    });
    const drawable = now() - t0;
    await pill!.until((s) => s.whole);
    const whole = now() - t0;
    const s = await stats();
    return {
      readyMs: ready,
      firstListMs: drawable,
      wholeMs: whole,
      listLength: keys.length,
      rows: s.rows,
      firstReadMs: s.counts.loadMs,
      bothReadsMs: s.counts.wholeMs,
      line: pill!.status.line,
    };
  },

  /** Threads not held on the device: from putting one on screen to its last screenful drawn. */
  async openNever(threads: string[]) {
    const times: number[] = [];
    for (const thread of threads) {
      const t0 = now();
      await new Promise<void>((resolve) => {
        const w = pill!.watchThread(thread, (win) => {
          if (win.pieces.length > 0) {
            times.push(now() - t0);
            queueMicrotask(() => w.stop());
            resolve();
          }
        });
      });
    }
    return { n: times.length, median: median(times), p99: part(times, 0.99), worst: Math.max(...times), all: times };
  },

  /** A command, from sending it to its answer, `count` times one after another. */
  async commands(thread: string, count: number) {
    const times: number[] = [];
    let refused = 0;
    for (let n = 0; n < count; n++) {
      const t0 = now();
      const answer = await pill!.send("thread.rename", { thread, title: `On a bad line ${n}` }).answer;
      times.push(now() - t0);
      if (!answer.ok) refused++;
    }
    return { n: times.length, refused, median: median(times), p99: part(times, 0.99), worst: Math.max(...times) };
  },

  /**
   * A thread put on screen in the middle of a turn a node streams through
   * the real hub, until its piece `last` is drawn: every piece once and in
   * order, and each piece's time from leaving the node to the subscriber.
   */
  async watchTurn(thread: string, last: number, within: number) {
    const delays: number[] = [];
    let drawn = 0;
    let firstLive = -1;
    const stampsOf = (win: Window) => {
      const out: number[] = [];
      for (const p of win.pieces) {
        if (p.entry?.kind !== "text") continue;
        for (const m of String(p.entry.text).matchAll(/t=(\d+) /g)) out.push(Number(m[1]));
      }
      return out;
    };
    const w = pill!.watchThread(
      thread,
      (win) => {
        const all = stampsOf(win);
        if (win.live && all.length > drawn) {
          if (firstLive < 0) firstLive = all.length;
          else delays.push((nowMicros() - all[all.length - 1]!) / 1000);
        }
        drawn = all.length;
      },
      100_000,
    );
    const end = now() + within;
    while ((w.value?.last ?? 0) < last && now() < end) await new Promise((r) => setTimeout(r, 20));
    // The thread from its start.
    while ((w.value?.after ?? 0) > 0 && now() < end) {
      const before = w.value!.after;
      w.more(1_000);
      while (w.value!.after === before && now() < end) await new Promise((r) => setTimeout(r, 10));
    }
    const win = w.value!;
    const problems: string[] = [];
    let next = win.after + 1;
    for (const p of win.pieces) {
      const first = p.first || p.seq;
      if (first !== next) problems.push(`a piece starting at ${first} where ${next} was next`);
      next = p.seq + 1;
    }
    if (next - 1 !== win.last) problems.push(`ends at ${next - 1}, last ${win.last}`);
    const all = stampsOf(win);
    for (let i = 1; i < all.length; i++) if (!(all[i]! > all[i - 1]!)) problems.push(`stamp ${i} out of order`);
    w.stop();
    const s = await stats();
    return {
      last: win.last,
      after: win.after,
      texts: all.length,
      problems: problems.slice(0, 10),
      anew: s.anew,
      openedAt: firstLive,
      nodeToSubscriberMs: { n: delays.length, median: median(delays), p99: part(delays, 0.99), worst: delays.length ? Math.max(...delays) : 0 },
    };
  },

  /** For the long run: commands made by the page, and their answers. */
  sendItem(project: string, title: string) {
    const entry: { title: string; ok?: boolean; reason?: string; again?: boolean } = { title };
    sent.push(entry);
    void pill!.send("item.file", { project, title }).answer.then((a) => {
      entry.ok = a.ok;
      if (!a.ok) entry.reason = a.reason;
      else if (a.again) entry.again = true;
    });
  },
  answers() {
    const answered = sent.filter((e) => e.ok !== undefined);
    return {
      sent: sent.length,
      answered: answered.length,
      refused: answered.filter((e) => !e.ok).map((e) => `${e.title}: ${e.reason}`),
      again: answered.filter((e) => e.again).length,
    };
  },
  watchOn(thread: string) {
    const w = pill!.watchThread(thread, () => {}, 100_000);
    watching = w;
  },
  watched() {
    const w = watching;
    const win = w?.value;
    if (!win) return null;
    const problems: string[] = [];
    let next = win.after + 1;
    for (const p of win.pieces) {
      const first = p.first || p.seq;
      if (first !== next) problems.push(`${first} where ${next}`);
      next = p.seq + 1;
    }
    const stamps: number[] = [];
    for (const p of win.pieces) if (p.entry?.kind === "text") for (const m of String(p.entry.text).matchAll(/t=(\d+) /g)) stamps.push(Number(m[1]));
    let disorder = 0;
    for (let i = 1; i < stamps.length; i++) if (!(stamps[i]! > stamps[i - 1]!)) disorder++;
    return { after: win.after, last: win.last, pieces: win.pieces.length, stamps: stamps.length, disorder, problems: problems.slice(0, 5) };
  },
  status() {
    return pill!.status;
  },
  digest() {
    return pill!.digest();
  },
  /** Opens the page's client on a device database that is already there, online. */
  async reopen(url: string, token: string, name: string) {
    await open(url, token, name);
    await pill!.until((s) => s.caughtUp);
    return pill!.status;
  },

  /** Back online after `startFromDevice`. */
  async goOnline() {
    const t0 = now();
    worker!.postMessage({ op: "online" });
    await pill!.until((s) => s.caughtUp);
    const s = await stats();
    return { ms: now() - t0, resets: s.resets, frames: s.counts.frames, rows: s.rows };
  },

  /** What a switch reads from the copy: a thread's row and window, and a project's list. */
  async switches(threads: string[], projects: string[], times: number) {
    const all: number[] = [];
    const parts = { row: [] as number[], window: [] as number[], list: [] as number[] };
    let previous: Array<() => void> = [];
    for (let n = 0; n < times; n++) {
      const thread = threads[n % threads.length]!;
      const project = projects[n % projects.length]!;
      const t0 = now();
      const got = { row: 0, window: 0, list: 0 };
      const stops: Array<() => void> = [];
      await new Promise<void>((resolve) => {
        let left = 3;
        const one = (k: keyof typeof got) => {
          if (got[k]) return;
          got[k] = now() - t0;
          if (--left === 0) resolve();
        };
        stops.push(pill!.watchRow("thread", thread, () => one("row")));
        const w = pill!.watchThread(thread, () => one("window"), 200);
        stops.push(() => w.stop());
        stops.push(pill!.watchList(LISTS.discussions(project), () => one("list")));
      });
      all.push(now() - t0);
      parts.row.push(got.row);
      parts.window.push(got.window);
      parts.list.push(got.list);
      for (const stop of previous) stop();
      previous = stops;
    }
    for (const stop of previous) stop();
    const sum = (xs: number[]) => ({ median: median(xs), p99: part(xs, 0.99), worst: Math.max(...xs) });
    return { switches: times, all: sum(all), row: sum(parts.row), window: sum(parts.window), list: sum(parts.list) };
  },

  /** With rows changing and a thread streaming: what each side spends, and who is woken. */
  async running(project: string, thread: string, seconds: number) {
    let woke = 0;
    const lats: number[] = [];
    const local: number[] = [];
    let lastHeard = 0;
    const stopList = pill!.watchList(LISTS.discussions(project), () => woke++);
    const rows: Array<() => void> = [];
    // The rows a screen of the list shows: the first 30 of it.
    const shown = new Set<string>();
    const showRows = (keys: string[]) => {
      for (const key of keys.slice(0, 30)) {
        if (shown.has(key)) continue;
        shown.add(key);
        rows.push(pill!.watchRow("thread", key, () => woke++));
      }
    };
    const stopKeys = pill!.watchList(LISTS.discussions(project), showRows);
    const w = pill!.watchThread(
      thread,
      (win: Window) => {
        woke++;
        if (win.heard !== undefined && win.heard !== lastHeard) {
          lastHeard = win.heard;
          local.push(nowMicros() / 1000 - win.heard);
        }
        const last = win.pieces[win.pieces.length - 1];
        const text = (last?.entry?.text as string) ?? "";
        const at = text.lastIndexOf("t=");
        if (at >= 0) {
          const t = Number(text.slice(at + 2).trim().split(" ")[0]);
          if (t > 0) lats.push((nowMicros() - t) / 1000);
        }
      },
      50,
    );
    await new Promise((r) => setTimeout(r, 1_500));
    woke = 0;
    lats.length = 0;
    local.length = 0;
    const s0 = await stats();
    const page0 = pill!.counts.busy;
    const t0 = now();
    await new Promise((r) => setTimeout(r, seconds * 1000));
    const s1 = await stats();
    const span = (now() - t0) / 1000;
    const page1 = pill!.counts.busy;
    stopList();
    stopKeys();
    for (const stop of rows) stop();
    w.stop();
    return {
      seconds: span,
      wokenPerSecond: woke / span,
      workerMsPerSecond: (s1.counts.busy - s0.counts.busy) / span,
      pageMsPerSecond: (page1 - page0) / span,
      framesPerSecond: (s1.counts.frames - s0.counts.frames) / span,
      wireBytesPerSecond: (s1.counts.wire - s0.counts.wire) / span,
      postsPerSecond: (s1.counts.posts - s0.counts.posts) / span,
      // From the hub storing a piece to the subscriber, and from the piece reaching the socket to the subscriber.
      latencyMs: { n: lats.length, median: median(lats), p99: part(lats, 0.99), worst: lats.length ? Math.max(...lats) : 0 },
      socketToSubscriberMs: { n: local.length, median: median(local), p99: part(local, 0.99), worst: local.length ? Math.max(...local) : 0 },
    };
  },

  async stats() {
    return stats();
  },

  /** Deletes a device database this page made. */
  drop(name: string) {
    return new Promise<void>((resolve, reject) => {
      const req = indexedDB.deleteDatabase(`pill-sync:${name}`);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
      req.onblocked = () => resolve();
    });
  },

  async storage() {
    const e = await navigator.storage.estimate();
    return { usage: e.usage, quota: e.quota, details: (e as unknown as { usageDetails?: unknown }).usageDetails ?? null };
  },

  close,
};

(globalThis as unknown as { bench: typeof bench }).bench = bench;
