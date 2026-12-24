// The copy kept on the device, in the browser's own database (IndexedDB).
//
// What is saved: every row the copy holds, the revision of each collection,
// the runs of the threads held (each within a screenful), the last piece of
// each run, and the commands not yet answered.
//
// How rows are kept: for each kind, one JSON text of all its rows (its
// base), and beside it one record for each row changed since (a delta:
// the row, or `null` for a row gone). A running workspace changes a few
// hundred rows again and again, so saves write deltas, a few hundred small
// records at most; when a kind's deltas pass an eighth of its rows (256 at
// least), or a kind was sent whole, the save writes its base afresh and
// drops its deltas. Reading a base is one record and one `JSON.parse`,
// which is many times quicker than a record for each row.
//
// Starting from the device is two reads, and neither reads a record twice.
// The first takes what a first screen draws (`FIRST`: projects, the thread
// index, `seen` and asks: their bases and only their own deltas, by key
// range) with the revisions, the commands waiting, the last piece of each run
// held and the way to the hub that last answered; the screen can draw then.
// The second takes the other kinds: their bases (never a `FIRST` base again)
// and the deltas outside the `FIRST` ranges. Runs are not read at the start
// at all: each is read when its thread is opened (`loadRuns`), or before a
// save would write over it.
//
// Rows, revisions, runs and their last pieces are saved together in one
// transaction, at most once a second while they change, and at once when
// the page is hidden. A transaction is all or nothing: a save cut short by
// a closed page or a crash leaves the save before it, whose revisions
// describe its rows truthfully (the copy keeps the rules of `sync.md` for a
// catch-up cut short). Commands are saved the moment they are made.
//
// The browser may close the database under the page (iOS Safari does when a
// page or home-screen app is put in the background): the connection is opened
// again when next needed, and a read or save that met the closed one is tried
// once more on the new one, so saves never stop and the copy's revisions on
// the device keep up. A database found made afresh on such a reopen (deleted
// or evicted under the page) holds nothing: the next save refuses once, so the
// engine writes the copy whole rather than a delta whose revisions would claim
// rows the device does not hold.

import { COLLECTIONS, KINDS, keyOf } from "./frames.js";
import type { Collection, Have, Json, Row } from "./frames.js";
import { SEP, splitPlace } from "./copy.js";
import type { Place } from "./copy.js";
import { isLastRoute } from "./routes.js";
import type { LastRoute } from "./routes.js";
import type { Run } from "./threads.js";

/** The kinds read first from the device: what a first screen draws. */
export const FIRST: readonly string[] = ["workspace", "member", "project", "thread", "seen", "ask"];

/**
 * The names of arguments whose value is a secret (as the record's own list, `SECRET_FIELDS`). A command carrying one
 * is sent from memory and never kept on the device: a tab closed before it was answered loses it, and the member
 * pastes it again.
 */
export const SECRET_ARGS: readonly string[] = ["secret", "password", "passphrase", "pasted", "caught", "token", "api_key", "refresh_token", "client_secret", "access_token", "id_token"];

/** Commands whose `key` argument is a pasted key (other commands' `key` is a plain name). */
const KEYED: readonly string[] = ["account.add", "api_provider.add", "api_provider.update", "dictation.set_transcription", "sandbox_provider.add", "sandbox_provider.update", "plugin.attach"];

/**
 * Commands that carry a file's bytes, and an integration's own sign-in step on its machine (`integration.owner_step`,
 * and a live sign-in's start, polls, input and cancel, §15.3): each is answered once, by the hub, with what the step printed
 * (a one-time code, a QR) or a session that lives only as long as the sheet waiting on it. None is ever kept in the
 * device's outbox or sent again after a reload: a poll replayed later would read a session long gone, and a start
 * replayed would sign in again with nobody watching. An `owner_step` that finishes a sign-in, and an
 * `owner_step_input`, carry the one-time code its page showed. A hosted MCP server's sign-in run by the hub
 * (`integration.remote_mcp_oauth_*`) likewise: its start carries the member's own OAuth client secret, its finish the
 * address the vendor sent back (a one-time code), and the sign-in lives only as long as the sheet waiting on it.
 */
