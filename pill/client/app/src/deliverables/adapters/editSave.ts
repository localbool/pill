// What every editable text adapter (CSV/TSV, Markdown, code, plain text) shares with Pill Office's save: every edit
// saves itself `AUTOSAVE_MS` after the last one (at once on Cmd/Ctrl+S, when the page is hidden or left), one save at
// a time, edits made meanwhile in one follow-up save, each save a held revision on the hub (`saveSink`) made on the
// revision the edits were made on (`expect_head`), so a file that moved on meanwhile is a conflict, never overwritten.
// The bar says nothing while edits wait or a save lands; a save that fails says so once (Save failed, with Retry) and
// is not tried again by itself until the next edit. Before "Send updates to thread" and before the surface closes,
// what is staged is saved first.
//
// A save makes a new revision, and the surface takes it in place: the mount stays, and is handed the new revision and
// address (its next save expects that revision; nothing is read again). Where the surface opens a new mount anyway (a
// revision held back, a placement moved), the bytes just saved are handed to it (`takeNext`), with where the person was
// and the edit's own undo, so it opens at once where they left off rather than reading the file again.

import { createEffect, createSignal, onCleanup, untrack } from "solid-js";
import type { Accessor } from "solid-js";
import { AUTOSAVE_MS, keptWords } from "../adapterContract";
import { confirmDiscard, isSaveConflict } from "../hostContext";
import { dropLocalFile, holdLocalFile } from "../localBytes";
import { sha256OfBlob } from "../sha256Stream";
import type { DeliverableHost } from "../hostContext";
import type { DeliverableAdapterProps } from "./types";
import "../../i18n/catalogs/en/deliverables";
import { t } from "../../i18n/t";

/** How long after the last edit it is saved by itself: the contract's one delay, for every editable file. */
export { AUTOSAVE_MS };

export const EDIT_WORDS = {
  get conflict() { return t("deliverables.save.conflict"); },
  get keepCopy() { return t("deliverables.save.downloadMyVersion"); },
  get discard() { return t("deliverables.save.discardEdits"); },
  get discardAsk() { return t("deliverables.save.dropYourUnsavedEdits"); },
  get closeUnsaved() { return t("deliverables.save.closeUnsaved"); },
  get failed() { return t("deliverables.save.failed"); },
  get retry() { return t("deliverables.retry"); },
  get dismiss() { return t("deliverables.dismiss"); },
} as const;

// ------------------------------------------------------------------------------------------------ the next mount

/**
 * What a save hands the mount that opens the revision it makes: the bytes being saved (opened as they are, never read
 * again), and the edit's own state (where the person was, the mode, the caret, the cell, its undo), read when that
 * mount claims it. Handed over before the save is sent: the surface may open the new revision as soon as the hub has
 * it, before the save's answer comes back here (and the mount that saved is gone by then).
 */
interface Hand {
  /** The revision the edits were made on: never the one that takes them. */
  base: string | null;
  /** The revision the save made, once its answer came back. */
  version: string | null;
  /** The saved bytes' sha256: before the answer, only a revision holding exactly these bytes takes them. */
  sha256: string;
  bytes: Uint8Array;
  /** The edit's state as it stands when claimed, its snapshot marked saved (the revision taking it holds it). */
  adopt: () => unknown;
  taken: boolean;
}
const hands = new Map<string, Hand>();
/**
 * The one timer that lets each file's hand go. Keyed by the file, never closing over a hand: a hand replaced (the next
 * save's) or let go has its timer cleared at once, so its bytes are not held until the timer fires (ten saves of a
 * 32 MiB CSV within a minute would otherwise hold ten copies).
 */
const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** One left unclaimed is dropped this long after it was kept. */
const KEPT_MS = 60_000;
/**
 * Once claimed, it stays this long for the same mount's body run again: the surface's canvas sits in a loading
 * boundary, and an adapter whose view reads something still loading (the highlighter, the Markdown renderer) is made
 * again once it has, and must open where the first one would have. Then it is let go.
 */
const CLAIMED_MS = 5_000;

