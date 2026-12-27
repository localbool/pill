// A small world for the composer's sync (`draftSync.ts`, `thread/slash/snippets.ts`, `composerSync.ts`): one hub that
// keeps snippets and drafts by the record's own rules (`pill/crates/record/src/reduce/{composer_draft,snippet}.rs`), and
// any number of pages, each the real modules over a browser of its own (its storage, its drafts' journal, its clock, its
// line). Time is the world's: nothing here waits on the wall clock.

import { loadMany } from "./ts.mjs";

export const MEMBER = "mem_01JD0000000000000000000011";
const SKEW_MOST = 300_000;
const DRAFTS_MOST = 200;
const LATENCY = 10;
const ulid = (n) => `01JD${String(n).padStart(22, "0")}`;
export const thread = (n) => `thr_${ulid(n)}`;
export const project = (n) => `prj_${ulid(n)}`;

export class Store {
  kept = new Map();
  /** The pages of this browser, told of what another writes. */
  pages = new Set();
  get length() {
    return this.kept.size;
  }
  key(i) {
    return [...this.kept.keys()][i] ?? null;
  }
  getItem(k) {
    return this.kept.get(k) ?? null;
  }
  setItem(k, v) {
    this.#change(k, String(v));
  }
  removeItem(k) {
    this.#change(k, null);
  }
  /** Who is writing: the one page not told. */
  by = null;
  #change(key, newValue) {
    const oldValue = this.kept.get(key) ?? null;
    if (oldValue === newValue) return;
    if (newValue === null) this.kept.delete(key);
    else this.kept.set(key, newValue);
    for (const page of this.pages) if (page !== this.by) page.hear(this, { key, oldValue, newValue });
  }
}

/** An IndexedDB of one store in memory, for the drafts' journal: it outlives the browser's pages, and a sign-out. */
class Idb {
  rows = new Map();
  made = false;
  #last = Promise.resolve();
  open() {
    const req = {};
    queueMicrotask(() => {
      req.result = { objectStoreNames: { contains: () => this.made }, createObjectStore: () => (this.made = true), close() {}, transaction: () => this.#transaction() };
      if (!this.made) req.onupgradeneeded?.();
      req.onsuccess?.();
    });
    return req;
  }
  #transaction() {
    const ops = [];
    const tx = { commit() {} };
    const ask = (run) => {
      const req = { transaction: tx };
      ops.push(() => ((req.result = run()), req.onsuccess?.()));
      return req;
    };
    const store = {
      put: (r) => ask(() => void this.rows.set(r.name, structuredClone(r))),
      get: (k) => ask(() => structuredClone(this.rows.get(k))),
      getAll: () => ask(() => structuredClone([...this.rows.values()])),
      delete: (k) => ask(() => void this.rows.delete(k)),
      clear: () => ask(() => this.rows.clear()),
    };
    tx.objectStore = () => store;
    this.#last = this.#last.then(async () => {
      await null;
      while (ops.length) (ops.shift()(), await null);
      tx.oncomplete?.();
    });
    return tx;
  }
}

let worlds = 0;