const KEPT_OFF: readonly string[] = [
  "attachment.upload",
  "wiki.asset_upload",
  "picture.upload",
  "integration.owner_step",
  "integration.owner_step_start",
  "integration.owner_step_poll",
  "integration.owner_step_cancel",
  // What a live sign-in asked for (a phone number, a code, a password), or the code its page showed: it carries that,
  // and means nothing replayed.
  "integration.owner_step_input",
  // A wallet's payment method renamed or made default, and a spend request checked (Stripe Link): answered once, by
  // the hub, from the account's machine. Replayed after a reload they would act on what the member no longer sees.
  "integration.wallet_update",
  "integration.spend_check",
  "integration.remote_mcp_oauth_start",
  "integration.remote_mcp_oauth_poll",
  "integration.remote_mcp_oauth_finish",
  "integration.remote_mcp_oauth_cancel",
  // A secret lease's vault unlocked or locked, and a lease revoked (NI-P3): each acts on a vault and a lease as they
  // stand now, on the member's say-so on this device (Face ID, a passkey). Replayed after a reload, an unlock would open
  // a vault with nobody watching, and a lock or a revoke would land on a lease the member no longer sees.
  "integration.secret_lease_unlock",
  "integration.secret_lease_lock",
  "integration.secret_lease_revoke",
  // A metered session stopped or a vault locked now: replayed after a reload it would stop a session started since.
  "integration.session_stop",
  // A metered render approved, canceled or seeded (NI-W7): answered once, by the hub. Replayed after a reload an
  // Approve would start a render (and spend) the member no longer sees waiting.
  "media_render.approve",
  "media_render.cancel",
  "media_render.upsert",
  // A profile's secret read on its machine from an app signed in there (Flighty on a Mac), on the owner's one click:
  // replayed after a reload it would read the account's token again with nobody watching.
  "integration.profile_secret_import",
  // A pane of Privacy & Security opened on a Mac: replayed after a reload it would open there with nobody watching.
  "integration.open_privacy_pane",
];

/**
 * Whether a command is sent from memory only, never written to the device's outbox: one carrying a pasted secret, or a
 * file's bytes (`attachment.upload`, up to 4 MiB of base64 a piece; `wiki.asset_upload`, a wiki's picture of up to 8 MiB
 * inline; `picture.upload`, a project's icon of up to 1 MiB), which would churn the disk and could not go on after a
 * reload anyway (the upload it belongs to is gone with the page). Kept, one too large for a pill.link relay would be
 * sent again on every line after a reload.
 */
export function keptOffDevice(name: string, args: unknown): boolean {
  return KEPT_OFF.includes(name) || carriesSecret(name, args);
}

/**
 * Commands that carry a secret whatever their arguments say: a sign-in finished, an integration profile's secret set,
 * a vault secret saved (`secret.save`, VC-3: its `value` is the plain secret or a typed one's payload, a card's
 * number and CVV among them; the hub never records it, and keeps no guard against a replay), a live sign-in's prompt
 * answered (a code, or an account's own password) or the code its page showed handed over, and a password manager source added or changed (`vault.source_add`,
 * `vault.source_update`, VS-3: its `credential`, a token, a master password or a key file's passphrase, typed into the
 * wizard and sent once; kept off the device given or not).
 */
const ALWAYS_SECRET: readonly string[] = ["account.finish_sign_in", "integration.profile_secret_set", "integration.owner_step_input", "secret.save", "vault.source_add", "vault.source_update"];

/**
 * Whether a command carries a secret: finishing a sign-in, an integration profile's secret set, an account, an API
 * provider (added or its key rotated), a transcription or a sandbox provider added with its key, a Git account with its
 * token, a channel with a sign-in's value (added, changed or checked), `secrets` given by name (any value, an empty one
 * too) or as a list with a pasted `value`, on any command, or any secret argument.
 */