/** The file's hand (the one kept now) let go after `ms`, in place of when it would have been. */
const dropLater = (deliverable: string, ms: number) => {
  clearTimeout(timers.get(deliverable));
  timers.set(
    deliverable,
    setTimeout(() => {
      timers.delete(deliverable);
      hands.delete(deliverable);
    }, ms),
  );
};

/** The file's hand let go now, and its timer with it. */
const letGo = (deliverable: string) => {
  clearTimeout(timers.get(deliverable));
  timers.delete(deliverable);
  hands.delete(deliverable);
};

/** A save about to be sent hands its bytes (and their sha256) and its edit's state to the file's next mount. */
export function handOff(
  deliverable: string,
  base: string | null,
  bytes: Uint8Array,
  sha256: string,
  adopt: () => unknown,
): { landed: (version: string | null) => void; drop: () => void; release: () => void } {
  const hand: Hand = { base, version: null, sha256, bytes, adopt, taken: false };
  hands.set(deliverable, hand);
  dropLater(deliverable, KEPT_MS);
  return {
    landed: (version) => void (hand.version = version),
    // A save refused (a conflict, a failure): nothing is handed over. A mount that took it before the answer holds
    // exactly these bytes as its revision's (the sha256 matched), so it stands as it is.
    drop: () => void (hands.get(deliverable) === hand && !hand.taken && letGo(deliverable)),
    // The save's revision was taken in place by the mount that saved it (instant auto-save): no other mount opens it,
    // so its bytes and edit state are let go now, never inherited by a later mount of the file within the minute.
    release: () => void (hands.get(deliverable) === hand && letGo(deliverable)),
  };
}

/**
 * What a save here handed this file's mount of `revision`, for a mount that edits (a card, Compare or a read-only view
 * takes nothing): the save's own revision, by its id once the answer came back; before it, a revision newer than the
 * one edited whose bytes are exactly the saved bytes (its sha256). Never by size alone: another revision of the same
 * size is someone else's work.
 */
export function takeNext<R>(
  deliverable: string,
  revision: { id: string; sha256?: string | null } | null | undefined,
  edits: boolean,
): { bytes: Uint8Array; resume: R | null } | null {
  if (!revision || !edits) return null;
  const h = hands.get(deliverable);
  if (!h) return null;
  const ours = h.version !== null ? h.version === revision.id : revision.id !== h.base && !!revision.sha256 && revision.sha256 === h.sha256;
  if (!ours) return null;
  if (!h.taken) {
    h.taken = true;
    dropLater(deliverable, CLAIMED_MS);
  }
  return { bytes: h.bytes, resume: (h.adopt() ?? null) as R | null };
}

// ------------------------------------------------------------------------------------------------ own saves

/**
 * The sha256s of the bytes saves here sent, per file (the few newest): the surface takes the revision holding them in
 * place, handing the mount that saved them a new address, and that mount reads nothing again for it (the editor holds
 * those bytes and more). Noted as a save is sent: the hub's read may bring its revision before the answer.
 */
const ownShas = new Map<string, string[]>();
const OWN_KEPT = 8;

export function noteOwnSaved(deliverable: string, sha256: string): void {
  const list = (ownShas.get(deliverable) ?? []).filter((s) => s !== sha256);
  list.push(sha256);
  ownShas.set(deliverable, list.slice(-OWN_KEPT));
}

/** Whether `revision` holds bytes a save here sent: an address for it is never read again by the mount that saved. */
export function isOwnSaved(deliverable: string, revision: { sha256?: string | null } | null | undefined): boolean {
  const sha = revision?.sha256;
  return !!sha && (ownShas.get(deliverable)?.includes(sha) ?? false);
}

// ------------------------------------------------------------------------------------------------ the save

