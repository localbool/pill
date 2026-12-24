// The app's side of a View's bridge (Sidebar Pages S4, Surface 3): the `HostApi` the S3 runtime (`mountPage`) answers a
// View's calls through, each as the member viewing it.
//
// Every read a View makes of Pill goes through the hub, under the View's own sight (`sidebar_page.call`: `record.rows`
// for `pill.data`, `files.list_on_node` / `files.read_from_node` for `pill.files`), never from the device's copy. The
// device's copy holds the member's own sidebar (their Views and pinned Deliverables, every scope's), and a View must
// never be handed that (#19528 Note 4): the bridge strips pins from `sidebar_page.list` (`without_pins`), and this host
// never reads or sends the sidebar model at all. A test holds this file to it (`sidebar-views-s4-host.test.mjs`): no
// import of the views list, no `postMessage` of its own (the runtime's channel is the only wire into the frame).

import type { HostApi, MenuItem, ConfirmOpts, SelectOpts, OpenTarget, DataQuery, DiscussBrief } from "../sidebar-pages/types";
import { read, send, the } from "../sync";
import { toast } from "../kit/Toast";
import { saveFileData } from "../files/download";
import { copyText } from "../clipboard";
import { makeContracts, type Contracts, type MutationConfirm, type MutationPrompt } from "./contracts";

/** How often a followed dataset or rows feed is read again while the View is open (never faster than the hub keeps). */
export const FOLLOW_MS = 15_000;

/** What the host is told of the View it serves: never the sidebar, only this View. */
export interface HostView {
  id: string;
  version: number;
}

export interface HostDeps {
  view: () => HostView;
  route: {
    get(): Record<string, string>;
    set(params: Record<string, string>): void;
    subscribe(emit: (params: Record<string, string>) => void): () => void;
  };
  menu(items: MenuItem[]): Promise<string | null>;
  confirm(opts: ConfirmOpts): Promise<boolean>;
  select(opts: SelectOpts): Promise<unknown>;
  open(target: OpenTarget): void;
  /**
   * A new discussion about what the View shows (`pill.discuss`): the screen opens Pill's own New discussion on the
   * View's project with the brief above the composer, never sent. Left out, a View that asks is told the host offers none.
   */
  discuss?(brief: DiscussBrief): void;
  /** An action its machine's owner has not approved yet was asked to run: the host shows its approval prompt. */
  needsApproval?(action: string): void;
  /** Stops every feed when the View is let go. */
  onStop?(stop: () => void): void;
  /**
   * The viewing member's own sign-ins for this View (`pill.auth`, Sidebar Pages S5b): the host's sheet from
   * `createHostAuth`, built by the screen for this View alone. Left out, a View that asks for a sign-in is told the host
   * keeps none.
   */
  auth?: HostApi["auth"];
  /**
   * The View's Data Contract slots (F2): handed to the screen once, so it opens the lease when it mounts a View that
   * declares slots (`prime`). The lease is let go with every feed when the View is let go (`onStop`).
   */
  onContracts?(contracts: Contracts): void;
  /** Whether this hub offers Data Contract slots (`view_data_contracts`); off, `pill.contract` is `unavailable`. Left out: on. */
  contractsEnabled?(): boolean;
  /**
   * The host's own sheet for a write to a slot (F3): what the hub prepared, before and after, approved there or not at
   * all. Never the frame's `confirm`. Left out, every write is `denied`.
   */
  mutation?(c: MutationConfirm): MutationPrompt;
}

/** A refusal that names the action's missing approval (`sidebar_page.action_approve`). */
export const notApproved = (why: unknown): boolean => /not approved to run|approves what runs there/i.test(String((why as { message?: string })?.message ?? why ?? ""));

/** The most pages and rows one `pill.data` read gathers. */
export const DATA_PAGES_MOST = 5;
export const DATA_ROWS_MOST = 1000;

/**
 * What a `record.rows` answer holds under the bridge's own envelope: `sidebar_page.call` answers a read
 * `{ tool, read: true, answer }`, and an `answer` with none of a read's own keys is unwrapped whether `read` is said or not.
 */
function readOf(answer: unknown): unknown {
  const a = answer as { rows?: unknown; entries?: unknown; items?: unknown; answer?: unknown } | null;
  if (a && typeof a === "object" && !Array.isArray(a) && "answer" in a && a.rows === undefined && a.entries === undefined && a.items === undefined) return a.answer;
  return answer;
}

/** The cursor to the next page of a (bridged) `record.rows` answer, if there is one. */
export function nextCursorOf(answer: unknown): string | null {
  const inner = readOf(answer);
  const next = inner && typeof inner === "object" && !Array.isArray(inner) ? (inner as { next_cursor?: unknown }).next_cursor : null;
  return typeof next === "string" && next ? next : null;
}