export function carriesSecret(name: string, args: unknown): boolean {
  if (ALWAYS_SECRET.includes(name)) return true;
  if (!args || typeof args !== "object" || Array.isArray(args)) return false;
  const given = (on: Record<string, unknown>, k: string) => {
    const v = on[k];
    return v !== undefined && v !== null && v !== "";
  };
  const a = args as Record<string, unknown>;
  if (KEYED.includes(name) && given(a, "key")) return true;
  if ((name === "git_account.add" || name === "git_account.update") && given(a, "token")) return true;
  // `secrets` as values by name (`{ TOKEN: "..." }`, an integration profile's): kept off the device as soon as it names
  // one, whatever it holds.
  const secrets = a.secrets;
  if (secrets && typeof secrets === "object" && !Array.isArray(secrets) && Object.keys(secrets).length > 0) return true;
  // `secrets` as a list (a channel's added, changed or checked, and any other's): one pasted `value` among the names
  // kept is enough. `channel.check` tries pasted keys before any is kept (the channel setup wizard's Connect).
  if (Array.isArray(secrets) && secrets.some((s) => !!s && typeof s === "object" && given(s as Record<string, unknown>, "value"))) return true;
  // A `secret` part's answer (B28): the value pasted, or a saved secret named, rides in `given` on its way to the hub's
  // key store. Kept off the device either way, in a batch too (which the hub refuses).
  if (name === "ask.answer" && givesSecret(a.value)) return true;
  if (name === "ask.answer_many" && Array.isArray(a.answers) && a.answers.some((one) => !!one && typeof one === "object" && givesSecret((one as Record<string, unknown>).value))) return true;
  return SECRET_ARGS.some((k) => given(a, k));
}

/** Whether an answer's value carries a secret on its way to the hub's key store: `given` with `secret` or `saved`. */
export function givesSecret(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const set = (k: string) => v[k] !== undefined && v[k] !== null && v[k] !== "";
  return v.kind === "given" && (set("secret") || set("saved"));
}

export interface Waiting {
  /** Its order of making. */
  n: number;
  id: string;
  name: string;
  args: Json;
  expect?: Array<{ row: { kind: string; id: string }; rev: number }>;
  made: number;
}

/** What the first read gives. */
export interface First {
  member: string | null;
  have: Have;
  /** The last piece of each run held, the most lately touched first: the runs themselves are read when needed (`loadRuns`). */
  tails: Record<string, number>;
  rows: Array<[string, string, Row]>;
  outbox: Waiting[];
  /** The rows of each `FIRST` kind with a delta on the device (the other kinds' come with `loadRest`). */
  deltas: Map<string, Set<string>>;
  /** Threads whose row is held cut to what a list draws. */
  slim: string[];
  /** The way to this hub that last answered (`MultiLine`), dialled first and at once. */
  route?: LastRoute | null;
  /** The copy was kept by an engine started with `workingSet`: one started otherwise does not build on it. */
  workingSet?: boolean;
  /** What the copy holds is a working set (the hub said `working_set`), not every row: one taken from a hub without it does not build on it. */
  partial?: boolean;
  /** How many threads the last whole catch-up of a working set sent: what the copy may grow from. */
  wsSeedThreads?: number;
}

/** What the second read gives. */
export interface Rest {
  rows: Array<[string, string, Row]>;
  /** The rows of each kind read now with a delta on the device. */
  deltas?: Map<string, Set<string>>;
  /** Runs, from a disk that reads them all at the start (`IdbDisk` reads them one by one, `loadRuns`). */
  runs?: Run[];
}

export interface Delta {
  /** Kinds whose rows are written whole (`JSON` of every row), their deltas dropped. */
  wholes: Array<[string, string]>;
  /** Kinds that hold nothing now: base and deltas dropped. */
  emptied: string[];
  /** Deltas: a row as it is now, or undefined for a row gone. */
  rows: Map<Place, Row | undefined>;
  have: Have | null;
  member?: string;
  tails?: Record<string, number>;
  /** Threads whose row is held cut, when that changed. */
  slim?: string[];
  runs: Run[];
  runsGone: string[];
  /** Kept with `have`: the mode the copy was saved in (`First.workingSet`, `First.partial`). */
  workingSet?: boolean;
  partial?: boolean;
  wsSeedThreads?: number;
  /**
   * With a whole save: the commands waiting, written in place of those on the device, in the same transaction. A
   * database deleted or evicted under the page (`IdbDisk` refuses the next delta, so the engine saves whole) holds
   * none of the commands written to it before; without this, a relaunch would never send them.
   */
  outbox?: Waiting[];
}

/**
 * Where the copy is kept. The browser's database, or nothing. Every tab of
 * a browser opens the same database; one writes to it at a time (the engine
 * holds a lock named after `name`).
 */