export interface EditSaveOptions {
  props: DeliverableAdapterProps;
  host: DeliverableHost | null;
  /** Editing is on: the file may be written here, by this person, in this place. */
  editable: Accessor<boolean>;
  /** Edits not saved. Read plainly (not a signal): it is asked right after an edit. */
  dirty: () => boolean;
  /** How many edits wait (the tray counts them). */
  pending: () => number;
  /** The file as it stands, and how to mark that state saved once its save lands. */
  snapshot: () => { bytes: Uint8Array; saved: () => void };
  /** An open draft (a cell being typed) committed before anything is saved or counted. */
  commitDraft?: () => void;
  /** Something is being typed that a save would cut (an input method composing a word): the save waits. */
  busy?: () => boolean;
  /** Where the person is (and the edit's own state), kept for the mount a save opens. */
  resume?: () => unknown;
  /** Every edit dropped (after Discard edits). */
  revert: () => void;
}

export interface EditSave {
  /** Said after each edit: the save a moment later (the bar says nothing meanwhile). */
  changed: () => void;
  /** Saves now (open drafts first); true once nothing is left unsaved. One at a time: a second waits for the first. */
  save: () => Promise<boolean>;
  saving: Accessor<boolean>;
  conflict: Accessor<boolean>;
  notice: Accessor<string | null>;
  /** The last save failed (not a conflict): the notice offers Retry. */
  failed: Accessor<boolean>;
  /** Tries the failed save again now. */
  retry: () => Promise<boolean>;
  dismissNotice: () => void;
  /** After a conflict: the edited file downloaded, so nothing typed is lost. */
  downloadMine: () => void;
  /** Drops every edit, asked first. */
  discard: () => Promise<void>;
}

