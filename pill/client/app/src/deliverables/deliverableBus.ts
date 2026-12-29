// A deliverable changed (a note made, edited, replied to, resolved or reopened; a batch sent; a proposal accepted or
// declined; a revision committed), said once for every surface that shows it: the Side Panel, the Deliverables view,
// a thread's cards, an ask's pin, a notice, Files and the overlay. Each reads it again at once instead of waiting for
// its next timed read (or, for a card, which never reads on a timer, for ever).
//
// Plain listeners, no signals: a listener is called a microtask after the change is said, once however many times it
// was said in that task, so a batch of commands reads each surface once.
//
// A surface that finds the file's revisions moved on its own read (`deliverableSeen`) says so once for every surface:
// the file's last said revisions are kept here, so the others, reading it again, find them already said and say
// nothing (one change costs one read per surface, never N² across N surfaces, #36396 m-A), and the surface that found
// them is not asked to read again what it has just read.

type Listener = () => void;

const listeners = new Map<string, Set<Listener>>();
/** Who hears of every deliverable said changed, whichever (`onAnyDeliverableChanged`). */
const anyListeners = new Set<(id: string) => void>();
/**
 * The deliverables said changed in this task, told once the task ends, each with the one surface that need not read
 * it again (it read it as it is now, and was the only one to say so): null, every one reads.
 */
const due = new Map<string, Listener | null>();
/** Each file's revisions as last said (`deliverableSeen`), while any surface shows it. */
const lastSeen = new Map<string, string>();
let flushing = false;

function flush(): void {
  flushing = false;
  const ids = [...due];
  due.clear();
  for (const [id, skip] of ids) {
    for (const fn of [...(listeners.get(id) ?? [])]) {
      if (fn === skip) continue;
      try {
        fn();
      } catch {
        // One surface that throws never keeps the others from reading again.
      }
    }
    for (const fn of [...anyListeners]) {
      try {
        fn(id);
      } catch {
        // As above.
      }
    }
  }
}

function say(id: string, by: Listener | null): void {
  // Said twice in one task (two surfaces, or a command too): every surface reads it.
  due.set(id, due.has(id) ? null : by);
  if (flushing) return;
  flushing = true;
  queueMicrotask(flush);
}

/** Says a deliverable changed: every surface showing it reads it again, once, a microtask from now. */
export function notifyDeliverableChanged(id: string | null | undefined): void {
  if (!id) return;
  // Every surface reads it afresh: the revisions the first of them finds are not news to the rest.
  lastSeen.delete(id);
  say(id, null);
}

/**
 * A surface read the file and found its revisions (`seen`: its head and the proposals waiting, as one key). When they
 * moved since the surface's own last read (`moved`) and differ from those last said, every other surface showing it
 * reads it again; `by`, the surface's own listener, is not asked to. A surface's first read (not `moved`) says nothing
 * and only sets the key when none is kept: it never hides a change from a surface that has not read it yet (a card,
 * which reads on no timer). Right after a change was said for everyone (`notifyDeliverableChanged`), the first read
 * to land sets the key: every other surface is reading it already.
 */
export function deliverableSeen(id: string, seen: string, moved: boolean, by?: Listener): void {
  if (!listeners.has(id)) return;
  const was = lastSeen.get(id);
  if (was === undefined) return void lastSeen.set(id, seen);
  if (!moved || was === seen) return;
  lastSeen.set(id, seen);
  say(id, by ?? null);
}

/** Calls `fn` whenever the deliverable is said changed; returns the way to stop. */
export function onDeliverableChanged(id: string, fn: Listener): () => void {
  let set = listeners.get(id);
  if (!set) listeners.set(id, (set = new Set()));
  set.add(fn);
  return () => {
    const s = listeners.get(id);
    if (!s) return;
    s.delete(fn);
    if (s.size > 0) return;
    listeners.delete(id);
    lastSeen.delete(id);
  };
}

/** Calls `fn` with each deliverable said changed, whichever it is (a list of them); returns the way to stop. */
export function onAnyDeliverableChanged(fn: (id: string) => void): () => void {
  const one = (id: string) => fn(id);
  anyListeners.add(one);
  return () => void anyListeners.delete(one);
}

/** The deliverable a `deliverable.*` command's arguments name (a note's own commands name only the note: null). */
export function commandDeliverable(args: unknown): string | null {
  if (!args || typeof args !== "object") return null;
  const d = (args as Record<string, unknown>).deliverable;
  return typeof d === "string" && d ? d : null;
}

/** How many surfaces listen for a deliverable (tests). */
export function listenerCount(id: string): number {
  return listeners.get(id)?.size ?? 0;
}