export interface Disk {
  /** The database's name: the writer's lock is named after it. None: nothing is shared. */
  readonly name?: string;
  loadFirst(): Promise<First | null>;
  /** After `loadFirst`: the rest. */
  loadRest(): Promise<Rest>;
  /** The runs of these threads, as the last save left them (a thread with none is left out). */
  loadRuns?(threads: string[]): Promise<Run[]>;
  /** Keeps the way to the hub that last answered. */
  saveRoute?(route: LastRoute): Promise<void>;
  save(delta: Delta): Promise<void>;
  putCommand(command: Waiting): Promise<void>;
  dropCommand(n: number): Promise<void>;
  /** The commands waiting on the device, as the last writer left them. */
  loadOutbox(): Promise<Waiting[]>;
  /** Writes the commands waiting, in place of those there. */
  replaceOutbox(commands: Waiting[]): Promise<void>;
  /** Forget everything: another workspace, or the device was signed out. */
  clear(): Promise<void>;
  close(): void;
}

/** A disk that keeps nothing. */
export class NoDisk implements Disk {
  async loadFirst() {
    return null;
  }
  async loadRest() {
    return { rows: [], runs: [] };
  }
  async loadRuns() {
    return [];
  }
  async saveRoute() {}
  async save() {}
  async putCommand() {}
  async dropCommand() {}
  async loadOutbox() {
    return [];
  }
  async replaceOutbox() {}
  async clear() {}
  close() {}
}

/** A kind's deltas are folded into its base past this many. */
export function deltaMost(rowsOfKind: number): number {
  return Math.max(256, Math.ceil(rowsOfKind / 8));
}

const VERSION = 2;

/**
 * The kinds each collection held when the copy was saved, kept in the `have`
 * record itself (`held`), so the revisions and what they cover are written
 * as one. A copy saved while a collection held fewer kinds never took the
 * rows of the ones added since, though its revision passed them: that
 * collection is caught up from nothing, and the rest of the copy, and the
 * commands waiting, are kept.
 */
const HELD: Record<Collection, string> = Object.fromEntries(COLLECTIONS.map((c) => [c, KINDS[c].join(",")])) as Record<Collection, string>;

/**
 * What a copy saved before `held` was kept held: the kinds of today, but for
 * `plugin` in core, the one added since. So a copy from then catches up core
 * from nothing, and keeps its open threads and its threads.
 */
const BEFORE_HELD: Record<Collection, string> = { ...HELD, core: KINDS.core.filter((k) => k !== "plugin").join(",") };

/** The `have` record as saved: the revisions, and the kinds they cover. */
export type HaveSaved = Have & { held?: Partial<Record<Collection, string>> };

/** The revisions of a saved `have`, each collection whose kinds changed since it was saved from nothing. */
export function caughtUpFor(saved: HaveSaved): Have {
  const held = saved.held ?? BEFORE_HELD;
  const out: Have = { core: saved.core, open: saved.open, threads: saved.threads };
  for (const c of COLLECTIONS) if (held[c] !== HELD[c]) out[c] = 0;
  return out;
}

const STORES = ["base", "rows", "meta", "runs", "outbox"];

/**
 * How long opening the device's database may take. A browser can leave an open pending for good (another tab's old
 * connection that never steps aside, a database process wedged after the app was put away on iOS): past this, the open
 * fails, so the start goes on without the copy rather than wait on it ("Connecting…" for good).
 */
export const OPEN_TIMEOUT_MS = 5_000;
/** How long the launch's read (`loadFirst`) may take, opening included, before the start goes on without the copy. */
export const LOAD_FIRST_TIMEOUT_MS = 8_000;

/** Waits bounded by this disk (`IdbDisk`): left out, the defaults above. Tests make them short. */
export interface IdbDiskOptions {
  openTimeoutMs?: number;
  loadFirstTimeoutMs?: number;
}

/** The database did not answer in time (`OPEN_TIMEOUT_MS`, `LOAD_FIRST_TIMEOUT_MS`): opening again at once would wait as long again. */
export class DiskTimeout extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DiskTimeout";
  }
}

/** `p`, or a `DiskTimeout` once `ms` pass first. No bound when `ms` is not a positive number. */
function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  if (!(ms > 0) || !Number.isFinite(ms)) return p;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new DiskTimeout(`${what} took longer than ${ms} ms`)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

function done(req: IDBRequest): Promise<unknown> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Every read of one readonly transaction, as `Promise.all` of them: rejected the moment the transaction aborts or
 * fails, even with a read that never says so itself (a browser that aborts without failing each request).
 */
function readAll(tx: IDBTransaction, reads: Array<Promise<unknown>>): Promise<unknown[]> {
  const cut = new Promise<never>((_, reject) => {
    tx.onabort = () => reject(tx.error ?? new Error("the read was cut short"));
    tx.onerror = () => reject(tx.error ?? new Error("the read failed"));
  });
  return Promise.race([Promise.all(reads), cut]);
}