export function useEditSave(o: EditSaveOptions): EditSave {
  const { props, host } = o;
  const [saving, setSaving] = createSignal(false, { ownedWrite: true });
  const [conflict, setConflict] = createSignal(false, { ownedWrite: true });
  const [notice, setNotice] = createSignal<string | null>(null, { ownedWrite: true });
  const [failed, setFailed] = createSignal(false, { ownedWrite: true });
  let disposed = false;
  /** Held plainly as well as signalled: read right after it is set (Solid 2 flushes writes later). */
  let inConflict = false;
  /** The last save failed (not a conflict): nothing saves by itself until the next edit, Retry or Cmd/Ctrl+S. */
  let inFailure = false;
  /** The sha256 of the bytes the last save here stored: the revision holding them is this mount's own. */
  let savedSha: string | null = null;
  /** The hand the last save here made for a new mount: let go once this mount took that revision in place. */
  let lastHand: ReturnType<typeof handOff> | null = null;
  /** The revision the edits stand on: the one opened, then each one a save here made. */
  let base: string | null = untrack(() => props.revision?.id ?? null);
  let baseSha: string | null = untrack(() => props.revision?.sha256 ?? null);
  let running: Promise<boolean> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => {
    disposed = true;
    clearTimeout(timer);
  });

  const report: DeliverableAdapterProps["onSaveStateChange"] = (s, detail) => {
    if (!disposed) props.onSaveStateChange(s, detail);
  };
  // The word it opens with, and again as the file turns read-only or writable: "readonly" or "saved", never while
  // edits wait, a save is out or a conflict stands (that word is the edit's, and the surface holds a newer revision
  // back on it).
  createEffect(
    () => props.readOnly,
    (ro) => {
      if (inConflict || running || o.dirty()) return;
      report(ro ? "readonly" : "saved");
    },
  );
  // A mount that took over edits still waiting (typed while the last save went) says so, and saves them in turn.
  queueMicrotask(() => {
    if (!disposed && o.dirty()) changed();
  });
  // The surface took this mount's own save's revision in place: the next save is made on it. Only one holding the
  // bytes saved here (another's commit is the surface's to hold back, and a conflict at the next save).
  createEffect(
    () => props.revision,
    (r) => {
      if (!r || !savedSha || r.sha256 !== savedSha) return;
      // Taken in place: the hand for a new mount is not needed (and must not outlive this mount). Let go first, even when
      // the save's answer already moved `base` here (the view resolves the save before the revision reaches the mount:
      // Step 4b P2-A).
      lastHand?.release();
      lastHand = null;
      if (r.id === base) return;
      base = r.id;
      baseSha = r.sha256 ?? null;
    },
    { defer: true },
  );
  const reportStaged = () => {
    if (inConflict) return;
    if (o.dirty()) report("unsaved", { pendingEdits: o.pending(), ...(inFailure ? { failed: true, message: untrack(notice) ?? EDIT_WORDS.failed } : {}) });
    else report(untrack(() => props.readOnly) ? "readonly" : "saved", { reset: true });
  };

  /** The save `ms` from now (the pause after an edit; at once for edits that waited on a save already out). */
  const schedule = (ms: number = AUTOSAVE_MS) => {
    clearTimeout(timer);
    if (inConflict || inFailure || !o.dirty()) return;
    timer = setTimeout(() => {
      if (disposed) return;
      if (o.busy?.() || running) return schedule();
      void save();
    }, ms);
  };

  const changed = () => {
    // A new edit after a failed save tries again (once, after the same pause).
    if (inFailure) {
      inFailure = false;
      setFailed(false);
    }
    reportStaged();
    schedule();
  };

  const saveNow = async (): Promise<boolean> => {
    o.commitDraft?.();
    if (!o.dirty()) return true;
    const sink = host?.saveSink;
    if (!sink || !untrack(o.editable)) return false;
    if (inConflict) return false;
    clearTimeout(timer);
    const snap = o.snapshot();
    const blob = new Blob([snap.bytes as Uint8Array<ArrayBuffer>], { type: untrack(() => props.deliverable.media_type) || "text/plain" });
    setSaving(true);
    let hand: ReturnType<typeof handOff> | null = null;
    lastHand = null;
    try {
      // Handed over before it is sent: the revision it makes may open in place before its answer comes back. Its
      // bytes' sha256 is how the surface (and a new mount) knows the revision for this save's own.
      const sha256 = await sha256OfBlob(blob);
      savedSha = sha256;
      noteOwnSaved(untrack(() => props.deliverable.id), sha256);
      report("saving", { pendingEdits: o.pending(), sha256 });
      hand = lastHand = handOff(untrack(() => props.deliverable.id), base, snap.bytes, sha256, () => {
        snap.saved();
        return o.resume?.() ?? null;
      });
      const out = await sink.save(blob, {
        name: untrack(() => props.deliverable.name),
        mediaType: untrack(() => props.deliverable.media_type),
        expectHead: base,
        expectSha256: baseSha,
        // Hashed once: the sink commits with this one rather than reading the bytes again.
        sha256,
      });
      snap.saved();
      hand.landed(out.version ?? null);
      if (out.version) {
        base = out.version;
        baseSha = out.sha256 ?? sha256;
      }
      inFailure = false;
      setFailed(false);
      setNotice(null);
      const own = { version: out.version ?? null, sha256: out.sha256 ?? sha256 };
      if (o.dirty()) {
        // Typed on while it saved: those go in the one save that follows, at once (as Office and PDF do).
        report("unsaved", { pendingEdits: o.pending(), ...own });
        schedule(0);
        return false;
      }
      report("saved", own);
      return true;
    } catch (e) {
      hand?.drop();
      if (isSaveConflict(e)) {
        inConflict = true;
        setConflict(true);
        report("conflict", { message: EDIT_WORDS.conflict, pendingEdits: o.pending() });
      } else {
        // Said once, never tried again by itself: the next edit, Retry or Cmd/Ctrl+S does.
        const message = e instanceof Error && e.message ? e.message : EDIT_WORDS.failed;
        inFailure = true;
        setFailed(true);
        clearTimeout(timer);
        // Said as a conflict is: nothing typed is lost.
        setNotice(keptWords(message));
        report("unsaved", { message, failed: true, pendingEdits: o.pending() });
      }
      return false;
    } finally {
      setSaving(false);
    }
  };

  function save(): Promise<boolean> {
    if (running) return running;
    const run = saveNow().finally(() => {
      if (running === run) running = null;
    });
    running = run;
    return run;
  }

  /** Saves until nothing is left unsaved (an edit typed while one saved goes in the next), a conflict, or a failure. */
  const saveAll = async (): Promise<boolean> => {
    if (running) await running.catch(() => false);
    if (inFailure) {
      inFailure = false;
      setFailed(false);
    }
    for (let i = 0; i < 3; i++) {
      if (await save().catch(() => false)) return true;
      if (inConflict || inFailure || !o.dirty()) break;
    }
    return !o.dirty();
  };

  /** Retry: the failed save again, now. */
  const retry = async (): Promise<boolean> => {
    setNotice(null);
    return saveAll();
  };

  const downloadMine = () => {
    if (typeof document === "undefined") return;
    const { bytes } = o.snapshot();
    const name = untrack(() => props.deliverable.name);
    // Held as the device's own bytes (`localBytes.ts`: an address that carries a type saying what it is), saved, let go.
    const url = holdLocalFile(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: untrack(() => props.deliverable.media_type) || "text/plain" }), { name });
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.rel = "noopener";
    a.click();
    setTimeout(() => dropLocalFile(url), 60_000);
  };

  const discard = async () => {
    if (o.dirty() && !(await confirmDiscard(host, EDIT_WORDS.discardAsk))) return;
    clearTimeout(timer);
    o.revert();
    inConflict = false;
    setConflict(false);
    inFailure = false;
    setFailed(false);
    setNotice(null);
    // Back to the word it opened with: a newer revision held back by the edits now opens.
    report(untrack(() => props.readOnly) ? "readonly" : "saved", { reset: true });
  };

  // Cmd/Ctrl+S saves now what waits (or failed); a file already saved is left as it is. Never the browser's Save Page As
  // (the main side only: never Compare's other side or a card).
  const onKey = (e: KeyboardEvent) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== "s") return;
    // An open draft (a cell being typed) is an edit too: committed before anything is asked of it.
    if (untrack(o.editable)) o.commitDraft?.();
    if (!untrack(o.editable) && !o.dirty()) return;
    e.preventDefault();
    if (o.dirty() && !inConflict) void saveAll();
  };
  // The page hidden or left (a tab switched, an app sent to the background, a window closed): what waits is saved now,
  // as best it can be, not a pause later. A failed or refused save is left for the person.
  const flushNow = () => {
    if (disposed || inConflict || inFailure || !untrack(o.editable)) return;
    // An open draft is committed first: a cell typed and never left is saved with the rest.
    o.commitDraft?.();
    if (!o.dirty()) return;
    void save();
  };
  const onVisibility = () => {
    if (document.visibilityState === "hidden") flushNow();
  };
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", onKey);
    window.addEventListener("pagehide", flushNow);
    document.addEventListener("visibilitychange", onVisibility);
    onCleanup(() => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pagehide", flushNow);
      document.removeEventListener("visibilitychange", onVisibility);
    });
  }

  // Before the surface closes: what is staged is saved first; only a save that fails asks whether to drop it.
  const unguard = host?.guardClose?.(async () => {
    o.commitDraft?.();
    if (running) await running.catch(() => false);
    if (!o.dirty()) return true;
    if (await saveAll()) return true;
    if (!(await confirmDiscard(host, EDIT_WORDS.closeUnsaved))) return false;
    o.revert();
    report(untrack(() => props.readOnly) ? "readonly" : "saved", { reset: true });
    return true;
  });
  onCleanup(() => unguard?.());
  // "Send updates to thread": every edit saved before the member's edits are read and sent; else why not, and nothing
  // is sent.
  const unflush = host?.flushEdits?.(async () => {
    o.commitDraft?.();
    if (!o.dirty() && !running) return null;
    if (await saveAll()) return null;
    return inConflict ? EDIT_WORDS.conflict : (untrack(notice) ?? EDIT_WORDS.failed);
  });
  onCleanup(() => unflush?.());

  // Editing turned off (read-only now, a placement that doesn't edit): nothing is saved by itself meanwhile.
  createEffect(
    o.editable,
    (on) => {
      if (!on) clearTimeout(timer);
      // Back on (Compare closed, the file writable again): edits still waiting are saved in turn.
      else if (o.dirty()) schedule();
    },
    { defer: true },
  );

  return { changed, save: saveAll, saving, conflict, notice, failed, retry, dismissNotice: () => setNotice(null), downloadMine, discard };
}