export function world({ start = 1_800_000_000_000 } = {}) {
  let t = start;
  let timers = [];
  let made = 0;
  const at = (ms, fn) => {
    const timer = { due: t + Math.max(0, ms), n: ++made, fn };
    timers.push(timer);
    return timer;
  };
  const quiet = async () => {
    for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
  };
  /** Lets `ms` go by, each timer run at its time, and all that follows from it before the next. */
  const pass = async (ms) => {
    const end = t + ms;
    await quiet();
    for (;;) {
      timers.sort((a, b) => a.due - b.due || a.n - b.n);
      if (!timers.length || timers[0].due > end) break;
      const next = timers.shift();
      t = Math.max(t, next.due);
      next.fn();
      await quiet();
    }
    t = end;
  };

  // ---------------------------------------------------------------- the hub
  const hub = {
    rev: 1,
    drafts: new Map(),
    snippets: new Map(),
    /** Every command it was sent, in order. */
    log: [],
    refuse: null,
    lines: new Set(),
    named: (name) => hub.log.filter((c) => c.name === name),
    draft: (target) => {
      const held = hub.drafts.get(`${MEMBER}:${target}`);
      return held && !held.gone ? held.row : null;
    },
    marker: (target) => {
      const held = hub.drafts.get(`${MEMBER}:${target}`);
      return held?.gone ? held.row.client_updated_at : null;
    },
    live: () => [...hub.snippets.values()].filter((r) => !r.gone).map((r) => r.row),
    /** A backup of it, and one put back: its revision goes back with its rows. */
    backup: () => structuredClone({ rev: hub.rev, drafts: hub.drafts, snippets: hub.snippets }),
    restore: (was) => void Object.assign(hub, structuredClone(was)),
  };
  const done = (output = { kind: "done" }) => ({ ok: true, rev: hub.rev, output });
  const skip = (reason) => done({ kind: "skipped", reason });
  const no = (reason, why = "invalid") => ({ ok: false, reason, rejected: { why } });
  const clamp = (ms) => Math.min(ms, t + SKEW_MOST);
  const putRow = (kind, key, row) => {
    hub.rev++;
    row.rev = hub.rev;
    hub[kind].set(key, { row, gone: false });
    for (const line of hub.lines) line.changed(kind, key);
  };
  const drop = (kind, key, row) => {
    hub.rev++;
    hub[kind].set(key, { row: { ...row, rev: hub.rev }, gone: true });
    for (const line of hub.lines) line.changed(kind, key);
  };
  const clearAsOf = (target, when) => {
    const key = `${MEMBER}:${target}`;
    const held = hub.drafts.get(key);
    if (held && !held.gone && when !== undefined && held.row.client_updated_at > when) return skip("stale");
    if (held?.gone && !(when !== undefined && held.row.client_updated_at < when)) return skip("no_draft");
    if (!held && when === undefined) return skip("no_draft");
    drop("drafts", key, { id: key, member: MEMBER, target, words: "", client_updated_at: Math.max(held?.row.client_updated_at ?? 0, when ?? 0) });
    return done();
  };
  const keepDraft = (target, body, when, origin) => putRow("drafts", `${MEMBER}:${target}`, { ...body, id: `${MEMBER}:${target}`, member: MEMBER, target, updated_at: t, client_updated_at: when, ...(origin ? { origin_device: origin } : {}) });
  const commands = {
    "composer_draft.put"({ target, client_updated_at, origin_device, ...body }) {
      if (origin_device && origin_device.length > 64) return no("`origin_device` holds at most 64 characters");
      const when = clamp(client_updated_at);
      if (!String(body.words ?? "").trim() && !["cites", "notes", "refs", "pastes"].some((k) => body[k]?.length)) return clearAsOf(target, when);
      const held = hub.drafts.get(`${MEMBER}:${target}`);
      if (held && !held.gone && held.row.client_updated_at > when) return skip("stale");
      if (held?.gone && held.row.client_updated_at >= when) return skip("cleared");
      if ((!held || held.gone) && [...hub.drafts.values()].filter((d) => !d.gone).length >= DRAFTS_MOST) return no(`at most ${DRAFTS_MOST} drafts are kept: send or clear one first`);
      keepDraft(target, structuredClone(body), when, origin_device);
      return done();
    },
    "composer_draft.clear": ({ target, client_updated_at }) => clearAsOf(target, client_updated_at === undefined ? undefined : clamp(client_updated_at)),
    "composer_draft.transfer"({ from, to, client_updated_at, origin_device }) {
      const held = hub.drafts.get(`${MEMBER}:${from}`);
      if (!held || held.gone) return skip("no_draft");
      const when = Math.max(held.row.client_updated_at, clamp(client_updated_at));
      const there = hub.drafts.get(`${MEMBER}:${to}`);
      if (there && !there.gone) return skip("destination_has_draft");
      if (there?.gone && there.row.client_updated_at >= when) return skip("cleared");
      const { id: _i, member: _m, target: _t, rev: _r, updated_at: _u, client_updated_at: _c, origin_device: _o, ...body } = held.row;
      // One command, one revision.
      drop("drafts", `${MEMBER}:${from}`, { ...held.row, words: "", client_updated_at: when });
      hub.rev--;
      keepDraft(to, body, when, origin_device);
      return done();
    },
    "thread.send"({ draft }) {
      if (draft) clearAsOf(draft.target, clamp(draft.client_updated_at));
      else hub.rev++;
      return done();
    },
    "snippet.save"({ id, project: of, title, slug, body }) {
      const scope = of ?? null;
      const had = id ? hub.snippets.get(id) : null;
      if (id && (!had || had.gone)) return no("no such snippet", "not_found");
      if (!title.trim() || [...title].length > 80) return no("say the snippet's `title`");
      if (new TextEncoder().encode(body).length > 16_384) return no("a snippet's `body` holds at most 16384 bytes");
      if (slug && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) return no("a snippet's `slug` holds only `a-z`, `0-9` and `-`");
      if (slug && hub.live().some((r) => r.id !== id && (r.project ?? null) === (had ? (had.row.project ?? null) : scope) && r.slug === slug)) return no(`another snippet here answers to \`/${slug}\` already: choose another \`slug\``, "conflict");
      const row = had ? { ...had.row, title, slug: slug ?? had.row.slug, body, updated_at: t } : { id: `snp_${ulid(++made)}`, ...(scope ? { project: scope } : {}), title, slug: slug ?? "", body, created_at: t, updated_at: t };
      putRow("snippets", row.id, row);
      return id ? done() : done({ kind: "created", row: { kind: "snippet", id: row.id } });
    },
    "snippet.remove"({ id }) {
      const had = hub.snippets.get(id);
      if (!had || had.gone) return no("no such snippet", "not_found");
      drop("snippets", id, had.row);
      return done();
    },
  };
  hub.run = (name, args, from = "hub") => {
    const entry = { name, args: structuredClone(args), from, at: t };
    hub.log.push(entry);
    const a = hub.refuse?.(name, args) ?? commands[name](args);
    // What it did not do, and why.
    entry.why = a.ok ? (a.output?.reason ?? "") : a.reason;
    return a;
  };

  // ---------------------------------------------------------------- a page
  /** A browser: what its pages share, and outlives them. `skew`: how far its clock is ahead; `journal`: whether it has an
   *  IndexedDB. */
  const browser = ({ skew = 0, journal = true } = {}) => ({ local: new Store(), idb: journal ? new Idb() : undefined, skew });
  const DRAFTS = ["synced_drafts"];

  /** Opens the app in `b`. `features`: what the hub says it offers; `online`: whether its line opens at once; `late`: the
   *  composer's sync is not here yet, as in a page just launched (`composerSyncLater.ts`), until `page.startSync()`. */
  async function open(b, { features = [...DRAFTS, "synced_snippets"], online = true, late = false, writer = true, hubKey = "hpk_one", name = `page${++made}` } = {}) {
    const id = `w${++worlds}`;
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    const page = { name, b, closed: false };
    // What the page writes is told to the browser's other pages, never to itself.
    const local = new Proxy(b.local, {
      get(on, k) {
        const v = on[k];
        if (typeof v !== "function") return v;
        return (...args) => {
          const was = on.by;
          on.by = page;
          try {
            return v.apply(on, args);
          } finally {
            on.by = was;
          }
        };
      },
    });
    page.hear = (area, e) => at(0, () => !page.closed && win.dispatchEvent(Object.assign(new Event("storage"), e, { storageArea: local })));
    b.local.pages.add(page);
    const own = {
      Date: { now: () => t + b.skew },
      setTimeout: (fn, ms) => at(ms ?? 0, () => !page.closed && fn()),
      clearTimeout: (timer) => void (timers = timers.filter((x) => x !== timer)),
      window: win,
      document: doc,
      localStorage: local,
    };
    const session = new Store();
    page.session = session;
    own.globalThis = { ...own, sessionStorage: session, indexedDB: b.idb };
    (globalThis.__pages ??= {})[id] = own;
    const names = "Date, setTimeout, clearTimeout, window, document, localStorage, globalThis";
    const mine = `const { ${names} } = global.__pages[${JSON.stringify(id)}];`;
    const [D, Y, N, C] = await loadMany(["drafts", "draftSync", "thread/slash/snippets", "composerSync"], {
      "./attach/entities": `const entityOf = () => undefined; const resolveIds = () => {}; const titleNow = () => "";`,
      "./ids": `const isTypedId = (p, v) => typeof v === "string" && new RegExp("^" + p + "_[0-7][0-9A-HJKMNP-TV-Z]{25}$").test(v);`,
      "./registry": `const RESERVED_SLUGS = ["model", "handoff", "brief", "vault", "pin", "settle", "snippet"];`,
      "./features": `const hasFeatureIn = (s, id) => s?.features?.includes("feat:" + id) === true;`,
      "./sync": `const the = () => { throw new Error("given its hub"); };`,
    }, mine);
    Object.assign(page, { D, Y, N, window: win, document: doc });

    // The engine's part: a copy of the hub's rows, brought up to date as a line opens and by what changes after. As the
    // real one (`pill/client/sync/src/engine.ts`): a catch-up is of the hub as it stood when it began, and what changed
    // since follows it; a status says the copy's revision only now and then, and before the rows it counts, which say it
    // once they are told (`onRows`).
    const copy = { drafts: new Map(), snippets: new Map() };
    let copyRev = 0;
    const KIND = { composer_draft: "drafts", snippet: "snippets" };
    const lists = [];
    const rows = [];
    const caught = new Set();
    const told = new Set();
    const come = new Set();
    const opened = new Set();
    const sentTo = new Set();
    const outbox = [];
    /** The revisions of what was answered before the copy had it. */
    let owed = [];
    const engine = {
      status: { line: "offline", caughtUp: false, writer, member: MEMBER, hubKey, features: undefined, rev: 0 },
      watchList({ kind }, fn) {
        const w = { kind: KIND[kind], fn };
        lists.push(w);
        at(0, () => lists.includes(w) && fn([...copy[w.kind].keys()]));
        return () => void lists.splice(lists.indexOf(w), 1);
      },
      watchRow(kind, key, fn) {
        const w = { kind: KIND[kind], key, fn };
        rows.push(w);
        at(0, () => rows.includes(w) && fn(copy[w.kind].get(key) ?? null));
        return () => void rows.splice(rows.indexOf(w), 1);
      },
      onStatus: (fn) => (told.add(fn), () => told.delete(fn)),
      onCaughtUp: (fn) => (caught.add(fn), () => caught.delete(fn)),
      onLineOpen: (fn) => (opened.add(fn), () => opened.delete(fn)),
      watchOtherItemCounts: () => () => {},
      onRows: (fn) => (come.add(fn), () => come.delete(fn)),
      onSent: (fn) => (sentTo.add(fn), () => sentTo.delete(fn)),
      send(name, args) {
        const cmd = { name, args: structuredClone(args) };
        const answer = new Promise((r) => (cmd.done = r));
        outbox.push(cmd);
        if (engine.status.line === "open") deliver(cmd);
        for (const fn of sentTo) fn(name, args, answer);
        return { answer };
      },
    };
    page.engine = engine;
    /** How many of the engine's calls this page listens to. */
    page.listening = () => lists.length + rows.length + caught.size + told.size + come.size + opened.size + sentTo.size;
    /** How long a command takes to the hub, and its answer back. */
    page.latency = LATENCY;
    const deliver = (cmd) => {
      if (cmd.going) return;
      cmd.going = true;
      at(page.latency, () => {
        const a = hub.run(cmd.name, cmd.args, name);
        outbox.splice(outbox.indexOf(cmd), 1);
        at(page.latency, () => {
          cmd.done(a);
          if (a.ok && a.rev > copyRev) owed.push(a.rev);
          else page.status({ rev: copyRev });
        });
      });
    };
    /** How long after a status said the copy's revision the rows of it are told. */
    page.rowsLag = 1;
    /** Rows changed in the copy, told in one go: each row watched first, then the lists that moved, then the revision. */
    const tell = (changes, rev) => {
      const moved = new Set();
      for (const { kind, key, row } of changes) {
        if (!row !== !copy[kind].has(key)) moved.add(kind);
        if (row) copy[kind].set(key, structuredClone(row));
        else copy[kind].delete(key);
      }
      for (const { kind, key } of changes) for (const w of [...rows]) if (w.kind === kind && w.key === key) w.fn(copy[kind].get(key) ?? null);
      for (const l of [...lists]) if (moved.has(l.kind)) l.fn([...copy[l.kind].keys()]);
      page.rows(rev);
    };
    page.rows = (rev) => [...come].forEach((fn) => fn(rev));
    const batch = (b_) => {
      copyRev = b_.rev;
      const was = owed.length;
      owed = owed.filter((r) => r > copyRev);
      if (owed.length < was) page.status({ rev: copyRev });
      at(page.rowsLag, () => tell([b_], b_.rev));
    };
    const line = {
      catching: null,
      changed(kind, key) {
        const { row, gone } = hub[kind].get(key);
        const b_ = { rev: hub.rev, kind, key, row: gone ? null : structuredClone(row) };
        if (line.catching) return void line.catching.push(b_);
        at(LATENCY, () => !page.closed && hub.lines.has(line) && batch(b_));
      },
    };
    page.status = (s) => {
      const opens = s.line === "open" && engine.status.line !== "open";
      Object.assign(engine.status, s);
      if (opens) for (const fn of [...opened]) fn();
      for (const fn of [...told]) fn(engine.status);
    };
    /** A catch-up begins: the hub as it is now, all told `lag` ms on, what changed meanwhile right after. */
    const catchUp = (lag) => {
      const rev = hub.rev;
      const now = Object.fromEntries(["drafts", "snippets"].map((kind) => [kind, new Map([...hub[kind]].filter(([, r]) => !r.gone).map(([k, r]) => [k, structuredClone(r.row)]))]));
      hub.lines.add(line);
      line.catching = [];
      at(lag, () => {
        if (page.closed || !hub.lines.has(line)) return;
        copyRev = rev;
        tell(["drafts", "snippets"].flatMap((kind) => [...new Set([...now[kind].keys(), ...copy[kind].keys()])].map((key) => ({ kind, key, row: now[kind].get(key) ?? null }))), rev);
        owed = owed.filter((r) => r > copyRev);
        Object.assign(engine.status, { caughtUp: true, rev });
        for (const fn of [...caught]) fn();
        page.status({});
        const since = line.catching;
        line.catching = null;
        for (const b_ of since) at(1, () => !page.closed && hub.lines.has(line) && batch(b_));
      });
    };
    page.online = async (say = features, { lag = 0 } = {}) => {
      page.status({ line: "open", features: say.map((f) => `feat:${f}`) });
      at(LATENCY + 1, () => catchUp(lag));
      for (const cmd of [...outbox]) deliver(cmd);
      await pass(LATENCY * 4);
    };
    /** The line fell behind, and is caught up again on the way: `caughtUp` stays true through it. */
    page.behind = ({ lag = 0 } = {}) => catchUp(lag);
    page.offline = () => {
      hub.lines.delete(line);
      line.catching = null;
      page.status({ line: "offline", caughtUp: false });
    };
    /** Closed: with `kill`, with no word to it first. */
    page.close = async ({ kill = false } = {}) => {
      if (!kill) win.dispatchEvent(new Event("pagehide"));
      page.closed = true;
      hub.lines.delete(line);
      b.local.pages.delete(page);
      await pass(LATENCY * 3);
    };
    page.send = (name_, args) => engine.send(name_, args).answer;
    page.type = (key, words) => D.keepDraft(key, words);
    page.words = (key) => D.draftOf(key);
    /** Send, as the composer does: the draft said with the message, then the composer emptied. */
    page.sends = (key, to = key) => {
      const sentIn = Y.sentDraft(key);
      const answer = engine.send("thread.send", { thread: to, text: D.draftOf(key), ...sentIn }).answer;
      D.keepDraft(key, "");
      return answer;
    };
    page.startSync = () => (C.startComposerSync(engine), pass(1));
    if (!late) await page.startSync();
    if (online) await page.online();
    return page;
  }
  return { hub, browser, open, pass, now: () => t, at };
}
