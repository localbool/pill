// Lists over the copy, described as data so a page can ask the worker for
// one: rows of one kind, those whose fields equal some values, in an order.
// A list wakes its subscribers only when its membership or its order
// changes; a change to a member row wakes that row's subscribers alone.

import type { Json, Row } from "./frames.js";

export interface ListSpec {
  kind: string;
  /** Fields (a dotted path reaches inside) and the values they must equal. */
  where?: Record<string, Json>;
  /** Fields to order by, the first deciding most. */
  order?: Array<{ field: string; desc?: boolean }>;
  /** At most this many, from the start of the order. */
  limit?: number;
}

/**
 * How a list of threads is ordered: pinned, then the member's order (`rank`), then the last one bumped (`bumped_rev`:
 * made, moved here, or written in by a member), then newest first. Never by what an agent or the hub does in it. The
 * hub's copy orders its pages the same (`ThreadFacts::listed_order`).
 */
const THREAD_ORDER: NonNullable<ListSpec["order"]> = [
  { field: "pinned", desc: true },
  { field: "rank" },
  { field: "bumped_rev", desc: true },
  { field: "created_rev", desc: true },
];

/** The lists a screen asks for first. */
export const LISTS = {
  /**
   * A project's discussions in the member's own order, which nothing but the member changes: pinned ones first, then
   * the ones not placed (`rank` empty, a list puts an empty field before any value), the last one bumped first, so a
   * new discussion shows on top of the unpinned until the member places it; then the ones placed (`thread.reorder`),
   * in that order. A member's new message in an unpinned one puts it on top, letting go of its place; an agent's
   * message or a turn never moves one. Its Hive is `project.hive`.
   */
  discussions(project: string): ListSpec {
    return { kind: "thread", where: { project }, order: THREAD_ORDER };
  },
  /** Threads outside any project, in the member's own order, as a project's discussions are. */
  threads(): ListSpec {
    return { kind: "thread", where: { project: null }, order: THREAD_ORDER };
  },
  /**
   * Every open ask (one member: every ask is theirs), the newest to reach the member first: by when it last reached
   * their Inbox (`surfaced_at`, kept by the hub: raised to them, passed on by Hive, released as its project resumed, or
   * opened again), then when it was raised, then the newest made. A row an older hub wrote has no `surfaced_at` and
   * sorts below every one that has, by `raised.at`.
   */
  asks(): ListSpec {
    return { kind: "ask", order: [{ field: "surfaced_at", desc: true }, { field: "raised.at", desc: true }, { field: "created_rev", desc: true }] };
  },
  /** The queue: whoever a person waits on first, then by when they entered. */
  queue(): ListSpec {
    return {
      kind: "queue_entry",
      order: [{ field: "person_waiting", desc: true }, { field: "run_next" }, { field: "entered_at" }],
    };
  },
  /** A project's wiki pages, by slug; archived ones too (each row says). */
  wiki(project: string): ListSpec {
    return { kind: "wiki_page", where: { project }, order: [{ field: "slug" }] };
  },
  /** A contact's own wiki pages (the owner's `You` included), by slug; archived ones too. A group holds none. */
  contactWiki(contact: string): ListSpec {
    return { kind: "wiki_page", where: { contact }, order: [{ field: "slug" }] };
  },
  /** A project's open items. */
  items(project: string): ListSpec {
    return { kind: "item", where: { project }, order: [{ field: "rank" }, { field: "created_rev" }] };
  },
};

export function specKey(spec: ListSpec): string {
  return JSON.stringify([spec.kind, spec.where ?? null, spec.order ?? null, spec.limit ?? null]);
}

function field(row: Row, path: string): Json | undefined {
  if (!path.includes(".")) return row[path];
  let at: Json | undefined = row;
  for (const part of path.split(".")) {
    if (!at || typeof at !== "object" || Array.isArray(at)) return undefined;
    at = (at as Row)[part];
  }
  return at;
}

function same(a: Json | undefined, b: Json): boolean {
  if (b === null) return a === null || a === undefined;
  if (typeof b !== "object") return a === b;
  return JSON.stringify(a) === JSON.stringify(b);
}