function finished(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("the save was cut short"));
  });
}

/**
 * Whether an error says the connection was closed under the page: `InvalidStateError` (a transaction on a closed
 * connection), or Safari's `UnknownError` when its database process was lost.
 */
export function connectionLost(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const { name, message } = e as { name?: unknown; message?: unknown };
  if (name === "InvalidStateError") return true;
  return name === "UnknownError" && /connection|lost|closed/i.test(typeof message === "string" ? message : "");
}

function range(kind: string): IDBKeyRange {
  return IDBKeyRange.bound(kind + SEP, kind + SEP + "\uffff");
}

/** The key ranges outside the closed intervals `held` (none of which overlap). */
function outside(held: Array<readonly [string, string]>): IDBKeyRange[] {
  const sorted = [...held].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  if (sorted.length === 0) return [IDBKeyRange.lowerBound("")];
  const out: IDBKeyRange[] = [IDBKeyRange.upperBound(sorted[0]![0], true)];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const from = sorted[i]![1];
    const to = sorted[i + 1]![0];
    if (from < to) out.push(IDBKeyRange.bound(from, to, true, true));
  }
  out.push(IDBKeyRange.lowerBound(sorted[sorted.length - 1]![1], true));
  return out;
}

/** The key ranges of the deltas store outside every `first` kind's: the deltas the second read takes. */
export function restDeltaRanges(first: readonly string[] = FIRST): IDBKeyRange[] {
  return outside(first.map((kind) => [kind + SEP, kind + SEP + "\uffff"] as const));
}

/** The key ranges of the bases store but the `first` kinds' own: the bases the second read takes. */
export function restBaseRanges(first: readonly string[] = FIRST): IDBKeyRange[] {
  return outside(first.map((kind) => [kind, kind] as const));
}

/** Deltas read as keys and values, by kind. */
function deltasOf(keys: string[], values: Array<Row | null>, into: Map<string, Map<string, Row | null>>) {
  for (let i = 0; i < keys.length; i++) {
    const [kind, key] = splitPlace(keys[i]!);
    let of = into.get(kind);
    if (!of) into.set(kind, (of = new Map()));
    of.set(key, values[i] ?? null);
  }
}

function deltaKeys(deltas: Map<string, Map<string, Row | null>>): Map<string, Set<string>> {
  return new Map([...deltas].map(([kind, of]) => [kind, new Set(of.keys())]));
}

/** A kind's base and its deltas, as rows. */
function rowsOf(kind: string, base: string | undefined, deltas: Map<string, Row | null> | undefined, out: Array<[string, string, Row]>) {
  const rows = new Map<string, Row>();
  if (base) for (const row of JSON.parse(base) as Row[]) rows.set(keyOf(kind, row), row);
  for (const [key, row] of deltas ?? []) {
    if (row === null) rows.delete(key);
    else rows.set(key, row);
  }
  for (const [key, row] of rows) out.push([kind, key, row]);
}

export class IdbDisk implements Disk {
  /** The connection: opened when first needed, and again after the browser closed it (`open`). */
  private db: Promise<IDBDatabase> | null = null;
  private readonly factory: IDBFactory;
  /** A connection was open once: a database made afresh after it was deleted or evicted under the page. */
  private hadConnection = false;
  /** The database was made afresh under this disk: the next save refuses, so the engine writes whole. */
  private wiped = false;
  /** `close` was called: nothing opens again. */
  private closed = false;
  private readonly openTimeoutMs: number;
  private readonly loadFirstTimeoutMs: number;

  readonly name: string;

  /** `name`: one database for each hub and device. */
  constructor(name: string, factory: IDBFactory = indexedDB, opts: IdbDiskOptions = {}) {
    this.name = name;
    this.factory = factory;
    this.openTimeoutMs = opts.openTimeoutMs ?? OPEN_TIMEOUT_MS;
    this.loadFirstTimeoutMs = opts.loadFirstTimeoutMs ?? LOAD_FIRST_TIMEOUT_MS;
    // Opened at once, as the first read follows. If this open fails, that read opens once more (`withDb`).
    this.open().catch(() => {});
  }

