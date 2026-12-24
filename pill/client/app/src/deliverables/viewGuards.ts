// The Deliverable View's guards, pure so the tests run them in Node: the order of reads, which
// read may land; the re-mint guard, where a fresh address lands only on the drawn value and
// address it was minted for, a local copy it cannot land let go; `mintLands`, where the main and Compare
// mints land only while the View is alive and theirs is the newest mint; and `replaceBefore`, where Compare's other
// side, replaced or cleared, lets go of the local copy it drew; `machineAway`, the one classifier of a machine away that
// a card's words (`loadReason`) and its reading again (`cardWaits`) share; and `machinesUp` / `cardBack`, the card's
// edge on the hub's health, which reads again once its machine is back.

import { nodeOnline } from "../files/explorer";

/**
 * The order reads land in: a read applies only when it was asked after the newest one applied, so a slow read still
 * lands while a newer one is in flight (a timer's read, a save's), but never over what a newer read already applied,
 * nor over a start-over (`reset`, another file).
 */
export interface ReadOrder {
  /** A new read: its turn. */
  ask(): number;
  /** Whether a read asked at `turn` may land now. */
  current(turn: number): boolean;
  /** A read asked at `turn` landed. */
  applied(turn: number): void;
  /** Start over: every read asked so far is dropped when it lands. */
  reset(): void;
}

export function readOrder(): ReadOrder {
  let asked = 0;
  let applied = 0;
  return {
    ask: () => ++asked,
    current: (turn) => turn > applied,
    applied: (turn) => {
      if (turn > applied) applied = turn;
    },
    reset: () => {
      applied = ++asked;
    },
  };
}

/** What the View draws, as `remintShown` needs it: the record and revision it was minted for, and its address. */
export interface ShownAt<R extends { id: string }, A extends { url: string; local: boolean }> {
  key: string;
  revision: R | null;
  address: A;
}

/**
 * Whether two drawn values are the same thing: the same key and the same revision id. A read again sets a new object
 * (and a new revision object) with the same ids every `REREAD_MS`; that is still what was drawn.
 */
export function sameShown<R extends { id: string }, A extends { url: string; local: boolean }>(a: ShownAt<R, A> | null | undefined, b: ShownAt<R, A> | null | undefined): boolean {
  if (!a || !b) return false;
  return a.key === b.key && (a.revision?.id ?? null) === (b.revision?.id ?? null);
}

/**
 * A fresh address for what is drawn when the one it has ran out: it lands while the same key and
 * revision are still drawn, over the newest drawn value (a read again's revision kept), and is dropped once the View
 * draws another file or revision. Bytes held on this device are never minted again.
 *
 * It replaces only the address it was minted to replace: when another mint already drew a new one for the same key and
 * revision (a held local copy, perhaps), that one is fresher and kept, and its address is returned. So no address this
 * replaces is ever held here, and nothing drawn leaks. A `read` that answers `null` (the View is gone) drops it too.
 */
export async function remintShown<R extends { id: string }, A extends { url: string; local: boolean; stream?: boolean }>(io: {
  read(): ShownAt<R, A> | null;
  write(next: ShownAt<R, A>): void;
  mint(revision: R | null): Promise<A>;
  hold(a: A): A;
  drop(url: string): void;
}): Promise<string | null> {
  const v = io.read();
  // A stream over pill.link (`stream`: this machine's media proxy, the page's stream worker) is minted again like a
  // ticket: its proxy may have come back on another port (iOS after a suspend). Held bytes never are.
  if (!v || (v.address.local && !v.address.stream)) return null;
  const a = await io.mint(v.revision);
  const now = io.read();
  if (!now || !sameShown(now, v)) {
    if (a.local) io.drop(a.url);
    return null;
  }
  if (now.address.url !== v.address.url) {
    if (a.local && a.url !== now.address.url) io.drop(a.url);
    return now.address.url;
  }
  io.write({ ...now, address: io.hold(a) });
  // The stream it replaced is let go: taken off the held list, unregistered from its proxy, its source closed.
  if (v.address.local && v.address.url !== a.url) io.drop(v.address.url);
  return a.url;
}