/**
 * The rows of a `record.rows` answer, whatever it wraps them in: the bridge's own envelope first (see `readOf`), then
 * the read's (`{ rows | entries | items }`, or a bare list).
 */
export function rowsOf(answer: unknown): Record<string, unknown>[] {
  const a = readOf(answer) as { rows?: unknown; entries?: unknown; items?: unknown } | unknown[] | null;
  const list = Array.isArray(a) ? a : (a?.rows ?? a?.entries ?? a?.items ?? []);
  return Array.isArray(list) ? (list.filter((r) => r && typeof r === "object") as Record<string, unknown>[]) : [];
}

const get = (row: Record<string, unknown>, path: string): unknown => path.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), row);

/** A View's query over rows read: equal fields, then the sort (`-field` descending), then the limit. */
export function query(rows: Record<string, unknown>[], q: DataQuery): Record<string, unknown>[] {
  let out = rows;
  if (q.filter) {
    const f = Object.entries(q.filter);
    out = out.filter((r) => f.every(([k, v]) => {
      const at = get(r, k);
      return Array.isArray(v) ? v.includes(at as never) : at === v;
    }));
  }
  const sorts = q.sort === undefined ? [] : Array.isArray(q.sort) ? q.sort : [q.sort];
  if (sorts.length) {
    out = [...out].sort((a, b) => {
      for (const s of sorts) {
        const desc = s.startsWith("-");
        const k = desc ? s.slice(1) : s;
        const [x, y] = [get(a, k), get(b, k)];
        if (x === y) continue;
        const c = x === undefined || x === null ? -1 : y === undefined || y === null ? 1 : x < y ? -1 : 1;
        return desc ? -c : c;
      }
      return 0;
    });
  }
  return typeof q.limit === "number" ? out.slice(0, Math.max(0, q.limit)) : out;
}

/** The collections a View reads through `pill.data`, as the hub's `record.rows` names them. */
export const COLLECTIONS: readonly string[] = ["projects", "outcomes", "items", "asks", "roles", "playbooks", "rules", "routines", "places", "pages", "notices", "threads", "decisions", "members"];

/** A CSV the View exported, saved by the browser as a download. */
function saveCsv(filename: string, csv: string): void {
  void saveFileData({ data: new Blob([csv], { type: "text/csv;charset=utf-8" }), name: filename, mime: "text/csv;charset=utf-8" });
}

/**
 * Whether the app's page holds a tap or a key press now (`navigator.userActivation`): a View's copy is made only in
 * the moment a person asked for it, as the browser's own clipboard rule would hold the View to. A tap in the View's
 * frame counts here too (activation reaches every frame above it). A browser that does not say is taken as active.
 */
export function userActive(): boolean {
  const ua = (globalThis.navigator as { userActivation?: { isActive?: boolean } } | undefined)?.userActivation;
  return !ua || ua.isActive === true;
}