  /** The connection open now, or one being opened. One closed under the page, or that failed to open, is let go, so the next call opens afresh. */
  private open(): Promise<IDBDatabase> {
    if (this.closed) return Promise.reject(new Error("the device's database was closed"));
    if (this.db) return this.db;
    const pending: Promise<IDBDatabase> = new Promise((resolve, reject) => {
      // Settled once: by the open, its failure, a tab that blocks it, or the time it may take.
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const fail = (e: unknown) => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        reject(e);
      };
      const open = this.factory.open(`pill-sync:${this.name}`, VERSION);
      if (this.openTimeoutMs > 0 && Number.isFinite(this.openTimeoutMs)) {
        timer = setTimeout(() => fail(new DiskTimeout(`opening the device's database took longer than ${this.openTimeoutMs} ms`)), this.openTimeoutMs);
      }
      open.onupgradeneeded = (event: IDBVersionChangeEvent) => {
        // Made afresh after this disk had it open: deleted or evicted under the page.
        if (this.hadConnection && event.oldVersion === 0) this.wiped = true;
        // An older layout is not read: the copy is caught up from nothing.
        const db = open.result;
        for (const store of [...db.objectStoreNames]) db.deleteObjectStore(store);
        for (const store of STORES) db.createObjectStore(store);
      };
      open.onsuccess = () => {
        const db = open.result;
        // Opened after it was given up (timed out, blocked): closed at once, so no connection is left open unheld.
        if (settled) {
          try {
            db.close();
          } catch {
            /* already closed */
          }
          return;
        }
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        this.hadConnection = true;
        // Closed by the browser (the page put away, storage cleared): the next call opens again.
        db.onclose = () => {
          if (this.db === pending) this.db = null;
        };
        // Another tab opens a newer layout: this one steps aside rather than block it.
        db.onversionchange = () => {
          db.close();
          if (this.db === pending) this.db = null;
        };
        resolve(db);
      };
      open.onerror = () => fail(open.error ?? new Error("the device's database would not open"));
      // Another tab holds an older layout open and does not step aside: given up now, not waited on. Should it step
      // aside later, the open lands and is closed (above); the next use opens afresh.
      open.onblocked = () => fail(new Error("the device's database is held open by another tab"));
    });
    this.db = pending;
    pending.catch(() => {
      if (this.db === pending) this.db = null;
    });
    return pending;
  }

  /**
   * Runs `fn` on the connection. A connection that failed to open is opened once more. One closed under `fn` (its
   * error says so, or the connection was let go meanwhile) is opened again and `fn` tried once more: every use is one
   * transaction, all or nothing, so trying again is safe. Callers that meet the same closed connection share one new
   * one. After `close`, every call fails.
   */
  private async withDb<T>(fn: (db: IDBDatabase) => Promise<T>): Promise<T> {
    let pending = this.open();
    let db: IDBDatabase;
    try {
      db = await pending;
    } catch (e) {
      // An open that ran out of time is not tried again at once: it would wait as long again.
      if (e instanceof DiskTimeout) throw e;
      pending = this.open();
      db = await pending;
    }
    try {
      return await fn(db);
    } catch (e) {
      if (this.closed) throw e;
      if (this.db === pending && !connectionLost(e)) throw e;
      if (this.db === pending) this.db = null;
      try {
        db.close();
      } catch {
        /* already closed */
      }
      return fn(await this.open());
    }
  }

  /**
   * Bounded (`LOAD_FIRST_TIMEOUT_MS`, opening included): a database that does not answer in time fails the read, and
   * its connection is let go so the next use opens afresh. The engine starts without the copy then (`Engine.start`),
   * and dials: the hub's catch-up draws the screen, and the device's outbox is read again later (`tryAdopt`).
   */
  async loadFirst(): Promise<First | null> {
    try {
      return await within(this.readFirst(), this.loadFirstTimeoutMs, "reading the device's copy");
    } catch (e) {
      if (e instanceof DiskTimeout) this.letGo();
      throw e;
    }
  }

  /** Lets go of the connection held now, or being opened (closed once it opens): the next use opens afresh. */
  private letGo(): void {
    const db = this.db;
    if (!db) return;
    this.db = null;
    void db.then(
      (db) => {
        try {
          db.close();
        } catch {
          /* already closed */
        }
      },
      () => {},
    );
  }

  private readFirst(): Promise<First | null> {
    return this.withDb(async (db) => {
      const tx = db.transaction(STORES, "readonly");
      const base = tx.objectStore("base");
      const deltaStore = tx.objectStore("rows");
      const meta = tx.objectStore("meta");
      // Only the `FIRST` kinds' deltas, by key range: the other kinds' are the second read's, and read only there.
      const [fullHave, member, tails, slim, route, workingSet, partialKept, wsHave, wsSeedThreads, outbox, anyDelta, ...read] = (await readAll(tx, [
        done(meta.get("have")),
        done(meta.get("member")),
        done(meta.get("tails")),
        done(meta.get("slim")),
        done(meta.get("route")),
        done(meta.get("workingSet")),
        done(meta.get("partial")),
        done(meta.get("wsHave")),
        done(meta.get("wsSeedThreads")),
        done(tx.objectStore("outbox").getAll()),
        done(deltaStore.getAllKeys(null, 1)),
        ...FIRST.map((kind) => done(base.get(kind))),
        ...FIRST.flatMap((kind) => [done(deltaStore.getAllKeys(range(kind))), done(deltaStore.getAll(range(kind)))]),
      ])) as [HaveSaved | undefined, string | undefined, Record<string, number> | undefined, string[] | undefined, LastRoute | undefined, boolean | undefined, boolean | undefined, HaveSaved | undefined, number | undefined, Waiting[], string[], ...unknown[]];
      // A working set's revisions are kept apart (`wsHave`): a client from before working sets finds none, and takes
      // everything afresh rather than build on a copy that is not every row. Both kept: such a client wrote `have`
      // after a rollback, over every row; that copy is every row again, and is built on as one.
      const partial = partialKept === true && !(fullHave !== undefined && wsHave !== undefined);
      const have = partial ? (wsHave ?? fullHave) : fullHave;
      const bases = read.slice(0, FIRST.length) as Array<string | undefined>;
      if (!have && anyDelta.length === 0 && outbox.length === 0 && bases.every((b) => b === undefined)) return null;
      const deltas = new Map<string, Map<string, Row | null>>();
      FIRST.forEach((_, n) => deltasOf(read[FIRST.length + 2 * n] as string[], read[FIRST.length + 2 * n + 1] as Array<Row | null>, deltas));
      const rows: Array<[string, string, Row]> = [];
      FIRST.forEach((kind, n) => rowsOf(kind, bases[n], deltas.get(kind), rows));
      outbox.sort((a, b) => a.n - b.n);
      return {
        member: member ?? null,
        have: have ? caughtUpFor(have) : { core: 0, open: 0, threads: 0 },
        tails: tails ?? {},
        rows,
        outbox,
        deltas: deltaKeys(deltas),
        slim: slim ?? [],
        route: isLastRoute(route) ? route : null,
        workingSet: workingSet === true,
        partial,
        ...(typeof wsSeedThreads === "number" ? { wsSeedThreads } : {}),
      };
    });
  }

  async loadRest(): Promise<Rest> {
    return this.withDb(async (db) => {
      const tx = db.transaction(["base", "rows"], "readonly");
      const base = tx.objectStore("base");
      const deltaStore = tx.objectStore("rows");
      // Only the bases and deltas outside the `FIRST` kinds, by key range: the thread index's base, the largest by
      // far, is never read twice.
      const bases = restBaseRanges();
      const ranges = restDeltaRanges();
      const read = (await readAll(tx, [
        ...bases.flatMap((r) => [done(base.getAllKeys(r)), done(base.getAll(r))]),
        ...ranges.flatMap((r) => [done(deltaStore.getAllKeys(r)), done(deltaStore.getAll(r))]),
      ])) as unknown[];
      const kinds: string[] = [];
      const texts: Array<string | undefined> = [];
      bases.forEach((_, n) => {
        kinds.push(...(read[2 * n] as string[]));
        texts.push(...(read[2 * n + 1] as string[]));
      });
      const deltas = new Map<string, Map<string, Row | null>>();
      const at = 2 * bases.length;
      ranges.forEach((_, n) => deltasOf(read[at + 2 * n] as string[], read[at + 2 * n + 1] as Array<Row | null>, deltas));
      const rows: Array<[string, string, Row]> = [];
      kinds.forEach((kind, n) => rowsOf(kind, texts[n], deltas.get(kind), rows));
      for (const [kind, of] of deltas) if (!kinds.includes(kind)) rowsOf(kind, undefined, of, rows);
      return { rows, deltas: deltaKeys(deltas) };
    });
  }

  async loadRuns(threads: string[]): Promise<Run[]> {
    if (threads.length === 0) return [];
    return this.withDb(async (db) => {
      const tx = db.transaction("runs", "readonly");
      const runs = tx.objectStore("runs");
      const got = (await Promise.all(threads.map((t) => done(runs.get(t))))) as Array<Run | undefined>;
      return got.filter((r): r is Run => r !== undefined);
    });
  }

  async saveRoute(route: LastRoute): Promise<void> {
    return this.withDb(async (db) => {
      const tx = db.transaction("meta", "readwrite");
      tx.objectStore("meta").put(route, "route");
      await finished(tx);
    });
  }

  async save(delta: Delta): Promise<void> {
    return this.withDb(async (db) => {
      if (this.wiped) {
        // The database was made afresh under this disk: a delta written now would say revisions over rows it lacks.
        this.wiped = false;
        throw new Error("the device's database was made afresh: the copy is saved whole next");
      }
      const tx = db.transaction(delta.outbox ? ["base", "rows", "meta", "runs", "outbox"] : ["base", "rows", "meta", "runs"], "readwrite");
      const base = tx.objectStore("base");
      const rows = tx.objectStore("rows");
      for (const kind of delta.emptied) {
        base.delete(kind);
        rows.delete(range(kind));
      }
      for (const [kind, text] of delta.wholes) {
        base.put(text, kind);
        rows.delete(range(kind));
      }
      for (const [place, row] of delta.rows) rows.put(row ?? null, place);
      const meta = tx.objectStore("meta");
      if (delta.have) {
        const kept = delta.partial === true ? "wsHave" : "have";
        meta.put({ ...delta.have, held: HELD } satisfies HaveSaved, kept);
        meta.delete(kept === "have" ? "wsHave" : "have");
      }
      if (delta.member) meta.put(delta.member, "member");
      if (delta.tails) meta.put(delta.tails, "tails");
      if (delta.slim) meta.put(delta.slim, "slim");
      if (delta.workingSet !== undefined) meta.put(delta.workingSet, "workingSet");
      if (delta.partial !== undefined) meta.put(delta.partial, "partial");
      if (delta.wsSeedThreads !== undefined) meta.put(delta.wsSeedThreads, "wsSeedThreads");
      const runs = tx.objectStore("runs");
      for (const run of delta.runs) runs.put(run, run.thread);
      for (const thread of delta.runsGone) runs.delete(thread);
      if (delta.outbox) {
        const outbox = tx.objectStore("outbox");
        outbox.clear();
        for (const command of delta.outbox) if (!keptOffDevice(command.name, command.args)) outbox.put(command, command.n);
      }
      await finished(tx);
    });
  }

  async putCommand(command: Waiting): Promise<void> {
    if (keptOffDevice(command.name, command.args)) return;
    return this.withDb(async (db) => {
      const tx = db.transaction("outbox", "readwrite");
      tx.objectStore("outbox").put(command, command.n);
      await finished(tx);
    });
  }

  async dropCommand(n: number): Promise<void> {
    return this.withDb(async (db) => {
      const tx = db.transaction("outbox", "readwrite");
      tx.objectStore("outbox").delete(n);
      await finished(tx);
    });
  }

  async loadOutbox(): Promise<Waiting[]> {
    return this.withDb(async (db) => {
      const tx = db.transaction("outbox", "readonly");
      const all = (await done(tx.objectStore("outbox").getAll())) as Waiting[];
      return all.sort((a, b) => a.n - b.n);
    });
  }

  async replaceOutbox(commands: Waiting[]): Promise<void> {
    return this.withDb(async (db) => {
      const tx = db.transaction("outbox", "readwrite");
      const outbox = tx.objectStore("outbox");
      outbox.clear();
      for (const command of commands) if (!keptOffDevice(command.name, command.args)) outbox.put(command, command.n);
      await finished(tx);
    });
  }

  async clear(): Promise<void> {
    return this.withDb(async (db) => {
      const tx = db.transaction(STORES, "readwrite");
      for (const store of STORES) tx.objectStore(store).clear();
      await finished(tx);
      // Emptied on purpose: whatever is saved next describes what it holds.
      this.wiped = false;
    });
  }

  close(): void {
    this.closed = true;
    const db = this.db;
    this.db = null;
    void db?.then(
      (db) => db.close(),
      () => {},
    );
  }
}