export function matches(spec: ListSpec, row: Row): boolean {
  if (!spec.where) return true;
  for (const [path, want] of Object.entries(spec.where)) if (!same(field(row, path), want)) return false;
  return true;
}

function rank(v: Json | undefined): [number, number | string] {
  // `false` reads as an empty field: a row written without a flag sorts with the ones that hold it off.
  if (v === undefined || v === null || v === false) return [0, 0];
  if (typeof v === "number") return [1, v];
  if (typeof v === "boolean") return [1, v ? 1 : 0];
  if (typeof v === "string") return [2, v];
  return [3, JSON.stringify(v)];
}

export function comparer(spec: ListSpec): (a: [string, Row], b: [string, Row]) => number {
  const order = spec.order ?? [];
  return (a, b) => {
    for (const { field: f, desc } of order) {
      const [ka, va] = rank(field(a[1], f));
      const [kb, vb] = rank(field(b[1], f));
      let c = ka - kb;
      if (c === 0 && va !== vb) c = va < vb ? -1 : 1;
      if (c !== 0) return desc ? -c : c;
    }
    return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
  };
}

/** The fields an order reads: a member row that changes only elsewhere does not move. */
export function orderFields(spec: ListSpec): string[] {
  return (spec.order ?? []).map((o) => o.field);
}

/** A list held in the worker: its members and their order. */
export class List {
  readonly spec: ListSpec;
  readonly key: string;
  private members = new Map<string, Row>();
  keys: string[] = [];
  private keySet: Set<string> | null = null;
  private readonly orderBy: string[];

  constructor(spec: ListSpec, rows: Iterable<[string, Row]>) {
    this.spec = spec;
    this.key = specKey(spec);
    this.orderBy = orderFields(spec);
    for (const [key, row] of rows) if (matches(spec, row)) this.members.set(key, row);
    this.keys = this.sorted();
  }

  /** Whether a key is in the list (within its limit). */
  has(key: string): boolean {
    if (!this.keySet) this.keySet = new Set(this.keys);
    return this.keySet.has(key);
  }

  /** A member's row as the list holds it. */
  row(key: string): Row | undefined {
    return this.members.get(key);
  }

  /**
   * The members in order. Each member's order fields are read and ranked once, not at every comparison: a catch-up
   * that hands a list thousands of rows at once sorts them in one pass.
   */
  private sorted(): string[] {
    const order = this.spec.order ?? [];
    const ranked = [...this.members.entries()].map(([key, row]) => ({ key, ranks: order.map((o) => rank(field(row, o.field))) }));
    ranked.sort((a, b) => {
      for (let i = 0; i < order.length; i++) {
        const [ka, va] = a.ranks[i]!;
        const [kb, vb] = b.ranks[i]!;
        let c = ka - kb;
        if (c === 0 && va !== vb) c = va < vb ? -1 : 1;
        if (c !== 0) return order[i]!.desc ? -c : c;
      }
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    });
    const all = ranked.map((r) => r.key);
    return this.spec.limit !== undefined ? all.slice(0, this.spec.limit) : all;
  }

  /**
   * Rows of the list's kind changed (`undefined`: gone). Returns whether
   * the list's membership or order changed.
   */
  update(changed: Iterable<[string, Row | undefined]>): boolean {
    let moved = false;
    for (const [key, row] of changed) {
      const had = this.members.get(key);
      if (row && matches(this.spec, row)) {
        this.members.set(key, row);
        if (!had) moved = true;
        else if (!moved) for (const f of this.orderBy) if (!same(field(had, f), field(row, f) ?? null)) moved = true;
      } else if (had) {
        this.members.delete(key);
        moved = true;
      }
    }
    if (!moved) return false;
    const keys = this.sorted();
    if (keys.length === this.keys.length && keys.every((k, i) => k === this.keys[i])) return false;
    this.keys = keys;
    this.keySet = null;
    return true;
  }
}

/** A row cut to some fields (dotted paths reach inside; the path is the key). */
export function pick(row: Row, fields: string[]): Row {
  const out: Row = {};
  for (const f of fields) {
    const v = field(row, f);
    if (v !== undefined) out[f] = v;
  }
  return out;
}