/** The host for one mounted View. */
export function makeHost(d: HostDeps): HostApi {
  const page = () => d.view().id;
  const call = (tool: string, args: Record<string, unknown>) => read("sidebar_page.call", { page: page(), version: d.view().version, tool, args });
  const stops: Array<() => void> = [];
  const keep = (stop: () => void) => {
    stops.push(stop);
    return stop;
  };
  d.onStop?.(() => {
    for (const s of stops.splice(0)) s();
  });
  /** Reads `fetch` now and again every `FOLLOW_MS` while the page shows, emitting what changed. */
  const follow = (fetch: () => Promise<unknown>, emit: (v: unknown) => void): (() => void) => {
    let last = "";
    let gone = false;
    const tick = async () => {
      if (gone || (typeof document !== "undefined" && document.visibilityState === "hidden")) return;
      try {
        const v = await fetch();
        const said = JSON.stringify(v);
        if (!gone && said !== last) {
          last = said;
          emit(v);
        }
      } catch {
        // A read that failed is tried again on the next tick: the View keeps what it had.
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), FOLLOW_MS);
    return keep(() => {
      gone = true;
      clearInterval(timer);
    });
  };
  const rows = async (collection: string, q: DataQuery) => {
    if (!COLLECTIONS.includes(collection)) throw new Error(`pill.data reads ${COLLECTIONS.join(", ")}`);
    // A View's read is answered a page at a time (a few kilobytes): follow `next_cursor` to at most
    // DATA_PAGES_MOST pages or DATA_ROWS_MOST rows, then filter, sort and limit over all of them.
    const all: Record<string, unknown>[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < DATA_PAGES_MOST && all.length < DATA_ROWS_MOST; page++) {
      const answer = await call("record.rows", { collection, limit: DATA_ROWS_MOST - all.length, ...(cursor ? { cursor } : {}) });
      all.push(...rowsOf(answer));
      cursor = nextCursorOf(answer);
      if (!cursor) break;
    }
    return query(all.slice(0, DATA_ROWS_MOST), q);
  };
  const dataset = (name: string) => read("sidebar_page.dataset_get", { page: page(), name });
  // Under the version the frame shows (`d.view().version`, the mounted one), never the live row's.
  // A reconnect tells every slot followed `reset` (the hub's `seq` is per process: a gap is never told).
  const contracts = makeContracts({
    page,
    version: () => d.view().version,
    ...(d.contractsEnabled ? { enabled: () => d.contractsEnabled!() } : {}),
    read: (name, args) => read(name, args),
    onChanged: (fn) => the().onViewContractChanged(fn),
    onLineOpen: (fn) => the().onLineOpen?.(fn) ?? (() => {}),
    ...(d.mutation ? { mutation: (c: MutationConfirm) => d.mutation!(c) } : {}),
  });
  keep(() => contracts.close());
  d.onContracts?.(contracts);

  return {
    ...(d.auth ? { auth: d.auth } : {}),
    call: (tool, args) => call(tool, args),
    data: {
      list: (collection, q) => rows(collection, q),
      subscribe: (collection, q, emit) => follow(() => rows(collection, q), emit),
    },
    files: {
      list: (node, path) => call("files.list_on_node", { node, path }),
      read: (node, path) => call("files.read_from_node", { node, path }),
    },
    actions: {
      cached: (name) => dataset(name),
      run: async (name, args) => {
        try {
          return await read("sidebar_page.action_run", { page: page(), action: name, args });
        } catch (e) {
          if (notApproved(e)) d.needsApproval?.(name);
          throw e;
        }
      },
      subscribe: (name, emit) => follow(() => dataset(name), emit),
    },
    store: {
      get: (key, opts) => read("sidebar_page.store_get", { page: page(), key, ...(opts?.scope && opts.scope !== "page" ? { scope: opts.scope } : {}) }),
      set: async (key, value, opts) => {
        const a = (await send("sidebar_page.store_set", { page: page(), key, value: value === undefined ? null : value, ...(opts.expectedRev !== undefined ? { expected_rev: opts.expectedRev } : {}), ...(opts.scope && opts.scope !== "page" ? { scope: opts.scope } : {}) }).answer) as { ok: boolean; reason?: unknown; output?: unknown };
        if (!a.ok) throw new Error(String(a.reason ?? "not saved"));
        return a.output ?? null;
      },
      delete: async (key, opts) => {
        const a = (await send("sidebar_page.store_set", { page: page(), key, value: null, ...(opts?.scope && opts.scope !== "page" ? { scope: opts.scope } : {}) }).answer) as { ok: boolean; reason?: unknown };
        if (!a.ok) throw new Error(String(a.reason ?? "not removed"));
        return null;
      },
      subscribe: (emit, opts) => {
        const want = opts?.scope ?? "page";
        // Another device's change to this View's store, as the hub passes it on: only this View's, only the scope asked.
        return keep(the().onSidebarPageStoreChanged((c) => c.page === page() && (c.scope ?? "page") === want && emit(c)));
      },
    },
    contract: {
      call: (slot, op, input, opts) => contracts.call(slot, op, input, opts),
      subscribe: (slot, emit) => keep(contracts.subscribe(slot, emit)),
    },
    export: { csv: ({ filename, csv }) => saveCsv(filename, csv) },
    // The frame's opaque origin never reaches `navigator.clipboard`: the app copies it, its own way wherever it runs (the
    // Clipboard API, else a selection where there is none: a hub over plain http, a webview that refuses it).
    // Only in the moment of a tap or a key press (`userActive`): a View never fills the clipboard on its own.
    clipboard: { write: (text) => (userActive() ? copyText(text) : Promise.resolve(false)) },
    route: { get: () => d.route.get(), set: (p) => d.route.set(p), subscribe: (emit) => keep(d.route.subscribe(emit)) },
    open: (target) => d.open(target),
    menu: (items) => d.menu(items),
    confirm: (opts) => d.confirm(opts),
    select: (opts) => d.select(opts),
    toast: (message, action) => {
      toast(message);
      return action ? null : null;
    },
    ...(d.discuss
      ? {
          // Only in the moment of a tap or a key press (`userActive`), as the clipboard: a View never opens a
          // discussion on its own. Refused otherwise, so the View can say why nothing opened.
          discuss: (brief: DiscussBrief) => {
            if (!userActive()) throw new Error("pill.discuss opens a discussion only from a tap or a key press in the View");
            d.discuss!(brief);
            return null;
          },
        }
      : {}),
  };
}