/**
 * Whether a mint that landed may land: only while the View is alive and no newer mint was asked for the
 * same side (`current`). One that may not has its local copy let go here, so its caller holds nothing in a list the View
 * already let go of, draws nothing and tells the host nothing.
 */
export function mintLands<A extends { url: string; local: boolean }>(a: A, current: boolean, drop: (url: string) => void): boolean {
  if (current) return true;
  if (a.local) drop(a.url);
  return false;
}

/**
 * Compare's other side set anew, or cleared (`next` null): the address it drew until now is let go once it is no longer
 * drawn, never held until the View is gone. `release` lets go only bytes held here; a ticket is left alone.
 */
export function replaceBefore<T extends { fileUrl: string }>(io: { read(): T | null; write(next: T | null): void; release(url: string): void }, next: T | null): void {
  const was = io.read();
  io.write(next);
  if (was && was.fileUrl !== next?.fileUrl) io.release(was.fileUrl);
}

/**
 * Whether a failure says the file's machine is away (`loadReason`'s "It shows again once the machine is back"): offline
 * or away, gone or not answering, none connected, or on none of those connected. One regex for the card's words and the
 * card's reading again, so they never drift apart.
 */
export function machineAway(why: string | null | undefined): boolean {
  const r = (why ?? "").replace(/\s+/g, " ").trim();
  return / is (?:away|offline)$|^the machine (?:went away|did not answer)$|^no machine is connected$|is on none of the connected machines/i.test(r);
}

/**
 * The machines up while a card waits, as words (`DeliverableView`'s `cardWaits`): its own machine alone when known
 * (its id, or "" while it is down or not in the health row), else every machine up, sorted and joined. Null while the
 * hub's health has no places yet (no health row, or one without them): nothing is known, so nothing is back.
 */
export function machinesUp(places: unknown, node: string | null | undefined): string | null {
  if (!Array.isArray(places)) return null;
  const rows = places as ReadonlyArray<Record<string, unknown>>;
  if (node) return nodeOnline({ id: node }, rows) ? node : "";
  return rows
    .filter((p) => p?.kind === "node" && p.up !== false)
    .map((p) => String(p.id ?? p.name ?? ""))
    .sort()
    .join("\u0000");
}

/**
 * The card's edge on `machinesUp`: `step` says whether a machine came back, so the card reads again. Its first look in a
 * waiting spell follows away: a machine already up then (a flap shorter than the health beat, a slow
 * but connected machine, an ask that timed out after the line came back) is back, at most one read more per spell. A
 * null sample (not waiting, or no health yet) ends the spell; the next sample is a first look again.
 */
export interface CardBack {
  step(up: string | null): boolean;
}

export function cardBack(): CardBack {
  const NONE: ReadonlySet<string> = new Set();
  let before: ReadonlySet<string> | null = null;
  return {
    step: (up) => {
      if (up === null) {
        before = null;
        return false;
      }
      const now = new Set(up ? up.split("\u0000") : []);
      const was = before ?? NONE;
      before = now;
      return [...now].some((m) => !was.has(m));
    },
  };
}

/**
 * Whether two revision records say the same thing: every field equal, nested ones (`parents`, `content_ref`,
 * `change_set_summary`, `actor`) by value. A read again (every `REREAD_MS`, and after each command) hands the View fresh
 * objects for an unchanged revision; setting one would wake every adapter keyed on the revision (`#38144`,
 * `engineering/solid-2-ui-hazards` §1). A field that changes (its state once resolved, its change set once hydrated, a
 * new `rev`) is a different record and lands.
 */
export function sameRevisionRecord<R extends object>(a: R | null | undefined, b: R | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return sameJson(a, b);
}

/** Two JSON values equal by value: objects key by key (in any order, an `undefined` field the same as none), arrays in order. */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return Number.isNaN(a) && Number.isNaN(b);
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bs = b as unknown[];
    return a.length === bs.length && a.every((v, i) => sameJson(v, bs[i]));
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(ao), ...Object.keys(bo)]);
  for (const k of keys) if (!sameJson(ao[k], bo[k])) return false;
  return true;
}
